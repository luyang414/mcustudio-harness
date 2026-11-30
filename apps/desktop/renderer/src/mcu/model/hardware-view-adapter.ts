/**
 * 主进程 DTO → 硬件页面视图模型。
 *
 * 只做字段映射，不读取知识包、不判断 ipType；外设和时钟渲染器共用同一份
 * `HardwarePeripheralModel` / `HardwareClockModel`。
 */
import type {
  HardwareClockView,
  HardwarePeripheralView,
  HardwareViews,
} from '../../../../src/hardware-views-contract.js'
import type {
  HardwareClockModel,
  HardwareClockNodeModel,
  HardwareClockPathModel,
  HardwareParameterModel,
  HardwarePeripheralInstanceModel,
  HardwarePeripheralModel,
} from './hardware-page-model.js'

function parameterModel(parameter: HardwarePeripheralView['instances'][number]['modules'][number]['parameters'][number]): HardwareParameterModel {
  return {
    key: parameter.key,
    label: parameter.label,
    type: parameter.type,
    defaultValue: parameter.defaultValue,
    effectiveValue: parameter.effectiveValue,
    valueSource: parameter.valueSource,
    removed: parameter.removed,
    ...(parameter.overrideValue === undefined ? {} : { overrideValue: parameter.overrideValue }),
    ...(parameter.group === undefined ? {} : { group: parameter.group }),
    ...(parameter.unit === undefined ? {} : { unit: parameter.unit }),
    ...(parameter.options === undefined ? {} : { options: parameter.options }),
  }
}

function instanceModel(instance: HardwarePeripheralView['instances'][number]): HardwarePeripheralInstanceModel {
  return {
    name: instance.name,
    ipType: instance.ipType,
    profile: instance.profile,
    rccSource: instance.rccSource,
    modules: instance.modules.map(module => ({
      key: module.key,
      label: module.label,
      parameters: module.parameters.map(parameterModel),
    })),
  }
}

export function peripheralModelFromView(view: HardwarePeripheralView, device: HardwareViews['device']): HardwarePeripheralModel {
  return {
    pack: view.pack,
    device,
    instances: view.instances.map(instanceModel),
  }
}

function clockNodeModel(node: HardwareClockView['nodes'][number]): HardwareClockNodeModel {
  return {
    id: node.id,
    kind: node.kind,
    ...(node.label === undefined ? {} : { label: node.label }),
    ...(node.parent === undefined ? {} : { parent: node.parent }),
    ...(node.formula === undefined ? {} : { formula: node.formula }),
    ...(node.inid === undefined ? {} : { inid: node.inid }),
    ...(node.control === undefined ? {} : { control: node.control }),
    ...(node.field === undefined ? {} : { field: node.field }),
    ...(node.fixedFactor === undefined ? {} : { fixedFactor: node.fixedFactor }),
    ...(node.fixedHz === undefined ? {} : { fixedHz: node.fixedHz }),
    ...(node.mode === undefined ? {} : { mode: node.mode }),
    ...(node.options === undefined ? {} : { options: node.options }),
    ...(node.limits === undefined ? {} : { limits: node.limits }),
    ...(node.constraints === undefined ? {} : { constraints: node.constraints }),
  }
}

function clockPathModel(path: HardwareClockView['paths'][number]): HardwareClockPathModel {
  return {
    instance: path.instance,
    consumerPath: path.consumerPath,
    activePath: path.activePath,
    values: path.values,
  }
}

export function clockModelFromView(view: HardwareClockView, device: HardwareViews['device']): HardwareClockModel {
  return {
    pack: view.pack,
    device,
    nodes: view.nodes.map(clockNodeModel),
    ...(view.layout === undefined ? {} : { layout: view.layout }),
    formulas: view.formulas,
    ...(view.inputs === undefined ? {} : { inputs: view.inputs }),
    values: view.values,
    ...(view.valid === undefined ? {} : { valid: view.valid }),
    ...(view.sourceConflicts === undefined ? {} : { sourceConflicts: view.sourceConflicts }),
    paths: (view.paths.length === 0 && view.selected != null ? [view.selected] : view.paths).map(clockPathModel),
  }
}
