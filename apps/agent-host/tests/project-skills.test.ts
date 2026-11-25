import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  installProjectSkill,
  KnowledgeRuntime,
  projectSkillDigest,
  readKnowledgeSettings,
  syncProjectSkills,
  verifyProjectSkill,
} from '../src/knowledge/index.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'project-skill-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function buildSource(): string {
  const root = temp()
  mkdirSync(join(root, 'references'))
  const skill = [
    '---',
    'name: kb-mcu-demo',
    'description: Demo MCU knowledge skill.',
    '---',
    '',
    '# Demo',
  ].join('\n')
  const notes = '# Notes\n'
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'notes.md'), notes, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/notes.md', sha256: sha256(notes), bytes: Buffer.byteLength(notes) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO' },
    entry: 'SKILL.md',
    capabilities: ['usart'],
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

describe('项目知识库 Skill 安装', () => {
  it('安装到 .agent、写入用户级授权并可按项目加载', () => {
    const source = buildSource()
    const workspace = temp()
    const preference = temp()
    const installed = installProjectSkill({ workspaceRoot: workspace, sourceDirectory: source, preferenceDirectory: preference })
    expect(installed).toMatchObject({ skillId: 'kb-mcu-demo', version: '0.1.0', reused: false })
    expect(readFileSync(join(workspace, '.agent', 'kb-mcu-demo', 'SKILL.md'), 'utf8')).toContain('name: kb-mcu-demo')

    const grants = JSON.parse(readFileSync(join(preference, 'project-resource-grants.json'), 'utf8')) as {
      workspaces: { root: string; files: { path: string; sha256: string }[] }[]
    }
    expect(grants.workspaces[0]?.root).toBe(workspace)
    expect(grants.workspaces[0]?.files).toContainEqual({
      path: '.agent/kb-mcu-demo/SKILL.md',
      sha256: sha256(readFileSync(join(workspace, '.agent', 'kb-mcu-demo', 'SKILL.md'), 'utf8')),
    })

    const registry = JSON.parse(readFileSync(join(preference, 'knowledge', 'project-skills.json'), 'utf8')) as {
      skills: { skill_id: string; version: string; content_fingerprint: string }[]
    }
    expect(registry.skills[0]).toMatchObject({ skill_id: 'kb-mcu-demo', version: '0.1.0', content_fingerprint: installed.contentFingerprint })

    const settings = readKnowledgeSettings(workspace, {
      MCU_KNOWLEDGE: '1',
      MCU_KNOWLEDGE_ENTRY: join(temp(), 'kb_local_query.py'),
      MCU_PREFERENCE_DIR: preference,
    })
    const runtime = new KnowledgeRuntime({
      workspaceRoot: workspace,
      workspaceId: 'workspace-a',
      settings: settings!,
      sessionId: () => 'session-a',
      turnId: () => 'turn-1',
    })
    expect(runtime.skillPaths).toContain(join(workspace, '.agent'))
  })

  it('按工程 knowledgeTargets 从目录清单选择并安装', () => {
    const source = buildSource()
    const workspace = temp()
    const preference = temp()
    writeFileSync(join(workspace, 'mcustudio.json'), JSON.stringify({
      hardware: { part: 'DEMO-1' },
      knowledgeTargets: [{ domain: 'mcu', vendor: 'demo', subject: 'demo' }],
    }), 'utf8')
    const catalog = join(temp(), 'catalog.json')
    writeFileSync(catalog, JSON.stringify({
      format: 'mcustudio-knowledge-catalog/0.1',
      skills: [{
        skill_id: 'kb-mcu-demo', version: '0.1.0', domain: 'mcu', vendor: 'demo', subject: 'demo', source,
      }],
    }), 'utf8')
    const result = syncProjectSkills({ workspaceRoot: workspace, preferenceDirectory: preference, catalogFile: catalog })
    expect(result.installed).toHaveLength(1)
    expect(result.installed[0]?.skillId).toBe('kb-mcu-demo')
    expect(result.skipped).toEqual([])
  })

  it('重复安装相同内容复用，修改项目文件后校验失败', () => {
    const source = buildSource()
    const workspace = temp()
    const preference = temp()
    const first = installProjectSkill({ workspaceRoot: workspace, sourceDirectory: source, preferenceDirectory: preference })
    const second = installProjectSkill({ workspaceRoot: workspace, sourceDirectory: source, preferenceDirectory: preference })
    expect(second.reused).toBe(true)
    expect(second.contentFingerprint).toBe(first.contentFingerprint)

    writeFileSync(join(workspace, '.agent', 'kb-mcu-demo', 'SKILL.md'), 'tampered\n', 'utf8')
    expect(() => verifyProjectSkill(join(workspace, '.agent', 'kb-mcu-demo'))).toThrow(/(?:size|digest) mismatch/u)
  })
})
