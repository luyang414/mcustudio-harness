/**
 * Intel HEX 格式校验：只判断“是不是一个可解析、带数据且以 EOF 结束的 HEX”。
 *
 * 不判断地址是否落在芯片 Flash、不判断与源码是否对应；那些属于后续验收。
 * 校验失败、为空或缺少 EOF 时，本操作不提供可用 HEX。
 */
export interface HexValidation {
  valid: boolean
  records: number
  dataBytes: number
  errors: string[]
}

export function validateIntelHex(text: string): HexValidation {
  const errors: string[] = []
  let records = 0
  let dataBytes = 0
  let sawEof = false
  let sawData = false

  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '')
  if (lines.length === 0) return { valid: false, records: 0, dataBytes: 0, errors: ['empty hex file'] }

  for (const [index, line] of lines.entries()) {
    if (!line.startsWith(':')) {
      errors.push(`line ${index + 1}: missing ':' start code`)
      continue
    }
    const body = line.slice(1)
    if (body.length < 10 || body.length % 2 !== 0 || !/^[0-9A-Fa-f]+$/u.test(body)) {
      errors.push(`line ${index + 1}: invalid record encoding`)
      continue
    }
    const bytes: number[] = []
    for (let offset = 0; offset < body.length; offset += 2) bytes.push(Number.parseInt(body.slice(offset, offset + 2), 16))
    const count = bytes[0]
    if (count === undefined) continue
    if (bytes.length !== count + 5) {
      errors.push(`line ${index + 1}: byte count does not match record length`)
      continue
    }
    const checksum = bytes.reduce((sum, byte) => sum + byte, 0) & 0xff
    if (checksum !== 0) {
      errors.push(`line ${index + 1}: checksum mismatch`)
      continue
    }
    const recordType = bytes[3]
    records += 1
    if (recordType === 0x00) {
      sawData = true
      dataBytes += count
    } else if (recordType === 0x01) {
      sawEof = true
      if (index !== lines.length - 1) errors.push('EOF record is not the last record')
    }
  }

  if (!sawData) errors.push('hex file has no data records')
  if (!sawEof) errors.push('hex file has no EOF record')
  if (dataBytes === 0) errors.push('hex file contains no data bytes')
  return { valid: errors.length === 0, records, dataBytes, errors }
}
