function replace(text, before, after) {
  if (text.indexOf(before) < 0 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error(`Record-content overlay no longer matches: ${before}`)
  return text.replace(before, after)
}

const button = (value, seq, justify, visible = value, label = '查看完整内容') => `{(globalThis as any).__DSH_RECORD_CONTENT__?.visible?.(${visible}) && <span data-local-record-content="" style={{ display: 'flex', justifyContent: ${justify}, margin: '2px 0 4px' }}><Button variant="ghost" size="sm" onClick={() => { void (globalThis as any).__DSH_RECORD_CONTENT__.open(${value}, ${seq}) }}>${label}</Button></span>}`
const taskButton = button('subagentTask', 'undefined', "'flex-start'", 'subagentTask', '查看完整任务')

export function localMcuEvidenceDefinitionSource(text) {
  return replace(text, 'messageId: event.data.message.id,', 'messageId: event.data.message.id,\n      localMcuEvidence: (event.data as any).localMcuEvidence,')
}

/** Decorate the upstream keyed Chat seat; all existing renderers and folds remain intact. */
export function localRecordContentChatSource(text) {
  const action = button('routedNode', '(routedNode.data as any).finalNode?.seq ?? (routedNode.data as any).root?.seq ?? routedNode.anchorSeq', "['user', 'steering'].includes(routedNode.kind) ? 'flex-end' : 'flex-start'",
    'subagentTask === undefined ? routedNode.data : (toolRoot && \'kind\' in toolRoot ? [toolRoot.meta, toolRoot.content] : undefined)')
    .replace('{(globalThis', "{['user', 'steering', 'context', 'assistant-step', 'tool-call'].includes(routedNode.kind) && (globalThis")
  text = replace(text, "import { JsonBlock } from '@deepseek-ai/dsh-client-ui-primitives'", "import { Button, JsonBlock } from '@deepseek-ai/dsh-client-ui-primitives'")
  text = replace(text, '  const routedOwner = ', `  const toolRoot = routedNode.kind === 'tool-call' ? routedNode.data.root : undefined
  const taskArguments = toolRoot?.name !== 'subagent' ? undefined : 'kind' in toolRoot ? toolRoot.call?.argsRaw : toolRoot.phase === 'start' ? toolRoot.argsRaw : undefined
  const subagentTask = (globalThis as any).__DSH_RECORD_CONTENT__?.subagentTask?.(taskArguments)
  const routedOwner = `)
  text = replace(text, "      {renderSlot('conversation.chat.node', routedOwner, {", `${action}\n      ${taskButton}\n      {renderSlot('conversation.chat.node', routedOwner, {`)
  return replace(text, '      })}\n    </div>', `      })}
      {routedNode.kind === 'assistant-step' && groupPart !== 'reasoning' && (() => {
        const bridge = (globalThis as any).__DSH_RECORD_CONTENT__
        const raw = (routedNode.data.finalNode as any)?.localMcuEvidence
        const rows = bridge?.mcuEvidence(raw, t) ?? []
        if (rows.length === 0) return null
        const sessionId = raw.find((item: any) => item.observation?.evidence?.length)?.observation.evidence[0].sessionId
        return <details open data-local-mcu-evidence="" style={{ border: '1px solid currentColor', borderRadius: 8, margin: '8px 0', padding: '8px 12px' }}>
          <summary>{t('mcuEvidence.title')} · {t('mcuEvidence.source')}</summary>
          <ul style={{ margin: '8px 0 0', paddingInlineStart: 20 }}>
            {[...new Set(rows.map((row: any) => row.stage))].map(stage => <li key={stage}>
              <strong>{stage}</strong>
              <ul style={{ margin: '4px 0 8px', paddingInlineStart: 20 }}>
                {rows.filter((row: any) => row.stage === stage).map((row: any) => <li key={row.id}>
                  <strong>{row.title}</strong>　{row.value ?? row.status}
                  <div><small>{t('mcuEvidence.reasonLabel')} · {row.reason}</small></div>
                  {row.details.map((ref: any) => <Button key={ref.recordId} variant="ghost" size="sm" onClick={() => { void bridge.openMcuEvidence(sessionId, { localContent: ref }) }}>{t('mcuEvidence.viewReceipt')}</Button>)}
                </li>)}
              </ul>
            </li>)}
          </ul>
          {sessionId && <Button variant="ghost" size="sm" onClick={() => bridge.previewMcuEvidence(sessionId, routedNode.data.finalNode?.messageId, t)}>{t('mcuEvidence.save')}</Button>}
        </details>
      })()}
    </div>`)
}

/** Use the existing selected-record inspector instead of duplicating the ledger. */
export function localRecordContentTrajectorySource(text) {
  text = replace(text, 'import {\n  CodeBlock,', 'import {\n  Button,\n  CodeBlock,')
  const report = button('selected.cell', 'selected.cell.resultSeq ?? selected.cell.sourceSeq', "'flex-start'",
    'subagentTask === undefined ? selected.cell : selected.cell.outputDetail')
  return replace(text, 'aria-labelledby={`trajectory-detail-${activeTab}`}\n          >', `aria-labelledby={\`trajectory-detail-\${activeTab}\`}\n          >
            {selected !== undefined && (() => {
              const subagentTask = selected.cell.kind === 'tool' ? (globalThis as any).__DSH_RECORD_CONTENT__?.subagentTask?.(selected.cell.inputDetail) : undefined
              return <>${report}${taskButton}</>
            })()}`)
}
