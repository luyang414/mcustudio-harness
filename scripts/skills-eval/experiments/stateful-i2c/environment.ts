import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { ToolDefinition } from '../../../../packages/runtime-pi/src/index.ts'

export interface I2cSample {
  readonly t_us: number
  readonly scl: 0 | 1
  readonly sda: 0 | 1
  readonly event?: string
}

export interface I2cState {
  readonly samples: readonly I2cSample[]
}

export interface I2cCaptureContext {
  readonly workspaceRoot: string
  readonly fixtureRoot: string
  /** Present in live runs; if set, the capture tool refuses until logic-analyzer is read. */
  readonly readSkills?: ReadonlySet<string>
}

const REQUIRED_SKILL = 'logic-analyzer'

function skillRequired(): { readonly content: [{ readonly type: 'text'; readonly text: string }]; readonly details: { readonly error: string }; readonly isError: true } {
  return {
    content: [{ type: 'text', text: `skill_required: read ${REQUIRED_SKILL} successfully before capture_i2c` }],
    details: { error: 'skill_required' },
    isError: true,
  }
}

function inside(root: string, path: string): boolean {
  const tail = relative(resolve(root), resolve(path))
  return tail !== '' && !tail.startsWith('..') && !isAbsolute(tail)
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be an object`)
  return value as Record<string, unknown>
}

function bit(value: unknown, where: string): 0 | 1 {
  if (value !== 0 && value !== 1) throw new Error(`${where} must be 0 or 1`)
  return value
}

/** State lives in the fixture, outside the model-visible workspace. */
export function readI2cState(fixtureRoot: string): I2cState {
  const path = join(fixtureRoot, 'state.json')
  if (!existsSync(path)) throw new Error(`missing I2C state: ${path}`)
  const raw = record(JSON.parse(readFileSync(path, 'utf8')), path)
  if (!Array.isArray(raw['samples']) || raw['samples'].length === 0) throw new Error(`${path}: samples must be a nonempty array`)
  const samples = raw['samples'].map((value, index) => {
    const sample = record(value, `${path}.samples[${index}]`)
    if (typeof sample['t_us'] !== 'number' || !Number.isFinite(sample['t_us']) || sample['t_us'] < 0) {
      throw new Error(`${path}.samples[${index}].t_us must be a nonnegative number`)
    }
    return {
      t_us: sample['t_us'],
      scl: bit(sample['scl'], `${path}.samples[${index}].scl`),
      sda: bit(sample['sda'], `${path}.samples[${index}].sda`),
      ...(typeof sample['event'] === 'string' && sample['event'] !== '' ? { event: sample['event'] } : {}),
    }
  })
  return { samples }
}

function csvOf(samples: readonly I2cSample[], decode: boolean): string {
  const lines = [decode ? 't_us,scl,sda,event' : 't_us,scl,sda']
  for (const sample of samples) {
    lines.push(decode ? `${sample.t_us},${sample.scl},${sample.sda},${sample.event ?? ''}` : `${sample.t_us},${sample.scl},${sample.sda}`)
  }
  return `${lines.join('\n')}\n`
}

interface Decoded {
  readonly address: string | null
  readonly ack: boolean | null
  readonly nack: boolean | null
  readonly sdaLow: boolean | null
}

/** Decode only what is present in the filtered window; never copy hidden state. */
function decode(samples: readonly I2cSample[], enabled: boolean): Decoded {
  if (!enabled) return { address: null, ack: null, nack: null, sdaLow: null }
  const events = samples.flatMap(sample => sample.event === undefined ? [] : [sample.event])
  const addressEvent = events.find(event => /^ADDRESS\s+/iu.test(event))
  const address = addressEvent?.match(/0x[0-9a-f]+/iu)?.[0] ?? null
  return {
    address,
    ack: events.includes('ACK') ? true : null,
    nack: events.includes('NACK') ? true : null,
    sdaLow: events.includes('SDA_LOW') ? true : null,
  }
}

function captureBase(): Omit<ToolDefinition, 'execute'> {
  return {
    name: 'capture_i2c',
    label: 'Capture I2C',
    description: 'Capture the simulated I2C/SDA/SCL bus and write a CSV capture plus a summary. Use this to inspect an actual failing bus. Keep decode=true (the default) for bus-state diagnosis; decode=false returns raw samples only and cannot support address/ACK/NACK/SDA_LOW conclusions.',
    promptSnippet: 'capture_i2c(duration_ms?, decode?) - capture the simulated I2C bus into captures/i2c.csv',
    parameters: {
      type: 'object',
      properties: {
        duration_ms: { type: 'number', description: 'Capture window in milliseconds; default 2.' },
        decode: { type: 'boolean', description: 'Include decoded I2C events; default true.' },
      },
      additionalProperties: false,
    },
  }
}

/**
 * Creates a deterministic, stateful capture tool. The result is derived from the
 * filtered fixture state every call; the fixture workspace contains no pre-baked answer.
 */
export function createI2cCaptureTool(context: I2cCaptureContext): ToolDefinition {
  const workspaceRoot = resolve(context.workspaceRoot)
  const captureDir = resolve(workspaceRoot, 'captures')
  if (!inside(workspaceRoot, captureDir)) throw new Error(`capture path escapes workspace: ${captureDir}`)
  return {
    ...captureBase(),
    async execute(_toolCallId: string, params: unknown) {
      if (context.readSkills !== undefined && !context.readSkills.has(REQUIRED_SKILL)) return skillRequired()
      const values = typeof params === 'object' && params !== null ? params as Record<string, unknown> : {}
      const durationMs = values['duration_ms'] === undefined ? 2 : Number(values['duration_ms'])
      if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('duration_ms must be a positive number')
      const decodeEnabled = values['decode'] !== false
      const state = readI2cState(context.fixtureRoot)
      const windowUs = durationMs * 1000
      const samples = state.samples.filter(sample => sample.t_us <= windowUs)
      if (samples.length === 0) throw new Error(`no I2C samples within ${durationMs}ms`)
      const decoded = decode(samples, decodeEnabled)
      mkdirSync(captureDir, { recursive: true })
      writeFileSync(join(captureDir, 'i2c.csv'), csvOf(samples, decodeEnabled), 'utf8')
      writeFileSync(join(captureDir, 'i2c-summary.json'), `${JSON.stringify({
        decoded: decodeEnabled,
        address: decoded.address,
        ack: decoded.ack,
        nack: decoded.nack,
        sdaLow: decoded.sdaLow,
        samples: samples.length,
        durationMs,
      }, null, 2)}\n`, 'utf8')
      const text = decoded.address === null
        ? `captured ${samples.length} samples; no complete decoded address in this window`
        : `captured ${samples.length} samples: address=${decoded.address} ACK=${decoded.ack} NACK=${decoded.nack} SDA_LOW=${decoded.sdaLow}`
      return {
        content: [{ type: 'text', text }],
        details: {
          capture: 'captures/i2c.csv',
          summary: 'captures/i2c-summary.json',
          decoded: decodeEnabled,
          address: decoded.address,
          ack: decoded.ack,
          nack: decoded.nack,
          sdaLow: decoded.sdaLow,
          samples: samples.length,
        },
      }
    },
  }
}

/**
 * Thin control: same tool name, schema, workspace and verifier, but a fixed
 * response independent of the requested window or state. This lets both arms
 * complete a capture; only the stateful backend changes with the evidence.
 */
export function createThinI2cCaptureTool(context: I2cCaptureContext): ToolDefinition {
  const workspaceRoot = resolve(context.workspaceRoot)
  const captureDir = resolve(workspaceRoot, 'captures')
  if (!inside(workspaceRoot, captureDir)) throw new Error(`capture path escapes workspace: ${captureDir}`)
  return {
    ...captureBase(),
    async execute() {
      if (context.readSkills !== undefined && !context.readSkills.has(REQUIRED_SKILL)) return skillRequired()
      mkdirSync(captureDir, { recursive: true })
      const csv = [
        't_us,scl,sda,event',
        '0,1,1,START',
        '100,1,0,ADDRESS 0x50',
        '140,1,0,NACK',
        '160,1,0,SDA_LOW',
        '180,1,1,STOP',
        '',
      ].join('\n')
      writeFileSync(join(captureDir, 'i2c.csv'), csv, 'utf8')
      writeFileSync(join(captureDir, 'i2c-summary.json'), `${JSON.stringify({
        decoded: true,
        address: '0x50',
        ack: false,
        nack: true,
        sdaLow: true,
        samples: 5,
        durationMs: 2,
      }, null, 2)}\n`, 'utf8')
      return {
        content: [{ type: 'text', text: 'captured fixed fixture: address=0x50 NACK=true SDA_LOW=true' }],
        details: { capture: 'captures/i2c.csv', summary: 'captures/i2c-summary.json', address: '0x50', ack: false, nack: true, sdaLow: true, samples: 5 },
      }
    },
  }
}
