import { readApplicableBoard, type ProjectBoard } from '@agent-desktop/board'
import { readProjectConfig } from '../project-config.js'

export function readProjectBoard(root: string): ProjectBoard {
  const config = readProjectConfig(root)
  return readApplicableBoard(root, {
    invalid: config.problem !== undefined,
    boardBinding: config.value?.boardBinding,
    hardware: config.value?.hardware,
  })
}
