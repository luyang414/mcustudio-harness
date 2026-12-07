import { relativeFrom } from '../../contract/model.mjs'

const xmlEscape = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;')

const toIarPath = (value) => `$PROJ_DIR$\\${String(value).replaceAll('/', '\\')}`

export function iarProject(model) {
  const groups = model.groups.map((group) => [
    '  <group>',
    `    <name>${xmlEscape(group.name)}</name>`,
    ...group.files.map((file) => [
      '    <file>',
      `      <name>${xmlEscape(toIarPath(file))}</name>`,
      '    </file>',
    ].join('\n')),
    '  </group>',
  ].join('\n')).join('\n')
  const linker = model.files.find((file) => file.role === 'linker')
  const options = [
    `<option><name>OGChipSelectEditMenu</name><state>${xmlEscape(model.target.device)}</state></option>`,
    ...model.defines.map((define) => `<option><name>CCDefines</name><state>${xmlEscape(define)}</state></option>`),
    ...model.includes.map((path) => `<option><name>CCIncludePath2</name><state>${xmlEscape(toIarPath(path))}</state></option>`),
    ...(linker === undefined ? [] : [`<option><name>IlinkIcfFile</name><state>${xmlEscape(toIarPath(relativeFrom(model.ide.referenceBase, linker.target)))}</state></option>`]),
  ].join('\n    ')
  return `<?xml version="1.0" encoding="UTF-8"?>
<project>
  <fileVersion>3</fileVersion>
  <configuration>
    <name>Debug</name>
    <toolchain>ARM</toolchain>
    <settings>
      <name>General</name>
      <state>${xmlEscape(model.request.projectName)}</state>
    </settings>
    <settings>
      <name>ICCARM</name>
      <state></state>
    </settings>
    <settings>
      <name>ILINK</name>
      <state></state>
    </settings>
    ${options}
  </configuration>
${groups}
</project>
`
}

export function iarWorkspace(model) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<workspace>
  <project>
    <path>$WS_DIR$\\${xmlEscape(model.request.projectName)}.ewp</path>
  </project>
</workspace>
`
}

export function createIarFiles(model) {
  return new Map([
    [model.ide.projectFile, iarProject(model)],
    [model.ide.projectOptions, iarWorkspace(model)],
  ])
}
