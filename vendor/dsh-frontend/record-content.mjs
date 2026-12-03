function replace(text, before, after) {
  if (text.indexOf(before) < 0 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error(`Record-content overlay no longer matches: ${before}`)
  return text.replace(before, after)
}

const button = (value, seq, justify, visible = value, label = '查看完整内容') => `{(globalThis as any).__DSH_RECORD_CONTENT__?.visible?.(${visible}) && <span data-local-record-content="" style={{ display: 'flex', justifyContent: ${justify}, margin: '2px 0 4px' }}><Button variant="ghost" size="sm" onClick={() => { void (globalThis as any).__DSH_RECORD_CONTENT__.open(${value}, ${seq}) }}>${label}</Button></span>}`
const taskButton = button('subagentTask', 'undefined', "'flex-start'", 'subagentTask', '查看完整任务')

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
  return text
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
