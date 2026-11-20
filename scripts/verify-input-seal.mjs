#!/usr/bin/env node
/**
 * S3 输入监测与结束边界探针（Windows，无窗口）。
 *
 * 用真实 GCC/Make 构建 D-04 的 EXTI_ToggleLed_IT 可写副本，参与编译的 SDK 放在工程目录之外，
 * 每次构建使用独立且必须为空的输出目录；构建经产品的 WIN32 构建工厂执行（挂起入 Job，随后恢复）。
 * 监测适配层 scripts/input-watch.ps1 用 .NET FileSystemWatcher 采集真实 Windows 事件，
 * 并在 seal 时用“屏障文件”证明同一订阅句柄上更早的通知都已消费。
 *
 * 用法（在 Harness 仓库根目录）：
 *   node scripts/verify-input-seal.mjs --case all
 *   node scripts/verify-input-seal.mjs --case clean --evidence D:/path/to/evidence --keep
 *
 * 判定不符合预期时命令以非零码退出，避免把偏差当成通过。
 *
 * 环境变量（均可用同名参数替代）：
 *   MCU_S3_SDK   SDK 根，默认 D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4
 *   MCU_S3_MAKE  GNU Make，默认 ~/.eide/bin/builder/msys/bin/make.exe
 *   MCU_S3_GCC   ARM GCC，默认 ~/.eide/tools/gcc_arm/bin/arm-none-eabi-gcc.exe
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const sourceSdk = resolve(process.env['MCU_S3_SDK'] ?? 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4')
const makePath = resolve(process.env['MCU_S3_MAKE'] ?? join(homedir(), '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe'))
const gccPath = resolve(process.env['MCU_S3_GCC'] ?? join(homedir(), '.eide', 'tools', 'gcc_arm', 'bin', 'arm-none-eabi-gcc.exe'))
const projectPath = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'
const toolchainRoot = resolve(dirname(gccPath), '..')
/** 链接脚本 INCLUDE 链的最大扫描深度；超出即视为覆盖不足。 */
const MAX_LINKER_SCRIPT_DEPTH = 6

const cases = ['clean', 'sdk-write-revert', 'junction-retarget', 'monitor-overflow', 'outside-dependency', 'outside-linker-script', 'linker-script-include-outside', 'linker-script-deep-include-outside', 'stale-hex', 'boundary-in-review']
/** 每组必须达到的结果；偏离即失败。 */
const expectations = {
  clean: { verdict: 'success', reasons: [], coverageComplete: true },
  'sdk-write-revert': { verdict: 'artifact_unconfirmed', reasons: ['input-change-observed'], sameBeforeAfter: true },
  'junction-retarget': { verdict: 'artifact_unconfirmed', reasons: ['root-identity-changed', 'input-change-observed'], sameBeforeAfter: true },
  'monitor-overflow': { verdict: 'artifact_unconfirmed', reasons: ['monitor-error'] },
  'outside-dependency': { verdict: 'artifact_unconfirmed', reasons: ['dependency-outside-monitoring'] },
  'outside-linker-script': { verdict: 'artifact_unconfirmed', reasons: ['linker-input-outside-monitoring'] },
  'linker-script-include-outside': { verdict: 'artifact_unconfirmed', reasons: ['linker-input-outside-monitoring'] },
  // 深层 INCLUDE 到达深度上限时必须显式标记覆盖不足，不能因为“未发现根外引用”就放行。
  'linker-script-deep-include-outside': { verdict: 'artifact_unconfirmed', reasons: ['linker-script-depth-exceeded'], coverageComplete: false },
  'stale-hex': { verdict: 'artifact_unconfirmed', reasons: ['dependency-list-missing', 'hex-not-from-this-run'] },
  'boundary-in-review': { verdict: 'artifact_unconfirmed', reasons: ['input-change-observed'], sameBeforeAfter: true, coverageComplete: true },
}

const argv = process.argv.slice(2)
const argument = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}
const only = argument('case', 'all')
const keep = argv.includes('--keep')
const timestamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19)
const scratchRoot = resolve(argument('scratch', join(process.env['TEMP'] ?? homedir(), `mcu-s3-${timestamp}`)))
const evidenceRoot = resolve(argument('evidence', join(scratchRoot, 'evidence')))
const selected = only === 'all' ? cases : [only]
if (!selected.every(name => cases.includes(name))) throw new Error(`unknown case: ${only}`)

for (const [label, path, kind] of [['SDK', sourceSdk, 'directory'], ['GNU Make', makePath, 'file'], ['ARM GCC', gccPath, 'file']]) {
  if (!existsSync(path) || (kind === 'directory' ? !statSync(path).isDirectory() : !statSync(path).isFile())) {
    throw new Error(`${label} not found: ${path}（用 MCU_S3_* 环境变量指定）`)
  }
}

const { createWindowsBuildProcessFactory } = await import(new URL('../apps/operation-host/lib/win32-build-process.js', import.meta.url).href)
const factory = createWindowsBuildProcessFactory()

const utc = () => new Date().toISOString()
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex')

function walk(directory, out = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (entry.isFile()) out.push(path)
  }
  return out
}

