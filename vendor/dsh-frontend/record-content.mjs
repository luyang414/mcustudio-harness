function replace(text, before, after) {
  if (text.indexOf(before) < 0 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error(`Record-content overlay no longer matches: ${before}`)
  return text.replace(before, after)
}

const button = (value, seq) => `{(globalThis as any).__DSH_RECORD_CONTENT__ && <button type="button" data-local-record-content="" onClick={() => { void (globalThis as any).__DSH_RECORD_CONTENT__.open(${value}, ${seq}) }}>查看完整内容</button>}`

/** Decorate the upstream keyed Chat seat; all existing renderers and folds remain intact. */
export function localRecordContentChatSource(text) {
  const action = button('routedNode', '(routedNode.data as any).finalNode?.seq ?? (routedNode.data as any).root?.seq ?? routedNode.anchorSeq')
    .replace('{(globalThis', "{['user', 'steering', 'context', 'assistant-step', 'tool-call'].includes(routedNode.kind) && (globalThis")
  return replace(text, "      {renderSlot('conversation.chat.node', routedOwner, {", `${action}\n      {renderSlot('conversation.chat.node', routedOwner, {`)
}

/** Use the existing selected-record inspector instead of duplicating the ledger. */
export function localRecordContentTrajectorySource(text) {
  return replace(text, 'aria-labelledby={`trajectory-detail-${activeTab}`}\n          >', `aria-labelledby={\`trajectory-detail-\${activeTab}\`}\n          >\n            {selected !== undefined && <>${button('selected.cell', 'selected.cell.resultSeq ?? selected.cell.sourceSeq')}</>}`)
}
