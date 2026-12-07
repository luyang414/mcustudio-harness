import { basename, extname } from 'node:path'
import { relativeFrom } from '../../contract/model.mjs'
import { fail } from '../errors.mjs'

const xmlEscape = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;')

const hex = (value) => `0x${Number(value).toString(16).toUpperCase().padStart(8, '0')}`
const fileTypes = { '.c': 1, '.s': 2, '.o': 3, '.lib': 4, '.cpp': 7 }

const toMdkPath = (value) => {
  const path = String(value).replaceAll('/', '\\')
  return path.startsWith('..') ? path : `.\\${path}`
}

function scatter(model, file) {
  const params = file.params ?? {}
  const load = params.loadRegion ?? 'LR_IROM1'
  const rom = params.rom ?? { base: '0x08000000', size: 0 }
  const ram = params.ram ?? { base: '0x20000000', size: 0 }
  return [
    `${load} ${rom.base} ${hex(rom.size)}  {`,
    `  ER_IROM1 ${rom.base} ${hex(rom.size)}  {`,
    '   *.o (RESET, +First)',
    '   *(InRoot$$Sections)',
    '   .ANY (+RO)',
    '  }',
    `  RW_IRAM1 ${ram.base} ${hex(ram.size)}  {`,
    '   .ANY (+RW +ZI)',
    '  }',
    '}',
    '',
  ].join('\n')
}

function groupXml(model) {
  return model.groups.map((group) => [
    '        <Group>',
    `          <GroupName>${xmlEscape(group.name)}</GroupName>`,
    '          <Files>',
    ...group.files.map((file) => [
      '            <File>',
      `              <FileName>${xmlEscape(file.split('/').pop())}</FileName>`,
      `              <FileType>${fileTypes[extname(file).toLowerCase()] ?? 5}</FileType>`,
      `              <FilePath>${xmlEscape(toMdkPath(file))}</FilePath>`,
      '            </File>',
    ].join('\n')),
    '          </Files>',
    '        </Group>',
  ].join('\n')).join('\n')
}

function renderNativeTemplate(model, file, template) {
  const values = { project: xmlEscape(model.request.projectName) }
  if (file.role === 'ide-project') {
    const linker = model.files.find((entry) => entry.role === 'linker')
    const { mdk, core } = model.codegen
    const algorithm = mdk.flashAlgorithm.replaceAll('/', '\\')
    const pathPrefix = `$$Device:${model.target.device}$`
    const flashSize = mdk.flashBytes.toString(16).toUpperCase().padStart(6, '0')
    Object.assign(values, {
      cpu: core === 'cortex-m4' ? 'Cortex-M4' : 'Cortex-M0+',
      fpu: mdk.fpu ? ' FPU2' : '',
      packid: xmlEscape(mdk.packId),
      packurl: xmlEscape(mdk.packUrl),
      flashdriver: xmlEscape(`UL2CM3(-S0 -C0 -P0 -FD20000000 -FC1000 -FN1 -FF0${basename(mdk.flashAlgorithm, '.FLM')} -FS08000000 -FL${flashSize} -FP0(${pathPrefix}${algorithm}))`),
      registerfile: xmlEscape(pathPrefix + mdk.registerFile.replaceAll('/', '\\')),
      svd: xmlEscape(pathPrefix + mdk.svd.replaceAll('/', '\\')),
      device: xmlEscape(model.target.device),
      flashsize: hex(model.target.memory.flashBytes),
      ramsize: hex(model.target.memory.ramBytes),
      defines: xmlEscape(model.defines.join(',')),
      includes: xmlEscape(model.includes.map((path) => path.replaceAll('/', '\\')).join(';')),
      scatter: xmlEscape(toMdkPath(relativeFrom(model.ide.referenceBase, linker.target))),
      groups: groupXml(model),
    })
  }
  for (const name of Object.keys(values)) {
    if (!template.includes(`{{${name}}}`)) {
      fail('invalid_input', `missing {{${name}}} in ${file.source.path}`, { field: 'files' })
    }
  }
  return template.replace(/\{\{([^{}]*)\}\}/g, (token, name) => {
    if (!Object.hasOwn(values, name)) fail('invalid_input', `unexpected ${token} in ${file.source.path}`, { field: 'files' })
    return values[name]
  })
}

export function createMdkFiles(model, readTemplate) {
  const output = new Map()
  for (const file of model.files) {
    if (file.generator === 'mdk-scatter') output.set(file.target, scatter(model, file))
    if (file.generator === 'ide:MDK-ARM') {
      output.set(file.target, renderNativeTemplate(model, file, readTemplate(file)))
    }
  }
  return output
}
