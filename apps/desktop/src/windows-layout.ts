/** Shared geometry and copy for the Windows main-window caption. */

/** Windows application titlebar height in device-independent pixels. */
export const WINDOWS_TITLEBAR_HEIGHT = 40

/** Private channels between the preload caption and the Electron main process. */
export const WINDOWS_MENU_CHANNEL = 'mcu-desktop:windows-menu'
export const WINDOWS_APPEARANCE_CHANNEL = 'mcu-desktop:windows-appearance'

/** Native caption menu copy; the DSH client has no shell label service here. */
export interface CaptionLabels {
  menuBar: string
  application: string
  edit: string
  about: string
  repositories: string
  exit: string
  undo: string
  redo: string
  cut: string
  copy: string
  paste: string
  delete: string
  selectAll: string
}

const EN: CaptionLabels = {
  menuBar: 'Application menu',
  application: 'Application',
  edit: 'Edit',
  about: 'About McuStudio Harness',
  repositories: 'Related repositories',
  exit: 'Exit',
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  delete: 'Delete',
  selectAll: 'Select All',
}

const ZH: CaptionLabels = {
  menuBar: '应用菜单',
  application: '应用',
  edit: '编辑',
  about: '关于 McuStudio Harness',
  repositories: '相关仓库',
  exit: '退出',
  undo: '撤销',
  redo: '重做',
  cut: '剪切',
  copy: '复制',
  paste: '粘贴',
  delete: '删除',
  selectAll: '全选',
}

/** Pick caption copy from the document language, matching the DSH client locale. */
export function captionLabels(language: string | undefined): CaptionLabels {
  return (language ?? '').toLowerCase().startsWith('zh') ? ZH : EN
}
