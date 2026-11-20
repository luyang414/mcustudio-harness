import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/vendor/base.css'
import './styles/vendor/design-platform.css'
import './styles/vendor/focus.css'
import './styles/vendor/scrollbar.css'
import './styles/app.css'
import { App } from './App'
import { BuildPage } from './build/BuildPage'
import { bindView } from './state/view-store'

/** 同一个 renderer 包承载两个入口：默认工作台与独立的构建记录页。 */
const buildPage = window.location.hash.replace(/^#\/?/u, '') === 'build'
if (!buildPage) bindView(window.mcuDesktop)

const container = document.getElementById('root')
if (container === null) throw new Error('missing #root')

createRoot(container).render(
  <StrictMode>
    {buildPage ? <BuildPage /> : <App />}
  </StrictMode>,
)
