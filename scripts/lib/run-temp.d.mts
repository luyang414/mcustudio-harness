export declare function createRunTemp(kind: 'pack' | 'cdp', parent?: string): {
  path: string
  trackProcess(childPid: number): void
  dispose(): boolean
}
