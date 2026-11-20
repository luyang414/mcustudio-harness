const koffi = require('koffi')
const kernel = koffi.load('kernel32.dll')
const PVOID = koffi.pointer('void')
const PPVOID = koffi.pointer(PVOID)

const bind = (name, result, args) => kernel.func('__stdcall', name, result, args)
const createJob = bind('CreateJobObjectW', PVOID, [PVOID, 'str16'])
const setJobInfo = bind('SetInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32'])
const assignProcess = bind('AssignProcessToJobObject', 'int', [PVOID, PVOID])
const closeHandle = bind('CloseHandle', 'int', [PVOID])
const duplicateHandle = bind('DuplicateHandle', 'int', [PVOID, PVOID, PVOID, PPVOID, 'uint32', 'int', 'uint32'])
const getLastError = bind('GetLastError', 'uint32', [])
const openProcess = bind('OpenProcess', PVOID, ['uint32', 'int', 'uint32'])
const queryJob = bind('QueryInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32', PPVOID])
const resumeThread = bind('ResumeThread', 'uint32', [PVOID])
const terminateProcess = bind('TerminateProcess', 'int', [PVOID, 'uint32'])
const terminateJob = bind('TerminateJobObject', 'int', [PVOID, 'uint32'])

const STARTUPINFOW = koffi.struct('MCU_OPERATION_HOST_S2_STARTUPINFOW', {
  cb: 'uint32',
  lpReserved: 'str16',
  lpDesktop: 'str16',
  lpTitle: 'str16',
  dwX: 'uint32',
  dwY: 'uint32',
  dwXSize: 'uint32',
  dwYSize: 'uint32',
  dwXCountChars: 'uint32',
  dwYCountChars: 'uint32',
  dwFillAttribute: 'uint32',
  dwFlags: 'uint32',
  wShowWindow: 'uint16',
  cbReserved2: 'uint16',
  lpReserved2: koffi.pointer('uint8'),
  hStdInput: PVOID,
  hStdOutput: PVOID,
  hStdError: PVOID,
})
const PROCESS_INFORMATION = koffi.struct('MCU_OPERATION_HOST_S2_PROCESS_INFORMATION', {
  hProcess: PVOID,
  hThread: PVOID,
  dwProcessId: 'uint32',
  dwThreadId: 'uint32',
})
const createProcess = bind('CreateProcessW', 'int', [
  'str16', 'str16', PVOID, PVOID, 'int', 'uint32', PVOID, 'str16',
  koffi.pointer(STARTUPINFOW), koffi.pointer(PROCESS_INFORMATION),
])

function expectWin32(ok, action) {
  if (!ok) throw new Error(`${action} failed (win32=${getLastError()})`)
}

function isNull(handle) {
  return handle === null || handle === undefined || handle === 0n
}

function activeProcesses(job) {
  const info = Buffer.alloc(48)
  const returned = koffi.alloc(PVOID, 1)
  try {
    expectWin32(queryJob(job, 1, info, info.length, returned), 'QueryInformationJobObject')
    return info.readUInt32LE(40)
  } finally {
    koffi.free(returned)
  }
}

function spawnSuspendedMake({ makePath, makefilePath, workDirectory, parentPid }) {
  const job = createJob(null, null)
  if (isNull(job)) throw new Error(`CreateJobObjectW failed (win32=${getLastError()})`)
  let processHandle = null
  let threadHandle = null
  let parentHandle = null
  let startupInfo = null
  let processInfo = null
  let assigned = false
  try {
    const limits = Buffer.alloc(144)
    limits.writeUInt32LE(0x2000, 16)
    expectWin32(setJobInfo(job, 9, limits, limits.length), 'SetInformationJobObject')

    startupInfo = koffi.alloc(STARTUPINFOW, 1)
    koffi.encode(startupInfo, STARTUPINFOW, {
      cb: STARTUPINFOW.size,
      lpReserved: null,
      lpDesktop: null,
      lpTitle: null,
      dwX: 0,
      dwY: 0,
      dwXSize: 0,
      dwYSize: 0,
      dwXCountChars: 0,
      dwYCountChars: 0,
      dwFillAttribute: 0,
      dwFlags: 1,
      wShowWindow: 0,
      cbReserved2: 0,
      lpReserved2: null,
      hStdInput: null,
      hStdOutput: null,
      hStdError: null,
    })
    processInfo = koffi.alloc(PROCESS_INFORMATION, 1)
    const commandLine = `"${makePath}" -f "${makefilePath}" all`
    const created = createProcess(
      makePath,
      commandLine,
      null,
      null,
      0,
      0x4 | 0x400 | 0x08000000,
      null,
      workDirectory,
      startupInfo,
      processInfo,
    )
    expectWin32(created, 'CreateProcessW(CREATE_SUSPENDED Make)')
    const info = koffi.decode(processInfo, PROCESS_INFORMATION)
    processHandle = info.hProcess
    threadHandle = info.hThread
    if (isNull(processHandle) || isNull(threadHandle)) throw new Error('CreateProcessW returned empty process handles')

    expectWin32(assignProcess(job, processHandle), 'AssignProcessToJobObject')
    assigned = true

    parentHandle = openProcess(0x0040, 0, parentPid)
    if (isNull(parentHandle)) throw new Error(`OpenProcess(PROCESS_DUP_HANDLE) failed (win32=${getLastError()})`)
    const targetSlot = koffi.alloc(PVOID, 1)
    let remoteJob
    try {
      expectWin32(duplicateHandle(-1n, job, parentHandle, targetSlot, 0, 0, 2), 'DuplicateHandle(Job to main process)')
      remoteJob = koffi.decode(targetSlot, PVOID)
    } finally {
      koffi.free(targetSlot)
      closeHandle(parentHandle)
      parentHandle = null
    }
    if (isNull(remoteJob)) throw new Error('DuplicateHandle returned an empty Job handle')
    return {
      job,
      processHandle,
      threadHandle,
      pid: info.dwProcessId,
      remoteJob: BigInt(remoteJob),
    }
  } catch (error) {
    if (assigned) terminateJob(job, 1)
    else if (!isNull(processHandle)) terminateProcess(processHandle, 1)
    if (!isNull(threadHandle)) closeHandle(threadHandle)
    if (!isNull(processHandle)) closeHandle(processHandle)
    closeHandle(job)
    throw error
  } finally {
    if (!isNull(parentHandle)) closeHandle(parentHandle)
    if (!isNull(startupInfo)) koffi.free(startupInfo)
    if (!isNull(processInfo)) koffi.free(processInfo)
  }
}

module.exports = { activeProcesses, closeHandle, expectWin32, resumeThread, spawnSuspendedMake, terminateJob }
