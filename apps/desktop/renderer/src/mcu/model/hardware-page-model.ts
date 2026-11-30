/**
 * 硬件页面的纯前端视图模型。
 *
 * 这里只放 renderer 需要的、已经解析好的只读数据；不依赖 Host、IPC 或知识包路径。
 * 后续真实数据接入时由主进程把 T0 的 DTO 映射成这些模型即可。
 */

export type HardwareParameterType = 'enum' | 'integer' | 'boolean' | 'string' | 'table' | 'list'

export type HardwareValueSource = 'template' | 'override' | 'project' | 'unknown'

export interface HardwareParameterOption {
  readonly value: string
  readonly label: string
}

export interface HardwareParameterModel {
  readonly key: string
  readonly label: string
  readonly type: HardwareParameterType
  readonly defaultValue?: unknown
  readonly overrideValue?: unknown
  readonly effectiveValue: unknown
  readonly valueSource: HardwareValueSource
  /** removedParameters 命中的字段不进入渲染树。 */
  readonly removed?: boolean
  readonly group?: string
  readonly unit?: string
  readonly options?: readonly HardwareParameterOption[]
}

export interface HardwareModuleModel {
  readonly key: string
  readonly label: string
  readonly parameters: readonly HardwareParameterModel[]
}

export interface HardwarePeripheralInstanceModel {
  readonly name: string
  readonly ipType: string
  readonly profile: string
  readonly rccSource: string
  readonly modules: readonly HardwareModuleModel[]
}

export interface HardwarePackModel {
  readonly skillId: string
  readonly version: string
  readonly fingerprint: string
}

export interface HardwareDeviceModel {
  readonly part: string
  readonly package: string
}

export interface HardwarePeripheralModel {
  readonly pack: HardwarePackModel
  readonly device: HardwareDeviceModel
  readonly instances: readonly HardwarePeripheralInstanceModel[]
}

export interface HardwareClockOptionModel {
  readonly value: string | number
  readonly label: string
  readonly source?: string
  readonly factor?: number
  readonly hz?: number
  readonly bit?: number
  readonly reserved?: boolean
}

export interface HardwareClockNodeModel {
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
  readonly options?: readonly HardwareClockOptionModel[]
  readonly limits?: Readonly<Record<string, unknown>>
  readonly constraints?: Readonly<Record<string, unknown>>
}

export interface HardwareClockPathModel {
  readonly instance: string
  readonly consumerPath: readonly string[]
  /** null 表示上游活动路径没有完整证据。 */
  readonly activePath: readonly string[] | null
  /** 频率值统一使用 Hz；null 表示缺少输入。 */
  readonly values: Readonly<Record<string, number | null>>
}

export interface HardwareClockModel {
  readonly pack: HardwarePackModel
  readonly device: HardwareDeviceModel
  readonly nodes: readonly HardwareClockNodeModel[]
  readonly layout?: { readonly trunk: string; readonly buses?: readonly string[] }
  readonly formulas: Readonly<Record<string, string>>
  readonly inputs?: Readonly<Record<string, string | number>>
  readonly values?: Readonly<Record<string, number | null>>
  readonly valid?: Readonly<Record<string, boolean | null>>
  readonly sourceConflicts?: Readonly<Record<string, string>>
  readonly paths: readonly HardwareClockPathModel[]
}

export type HardwarePageTab = 'pins' | 'peripherals' | 'clock'
