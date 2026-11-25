import { codingContextAt, type CodingActionContext } from './coding.js'
import { arrayAt, child, enumAt, fail, idAt, intAt, optionalAt, recordAt, textAt } from './validation.js'

export interface ProjectKnowledgeChoice {
  readonly catalogKey: string
  readonly id: string
  readonly version: string
  readonly contentFingerprint: string
  readonly part: string
  readonly packageDefinitionId: string
  readonly instance: string
}

export interface ProjectKnowledgeChange {
  readonly expectedRevision: number | null
  readonly catalogKey: string
  /** Full part declaration from trusted Main. */
  readonly part: string
}

export interface ProjectKnowledgeRequest {
  readonly context: CodingActionContext
  readonly change?: ProjectKnowledgeChange
}

/** 从工程文件识别到、但尚未写入 `mcustudio.json` 的完整料号。 */
export interface DetectedProjectPart {
  readonly part: string
  readonly source: 'project-config' | 'keil-device' | 'iar-device' | 'embedded-skill'
}

export interface ProjectKnowledgeView {
  readonly status: 'unbound' | 'bound' | 'invalid' | 'unavailable'
  readonly revision: number | null
  readonly binding?: ProjectKnowledgeChoice
  readonly choices: readonly ProjectKnowledgeChoice[]
  readonly problem?: string
  /** 工程尚未登记料号时，桌面自动识别出的料号；用户确认后才写入工程。 */
  readonly detected?: DetectedProjectPart
}

function revisionAt(value: unknown, path: string): number | null {
  return value === null ? null : intAt(value, path, { min: 1 })
}

function changeAt(value: unknown, path: string): ProjectKnowledgeChange {
  const record = recordAt(value, path)
  for (const key of Object.keys(record)) {
    if (key !== 'expectedRevision' && key !== 'catalogKey' && key !== 'part') fail(child(path, key), 'unsupported change field')
  }
  return {
    expectedRevision: revisionAt(record['expectedRevision'], child(path, 'expectedRevision')),
    catalogKey: idAt(record['catalogKey'], child(path, 'catalogKey')),
    part: idAt(record['part'], child(path, 'part')),
  }
}

export function projectKnowledgeRequestAt(value: unknown, path: string): ProjectKnowledgeRequest {
  const record = recordAt(value, path)
  for (const key of Object.keys(record)) {
    if (key !== 'context' && key !== 'change') fail(child(path, key), 'unsupported project knowledge field')
  }
  const change = optionalAt(record['change'], child(path, 'change'), changeAt)
  return {
    context: codingContextAt(record['context'], child(path, 'context')),
    ...(change === undefined ? {} : { change }),
  }
}

function choiceAt(value: unknown, path: string): ProjectKnowledgeChoice {
  const record = recordAt(value, path)
  return {
    catalogKey: idAt(record['catalogKey'], child(path, 'catalogKey')),
    id: idAt(record['id'], child(path, 'id')),
    version: idAt(record['version'], child(path, 'version')),
    contentFingerprint: idAt(record['contentFingerprint'], child(path, 'contentFingerprint')),
    part: idAt(record['part'], child(path, 'part')),
    packageDefinitionId: idAt(record['packageDefinitionId'], child(path, 'packageDefinitionId')),
    instance: idAt(record['instance'], child(path, 'instance')),
  }
}

function detectedPartAt(value: unknown, path: string): DetectedProjectPart {
  const record = recordAt(value, path)
  return {
    part: idAt(record['part'], child(path, 'part')),
    source: enumAt(record['source'], child(path, 'source'), ['project-config', 'keil-device', 'iar-device', 'embedded-skill']),
  }
}

export function projectKnowledgeViewAt(value: unknown, path: string): ProjectKnowledgeView {
  const record = recordAt(value, path)
  const binding = optionalAt(record['binding'], child(path, 'binding'), choiceAt)
  const problem = optionalAt(record['problem'], child(path, 'problem'), textAt)
  const detected = optionalAt(record['detected'], child(path, 'detected'), detectedPartAt)
  return {
    status: enumAt(record['status'], child(path, 'status'), ['unbound', 'bound', 'invalid', 'unavailable']),
    revision: revisionAt(record['revision'], child(path, 'revision')),
    choices: arrayAt(record['choices'], child(path, 'choices'), choiceAt),
    ...(binding === undefined ? {} : { binding }),
    ...(problem === undefined ? {} : { problem }),
    ...(detected === undefined ? {} : { detected }),
  }
}
