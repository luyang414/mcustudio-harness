/**
 * Settings navigation grouping (McuStudio). Sections register only id/order/
 * label; this module maps the known product sections into the same three
 * groups used by ThinkRail's settings dialog. Unknown sections fall into a
 * trailing "other" group instead of disappearing.
 */

export type SettingsNavGroupId = 'agent' | 'interface' | 'system' | 'other'

export type SettingsNavLabelKey =
  | 'navGroup.agent'
  | 'navGroup.interface'
  | 'navGroup.system'
  | 'navGroup.other'

export interface SettingsNavGroup<T> {
  readonly id: SettingsNavGroupId
  readonly labelKey: SettingsNavLabelKey
  readonly rows: readonly T[]
}

const GROUP_ORDER: readonly { id: Exclude<SettingsNavGroupId, 'other'>; labelKey: SettingsNavLabelKey }[] = [
  { id: 'agent', labelKey: 'navGroup.agent' },
  { id: 'interface', labelKey: 'navGroup.interface' },
  { id: 'system', labelKey: 'navGroup.system' },
]

const GROUP_BY_SECTION: Readonly<Record<string, Exclude<SettingsNavGroupId, 'other'>>> = {
  // Agent: what the model can do and how it is reached.
  models: 'agent',
  'mcu-models': 'agent',
  providers: 'agent',
  'agent-presets': 'agent',
  'mcu-templates': 'agent',
  'mcu-mcp': 'agent',
  // Interface: how the conversation and terminal feel.
  general: 'interface',
  shell: 'interface',
  'mcu-chat': 'interface',
  'mcu-terminal': 'interface',
  'mcu-notifications': 'interface',
  // System: local runtime, storage and account.
  'mcu-environment': 'system',
  'mcu-data': 'system',
  'mcu-account': 'system',
  account: 'system',
  plugins: 'system',
  'archived-sessions': 'system',
}

/**
 * Split section rows into display groups while preserving the row order the
 * settings ledger already decided. Empty groups are omitted.
 * @param rows - ordered section rows projected from the settings.section slot.
 * @returns groups in Agent / Interface / System / Other order.
 */
export function settingsNavGroups<T extends { readonly id: string }>(
  rows: readonly T[],
): readonly SettingsNavGroup<T>[] {
  const buckets = new Map<SettingsNavGroupId, T[]>()
  for (const row of rows) {
    const group = GROUP_BY_SECTION[row.id] ?? 'other'
    const bucket = buckets.get(group)
    if (bucket === undefined) buckets.set(group, [row])
    else bucket.push(row)
  }
  const groups: SettingsNavGroup<T>[] = GROUP_ORDER.map(({ id, labelKey }) => ({
    id,
    labelKey,
    rows: buckets.get(id) ?? [],
  }))
  const other = buckets.get('other') ?? []
  if (other.length > 0) groups.push({ id: 'other', labelKey: 'navGroup.other', rows: other })
  return groups.filter(group => group.rows.length > 0)
}
