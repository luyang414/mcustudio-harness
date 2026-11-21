import { describe, expect, it } from 'vitest'
import { parseBuildSubmission, parseOperationListQuery, parseOperationQuery } from '../src/build-submission.ts'
import type { ProjectConfig } from '../src/project-config.ts'

const config: ProjectConfig = {
  schemaVersion: 1,
  displayName: 'EXTI_ToggleLed_IT',
  defaultBuildConfigId: 'gcc-make',
  buildConfigs: [{
    id: 'gcc-make',
    revision: 2,
    displayName: 'GCC / Make（EIDE）',
    entryType: 'makefile',
    entryPath: 'EIDE\\Makefile',
    workdir: 'EIDE',
    target: 'all',
    toolchain: 'gcc',
  }],
  fileDigest: 'a'.repeat(64),
}

const context = { projectId: 'proj-a', sessionId: 'session-a', sessionTier: 'workspace_write' as const, config }

describe('构建提交校验', () => {
  it('页面只提交配置、修订与请求编号', () => {
    const parsed = parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'req-abcdefgh' }, context)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value).toEqual({
      projectId: 'proj-a',
      sessionId: 'session-a',
      requestId: 'req-abcdefgh',
      buildConfigId: 'gcc-make',
      buildConfigRevision: 2,
      sessionTier: 'workspace_write',
    })
  })

  it('拒绝伪造的执行参数', () => {
    for (const field of ['executable', 'args', 'cwd', 'env', 'projectId', 'sessionId']) {
      expect(parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'req-abcdefgh', [field]: 'x' }, context))
        .toMatchObject({ ok: false, code: 'INVALID_ARGUMENT', error: /unsupported field/ })
    }
  })

  it('拒绝未知配置与过期修订', () => {
    expect(parseBuildSubmission({ configId: 'missing', revision: 2, requestId: 'req-abcdefgh' }, context))
      .toMatchObject({ ok: false, code: 'STALE_CONTEXT', error: /unknown build config/ })
    expect(parseBuildSubmission({ configId: 'gcc-make', revision: 1, requestId: 'req-abcdefgh' }, context))
      .toMatchObject({ ok: false, code: 'STALE_CONTEXT', error: /stale/ })
  })

  it('工程配置未登记时拒绝提交', () => {
    expect(parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'req-abcdefgh' }, { ...context, config: undefined }))
      .toMatchObject({ ok: false, code: 'STALE_CONTEXT' })
  })

  it('请求编号必须是 8-64 位安全字符', () => {
    expect(parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'short' }, context)).toMatchObject({ ok: false })
    expect(parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'req with space' }, context)).toMatchObject({ ok: false })
    expect(parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'x'.repeat(65) }, context)).toMatchObject({ ok: false })
  })

  it('拒绝非对象请求', () => {
    expect(parseBuildSubmission(null, context)).toMatchObject({ ok: false })
    expect(parseBuildSubmission([], context)).toMatchObject({ ok: false })
  })
})

describe('操作查询校验', () => {
  it('只接受编号与有界游标', () => {
    expect(parseOperationQuery({ operationId: 'op-1' })).toEqual({ ok: true, operationId: 'op-1' })
    expect(parseOperationQuery({ operationId: 'op-1', afterLogSeq: 3, limit: 10 })).toEqual({ ok: true, operationId: 'op-1', afterLogSeq: 3, limit: 10 })
    expect(parseOperationQuery({ operationId: '' })).toMatchObject({ ok: false })
    expect(parseOperationQuery({ operationId: 'op-1', afterLogSeq: -1 })).toMatchObject({ ok: false })
    expect(parseOperationQuery({ operationId: 'op-1', limit: 0 })).toMatchObject({ ok: false })
    expect(parseOperationQuery('op-1')).toMatchObject({ ok: false })
  })

  it('列表游标与条数有界', () => {
    expect(parseOperationListQuery(undefined)).toEqual({ ok: true, limit: 20 })
    expect(parseOperationListQuery({ limit: 5 })).toEqual({ ok: true, limit: 5 })
    expect(parseOperationListQuery({ cursor: 'c1', limit: 100 })).toEqual({ ok: true, cursor: 'c1', limit: 100 })
    expect(parseOperationListQuery({ limit: 0 })).toMatchObject({ ok: false })
    expect(parseOperationListQuery({ limit: 101 })).toMatchObject({ ok: false })
    expect(parseOperationListQuery({ cursor: 5 })).toMatchObject({ ok: false })
  })

  it('将 Host 会话编号与列表游标一同传给列表处理器', () => {
    expect(parseOperationListQuery({ sessionId: ' session-a ', cursor: 'c1', limit: 5 }))
      .toEqual({ ok: true, sessionId: 'session-a', cursor: 'c1', limit: 5 })
  })

  it('拒绝无效会话筛选，避免退回工程级列表', () => {
    for (const sessionId of ['', '  ', 4, null, 'session\0a', 'a'.repeat(129)]) {
      expect(parseOperationListQuery({ sessionId })).toEqual({ ok: false, error: 'invalid sessionId' })
    }
  })
})
