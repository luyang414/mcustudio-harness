import { useEffect, useState } from 'react'
import type { ProjectCreationApi, ProjectCreationReceipt } from '../../../src/project-creation-ui'
import { ProjectCreationReceiptView, loadProjectCreationReceipt } from './ProjectCreationDialog'
import css from './ProjectCreationDialog.module.css'

function desktopCreationApi(): ProjectCreationApi | undefined {
  if (typeof window === 'undefined') return undefined
  const desktop = window.mcuDesktop as unknown as { mcu?: { projectCreation?: ProjectCreationApi } } | undefined
  return desktop?.mcu?.projectCreation
}

export function useProjectCreationReceipt(
  projectRoot: string | undefined,
  api: ProjectCreationApi | undefined = desktopCreationApi(),
): ProjectCreationReceipt | null {
  const [receipt, setReceipt] = useState<ProjectCreationReceipt | null>(null)
  useEffect(() => {
    let current = true
    if (projectRoot === undefined || projectRoot === '' || api === undefined) {
      setReceipt(null)
      return () => { current = false }
    }
    void loadProjectCreationReceipt(api, projectRoot).then(value => { if (current) setReceipt(value) })
    return () => { current = false }
  }, [projectRoot, api])
  return receipt
}

/** 工程页重开时从 mcustudio.json 回执读取。 */
export function ProjectCreationReceiptPanel({ projectRoot, api, receipt: provided }: {
  readonly projectRoot: string
  readonly api?: ProjectCreationApi | undefined
  /** 测试/宿主已有回执时可跳过读取；正式路径由 projectRoot 读取。 */
  readonly receipt?: ProjectCreationReceipt | null | undefined
}) {
  const loaded = useProjectCreationReceipt(projectRoot, api)
  const receipt = provided === undefined ? loaded : provided
  return receipt === null ? null : <ProjectCreationReceiptView receipt={receipt} />
}

/** DSH 会话顶部的紧凑回执入口，展开后显示与工程页相同的结构化回执。 */
export function ProjectCreationReceiptAction({ workspaceRoot, api, receipt: provided }: {
  readonly workspaceRoot?: string
  readonly api?: ProjectCreationApi | undefined
  readonly receipt?: ProjectCreationReceipt | null | undefined
}) {
  const loaded = useProjectCreationReceipt(workspaceRoot, api)
  const receipt = provided === undefined ? loaded : provided
  if (receipt === null) return null
  return <details className={css.headerReceipt}>
    <summary>创建回执</summary>
    <ProjectCreationReceiptView receipt={receipt} />
  </details>
}
