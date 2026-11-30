import { useEffect, useMemo, useState } from 'react'
import type { KnowledgeSkillsView } from '../../../src/knowledge-skills-contract'
import type {
  ProjectGeneratorImportRequest,
  ProjectGeneratorPin,
  ProjectGeneratorReceipt,
} from '../../../src/project-generator-contract'
import type { McuDesktopApi } from '../api'
import styles from './ProjectWorkspaceView.module.css'

export function ProjectGeneratorCard({ projectRoot, knowledge }: { readonly projectRoot: string; readonly knowledge?: KnowledgeSkillsView | undefined }) {
  const [view, setView] = useState<KnowledgeSkillsView | undefined>(knowledge)
  const [loadError, setLoadError] = useState<string>()
  const [pinKey, setPinKey] = useState('')
  const [packageName, setPackageName] = useState('')
  const [library, setLibrary] = useState<'HAL' | 'LL'>('HAL')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [importPreview, setImportPreview] = useState<{ request: ProjectGeneratorImportRequest; result: ProjectGeneratorReceipt }>()
  const [importResult, setImportResult] = useState<ProjectGeneratorReceipt>()
  const [applied, setApplied] = useState<ProjectGeneratorReceipt>()

  useEffect(() => {
    if (knowledge !== undefined) {
      setView(knowledge)
      setLoadError(undefined)
      return undefined
    }
    let cancelled = false
    const api = window.mcuDesktop?.mcu
    if (api === undefined) {
      setLoadError('当前桌面版本未提供生成器接口。')
      return undefined
    }
    api.knowledgeSkills.list().then(value => {
      if (!cancelled) setView(value)
    }).catch((cause: unknown) => {
      if (!cancelled) setLoadError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { cancelled = true }
  }, [knowledge])

  const candidates = useMemo(() => (view?.installed ?? []).filter(skill => skill.generator !== undefined), [view])
  const selected = candidates.find(skill => `${skill.skillId}\u0000${skill.version}\u0000${skill.contentFingerprint}` === pinKey)
    ?? candidates[0]
  const pin: ProjectGeneratorPin | undefined = selected === undefined ? undefined : {
    skillId: selected.skillId,
    version: selected.version,
    contentFingerprint: selected.contentFingerprint,
  }
  const generatorReady = selected !== undefined && selected.problem === undefined

  useEffect(() => {
    setImportPreview(undefined)
    setImportResult(undefined)
    setApplied(undefined)
  }, [library, packageName, projectRoot, selected])

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy || pin === undefined) return
    setBusy(true)
    setError(undefined)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const api: McuDesktopApi['mcu']['projectGenerator'] | undefined = window.mcuDesktop?.mcu.projectGenerator

  return (
    <section className={styles.card}>
      <div className={styles.cardHeader}>
        <h2>导入工程配置</h2>
        {candidates.length > 0 ? (
          <select value={pinKey || (pin === undefined ? '' : `${pin.skillId}\u0000${pin.version}\u0000${pin.contentFingerprint}`)}
            onChange={event => setPinKey(event.currentTarget.value)}>
            {candidates.map(skill => (
              <option key={`${skill.skillId}\u0000${skill.version}\u0000${skill.contentFingerprint}`}
                value={`${skill.skillId}\u0000${skill.version}\u0000${skill.contentFingerprint}`}>
                {skill.skillId} {skill.version}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      {loadError === undefined ? null : <p className={styles.error} role="alert">{loadError}</p>}
      {candidates.length === 0 && loadError === undefined ? <p className={styles.note}>已安装知识包中没有带生成器的版本。</p> : null}
      {candidates.length > 0 && !generatorReady && loadError === undefined
        ? <p className={styles.note}>当前版本内容校验失败，请在「知识库」中查看。</p> : null}
      {api === undefined ? <p className={styles.note}>生成器接口不可用。</p> : null}
      <div className={styles.formGrid}>
        <label>封装<input value={packageName} onChange={event => setPackageName(event.currentTarget.value)} /></label>
        <label>库<select value={library} onChange={event => setLibrary(event.currentTarget.value as 'HAL' | 'LL')}>
          <option value="HAL">HAL</option><option value="LL">LL</option>
        </select></label>
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={busy || pin === undefined || api === undefined || !generatorReady}
          onClick={() => void run(async () => {
            const importRequest: ProjectGeneratorImportRequest = {
              projectRoot, library, ...(packageName === '' ? {} : { package: packageName }),
            }
            const next = await api!.import({ pin: pin!, request: importRequest })
            setImportPreview({ request: importRequest, result: next })
            setImportResult(next)
          })}>从 .mcustudio 导入</button>
      </div>
      {error === undefined ? null : <p className={styles.error} role="alert">{error}</p>}
      {importResult === undefined || importPreview === undefined ? null : (
        <>
          <pre className={styles.note}>{JSON.stringify({
            status: importResult['status'],
            baseSha256: importResult['existingSha256'],
            configuratorSha256: importResult['configuratorSha256'],
            hardware: importResult['projectDescriptor'],
          }, null, 2)}</pre>
          <div className={styles.actions}>
            <button type="button" disabled={busy || pin === undefined || api === undefined || !generatorReady}
              onClick={() => void run(async () => {
                const preview = importPreview.result
                const existingSha256 = preview['existingSha256']
                const configuratorSha256 = preview['configuratorSha256']
                setApplied(await api!.applyImport({
                  pin: pin!,
                  request: {
                    ...importPreview.request,
                    expectedSha256: typeof existingSha256 === 'string' ? existingSha256 : null,
                    ...(typeof configuratorSha256 === 'string' ? { expectedConfiguratorSha256: configuratorSha256 } : {}),
                  },
                }))
              })}>应用到 mcustudio.json</button>
          </div>
        </>
      )}
      {applied === undefined ? null : <p className={styles.note}>已写入 mcustudio.json：{String(applied['wrote'])}</p>}
    </section>
  )
}
