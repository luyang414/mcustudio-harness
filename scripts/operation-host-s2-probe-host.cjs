const { activeProcesses, closeHandle, resumeThread, spawnSuspendedMake, terminateJob } = require('./operation-host-s2-win32.cjs')

const parent = process.parentPort
if (!parent) throw new Error('S2 probe host must run inside Electron utilityProcess')

let owned
let state = 'starting'
let threadHandle
let processHandle

function fail(error) {
  try {
    if (owned) {
      if (owned.job) terminateJob(owned.job, 1)
      closeHandle(owned.job)
    }
  } catch {}
  try { if (threadHandle) closeHandle(threadHandle) } catch {}
  try { if (processHandle) closeHandle(processHandle) } catch {}
  console.error('OPERATION_HOST_S2_HOST_FAILED', error instanceof Error ? error.stack : String(error))
  process.exit(1)
}

try {
  owned = spawnSuspendedMake({
    makePath: process.env['MCU_S2_MAKE_PATH'],
    makefilePath: process.env['MCU_S2_MAKEFILE_PATH'],
    workDirectory: process.env['MCU_S2_WORK_DIRECTORY'],
    parentPid: Number(process.env['MCU_S2_MAIN_PID']),
  })
  threadHandle = owned.threadHandle
  processHandle = owned.processHandle
  state = 'suspended'
  parent.postMessage({
    type: 'prepared',
    pid: owned.pid,
    jobHandle: owned.remoteJob.toString(),
    activeProcesses: activeProcesses(owned.job),
  })
} catch (error) {
  fail(error)
}

parent.on('message', event => {
  const message = event.data
  try {
    if (message?.type === 'resume' && state === 'suspended') {
      const previousSuspendCount = resumeThread(threadHandle)
      if (previousSuspendCount === 0xFFFFFFFF) throw new Error('ResumeThread failed')
      closeHandle(threadHandle)
      threadHandle = null
      state = 'running'
      parent.postMessage({ type: 'resumed', previousSuspendCount })
      return
    }
    if (message?.type === 'shutdown' && state === 'running') {
      closeHandle(owned.job)
      owned.job = null
      closeHandle(processHandle)
      processHandle = null
      parent.postMessage({ type: 'original-closed' })
      state = 'stopping'
      setImmediate(() => process.exit(0))
    }
  } catch (error) {
    fail(error)
  }
})
