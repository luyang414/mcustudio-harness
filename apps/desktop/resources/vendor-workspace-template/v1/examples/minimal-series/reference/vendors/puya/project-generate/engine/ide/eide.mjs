import { makefileContent } from './makefile.mjs'

const groupFolder = (group) => ({
  name: group.name,
  files: group.files.map((path) => ({ path })),
  folders: [],
})

export function eideProject(model) {
  const linker = model.files.find((file) => file.role === 'linker')
  return `${JSON.stringify({
    name: model.request.projectName,
    type: 'ARM',
    dependenceList: [],
    srcDirs: [],
    virtualFolder: {
      name: '<virtual_root>',
      files: [],
      folders: model.groups.map(groupFolder),
    },
    outDir: '.',
    deviceName: model.target.device,
    targets: {
      [model.request.projectName]: {
        excludeList: [],
        toolchain: 'GCC',
        compileConfig: {
          cpuType: model.codegen.core === 'cortex-m4' ? 'Cortex-M4' : 'Cortex-M0+',
          floatingPointHardware: 'none',
          scatterFilePath: linker === undefined ? '' : linker.target.split('/').pop(),
          useCustomScatterFile: true,
          options: 'null',
        },
        custom_dep: {
          name: 'default',
          incList: model.includes,
          libList: [],
          defineList: model.defines,
        },
      },
    },
    version: '3.5',
  }, null, 2)}\n`
}

export function eideWorkspace(model) {
  return `${JSON.stringify({
    folders: [{ path: '.' }],
    settings: {
      'files.associations': { '*.s': 'asm' },
      'cmake.configureOnOpen': false,
    },
  }, null, 2)}\n`
}

export function createEideFiles(model) {
  return new Map([
    [model.ide.projectFile, eideWorkspace(model)],
    [model.ide.projectOptions, eideProject(model)],
    ['EIDE/Makefile', makefileContent(model, 'EIDE')],
  ])
}
