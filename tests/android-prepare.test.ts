import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { patchAndroidManifest } from '../scripts/prepare-android.mjs'
import { emptyState, type BrowserState } from '../src/renderer/src/browser/browser-db'
import { exportBrowserWorkspace } from '../src/renderer/src/browser/browser-workspace'

const SAMPLE_MANIFEST_WITH_ALLOW_BACKUP = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:supportsRtl="true"
        android:theme="@style/AppTheme">

        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation"
            android:name=".MainActivity"
            android:label="@string/title_activity_main"
            android:theme="@style/AppTheme.NoActionBarLaunch"
            android:launchMode="singleTask"
            android:exported="true">
        </activity>
    </application>

    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`

const SAMPLE_MANIFEST_WITHOUT_ALLOW_BACKUP = SAMPLE_MANIFEST_WITH_ALLOW_BACKUP.replace(
  '        android:allowBackup="true"\n',
  ''
)

describe('prepare-android manifest patching', () => {
  it('replaces android:allowBackup="true" with android:allowBackup="false"', () => {
    const patched = patchAndroidManifest(SAMPLE_MANIFEST_WITH_ALLOW_BACKUP)
    expect(patched).toContain('android:allowBackup="false"')
    expect(patched).not.toContain('android:allowBackup="true"')
    expect(patched).toContain('android:name="com.sunanakgo.nais3.GenerationService"')
    expect(patched).toContain('android:screenOrientation="portrait"')
    expect(patched).toContain('android.permission.POST_NOTIFICATIONS')
  })

  it('inserts android:allowBackup="false" when the template omits android:allowBackup', () => {
    const patched = patchAndroidManifest(SAMPLE_MANIFEST_WITHOUT_ALLOW_BACKUP)
    expect(patched).toContain('android:allowBackup="false"')
    expect(patched).not.toContain('android:allowBackup="true"')
  })
})

describe('Android backup export and import cleanup', () => {
  let state: BrowserState
  const readState = vi.fn()
  const mutateState = vi.fn()
  const saveFile = vi.fn()
  const deleteAppFiles = vi.fn()

  beforeEach(async () => {
    vi.resetModules()
    vi.stubEnv('MODE', 'android')
    state = emptyState()
    readState.mockReset().mockImplementation(async () => state)
    mutateState.mockReset().mockImplementation(async (mutator) => mutator(state))
    saveFile.mockReset().mockResolvedValue('Download/NAIS3/NAIS3-backup.json')
    deleteAppFiles.mockReset().mockResolvedValue(undefined)

    vi.doMock('../src/renderer/src/browser/browser-db', async (original) => ({
      ...(await original<typeof import('../src/renderer/src/browser/browser-db')>()),
      readBrowserState: readState,
      mutateBrowserState: mutateState
    }))
    vi.doMock('../src/renderer/src/browser/android/native', () => ({
      saveFile,
      installAndroidShell: vi.fn(),
      NaisNative: {}
    }))
    vi.doMock('../src/renderer/src/browser/android/background', () => ({
      installBackgroundGeneration: vi.fn()
    }))
    vi.doMock('../src/renderer/src/browser/android/storage', () => ({
      deleteAppFiles
    }))
    vi.stubGlobal('window', {})
    await import('../src/renderer/src/browser/install-browser-api')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.doUnmock('../src/renderer/src/browser/browser-db')
    vi.doUnmock('../src/renderer/src/browser/android/native')
    vi.doUnmock('../src/renderer/src/browser/android/background')
    vi.doUnmock('../src/renderer/src/browser/android/storage')
  })

  it('omits device-local image records on Android backup:export', async () => {
    state.images = [
      {
        id: 1,
        filePath: 'https://localhost/_capacitor_content_/1',
        uri: 'content://media/external/images/media/1',
        thumbUri: 'file:///app/files/thumbs/1.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/1.webp',
        thumbnail: '',
        base64: '',
        kind: 'generated',
        seed: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        payloadJson: null,
        sceneId: 2,
        favorite: true
      }
    ]
    state.scenes = [
      {
        id: 2,
        presetId: 1,
        name: 'Scene',
        prompt: '1girl',
        negativePrompt: '',
        width: 832,
        height: 1216,
        reserveCount: 0,
        reserves: {},
        thumbnail: '',
        thumbnailPath: 'https://localhost/_capacitor_content_/1',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/1.webp',
        imageCount: 1,
        hasFavorite: true
      }
    ]
    state.libraryImages = [
      {
        id: 3,
        name: 'lib.png',
        filePath: 'https://localhost/_capacitor_file_/library/lib.png',
        uri: 'file:///app/files/library/lib.png',
        thumbUri: 'file:///app/files/thumbs/3.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/3.webp',
        thumbnail: '',
        base64: '',
        width: null,
        height: null,
        stackId: null
      }
    ]

    const result = await window.nais.invoke('backup:export', undefined)
    expect(result).toEqual({ saved: true, path: 'Download/NAIS3/NAIS3-backup.json' })
    expect(saveFile).toHaveBeenCalledTimes(1)
    const exportedJson = Buffer.from(saveFile.mock.calls[0][0] as string, 'base64').toString('utf8')
    const parsed = JSON.parse(exportedJson)
    expect(parsed.workspace.images).toEqual([])
    expect(parsed.workspace.libraryImages).toEqual([])
    expect(parsed.workspace.scenes[0]).toMatchObject({
      thumbnail: '',
      thumbnailPath: '',
      imageCount: 0,
      hasFavorite: false
    })
    expect('thumbUrl' in parsed.workspace.scenes[0]).toBe(false)
    expect(exportedJson).not.toContain('_capacitor_')
  })

  it('releases orphaned app-private files after Android backup:import replaces workspace state', async () => {
    state.images = [
      {
        id: 1,
        filePath: 'https://localhost/_capacitor_content_/1',
        uri: 'content://media/external/images/media/1',
        thumbUri: 'file:///app/files/thumbs/gallery-thumb.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/gallery-thumb.webp',
        thumbnail: '',
        base64: '',
        kind: 'generated',
        seed: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        payloadJson: null,
        sceneId: null,
        favorite: false
      },
      {
        id: 2,
        filePath: 'https://localhost/_capacitor_file_/ephemeral/2.png',
        uri: 'file:///app/files/ephemeral/2.png',
        thumbUri: 'file:///app/files/thumbs/ephemeral-thumb.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/ephemeral-thumb.webp',
        thumbnail: '',
        base64: '',
        kind: 'generated',
        seed: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        payloadJson: null,
        sceneId: null,
        favorite: false,
        ephemeral: true
      }
    ]
    state.libraryImages = [
      {
        id: 3,
        name: 'lib.png',
        filePath: 'https://localhost/_capacitor_file_/library/lib.png',
        uri: 'file:///app/files/library/lib.png',
        thumbUri: 'file:///app/files/thumbs/lib-thumb.webp',
        thumbUrl: 'https://localhost/_capacitor_file_/thumbs/lib-thumb.webp',
        thumbnail: '',
        base64: '',
        width: null,
        height: null,
        stackId: null
      }
    ]

    const incoming = exportBrowserWorkspace(emptyState(), { excludeImages: true })
    const fakeFile = { text: async () => JSON.stringify(incoming) }
    const pickerInput: {
      type: string
      accept: string
      multiple: boolean
      files: unknown[]
      onchange?: () => void
      click: () => void
    } = {
      type: '',
      accept: '',
      multiple: false,
      files: [fakeFile],
      click() {
        queueMicrotask(() => this.onchange?.())
      }
    }
    vi.stubGlobal('document', { createElement: () => pickerInput })

    const res = await window.nais.invoke('backup:import', undefined)
    expect(res).toEqual({ summary: 'Browser backup imported', needsPromptReload: true })
    expect(deleteAppFiles).toHaveBeenCalledTimes(2)
    // History images: thumbnails + ephemeral file, NOT gallery content:// uri
    expect(deleteAppFiles.mock.calls[0][0]).toEqual([
      'file:///app/files/thumbs/gallery-thumb.webp',
      null,
      'file:///app/files/thumbs/ephemeral-thumb.webp',
      'file:///app/files/ephemeral/2.png'
    ])
    // Library images: both thumbnail and library copy file
    expect(deleteAppFiles.mock.calls[1][0]).toEqual([
      'file:///app/files/thumbs/lib-thumb.webp',
      'file:///app/files/library/lib.png'
    ])
  })
})
