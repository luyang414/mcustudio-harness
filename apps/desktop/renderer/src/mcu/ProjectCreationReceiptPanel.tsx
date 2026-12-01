import { useEffect, useState } from 'react'
import type { ProjectCreationApi, ProjectCreationReceipt } from '../../../src/project-creation-ui'
import { ProjectCreationReceiptView, loadProjectCreationReceipt } from './ProjectCreationDialog'

function desktopCreationApi(): ProjectCreationApi | undefined {
  if (typeof window === 'undefined') return undefined
  return window.mcuDesktop?.mcu.projectCreation
}

export function useProjectCreationReceipt(
  projectRoot: string | undefined,
  api: ProjectCreationApi | undefined = desktopCreationApi(),
): ProjectCreationReceipt | null {
  const [loaded, setLoaded] = useState<{ projectRoot: string; receipt: ProjectCreationReceipt | null }>()
  useEffect(() => {
    if (projectRoot === undefined || projectRoot === '' || api === undefined) return
    let current = true
    void loadProjectCreationReceipt(api, projectRoot).then(receipt => {
      if (current) setLoaded({ projectRoot, receipt })
    })
    return () => { current = false }
  }, [projectRoot, api])
  return loaded !== undefined && loaded.projectRoot === projectRoot ? loaded.receipt : null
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
