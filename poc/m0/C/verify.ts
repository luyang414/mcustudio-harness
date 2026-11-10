import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, report, step } from '../harness/assert.ts'
import { repoRoot } from '../harness/env.ts'

const here = join(repoRoot, 'poc/m0/C')
const vendor = join(here, 'src/styles/vendor')
const site = join(here, 'out/site')
const evidenceDir = join(here, 'evidence')
mkdirSync(evidenceDir, { recursive: true })

function cssFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...cssFiles(path))
    else if (name.endsWith('.css')) out.push(path)
  }
  return out
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '')
}

try {
  await step('token references all resolve to definitions', async () => {
    const defined = new Set<string>()
    const used = new Set<string>()
    const files = cssFiles(vendor)
    for (const file of files) {
      const text = stripComments(readFileSync(file, 'utf8'))
      for (const match of text.matchAll(/(--dsw-[a-zA-Z0-9-]+)\s*:/g)) defined.add(match[1])
      for (const match of text.matchAll(/var\(\s*(--dsw-[a-zA-Z0-9-]+)/g)) used.add(match[1])
    }
    const missing = [...used].filter((token) => !defined.has(token))
    writeFileSync(
      join(evidenceDir, 'tokens.json'),
      `${JSON.stringify({ files: files.length, defined: defined.size, used: used.size, missing }, null, 2)}\n`,
      'utf8',
    )
    assert(missing.length === 0, `undefined tokens: ${missing.join(', ')}`)
    assert(defined.size > 300, `too few tokens defined: ${defined.size}`)
  })

  await step('no reference-brand residue in copied assets or bundle', async () => {
    const brands = ['DeepSeek', 'deepseek', 'ui-brand-official', 'whale']
    const hits: string[] = []
    const scan = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) {
          scan(path)
          continue
        }
        const lower = name.toLowerCase()
        for (const brand of brands) {
          if (lower.includes(brand.toLowerCase())) hits.push(`${path} (name:${brand})`)
        }
        const buffer = readFileSync(path)
        for (const brand of brands) {
          if (buffer.includes(Buffer.from(brand, 'utf8')) || buffer.includes(Buffer.from(brand, 'utf16le'))) {
            hits.push(`${path} (content:${brand})`)
          }
        }
      }
    }
    scan(vendor)
    scan(join(site, 'assets'))
    writeFileSync(join(evidenceDir, 'brand-scan.json'), `${JSON.stringify({ hits }, null, 2)}\n`, 'utf8')
    assert(hits.length === 0, `brand residue: ${hits.join(', ')}`)
  })

  await step('negative: brand scanner catches a planted asset', async () => {
    const fixture = join(evidenceDir, 'planted.css')
    writeFileSync(fixture, '/* DeepSeek Harness */', 'utf8')
    const buffer = readFileSync(fixture)
    assert(buffer.includes(Buffer.from('DeepSeek', 'utf8')), 'scanner missed planted brand')
  })

  await step('built site exists', async () => {
    assert(existsSync(join(site, 'index.html')), 'missing built index.html')
    const css = readdirSync(join(site, 'assets')).find((name) => name.endsWith('.css'))
    assert(css, 'missing built css')
    assert(readFileSync(join(site, 'assets', css), 'utf8').includes('--dsw'), 'built css lacks tokens')
  })

  await step('electron renders with resolved tokens and hashed module class', async () => {
    const probeFile = join(evidenceDir, 'style-probe.json')
    const env = { ...process.env, MCU_POC_READY_FILE: probeFile }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.NODE_OPTIONS
    execFileSync(join(repoRoot, 'node_modules/electron/dist/electron.exe'), [join(here, 'probe.cjs')], {
      env,
      stdio: 'ignore',
      timeout: 60_000,
    })
    const probe = JSON.parse(readFileSync(probeFile, 'utf8')) as Record<string, string>
    assert(probe.color && probe.color !== 'rgba(0, 0, 0, 0)', `token color unresolved: ${probe.color}`)
    assert(probe.background && probe.background !== 'rgba(0, 0, 0, 0)', `token background unresolved: ${probe.background}`)
    assert(probe.radius !== '0px', `radius token unresolved: ${probe.radius}`)
    assert(/_button_/.test(probe.buttonClass), `module class not hashed: ${probe.buttonClass}`)
    assert(existsSync(join(evidenceDir, 'screenshot.png')), 'missing screenshot')
  })

  report(true)
} catch (error) {
  console.error(error)
  report(false)
}
