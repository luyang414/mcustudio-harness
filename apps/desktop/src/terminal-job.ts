import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/** Keep the shell tree tied to the Electron main process, even if it exits abruptly. */
export function bindWindowsTerminal(pid: number): () => void {
  const koffi = require('koffi') as typeof import('koffi')
  const kernel = koffi.load('kernel32.dll')
  const create = kernel.func('void * __stdcall CreateJobObjectW(void *, void *)')
  const configure = kernel.func('int __stdcall SetInformationJobObject(void *, int, void *, uint32_t)')
  const open = kernel.func('void * __stdcall OpenProcess(uint32_t, int, uint32_t)')
  const assign = kernel.func('int __stdcall AssignProcessToJobObject(void *, void *)')
  const close = kernel.func('int __stdcall CloseHandle(void *)')
  const job = create(null, null) as unknown
  if (!job) throw new Error('Unable to allocate terminal Job')
  let adopted = false
  try {
    const information = Buffer.alloc(process.arch === 'ia32' ? 112 : 144)
    information.writeUInt32LE(0x2000, 16) // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!configure(job, 9, information, information.length)) throw new Error('Unable to configure terminal Job')
    const processHandle = open(0x0101, 0, pid) as unknown // PROCESS_SET_QUOTA | PROCESS_TERMINATE
    if (!processHandle) throw new Error('Unable to open terminal shell process')
    try {
      if (!assign(job, processHandle)) throw new Error('Unable to attach the shell to its Job')
      adopted = true
    } finally { close(processHandle) }
  } finally { if (!adopted) close(job) }

  let running = true
  return () => {
    if (!running) return
    running = false
    close(job)
  }
}
