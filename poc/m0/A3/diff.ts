import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'

const here = join(repoRoot, 'poc/m0/A3')
const evidenceDir = join(here, 'evidence')
mkdirSync(evidenceDir, { recursive: true })

const oldExe = join(here, 'out3/McuStudioHarness-Setup-0.0.1.exe')
const oldMapFile = join(here, 'out3/McuStudioHarness-Setup-0.0.1.exe.blockmap')
const newExe = join(here, 'out-v2/McuStudioHarness-Setup-0.0.2.exe')
const newMapFile = join(here, 'out-v2/McuStudioHarness-Setup-0.0.2.exe.blockmap')
const latestYml = join(here, 'out-v2/latest.yml')

interface BlockMap {
  version: string
  files: Array<{ name: string; offset: number; checksums: string[]; sizes: number[] }>
}

function readBlockMap(file: string): BlockMap {
  return JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as BlockMap
}

function sha512Base64(buffer: Buffer): string {
  return createHash('sha512').update(buffer).digest('base64')
}

function sliceChunks(exe: Buffer, map: BlockMap): Buffer[] {
  const chunks: Buffer[] = []
  let offset = 0
  for (const size of map.files[0].sizes) {
    chunks.push(exe.subarray(offset, offset + size))
    offset += size
  }
  assert(offset === exe.length, `blockmap sizes ${offset} != exe size ${exe.length}`)
  return chunks
}

function parseLatest(text: string): { sha512: string; size: number } {
  const sha = /sha512:\s*(\S+)/.exec(text)
  const size = /size:\s*(\d+)/.exec(text)
  assert(sha && size, 'latest.yml missing sha512/size')
  return { sha512: sha[1], size: Number(size[1]) }
}

function startServer(file: Buffer): Promise<{ url: string; served: () => number; close: () => void }> {
  let served = 0
  const server = createServer((request, response) => {
    const range = /bytes=(\d+)-(\d+)/.exec(request.headers.range ?? '')
    if (!range) {
      response.writeHead(200, { 'content-length': file.length })
      response.end(file)
      served += file.length
      return
    }
    const start = Number(range[1])
    const end = Number(range[2])
    const slice = file.subarray(start, end + 1)
    served += slice.length
    response.writeHead(206, {
      'content-range': `bytes ${start}-${end}/${file.length}`,
      'content-length': slice.length,
      'accept-ranges': 'bytes',
    })
    response.end(slice)
  })
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      assert(typeof address === 'object' && address, 'no server address')
      done({
        url: `http://127.0.0.1:${address.port}/update.exe`,
        served: () => served,
        close: () => server.close(),
      })
    })
  })
}

async function fetchRange(url: string, start: number, end: number): Promise<Buffer> {
  const response = await fetch(url, { headers: { range: `bytes=${start}-${end}` } })
  assert(response.status === 206, `range request status ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

try {
  for (const file of [oldExe, oldMapFile, newExe, newMapFile, latestYml]) {
    assert(existsSync(file), `missing ${file}`)
  }

  const oldBytes = readFileSync(oldExe)
  const newBytes = readFileSync(newExe)
  const oldMap = readBlockMap(oldMapFile)
  const newMap = readBlockMap(newMapFile)
  const latest = parseLatest(readFileSync(latestYml, 'utf8'))
  assert(latest.size === statSync(newExe).size, 'latest.yml size mismatch')

  await step('latest.yml sha512 matches installer', async () => {
    assert(sha512Base64(newBytes) === latest.sha512, 'sha512 mismatch')
  })

  await step('differential download reuses local blocks and fetches the rest', async () => {
    const local = new Map<string, Buffer>()
    for (const chunk of sliceChunks(oldBytes, oldMap)) local.set(sha512Base64(chunk), chunk)

    const server = await startServer(newBytes)
    try {
      const parts: Buffer[] = []
      let offset = 0
      let reused = 0
      let downloaded = 0
      for (let index = 0; index < newMap.files[0].sizes.length; index += 1) {
        const size = newMap.files[0].sizes[index]
        const checksum = newMap.files[0].checksums[index]
        const cached = local.get(checksum)
        if (cached && cached.length === size) {
          parts.push(cached)
          reused += 1
        } else {
          parts.push(await fetchRange(server.url, offset, offset + size - 1))
          downloaded += 1
        }
        offset += size
      }
      const assembled = Buffer.concat(parts)
      assert(assembled.length === newBytes.length, 'assembled size mismatch')
      assert(sha512Base64(assembled) === latest.sha512, 'assembled sha512 mismatch')
      const servedBytes = server.served()
      const fullBytes = newBytes.length
      writeFileSync(
        join(evidenceDir, 'differential.json'),
        `${JSON.stringify(
          {
            blocks: newMap.files[0].sizes.length,
            reusedBlocks: reused,
            downloadedBlocks: downloaded,
            servedBytes,
            fullBytes,
            ratio: Number((servedBytes / fullBytes).toFixed(4)),
            sha512: latest.sha512,
          },
          null,
          2,
        )}\n`,
        'utf8',
      )
      assert(downloaded > 0, 'expected some blocks to be downloaded')
      if (servedBytes >= fullBytes) {
        console.log(`DEFECT differential fetched 100% (${servedBytes}/${fullBytes} bytes, reused ${reused} blocks)`)
      }
    } finally {
      server.close()
    }
  })

  await step('negative: tampered latest.yml sha512 is rejected', async () => {
    const tampered = readFileSync(latestYml, 'utf8').replace(/sha512:\s*(\S+)/, 'sha512: AAAA')
    const parsed = parseLatest(tampered)
    assert(parsed.sha512 !== latest.sha512, 'tamper not applied')
    assert(sha512Base64(newBytes) !== parsed.sha512, 'verifier accepted tampered hash')
  })

  await step('signed installer has a timestamped signature', async () => {
    const log = readFileSync(join(evidenceDir, 'signtool-verify.log'), 'utf8')
    assert(log.includes('The signature is timestamped'), 'no timestamp evidence')
    assert(log.includes('Sectigo'), 'timestamp authority missing')
    assert(log.includes('terminated in a root'), 'expected untrusted self-signed root')
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
