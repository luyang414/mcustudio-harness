#!/usr/bin/env node
/**
 * G-16 产品层判例：直接驱动产品的 OperationBuildScheduler（真实监测适配层 +
 * 真实 Win32 构建工厂 + 真实 GCC/Make），而不是脚本层监测适配器。
 *
 * 覆盖 12 例：clean、sdk-write-revert、boundary-in-review、monitor-overflow、
 * outside-dependency、junction-retarget、outside-linker-script、
 * linker-script-include-outside、linker-script-deep-include-outside、
 * linker-script-shadowed-outside、linker-script-shadowed-outside-silent、
 * stale-hex。静默构建（make -s）没有实际链接命令时必须判 unverified，不能退回快照候选。
 *
 * 用法（Harness 仓库根，先 pnpm build）：
 *   node scripts/verify-input-seal-product.mjs --case all --evidence <目录>
 */
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

const sourceSdk = resolve(process.env['MCU_S3_SDK'] ?? 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4')
const makePath = resolve(process.env['MCU_S3_MAKE'] ?? join(homedir(), '.eide', 'bin', 'builder', 'msys', 'bin', 'make.exe'))
const gccPath = resolve(process.env['MCU_S3_GCC'] ?? join(homedir(), '.eide', 'tools', 'gcc_arm', 'bin', 'arm-none-eabi-gcc.exe'))
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'
const argv = process.argv.slice(2)
const argument = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback
}
const only = argument('case', 'all')
const evidenceRoot = resolve(argument('evidence', join(tmpdir(), `mcu-g16-product-${Date.now()}`)))
mkdirSync(evidenceRoot, { recursive: true })

const { OperationStore } = await import(new URL('../apps/operation-host/lib/store.js', import.meta.url).href)
const { OperationBuildScheduler } = await import(new URL('../apps/operation-host/lib/build-scheduler.js', import.meta.url).href)
const { configDigestOf } = await import(new URL('../apps/operation-host/lib/config-snapshot.js', import.meta.url).href)
const { createWindowsBuildProcessFactory } = await import(new URL('../apps/operation-host/lib/win32-build-process.js', import.meta.url).href)
const { defaultMonitorFactory } = await import(new URL('../apps/operation-host/lib/input-monitor.js', import.meta.url).href)

const cases = ['clean', 'sdk-write-revert', 'boundary-in-review', 'monitor-overflow', 'outside-dependency', 'junction-retarget', 'outside-linker-script', 'linker-script-include-outside', 'linker-script-deep-include-outside', 'linker-script-shadowed-outside', 'linker-script-shadowed-outside-silent', 'stale-hex']
const expected = {
  clean: { outcome: 'succeeded' },
  'sdk-write-revert': { outcome: 'unverified', inputEvidence: true },
  'boundary-in-review': { outcome: 'unverified', inputEvidence: true, reviewWindow: true },
  'monitor-overflow': { outcome: 'unverified', superseded: true },
  'outside-dependency': { outcome: 'unverified', coverageGap: 'dependency-outside-roots' },
  'junction-retarget': { outcome: 'unverified', rootIdentity: true },
  'outside-linker-script': { outcome: 'unverified', linkerOutside: true },
  'linker-script-include-outside': { outcome: 'unverified', linkerOutside: true },
  'linker-script-deep-include-outside': { outcome: 'unverified', linkerDepth: true },
  'linker-script-shadowed-outside': { outcome: 'unverified', linkerOutside: true },
  'linker-script-shadowed-outside-silent': { outcome: 'unverified', linkerCommandMissing: true, noUsableArtifacts: true },
  'stale-hex': { outcome: 'unverified', noArtifacts: true },
}

class ProbePort {
  scheduler
  messages = []
  postMessage(message) {
    this.messages.push(message)
    if (message !== null && typeof message === 'object' && message.type === 'build-job-prepared') {
      const operationId = message.operationId
      queueMicrotask(() => this.scheduler.acceptJob(operationId))
    }
  }
  onMessage() { return () => undefined }
}

const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))

/** 只读 SDK 会阻止判例在构建期间改写再恢复；先把副本改成可写 (在起始快照之前)。 */
function makeWritable(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    try {
      chmodSync(path, entry.isDirectory() ? 0o777 : 0o666)
    } catch {
      // 属性清理失败就让判例自己失败，不跳过。
    }
    if (entry.isDirectory()) makeWritable(path)
  }
}

