import { expect, it } from 'vitest'
import { localDshPartition, localDshScheme } from '../src/local-dsh.js'

it('DSH 使用持久化会话分区，草稿的 localStorage 不因进程退出丢失', () => {
  expect(localDshScheme).toBe('dsh-local')
  expect(localDshPartition).toBe('persist:dsh-local')
})
