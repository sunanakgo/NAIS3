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
  android: {
    // Phones show the desktop layout scaled down, so let people pinch to zoom in
    zoomEnabled: true
  }
}

export default config