async function waitFor(probe, label, timeoutMs = 90_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await probe()
    if (value !== undefined && value !== false) return value
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${label}`)
}

function prepareProject(caseName) {
  const scratch = mkdtempSync(join(tmpdir(), `mcu-g16-product-${caseName}-`))
  const sdk = join(scratch, 'sdk')
  const projectRoot = join(sdk, relativeProject)
  cpSync(join(sourceSdk, 'Drivers'), join(sdk, 'Drivers'), { recursive: true })
  makeWritable(join(sdk, 'Drivers'))
  for (const dir of ['Inc', 'Src', 'EIDE']) {
    mkdirSync(dirname(join(projectRoot, dir)), { recursive: true })
    cpSync(join(sourceSdk, relativeProject, dir), join(projectRoot, dir), { recursive: true })
  }
  const makefile = join(projectRoot, 'EIDE', 'Makefile')
  if (caseName === 'sdk-write-revert' || caseName === 'junction-retarget') {
    // 构建进程只有工程写权限：外部根改写由探针在构建暂停点完成，模拟真实的
    // “构建期间有人改了输入又改回”。boundary-in-review 在进程退出后的复核窗口注入。
    writeFileSync(makefile, `${readFileSync(makefile, 'utf8')}
probe-pause:
	@echo PROBE_MUTATE_START
	@sleep 3
all: probe-pause
`, 'utf8')
  }
  if (caseName === 'monitor-overflow') {
    // 一次构建里制造超过监测上限的文件事件，触发真实溢出。
    writeFileSync(makefile, `${readFileSync(makefile, 'utf8')}
probe-mutate:
	@echo PROBE_MUTATE_START
	@i=0; while [ $$i -lt 220 ]; do : > ../probe-overflow-$$i.tmp; i=$$((i+1)); done; sleep 1; rm -f ../probe-overflow-*.tmp
	@echo PROBE_MUTATE_DONE
all: probe-mutate
`, 'utf8')
  }
  if (caseName === 'outside-dependency') {
    const outside = join(scratch, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'outside.h'), 'int probe_outside_symbol(void);\n')
    writeFileSync(makefile, `${readFileSync(makefile, 'utf8')}
CFLAGS += -I${outside.split(sep).join('/')}
`, 'utf8')
    const main = join(projectRoot, 'Src', 'main.c')
    writeFileSync(main, `#include "outside.h"\n${readFileSync(main, 'utf8')}`, 'utf8')
  }
  if (caseName === 'junction-retarget') {
    const targetA = join(scratch, 'outside-a')
    const targetB = join(scratch, 'outside-b')
    mkdirSync(targetA, { recursive: true })
    mkdirSync(targetB, { recursive: true })
    writeFileSync(join(targetA, 'a.h'), 'int junction_a;\n')
    writeFileSync(join(targetB, 'b.h'), 'int junction_b;\n')
    const link = join(scratch, 'junction-root')
    symlinkSync(targetA, link, 'junction')
    return { scratch, sdk, projectRoot, junction: link, junctionTargetB: targetB }
  }
  if (caseName === 'outside-linker-script') {
    const outside = join(scratch, 'outside')
    mkdirSync(outside, { recursive: true })
    const original = join(projectRoot, 'EIDE', 'py32f072xb.ld')
    const outsideScript = join(outside, 'outside.ld')
    writeFileSync(outsideScript, readFileSync(original))
    rmSync(original, { force: true })
    writeFileSync(makefile, `${readFileSync(makefile, 'utf8')}
LDSCRIPT = ${outsideScript.split(sep).join('/')}
`, 'utf8')
  }
  if (caseName === 'linker-script-include-outside') {
    const outside = join(scratch, 'outside')
    mkdirSync(outside, { recursive: true })
    const outsideScript = join(outside, 'outside-include.ld')
    writeFileSync(outsideScript, 'PROBE_OUTSIDE = 0x20000010;\n')
    const projectScript = join(projectRoot, 'EIDE', 'py32f072xb.ld')
    writeFileSync(projectScript, `${readFileSync(projectScript, 'utf8')}\nINCLUDE "${outsideScript.split(sep).join('/')}"\n`)
    const main = join(projectRoot, 'Src', 'main.c')
    writeFileSync(main, `extern unsigned int PROBE_OUTSIDE;\nconst unsigned int probe_outside_reference = (unsigned int)&PROBE_OUTSIDE;\n${readFileSync(main, 'utf8')}`, 'utf8')
  }
  if (caseName === 'linker-script-deep-include-outside') {
    const outside = join(scratch, 'outside')
    mkdirSync(outside, { recursive: true })
    const outsideScript = join(outside, 'outside-deep.ld')
    writeFileSync(outsideScript, 'PROBE_OUTSIDE = 0x20000010;\n')
    const chainDir = join(projectRoot, 'EIDE', 'chain')
    mkdirSync(chainDir, { recursive: true })
    const depth = 7
    for (let index = 1; index <= depth; index += 1) {
      const next = index === depth ? outsideScript : join(chainDir, `chain-${index + 1}.script`)
      writeFileSync(join(chainDir, `chain-${index}.script`), `INCLUDE "${next.split(sep).join('/')}"\n`)
    }
    const projectScript = join(projectRoot, 'EIDE', 'py32f072xb.ld')
    writeFileSync(projectScript, `${readFileSync(projectScript, 'utf8')}\nINCLUDE "${join(chainDir, 'chain-1.script').split(sep).join('/')}"\n`)
    const main = join(projectRoot, 'Src', 'main.c')
    writeFileSync(main, `extern unsigned int PROBE_OUTSIDE;\nconst unsigned int probe_outside_reference = (unsigned int)&PROBE_OUTSIDE;\n${readFileSync(main, 'utf8')}`, 'utf8')
  }
  if (caseName === 'linker-script-shadowed-outside' || caseName === 'linker-script-shadowed-outside-silent') {
    // 反例：工程内保留一份未参与链接的 .ld，实际链接命令用根外脚本。
    // silent 变体用 make -s 隐藏命令回显，验证不能退回快照候选。
    const outside = join(scratch, 'outside')
    mkdirSync(outside, { recursive: true })
    const outsideScript = join(outside, 'shadow.ld')
    const projectScript = join(projectRoot, 'EIDE', 'py32f072xb.ld')
    writeFileSync(outsideScript, `${readFileSync(projectScript, 'utf8')}\nPROBE_SHADOW = 0x20000020;\n`)
    writeFileSync(makefile, `${readFileSync(makefile, 'utf8')}
LDSCRIPT = ${outsideScript.split(sep).join('/')}
`, 'utf8')
    const main = join(projectRoot, 'Src', 'main.c')
    writeFileSync(main, `extern unsigned int PROBE_SHADOW;\nconst unsigned int probe_shadow_reference = (unsigned int)&PROBE_SHADOW;\n${readFileSync(main, 'utf8')}`, 'utf8')
  }
  if (caseName === 'stale-hex') {
    // 空目标：本次不产生依赖清单也不产生 HEX；上一轮 HEX 只存在于它自己的归档。
    writeFileSync(join(projectRoot, 'EIDE', 'noop.mk'), 'all:\n\t@echo nothing-to-do\n')
  }
  return { scratch, sdk, projectRoot }
}

