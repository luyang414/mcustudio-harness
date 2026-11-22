/**
 * CDP 真实模型验收：DeepSeek V4.1 Flash 读取工作区 PNG，验证 read_image 工具、
 * journal image block 与 DSH 图片卡。用法：node scripts/cdp-read-image.mjs [--port 9460] [--keep-open]
 *
 * 凭据只由 Pi 从默认 ~/.pi/agent/auth.json 读取，不写入脚本或工作区。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { evalIn, launchApp, sleep, view, waitFor, waitReady } from './lib/cdp-driver.mjs'

const port = (() => { const i = process.argv.indexOf('--port'); return i >= 0 ? Number(process.argv[i + 1]) : 9460 })()
const keepOpen = process.argv.includes('--keep-open')
const DEEPSEEK_V41_FLASH = { provider: 'deepseek', id: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', api: 'openai-completions' }
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`) }

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const name = Buffer.from(type)
  const body = Buffer.concat([name, data])
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}

/** Draw a big black 42 on white, using a small hand-written 5x7 bitmap. */
function questionPng() {
  const width = 200
  const height = 120
  const pixels = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) pixels.set([255, 255, 255, 255], i * 4)
  const digits = {
    '4': ['10001', '10001', '10001', '11111', '00001', '00001', '00001'],
    '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  }
  const draw = (digit, originX) => {
    for (const [row, line] of digits[digit].entries()) {
      for (const [column, value] of [...line].entries()) {
        if (value !== '1') continue
        for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
          const px = originX + column * 12 + x
          const py = 12 + row * 12 + y
          pixels.set([0, 0, 0, 255], (py * width + px) * 4)
        }
      }
    }
  }
  draw('4', 24)
  draw('2', 112)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const scanlines = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    scanlines[y * (width * 4 + 1)] = 0
    pixels.copy(scanlines, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'mcu-read-image-'))
  writeFileSync(join(root, 'question.png'), questionPng())
  const { cdp, close } = await launchApp({
    port,
    model: DEEPSEEK_V41_FLASH,
    extraEnv: { MCU_WORKSPACE_ROOT: root },
  })
  try {
    const status = await waitReady(cdp)
    record('会话就绪', status === 'ready', `status=${status}`)
    if (status !== 'ready') return finish()
    const model = (await view(cdp))?.snapshot?.coding?.model
    record('使用 DeepSeek V4.1 Flash', model?.providerId === 'deepseek' && model?.modelId === 'deepseek-flash',
      model ? `${model.providerId}/${model.modelId}` : '无模型')

    const sent = await evalIn(cdp, `(async()=>{
      const input=document.querySelector('[data-composer-card] [data-composer-input][contenteditable="true"]')
      if(!input)return false
      input.focus()
      document.execCommand('insertText',false,${JSON.stringify('请先使用 read_image 工具读取工作区中的 question.png，然后只回答图片里显示的数字。必须实际读取图片，不要猜测。')})
      await new Promise(r=>setTimeout(r,150))
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}))
      return true
    })()`)
    record('发送真实模型请求', sent.value === true)
    const done = await waitFor(cdp, '(async()=>{const v=await window.localDshHost.getView();return v.snapshot&&v.snapshot.runState==="idle"&&!v.snapshot.coding?.activeTurnId?true:null})()', 240000)
    record('模型轮次结束', done === true)
    await sleep(2000)
    await waitFor(cdp, `(async()=>{const v=await window.localDshHost.getView();const c=v.snapshot?.coding;const b=(c?.messages??[]).flatMap(m=>m.blocks).find(x=>x.type==='tool-call'&&x.name==='read_image');return b?.status==='completed'&&c.journal?.records.some(r=>r.event.type==='tool/result'&&r.event.data?.meta?.localToolName==='read_image')?true:null})()`, 15000)
    const final = await view(cdp)
    const coding = final?.snapshot?.coding
    const tool = coding?.messages?.flatMap(message => message.blocks)
      .find(block => block.type === 'tool-call' && block.name === 'read_image')
    const journalResult = coding?.journal?.records.find(record => record.event.type === 'tool/result'
      && record.event.data?.meta?.localToolName === 'read_image')
    record('模型调用 read_image', Boolean(tool), tool ? `status=${tool.status}` : '未调用')
    record('read_image 返回图片引用', tool?.status === 'completed' && tool?.images?.length === 1 && tool?.imagePath?.endsWith('question.png'),
      JSON.stringify({ images: tool?.images?.length, path: tool?.imagePath, journal: journalResult !== undefined }))
    const answer = (coding?.messages ?? []).filter(message => message.role === 'assistant')
      .flatMap(message => message.blocks).filter(block => block.type === 'text').map(block => block.text).join('\n')
    const answerSeen = await waitFor(cdp, `(async()=>{const text=document.body.innerText;return /(^|\\n)42(\\n|$)/u.test(text)?true:null})()`, 15000)
    record('模型从图片识别出 42', Boolean(answerSeen) || /\b42\b/u.test(answer), answer.trim().slice(0, 200))

    await evalIn(cdp, `(async()=>{const process=document.querySelector('button[data-turn-process][aria-expanded="false"]');if(process)process.click();await new Promise(r=>setTimeout(r,400));const groups=[...document.querySelectorAll('button[data-process-activity][aria-expanded="false"]:not([hidden])')];for(const group of groups.slice(0,8))group.click();await new Promise(r=>setTimeout(r,600));return true})()`)
    const rowExists = (await evalIn(cdp, `!!document.querySelector('[data-tool="read_image"]')`)).value
    record('DSH 渲染 read_image 工具行', rowExists === true)
    await evalIn(cdp, `(async()=>{const row=document.querySelector('[data-tool="read_image"]');const trigger=row?.querySelector('button,[role="button"]');if(!trigger)return false;trigger.click();await new Promise(r=>setTimeout(r,600));return true})()`)
    const image = await waitFor(cdp, `(async()=>{const img=document.querySelector('[data-tool="read_image"] img');return img?JSON.stringify({loaded:img.complete&&img.naturalWidth>0,width:img.naturalWidth,height:img.naturalHeight}):null})()`, 15000)
    record('DSH 图片卡实际渲染图片', Boolean(image) && /"loaded":true/u.test(String(image)), String(image ?? '未渲染'))
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
    if (shot.result?.data) {
      const out = join(tmpdir(), 'mcu-read-image-desktop.png')
      writeFileSync(out, Buffer.from(shot.result.data, 'base64'))
      console.log(`SCREENSHOT ${out}`)
    }
  } catch (error) {
    record('执行未抛异常', false, error instanceof Error ? error.message : String(error))
  } finally {
    if (!keepOpen) await close()
    if (!keepOpen) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  return finish()

  function finish() {
    const failed = results.filter(item => !item.ok)
    console.log(`\nCDP read_image：${results.length - failed.length}/${results.length} 通过`)
    if (failed.length) {
      console.log('失败项：')
      for (const item of failed) console.log(`  - ${item.name}${item.detail ? ' — ' + item.detail : ''}`)
      process.exit(1)
    }
    process.exit(0)
  }
}

main().catch(error => { console.error('CDP read_image 异常：', error?.message ?? error); process.exit(1) })
