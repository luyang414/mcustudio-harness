import { useId } from 'react'
import { createPortal } from 'react-dom'
import type { KnowledgeSkillInstallPreview } from '../../../src/knowledge-skills-contract.js'
import css from './WorkspacePanels.module.css'
import { Button } from '../ui'

export function KnowledgeInstallDialog({ preview, busy, error, onCancel, onConfirm }: {
  preview: KnowledgeSkillInstallPreview
  busy: boolean
  error: string | undefined
  onCancel: () => void
  onConfirm: () => void
}) {
  const titleId = useId()
  const target = [preview.target, preview.parts?.join(', ')].filter(value => value !== undefined && value !== '').join(' · ')
  return createPortal(
    <div className={`${css.modalBackdrop} mcu-overlay`}
      onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel() }}
      onKeyDown={event => { if (event.key === 'Escape' && !busy) onCancel() }}>
      <section className={css.modal} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <p className={css.modalEyebrow}>知识库 Skill</p>
        <h3 id={titleId}>安装 {preview.title}</h3>
        <p className={css.modalLead}>安装到本机用户目录，当前工程不会自动锁定。</p>
        <dl className={css.modalMeta}>
          <dt>Skill</dt><dd><code>{preview.skillId}@{preview.version}</code></dd>
          {preview.packageId === undefined ? null : <><dt>知识包</dt><dd><code>{preview.packageId}</code></dd></>}
          {target === '' ? null : <><dt>目标</dt><dd>{target}</dd></>}
          {preview.capabilities.length === 0 ? null : <><dt>覆盖能力</dt><dd>{preview.capabilities.join(' · ')}</dd></>}
          {preview.contentFingerprint === undefined ? null : <><dt>内容指纹</dt><dd><code>{preview.contentFingerprint}</code></dd></>}
          <dt>来源</dt><dd>{preview.source === 'download' ? '在线目录' : preview.source === 'zip' || preview.source === '7z' ? '归档文件' : '本地目录'}</dd>
        </dl>
        <p className={css.modalStatus}><span className={css.modalCheck} aria-hidden="true">✓</span> 内容校验通过</p>
        {error === undefined ? null : <p className={css.detailsError} role="alert">{error}</p>}
        <div className={css.modalActions}>
          <Button disabled={busy} onClick={onCancel} autoFocus>取消</Button>
          <Button variant="primary" disabled={busy} onClick={onConfirm}>
            {busy ? '安装中…' : '安装'}
          </Button>
        </div>
      </section>
    </div>,
    document.body,
  )
}
