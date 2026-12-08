import { app, shell, BrowserWindow, dialog, net, protocol } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import sharp from './sharp'
import icon from '../../resources/icon.png?asset'
import { closeDb, initDb, migrateInWorker } from './db'
import migrationWorkerPath from './db/migrate.worker?modulePath'
import { isNewerDatabaseError } from './db/migrate'
import { findDowngradeBackup, restoreBackupBeforeOpening } from './backup/recovery'
import { getSetting, markOnboardingPending } from './db/settings'
import { preprocessRequest } from './fragments/request'
import { effectiveSteps, inpaintingModelFor, modelCapabilities } from '../shared/nai-models'
import { snapNaiResolution } from '../shared/nai-resolution'
import { fragmentSource } from './fragments/repo'
import {
  getMemoryImage,
  isMemoryPath,
  isUnderImagesRoot,
  saveEphemeralImage,
  saveGeneratedImage,
  thumbnailByPath,
  thumbnailForUrl
} from './images/storage'
import { broadcast, registerIpcHandlers } from './ipc'
import { resolveInitialLanguage, t } from './i18n'
import { translate, type Lang, type MessageId } from '../shared/i18n'
import { setupUpdater } from './updater'
import { showMigrationProgress, type MigrationProgress } from './migration-window'
import { watchZoomShortcuts } from './zoom'
import { logBalance } from './nai/anlas-log'
import { fetchAnlasBalance, generateImageStream, generateImageZip } from './nai/client'
import {
  commitNaiAccountSelection,
  previewNaiAccountForGeneration,
  requestUsesV5Usage
} from './nai/account-router'
import { enforceGenerationGuard } from './nai/anlas-guard'
import { localPromptMetadata } from './nai/payload'
import { initSearchIndex, startSearchBackfill } from './search/indexer'
import { prepareCharRefs, prepareVibes } from './refs/prepare'
import { referencesSentFor } from '../shared/precise-reference'
import { GenerationQueue } from './queue/generation-queue'
import { getPresetName, getScene } from './scenes/repo'

// 앱 이름 (dev 메뉴바·dock에서 'Electron' 대신 표시). 패키징 앱은 productName 사용
app.setName('NAIS3')

// 중복 실행 방지 (특히 Windows) — 두 번째 실행은 기존 창을 앞으로
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
}

// 생성 이미지 폴더만 렌더러에 노출하는 전용 프로토콜 (CSP/webSecurity 우회 없이 로컬 파일 표시)
protocol.registerSchemesAsPrivileged([
  { scheme: 'nais-image', privileges: { secure: true, supportFetchAPI: true, stream: true } }
])

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1080,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    frame: false,
    // 리사이즈 시 노출되는 네이티브 배경 — 기본 다크. 테마 전환 시 렌더러가 갱신
    backgroundColor: '#0f0f10',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    // 신호등을 큰 타이틀바(h-14=56px) 중앙에 세로 정렬
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 18, y: 21 } } : {}),
    ...(process.platform !== 'darwin' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      // 웹 검색(인앱 브라우저) — <webview> 태그 사용
      webviewTag: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  watchZoomShortcuts(mainWindow.webContents, (factor) =>
    broadcast('window:zoomChanged', { factor })
  )

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // <webview> 보안: 외부 사이트에 preload/node 접근 차단 + 팝업은 기본 브라우저로
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
  })
  mainWindow.webContents.on('did-attach-webview', (_event, webContents) => {
    // 페이지에 포커스가 있을 때의 Mod+L(주소창으로)은 게스트가 먹으므로 여기서 가로채 렌더러에 알린다
    webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat || input.shift || input.alt) return
      const mod = process.platform === 'darwin' ? input.meta : input.control
      if (!mod || input.code !== 'KeyL') return
      event.preventDefault()
      broadcast('websearch:focusAddress', {})
    })
    webContents.setWindowOpenHandler(({ url }) => {
      // 같은 뷰에서 열 수 있는 링크는 그대로, window.open류는 현재 뷰에서 로드
      if (url.startsWith('http')) void webContents.loadURL(url)
      return { action: 'deny' }
    })
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * 이 앱보다 새 버전(예: 나이틀리)이 올린 DB를 만났을 때 이 앱이 열 수 있는 가장 최근 백업으로 되돌릴지 묻는다.
 * 되돌렸으면 true — 호출한 쪽이 다시 시작한다. 고를 백업이 없거나 사용자가 종료를 고르면 false.
 * 되돌리기에 실패하면 오류를 알리고 false (지금 DB는 그대로다)
 */
