/**
 * 准备 T4 USART1/PA9/PA10 隔离样本。
 *
 * 从本机 PY32F072E V1.1.2 SDK 的 USART_HyperTerminal_IT 复制到隔离目录，改写
 * main.c / py32f072_hal_msp.c / py32f072_it.c 为 USART1 + PA9/PA10，并写入
 * mcustudio.json 的知识包锁定和工程时钟输入。默认只准备目录；加 --build 才调用 Keil。
 *
 * 用法：
 *   node scripts/prepare-usart1-sample.mjs [--out <dir>] [--build]
 * 环境：MCU_USART_SDK、MCU_UV4、MCU_KNOWLEDGE_HOME（默认 ~/.mcustudio-harness）
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const valueOf = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1] }
const SKILL_ID = 'kb-mcu-' + 'puya-py32f072e'
const part = 'PY32F072R1BT7-E'
const packageName = 'LQFP64'
const sdk = process.env.MCU_USART_SDK?.trim() || 'D:/Data/Puya/PY32F072E/sdk/PY32F072E_Firmware_V1.1.2'
const uv4 = process.env.MCU_UV4?.trim() || join(process.env.LOCALAPPDATA ?? '', 'Keil_v5', 'UV4', 'UV4.exe')
const knowledgeHome = process.env.MCU_KNOWLEDGE_HOME?.trim() || join(homedir(), '.mcustudio-harness')
const sourceProject = join(sdk, 'Projects', 'PY32F072E-STK', 'Example', 'USART', 'USART_HyperTerminal_IT')
const output = valueOf('--out') === undefined ? mkdtempSync(join(tmpdir(), 'mcu-t4-usart1-')) : resolve(valueOf('--out'))
const shouldBuild = args.includes('--build')

if (!existsSync(sourceProject)) throw new Error(`USART sample not found: ${sourceProject}`)
if (!existsSync(join(knowledgeHome, 'knowledge', 'registry.json'))) throw new Error(`knowledge registry not found: ${knowledgeHome}`)

const projectRoot = join(output, 'Projects', 'PY32F072E-STK', 'Example', 'USART', 'USART_HyperTerminal_IT')
mkdirSync(projectRoot, { recursive: true })
for (const dir of ['Src', 'Inc', 'MDK-ARM']) cpSync(join(sourceProject, dir), join(projectRoot, dir), { recursive: true })
for (const dir of ['Drivers', 'Packs']) cpSync(join(sdk, dir), join(output, dir), { recursive: true })

function replaceInFile(path, replacements) {
  let text = readFileSync(path, 'utf8')
  for (const [from, to] of replacements) {
    if (!text.includes(from)) throw new Error(`expected text not found in ${path}: ${from}`)
    text = text.replaceAll(from, to)
  }
  writeFileSync(path, text, 'utf8')
}

replaceInFile(join(projectRoot, 'Src', 'main.c'), [
  ['UartHandle.Instance          = USART2;', 'UartHandle.Instance          = USART1;'],
])
replaceInFile(join(projectRoot, 'Src', 'py32f072e_hal_msp.c'), [
  ['if (huart->Instance == USART2)', 'if (huart->Instance == USART1)'],
  ['/* Enable USART2 clock */', '/* Enable USART1 clock */'],
  ['__HAL_RCC_USART2_CLK_ENABLE();', '__HAL_RCC_USART1_CLK_ENABLE();'],
  ['PA2     ------> USART2_TX', 'PA9     ------> USART1_TX'],
  ['PA3     ------> USART2_RX', 'PA10    ------> USART1_RX'],
  ['GPIO_InitStruct.Pin       = GPIO_PIN_2;', 'GPIO_InitStruct.Pin       = GPIO_PIN_9;'],
  ['GPIO_InitStruct.Pin = GPIO_PIN_3;', 'GPIO_InitStruct.Pin = GPIO_PIN_10;'],
  ['GPIO_AF1_USART2', 'GPIO_AF1_USART1'],
  ['/* Enable USART2 interrupt */', '/* Enable USART1 interrupt */'],
  ['HAL_NVIC_SetPriority(USART2_IRQn, 0, 0);', 'HAL_NVIC_SetPriority(USART1_IRQn, 0, 0);'],
  ['HAL_NVIC_EnableIRQ(USART2_IRQn);', 'HAL_NVIC_EnableIRQ(USART1_IRQn);'],
])
replaceInFile(join(projectRoot, 'Src', 'py32f072e_it.c'), [
  ['USART2_IRQHandler', 'USART1_IRQHandler'],
])

const registry = JSON.parse(readFileSync(join(knowledgeHome, 'knowledge', 'registry.json'), 'utf8'))
const installed = registry.skills.find(item => item.skillId === SKILL_ID)
if (installed === undefined) throw new Error(`registry has no ${SKILL_ID}`)
writeFileSync(join(projectRoot, 'mcustudio.json'), `${JSON.stringify({
  schemaVersion: 1,
  hardware: { part, packageName },
  clock: {
    format: 'mcu-clock-config/1',
    part,
    packageName,
    // SDK SystemInit selects HSI 8 MHz. The USART example leaves SW, HPRE and PPRE at reset values.
    values: { HSI_SRC: 8_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div1' },
  },
  buildTarget: 'Project',
  knowledgeSkills: [{ skillId: installed.skillId, version: installed.version, contentFingerprint: installed.contentFingerprint }],
}, null, 2)}\n`, 'utf8')

console.log(`PREPARED ${projectRoot}`)
if (shouldBuild) {
  const result = spawnSync('python', [
    join(import.meta.dirname, '..', 'apps', 'agent-host', 'resources', 'embeddedskills', 'keil', 'scripts', 'keil_build.py'),
    'rebuild', '--uv4', uv4, '--project', join(projectRoot, 'MDK-ARM', 'Project.uvprojx'),
    '--target', 'Project', '--workspace', projectRoot, '--log-dir', join(projectRoot, '.mcustudio', 'embeddedskills', 'build'), '--json',
  ], { cwd: projectRoot, encoding: 'utf8', timeout: 30 * 60 * 1000 })
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  if (result.status !== 0) process.exit(result.status ?? 1)
  console.log(`BUILT ${output}`)
}
