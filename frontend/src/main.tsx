import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './fonts.css'
import './index.css'
import App from './App.tsx'
import { getToken } from './api'
import { DeviceWindow } from './DeviceWindow'
import { windowDevice } from './popOut'
import { registerWorker } from './push'
import { keepFresh } from './fresh'
import { fitToKeyboard } from './viewport'

fitToKeyboard()
registerWorker()
keepFresh()

// A device's screen in a window of its own; signed out, the usual sign-in.
const device = getToken() ? windowDevice() : null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {device ? <DeviceWindow device={device} /> : <App />}
  </StrictMode>,
)
