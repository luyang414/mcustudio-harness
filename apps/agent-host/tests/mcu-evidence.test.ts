import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { HostMessageEntry } from '@agent-desktop/runtime-pi'
import { projectMcuEvidence } from '../src/mcu-evidence.js'

it('projects four positive results on the final answer from bundled command receipts', () => {
  const root = resolve('embeddedskills')
  const project = 'C:/fixture/MDK-ARM/Project.uvprojx'
  const buildDetails = {
    project, target: 'Project',
    source_manifest_sha256: `sha256:${'a'.repeat(64)}`, source_manifest_after: `sha256:${'a'.repeat(64)}`,
    artifact_sha256: { hex_file: `sha256:${'b'.repeat(64)}` },
  }
  const commands = [
    { script: 'keil/scripts/keil_build.py', action: 'build', args: ['--project', project, '--target', 'Project'], metrics: { errors: 0 }, details: buildDetails },
    { script: 'pyocd/scripts/pyocd_tool.py', action: 'flash', details: { returncode: 0, programmed: 4096, identical: 0 } },
    { script: 'pyocd/scripts/pyocd_gdb.py', action: 'run', details: { returncode: 0, output: 'Breakpoint 1, HAL_UART_Receive_IT ()' } },
    { script: 'serial/scripts/serial_send.py', action: 'send', args: ['41 42', '--hex', '--wait-response'],
      details: { tx: '41 42', tx_bytes: 2, rx_hex: '0a 41 42 0a', rx_bytes: 4 } },
  ]
  const history = [
    { id: 'user', message: { role: 'user', content: 'Build and check USART.' } },
    ...commands.flatMap(({ script, action, args, ...receipt }) => [
      { id: action, message: { role: 'assistant', stopReason: 'toolUse', content: [{
        type: 'toolCall', id: action, name: 'exec_command',
        arguments: { command: 'python', args: [resolve(root, script), action, ...(args ?? []), '--json'] },
      }] } },
      { id: action + '-receipt', message: { role: 'toolResult', toolCallId: action, details: {
        exitCode: 0, stdout: JSON.stringify({ action, status: 'ok', ...receipt }),
      } } },
    ]),
    { id: 'answer', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Observed a serial echo.' }] } },
  ]
  const result = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-a', root)
  expect([...result.keys()]).toEqual(['answer'])
  expect(result.get('answer')).toMatchObject([
    { stage: 'build', status: 'passed' },
    { stage: 'flash', status: 'written', count: 4096 },
    { stage: 'debug', status: 'breakpoint-hit', evidence: { toolCallId: 'run', messageId: 'run-receipt', turnId: 'user' } },
    { stage: 'function', status: 'echo-matched' },
  ])
})

it('marks an explicit Keil build failure as failed even without metrics', () => {
  const root = resolve('embeddedskills')
  const history = [
    { id: 'user', message: { role: 'user', content: 'Build.' } },
    { id: 'build-call', message: { role: 'assistant', stopReason: 'toolUse', content: [{
      type: 'toolCall', id: 'build-call', name: 'exec_command',
      arguments: { command: 'python', args: [resolve(root, 'keil/scripts/keil_build.py'), 'rebuild',
        '--project', 'C:/fixture/MDK-ARM/Project.uvprojx', '--target', 'Project', '--json'] },
    }] } },
    { id: 'build-receipt', message: { role: 'toolResult', toolCallId: 'build-call', details: {
      exitCode: 1, stdout: JSON.stringify({ action: 'rebuild', status: 'error', error: { code: 'uv4_error', message: 'fatal' } }),
    } } },
    { id: 'answer', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Build failed.' }] } },
  ]
  const result = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-c', root)
  expect(result.get('answer')).toMatchObject([{ stage: 'build', status: 'failed' }])
})

it('rejects a build receipt that does not belong to the command project and target', () => {
  const root = resolve('embeddedskills')
  const history = [
    { id: 'user', message: { role: 'user', content: 'Build.' } },
    { id: 'build-call', message: { role: 'assistant', stopReason: 'toolUse', content: [{
      type: 'toolCall', id: 'build-call', name: 'exec_command',
      arguments: { command: 'python', args: [resolve(root, 'keil/scripts/keil_build.py'), 'rebuild',
        '--project', 'C:/fixture/MDK-ARM/Project.uvprojx', '--target', 'Project', '--json'] },
    }] } },
    { id: 'build-receipt', message: { role: 'toolResult', toolCallId: 'build-call', details: {
      exitCode: 0, stdout: JSON.stringify({
        action: 'rebuild', status: 'ok', metrics: { errors: 0 },
        details: {
          project: 'C:/other/Project.uvprojx', target: 'Other',
          source_manifest_sha256: `sha256:${'a'.repeat(64)}`, source_manifest_after: `sha256:${'a'.repeat(64)}`,
          artifact_sha256: { hex_file: `sha256:${'b'.repeat(64)}` },
        },
      }),
    } } },
    { id: 'answer', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'No valid build.' }] } },
  ]
  const result = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-d', root)
  expect(result.get('answer')).toMatchObject([{ stage: 'build', status: 'insufficient-evidence' }])
})