function snapshot(roots) {
  const files = new Map()
  for (const root of roots) {
    for (const path of walk(root)) {
      const stat = statSync(path)
      files.set(path.toLowerCase(), { path, relative: path.slice(root.length + 1), root, size: stat.size, mtimeMs: stat.mtimeMs, sha256: sha256(readFileSync(path)) })
    }
  }
  return files
}

function compareSnapshots(before, after) {
  const changed = []
  const added = []
  const removed = []
  for (const [key, record] of before) {
    const current = after.get(key)
    if (current === undefined) { removed.push(record.relative); continue }
    if (current.sha256 !== record.sha256) changed.push({ relative: record.relative, before: record.sha256, after: current.sha256 })
  }
  for (const key of after.keys()) if (!before.has(key)) added.push(after.get(key).relative)
  return { changed, added, removed, same: changed.length === 0 && added.length === 0 && removed.length === 0 }
}

const underAny = (path, roots) => {
  const lower = path.toLowerCase()
  return roots.some(root => lower === root.toLowerCase() || lower.startsWith(`${root.toLowerCase()}${sep}`))
}

function resolved(path) {
  try {
    const value = realpathSync.native(path)
    return value.startsWith('\\\\?\\') ? value.slice(4) : value
  } catch { return path }
}

/** 目录树摘要：按相对路径排序后对“相对路径:内容哈希”取 SHA-256。 */
function treeDigest(root) {
  const entries = walk(root)
    .map(path => ({ relative: path.slice(root.length + 1), hash: sha256(readFileSync(path)) }))
    .sort((left, right) => left.relative.localeCompare(right.relative))
  return sha256(entries.map(entry => `${entry.relative}:${entry.hash}`).join('\n'))
}

/**
 * 从 -MMD 生成的 .d 解析实际依赖。返回解析失败行，供判定把它当作证据不足。
 * 没有任何 .d 文件同样视为依赖清单缺失。
 */
function actualDependencies(outputDirectory, workingDirectory) {
  const dependencies = new Set()
  const parseFailures = []
  const files = existsSync(outputDirectory) ? readdirSync(outputDirectory).filter(entry => entry.endsWith('.d')) : []
  for (const name of files) {
    const text = readFileSync(join(outputDirectory, name), 'utf8').replace(/\\\r?\n/gu, ' ')
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue
      const colon = line.indexOf(':')
      if (colon <= 0) { parseFailures.push(`${name}: ${line.slice(0, 120)}`); continue }
      const tokens = line.slice(colon + 1).trim().split(/\s+/u).filter(token => token !== '' && !token.endsWith(':'))
      // 头文件条目常写成 “header.h:” 的空依赖列表，这是正常格式，不算解析失败。
      for (const token of tokens) dependencies.add(resolve(workingDirectory, token))
    }
  }
  return { dependencies, parseFailures, files }
}

/** Intel HEX 解析：记录格式、长度、校验和与结束记录。 */
function validateHex(buffer) {
  const text = buffer.toString('latin1')
  const lines = text.split(/\r?\n/u).filter(line => line.trim() !== '')
  if (lines.length === 0) return { valid: false, reason: 'empty' }
  let dataRecords = 0
  let sawEof = false
  for (const line of lines) {
    if (!/^:[0-9A-Fa-f]+$/u.test(line)) return { valid: false, reason: `bad record: ${line.slice(0, 32)}` }
    const bytes = []
    for (let index = 1; index < line.length; index += 2) bytes.push(Number.parseInt(line.slice(index, index + 2), 16))
    const length = bytes[0]
    if (bytes.length !== length + 5) return { valid: false, reason: `length mismatch: ${line.slice(0, 32)}` }
    if (bytes.reduce((sum, value) => sum + value, 0) % 256 !== 0) return { valid: false, reason: `checksum: ${line.slice(0, 32)}` }
    if (length > 0) dataRecords += 1
    if (bytes[3] === 1) sawEof = true
  }
  if (dataRecords === 0) return { valid: false, reason: 'no data records' }
  if (!sawEof) return { valid: false, reason: 'no EOF record' }
  return { valid: true, records: lines.length, dataRecords }
}

