const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { app, utilityProcess } = require('electron')
const { activeProcesses, closeHandle, expectWin32, terminateJob } = require('./operation-host-s2-win32.cjs')

const makePath = process.env['MCU_S2_MAKE_PATH']
const probeRoot = __dirname
const scratch = mkdtempSync(join(tmpdir(), 'mcu-operation-host-s2-'))
const workDirectory = join(scratch, 'make-work')
mkdirSync(workDirectory)
writeFileSync(join(workDirectory, 'Makefile'), '.PHONY: all\nall:\n\tping.exe -t 127.0.0.1\n', 'utf8')

function waitForMessage(child, type, timeoutMs = 10000) {
  const queued = child.__s2Messages ??= []
  const existing = queued.findIndex(frame => frame?.type === type)
  if (existing >= 0) return Promise.resolve(queued.splice(existing, 1)[0])
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`utility Host message timeout: ${type}`)), timeoutMs)
    const finish = (error, frame) => {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onExit)
      if (error) reject(error)
      else resolve(frame)
    }
    const onMessage = frame => {
      if (frame?.type === type) finish(null, frame)
      else queued.push(frame)
    }
    const onExit = code => finish(new Error(`utility Host exited before ${type}: ${code}`))
    child.on('message', onMessage)
    child.on('exit', onExit)
  })
}

function waitForExit(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('utility Host exit timeout')), timeoutMs)
    const finish = (error, code) => {
      clearTimeout(timer)
      child.off('exit', onExit)
      if (error) reject(error)
      else resolve(code)
    }
    const onExit = code => finish(null, code)
    child.on('exit', onExit)
  })
}

async function waitForProcessCount(job, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  let count = activeProcesses(job)
  while (!predicate(count) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25))
    count = activeProcesses(job)
  }
  return count
}

async function run() {
  if (process.platform !== 'win32') throw new Error('S2 probe requires Windows')
  if (!makePath) throw new Error('MCU_S2_MAKE_PATH is required')
  await app.whenReady()

  let host
  let job
  let completed = false
  try {
    host = utilityProcess.fork(join(probeRoot, 'operation-host-s2-probe-host.cjs'), [], {
      env: {
        ...process.env,
        MCU_S2_MAIN_PID: String(process.pid),
        MCU_S2_MAKEFILE_PATH: join(workDirectory, 'Makefile'),
        MCU_S2_WORK_DIRECTORY: workDirectory,
      },
      serviceName: 'mcu-operation-host-s2-probe',
      stdio: 'pipe',
    })
    host.stderr?.setEncoding('utf8').on('data', chunk => process.stderr.write(chunk))
    host.stdout?.setEncoding('utf8').on('data', chunk => process.stdout.write(chunk))

    const prepared = await waitForMessage(host, 'prepared')
    job = BigInt(prepared.jobHandle)
    const countBeforeResume = activeProcesses(job)
    assert.equal(countBeforeResume, 1, 'Make must be assigned to the Job while still suspended')
    assert.equal(prepared.activeProcesses, 1)

    const resumed = waitForMessage(host, 'resumed')
    host.postMessage({ type: 'resume' })
    await resumed
    const countWhileMakeRuns = await waitForProcessCount(job, count => count >= 2)
    assert.ok(countWhileMakeRuns >= 2, `Make and its recipe process must share the Job (active=${countWhileMakeRuns})`)

    const originalClosed = waitForMessage(host, 'original-closed')
    const hostExit = waitForExit(host)
    host.postMessage({ type: 'shutdown' })
    await originalClosed
    const hostExitCode = await hostExit
    assert.equal(hostExitCode, 0)
    const countAfterHostExit = activeProcesses(job)
    assert.ok(countAfterHostExit >= 2, `duplicated Job must retain Make descendants after Host exit (active=${countAfterHostExit})`)

    expectWin32(terminateJob(job, 73), 'TerminateJobObject from main after Host exit')
    const countAfterStop = await waitForProcessCount(job, count => count === 0)
    assert.equal(countAfterStop, 0, 'all processes in the Make tree must exit after Job termination')
    completed = true
    console.log(JSON.stringify({
      status: 'pass',
      electron: process.versions.electron,
      makePath,
      makePid: prepared.pid,
      countBeforeResume,
      countWhileMakeRuns,
      countAfterHostExit,
      countAfterStop,
      hostExitCode,
      originalHandleClosedBeforeHostExit: true,
    }, null, 2))
  } finally {
    if (job !== undefined) {
      try {
        if (activeProcesses(job) > 0) terminateJob(job, 1)
      } catch {}
      closeHandle(job)
    }
    if (host && host.pid !== undefined) {
      try { host.kill() } catch {}
      try { await waitForExit(host, 2000) } catch {}
    }
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  if (!completed) throw new Error('S2 probe did not complete')
}

run().then(() => app.quit()).catch(error => {
  console.error('OPERATION_HOST_S2_FAILED', error instanceof Error ? error.stack : String(error))
  app.exit(1)
})
