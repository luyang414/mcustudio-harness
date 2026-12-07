import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createContext } from './context.mjs'
import { fail } from './errors.mjs'
import { preparePlan, resolveSource } from './plan.mjs'
import { patchMemorySizes } from './util/memory-sizes.mjs'
import { pathInside } from './util/paths.mjs'

function createJournal() {
  return { files: [], directories: [] }
}

function ensureDirectory(directory, projectRoot, journal) {
  if (existsSync(directory)) {
    if (!statSync(directory).isDirectory()) {
      fail('invalid_input', `target parent is not a directory: ${directory}`, { field: 'files' })
    }
    return
  }
  const parent = dirname(directory)
  if (parent !== directory) ensureDirectory(parent, projectRoot, journal)
  try {
    mkdirSync(directory)
    journal.directories.push(directory)
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }
}

function writeNewFile(target, content, projectRoot, journal) {
  if (!pathInside(projectRoot, target)) {
    fail('invalid_input', `target escapes projectRoot: ${target}`, { field: 'files' })
  }
  ensureDirectory(dirname(target), projectRoot, journal)
  const fd = openSync(target, 'wx')
  journal.files.push(target)
  try {
    writeFileSync(fd, content, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function copyTree(source, target, projectRoot, journal) {
  ensureDirectory(target, projectRoot, journal)
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) {
      copyTree(from, to, projectRoot, journal)
    } else if (entry.isFile()) {
      ensureDirectory(dirname(to), projectRoot, journal)
      const fd = openSync(to, 'wx')
      journal.files.push(to)
      try {
        writeFileSync(fd, readFileSync(from))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    } else {
      fail('unsupported', `tree contains an unsupported entry: ${from}`, { field: 'files' })
    }
  }
}

function writeFile(file, model, roots, journal) {
  const target = resolve(model.projectRoot, file.target)
  if (!pathInside(model.projectRoot, target)) {
    fail('invalid_input', `target escapes projectRoot: ${file.target}`, { field: 'files' })
  }
  if (file.kind === 'tree') {
    const source = resolveSource(file.source, roots)
    copyTree(source, target, model.projectRoot, journal)
    return
  }
  if (roots.contents.has(file.target)) {
    writeNewFile(target, roots.contents.get(file.target), model.projectRoot, journal)
    return
  }
  const source = resolveSource(file.source, roots)
  const content = file.patch === undefined ? readFileSync(source) : patchMemorySizes(file, readFileSync(source, 'utf8'))
  writeNewFile(target, content, model.projectRoot, journal)
}

function rollback(projectRoot, rootExisted, journal) {
  for (const file of [...journal.files].reverse()) {
    try {
      unlinkSync(file)
    } catch {
      // A concurrent writer may already have removed or replaced it.
    }
  }
  for (const directory of [...journal.directories].reverse()) {
    try {
      rmdirSync(directory)
    } catch {
      // Keep any directory that now contains a concurrent writer's entry.
    }
  }
  if (!rootExisted) {
    try {
      rmdirSync(projectRoot)
    } catch {
      // Keep a non-empty project root created concurrently.
    }
  }
}

export function create({ request, packRoot, dataRoot, testHooks }) {
  const { preview: planned, contents } = preparePlan({ request, packRoot, dataRoot })
  if (request?.expectedPlanHash !== undefined && request.expectedPlanHash !== planned.planHash) {
    fail('plan_mismatch', 'expectedPlanHash does not match the current plan', { field: 'expectedPlanHash' })
  }
  const projectRoot = planned.projectRoot
  const context = createContext({ request: { projectRoot }, packRoot, dataRoot, command: 'create' })
  const rootExisted = context.projectRootState.exists
  const roots = { sdk: planned.sdk.root, knowledge: planned.pack.dataRoot, template: planned.pack.root, contents }
  const driverTree = planned.files.find((file) => file.role === 'driver-tree')
  const journal = createJournal()
  let writeIndex = 0
  try {
    for (const file of planned.files) {
      // Full SDK copies also supply the IDE's individual driver and header inputs.
      if (driverTree !== undefined && file.source?.base === 'sdk' && file.source.path === file.target
        && file.target.startsWith(`${driverTree.target}/`) && file.patch === undefined) continue
      testHooks?.beforeWrite?.({ target: file.target, index: writeIndex++ })
      writeFile(file, planned, roots, journal)
    }
  } catch (error) {
    rollback(projectRoot, rootExisted, journal)
    throw error
  }
  return {
    status: 'ok',
    command: 'create',
    contractVersion: planned.contractVersion,
    planHash: planned.planHash,
    projectRoot,
    toolchain: planned.ide.id,
    files: planned.files.map((file) => ({ path: file.target, role: file.role, kind: file.kind })),
    inputs: planned.inputs,
    buildCommand: planned.buildCommand,
    projectDescriptor: planned.projectDescriptor,
    warnings: planned.warnings,
    gaps: planned.gaps,
  }
}