it('invalidates a build receipt when an unknown shell command runs afterwards', () => {
  const root = resolve('embeddedskills')
  const history = [
    { id: 'user', message: { role: 'user', content: 'Build then run arbitrary command.' } },
    { id: 'build-call', message: { role: 'assistant', stopReason: 'toolUse', content: [{
      type: 'toolCall', id: 'build-call', name: 'exec_command',
      arguments: { command: 'python', args: [resolve(root, 'keil/scripts/keil_build.py'), 'rebuild',
        '--project', 'C:/fixture/MDK-ARM/Project.uvprojx', '--target', 'Project', '--json'] },
    }] } },
    { id: 'build-receipt', message: { role: 'toolResult', toolCallId: 'build-call', details: {
      exitCode: 0, stdout: JSON.stringify({
        action: 'rebuild', status: 'ok', metrics: { errors: 0 },
        details: {
          project: 'C:/fixture/MDK-ARM/Project.uvprojx', target: 'Project',
          source_manifest_sha256: `sha256:${'e'.repeat(64)}`, source_manifest_after: `sha256:${'e'.repeat(64)}`,
          artifact_sha256: { hex_file: `sha256:${'f'.repeat(64)}` },
        },
      }),
    } } },
    { id: 'shell-call', message: { role: 'assistant', stopReason: 'toolUse', content: [{
      type: 'toolCall', id: 'shell-call', name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'] },
    }] } },
    { id: 'answer', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done.' }] } },
  ]
  const result = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-e', root)
  expect(result.get('answer')).toMatchObject([{ stage: 'build', status: 'insufficient-evidence' }])
})

it('invalidates a build receipt when the same turn edits source afterwards', () => {
  const root = resolve('embeddedskills')
  const history = [
    { id: 'user', message: { role: 'user', content: 'Build then change baud.' } },
    { id: 'build-call', message: { role: 'assistant', stopReason: 'toolUse', content: [{
      type: 'toolCall', id: 'build-call', name: 'exec_command',
      arguments: { command: 'python', args: [resolve(root, 'keil/scripts/keil_build.py'), 'rebuild',
        '--project', 'C:/fixture/MDK-ARM/Project.uvprojx', '--target', 'Project', '--json'] },
    }] } },
    { id: 'build-receipt', message: { role: 'toolResult', toolCallId: 'build-call', details: {
      exitCode: 0, stdout: JSON.stringify({
        action: 'rebuild', status: 'ok', metrics: { errors: 0 },
        details: {
          project: 'C:/fixture/MDK-ARM/Project.uvprojx', target: 'Project',
          source_manifest_sha256: `sha256:${'c'.repeat(64)}`, source_manifest_after: `sha256:${'c'.repeat(64)}`,
          artifact_sha256: { hex_file: `sha256:${'d'.repeat(64)}` },
        },
      }),
    } } },
    { id: 'edit-call', message: { role: 'assistant', stopReason: 'toolUse', content: [{
      type: 'toolCall', id: 'edit-call', name: 'edit_file', arguments: {},
    }] } },
    { id: 'answer', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Changed baud; build is stale.' }] } },
  ]
  const result = projectMcuEvidence(history as unknown as HostMessageEntry[], 'session-b', root)
  expect(result.get('answer')).toMatchObject([{ stage: 'build', status: 'insufficient-evidence' }])
})
