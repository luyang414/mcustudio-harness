/**
 * CDP knowledge-skill page acceptance.
 *
 * Opt in with MCU_KNOWLEDGE_ACCEPTANCE_ZIP=<absolute path>. The script installs
 * the release ZIP into an isolated userData directory, opens a temporary
 * project, and drives the real project knowledge card through pin, execute
 * authorization, unpin and removal using the shipped review table.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evalIn, launchApp, sleep, waitFor, waitReady } from './lib/cdp-driver.mjs'
import { KnowledgeSkillStore } from '../apps/agent-host/src/knowledge/skill-store.ts'
import { extractKnowledgeZip } from '../apps/desktop/src/knowledge-zip.ts'

const zipPath = process.env.MCU_KNOWLEDGE_ACCEPTANCE_ZIP?.trim()
if (zipPath === undefined || zipPath === '') {
  console.log('CDP knowledge page skipped: set MCU_KNOWLEDGE_ACCEPTANCE_ZIP to the release ZIP')
  process.exit(0)
}

const root = mkdtempSync(join(tmpdir(), 'cdp-knowledge-'))
const projectRoot = join(root, 'project')
mkdirSync(projectRoot, { recursive: true })
writeFileSync(join(projectRoot, 'mcustudio.json'), `${JSON.stringify({
  schemaVersion: 1,
  hardware: { part: 'PY32F072C1BT7-E', packageName: 'LQFP48' },
}, null, 2)}\n`, 'utf8')

let close
let installedLabel
try {
  const app = await launchApp({
    port: 9477,
    extraEnv: { MCU_WORKSPACE_ROOT: projectRoot, MCU_KNOWLEDGE_REVIEWS: '' },
    prepareUserData: async userData => {
      const extracted = extractKnowledgeZip(zipPath, join(userData, 'unpacked'))
      const store = new KnowledgeSkillStore({ root: join(userData, 'knowledge') })
      const installed = store.install(extracted.directory)
      if (installed.querySha256 === undefined) throw new Error('release ZIP has no query.cjs')
      installedLabel = `${installed.skillId}@${installed.version}`
      console.log(`installed ${installedLabel}`)
    },
  })
  close = app.close
  const { cdp } = app
  await waitReady(cdp)
  await waitFor(cdp, "document.body.innerText.includes('工程')", 30_000)

  const clickText = async (text) => {
    const result = await evalIn(cdp, `(async()=>{
      const match=[...document.querySelectorAll('button,[role=button],[role=tab]')]
        .find(node => (node.textContent||'').trim() === ${JSON.stringify(text)})
      if (!match) return false
      match.click()
      await new Promise(resolve => setTimeout(resolve, 500))
      return true
    })()`)
    return result.value === true
  }

  if (!await clickText('工程')) throw new Error('工程 tab not found')
  await waitFor(cdp, "!!document.querySelector('[data-project-workspace]')", 20_000)
  await waitFor(cdp, "document.body.innerText.includes('项目知识库 Skill')", 20_000)
  await waitFor(cdp, `document.body.innerText.includes(${JSON.stringify(installedLabel)})`, 20_000)

  if (!await clickText('锁定到当前工程')) throw new Error('pin button not found')
  await waitFor(cdp, "document.body.innerText.includes('工程已锁定')", 20_000)

  await evalIn(cdp, 'window.confirm = () => true')
  if (!await clickText('授权执行查询')) throw new Error('authorize button not found')
  await waitFor(cdp, "document.body.innerText.includes('已授权执行')", 20_000)

  if (!await clickText('解除工程锁定')) throw new Error('unpin button not found')
  await waitFor(cdp, "document.body.innerText.includes('锁定到当前工程')", 20_000)

  if (!await clickText('从本机移除')) throw new Error('remove button not found')
  await waitFor(cdp, "document.body.innerText.includes('本机尚未安装')", 20_000)
  await sleep(300)
  console.log('CDP knowledge page passed: pin -> authorize -> unpin -> remove')
} finally {
  if (close !== undefined) await close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
