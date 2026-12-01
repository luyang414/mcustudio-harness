const FIRST_BUILD_PROMPT = '帮我编译一下这个工程，告诉我结果，再说说接下来你能帮我做什么。'

interface ProjectSessionEntry {
  readonly buildAfterCreate: boolean
  readonly isCurrent: () => boolean
  readonly openFiles: () => void
  readonly modelReady: () => Promise<boolean>
  readonly input: () => {
    requestDraftInitialization(options: { prompt: string; whenDraftExists: 'keep' }): 'applied' | 'preserved' | 'blocked'
    submit(mode: 'queue'): void
  }
}

/** Pending work belongs to one window and the session selected by project creation. */
export function createProjectSessionEntry() {
  let pending: { sessionId: string; entry: ProjectSessionEntry } | undefined
  return {
    prepare(sessionId: string, entry: ProjectSessionEntry): () => void {
      const target = { sessionId, entry }
      pending = target
      return () => { if (pending === target) pending = undefined }
    },
    async enter(sessionId: string): Promise<void> {
      if (pending?.sessionId !== sessionId || !pending.entry.isCurrent()) return
      const { entry } = pending
      pending = undefined
      entry.openFiles()
      if (!entry.buildAfterCreate) return

      const ready = await entry.modelReady().catch(() => false)
      if (!entry.isCurrent()) return
      const input = entry.input()
      const draft = input.requestDraftInitialization({ prompt: FIRST_BUILD_PROMPT, whenDraftExists: 'keep' })
      if (draft === 'applied' && ready) input.submit('queue')
    },
  }
}