async function offerDowngradeRestore(
  language: Lang | undefined,
  message: (id: MessageId, ...args: (string | number)[]) => string
): Promise<boolean> {
  let backup: ReturnType<typeof findDowngradeBackup>
  try {
    backup = findDowngradeBackup()
  } catch {
    return false
  }
  if (!backup) return false
  const date = new Intl.DateTimeFormat(language ?? 'ko', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(backup.createdAt)
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: message('ui.nais3DatabaseError'),
    message: message('ui.downgradeRestoreMessage'),
    detail: message('ui.downgradeRestoreDetailValue', date, backup.schemaVersion),
    buttons: [message('ui.downgradeRestoreButton'), message('ui.downgradeRestoreQuit')],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  })
  if (response !== 0) return false
  try {
    restoreBackupBeforeOpening(backup.id)
    return true
  } catch (error) {
    dialog.showErrorBox(
      message('ui.nais3DatabaseError'),
      message(
        'ui.downgradeRestoreFailedValue',
        error instanceof Error ? error.message : String(error)
      )
    )
    return false
  }
}

// 업그레이드 중 띄우는 진행 창
let migrationProgress: MigrationProgress | undefined

const startup = app.whenReady().then(async () => {
  // app.quit()은 비동기라 두 번째 실행도 ready까지 온다 — 여기서 멈추지 않으면 첫 실행이
  // 마이그레이션 중인 DB를 같이 열어 백업·마이그레이션을 중복 실행한다
  if (!hasSingleInstanceLock) return
  electronApp.setAppUserModelId('com.sunanakgo.nais3')

  protocol.handle('nais-image', (request) => {
    const url = new URL(request.url)
    // Stored webp thumbnails by row id — list IPC responses carry these URLs instead of base64
    if (url.searchParams.has('thumb')) {
      const thumb = thumbnailForUrl(url)
      if (!thumb) return new Response('not found', { status: 404 })
      // URL carries a content version (created_at + size), so the bytes behind it never change
      return new Response(new Uint8Array(thumb), {
        headers: {
          'content-type': 'image/webp',
          'cache-control': 'max-age=31536000, immutable'
        }
      })
    }
    const filePath = decodeURIComponent(url.searchParams.get('path') ?? '')
    // 자동저장 OFF 임시 이미지 — 메모리 원본, 만료됐으면 DB 썸네일로 폴백
    if (isMemoryPath(filePath)) {
      const buf = getMemoryImage(filePath)
      if (buf)
        return new Response(new Uint8Array(buf), { headers: { 'content-type': 'image/png' } })
      const thumb = thumbnailByPath(filePath)
      if (thumb)
        return new Response(new Uint8Array(thumb), { headers: { 'content-type': 'image/webp' } })
      return new Response('gone', { status: 410 })
    }
    if (!isUnderImagesRoot(filePath)) {
      return new Response('forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(filePath).toString())
  })

  let dbVersion: number
  // 워커가 읽은 이 DB의 언어 — 워커가 실패하면 메인 DB가 안 열려 t()는 한국어로 떨어진다
  let workspaceLanguage: Lang | undefined
  try {
    // 워커가 끝나면 initDb는 열기만 한다 (워커를 못 띄운 경우만 이전처럼 메인 스레드에서 마이그레이션)
    await migrateInWorker(migrationWorkerPath, ({ language, pending }) => {
      workspaceLanguage = language
      if (pending) migrationProgress = showMigrationProgress(language)
    })
    const initialized = initDb()
    dbVersion = initialized.version
    initSearchIndex()
    // DB가 열린 직후 언어를 1회 확정·고정 (기존 설치는 한국어 유지)
    resolveInitialLanguage(initialized.isNewDatabase)
    // 새 설치만 첫 실행 온보딩 — 렌더러가 끝나면 0으로 바꾼다
    if (initialized.isNewDatabase) markOnboardingPending()
  } catch (e) {
    // DB를 못 열면 조용히 빈 상태로 시작하지 않는다 — 세이브 유실로 오인되는 최악의 UX
    const message = (id: MessageId, ...args: (string | number)[]): string =>
      workspaceLanguage ? translate(workspaceLanguage, id, args) : t(id, ...args)
    const raw = e instanceof Error ? e.message : String(e)
    const body = raw.includes('NAIS3를 최신 버전으로 업데이트하세요.')
      ? raw.replace(
          'NAIS3를 최신 버전으로 업데이트하세요.',
          message('ui.pleaseUpdateNais3ToTheLatestVersion')
        )
      : raw
    // 오류 창 뒤에 "끝나면 열립니다" 진행 창이 남지 않게 숨긴다. 닫으면 마지막 창이라
    // window-all-closed로 종료가 시작돼 오류 창이 바로 사라진다
    migrationProgress?.hide()
    // 나이틀리에서 정식으로 돌아오는 등 더 새 버전이 올린 DB — 열 수 있는 백업이 있으면 되돌리기를 권한다
    if (isNewerDatabaseError(e) && (await offerDowngradeRestore(workspaceLanguage, message))) {
      app.relaunch()
      app.exit(0)
      return
    }
    dialog.showErrorBox(message('ui.nais3DatabaseError'), body)
    migrationProgress?.close()
    app.quit()
    return
  }

  // 생성 파이프라인: 큐 → 조각/와일드카드 치환 → 바이브/캐릭레퍼 준비 → 스트리밍 생성 → 저장
  const queue = new GenerationQueue(async (rawRequest, id, signal) => {
    const selection = await previewNaiAccountForGeneration(requestUsesV5Usage(rawRequest))
    if (!selection) throw new Error(t('ui.naiTokenIsNotConfigured'))
    // 무료 범위 지킴이 — 바이브 인코딩을 포함해 Anlas가 드는 요청은 보내기 전에 막는다.
    // 막히면 계정 자동 전환도 반영하지 않는다
    await enforceGenerationGuard(rawRequest, selection.account, selection.balance)
    commitNaiAccountSelection(selection)
    const token = selection.account.token
    if (selection.rotated) {
      broadcast('nai:accountChanged', {
        accountId: selection.account.id,
        reason: 'rotation',
        label: selection.account.label
      })
      if (selection.balance?.anlas !== null && selection.balance?.anlas !== undefined) {
        broadcast('anlas:balance', {
          anlas: selection.balance.anlas,
          tier: selection.balance.tier,
          ...(selection.balance.usage ? { usage: selection.balance.usage } : {})
        })
      }
    }

    // 배치 항목마다 여기서 치환 — 매 장 다른 와일드카드 결과가 나온다.
    // 주석 제거가 반드시 먼저 — 주석 줄이 조각을 소모하거나(순차 카운터),
    // 와일드카드 처리의 재조립이 개행을 지워 주석 범위가 전체로 번지는 것 방지 (NAIS2와 동일 순서)
    let request = preprocessRequest(rawRequest, fragmentSource())

    // 바이브/캐릭레퍼 준비 — 요청이 id를 지정하면(출연 예약) 그것으로, 아니면 DB enabled 항목
    // (바이브는 필요 시 인코딩 — 2 Anlas, 캐시됨)
    const capabilities = modelCapabilities(request.model)
    const { vibes, newlyEncoded } = capabilities.vibes
      ? await prepareVibes(token, request.model, request.vibeIds)
      : { vibes: [], newlyEncoded: [] }
    if (newlyEncoded.length) broadcast('vibes:encoded', {}) // 카드 인코딩 표시 갱신
    // 캐릭레퍼는 실제로 보낼 모델 기준 — 인페인트면 인페인트 모델로 바뀐 뒤의 규칙
    // (V5 인페인트는 레퍼런스 미지원, V5 Curated 인페인트는 V4.5 인페인트 모델로 간다)
    const hasMask = Boolean(request.source?.maskBase64)
    const referenceModel =
      hasMask && !request.model.includes('inpainting')
        ? inpaintingModelFor(request.model)
        : request.model
    const characterReferences = referencesSentFor(referenceModel, hasMask)
      ? await prepareCharRefs(referenceModel, request.charRefIds)
      : []

    let source = request.source
    // i2i/인페인트: 소스 해상도를 유효 NAI 해상도(64 배수·픽셀 상한)로 스냅하고 이미지를 맞춰 리사이즈.
    // NAI는 width/height가 64 배수가 아니면 400을 낸다 (임의 크기 업로드 이미지 → i2i 실패 원인).
    if (source) {
      const snapped = snapNaiResolution(request.width, request.height)
      if (snapped.width !== request.width || snapped.height !== request.height) {
        const resized = await sharp(Buffer.from(source.imageBase64, 'base64'))
          .resize(snapped.width, snapped.height, { fit: 'fill' })
          .png()
          .toBuffer()
        source = { ...source, imageBase64: resized.toString('base64') }
        request = { ...request, width: snapped.width, height: snapped.height }
      }
    }
    const normalizedMaskBase64 = source?.maskBase64
      ? await normalizeInpaintMask(source.maskBase64, request.width, request.height)
      : undefined
    if (source?.maskBase64 && !request.model.includes('inpainting')) {
      // TODO(fixture): 인페인트 실캡처로 모델 스위칭 여부 확정 필요 (웹 enum에 -inpainting 존재)
      request = { ...request, model: inpaintingModelFor(request.model) }
    }

    const imageFormat: 'png' | 'webp' = getSetting('image_format') === 'webp' ? 'webp' : 'png'
    const buildOpts = {
      vibes: vibes.length > 0 ? vibes : undefined,
      characterReferences: characterReferences.length > 0 ? characterReferences : undefined,
      imageFormat,
      i2i: source
        ? {
            strength: source.strength,
            noise: source.noise,
            // TODO(fixture): 캡처 1건에서 seed-1이었음 — 규칙 미확정이라 캡처값 방식 채택
            extraNoiseSeed: Math.max(0, request.seed - 1),
            colorCorrect: false,
            imageBase64: source.imageBase64,
            maskBase64: normalizedMaskBase64
          }
        : undefined
    }

    // t2i·i2i·인페인트 모두 스트리밍으로 진행 미리보기 (인페인트는 서버가 스트림에서도 합성 확인됨,
    // i2i는 합성 단계가 없어 최종 프레임이 곧 결과). 스트리밍 설정 off면 전부 zip.
    const streamingOn = getSetting('gen_streaming') !== '0'
    const useZip = !streamingOn
    const { png, sentPayload } = useZip
      ? await generateImageZip(token, request, buildOpts, signal)
      : await generateImageStream(
          token,
          request,
          buildOpts,
          (stepIx, preview) => {
            broadcast('generation:progress', {
              id,
              stepIx,
              totalSteps: effectiveSteps(request.model, request.steps),
              previewPng: preview?.toString('base64')
            })
          },
          signal
        )

    // Read the scene at save time from the queue-owned request: deleting the scene during
    // generation clears its sceneId (SQLite may hand the ID to a new scene). A scene that is
    // gone anyway saves to plain history instead of failing after the Anlas were spent.
    const sceneJob = request.sceneId !== undefined
    const scene = rawRequest.sceneId ? getScene(rawRequest.sceneId) : null
    const sceneId = scene ? scene.id : undefined
    const localMetadata = localPromptMetadata(request)
    // 켜진 캐릭터 카드 이름 — 검색용으로 기록(payload_json)에만 남긴다
    const characterNames = request.characterPrompts.flatMap((c) =>
      c.enabled && c.name?.trim() ? [c.name.trim()] : []
    )

    // 자동저장 OFF: 메인 생성은 파일로 저장하지 않는다 — 원본은 메모리(최근 20장)에만,
    // 히스토리에는 썸네일 행으로 남는다 (NAIS2 방식). 씬 생성은 항상 씬 폴더에 저장.
    // A scene job whose scene was deleted still keeps its paid original on disk.
    const ephemeral = !sceneJob && getSetting('auto_save') === '0'
    const saved = ephemeral
      ? await saveEphemeralImage({
          png,
          sentPayload,
          seed: request.seed,
          kind: source ? (source.maskBase64 ? 'inpaint' : 'i2i') : 't2i',
          format: imageFormat,
          localMetadata,
          characterNames
        })
      : // 씬 생성은 씬루트/<프리셋>/<씬 이름>/에 모아 저장 (NAIS2와 동일 계층)
        await saveGeneratedImage({
          png,
          sentPayload,
          seed: request.seed,
          kind: sceneJob ? 'scene' : source ? (source.maskBase64 ? 'inpaint' : 'i2i') : 't2i',
          sceneId,
          resolveSceneId: () => rawRequest.sceneId,
          format: imageFormat,
          sceneName: scene?.name,
          scenePresetName: scene ? (getPresetName(scene.presetId) ?? undefined) : undefined,
          localMetadata,
          characterNames
        })

    // 씬 생성이면 해당 씬 갱신 알림 (목록 썸네일/개수, 상세 이미지 갱신용)
    if (saved.sceneId)
      broadcast('scenes:changed', { sceneId: saved.sceneId, filePath: saved.filePath })

    // 생성 후 잔액 갱신 (실사용량 추적의 진실 공급원) — 실패해도 생성 흐름엔 영향 없음
    void fetchAnlasBalance(token).then(({ anlas, tier, usage }) => {
      if (anlas !== null) {
        logBalance(anlas, selection.account.id)
        broadcast('anlas:balance', { anlas, tier, ...(usage ? { usage } : {}) })
      }
    })

    return saved.filePath
  })

  // 저장해둔 생성 지연 시간 적용 (기본 600ms)
  const savedDelay = Number(getSetting('gen_delay_ms'))
  const savedDelayMinus = Number(getSetting('gen_delay_minus_ms'))
  const savedDelayPlus = Number(getSetting('gen_delay_plus_ms'))
  queue.setDelayMs(Number.isFinite(savedDelay) && savedDelay >= 0 ? savedDelay : 600, {
    enabled: getSetting('gen_delay_random_enabled') === '1',
    minusMs: Number.isFinite(savedDelayMinus) ? savedDelayMinus : 0,
    plusMs: Number.isFinite(savedDelayPlus) ? savedDelayPlus : 0
  })

  registerIpcHandlers({ dbVersion, queue })
  // 색인 없는 기록을 채운다 — 창이 뜨는 걸 막지 않게 조금씩 (진행은 search:indexProgress)
  setTimeout(startSearchBackfill, 2000)

  app.on('browser-window-created', (_, window) => {
    // zoom: false(기본값)는 Cmd/Ctrl+'-'를 막는다. 확대·축소 단축키는 watchZoomShortcuts가 처리한다
    optimizer.watchWindowShortcuts(window, { zoom: true })
  })

  // mac dock 아이콘은 개발 실행에서만 바꾼다. 패키징 앱이 PNG로 덮으면 번들의 Liquid Glass 아이콘(Assets.car)이
  // 평면 그림으로 바뀌어 버린다
  if (process.platform === 'darwin' && !app.isPackaged && app.dock) app.dock.setIcon(icon)

  createWindow()
  setupUpdater() // GitHub release 자동 업데이트 확인 (패키징된 앱에서만 실제 동작)

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})
// 메인 창을 만든 뒤에 닫는다 — 시작 도중 예외가 나도 닫을 수 없는 진행 창이 남지 않게
void startup.finally(() => migrationProgress?.close())

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('quit', () => {
  closeDb()
})

/**
 * NAI 인페인트 마스크 정규화 (NAIS2 검증):
 * 원본(소스 이미지) 해상도로 순수 이진화(흰=재생성). 서버가 이 마스크로 깨끗이 합성한다.
 * 클라이언트 합성/erode/blur 불필요 — 오히려 경계 심을 만든다.
 */
async function normalizeInpaintMask(
  maskBase64: string,
  width: number,
  height: number
): Promise<string> {
  // 마스크를 1/8로 축소 후 8배 확대(nearest) → 8×8 잠재 블록에 정렬.
  // 1px 경계는 latent 다운스케일 시 애매한 픽셀을 만들어 seam/노이즈를 유발하므로 8px로 스냅한다.
  const mw = Math.max(1, Math.round(width / 8))
  const mh = Math.max(1, Math.round(height / 8))

  // 원본 마스크를 이진화 → 1/8 축소 (블록에 흰색이 조금이라도 있으면 흰색으로: 평균 후 낮은 threshold)
  const small = await sharp(Buffer.from(stripDataUrl(maskBase64), 'base64'))
    .flatten({ background: '#000000' })
    .greyscale()
    .resize(mw, mh, { fit: 'fill' }) // 평균 다운스케일
    .raw()
    .toBuffer()

  // 8배 확대 + RGB 흑백 (NAI는 RGB 마스크 기대). 블록 평균 > 25면 흰색
  const rgb = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(mh - 1, Math.floor(y / 8))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(mw - 1, Math.floor(x / 8))
      const v = small[sy * mw + sx] > 25 ? 255 : 0
      const dst = (y * width + x) * 3
      rgb[dst] = v
      rgb[dst + 1] = v
      rgb[dst + 2] = v
    }
  }

  const png = await sharp(rgb, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 0 })
    .toBuffer()
  return png.toString('base64')
}

function stripDataUrl(base64: string): string {
  return base64.replace(/^data:[^,]+,/, '')
}
