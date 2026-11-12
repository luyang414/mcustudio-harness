import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/vendor/base.css'
import './styles/vendor/design-platform.css'
import './styles/vendor/focus.css'
import './styles/vendor/scrollbar.css'
import './styles/app.css'
import { App } from './App'
import { bindView } from './state/view-store'

bindView(window.mcuDesktop)

const container = document.getElementById('root')
if (container === null) throw new Error('missing #root')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
