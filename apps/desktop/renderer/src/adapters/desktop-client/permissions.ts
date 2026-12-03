import type { CodingView } from '@agent-desktop/desktop-protocol'

export function permissionOptions(coding: CodingView) {
  return (coding.permissionOptions ?? [coding.permissionMode]).map(value => ({ value,
    name: value === 'read-only' ? '仅可查看' : value === 'danger-full-access' ? '完全权限' : '工作区内修改',
    description: value === 'read-only' ? '只开放工作区读取与搜索工具。' : value === 'danger-full-access'
      ? '项目命令以当前用户权限直接执行，无需逐次审批；无 OS 隔离，可修改工作区外文件。文件编辑工具保持工作区边界。'
      : '允许编辑工作区文件；项目命令在工作区沙箱内直接执行，烧录、擦除等设备写操作及升权仍需确认。',
  }))
}
