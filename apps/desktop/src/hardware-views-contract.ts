/** 只读硬件视图的 renderer 契约；主进程从知识包读取并返回，不暴露包路径。 */

export type HardwarePinKind = 'gpio' | 'power' | 'ground' | 'nc' | 'reserved'

export interface HardwarePinFunction {
  readonly signal: string
  readonly value: string
  readonly af?: number
  readonly shareGroup?: string
}

export interface HardwarePin {
  readonly number: number
  readonly pad: string
  readonly port?: string
  readonly kind: HardwarePinKind
  readonly side: 'left' | 'right' | 'top' | 'bottom'
  readonly functions: readonly HardwarePinFunction[]
}

export interface HardwarePackIdentity {
  readonly skillId: string
  readonly version: string
  readonly fingerprint: string
  readonly distribution: string
}

export interface HardwarePackHealthCheck {
  readonly id: string
  readonly status: 'pass' | 'warn' | 'fail'
  readonly detail: string
}

export interface HardwarePackHealth {
  readonly status: 'ok' | 'warning' | 'error'
  readonly checks: readonly HardwarePackHealthCheck[]
  readonly counts: {
    readonly pins: number
    readonly gpioPins: number
    readonly instances: number
    readonly clockConsumers: number
  }
  readonly gaps: readonly string[]
}

export interface HardwarePinView {
  readonly pack: HardwarePackIdentity
  readonly device: { readonly part: string; readonly package: string }
  readonly pins: readonly HardwarePin[]
  readonly health: HardwarePackHealth
  readonly source: 'session' | 'project'
  readonly sessionId: string
  readonly projectRoot: string
}

export interface HardwareViewsApi {
  pin(sessionId: string): Promise<HardwarePinView>
}
