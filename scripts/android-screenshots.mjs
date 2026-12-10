// Screenshots of the Android page at phone and tablet sizes, for reviewing the layout (CI only:
// .github/workflows/android.yml). Serves out/android-web, which `pnpm run build:android-web`
// builds, and drives it in the runner's Chrome through onboarding into the workspace.
// Usage: node scripts/android-screenshots.mjs [output folder]
import { createServer } from 'http'
import { mkdir, readFile } from 'fs/promises'
import { extname, join, normalize, resolve, sep } from 'path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..', 'out/android-web')
const outDir = resolve(process.argv[2] ?? 'out/android-screenshots')
await mkdir(outDir, { recursive: true })

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm'
}

const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
  const file = normalize(join(root, path === '/' ? 'index.html' : path))
  if (!file.startsWith(root + sep)) {
    response.writeHead(403).end()
    return
  }
  try {
    const body = await readFile(file)
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    response.end(body)
  } catch {
    response.writeHead(404).end()
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const url = `http://127.0.0.1:${server.address().port}/`

// The labels are the Korean catalog's (src/shared/i18n/catalog-ko.ts): a new workspace takes
// its language from the browser locale
// The height is what the web view gets on a 412×915 phone once the status and navigation bars
// take their share
const PHONE = {
  viewport: { width: 412, height: 846 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: 'ko-KR',
  colorScheme: 'dark'
}

const failures = []

/** Opens the page in a fresh workspace (a new context has its own IndexedDB) */
async function open(options) {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  page.on('pageerror', (error) => console.log(`[page error] ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(`[console] ${message.text()}`)
  })
  await page.goto(url)
  return { context, page }
}

/** Waits for animations to settle, then captures the viewport */
async function shot(page, name) {
  await page.waitForTimeout(800)
  await page.screenshot({ path: join(outDir, `${name}.png`) })
  console.log(`captured ${name}`)
}

/** Runs one part; a failure is recorded with a screenshot and the rest still run */
async function part(page, name, run) {
  try {
    await run()
  } catch (error) {
    failures.push(name)
    console.log(`::error::${name}: ${error instanceof Error ? error.message : error}`)
    await page.screenshot({ path: join(outDir, `failed-${name}.png`) }).catch(() => {})
  }
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true })

/** Waits for the intro logo to settle and the onboarding controls to appear */
async function waitForIntro(page, start = '시작하기') {
  await page.waitForFunction((label) => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === label
    )
    return button !== undefined && button.closest('[inert]') === null
  }, start)
}

async function skipOnboarding(page, skip = '온보딩 생략', pages = '페이지') {
  await button(page, skip).click()
  await page.getByRole('navigation', { name: pages }).waitFor()
}

/** Scrolls the onboarding step to its end, where the hint for more content goes away */
async function scrollStepToEnd(page) {
  await page.evaluate(() => {
    const scroller = document.querySelector('h2')?.closest('.overflow-y-auto')
    if (scroller) scroller.scrollTop = scroller.scrollHeight
  })
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  // Phone, portrait: every onboarding step, then each workspace pane and page
  const phone = await open(PHONE)
  const { page } = phone
  await part(page, 'onboarding', async () => {
    await waitForIntro(page)
    await shot(page, 'phone-onboarding-01')
    await button(page, '시작하기').click()
    for (let step = 2; step <= 10; step++) {
      await page.waitForTimeout(400)
      const name = `phone-onboarding-${String(step).padStart(2, '0')}`
      const finish = button(page, 'NAIS3 시작하기')
      if (await finish.isVisible()) {
        await shot(page, name)
        await scrollStepToEnd(page)
        await shot(page, `${name}-end`)
        await finish.click()
        break
      }
      await shot(page, name)
      const next = button(page, '다음')
      // Connecting an account and importing data must be skipped to go on
      if (await next.isEnabled()) await next.click()
      else await button(page, '건너뛰기').click()
    }
    await page.getByRole('navigation', { name: '작업 화면' }).waitFor()
  })

  const panes = page.getByRole('navigation', { name: '작업 화면' })
  const pages = page.getByRole('navigation', { name: '페이지' })
  await part(page, 'panes', async () => {
    await shot(page, 'phone-pane-prompt')
    await button(panes, '이미지').click()
    await shot(page, 'phone-pane-image')
    await button(panes, '히스토리').click()
    await shot(page, 'phone-pane-history')
  })
  for (const [label, name] of [
    ['씬', 'scene'],
    ['디렉터', 'director'],
    ['라이브러리', 'library']
  ]) {
    await part(page, `page-${name}`, async () => {
      await button(pages, label).click()
      await shot(page, `phone-page-${name}`)
    })
  }
  await part(page, 'settings', async () => {
    await button(pages, '메인').click()
    await button(page, '설정').click()
    await shot(page, 'phone-settings')
    await page.keyboard.press('Escape')
  })
  await part(page, 'landscape', async () => {
    await page.setViewportSize({ width: 915, height: 412 })
    await button(panes, '프롬프트').click()
    await shot(page, 'phone-landscape-prompt')
    await button(pages, '디렉터').click()
    await shot(page, 'phone-landscape-director')
  })
  await phone.context.close()

  // Phone in the light theme (picked in onboarding: the default is dark), for the contrast of
  // the bars and tabs
  const light = await open(PHONE)
  await part(light.page, 'light', async () => {
    await waitForIntro(light.page)
    await button(light.page, '시작하기').click()
    await button(light.page, '다음').click()
    await light.page.getByRole('radio', { name: /라이트/ }).click()
    await skipOnboarding(light.page)
    await shot(light.page, 'phone-light-prompt')
    await button(light.page.getByRole('navigation', { name: '페이지' }), '디렉터').click()
    await shot(light.page, 'phone-light-director')
  })
  await light.context.close()

  // Phone in English, whose longer labels are the first to overflow a narrow screen
  const english = await open({ ...PHONE, locale: 'en-US' })
  await part(english.page, 'english', async () => {
    await waitForIntro(english.page, 'Get started')
    await skipOnboarding(english.page, 'Skip setup', 'Pages')
    const pages = english.page.getByRole('navigation', { name: 'Pages' })
    await button(pages, 'Director').click()
    await shot(english.page, 'phone-en-director')
    await button(pages, 'Scene').click()
    await shot(english.page, 'phone-en-scene')
  })
  await english.context.close()

  // Tablet, landscape: wide enough for the desktop layout
  const tablet = await open({ ...PHONE, viewport: { width: 1280, height: 800 } })
  await part(tablet.page, 'tablet', async () => {
    await waitForIntro(tablet.page)
    await shot(tablet.page, 'tablet-onboarding')
    await skipOnboarding(tablet.page)
    await shot(tablet.page, 'tablet-workspace')
  })
  await tablet.context.close()
} finally {
  await browser.close()
  server.close()
}

if (failures.length > 0) {
  console.log(`Failed: ${failures.join(', ')}`)
  process.exitCode = 1
}
