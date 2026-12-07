'use strict'

const { readFileSync, readdirSync, realpathSync } = require('node:fs')
const { isAbsolute, relative, resolve, sep } = require('node:path')

const root = realpathSync(resolve(__dirname, '../..'))
const sourceDirectory = 'Core/SRC'
// Keep the ownership rules with the Puya template and match the SDK callback names exactly.
const modules = new Map([
  ['ADC', 'adc.c'], ['CAN', 'can.c'], ['COMP', 'comp.c'], ['CRC', 'crc.c'],
  ['CTC', 'ctc.c'], ['DAC', 'dac.c'], ['DIV', 'div.c'], ['I2C', 'i2c.c'],
  ['I2S', 'i2s.c'], ['LCD', 'lcd.c'], ['LPTIM', 'lptim.c'], ['OPA', 'opa.c'],
  ['RTC', 'rtc.c'], ['SPI', 'spi.c'], ['UART', 'usart.c'], ['USART', 'usart.c'], ['WWDG', 'wwdg.c'],
  ['TIM_Base', 'tim.c'], ['TIM_Encoder', 'tim.c'], ['TIM_IC', 'tim.c'], ['TIM_OC', 'tim.c'],
  ['TIM_OnePulse', 'tim.c'], ['TIM_PWM', 'tim.c'], ['TIMEx_HallSensor', 'tim.c'],
])

function relativeFile(value) {
  if (typeof value !== 'string' || value === '') throw new Error('缺少写入路径')
  const file = relative(root, realpathSync(resolve(root, value)))
  if (isAbsolute(file) || file === '..' || file.startsWith('..' + sep)) throw new Error('写入路径超出工程')
  return file.split(sep).join('/')
}

function scan(file) {
  const text = readFileSync(resolve(root, file), 'utf8')
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/(?:\\\r?\n|[^\r\n])*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/gu,
    match => match.replace(/[^\r\n]/gu, ' '))
  const lines = code.split(/\r?\n/u)
  const conditional = new Set()
  const directives = new Set()
  let depth = 0
  let continued = false
  for (const [index, line] of lines.entries()) {
    if (/^\s*#\s*(?:if|ifdef|ifndef)\b/u.test(line)) depth += 1
    if (depth > 0) conditional.add(index + 1)
    if (/^\s*#\s*endif\b/u.test(line)) depth = Math.max(0, depth - 1)
    if (continued || /^\s*#/u.test(line)) {
      directives.add(index + 1)
      continued = /\\\s*$/u.test(line)
    }
  }
  const matches = []
  for (const match of code.matchAll(/\bHAL_([A-Za-z0-9_]+)_Msp(?:Init|DeInit)\b/gu)) {
    const [callback, family] = match
    const line = code.slice(0, match.index).split('\n').length
    const after = code.slice(match.index + callback.length)
    const signature = /^\s*\([^(){};]*\)\s*([;{])/u.exec(after)
    if (!directives.has(line) && signature?.[1] === ';') continue
    matches.push({ callback, module: modules.get(family), file, line,
      uncertain: conditional.has(line) || directives.has(line) || signature === null })
  }
  return matches
}

function check(event) {
  if (event.hook_event_name !== 'PostToolUse' || !['Write', 'Edit'].includes(event.tool_name)) return {}
  try {
    const input = event.tool_input?.file_path
    const actual = relativeFile(event.tool_response?.filePath ?? input)
    if (input !== undefined && relativeFile(input) !== actual) throw new Error('工具输入与写入回执路径不一致')
    if (!/^Core\/SRC\/[^/]+\.c$/iu.test(actual)) return {}

    const sources = readdirSync(resolve(root, sourceDirectory), { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.c$/iu.test(entry.name))
      .map(entry => relativeFile(sourceDirectory + '/' + entry.name)).sort()
    const matches = sources.flatMap(scan)
    if (matches.length === 0) return {}
    const diagnostics = []
    const review = []
    const definitions = new Map()
    for (const { callback, module, file, line, uncertain } of matches) {
      if (uncertain) {
        review.push({ file, line, message: '无法静态确认 ' + callback + '，请核对宏或条件编译' })
        continue
      }
      const locations = definitions.get(callback) ?? []
      locations.push({ file, line })
      definitions.set(callback, locations)
      if (module === undefined) {
        review.push({ file, line, message: callback + ' 的模块归属待确认，请查阅普冉模板和当前 SDK' })
      } else if (file !== sourceDirectory + '/' + module) {
        diagnostics.push({ file, line, message: callback + ' 应定义在 ' + module })
      }
    }
    for (const [callback, locations] of definitions) {
      if (locations.length > 1) {
        for (const location of locations) diagnostics.push({ ...location, message: callback + ' 存在重复定义' })
      }
    }
    return result(diagnostics.length > 0 ? 'diagnostic' : review.length > 0 ? 'not_checked' : 'passed', [...diagnostics, ...review])
  } catch (error) {
    return result('not_checked', [{ file: sourceDirectory, message: '无法检查 MSP。' + error.message }])
  }
}

function result(status, diagnostics) {
  const hookSpecificOutput = { hookEventName: 'PostToolUse' }
  if (status !== 'passed') {
    hookSpecificOutput.additionalContext = JSON.stringify({ status, diagnostics: diagnostics.slice(0, 24) })
  }
  return { hookSpecificOutput }
}

console.log(JSON.stringify(check(JSON.parse(readFileSync(0, 'utf8')))))
