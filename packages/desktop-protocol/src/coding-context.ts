import { child, idAt, recordAt } from './validation.js'

export interface CodingActionContext {
  readonly hostInstanceId: string
  readonly workspaceId: string
  readonly sessionId: string
}

export function codingContextAt(value: unknown, path: string): CodingActionContext {
  const scope = recordAt(value, path)
  return {
    hostInstanceId: idAt(scope['hostInstanceId'], child(path, 'hostInstanceId')),
    workspaceId: idAt(scope['workspaceId'], child(path, 'workspaceId')),
    sessionId: idAt(scope['sessionId'], child(path, 'sessionId')),
  }
}
