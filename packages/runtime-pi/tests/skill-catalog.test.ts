import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { boundedSkillCatalog, searchSkillCatalog } from '../src/skill-catalog.js'
import { loadSkillIndex } from '../src/skills.js'

const bundledRoot = resolve(import.meta.dirname, '../../../apps/agent-host/resources/embeddedskills')
const bundledSkills = loadSkillIndex({ cwd: bundledRoot, agentDir: bundledRoot, skillPaths: [bundledRoot] }).skills
const candidates = (query: string) => searchSkillCatalog(bundledSkills, query, 8).map(skill => skill.name)

it('内置目录的泛编译与多阶段原话能召回 workflow', () => {
  expect(bundledSkills).toHaveLength(23)
  expect(candidates('编译这个工程')).toContain('firmware-workflow')
  expect(candidates('烧进去然后断在 main')).toContain('firmware-workflow')
})

it.each([
  ['在空目录新建 PY32F072E 工程', 'firmware-workflow'],
  ['做个串口打印中文', 'firmware-workflow'],
  ['把已有 USART1 的波特率改为 115200', 'firmware-workflow'],
  ['只看串口输出', 'serial'],
  ['只编译当前工程', 'firmware-workflow'],
  ['规划采样、通信与低功耗三个模块', 'embedded-product-planning'],
])('可以发现「%s」对应的 %s Skill', (query, skill) => {
  expect(candidates(query)).toContain(skill)
})

it('区分固件新增串口输出与电脑端抓日志', () => {
  expect(candidates('做个串口打印中文')[0]).toBe('firmware-workflow')
  expect(candidates('帮我做个串口打印中文')[0]).toBe('firmware-workflow')
  expect(candidates('帮我新增串口打印')[0]).toBe('firmware-workflow')
  expect(candidates('帮我抓一下 COM3 串口日志')[0]).toBe('serial')
  expect(candidates('先看看串口输出有没有乱码')[0]).toBe('serial')
})

it('PWM 和 ADC 的固件实现请求也进入通用流程', () => {
  expect(candidates('加个 PWM 输出')[0]).toBe('firmware-workflow')
  expect(candidates('增加 ADC1 采样')[0]).toBe('firmware-workflow')
})

it('阶段、串口会话与探针边界保持主路径 top-1', () => {
  expect(candidates('我想做一个带屏幕和报警的采集设备')[0]).toBe('embedded-product-planning')
  expect(candidates('编译并烧录')[0]).toBe('firmware-workflow')
  expect(candidates('固件调试')[0]).toBe('firmware-workflow')
  expect(candidates('CMSIS-DAP 烧录')[0]).toBe('pyocd')
  expect(candidates('以太网抓包')[0]).toBe('network-debug')
  expect(candidates('I2C 波形')[0]).toBe('logic-analyzer')
  expect(candidates('保持串口会话，持续发命令')[0]).toBe('terminal-session')
  expect(candidates('SSH 到板子')[0]).toBe('terminal-session')
  expect(candidates('persistent serial session')[0]).toBe('terminal-session')
  expect(candidates('firmware debugging')[0]).toBe('firmware-workflow')
  expect(candidates('requirements analysis')[0]).toBe('embedded-product-planning')
  expect(candidates('hardware bring-up')[0]).toBe('embedded-product-planning')
  expect(candidates('用 OpenOCD 烧录 CMSIS-DAP 目标')[0]).toBe('openocd')
  expect(candidates('J-Link 烧录 CMSIS-DAP 目标')[0]).toBe('jlink')
  expect(candidates('持续抓两小时串口日志')[0]).toBe('serial')
  expect(candidates('示波器抓 I2C 波形测上升时间')[0]).toBe('instrument-control')
  expect(candidates('这个工程已经有骨架了，下一步先做什么')[0]).toBe('embedded-product-planning')
  expect(candidates('丝印不清，PA9 是 UART1_TX 还是 TIM1_CH2')[0]).toBe('embedded-product-planning')
  expect(candidates('HardFault 怎么抓 PC 和 LR')[0]).toBe('firmware-workflow')
  expect(candidates('Bootloader OTA invalid header 先查什么')[0]).toBe('firmware-workflow')
  expect(candidates('已有工程继续做，需求分多个阶段')[0]).toBe('embedded-product-planning')
  expect(candidates('我想做一个 CSS 动画')).toEqual([])
  expect(candidates('我想做一个 SaaS 产品')).toEqual([])
  expect(candidates('学普通 JavaScript 应该从哪开始')).toEqual([])
  expect(candidates('What should I do next in this React tutorial?')).toEqual([])
  expect(candidates('Write an English sentence using the phrase quartz crystal.')).toEqual([])
  expect(candidates('Docker 容器启动后端口不通，怎么排查？')).toEqual([])
  expect(candidates('pandas.read_csv fails with a UnicodeDecodeError. How do I fix it?')).toEqual([])
})

