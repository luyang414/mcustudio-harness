/** Bounded output collected so far; no exit status exists until the process settles. */
export interface CommandOutput {
  readonly stdout: string
  readonly stderr: string
  readonly truncated: boolean
}

export type CommandOutputListener = (output: CommandOutput) => void
