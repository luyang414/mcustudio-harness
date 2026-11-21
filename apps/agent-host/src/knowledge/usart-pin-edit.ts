export interface UsartPinChange {
  instance: string
  port: string
  alternate: number
  previous: string
  next: string
}

// Tokenize the supported HAL form without treating comments or string contents as C code.
function tokens(source: string): string[] {
  const lexemes = source.replace(/\\\r?\n/gu, '')
    .match(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[\w]+|[^\s]/gu) ?? []
  return lexemes.filter(token => !token.startsWith('//') && !token.startsWith('/*'))
}

function hardwareTokens(source: string[]): string[] {
  return source.flatMap((token, index) => {
    if (source[index - 1] === '.' && /^(?:Pin|Alternate)$/u.test(token)) {
      const end = source.indexOf(';', index)
      return source.slice(index, end === -1 ? undefined : end + 1)
    }
    return /^(?:GPIO[A-Z]|GPIO_PIN_\w+|GPIO_AF\w+|HAL_GPIO_Init|LL_GPIO_\w+|AFR[LH]?)$/u.test(token) ? [token] : []
  })
}

export function usartPinChange(diffs: readonly { oldText: string | null; newText: string }[]): UsartPinChange | undefined {
  const candidates = diffs.map(diff => ({ before: tokens(diff.oldText ?? ''), after: tokens(diff.newText) }))
    .filter(({ before, after }) => hardwareTokens(before).join(' ') !== hardwareTokens(after).join(' '))
  if (candidates.length === 0) return undefined
  const [candidate] = candidates
  const unsupported = '引脚改动无法从源码唯一核对。当前支持同一 GPIO 端口及复用下的单个 USART 引脚替换。'
  if (candidates.length !== 1 || candidate === undefined) throw new Error(unsupported)
  const { before, after } = candidate
  const first = before.findIndex((token, index) => token !== after[index])
  const oldPin = /^GPIO_PIN_([0-9]|1[0-5])$/u.exec(before[first] ?? '')?.[1]
  const newPin = /^GPIO_PIN_([0-9]|1[0-5])$/u.exec(after[first] ?? '')?.[1]
  if (oldPin === undefined || newPin === undefined || before.length !== after.length
    || before.some((token, index) => index !== first && token !== after[index])) throw new Error(unsupported)
  const start = before.lastIndexOf(';', first) + 1
  const end = before.indexOf(';', first)
  const assignment = /^(\w+) \. Pin = (GPIO_PIN_(?:[0-9]|1[0-5])(?: \| GPIO_PIN_(?:[0-9]|1[0-5]))*)$/u
    .exec(before.slice(start, end).join(' ').replace(/^(?:.*[{}] )/u, ''))
  if (assignment === null || end === -1 || assignment[2]?.split(' | ').includes(after[first]!)) throw new Error(unsupported)
  const variable = assignment[1]
  const subsequent = before.slice(end + 1).join(' ')
  const init = new RegExp(String.raw`^(?:${variable} \. (?:Mode|Pull|Speed) = \w+ ; )*${variable} \. Alternate = GPIO_AF([0-9]|1[0-5])_(USART\d+) ; HAL_GPIO_Init \( GPIO([A-Z]) , & ${variable} \) ;`, 'u')
    .exec(subsequent)
  if (init === null) throw new Error(unsupported)
  const port = init[3]!
  return { instance: init[2]!, port, alternate: Number(init[1]), previous: `P${port}${oldPin}`, next: `P${port}${newPin}` }
}
