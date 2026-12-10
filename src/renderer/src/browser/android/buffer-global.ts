import { Buffer } from 'buffer'

// The gateway router and the main-process modules it shares use Node's global Buffer.
// Import this module before them so the WebView has one too.
globalThis.Buffer ??= Buffer as unknown as typeof globalThis.Buffer
