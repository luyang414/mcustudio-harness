import type { CodingView } from '@agent-desktop/desktop-protocol'

export function permissionOptions(coding: CodingView) {
  return (coding.permissionOptions ?? [coding.permissionMode]).map(value => ({ value,
    name: value === 'read-only' ? '仅可查看' : value === 'danger-full-access' ? '完全权限' : '工作区内修改',
    description: value === 'read-only' ? '只开放工作区读取与搜索工具。' : value === 'danger-full-access'
      ? '项目命令默认以当前用户权限执行，无 OS 隔离，可修改工作区外文件；每次命令仍需确认。文件编辑工具保持工作区边界。'
      : '允许编辑工作区文件；项目命令仍逐次确认。',
  }))
}
