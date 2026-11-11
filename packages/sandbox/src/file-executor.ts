import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { verifyPreconditionOnDisk, type Proposal } from '@agent-desktop/proposal-store'
import { applyUnifiedDiff, DiffError, diffTargetPath } from './diff.js'

export class ExecutorError extends Error {
  constructor(
    readonly code: 'precondition-stale' | 'path-outside' | 'no-target' | 'write-failed' | 'diff-invalid' | 'cancelled',
    message: string,
  ) {
    super(message)
    this.name = 'ExecutorError'
  }
}

export interface FileExecutionResult {
  path: string
  bytes: number
  sha256: string
}

/** 受控写盘：只应用单文件 unified diff，前置条件必须仍然成立。 */
export class FileExecutor {
  private readonly root: string

  constructor(workspaceRoot: string) {
    this.root = resolve(workspaceRoot)
  }

  private resolveInside(path: string): string {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(this.root, path)
    const real = (() => {
      try {
        return realpathSync.native(absolute)
      } catch {
        let parent = dirname(absolute)
        for (;;) {
          try {
            return join(realpathSync.native(parent), relative(parent, absolute))
          } catch {
            const up = dirname(parent)
            if (up === parent) return absolute
            parent = up
          }
        }
      }
    })()
    const rel = relative(realpathSync.native(this.root), real)
    if (rel.startsWith('..') || isAbsolute(rel)) throw new ExecutorError('path-outside', `path outside workspace: ${path}`)
    return real
  }

  /**
   * 执行单文件写盘。
   * 取消检查放在原子 rename 之前：取消后删除临时文件，原文件保持不变。
   */
  execute(
    proposal: Proposal,
    options: { signal?: AbortSignal; beforeCommit?: () => void; setRollback?: (rollback: (() => void) | undefined) => void } = {},
  ): FileExecutionResult {
    if (!verifyPreconditionOnDisk(this.root, proposal.precondition)) {
      throw new ExecutorError('precondition-stale', 'workspace changed after the proposal was approved')
    }
    const target =
      proposal.precondition.kind === 'files' && proposal.precondition.files.length === 1
        ? proposal.precondition.files[0]?.path
        : undefined
    if (!target) throw new ExecutorError('no-target', 'file executor requires exactly one precondition file')
    const absolute = this.resolveInside(target)

    let next: string
    let original = ''
    try {
      original = readFileSync(absolute, 'utf8')
      next = applyUnifiedDiff(original, proposal.diff)
    } catch (error) {
      if (error instanceof DiffError) throw new ExecutorError('diff-invalid', error.message)
      throw new ExecutorError('diff-invalid', `cannot apply diff: ${(error as Error).message}`)
    }
    const temp = `${absolute}.mcu-tmp`
    try {
      writeFileSync(temp, next, 'utf8')
      // 取消/终态检查必须在提交点（rename）之前，避免“已取消仍写盘”。
      if (options.signal?.aborted === true) throw new ExecutorError('cancelled', 'apply aborted before commit')
      try {
        options.beforeCommit?.()
      } catch (error) {
        throw new ExecutorError('cancelled', error instanceof Error ? error.message : String(error))
      }
      renameSync(temp, absolute)
      // 记账失败时恢复原内容：先写临时文件再原子替换，避免半写。
      options.setRollback?.(() => {
        const rollbackTemp = `${absolute}.mcu-rollback`
        writeFileSync(rollbackTemp, original, 'utf8')
        renameSync(rollbackTemp, absolute)
      })
    } catch (error) {
      try {
        rmSync(temp, { force: true })
      } catch {
        // 临时文件清理失败不掩盖原始错误
      }
      if (error instanceof ExecutorError) throw error
      throw new ExecutorError('write-failed', `atomic write failed: ${(error as Error).message}`)
    }
    return {
      path: relative(this.root, absolute).replaceAll('\\', '/'),
      bytes: Buffer.byteLength(next, 'utf8'),
      sha256: createHash('sha256').update(next, 'utf8').digest('hex'),
    }
  }
}

/** diff 目标路径（供 Host 在 propose 阶段校验）。 */
export function proposalTargetPath(diff: string): string {
  return diffTargetPath(diff)
}
