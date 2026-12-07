const list = (items, indent = '  ') => items.map((item) => `${indent}${item}`).join('\n')

export function cmakeContent(model) {
  const sources = model.files
    .filter((file) => file.kind === 'file' && file.includeInProject && /\.(?:c|s)$/iu.test(file.target))
    .map((file) => file.target)
  const linker = model.files.find((file) => file.role === 'linker')
  const defines = model.defines.map((define) => `    ${define}`).join('\n')
  const includes = model.includes.map((path) => `    ${path}`).join('\n')
  const linkerScript = linker === undefined ? '' : `    -T\${CMAKE_SOURCE_DIR}/${linker.target}`
  return `cmake_minimum_required(VERSION 3.20)
project(${model.request.projectName} C ASM)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_EXECUTABLE_SUFFIX ".elf")

add_executable(\${PROJECT_NAME}
${list(sources, '  ')}
)

target_include_directories(\${PROJECT_NAME} PRIVATE
${includes}
)

target_compile_definitions(\${PROJECT_NAME} PRIVATE
${defines}
)

target_compile_options(\${PROJECT_NAME} PRIVATE
    -mcpu=${model.codegen.core}
    -mthumb
    -Wall
    -Wextra
    -g
    -O0
)

target_link_options(\${PROJECT_NAME} PRIVATE
    -mcpu=${model.codegen.core}
    -mthumb
    --specs=nosys.specs
    -Wl,--gc-sections
${linkerScript}
)
`
}

export function cmakePresets(model) {
  return `${JSON.stringify({
    version: 6,
    configurePresets: [{
      name: 'default',
      displayName: `${model.request.projectName} default`,
      generator: 'Ninja',
      binaryDir: '${sourceDir}/build',
      cacheVariables: {
        CMAKE_TOOLCHAIN_FILE: '${sourceDir}/cmake/arm-none-eabi.cmake',
      },
    }],
    buildPresets: [{ name: 'default', configurePreset: 'default' }],
  }, null, 2)}\n`
}

export function cmakeToolchain() {
  return `set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR arm)
set(CMAKE_C_COMPILER arm-none-eabi-gcc)
set(CMAKE_ASM_COMPILER arm-none-eabi-gcc)
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
`
}

export function createCmakeFiles(model) {
  return new Map([
    [model.ide.projectFile, cmakeContent(model)],
    [model.ide.projectOptions, cmakePresets(model)],
    ['cmake/arm-none-eabi.cmake', cmakeToolchain()],
  ])
}
