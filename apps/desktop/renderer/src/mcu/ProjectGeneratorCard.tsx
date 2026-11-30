import { useEffect, useMemo, useState } from 'react'
import type { KnowledgeSkillsView } from '../../../src/knowledge-skills-contract'
import type {
  ProjectGeneratorImportRequest,
  ProjectGeneratorPin,
  ProjectGeneratorReceipt,
  ProjectGeneratorRequest,
  ProjectGeneratorToolchain,
} from '../../../src/project-generator-contract'
import type { McuDesktopApi } from '../api'
import styles from './ProjectWorkspaceView.module.css'

const TOOLCHAINS: readonly ProjectGeneratorToolchain[] = ['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake']

export function ProjectGeneratorCard({ projectRoot }: { readonly projectRoot: string }) {
  const [view, setView] = useState<KnowledgeSkillsView>()
  const [loadError, setLoadError] = useState<string>()
  const [pinKey, setPinKey] = useState('')
  const [projectDir, setProjectDir] = useState('')
  const [sdkDir, setSdkDir] = useState('')
  const [sdkVersion, setSdkVersion] = useState('')
  const [part, setPart] = useState('')
  const [packageName, setPackageName] = useState('')
  const [library, setLibrary] = useState<'HAL' | 'LL'>('HAL')
  const [toolchain, setToolchain] = useState<ProjectGeneratorToolchain>('MDK-ARM')
  const [projectName, setProjectName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [plan, setPlan] = useState<ProjectGeneratorReceipt>()
  const [planKey, setPlanKey] = useState('')
  const [result, setResult] = useState<ProjectGeneratorReceipt>()
  const [importPreview, setImportPreview] = useState<{ request: ProjectGeneratorImportRequest; result: ProjectGeneratorReceipt }>()
  const [importResult, setImportResult] = useState<ProjectGeneratorReceipt>()
  const [applied, setApplied] = useState<ProjectGeneratorReceipt>()

  useEffect(() => {
    let cancelled = false
    const api = window.mcuDesktop?.mcu
    if (api === undefined) {
      setLoadError('当前桌面版本未提供生成器接口。')
      return
    }
    api.knowledgeSkills.list().then(value => {
      if (!cancelled) setView(value)
    }).catch((cause: unknown) => {
      if (!cancelled) setLoadError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { cancelled = true }
  }, [])

  const candidates = useMemo(() => (view?.installed ?? []).filter(skill => skill.generator !== undefined), [view])
  const selected = candidates.find(skill => `${skill.skillId}\u0000${skill.version}\u0000${skill.contentFingerprint}` === pinKey)
    ?? candidates[0]
  const pin: ProjectGeneratorPin | undefined = selected === undefined ? undefined : {
    skillId: selected.skillId,
    version: selected.version,
    contentFingerprint: selected.contentFingerprint,
  }
  const request: ProjectGeneratorRequest = {
    projectRoot: projectDir,
    sdkRoot: sdkDir,
    sdkVersion,
    part,
    package: packageName,
    library,
    toolchain,
    projectName,
  }
  const requestKey = JSON.stringify(request)
  const generatorReady = selected !== undefined && selected.problem === undefined
  const pinId = pin === undefined ? '' : `${pin.skillId}\u0000${pin.version}\u0000${pin.contentFingerprint}`
  const activePlanKey = `${pinId}\u0000${requestKey}`

  useEffect(() => {
    setPlan(undefined)
    setPlanKey('')
    setResult(undefined)
    setImportPreview(undefined)
    setImportResult(undefined)
    setApplied(undefined)
  }, [activePlanKey, projectRoot])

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
        <h2>新建工程骨架</h2>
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
      {selected?.problem === undefined ? null : <p className={styles.error}>当前版本内容校验失败：{selected.problem}</p>}
      {api === undefined ? <p className={styles.note}>生成器接口不可用。</p> : null}
      <div className={styles.formGrid}>
        <label>工程名<input value={projectName} onChange={event => setProjectName(event.currentTarget.value)} /></label>
        <label>完整料号<input value={part} onChange={event => setPart(event.currentTarget.value)} /></label>
        <label>封装<input value={packageName} onChange={event => setPackageName(event.currentTarget.value)} /></label>
        <label>库<select value={library} onChange={event => setLibrary(event.currentTarget.value as 'HAL' | 'LL')}>
          <option value="HAL">HAL</option><option value="LL">LL</option>
        </select></label>
        <label>IDE<select value={toolchain} onChange={event => setToolchain(event.currentTarget.value as ProjectGeneratorToolchain)}>
          {TOOLCHAINS.map(id => <option key={id} value={id}>{id}</option>)}
        </select></label>
      </div>
      <div className={styles.formGrid}>
        <label>空工程目录<input value={projectDir} onChange={event => setProjectDir(event.currentTarget.value)} /></label>
        <button type="button" disabled={busy || api === undefined} onClick={() => void run(async () => {
          const picked = await api!.chooseProjectRoot()
          if (picked !== null) setProjectDir(picked)
        })}>选择目录</button>
        <label>SDK 根目录<input value={sdkDir} onChange={event => setSdkDir(event.currentTarget.value)} /></label>
        <button type="button" disabled={busy || api === undefined} onClick={() => void run(async () => {
          const picked = await api!.chooseSdkRoot()
          if (picked !== null) {
            setSdkDir(picked)
            const detected = /(\d+\.\d+\.\d+)/u.exec(picked)?.[1]
            if (detected !== undefined) setSdkVersion(detected)
          }
        })}>选择 SDK</button>
        <label>SDK 版本<input value={sdkVersion} onChange={event => setSdkVersion(event.currentTarget.value)} /></label>
      </div>
      <div className={styles.actions}>
        <button type="button" disabled={busy || pin === undefined || api === undefined || !generatorReady} onClick={() => void run(async () => {
          setPlan(undefined)
          setPlanKey('')
          setResult(undefined)
          const next = await api!.plan({ pin: pin!, request })
          setPlan(next)
          setPlanKey(activePlanKey)
        })}>{busy ? '处理中…' : '生成计划'}</button>
        <button type="button" disabled={busy || pin === undefined || api === undefined || !generatorReady || plan === undefined || planKey !== activePlanKey}
          onClick={() => void run(async () => {
            const planHash = plan?.['planHash']
            if (typeof planHash !== 'string') throw new Error('生成计划缺少 planHash。')
            setResult(await api!.create({ pin: pin!, request, planHash }) ?? undefined)
          })}>确认生成</button>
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
      {plan === undefined ? null : (
        <pre className={styles.note}>{JSON.stringify({ planHash: plan['planHash'], files: plan['files'], inputs: plan['inputs'], warnings: plan['warnings'], gaps: plan['gaps'] }, null, 2)}</pre>
      )}
      {result === undefined ? null : (
        <p className={styles.note}>生成完成：{String(result['projectRoot'] ?? '')}；mcustudio.json {result['configWritten'] === true ? '已写入' : '未写入'}</p>
      )}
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
