import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseAltiumProtel2 } from '../src/altium-protel2.js'

const component = (ref: string, part = '') => [
  '[', 'DESIGNATOR', ref, 'FOOTPRINT', '', 'PARTTYPE', part, 'DESCRIPTION', '', '*', ']',
]
const network = (name: string, ...endpoints: string[]) => ['(', name, ...endpoints, ')']
const file = (...rows: string[][]) => Buffer.from(['PROTEL NETLIST 2.0', ...rows.flat()].join('\n'))

describe('Altium Protel2', () => {
  it('keeps raw identifiers, physical pins and source lines', () => {
    const input = file(component('U-1', 'MCU Family'), component('J1'), network('DATA',
      'U-1-1C12 MCU Family-DATA Input', 'J1-02 Connector-02 Passive'))
    const parsed = parseAltiumProtel2(input)
    expect(parsed).toEqual({
      format: 'protel2', encoding: 'utf-8',
      components: [
        { ref: 'U-1', footprint: '', partType: 'MCU Family', description: '', line: 2 },
        { ref: 'J1', footprint: '', partType: '', description: '', line: 13 },
      ],
      nets: [{ name: 'DATA', line: 25, endpoints: [
        { ref: 'U-1', pin: '1C12', details: 'MCU Family-DATA Input', line: 26 },
        { ref: 'J1', pin: '02', details: 'Connector-02 Passive', line: 27 },
      ] }],
    })
  })

  it('preserves separate blocks with the same name and retains an exported single endpoint', () => {
    const parsed = parseAltiumProtel2(file(component('U1'), component('J1'), network('SDA', 'U1-1'), network('SDA', 'J1-2')))
    expect(parsed.nets.map(net => [net.name, net.endpoints.map(({ ref, pin }) => [ref, pin])])).toEqual([
      ['SDA', [['U1', '1']]], ['SDA', [['J1', '2']]],
    ])
  })

  it('accepts a UTF-8 BOM and CRLF', () => {
    const input = file(component('U1', '测试'))
    const parsed = parseAltiumProtel2(Buffer.from(`\uFEFF${input.toString().replaceAll('\n', '\r\n')}`))
    expect(parsed.components[0]?.partType).toBe('测试')
    expect(parsed.nets).toEqual([])
  })

  it('decodes the GB18030-compatible legacy text found in the real sample', () => {
    const prefix = Buffer.from('PROTEL NETLIST 2.0\n[\nDESIGNATOR\nU1\nFOOTPRINT\n\nPARTTYPE\n')
    const tail = Buffer.from('\nDESCRIPTION\n\n]\n')
    const parsed = parseAltiumProtel2(Buffer.concat([prefix, Buffer.from([0xb2, 0xe2, 0xca, 0xd4]), tail]))
    expect(parsed.encoding).toBe('gb18030')
    expect(parsed.components[0]?.partType).toBe('测试')
  })

  it.each([
    ['wrong header', Buffer.from('PROTEL NETLIST 1.0\n'), /PROTEL NETLIST 2\.0/],
    ['truncated component', file(component('U1').slice(0, -1)), /unterminated component/i],
    ['truncated net', file(component('U1'), network('N', 'U1-1').slice(0, -1)), /unterminated net/i],
    ['missing field', file(['[', 'DESIGNATOR', 'U1', 'FOOTPRINT', '', ']']), /PARTTYPE/],
    ['invalid text', Buffer.from([0xff]), /encoding/i],
    ['embedded NUL', file(component('U\0')), /text/i],
    ['duplicate component', file(component('U1'), component('U1')), /duplicate component/i],
    ['unknown component', file(component('U1'), network('N', 'Y1-01')), /unknown endpoint/i],
    ['ambiguous endpoint', file(component('U'), component('U-1'), network('N', 'U-1-2')), /ambiguous endpoint/i],
    ['duplicate endpoint', file(component('U1'), network('N', 'U1-1'), network('M', 'U1-1')), /duplicate endpoint/i],
  ] as const)('rejects %s', (_name, bytes, error) => {
    expect(() => parseAltiumProtel2(bytes)).toThrow(error)
  })
})

const puyaHardware = process.env['MCUSTUDIO_TEST_PUYA_ALTIUM_DIR']

describe.skipIf(puyaHardware === undefined)('local Puya START V2 exports', () => {
  const load = (directory: string) => parseAltiumProtel2(readFileSync(join(directory, 'PY32F072R1xT_START.NET')))

  it('checks the project export down to its physical endpoints', () => {
    const parsed = load(join(puyaHardware!, 'Project Outputs for PY32F072R1xT_START'))
    expect(parsed.components).toHaveLength(156)
    expect(parsed.nets).toHaveLength(167)
    expect(parsed.components).toEqual(expect.arrayContaining([
      expect.objectContaining({ ref: 'U18', partType: 'PY32F072x' }),
      expect.objectContaining({ ref: 'U15', partType: 'PY32F403C1xT' }),
    ]))
    const endpoints = (name: string) => parsed.nets.find(row => row.name === name)?.endpoints.map(({ ref, pin }) => `${ref}.${pin}`)
    expect(endpoints('PA2')).toEqual(['CN4.16', 'U18.16'])
    expect(endpoints('PA3')).toEqual(['CN4.17', 'U18.17'])
    expect(endpoints('PA9')).toEqual(['CN5.23', 'U18.42'])
    expect(endpoints('PA10')).toEqual(['CN5.22', 'U18.43'])
    expect(endpoints('GND')).toEqual(expect.arrayContaining(['U18.31', 'U15.23']))
  })

  it('parses the same-format document export without inventing project coverage', () => {
    const parsed = load(puyaHardware!)
    expect(parsed.components).toHaveLength(69)
    expect(parsed.nets).toHaveLength(92)
    expect(parsed.components.some(part => part.ref === 'U15')).toBe(false)
    expect(parsed).not.toHaveProperty('exportScope')
  })
})
