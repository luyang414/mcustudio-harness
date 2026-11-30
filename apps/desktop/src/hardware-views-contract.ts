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

export interface HardwareViewPack {
  readonly skillId: string
  readonly version: string
  readonly fingerprint: string
}

export interface HardwarePackIdentity extends HardwareViewPack {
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

export type HardwareParameterType = 'enum' | 'integer' | 'boolean' | 'string' | 'table' | 'list'

export interface HardwareParameter {
  readonly key: string
  readonly label: string
  readonly type: HardwareParameterType
  readonly defaultValue: unknown
  readonly overrideValue?: unknown
  readonly effectiveValue: unknown
  readonly valueSource: 'template' | 'override' | 'project' | 'unknown'
  readonly removed: boolean
  readonly group?: string
  readonly unit?: string
  readonly options?: readonly { readonly value: string; readonly label: string }[]
}

export interface HardwarePeripheralModule {
  readonly key: string
  readonly label: string
  readonly parameters: readonly HardwareParameter[]
}

export interface HardwarePeripheralInstance {
  readonly name: string
  readonly ipType: string
  readonly profile: string
  readonly rccSource: string
  readonly modules: readonly HardwarePeripheralModule[]
}

export interface HardwarePeripheralView {
  readonly pack: HardwareViewPack
  readonly instances: readonly HardwarePeripheralInstance[]
}

export interface HardwareClockOption {
  readonly value: string | number
  readonly label: string
  readonly source?: string
  readonly factor?: number
  readonly hz?: number
  readonly bit?: number
  readonly reserved?: boolean
}

export interface HardwareClockNode {
  readonly id: string
  readonly kind: string
  readonly label?: string
  readonly parent?: string
  readonly formula?: string
  readonly inid?: string
  readonly control?: string
  readonly field?: string
  readonly fixedFactor?: number
  readonly fixedHz?: number
  readonly mode?: string
  readonly options?: readonly HardwareClockOption[]
  readonly limits?: Readonly<Record<string, unknown>>
  readonly constraints?: Readonly<Record<string, unknown>>
}

export interface HardwareClockSelection {
  readonly instance: string
  readonly consumerPath: readonly string[]
  readonly activePath: readonly string[] | null
  readonly values: Readonly<Record<string, number | null>>
}

export interface HardwareClockView {
  readonly pack: HardwareViewPack
  readonly nodes: readonly HardwareClockNode[]
  readonly layout?: { readonly trunk: string; readonly buses?: readonly string[] }
  readonly formulas: Readonly<Record<string, string>>
  readonly inputs?: Readonly<Record<string, string | number>>
  readonly values: Readonly<Record<string, number | null>>
  readonly valid?: Readonly<Record<string, boolean | null>>
  readonly sourceConflicts?: Readonly<Record<string, string>>
  readonly selected: HardwareClockSelection | null
  readonly paths: readonly HardwareClockSelection[]
}

export interface HardwareSourceEvidenceMatch {
  readonly path: string
  readonly line: number
  readonly text: string
}

export interface HardwareSourceEvidence {
  readonly status: 'detected' | 'not-detected' | 'unavailable'
  readonly instance: 'USART1'
  readonly files: readonly string[]
  readonly matches: readonly HardwareSourceEvidenceMatch[]
  readonly baudRate?: number
  readonly txPin?: string
  readonly rxPin?: string
  readonly buildTarget?: string
  readonly problem?: string
}

export interface HardwarePinView {
  readonly pack: HardwarePackIdentity
  readonly device: { readonly part: string; readonly package: string }
  readonly pins: readonly HardwarePin[]
  readonly health: HardwarePackHealth
  readonly source: 'session' | 'project'
  readonly sessionId?: string
  readonly projectRoot: string
}

export interface HardwareViews extends HardwarePinView {
  readonly peripheral: HardwarePeripheralView
  readonly clock: HardwareClockView
  readonly sourceEvidence: HardwareSourceEvidence
  /** Project clock-section revision used to reject stale view responses. */
  readonly clockRevision?: string | null
  /** 当前工程锁指向的包；仅用于会话快照与工程版本的对照。 */
  readonly projectPack?: HardwareViewPack
}

export interface HardwareViewsApi {
  views(sessionId: string): Promise<HardwareViews>
  projectViews(projectRoot: string): Promise<HardwareViews>
  /** 只扫描工程源码证据，不重新加载引脚、外设或时钟视图。 */
  projectSourceEvidence(projectRoot: string): Promise<HardwareSourceEvidence>
  onChanged(sessionId: string, listener: () => void): () => void
}
