// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import './install'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneApp } from './PhoneApp'
import '../styles.css'

// The service worker adds the phone's token to image requests, keeps the app
// shell for when the PC can't be reached, and shows push alerts. Only on a
// secure page (Tailscale's HTTPS, or 127.0.0.1 in tests).
if (window.isSecureContext && 'serviceWorker' in navigator)
  void navigator.serviceWorker.register('/sw.js').catch(() => undefined)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PhoneApp />
  </StrictMode>
)
