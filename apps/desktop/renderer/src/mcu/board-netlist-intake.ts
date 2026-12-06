import { BOARD_IMPORT_DRAFT_PREFIX, boardImportPathFromText, isBoardImportPath } from '@mcustudio/desktop-protocol'

type BoardNetlistIntake = { readonly kind: 'netlist'; readonly line: string; readonly files: readonly File[] }
  | { readonly kind: 'error'; readonly message: string }

export function boardNetlistIntake(
  files: readonly File[], directories: ReadonlySet<File> | undefined, draft: string,
): BoardNetlistIntake | undefined {
  const host = (globalThis as {
    localDshHost?: { boardNetlistPasteText?(text: string, file: File): string | undefined }
  }).localDshHost
  if (host?.boardNetlistPasteText === undefined) return undefined
  const netlists = files.filter(file => !directories?.has(file) && /\.net$/iu.test(file.name))
  const file = netlists[0]
  if (file === undefined) return undefined
  if (netlists.length > 1) return { kind: 'error', message: '每条消息可解析一份网表，请只选择一个 .NET 文件。' }
  const path = host.boardNetlistPasteText('', file)
  if (!isBoardImportPath(path)) return { kind: 'error', message: '请选择磁盘上的本地 .NET 文件。' }
  const prior = boardImportPathFromText(draft)
  if (prior !== undefined) {
    return prior === path
      ? { kind: 'netlist', line: '', files: files.filter(item => item !== file) }
      : { kind: 'error', message: '草稿已有网表路径。请先发送，或删除原路径后再添加。' }
  }
  return { kind: 'netlist', line: BOARD_IMPORT_DRAFT_PREFIX + path, files: files.filter(item => item !== file) }
}
