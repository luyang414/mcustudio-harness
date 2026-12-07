import { extname } from 'node:path'

const patterns = {
  '.s': {
    stackSize: /^([ \t]*Stack_Size[ \t]+EQU[ \t]+)(0x[\da-f]+)\b/imu,
    heapSize: /^([ \t]*Heap_Size[ \t]+EQU[ \t]+)(0x[\da-f]+)\b/imu,
  },
  '.ld': {
    stackSize: /^([ \t]*_Min_Stack_Size[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
    heapSize: /^([ \t]*_Min_Heap_Size[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
  },
  '.icf': {
    stackSize: /^([ \t]*define[ \t]+symbol[ \t]+__ICFEDIT_size_cstack__[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
    heapSize: /^([ \t]*define[ \t]+symbol[ \t]+__ICFEDIT_size_heap__[ \t]*=[ \t]*)(0x[\da-f]+)(?=[ \t]*;)/imu,
  },
}

const hexSize = (value) => `0x${value.toString(16).toUpperCase().padStart(8, '0')}`

export function patchMemorySizes(file, content) {
  const fields = patterns[extname(file.target).toLowerCase()]
  if (fields === undefined) return content
  return Object.entries(fields).reduce((text, [name, pattern]) =>
    text.replace(pattern, (_match, prefix) => `${prefix}${hexSize(file.patch[name])}`), content)
}

export function matchesMemorySizes(file, content) {
  const fields = patterns[extname(file.target).toLowerCase()]
  return fields !== undefined && Object.entries(fields).every(([name, pattern]) =>
    Number.parseInt(pattern.exec(content)?.[2], 16) === file.patch[name])
}
