/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Finishes the Android project that `cap add android` generated in android/ (CI only):
// copies NAIS3's own sources from mobile/android over the template, sets the version
// from package.json, and draws the launcher icons from build/icon-win.png.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'

/** Replaces exactly one occurrence in text, so a changed template fails loudly */
function replaceOnceInText(text, search, replacement, label) {
  const count = text.split(search).length - 1
  if (count !== 1) throw new Error(`${label}: expected one "${search}", found ${count}`)
  return text.replace(search, replacement)
}

/** Replaces exactly one occurrence in a file */
function replaceOnce(file, search, replacement) {
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, replaceOnceInText(text, search, replacement, file))
}

/**
 * Patches Capacitor's generated AndroidManifest.xml:
 * - Explicitly disables Android Auto Backup (`android:allowBackup="false"`) so plaintext API
 *   tokens stored in WebView IndexedDB are never uploaded to Google Drive or ADB backups.
 * - Adds foreground service / wake lock / notification permissions and `GenerationService`.
 * - Locks phone portrait orientation on MainActivity (Android 16+ ignores on >=600dp tablets).
 */
export function patchAndroidManifest(xml, label = 'AndroidManifest.xml') {
  const appTags = xml.match(/<application\b[^>]*>/g) ?? []
  if (appTags.length !== 1) {
    throw new Error(`${label}: expected one <application> tag, found ${appTags.length}`)
  }
  const appTag = appTags[0]
  const patchedAppTag = /\bandroid:allowBackup="(?:true|false)"/.test(appTag)
    ? appTag.replace(/\bandroid:allowBackup="(?:true|false)"/, 'android:allowBackup="false"')
    : appTag.replace('<application', '<application\n        android:allowBackup="false"')
  let next = xml.replace(appTag, patchedAppTag)

  const internet = '<uses-permission android:name="android.permission.INTERNET" />'
  next = replaceOnceInText(
    next,
    internet,
    [
      internet,
      '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
      '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
      '<uses-permission android:name="android.permission.WAKE_LOCK" />',
      '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />'
    ].join('\n    '),
    label
  )
  next = replaceOnceInText(
    next,
    '    </application>',
    [
      '        <service',
      '            android:name="com.sunanakgo.nais3.GenerationService"',
      '            android:exported="false"',
      '            android:foregroundServiceType="dataSync"',
      '            android:stopWithTask="true" />',
      '    </application>'
    ].join('\n'),
    label
  )
  // Phones stay upright: lying down leaves the compact layout too short for the prompt boxes.
  // Android 16+ ignores this on screens 600dp and wider for apps targeting API 36+, so tablets
  // and unfolded foldables still rotate and get the wide layout
  next = replaceOnceInText(
    next,
    'android:name=".MainActivity"',
    'android:name=".MainActivity"\n            android:screenOrientation="portrait"',
    label
  )
  return next
}

async function prepareAndroid() {
  const { default: sharp } = await import('sharp')
  const root = resolve(import.meta.dirname, '..')
  const project = join(root, 'android')
  const app = join(project, 'app')
  const res = join(app, 'src/main/res')

  if (!existsSync(join(app, 'build.gradle'))) {
    throw new Error('android/ is missing; run `pnpm exec cap add android` first')
  }

  // MainActivity, the native plugin, the launch screen and its colors
  cpSync(join(root, 'mobile/android'), project, { recursive: true })

  // drawable/splash.xml replaces the template's Capacitor splash images
  for (const folder of readdirSync(res)) {
    if (folder.startsWith('drawable')) rmSync(join(res, folder, 'splash.png'), { force: true })
  }

  // Android 12+ draws its own launch screen; give it the same background
  replaceOnce(
    join(res, 'values/styles.xml'),
    '<item name="android:background">@drawable/splash</item>',
    '<item name="android:background">@drawable/splash</item>\n' +
      '        <item name="windowSplashScreenBackground">@color/nais_launch_background</item>'
  )

  // Generation goes on in the background (GenerationService) and says so in notifications
  const manifest = join(app, 'src/main/AndroidManifest.xml')
  writeFileSync(manifest, patchAndroidManifest(readFileSync(manifest, 'utf8'), manifest))

  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!parts) throw new Error(`package.json version ${version} is not MAJOR.MINOR.PATCH`)
  const [major, minor, patch] = parts.slice(1).map(Number)
  if (minor > 999 || patch > 999)
    throw new Error(`Version ${version} does not fit the version code`)
  // 1.0.34 → 1000034: later releases always get a larger code
  const versionCode = major * 1_000_000 + minor * 1_000 + patch
  const gradle = join(app, 'build.gradle')
  replaceOnce(gradle, 'versionCode 1\n', `versionCode ${versionCode}\n`)
  // The Android app is still a beta: the name says so next to the desktop version, and the code
  // stays comparable. vite.android.config.ts shows the same name in settings, and android.yml
  // puts "android-beta" in the APK file name
  replaceOnce(gradle, 'versionName "1.0"', `versionName "${version} (Android Beta)"`)

  // Launcher icons. The adaptive icon's foreground is the icon's rounded square at 80 of 108 dp,
  // so the 72 dp the launcher shows is all square and the mark stays inside the 66 dp safe zone.
  const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }
  const source = join(root, 'build/icon-win.png')
  const square = await sharp(source).trim().png().toBuffer()
  const trimmed = await sharp(square).metadata()
  if (trimmed.width >= 1024) throw new Error('build/icon-win.png has no transparent margin to trim')

  for (const [density, scale] of Object.entries(DENSITIES)) {
    const folder = join(res, `mipmap-${density}`)
    const legacy = await sharp(source)
      .resize(Math.round(48 * scale))
      .png()
      .toBuffer()
    writeFileSync(join(folder, 'ic_launcher.png'), legacy)
    writeFileSync(join(folder, 'ic_launcher_round.png'), legacy)

    const canvas = Math.round(108 * scale)
    const inner = Math.round(80 * scale)
    const offset = Math.round((canvas - inner) / 2)
    const mark = await sharp(square).resize(inner, inner, { fit: 'fill' }).png().toBuffer()
    const foreground = await sharp({
      create: {
        width: canvas,
        height: canvas,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 }
      }
    })
      .composite([{ input: mark, left: offset, top: offset }])
      .png()
      .toBuffer()
    writeFileSync(join(folder, 'ic_launcher_foreground.png'), foreground)
  }

  console.log(`Prepared android/ for NAIS3 ${version} (version code ${versionCode})`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareAndroid()
}