/** 解析链接命令里的实际链接输入：-T 脚本（含其 INCLUDE/INPUT 链）与 -L/-l 库。 */
function analyzeLinkInputs(logText, workingDirectory, monitoredRoots) {
  const line = logText.split(/\r?\n/u).reverse().find(entry => /arm-none-eabi-gcc(\.exe)?"?\s/u.test(entry) && /(?:^|\s)-o\s/u.test(entry) && /\.elf\b/u.test(entry)) ?? ''
  if (line === '') return { found: false, command: null, script: null, libraries: [], references: [], uncovered: ['link-line'] }
  const rawScript = /(?:^|\s)-T\s*"?([^"\s]+)"?/u.exec(line)?.[1] ?? null
  const scriptPath = rawScript === null ? null : resolve(workingDirectory, rawScript)
  const scriptKind = scriptPath === null ? 'missing' : classifyPath(scriptPath, monitoredRoots)
  const libDirs = [...line.matchAll(/(?:^|\s)-L\s*"?([^"\s]+)"?/gu)].map(match => resolve(workingDirectory, match[1]))
  const libraries = [...line.matchAll(/(?:^|\s)-l([^\s]+)/gu)].map(match => {
    const name = match[1]
    const found = libDirs.flatMap(dir => ['.a', '.so'].map(extension => join(dir, `lib${name}${extension}`))).find(path => existsSync(path))
    // 没有 -L 时按工具链默认库目录处理：属于已登记的外部输入。
    const target = found ?? (libDirs.length === 0 ? join(toolchainRoot, 'arm-none-eabi', 'lib', `lib${name}.a`) : null)
    return { name, path: target, kind: target === null ? 'unresolved' : classifyPath(target, monitoredRoots) }
  })
  const uncovered = []
  if (scriptKind === 'uncovered' || scriptKind === 'missing') uncovered.push(`-T ${rawScript ?? '(none)'}`)
  for (const library of libraries) if (library.kind === 'uncovered' || library.kind === 'unresolved') uncovered.push(`-l${library.name}`)

  // 链接脚本自身会 INCLUDE 其它脚本、INPUT/GROUP 引入库；这些同样是本次输入。
  const references = []
  let truncated = false
  if (scriptPath !== null && existsSync(scriptPath)) {
    const context = {
      workingDirectory, libDirs, monitoredRoots, references, uncovered,
      visited: new Set(), depth: 0, searchDirs: [], truncated: false,
    }
    scanLinkerScript(scriptPath, context)
    truncated = context.truncated
  }
  return {
    found: true, command: line.trim().slice(0, 400),
    script: { raw: rawScript, path: scriptPath, kind: scriptKind, exists: scriptPath !== null && existsSync(scriptPath) },
    libraries, references, uncovered, truncated,
  }
}

function classifyPath(path, monitoredRoots) {
  if (path === null) return 'unresolved'
  if (underAny(path, monitoredRoots)) return 'monitored'
  if (underAny(path, [toolchainRoot])) return 'toolchain'
  return 'uncovered'
}

function resolveReference(raw, baseDirs, workingDirectory, libDirs) {
  if (raw === '') return null
  // 统一成分隔符规范化的绝对路径：脚本里常用正斜杠，分类比较必须同一种形状。
  if (/^[a-zA-Z]:[\\/]/u.test(raw) || raw.startsWith('/')) return existsSync(raw) ? resolve(raw) : null
  const candidates = [
    ...baseDirs.map(directory => resolve(directory, raw)),
    resolve(workingDirectory, raw),
    ...libDirs.map(directory => resolve(directory, raw)),
  ]
  const found = candidates.find(path => existsSync(path))
  return found === undefined ? null : resolve(found)
}

/** 递归扫描链接脚本：INCLUDE 脚本、INPUT/GROUP 库、SEARCH_DIR 搜索路径。 */
function scanLinkerScript(scriptPath, context) {
  if (context.visited.has(scriptPath)) return
  // 超过深度上限说明这次扫描没有覆盖完整引用链，必须显式记为覆盖不足，不能静默返回。
  if (context.depth > MAX_LINKER_SCRIPT_DEPTH) {
    context.truncated = true
    return
  }
  context.visited.add(scriptPath)
  const text = readFileSync(scriptPath, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ' ')
  const scriptDir = dirname(scriptPath)
  for (const match of text.matchAll(/(?:^|\s)(INCLUDE|INPUT|GROUP|SEARCH_DIR)\s*\(?\s*([^)\n]*)\)?/giu)) {
    const directive = match[1].toUpperCase()
    const tokens = match[2].split(/[\s,]+/u).map(token => token.replace(/^"|"$/gu, '')).filter(token => token !== '' && !token.startsWith('='))
    for (const token of tokens) {
      if (directive === 'SEARCH_DIR') { context.searchDirs.push(token); continue }
      const path = resolveReference(token, [scriptDir, ...context.searchDirs], context.workingDirectory, context.libDirs)
      const kind = classifyPath(path, context.monitoredRoots)
      context.references.push({ directive, raw: token, path, kind })
      if (kind === 'uncovered' || kind === 'unresolved') context.uncovered.push(`${directive} ${token}`)
      if (directive === 'INCLUDE' && path !== null) {
        context.depth += 1
        scanLinkerScript(path, context)
        context.depth -= 1
      }
    }
  }
}

/** 工具链二进制指纹：构建前后必须一致，否则本次输入无法确认。 */
function toolchainDigests() {
  return {
    root: toolchainRoot,
    binaries: ['arm-none-eabi-gcc.exe', 'arm-none-eabi-ld.exe'].map(name => {
      const path = join(dirname(gccPath), name)
      return { name, path, sha256: existsSync(path) ? sha256(readFileSync(path)) : null }
    }),
  }
}

async function waitFor(check, label, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await delay(20)
  }
}

function prepareWorkspace(scratch) {
  const layout = join(scratch, 'layout')
  const projectDir = join(layout, projectPath)
  mkdirSync(projectDir, { recursive: true })
  cpSync(join(sourceSdk, 'Drivers'), join(scratch, 'sdk-a', 'Drivers'), { recursive: true })
  cpSync(join(sourceSdk, 'Drivers'), join(scratch, 'sdk-b', 'Drivers'), { recursive: true })
  for (const directory of ['Inc', 'Src', 'EIDE']) cpSync(join(sourceSdk, projectPath, directory), join(projectDir, directory), { recursive: true })
  // 厂商 SDK 原文件只读；实验用可写副本，注入组需要改写并恢复字节。
  for (const root of [join(scratch, 'sdk-a'), join(scratch, 'sdk-b'), layout]) {
    for (const path of walk(root)) chmodSync(path, 0o666)
  }
  const junction = join(layout, 'Drivers')
  symlinkSync(join(scratch, 'sdk-a', 'Drivers'), junction, 'junction')
  return {
    layout, junction, projectDir, eide: join(projectDir, 'EIDE'), output: join(scratch, 'out'),
    sdkA: join(scratch, 'sdk-a', 'Drivers'), sdkB: join(scratch, 'sdk-b', 'Drivers'),
  }
}

