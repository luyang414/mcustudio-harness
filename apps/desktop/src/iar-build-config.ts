import { dirname, relative } from 'node:path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { nativeOutput, nativeTarget, projectPath, readBuildInput, record, type NativeBuildPlan } from './native-build-paths.js'

function nodes(value: unknown): Record<string, unknown>[] {
  return (Array.isArray(value) ? value : [value]).filter(record)
}

export function readIarProject(root: string, entry: string) {
  const { input, source } = readBuildInput(root, root, entry)
  if (/<\s*!(?:DOCTYPE|ENTITY)\b/iu.test(source) || XMLValidator.validate(source) !== true) {
    throw new Error('IAR 工程 XML 无效或包含不支持的声明。')
  }
  const document: unknown = new XMLParser({ parseTagValue: false, maxNestedTags: 64 }).parse(source)
  if (!record(document) || !record(document.project)) throw new Error('找不到 IAR project 节点。')
  const all = nodes(document.project.configuration)
  const configurations = new Map<string, Record<string, unknown>[]>()
  for (const config of all) {
    if (!nativeTarget(config.name)) continue
    const key = config.name.toLowerCase()
    const grouped = configurations.get(key) ?? []
    grouped.push(config)
    configurations.set(key, grouped)
  }
  const available = [...configurations.values()].flatMap(group => {
    const config = group[0]
    return group.length === 1 && config !== undefined && nativeTarget(config.name)
      && record(config.toolchain) && config.toolchain.name === 'ARM' ? [{ name: config.name, config }] : []
  })
  return { input, configurations: available }
}

export function iarBuildPlan(root: string, cwd: string, entry: string, target: string): NativeBuildPlan {
  const { input, configurations } = readIarProject(root, entry)
  const projectDir = dirname(input.path)
  if (!/\.ewp$/iu.test(input.path)) throw new Error('IAR 入口必须是 .ewp 文件。')
  const config = configurations.find(item => item.name === target)?.config
  if (config === undefined) throw new Error('找不到唯一的 IAR ARM Configuration ' + target)
  const general = nodes(config.settings).filter(settings => settings.name === 'General')
  if (general.length !== 1 || !record(general[0]?.data)) throw new Error('IAR Configuration 缺少唯一的 General 设置。')
  const options = nodes(general[0].data.option)
  const directories = new Map<string, string>()
  for (const key of ['ExePath', 'ObjPath', 'ListPath', 'BrowseInfoPath']) {
    const values = options.filter(option => option.name === key).map(option => option.state)
    if (values.length === 0 && key !== 'ExePath') continue
    const value = values[0]
    if (values.length !== 1 || typeof value !== 'string' || value === '') throw new Error('IAR 输出设置无效 ' + key)
    const expanded = value.replace(/^\$PROJ_DIR\$(?=[/\\]|$)/u, () => projectDir)
    const path = projectPath(root, projectDir, expanded)
    directories.set(key, nativeOutput(root, projectDir, path, [input]))
  }
  const entryArgument = relative(cwd, input.path)
  if (entryArgument.trimStart().startsWith('-')) throw new Error('IAR 工程文件名与命令选项冲突。')

  // Explicit linker / converter names are accepted inside the declared executable directory only.
  for (const settings of nodes(config.settings)) {
    if (!record(settings.data)) continue
    for (const option of nodes(settings.data.option)) {
      if (option.name !== 'IlinkOutputFile' && option.name !== 'OOCOutputFile') continue
      const value = option.state
      if (value === '' || value === undefined) continue
      if (typeof value !== 'string' || /[/\\:$\p{Cc}]/u.test(value)) {
        throw new Error('无法将 IAR 产物定位到 ExePath ' + String(option.name))
      }
      projectPath(root, directories.get('ExePath')!, value)
    }
  }
  return { argv: [entryArgument, '-make', target, '-log', 'all'], outputDirectory: directories.get('ExePath')!, inputFiles: [input] }
}
