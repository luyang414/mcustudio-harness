import type { CodingMessageBlock } from '@agent-desktop/desktop-protocol'

type ToolBlock = Extract<CodingMessageBlock, { type: 'tool-call' }>

/** Display only; execution always uses the original structured Host arguments. */
export function commandLabel(command: string, args: readonly string[]): string {
  return [command, ...args].map(value => value !== '' && /^[\w./:\\=-]+$/u.test(value) ? value : JSON.stringify(value)).join(' ')
}

export function toolPresentation(block: ToolBlock): { name: string; arguments: string } {
  try {
    const input = JSON.parse(block.args) as Record<string, unknown>
    if (block.name === 'exec_command' && typeof input['command'] === 'string') {
      const args = input['args'] ?? []
      if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) throw new Error('invalid command args')
      const command = commandLabel(input['command'], args as string[])
      return { name: 'bash', arguments: JSON.stringify({ command, description: command, ...(typeof input['cwd'] === 'string' ? { workdir: input['cwd'] } : {}) }) }
    }
    if ((block.name === 'edit_file' || block.name === 'write_file') && typeof input['path'] === 'string') {
      // Applied diffs come solely from Host snapshots, never from intended arguments.
      return { name: block.name === 'edit_file' ? 'edit' : 'write', arguments: JSON.stringify({ file_path: input['path'], localInput: input }) }
    }
  } catch { /* Malformed or clipped arguments retain the original generic card. */ }
  return { name: block.name, arguments: block.args }
}

export function toolResultPresentation(block: ToolBlock) {
  const output = block.commandOutput
  const commandResult = block.name === 'exec_command' && output !== undefined
  const text = commandResult
    ? [output.stdout, output.stderr].filter(Boolean).join('\n')
      + (output.executionBoundary === undefined ? '' : `\n[${output.executionBoundary}]`)
      + (block.truncated ? '\n[输出已截断，可用 read_output 读取已保留内容；超出执行器上限的部分无法恢复]' : '')
      + (block.status === 'cancelled' ? '\n[命令已停止]' : '')
      + (output.timedOut ? '\n[命令超时]' : '') + `\n[exit code: ${block.exitCode ?? 'null'}]`
    : block.result
  return {
    content: text === undefined ? [] : [{ type: 'text', text }],
    isError: commandResult ? output.timedOut || block.status === 'cancelled' : block.status !== 'completed',
    meta: { localToolName: block.name, localToolCallId: block.toolCallId,
      ...(block.fileDiffs === undefined ? {} : { diffs: block.fileDiffs }),
      ...(output === undefined ? {} : { cwd: output.cwd }),
    },
  }
}
