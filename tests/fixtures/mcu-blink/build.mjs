/**
 * 批次 1 夹具构建脚本：真实 Node 子进程，只检查源码与 fixtures/ 下的控制文件。
 * 不代表真实 MCU 编译；不读环境变量、不接受额外 argv，命令键固定为 `node build.mjs`。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 脚本位于工作区根目录；路径由自身位置解析，不依赖调用方 cwd 或环境变量。
const root = dirname(fileURLToPath(import.meta.url))
const source = join(root, 'src', 'main.c')
const controls = join(root, 'fixtures')
const control = (name) => join(controls, name)

/** 不用 process.exit：否则管道上的 stderr 诊断可能被截掉。 */
const fail = (reason) => {
  process.stderr.write(`MCU_BLINK_BUILD_FAILED ${reason}\n`)
  process.exitCode = 3
  return false
}

async function main() {
  if (!existsSync(source)) return fail('missing src/main.c')
  const text = readFileSync(source, 'utf8')
  if (!text.includes('delay_ms(100);')) return fail('src/main.c does not call delay_ms(100);')

  // A5：源码检查通过后看到失败开关，打印固定诊断并以非 0 退出；命令与 argv 不变。
  if (existsSync(control('force-build-failure'))) return fail('forced by fixtures/force-build-failure')

  // A8：写入启动标记后限时等待，让测试在 tool.dispatched 之后终止 Host。
  if (existsSync(control('hold-build'))) {
    writeFileSync(control('build-started'), `${process.pid}\n`, 'utf8')
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline && !existsSync(control('release-build'))) {
      await new Promise((done) => setTimeout(done, 50))
    }
  }

  process.stdout.write('MCU_BLINK_BUILD_OK src/main.c\n')
  return true
}

await main()
