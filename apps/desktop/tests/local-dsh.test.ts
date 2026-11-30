import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Session } from 'electron'
import { expect, it } from 'vitest'
import { configureLocalDshSession, localDshPartition, localDshScheme } from '../src/local-dsh.js'

it('DSH 使用持久会话分区，草稿等 localStorage 不随进程退出丢失', () => {
  expect(localDshScheme).toBe('dsh-local')
  expect(localDshPartition).toBe('persist:dsh-local')
})

interface FakeSession {
  readonly session: Session
  readonly handlers: Map<string, (request: Request) => Promise<Response>>
}

function fakeSession(): FakeSession {
  const handlers = new Map<string, (request: Request) => Promise<Response>>()
  const session = {
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    on() {},
    webRequest: { onBeforeRequest() {} },
    protocol: {
      handle(scheme: string, handler: (request: Request) => Promise<Response>) {
        handlers.set(scheme, handler)
      },
    },
  }
  return { session: session as unknown as Session, handlers }
}

function writeRoutes(directory: string, file: string): void {
  writeFileSync(join(directory, 'routes.json'), JSON.stringify({
    csp: "default-src 'none'",
    files: { '/index.html': { file, type: 'text/html' } },
  }))
}

async function requestIndex(handler: (request: Request) => Promise<Response>): Promise<Response> {
  return handler({ method: 'GET', url: 'dsh-local://app/index.html' } as Request)
}

it('开发模式按请求重读 routes.json，重建后无需重启 Main', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'local-dsh-'))
  try {
    writeFileSync(join(directory, 'a'.repeat(64)), 'first')
    writeRoutes(directory, 'a'.repeat(64))
    const { session, handlers } = fakeSession()
    await configureLocalDshSession(session, directory, { watchRoutes: true })
    const handler = handlers.get(localDshScheme)!
    expect(await (await requestIndex(handler)).text()).toBe('first')

    writeFileSync(join(directory, 'b'.repeat(64)), 'second')
    writeRoutes(directory, 'b'.repeat(64))
    expect(await (await requestIndex(handler)).text()).toBe('second')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('打包模式保持启动时路由快照，请求不反复读取 routes.json', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'local-dsh-'))
  try {
    writeFileSync(join(directory, 'a'.repeat(64)), 'first')
    writeRoutes(directory, 'a'.repeat(64))
    const { session, handlers } = fakeSession()
    await configureLocalDshSession(session, directory)
    const handler = handlers.get(localDshScheme)!
    expect(await (await requestIndex(handler)).text()).toBe('first')

    writeFileSync(join(directory, 'b'.repeat(64)), 'second')
    writeRoutes(directory, 'b'.repeat(64))
    expect(await (await requestIndex(handler)).text()).toBe('first')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
