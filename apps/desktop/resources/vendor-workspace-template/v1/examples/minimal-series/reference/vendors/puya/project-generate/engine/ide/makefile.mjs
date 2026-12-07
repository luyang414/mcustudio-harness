import { posix } from 'node:path'

const rel = (base, target) => {
  if (base === '.') return target
  return posix.relative(base, target)
}

const objectName = (target) => target
  .replace(/^\.\.\//u, '')
  .replaceAll('/', '_')
  .replaceAll('\\', '_')
  .replace(/\.(?:c|s)$/iu, '.o')

const list = (items) => items.map((item) => `  ${item}`).join(' \\\n')

export function makefileContent(model, base = '.') {
  const sources = model.files
    .filter((file) => file.kind === 'file' && file.includeInProject && /\.c$/iu.test(file.target))
    .map((file) => rel(base, file.target))
  const assembly = model.files
    .filter((file) => file.kind === 'file' && file.includeInProject && /\.s$/iu.test(file.target))
    .map((file) => rel(base, file.target))
  const startup = model.files.find((file) => file.role === 'startup')
  const linker = model.files.find((file) => file.role === 'linker')
  const objects = [...sources, ...assembly].map((source) => `build/${objectName(source)}`)
  const includes = model.includes.map((path) => `-I${path}`).join(' ')
  const defines = model.defines.map((define) => `-D${define}`).join(' ')
  const target = model.request.projectName
  const ldscript = linker === undefined ? '' : rel(base, linker.target)
  const rules = [
    ...sources.map((source) => [
      `build/${objectName(source)}: ${source}`,
      '\t@mkdir -p $(dir $@)',
      '\t$(CC) $(CFLAGS) -c $< -o $@',
    ].join('\n')),
    ...assembly.map((source) => [
      `build/${objectName(source)}: ${source}`,
      '\t@mkdir -p $(dir $@)',
      '\t$(AS) $(ASFLAGS) -c $< -o $@',
    ].join('\n')),
  ].join('\n\n')
  return `TARGET = ${target}
BUILD_DIR = build
C_SOURCES = \\
${list(sources)}
ASM_SOURCES = \\
${list(assembly)}
OBJECTS = ${objects.join(' ')}

CC = arm-none-eabi-gcc
AS = arm-none-eabi-gcc
MCU = -mcpu=${model.codegen.core} -mthumb
C_DEFS = ${defines}
C_INCLUDES = ${includes}
CFLAGS = $(MCU) $(C_DEFS) $(C_INCLUDES) -Wall -Wextra -std=c11 -g -O0
ASFLAGS = $(MCU) -x assembler-with-cpp -g
LDSCRIPT = ${ldscript}
LDFLAGS = $(MCU) -T$(LDSCRIPT) --specs=nosys.specs -Wl,--gc-sections -Wl,-Map=$(BUILD_DIR)/$(TARGET).map

# On case-insensitive filesystems the built-in .S-to-.s rule can overwrite startup sources.
.SUFFIXES:
.PHONY: all clean

all: $(BUILD_DIR)/$(TARGET).elf

$(BUILD_DIR)/$(TARGET).elf: $(OBJECTS) $(LDSCRIPT)
	$(CC) $(OBJECTS) $(LDFLAGS) -o $@

${rules}

clean:
	rm -rf $(BUILD_DIR)
`
}

export function createMakefileFiles(model) {
  return new Map([[model.ide.projectFile, makefileContent(model, '.')]])
}
