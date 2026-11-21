// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
// The phone app's window.studio talks to the PC over HTTPS (imported first,
// before anything that reads it).
import { phoneApi } from './web-api'

globalThis.__studioPhone = true
window.studio = phoneApi