async function runCase(caseName) {
  const prepared = prepareProject(caseName)
  const { scratch, sdk, projectRoot, junction, junctionTargetB } = prepared
  const dataRoot = mkdtempSync(join(tmpdir(), 'mcu-g16-store-'))
  const store = OperationStore.open(join(dataRoot, 'operations.sqlite'))
  const port = new ProbePort()
  let exitObservedAt
  let mutatedAt
  let sealedAt
  const realFactory = createWindowsBuildProcessFactory()
  const scheduler = new OperationBuildScheduler(store, port, {
    async prepare(request, onOutput) {
      const prepared = await realFactory.prepare(request, onOutput)
      if (caseName === 'boundary-in-review') {
        const originalWait = prepared.wait.bind(prepared)
        prepared.wait = async () => {
          const outcome = await originalWait()
          exitObservedAt = Date.now()
          return outcome
        }
      }
      return prepared
    },
  }, {
    stopDeadlineMs: 10_000,
    ...(caseName === 'boundary-in-review' ? {
      monitorFactory: (monitorOptions) => {
        const inner = defaultMonitorFactory(monitorOptions)
        return {
          arm: roots => inner.arm(roots),
          settleBaseline: () => inner.settleBaseline?.(),
          seal: async (operationId) => {
            // 进程已退出、封存尚未完成：这才是边界判例要覆盖的复核窗口。
            mutatedAt = Date.now()
            const target = join(projectRoot, 'Src', 'main.c')
            const original = readFileSync(target)
            writeFileSync(target, Buffer.concat([original, Buffer.from('\n/* review */\n')]))
            writeFileSync(target, original)
            const result = await inner.seal(operationId)
            sealedAt = Date.now()
            return result
          },
          close: () => inner.close(),
        }
      },
    } : {}),
  })
  port.scheduler = scheduler
  try {
    const projectId = 'g16-product'
    const baseBody = {
      projectId,
      projectRoot,
      buildConfigId: 'gcc-make',
      displayName: 'GCC / Make (product probe)',
      entryType: 'makefile',
      entryPath: 'EIDE\\Makefile',
      workdir: 'EIDE',
      target: 'all',
      toolchain: 'gcc',
      projectConfigRevision: 1,
      executable: {
        path: makePath,
        version: 'GNU Make 3.81',
        size: statSync(makePath).size,
        sha256: sha256(makePath),
      },
      cwd: join(projectRoot, 'EIDE'),
      envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc' }],
      writeScopes: [projectRoot],
      outputScopeTemplate: join(projectRoot, '.mcu-desktop', 'mcu', 'builds', '{operationId}', 'output'),
      externalRoots: junction === undefined ? [sdk] : [sdk, junction],
      macros: [],
    }
    const runOne = async (argvList, revision, suffix, during) => {
      const body = { ...baseBody, revision, argv: argvList }
      const registered = scheduler.registerConfig({ ...body, configDigest: configDigestOf(body) }, {
        GCC_PATH: dirname(gccPath).split(sep).join('/'),
      })
      const submit = scheduler.submit({
        projectId,
        sessionId: 'g16-product-session',
        requestId: `req-${caseName}-${suffix}-${Date.now()}`,
        buildConfigId: 'gcc-make',
        buildConfigRevision: registered.revision,
        sessionTier: 'workspace_write',
      })
      const operationId = submit.operationId
      const awaiting = await waitFor(() => {
        const read = store.getOperation(operationId)
        return read.operation.lifecycle === 'awaiting_confirmation' ? read : undefined
      }, `${caseName} awaiting`)
      const receipt = await scheduler.confirm(operationId, awaiting.pending.planDigest, 'user:probe', 'g16-product-session', 'workspace_write')
      if (during !== undefined) await during(operationId)
      const read = await waitFor(() => {
        const current = store.getOperation(operationId)
        return ['ended', 'result_unknown'].includes(current.operation.lifecycle) ? current : undefined
      }, `${caseName} finish`)
      return { read, receipt }
    }
    const duringMutation = async (operationId) => {
      await waitFor(() => (store.getOperation(operationId).logs ?? []).some(log => log.text.includes('PROBE_MUTATE_START')),
        `${caseName} mutation marker`)
      if (caseName === 'junction-retarget' && junction !== undefined && junctionTargetB !== undefined) {
        rmSync(junction, { recursive: true, force: true, maxRetries: 5 })
        symlinkSync(junctionTargetB, junction, 'junction')
        return
      }
      const target = caseName === 'sdk-write-revert'
        ? join(sdk, 'Drivers', 'PY32F072_HAL_Driver', 'Inc', 'py32f072_hal_gpio.h')
        : join(projectRoot, 'Src', 'main.c')
      const original = readFileSync(target)
      writeFileSync(target, Buffer.concat([original, Buffer.from('\n/* probe */\n')]))
      writeFileSync(target, original)
    }
    const mutationCase = caseName === 'sdk-write-revert' || caseName === 'junction-retarget'
    let read
    let receipt
    let setupBuildHadHex
    if (caseName === 'stale-hex') {
      const first = await runOne(['-j1', 'all'], 1, 'first')
      if (first.read.result?.outcome !== 'succeeded' || first.read.attempt?.archiveDir === undefined) {
        throw new Error('stale-hex setup build did not succeed')
      }
      setupBuildHadHex = readdirSync(join(first.read.attempt.archiveDir, 'output')).some(name => name.toLowerCase().endsWith('.hex'))
      const second = await runOne(['-j1', '-f', 'noop.mk', 'all'], 2, 'second')
      read = second.read
      receipt = second.receipt
    } else {
      const argvList = caseName === 'linker-script-shadowed-outside-silent' ? ['-j1', '-s', 'all'] : ['-j1', 'all']
      const current = await runOne(argvList, 1, 'main', mutationCase ? duringMutation : undefined)
      read = current.read
      receipt = current.receipt
    }
    const facts = read.attempt?.facts ?? {}
    const seal = facts.seal ?? {}
    const coverage = facts.coverage ?? {}
    const result = read.result ?? {}
    const gaps = Array.isArray(facts.evidenceGaps) ? facts.evidenceGaps : []
    const verdict = {
      case: caseName,
      lifecycle: read.operation.lifecycle,
      outcome: result.outcome,
      failureCode: result.failureCode ?? null,
      exitCode: facts.exitCode,
      evidenceGaps: gaps,
      snapshotOk: facts.snapshotOk,
      monitor: { complete: seal.complete, changed: seal.changed, overflow: seal.overflow },
      coverageGap: coverage.gap ?? null,
      receiptLifecycle: receipt.lifecycle,
      productProject: projectRoot,
    }
    const want = expected[caseName]
    let ok = verdict.outcome === want.outcome
    if (want.inputEvidence === true) {
      // 产品层的判据是“不可归属的输入变化被拒绝”：命名事件或时间戳证据都算。
      ok &&= seal.changed === true || gaps.some(gap => /input-restored|directory-changed/u.test(gap))
    }
    if (want.superseded === true) {
      ok &&= seal.overflow === true || gaps.some(gap => /directory-changed/u.test(gap))
    }
    if (want.coverageGap !== undefined) ok &&= verdict.coverageGap === want.coverageGap
    if (want.rootIdentity === true) ok &&= gaps.some(gap => gap.startsWith('root-identity-changed'))
    if (want.linkerGap === true) ok &&= gaps.includes('linker-script-unresolved')
    if (want.linkerOutside === true) ok &&= gaps.some(gap => gap.startsWith('linker-input-outside-monitoring'))
    if (want.linkerCommandMissing === true) ok &&= gaps.includes('linker-command-missing')
    if (want.noUsableArtifacts === true) ok &&= (Array.isArray(result.artifacts) ? result.artifacts.length : 0) === 0
    if (want.linkerDepth === true) ok &&= gaps.includes('linker-script-depth-exceeded')
    if (want.reviewWindow === true) {
      const ordered = typeof exitObservedAt === 'number' && typeof mutatedAt === 'number' && typeof sealedAt === 'number'
        && exitObservedAt <= mutatedAt && mutatedAt <= sealedAt
      verdict.reviewWindowOrder = {
        exitedAt: exitObservedAt ?? null,
        mutatedAt: mutatedAt ?? null,
        sealedAt: sealedAt ?? null,
        ordered,
      }
      ok &&= ordered && gaps.some(gap => /input-restored|directory-changed/u.test(gap))
    }
    if (want.noArtifacts === true) {
      const outputDir = read.attempt?.archiveDir === undefined ? undefined : join(read.attempt.archiveDir, 'output')
      const archiveHasHex = outputDir !== undefined && readdirSync(outputDir).some(name => name.toLowerCase().endsWith('.hex'))
      ok &&= (Array.isArray(result.artifacts) ? result.artifacts.length : 0) === 0 && !archiveHasHex
      verdict.setupBuildHadHex = setupBuildHadHex
      verdict.staleArchiveHasHex = archiveHasHex
    }
    verdict.expectation = ok ? 'ok' : 'mismatch'
    if (!ok && read.attempt?.archiveDir !== undefined) {
      try {
        const log = readFileSync(join(read.attempt.archiveDir, 'build.log'), 'utf8')
        verdict.buildLogTail = log.split(/\r?\n/u).slice(-25)
      } catch { /* no log */ }
    }
    writeFileSync(join(evidenceRoot, `${caseName}.json`), `${JSON.stringify({ verdict, facts }, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify(verdict))
    return ok
  } finally {
    try { store.close() } catch { /* already closed */ }
    // 归档目录里的文件句柄在监测关闭后应已释放；关闭失败不掩盖判例结果。
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

const selected = only === 'all' ? cases : [only]
const outcomes = []
for (const caseName of selected) {
  if (!cases.includes(caseName)) throw new Error(`unknown case: ${caseName}`)
  outcomes.push({ case: caseName, ok: await runCase(caseName) })
}
console.log('PRODUCT_CASE_RESULT', JSON.stringify(outcomes))
if (outcomes.some(item => !item.ok)) process.exit(1)
