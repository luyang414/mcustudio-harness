import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/vendor/base.css'
import './styles/vendor/design-platform.css'
import './styles/vendor/focus.css'
import './styles/vendor/scrollbar.css'
import './styles/app.css'
import { App } from './App'
import { BuildPage } from './build/BuildPage'
import { ProjectOverviewPage } from './overview/ProjectOverviewPage'
import { PlatformHomePage } from './platform/PlatformHomePage'
import { bindView } from './state/view-store'

/** 同一个 renderer 包承载默认工作台、构建记录、工程概览与平台主页。 */
const hash = window.location.hash.replace(/^#\/?/u, '')
const buildPage = hash === 'build'
const overviewPage = hash === 'overview'
const platformPage = hash === 'platform'
if (!buildPage && !overviewPage && !platformPage) bindView(window.mcuDesktop)

const container = document.getElementById('root')
if (container === null) throw new Error('missing #root')

createRoot(container).render(
  <StrictMode>
    {platformPage ? <PlatformHomePage /> : overviewPage ? <ProjectOverviewPage /> : buildPage ? <BuildPage /> : <App />}
  </StrictMode>,
)
