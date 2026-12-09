import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { beforeAll, expect, it } from 'vitest'

const target = 'packages/api/workspace-controller/src/client/model.ts'
const workspace = {
  workspaceId: 'same-project-id', path: 'D:/Project/sample', title: 'sample',
  createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z', sessionIds: ['saved-session'],
}
const opened = { ok: true, value: { workspace, created: true } } as const
const removed = { ok: true, value: { deleted: true } } as const
type Remote = { create: () => Promise<typeof opened>; delete: () => Promise<typeof removed> }
type Model = {
  create(input: { path: string }): Promise<typeof opened>
  delete(workspaceId: string): Promise<typeof removed>
  getSnapshot(): { items: readonly typeof workspace[] }
  replaceBaseline(value: { items: readonly typeof workspace[]; archivedSessionIds: []; pinnedSessionIds: [] }): void
}
let ClientWorkspaceModel: new (remote: Remote) => Model

beforeAll(async () => {
  const root = resolve('vendor/dsh-frontend')
  const source = readFileSync(resolve(root, 'source', target), 'utf8').replaceAll('\r\n', '\n')
  const { workspaceRegistrationOverlay } = await import(pathToFileURL(resolve(root, 'workspace-registration.mjs')).href)
  const patched = workspaceRegistrationOverlay.apply(target, source)
  const bundle = await build({ stdin: { contents: patched, loader: 'ts' }, bundle: true, write: false, format: 'esm', plugins: [{
    name: 'workspace-model-platform-stubs',
    setup(builder) {
      builder.onResolve({ filter: /^@deepseek-ai\/(dsh-client-store|dsh-api-gateway\/client)$/ }, ({ path }) => ({ path, namespace: 'stub' }))
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export const notifySubscribers = () => {}; export const isRemoteFailure = () => false;',
      }))
    },
  }] })
  const model = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
  ClientWorkspaceModel = model.ClientWorkspaceModel
})

function baseline(model: Model, items: readonly typeof workspace[]) {
  model.replaceBaseline({ items, archivedSessionIds: [], pinnedSessionIds: [] })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it('makes a removed workspace visible as soon as re-registration returns the same ID', async () => {
  const model = new ClientWorkspaceModel({ create: async () => opened, delete: async () => removed })
  baseline(model, [workspace])
  await model.delete(workspace.workspaceId)
  baseline(model, [workspace])
  expect(model.getSnapshot().items).toEqual([])

  await model.create({ path: workspace.path })
  expect(model.getSnapshot().items).toEqual([workspace])
  baseline(model, [workspace])
  expect(model.getSnapshot().items).toEqual([workspace])
})

it('ignores a pending create reply when a newer delete has succeeded', async () => {
  const pending = deferred<typeof opened>()
  const model = new ClientWorkspaceModel({ create: () => pending.promise, delete: async () => removed })
  baseline(model, [workspace])
  const reply = model.create({ path: workspace.path })
  await model.delete(workspace.workspaceId)
  pending.resolve(opened)
  await reply
  expect(model.getSnapshot().items).toEqual([])
})

it('ignores a pending delete reply after a newer registration has succeeded', async () => {
  const pending = deferred<typeof removed>()
  const model = new ClientWorkspaceModel({ create: async () => opened, delete: () => pending.promise })
  baseline(model, [workspace])
  const reply = model.delete(workspace.workspaceId)
  await model.create({ path: workspace.path })
  pending.resolve(removed)
  await reply
  expect(model.getSnapshot().items).toEqual([workspace])
})
