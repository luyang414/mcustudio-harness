import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { KnowledgeSkillStore, TemplateStore } from '@agent-desktop/desktop-host/knowledge'
import { buildPuyaKnowledgeSource, buildPuyaTemplateSource } from '../../agent-host/tests/fixtures/studio-resources.ts'
import { prepareKnowledgePackage, resolveInstalledTemplate } from '../src/studio-project-resources.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'studio-resources-'))
  roots.push(root)
  return root
}

describe('Main 创建服务的资源接口', () => {
  it('解析固定模板版本并暴露生成器清单', () => {
    const root = temp()
    const store = new TemplateStore({ root })
    const installed = store.install(buildPuyaTemplateSource())
    const resolved = resolveInstalledTemplate(store, {
      id: installed.templateId, version: installed.version, contentFingerprint: installed.contentFingerprint,
    })
    expect(resolved.skillName).toBe('mcu-project-puya')
    expect(resolved.generatorManifest.content_fingerprint).toBe(installed.contentFingerprint)
  })

  it('准备知识包时返回许可、分发标记、contents 和包内 SDK 根目录', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const source = buildPuyaKnowledgeSource()
    const prepared = prepareKnowledgePackage(store, source)
    expect(prepared.preview).toMatchObject({
      skillId: 'kb-mcu-puya-py32f072e',
      version: '0.1.23',
      license: 'Vendor terms',
      distribution: 'local_only',
      contents: { sdk: { version: '1.1.2', libraries: ['HAL', 'LL'], toolchains: ['MDK-ARM', 'IAR'] } },
    })
    expect(prepared.sdk).toMatchObject({ version: '1.1.2' })
    expect(existsSync(join(prepared.sdk!.root, 'version.txt'))).toBe(true)
    const installed = prepared.install()
    expect(installed.version).toBe('0.1.23')
    expect(store.list()).toHaveLength(1)
  })

  it('旧清单只声明 sources 时仍能定位包内 SDK', () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const source = buildPuyaKnowledgeSource(true)
    const prepared = prepareKnowledgePackage(store, source)
    const sdkPath = 'references/sources/sdk/PY32F072E_Firmware_V1.1.2'

    expect(prepared.preview.contents).toEqual({
      documents: [{ kind: 'datasheet', title: 'PY32F072E.pdf', version: '1.2' }],
      sdk: { version: '1.1.2', root: sdkPath },
      devicePacks: [{ id: 'Puya.PY32F0xx_DFP', version: '1.2.7' }],
    })
    expect(prepared.sdk).toEqual({ version: '1.1.2', root: join(source, ...sdkPath.split('/')) })
  })

  it('发布目录身份或分发标记不符时拒绝安装准备', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const source = buildPuyaKnowledgeSource()
    expect(() => prepareKnowledgePackage(store, source, {
      release: {
        skillId: 'kb-mcu-puya-py32f072e', version: '0.1.23',
        contentFingerprint: store.inspect(source).contentFingerprint, sha256: `sha256:${'0'.repeat(64)}`,
      },
      archiveSha256: '0'.repeat(64),
    })).toThrow(/身份、许可或摘要/u)
  })
})
