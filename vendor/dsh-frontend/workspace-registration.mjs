import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const target = 'packages/api/workspace-controller/src/client/model.ts'

export const workspaceRegistrationOverlay = {
  targets: [target],

  apply(_file, source) {
    let text = replaceOnce(source,
      `  /** Host Workspace ids are never reused, so delayed data cannot resurrect a removed row. */
  private readonly removedIds = new Set<WorkspaceId>()`,
      `  /** Studio reuses ids for the same directory. Only an acknowledged registration can clear a removal. */
  private readonly registration = new Map<WorkspaceId, { sequence: number; removed: boolean }>()
  private registrationSequence = 0`)
    text = replaceOnce(text,
      `    const result = await this.remote.create(input)
    if (result.ok) this.upsert(result.value.workspace)`,
      `    const sequence = ++this.registrationSequence
    const result = await this.remote.create(input)
    if (result.ok) {
      const { workspace } = result.value
      if (this.commitRegistration(workspace.workspaceId, sequence, false)) this.upsert(workspace)
    }`)
    text = replaceOnce(text,
      `    const result = await this.remote.delete({ workspaceId })
    if (result.ok) this.remove(workspaceId, true)`,
      `    const sequence = ++this.registrationSequence
    const result = await this.remote.delete({ workspaceId })
    if (result.ok) this.remove(workspaceId, true, sequence)`)
    text = replaceOnce(text,
      `  private remove(workspaceId: WorkspaceId, immediate = false): void {
    this.removedIds.add(workspaceId)`,
      `  private commitRegistration(workspaceId: WorkspaceId, sequence: number, removed: boolean): boolean {
    const previous = this.registration.get(workspaceId)
    if (previous !== undefined && previous.sequence > sequence) return false
    this.registration.set(workspaceId, { sequence, removed })
    return true
  }

  private remove(workspaceId: WorkspaceId, immediate = false, sequence = ++this.registrationSequence): void {
    if (!this.commitRegistration(workspaceId, sequence, true)) return`)
    text = replaceOnce(text, '!this.removedIds.has(view.workspaceId)', 'this.registration.get(view.workspaceId)?.removed !== true')
    return replaceOnce(text, 'this.removedIds.has(view.workspaceId)', 'this.registration.get(view.workspaceId)?.removed === true')
  },
}
