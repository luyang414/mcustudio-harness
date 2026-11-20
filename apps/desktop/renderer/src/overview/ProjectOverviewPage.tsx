/**
 * MCU Studio 工程概览（独立页面/窗口）。
 *
 * 与通用 Coding 首页保持分离：这里只读当前工程的登记身份、构建配置与最近
 * 构建记录；结论仍来自操作 Host，不从本地缓存或 URL 重新计算。
 */
import { useCallback, useEffect, useState } from 'react'
import type { BuildSummaryView } from '@agent-desktop/desktop-protocol'
import type { BuildConfigInfo } from '../api'

interface OverviewInfo { root: string; projectId: string }

function baseName(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
}

export function ProjectOverviewPage() {
  const [info, setInfo] = useState<OverviewInfo>()
  const [config, setConfig] = useState<BuildConfigInfo>()
  const [records, setRecords] = useState<readonly BuildSummaryView[]>([])
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const api = window.mcuDesktop.mcu
      const [overview, buildConfig, listed] = await Promise.all([
        api.overviewInfo(),
        api.configInfo(),
        api.listOperations({ limit: 10 }),
      ])
      setInfo(overview)
      setConfig(buildConfig)
      setRecords(listed.records)
      setError(undefined)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '读取工程概览失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const openDetail = (operationId: string): void => {
    void window.mcuDesktop.mcu.openBuildWindow(operationId)
  }

  return (
    <div className="app" data-project-overview="">
      <header className="topbar">
        <div className="brand">MCU Studio · 工程概览</div>
        <span className="muted">{info === undefined ? '读取工程…' : baseName(info.root)}</span>
        <span className="spacer" />
        <button type="button" disabled={loading} onClick={() => void load()}>刷新</button>
        <button type="button" onClick={() => void window.mcuDesktop.mcu.openBuildWindow()}>构建记录</button>
      </header>
      {error === undefined ? null : <div className="banner error">{error}</div>}
      <main className="layout">
        <div className="column">
          <section className="panel">
            <header className="panel-head"><h2>工程</h2></header>
            <div className="stack">
              <p className="muted">工程根<code style={{ display: 'block', marginTop: 4, wordBreak: 'break-all' }}>{info?.root ?? '未取得'}</code></p>
              <p className="muted">工程身份 <code>{info?.projectId ?? '未取得'}</code></p>
              <p className="muted">
                构建配置：{config === undefined ? '读取中…'
                  : config.available === true ? `${config.displayName ?? config.configId ?? '构建配置'} @${config.revision ?? '?'}`
                    : `不可用：${config.reason ?? '未知原因'}`}
              </p>
              <p className="muted">工程文件、SDK 与工具链以本机登记和构建记录为准；此页不自行推断。</p>
            </div>
          </section>
          <section className="panel">
            <header className="panel-head"><h2>最近构建</h2><span className="muted">{records.length} 条</span></header>
            <div className="stack">
              {records.length === 0 ? <p className="muted">还没有构建记录。</p> : records.map(record => (
                <div key={record.operationId} className="row" data-overview-operation={record.operationId}>
                  <code>{record.shortId}</code>
                  <span className="muted">{record.configLabel}</span>
                  <span>{record.lifecycleLabel}</span>
                  {record.outcomeLabel === undefined ? null : <span>{record.outcomeLabel}</span>}
                  {record.hexAvailable ? <span style={{ color: '#0f7b3f' }}>可用 HEX</span> : null}
                  <span className="spacer" />
                  <button type="button" onClick={() => openDetail(record.operationId)}>查看详情</button>
                </div>
              ))}
            </div>
          </section>
        </div>
      </main>
    </div>
  )
}
