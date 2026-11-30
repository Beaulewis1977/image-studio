import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { api } from './lib/api'
import { routeWindowClose } from '@shared/window-close'
import './styles.css'

routeWindowClose(window, () => api.closeWindow())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
