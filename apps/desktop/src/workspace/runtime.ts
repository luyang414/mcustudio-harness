import type { HostClient } from '../host-client.js'
import type { WorkspaceFileTransition } from '../scoped-workspace-files.js'
import { createWorkspaceFocusResume } from '../workspace-host.js'

export interface HostBinding {
  readonly root: string
  readonly projectKey: string
  readonly workspaceId: string
  readonly stateRoot: string
  readonly startupSessionId?: string
}

interface ActiveWorkspace {
  readonly client: HostClient
  readonly root: string
}

type FileTransition = WorkspaceFileTransition & {
  readonly frame: Electron.WebFrameMain
  revoked: boolean
}

export class WorkspaceRuntime {
  private active: ActiveWorkspace | undefined
  private readonly bindings = new WeakMap<HostClient, HostBinding>()
  private locked = false
  private transition: FileTransition | undefined
  private readonly focusResume: ReturnType<typeof createWorkspaceFocusResume>

  constructor(private readonly initialRoot: string, isFocused: (id: string) => boolean, resume: (id: string) => void) {
    this.focusResume = createWorkspaceFocusResume(() => this.busy, isFocused, resume)
  }

  get root(): string { return this.active?.root ?? this.initialRoot }
  get client(): HostClient { return this.current().client }
  get busy(): boolean { return this.locked }

  current(): ActiveWorkspace {
    if (this.active === undefined) throw new Error('Workspace Host has not been installed')
    return this.active
  }

  publish(client: HostClient, root = this.root): void {
    this.active = { client, root }
  }

  register(client: HostClient, binding: HostBinding): void {
    this.bindings.set(client, binding)
  }

  bindingFor(client: HostClient): HostBinding | undefined {
    return this.bindings.get(client)
  }

  setBusy(busy: boolean): void {
    this.locked = busy
    if (!busy) this.focusResume.onIdle()
  }

  requestFocusResume(windowId: string): void {
    this.focusResume.request(windowId)
  }

  beginFileTransition(transition: WorkspaceFileTransition & { readonly frame: Electron.WebFrameMain }): void {
    this.transition = { ...transition, revoked: false }
  }

  endFileTransition(committed: boolean): void {
    if (this.transition !== undefined) this.transition.revoked = !committed
    this.transition = undefined
  }

  fileTransitionFor(frame: Electron.WebFrameMain): Readonly<FileTransition> | undefined {
    return this.transition?.frame === frame ? this.transition : undefined
  }
}