async function runCase(name) {
  const scratch = join(scratchRoot, name)
  const evidence = join(evidenceRoot, name)
  mkdirSync(scratch, { recursive: true })
  mkdirSync(evidence, { recursive: true })
  const paths = prepareWorkspace(scratch)
  const watchDir = join(scratch, 'watch')
  mkdirSync(watchDir, { recursive: true })
  mkdirSync(paths.output, { recursive: true })
  const initialOutputEntries = readdirSync(paths.output)
  if (initialOutputEntries.length !== 0) throw new Error(`output directory must start empty: ${paths.output}`)

  const injection = { case: name, simulated: [], real: [] }
  const overflow = name === 'monitor-overflow'
  const burst = join(paths.sdkA, '.s3-burst')
  const holdPath = join(burst, '.hold')
  if (overflow) mkdirSync(burst, { recursive: true })
  const outsideDir = join(scratch, 'outside')
  let buildArgs = ['-j1', 'all', `BUILD_DIR=${paths.output.split(sep).join('/')}`, `GCC_PATH=${dirname(gccPath).split(sep).join('/')}`]

  if (name === 'outside-dependency') {
    // 反例：真正参与编译、但落在所有监测根之外的头文件。
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'outside.h'), '#pragma once\n#define S3_OUTSIDE_HEADER 1\n')
    const mainSource = join(paths.projectDir, 'Src', 'main.c')
    const original = readFileSync(mainSource, 'utf8')
    writeFileSync(mainSource, `#include "${join(outsideDir, 'outside.h').split(sep).join('/')}"\n${original}`)
  }

  if (name === 'outside-linker-script') {
    // 反例：链接脚本与工程内那份逐字节相同，但放在所有监测根之外。
    mkdirSync(outsideDir, { recursive: true })
    const source = join(paths.eide, 'py32f072xb.ld')
    const target = join(outsideDir, 'outside.ld')
    cpSync(source, target)
    buildArgs.push(`LDSCRIPT=${target.split(sep).join('/')}`)
    injection.setup = {
      action: 'copy-linker-script-outside', source, target,
      sourceSha256: sha256(readFileSync(source)), targetSha256: sha256(readFileSync(target)),
      contentsIdentical: sha256(readFileSync(source)) === sha256(readFileSync(target)),
    }
  }

  if (name === 'linker-script-include-outside') {
    // 反例：-T 指向根内脚本，但该脚本 INCLUDE 了根外的另一份脚本。
    mkdirSync(outsideDir, { recursive: true })
    const outsideScript = join(outsideDir, 'outside-include.ld')
    writeFileSync(outsideScript, 'S3_OUTSIDE_SCRIPT = 0x20000010;\n')
    const projectScript = join(paths.eide, 'py32f072xb.ld')
    const original = readFileSync(projectScript, 'utf8')
    writeFileSync(projectScript, `${original}\nINCLUDE "${outsideScript.split(sep).join('/')}"\n`)
    // 引用根外脚本定义的符号：链接成功即证明该脚本确实参与了本次链接。
    const mainSource = join(paths.projectDir, 'Src', 'main.c')
    const mainText = readFileSync(mainSource, 'utf8')
    writeFileSync(mainSource, `extern unsigned int S3_OUTSIDE_SCRIPT;\nconst unsigned int s3_outside_reference = (unsigned int)&S3_OUTSIDE_SCRIPT;\n${mainText}`)
    injection.setup = {
      action: 'include-linker-script-outside', projectScript, outsideScript,
      outsideSha256: sha256(readFileSync(outsideScript)),
      projectScriptSha256: sha256(readFileSync(projectScript)),
    }
  }

  if (name === 'linker-script-deep-include-outside') {
    // 反例：根外引用藏在多层根内 INCLUDE 之后，超过扫描深度上限也不能放行。
    mkdirSync(outsideDir, { recursive: true })
    const outsideScript = join(outsideDir, 'outside-deep.ld')
    writeFileSync(outsideScript, 'S3_OUTSIDE_SCRIPT = 0x20000010;\n')
    const chainDir = join(paths.eide, 'chain')
    mkdirSync(chainDir, { recursive: true })
    const depth = 7
    for (let index = 1; index <= depth; index += 1) {
      const next = index === depth
        ? outsideScript
        : join(chainDir, `chain-${index + 1}.ld`)
      writeFileSync(join(chainDir, `chain-${index}.ld`), `INCLUDE "${next.split(sep).join('/')}"\n`)
    }
    const projectScript = join(paths.eide, 'py32f072xb.ld')
    const original = readFileSync(projectScript, 'utf8')
    writeFileSync(projectScript, `${original}\nINCLUDE "${join(chainDir, 'chain-1.ld').split(sep).join('/')}"\n`)
    const mainSource = join(paths.projectDir, 'Src', 'main.c')
    const mainText = readFileSync(mainSource, 'utf8')
    writeFileSync(mainSource, `extern unsigned int S3_OUTSIDE_SCRIPT;\nconst unsigned int s3_outside_reference = (unsigned int)&S3_OUTSIDE_SCRIPT;\n${mainText}`)
    injection.setup = {
      action: 'deep-include-linker-script-outside', projectScript, outsideScript, chainDepth: depth,
      outsideSha256: sha256(readFileSync(outsideScript)),
    }
  }

  if (name === 'stale-hex') {
    // 反例：上一轮残留的 HEX + 空目标，本次构建不产生任何依赖或输出。
    const stale = Buffer.from([':020000040000FA', ':0400000001020304F2', ':00000001FF'].join('\r\n') + '\r\n', 'latin1')
    const stalePath = join(paths.output, 'Project.hex')
    writeFileSync(stalePath, stale)
    const old = new Date(Date.now() - 3_600_000)
    utimesSync(stalePath, old, old)
    writeFileSync(join(paths.eide, 'noop.mk'), 'all:\n\t@echo nothing-to-do\n')
    buildArgs = ['-j1', '-f', 'noop.mk', 'all', `BUILD_DIR=${paths.output.split(sep).join('/')}`]
  }

  const config = {
    drainMs: 150,
    barrierTimeoutMs: 5000,
    roots: [
      { key: 'project', path: paths.projectDir, recursive: true, bufferSize: 8192, barrierDir: paths.projectDir },
      { key: 'sdk', path: paths.sdkA, recursive: true, bufferSize: overflow ? 4096 : 8192, barrierDir: paths.sdkA, ...(overflow ? { holdPath, holdMs: 1600 } : {}) },
      { key: 'junction', path: paths.junction, recursive: false, bufferSize: 4096, barrierDir: paths.junction },
      { key: 'layout', path: paths.layout, recursive: false, bufferSize: 4096, barrierDir: paths.layout },
    ],
  }
  const configPath = join(scratch, 'watch-config.json')
  writeFileSync(configPath, JSON.stringify(config, null, 2))
  const watcher = spawn('pwsh', ['-NoProfile', '-File', join(here, 'input-watch.ps1'), '-Config', configPath, '-OutDir', watchDir], { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] })

  let prepared
  try {
    const readJsonIfReady = path => {
      try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
    }
    const armed = await waitFor(() => readJsonIfReady(join(watchDir, 'armed.json')), 'watcher armed', 30000)
    const armedUtc = armed.armedUtc
    const before = snapshot([paths.projectDir, paths.sdkA])
    const snapshotUtc = utc()
    const toolchainBefore = toolchainDigests()

    const logs = []
    // 构建工厂只接收显式环境：Make 需要 PATH 找到 sh/gcc，Makefile 通过 GCC_PATH 取工具链。
    const scratchTemp = join(scratch, 'tmp')
    mkdirSync(scratchTemp, { recursive: true })
    const buildEnv = {
      PATH: [dirname(makePath), dirname(gccPath), process.env['PATH']].filter(Boolean).join(';'),
      GCC_PATH: dirname(gccPath).split(sep).join('/'),
      TEMP: scratchTemp,
      TMP: scratchTemp,
    }
    prepared = await factory.prepare({
      projectId: `s3-${name}`, sessionId: 's3-session', requestId: `${name}-${Date.now()}`,
      buildConfigId: 'gcc-make', executable: makePath, args: buildArgs, cwd: paths.eide, env: buildEnv,
    }, (stream, text) => logs.push({ stream, text }))
    const preparedUtc = utc()
    const job = { pid: prepared.pid, jobHandle: prepared.jobHandle }
    await prepared.resume()
    // 立即开始消费 stdout/stderr：窗口内不 drain 会把管道写满，Make 会卡在输出上。
    const outcomePromise = prepared.wait()
    const startedUtc = utc()
    const startedMs = Date.parse(startedUtc)
    const marker = join(paths.output, 'main.o')
    const waitMarker = () => waitFor(() => existsSync(marker), 'main.o', 20000)

    if (name === 'sdk-write-revert') {
      await waitMarker()
      const target = join(paths.sdkA, 'PY32F072_HAL_Driver', 'Inc', 'py32f072_hal_gpio.h')
      const original = readFileSync(target)
      const originalHash = sha256(original)
      writeFileSync(target, Buffer.concat([original, Buffer.from('\r\n/* S3 temporary save */\r\n', 'utf8')]))
      const changedUtc = utc()
      const changedHash = sha256(readFileSync(target))
      await delay(140)
      writeFileSync(target, original)
      injection.real.push({ action: 'write-and-restore', target, changedUtc, restoredUtc: utc(), originalHash, changedHash, restoredHash: sha256(readFileSync(target)) })
      injection.real.at(-1).sameHashAfterRestore = injection.real.at(-1).originalHash === injection.real.at(-1).restoredHash
    }

    if (name === 'junction-retarget') {
      // 在最后一个编译单元完成后换目标：编译已完成，链接不再读取 Drivers，
      // 避免把「联接切换瞬间某个 gcc 正在读 SDK」的随机链接失败当成判例结果。
      await waitFor(() => existsSync(join(paths.output, 'startup_py32f072xx.o')), 'startup object', 20000)
      const targetA = armed.roots.find(root => root.key === 'junction').finalPathAtArm
      const digestA = treeDigest(paths.sdkA)
      const digestB = treeDigest(paths.sdkB)
      rmdirSync(paths.junction)
      const removedUtc = utc()
      symlinkSync(paths.sdkB, paths.junction, 'junction')
      injection.real.push({
        action: 'retarget-junction', junction: paths.junction, targetA, targetB: paths.sdkB,
        removedUtc, createdUtc: utc(), sdkDigestA: digestA, sdkDigestB: digestB, sdkContentsIdentical: digestA === digestB,
        note: '两份 SDK 逐字节相同，只有目标路径与目录身份不同；换目标发生在最后一次编译之后、链接期间',
      })
    }

    if (name === 'monitor-overflow') {
      await waitMarker()
      writeFileSync(holdPath, '')
      await delay(80)
      const filler = 'x'.repeat(96)
      for (let index = 1; index <= 200; index += 1) writeFileSync(join(burst, `${index}-${filler}`), '')
      injection.real.push({ action: 'create-200-files', directory: burst, count: 200, atUtc: utc() })
      injection.simulated.push({ action: 'callback-hold', holdPath, holdMs: 1600, why: '阻塞监测回调以稳定复现 .NET 内部缓冲区溢出；溢出错误由监测层真实报告' })
      await delay(1800)
    }

    const outcome = await outcomePromise
    const exitedUtc = utc()
    const hexFile = join(paths.output, 'Project.hex')
    const hexBuffer = existsSync(hexFile) ? readFileSync(hexFile) : undefined
    const hexStat = existsSync(hexFile) ? statSync(hexFile) : undefined
    const elfFile = join(paths.output, 'Project.elf')
    const elfFresh = existsSync(elfFile) && statSync(elfFile).mtimeMs >= startedMs - 2000
    const hexFresh = hexStat !== undefined && hexStat.mtimeMs >= startedMs - 2000
    const hexCheck = hexBuffer === undefined ? { valid: false, reason: 'missing' } : validateHex(hexBuffer)

    if (name === 'boundary-in-review') {
      // 复核窗口内写入并立即改回：前后内容相同，只有通知能证明发生过变化。
      const target = join(paths.projectDir, 'Src', 'main.c')
      const original = readFileSync(target)
      const originalHash = sha256(original)
      writeFileSync(target, Buffer.concat([original, Buffer.from('\r\n/* S3 review-window save */\r\n', 'utf8')]))
      const writtenUtc = utc()
      writeFileSync(target, original)
      const restoredUtc = utc()
      injection.real.push({ action: 'write-and-restore-in-review-window', target, writtenUtc, restoredUtc, originalHash, restoredHash: sha256(readFileSync(target)), phase: 'end-scan', note: '两次写入都在 seal 请求之前，结束扫描看到的前后内容相同' })
    }

    const finalScanStartUtc = utc()
    const after = snapshot([paths.projectDir, paths.sdkA])
    const comparison = compareSnapshots(before, after)
    const finalScanEndUtc = utc()

    writeFileSync(join(watchDir, 'seal.req'), '')
    const sealRequestedUtc = utc()
    await new Promise(done => {
      if (watcher.exitCode !== null) return done()
      watcher.once('exit', done)
      setTimeout(() => { watcher.kill(); done() }, 40000)
    })
    const sealed = JSON.parse(readFileSync(join(watchDir, 'sealed.json'), 'utf8'))
    const events = readFileSync(join(watchDir, 'watch-events.jsonl'), 'utf8').split(/\r?\n/u).filter(line => line.trim() !== '').map(line => JSON.parse(line))

    const monitored = [paths.projectDir, paths.sdkA]
    const sentinelPattern = /\.s3-seal-[0-9a-f]+$/iu
    const relevant = events.filter(event => event.kind !== 'Error' && !sentinelPattern.test(String(event.path ?? '')) && (
      underAny(String(event.path ?? ''), monitored) || underAny(String(event.oldPath ?? ''), monitored) ||
      event.root === 'junction' || event.root === 'layout'))
    const errors = events.filter(event => event.kind === 'Error').map(event => ({ root: event.root, utc: event.utc, error: event.error }))
    const identityChanged = sealed.roots.filter(root => root.identityAtArm !== root.identityAtSeal || root.finalPathAtArm !== root.finalPathAtSeal)
    const barrierFailed = sealed.barrier === undefined || sealed.barrier.ok !== true

    const dependencyInfo = actualDependencies(paths.output, paths.eide)
    // 编译经联接读取 SDK，.d 里记的是联接位置；联接目标 sdkA 才是监测根。
    const monitoredForDependencies = [paths.projectDir, paths.sdkA, paths.junction]
    const outside = [...dependencyInfo.dependencies].filter(path => !underAny(path, monitoredForDependencies))
    let dependencyReason = null
    if (dependencyInfo.files.length === 0 || dependencyInfo.dependencies.size === 0) dependencyReason = 'dependency-list-missing'
    else if (dependencyInfo.parseFailures.length > 0) dependencyReason = 'dependency-parse-failed'
    else if (outside.length > 0) dependencyReason = 'dependency-outside-monitoring'

    for (const entry of injection.real) {
      if (typeof entry.target !== 'string') continue
      const target = resolved(entry.target).toLowerCase()
      const match = [...dependencyInfo.dependencies].find(path => resolved(path).toLowerCase() === target)
      entry.inActualDependencies = match !== undefined
      if (match !== undefined) entry.dependencyPathSpelling = match
    }

    // 链接输入与工具链指纹：.d 只覆盖编译侧，链接脚本和库必须单独核对。
    const linkInputs = analyzeLinkInputs(logs.map(entry => entry.text).join(''), paths.eide, monitoredForDependencies)
    const toolchainAfter = toolchainDigests()
    const toolchainChanged = toolchainAfter.binaries.filter(binary => {
      const before = toolchainBefore.binaries.find(entry => entry.name === binary.name)
      return before === undefined || before.sha256 !== binary.sha256
    }).map(binary => binary.name)
    const linkCovered = linkInputs.found && !linkInputs.truncated && linkInputs.uncovered.length === 0
    // 链接 map 是“这份根外脚本确实参与了链接”的直接证据，和脚本解析互相印证。
    const mapPath = join(paths.output, 'Project.map')
    const mapText = existsSync(mapPath) ? readFileSync(mapPath, 'utf8') : ''
    const mapShowsOutsideSection = /S3_OUTSIDE_SCRIPT/u.test(mapText)

    const reasons = []
    if (outcome.exitCode !== 0) reasons.push('build-failed')
    if (outcome.activeProcesses !== 0) reasons.push('job-processes-remaining')
    if (errors.length > 0) reasons.push('monitor-error')
    if (identityChanged.length > 0) reasons.push('root-identity-changed')
    if (relevant.length > 0) reasons.push('input-change-observed')
    if (!comparison.same) reasons.push('input-fingerprint-changed')
    if (dependencyReason !== null) reasons.push(dependencyReason)
    if (!linkInputs.found) reasons.push('linker-input-unverified')
    else if (linkInputs.truncated) reasons.push('linker-script-depth-exceeded')
    else if (linkInputs.uncovered.length > 0) reasons.push('linker-input-outside-monitoring')
    if (toolchainChanged.length > 0) reasons.push('toolchain-input-changed')
    if (hexBuffer === undefined) reasons.push('hex-missing')
    else if (!hexFresh) reasons.push('hex-not-from-this-run')
    else if (!hexCheck.valid) reasons.push('hex-invalid')
    if (barrierFailed) reasons.push('seal-barrier-missing')
    const coverageComplete = errors.length === 0 && identityChanged.length === 0 && dependencyReason === null && linkCovered && toolchainChanged.length === 0 && !barrierFailed
    const verdict = outcome.exitCode !== 0 ? 'build_failed' : (reasons.length === 0 ? 'success' : 'artifact_unconfirmed')

    const record = {
      case: name, verdict, reasons,
      environment: { node: process.versions.node, platform: process.platform, sdkSource: sourceSdk, make: makePath, gcc: gccPath },
      timing: { armedUtc, snapshotUtc, preparedUtc, startedUtc, exitedUtc, finalScanStartUtc, finalScanEndUtc, sealRequestedUtc, sealedUtc: sealed.sealedUtc, barrierCreatedUtc: sealed.barrier?.createdUtc ?? null, barrierDeliveredUtc: sealed.barrier?.deliveredUtc ?? null },
      build: { command: [makePath, ...buildArgs], cwd: paths.eide, pid: job.pid, jobHandle: job.jobHandle, exitCode: outcome.exitCode, activeProcesses: outcome.activeProcesses },
      hex: hexBuffer === undefined ? null : {
        path: hexFile, bytes: hexBuffer.length, sha256: sha256(hexBuffer),
        modifiedUtc: new Date(hexStat.mtimeMs).toISOString(), fresh: hexFresh, valid: hexCheck.valid,
        ...(hexCheck.valid ? { records: hexCheck.records, dataRecords: hexCheck.dataRecords } : { invalidReason: hexCheck.reason }),
        elfFresh,
      },
      outputDirectory: { path: paths.output, emptyAtStart: true, entriesAtStart: initialOutputEntries.length },
      roots: sealed.roots.map(root => ({
        key: root.key, path: root.path, recursive: config.roots.find(entry => entry.key === root.key).recursive,
        finalPathAtArm: root.finalPathAtArm, finalPathAtSeal: root.finalPathAtSeal,
        identityAtArm: root.identityAtArm, identityAtSeal: root.identityAtSeal,
        eventCount: root.eventCount, errorCount: root.errorCount,
      })),
      inputs: { files: before.size, sameBeforeAfter: comparison.same, changed: comparison.changed, added: comparison.added, removed: comparison.removed },
      events: {
        total: events.length, relevant: relevant.length,
        byKind: relevant.reduce((accumulator, event) => ({ ...accumulator, [event.kind]: (accumulator[event.kind] ?? 0) + 1 }), {}),
        sample: relevant.slice(0, 12).map(event => ({ utc: event.utc, root: event.root, kind: event.kind, path: event.path })),
        ignoredSealMarkers: events.filter(event => sentinelPattern.test(String(event.path ?? ''))).length,
      },
      coverage: {
        complete: coverageComplete,
        monitorErrors: errors,
        identityChanged,
        dependency: { files: dependencyInfo.files.length, actual: dependencyInfo.dependencies.size, outside: outside.slice(0, 8), parseFailures: dependencyInfo.parseFailures.slice(0, 8), reason: dependencyReason },
        link: { ...linkInputs, covered: linkCovered, map: { path: mapPath, showsOutsideSection: mapShowsOutsideSection } },
        toolchain: { root: toolchainBefore.root, before: toolchainBefore.binaries, after: toolchainAfter.binaries, changed: toolchainChanged },
        barrier: sealed.barrier ?? null,
      },
      injection,
    }

    writeFileSync(join(evidence, 'result.json'), JSON.stringify(record, null, 2))
    writeFileSync(join(evidence, 'inputs-before.json'), JSON.stringify([...before.values()].map(({ relative, size, sha256: hash }) => ({ relative, size, sha256: hash })), null, 2))
    writeFileSync(join(evidence, 'inputs-after.json'), JSON.stringify([...after.values()].map(({ relative, size, sha256: hash }) => ({ relative, size, sha256: hash })), null, 2))
    writeFileSync(join(evidence, 'dependencies.json'), JSON.stringify({ actual: [...dependencyInfo.dependencies], outsideMonitoredRoots: outside, parseFailures: dependencyInfo.parseFailures }, null, 2))
    writeFileSync(join(evidence, 'build.log'), logs.map(entry => `[${entry.stream}] ${entry.text}`).join(''))
    if (hexBuffer !== undefined) writeFileSync(join(evidence, 'Project.hex'), hexBuffer)
    cpSync(watchDir, join(evidence, 'watch'), { recursive: true })

    const expected = expectations[name]
    const mismatches = []
    if (verdict !== expected.verdict) mismatches.push(`verdict ${verdict} != ${expected.verdict}`)
    for (const reason of expected.reasons ?? []) if (!reasons.includes(reason)) mismatches.push(`missing reason ${reason}`)
    if (expected.sameBeforeAfter !== undefined && comparison.same !== expected.sameBeforeAfter) mismatches.push(`sameBeforeAfter ${comparison.same} != ${expected.sameBeforeAfter}`)
    if (expected.coverageComplete !== undefined && coverageComplete !== expected.coverageComplete) mismatches.push(`coverage.complete ${coverageComplete} != ${expected.coverageComplete}`)

    console.log(JSON.stringify({
      case: name, verdict, reasons, exitCode: outcome.exitCode, activeProcesses: outcome.activeProcesses,
      hexSha256: hexBuffer === undefined ? null : sha256(hexBuffer), hexFresh, hexValid: hexCheck.valid,
      dependencies: dependencyInfo.dependencies.size, dependencyOutside: outside.length,
      linkScript: linkInputs.script?.kind ?? null, linkUncovered: linkInputs.uncovered.length,
      toolchainChanged: toolchainChanged.length,
      events: relevant.length, monitorErrors: errors.length, identityChanged: identityChanged.length,
      sameBeforeAfter: comparison.same, barrierOk: !barrierFailed,
      expectation: mismatches.length === 0 ? 'ok' : `MISMATCH: ${mismatches.join('; ')}`,
    }, null, 2))
    return { record, expectation: { passed: mismatches.length === 0, mismatches } }
  } finally {
    if (prepared !== undefined) prepared.close()
    if (!existsSync(join(watchDir, 'sealed.json'))) {
      try { writeFileSync(join(watchDir, 'seal.req'), '') } catch { /* 工作区可能已删 */ }
    }
    if (watcher.exitCode === null) {
      await delay(400)
      if (watcher.exitCode === null) watcher.kill()
    }
  }
}

