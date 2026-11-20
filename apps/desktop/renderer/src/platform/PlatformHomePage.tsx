/**
 * MCU Studio 平台主页（独立窗口）。
 *
 * 只列已登记工程及其默认构建配置；工程概览与开发会话是后续动作。
 * 通用 Coding 首页不在此页内，也不被替换。
 */
import { useCallback, useEffect, useState } from 'react'
import type { PlatformProject } from '../api'

export function PlatformHomePage() {
  const [projects, setProjects] = useState<readonly PlatformProject[]>([])
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [loading, setLoading] = useState(true)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      setProjects(await window.mcuDesktop.mcu.platform.info())
      setError(undefined)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '读取平台主页失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const openOverview = async (root: string): Promise<void> => {
    try {
      await window.mcuDesktop.mcu.platform.openOverview(root)
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : '打开工程概览失败')
    }
  }

  const focusProject = async (root: string): Promise<void> => {
    try {
      const focused = await window.mcuDesktop.mcu.platform.focusProject(root)
      setNotice(focused ? '已聚焦该工程窗口。' : '该工程当前没有打开窗口。')
    } catch (focusError) {
      setError(focusError instanceof Error ? focusError.message : '聚焦工程失败')
    }
  }

  return (
    <div className="app" data-platform-home="">
      <header className="topbar">
        <div className="brand">MCU Studio · 平台主页</div>
        <span className="muted">{projects.length} 个已登记工程</span>
        <span className="spacer" />
        <button type="button" disabled={loading} onClick={() => void load()}>刷新</button>
      </header>
      {error === undefined ? null : <div className="banner error">{error}</div>}
      {notice === undefined ? null : <div className="banner">{notice}</div>}
      <main className="layout">
        <div className="column">
          <section className="panel">
            <header className="panel-head"><h2>已登记工程</h2></header>
            <div className="stack">
              {projects.length === 0 ? <p className="muted">还没有登记工程。打开工程后会在本页出现。</p> : projects.map(project => (
                <div key={project.root} className="row" data-platform-project={project.root} style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                  <span>
                    <strong>{project.displayName}</strong>
                    {project.open ? <span className="muted"> · 工程窗口已打开</span> : null}
                  </span>
                  <code style={{ wordBreak: 'break-all' }}>{project.root}</code>
                  <span className="muted">
                    {project.configLabel === '' ? '没有可用的默认构建配置' : project.configLabel}
                    {project.configError === undefined ? '' : ` · ${project.configError}`}
                  </span>
                  <span className="row">
                    <button type="button" onClick={() => void openOverview(project.root)}>工程概览</button>
                    <button type="button" onClick={() => void focusProject(project.root)}>开发会话</button>
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </main>
    </div>
  )
}
