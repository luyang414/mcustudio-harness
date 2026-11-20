import { describe, expect, it } from 'vitest'
import { resolveBuildFrameProject } from '../src/build-frame.ts'

describe('构建请求的工程归属', () => {
  it('接受独立构建窗主框架，并返回它登记的工程', () => {
    expect(resolveBuildFrameProject({
      windowId: 'w1',
      buildWindowFrame: true,
      buildWindowProject: 'D:/A',
      dshFrame: false,
    })).toBe('D:/A')
  })

  it('接受 DSH 工程窗主框架', () => {
    expect(resolveBuildFrameProject({
      windowId: 'w2',
      buildWindowFrame: false,
      dshFrame: true,
      projectWindowProject: 'D:/B',
    })).toBe('D:/B')
  })

  it('未知窗口、非主框架或未登记工程一律拒绝', () => {
    expect(resolveBuildFrameProject({ windowId: undefined, buildWindowFrame: true, buildWindowProject: 'D:/A', dshFrame: true, projectWindowProject: 'D:/A' })).toBeUndefined()
    expect(resolveBuildFrameProject({ windowId: 'w3', buildWindowFrame: true, dshFrame: false, projectWindowProject: 'D:/A' })).toBeUndefined()
    expect(resolveBuildFrameProject({ windowId: 'w4', buildWindowFrame: false, dshFrame: false })).toBeUndefined()
    expect(resolveBuildFrameProject({ windowId: 'w5', buildWindowFrame: false, dshFrame: true })).toBeUndefined()
  })

  it('主框架校验失败时不能用窗口编号冒名提交', () => {
    expect(resolveBuildFrameProject({
      windowId: 'w6',
      buildWindowFrame: false,
      buildWindowProject: 'D:/A',
      dshFrame: false,
    })).toBeUndefined()
  })
})