it('明确入口、串口与调试请求保持对应 Skill，普通请求不误触嵌入式 Skill', () => {
  expect(candidates('IAR')).toContain('iar')
  expect(candidates('Makefile')).toContain('makefile')
  // 裸主题词由所属 Skill 优先，不被同样提到串口的上游/后端 Skill 按字母序抢走。
  expect(candidates('串口')[0]).toBe('serial')
  expect(candidates('UART 收不到数据')[0]).toBe('serial')
  expect(candidates('串行通信异常')[0]).toBe('serial')
  // 词边界与语境限制：ASCII 子串和“串行执行”不应引入串口误触。
  expect(candidates('quartz crystal')).toEqual([])
  expect(candidates('quarter')).toEqual([])
  expect(candidates('串行执行')[0]).not.toBe('serial')
  expect(candidates('固件调试')).toContain('firmware-workflow')
  expect(candidates('解释这段普通 JavaScript')).toEqual([])
  // 只读串口日志请求应落在 serial；不能被会下发命令的 Skill 抢到首位。
  expect(candidates('只看看串口日志，先别发命令')[0]).toBe('serial')
  // 显式工具链名称优先于只命中泛化动词的描述。
  expect(candidates('用 Makefile 编译')[0]).toBe('makefile')
  expect(candidates('编译 Keil 工程')[0]).toBe('keil')
  expect(candidates('这个 IAR 工程能不能编过去')[0]).toBe('iar')
})

it('错误签名、竞争请求与非嵌入式 near-miss 保持确定性路由', () => {
  // 用户常先贴错误码/日志；没有工具名时仍要落到对应 Skill。
  expect(candidates('Keil 报 L6236E: No section matches selector')[0]).toBe('keil')
  expect(candidates('OpenOCD 报 open failed')[0]).toBe('openocd')
  expect(candidates('open failed 昨天还能连')[0]).toBe('openocd')
  expect(candidates('Bootloader OTA 报 invalid header')[0]).toBe('firmware-workflow')
  expect(candidates('HardFault_Handler 取 PC LR')[0]).toBe('firmware-workflow')
  expect(candidates('_sbrk 链接报错')[0]).toBe('gcc')
  expect(candidates('Stack canary watchpoint triggered')[0]).toBe('rtos-debug')
  expect(candidates("port doesn't exist COM3")[0]).toBe('serial')
  expect(candidates('target needs reset')[0]).toBe('openocd')
  // 竞争场景允许多个可接受 Skill，但持续串口会话应归 terminal。
  expect(candidates('持续串口 Shell 执行命令')[0]).toBe('terminal-session')
  expect(candidates('J-Link 和 pyOCD 选哪个')).toEqual(expect.arrayContaining(['jlink', 'pyocd']))
  expect(candidates('逻辑分析仪解码 CAN 报文')[0]).toBe('logic-analyzer')
  expect(candidates('已有项目怎么继续')[0]).toBe('embedded-product-planning')
  // near-miss 不引入 MCU Skill；与嵌入式上下文同时出现时才正常计分。
  expect(candidates('serial number 怎么读')).toEqual([])
  expect(candidates('flash video 怎么下载')).toEqual([])
  expect(candidates('I2C 的 Linux 驱动怎么写')).toEqual([])
  expect(candidates('Linux 内核模块编译')).toEqual([])
  expect(candidates('串行执行两个脚本')).toEqual([])
  // near-miss 限制不能吞掉真实 MCU 语境。
  expect(candidates('STM32 的 I2C Linux 驱动怎么写')[0]).toBe('logic-analyzer')
})

