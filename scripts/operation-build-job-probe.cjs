// Headless Windows integration probe. Uses the compiled operation Host and desktop Job lifecycle.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { dirname, join, resolve, sep } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')
const { app, utilityProcess } = require('electron')

const scratch = process.env.MCU_PROBE_SCRATCH
assert.ok(scratch, 'Launch with verify-operation-build-job.mjs')
const databasePath = join(scratch, 'operations.sqlite')
const relativeProject = 'Projects/PY32F072-STK/Example/EXTI/EXTI_ToggleLed_IT'
app.setPath('userData', scratch)

async function poll(check, label, timeout = 12000) {
  const end = Date.now() + timeout
  do {
    const result = check()
    if (result !== undefined && result !== false) return result
    await delay(25)
  } while (Date.now() < end)
  throw new Error(`Timed out waiting for ${label}`)
}

function findHex(directories) {
  for (const directory of directories) {
    if (!existsSync(directory)) continue
    const match = readdirSync(directory).find(name => name.toLowerCase().endsWith('.hex'))
    if (match !== undefined) return join(directory, match)
  }
  throw new Error(`No HEX found in: ${directories.join(', ')}`)
}

async function run() {
  assert.equal(process.platform, 'win32')
  const source = process.env.MCU_PROBE_SDK
  const executable = process.env.MCU_PROBE_MAKE
  const gcc = process.env.MCU_PROBE_GCC
  assert.ok(source && executable && gcc, 'Set MCU_PROBE_SDK, MCU_PROBE_MAKE, and MCU_PROBE_GCC')
  const sdk = join(scratch, 'sdk')
  const example = join(sdk, relativeProject)
  const cwd = join(example, 'EIDE')
  cpSync(join(source, 'Drivers'), join(sdk, 'Drivers'), { recursive: true })
  for (const dir of ['Inc', 'Src', 'EIDE']) {
    const destination = join(example, dir)
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(join(source, relativeProject, dir), destination, { recursive: true })
  }
  writeFileSync(join(cwd, 'probe-stop.mk'), 'include Makefile\n.PHONY: probe-stop\nprobe-stop: all\n\tping.exe -t 127.0.0.1\n')
  await app.whenReady()
  const appDirectory = resolve(process.env.MCU_PROBE_APP_DIR)
  const hostEntry = createRequire(join(appDirectory, 'package.json')).resolve('@agent-desktop/operation-host/process')
  const importDesktopFile = name => import(pathToFileURL(join(appDirectory, 'lib', name)).href)
  const { OperationHostLifecycle } = await importDesktopFile('operation-host-lifecycle.js')
  const { OperationJobRegistry, createWindowsOperationJobControl } = await importDesktopFile('operation-job-registry.js')
  const jobs = new OperationJobRegistry(createWindowsOperationJobControl())
  const messages = []
  const adoptionErrors = []
  let child
  let lastHostExit
  let sequence = 0
  const probeSessionId = 'd04-probe-session'
  const host = new OperationHostLifecycle({
    jobs,
    spawn() {
      child = utilityProcess.fork(hostEntry, [], {
        env: { ...process.env, MCU_OPERATION_DB_PATH: databasePath }, stdio: 'pipe',
      })
      child.stderr.on('data', chunk => process.stderr.write(chunk))
      child.stdout.resume()
      return child
    },
    onMessage: (message) => {
      messages.push(message)
      // Host 派发前会向主进程核对当前会话与权限档；探针扮演主进程，必须回执。
      if (message !== null && typeof message === 'object'
        && message.type === 'build-authorization-request'
        && typeof message.requestId === 'string') {
        host.send({
          type: 'build-authorization',
          requestId: message.requestId,
          sessionId: probeSessionId,
          sessionTier: 'workspace_write',
        })
      }
    },
    onExit: code => { lastHostExit = code },
    onJobError: error => adoptionErrors.push(String(error)),
  })
  const request = async (method, fields = {}) => {
    const id = `probe-${++sequence}`
    assert.ok(host.send({ id, method, ...fields }), `could not send ${method}`)
    const reply = await poll(() => messages.find(message => message.id === id), method)
    assert.equal(reply.ok, true, `${method}: ${reply.error}`)
    return reply.result
  }
  const projectId = 'd04-probe'
  const makeBytes = readFileSync(executable)
  const makeIdentity = {
    path: executable,
    version: 'GNU Make (probe)',
    size: makeBytes.length,
    sha256: createHash('sha256').update(makeBytes).digest('hex'),
  }
  const gccPath = dirname(gcc).split(sep).join('/')
  const snapshotFor = (buildConfigId, argv) => ({
    projectId,
    projectRoot: example,
    buildConfigId,
    revision: 1,
    displayName: buildConfigId === 'gcc-make' ? 'GCC / Make (probe)' : 'GCC / Make stop recipe (probe)',
    entryType: 'makefile',
    entryPath: 'EIDE/Makefile',
    workdir: 'EIDE',
    target: 'all',
    toolchain: 'gcc',
    projectConfigRevision: 1,
    executable: makeIdentity,
    argv,
    cwd,
    envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc' }],
    writeScopes: [example],
    outputScopeTemplate: join(example, '.mcu-desktop', 'mcu', 'builds', '{operationId}', 'output'),
    // 真实布局里 Drivers 在工程目录之外；登记 SDK 根为外部监测根。
    externalRoots: [sdk],
    macros: [],
  })
  /** 提交后在闸口停住；用户确认（页面动作）之后才派发。 */
  const submitAndConfirm = async (requestId, buildConfigId) => {
    const receipt = await request('submitBuild', {
      input: {
        projectId,
        sessionId: probeSessionId,
        requestId,
        buildConfigId,
        buildConfigRevision: 1,
        sessionTier: 'workspace_write',
      },
    })
    const awaiting = await poll(
      () => messages.find(message => message.type === 'build-awaiting-confirmation' && message.operationId === receipt.operationId),
      `${buildConfigId} awaiting confirmation`,
    )
    assert.ok(awaiting, 'host must stop at awaiting_confirmation before dispatch')
    const pending = await request('getOperation', { operationId: receipt.operationId })
    assert.equal(pending.operation.lifecycle, 'awaiting_confirmation')
    assert.ok(pending.pending, 'pending plan must be readable for review')
    await request('confirmOperation', {
      operationId: receipt.operationId,
      planDigest: pending.pending.planDigest,
      decidedBy: 'user:probe',
      sessionId: probeSessionId,
      sessionTier: 'workspace_write',
    })
    return receipt
  }
  try {
    await host.start()
    await request('registerBuildConfig', {
      snapshot: snapshotFor('gcc-make', ['-j1', 'all']),
      envValues: { GCC_PATH: gccPath },
    })
    await request('registerBuildConfig', {
      snapshot: snapshotFor('probe-stop', ['-j1', '-f', 'probe-stop.mk', 'probe-stop']),
      envValues: { GCC_PATH: gccPath },
    })

    const normal = await submitAndConfirm('original', 'gcc-make')
    const finished = await poll(
      () => messages.find(message => message.type === 'build-finished' && message.operationId === normal.operationId),
      'GCC build completion',
    )
    const recorded = await request('getOperation', { operationId: normal.operationId })
    const log = recorded.logs.map(row => row.text).join('')
    assert.equal(finished.lifecycle, 'ended', JSON.stringify(finished))
    assert.equal(recorded.operation.lifecycle, 'ended')
    // 真实 EIDE 构建的结论取决于输入证据：成功与产物未确认都是合法结果，但退出码必须是 0。
    assert.ok(['succeeded', 'unverified'].includes(recorded.result.outcome), JSON.stringify(recorded.result))
    assert.equal(recorded.result.processExit.exitCode, 0, log)
    assert.match(log, /arm-none-eabi-gcc/i)
    assert.equal(jobs.has(normal.operationId), false)
    assert.ok(recorded.attempt.archiveDir, 'attempt must record the archive directory')
    const hexPath = findHex([
      join(recorded.attempt.archiveDir, 'output'),
      join(cwd, 'Project'),
      cwd,
    ])
    const hex = readFileSync(hexPath)

    const interrupted = await submitAndConfirm('interrupted', 'probe-stop')
    // Confirm this is the long recipe after the real compiler/linker stages.
    const recipeDeadline = Date.now() + 12000
    for (;;) {
      const record = await request('getOperation', { operationId: interrupted.operationId })
      if (record.logs.map(row => row.text).join('').includes('ping.exe -t')) break
      assert.ok(Date.now() < recipeDeadline && ['running', 'stopping'].includes(record.operation.lifecycle), JSON.stringify(record.operation))
      await delay(25)
    }
    const activeBeforeHostExit = await poll(() => {
      const active = jobs.activeProcesses(interrupted.operationId)
      return active >= 2 && active
    }, 'Make and the long recipe')
    child.kill()
    await poll(() => !host.running, 'utility Host exit')
    const interruptedHostExitCode = lastHostExit
    const activeAfterHostExit = jobs.activeProcesses(interrupted.operationId)
    assert.ok(activeAfterHostExit >= 2)
    jobs.terminate(interrupted.operationId, 73)
    const activeAfterStop = await poll(() => jobs.activeProcesses(interrupted.operationId) === 0 && 'zero', 'Job process tree exit')
    assert.equal(activeAfterStop, 'zero')
    assert.equal(jobs.release(interrupted.operationId), true)
    await host.start()
    const recovered = await request('getOperation', { operationId: interrupted.operationId })
    assert.equal(recovered.operation.lifecycle, 'result_unknown')
    assert.equal(recovered.occupancy.state, 'release_pending')
    await request('confirmResourcesReleased', { operationId: interrupted.operationId, evidence: 'job-active-processes:0' })
    const afterRelease = await request('getOperation', { operationId: interrupted.operationId })
    assert.equal(afterRelease.occupancy.state, 'released')
    assert.equal(afterRelease.occupancy.evidence, 'job-active-processes:0')
    assert.equal(afterRelease.result.outcome, 'unknown')
    assert.deepEqual(adoptionErrors, [])
    console.log(JSON.stringify({
      status: 'pass', electron: process.versions.electron, appFiles: process.env.MCU_PROBE_APP_FILES,
      originalBuild: {
        exitCode: recorded.result.processExit.exitCode,
        lifecycle: recorded.operation.lifecycle,
        outcome: recorded.result.outcome,
        hexBytes: hex.length,
        hexSha256: createHash('sha256').update(hex).digest('hex'),
        logChunks: recorded.logs.length,
      },
      interruptedBuild: {
        activeBeforeHostExit,
        activeAfterHostExit,
        activeAfterStop: 0,
        hostExitCode: interruptedHostExitCode,
        recoveredLifecycle: recovered.operation.lifecycle,
        occupancyEvidence: afterRelease.occupancy.evidence,
      },
    }, null, 2))
  } finally {
    await host.stop().finally(() => host.stopRetainedJobs())
  }
}

run().then(() => app.exit(0)).catch(error => {
  console.error('OPERATION_BUILD_JOB_PROBE_FAILED', error)
  app.exit(1)
})
