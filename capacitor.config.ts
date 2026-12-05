import type { CapacitorConfig } from '@capacitor/cli'

/** The Android app (CI builds it: .github/workflows/android.yml) */
const config: CapacitorConfig = {
  appId: 'com.sunanakgo.nais3',
  appName: 'NAIS3',
  // vite.android.config.ts builds here
  webDir: 'out/android-web',
  // The dark theme's --paper, behind the page until it paints
  backgroundColor: '#0f0f10',
  server: {
    // The page's origin holds the whole IndexedDB workspace: changing either value starts
    // every existing install over with an empty workspace
    androidScheme: 'https',
    hostname: 'localhost'
  },
  plugins: {
    SystemBars: {
      // The page draws behind the status and navigation bars and pads itself by the
      // --safe-area-inset-* values this injects (the safe-area utility in main.css)
      insetsHandling: 'css',
      // The page asks for viewport-fit=cover (vite.android.config.ts); say so up front so the
      // first layout does not jump
      initialViewportFitValueHint: 'cover',
      // Light icons over the launch background; native.ts follows the app's theme after that
      style: 'DARK'
    }
  }
}

export default config