it('32k catalog 的省略项仍能通过检索找回', () => {
  const catalog = boundedSkillCatalog(bundledSkills, 32_000)
  expect(catalog.omittedCount).toBeGreaterThan(0)
  expect(searchSkillCatalog(bundledSkills, '以太网抓包', 8)[0]?.name).toBe('network-debug')
  expect(searchSkillCatalog(bundledSkills, 'CMSIS-DAP 烧录', 8)[0]?.name).toBe('pyocd')
  expect(searchSkillCatalog(bundledSkills, 'I2C 波形', 8)[0]?.name).toBe('logic-analyzer')
  expect(searchSkillCatalog(bundledSkills, '下一步做什么', 8)[0]?.name).toBe('embedded-product-planning')
})

it('大目录不截断单条，优先项目资源，检索仍能找到省略项', () => {
  const project = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false, sourceInfo: { scope: 'project' } }
  const overflow = { ...project, sourceInfo: { scope: 'user' }, name: 'calibrate', description: 'Calibrate oscillator ' + 'x'.repeat(2000) }
  const explicit = { ...project, name: 'hidden', disableModelInvocation: true }
  const catalog = boundedSkillCatalog([overflow, explicit, project], 4096)
  expect(catalog.entries).toEqual([project])
  expect(catalog.text).toContain('Check GPIO routing')
  expect(catalog.text).not.toContain('Calibrate')
  expect(Buffer.byteLength(catalog.text)).toBeLessThanOrEqual(Math.floor(4096 * 0.1) * 2)
  // 05′：预算不足必须明确省略数量与检索/重读途径，不静默丢弃。
  expect(catalog.omittedCount).toBeGreaterThan(0)
  expect(catalog.text).toContain('omitted from this catalog')
  expect(catalog.text).toContain('skill_search')
  expect(catalog.text).toContain('read_skill')
  expect(searchSkillCatalog([overflow, explicit, project], 'oscillator', 12)).toEqual([overflow])
  expect(searchSkillCatalog([overflow, explicit, project], 'hidden', 8)).toEqual([])
})

it('05′ 完整目录不报省略', () => {
  const skill = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false }
  const catalog = boundedSkillCatalog([skill], 1_000_000)
  expect(catalog.omittedCount).toBe(0)
  expect(catalog.text).not.toContain('omitted from this catalog')
})

it('keywords 只用于检索，不进入模型可见目录', () => {
  const skill = { name: 'serial', description: 'Embedded serial debugging tool', filePath: '/none', disableModelInvocation: false, keywords: ['串口', 'COM 口'] }
  const catalog = boundedSkillCatalog([skill], 1_000_000)
  expect(catalog.text).toContain('Embedded serial debugging tool')
  expect(catalog.text).not.toContain('串口')
  expect(searchSkillCatalog([skill], '串口', 8)).toEqual([skill])
})

it('模型窗口很小时省略过长的目录指引，保留通过工具检索的入口', () => {
  const skill = { name: 'pin-map', description: 'Check GPIO routing', filePath: '/project', disableModelInvocation: false }
  const catalog = boundedSkillCatalog([skill], 128)
  expect(catalog.entries).toEqual([])
  expect(Buffer.byteLength(catalog.text)).toBeLessThanOrEqual(24)
  expect(searchSkillCatalog([skill], 'routing', 8)).toEqual([skill])
})