mkdirSync(evidenceRoot, { recursive: true })
const results = []
let failed = 0
for (const name of selected) {
  const { record, expectation } = await runCase(name)
  results.push({ record, expectation })
  if (!expectation.passed) failed += 1
}
writeFileSync(join(evidenceRoot, 'summary.json'), JSON.stringify(results.map(({ record, expectation }) => ({
  case: record.case, verdict: record.verdict, reasons: record.reasons,
  exitCode: record.build.exitCode, activeProcesses: record.build.activeProcesses,
  hexSha256: record.hex?.sha256 ?? null, hexBytes: record.hex?.bytes ?? null, hexFresh: record.hex?.fresh ?? false,
  dependencies: record.coverage.dependency.actual, dependencyOutside: record.coverage.dependency.outside.length,
  linkScript: record.coverage.link?.script?.kind ?? null, linkUncovered: record.coverage.link?.uncovered?.length ?? 0,
  toolchainChanged: record.coverage.toolchain?.changed?.length ?? 0,
  relevantEvents: record.events.relevant, monitorErrors: record.coverage.monitorErrors.length,
  identityChanged: record.coverage.identityChanged.length, sameBeforeAfter: record.inputs.sameBeforeAfter,
  coverageComplete: record.coverage.complete, barrierOk: record.coverage.barrier?.ok ?? false,
  expectation: expectation.passed ? 'ok' : expectation.mismatches.join('; '),
})), null, 2))

if (failed > 0) {
  console.error(`\n${failed}/${results.length} 组的实际结果偏离预期；见 summary.json。`)
  process.exit(1)
}
console.log(`\n全部 ${results.length} 组达到预期。证据目录：${evidenceRoot}`)
console.log(`临时工作目录：${scratchRoot}${keep ? '' : '（--keep 可保留）'}`)
