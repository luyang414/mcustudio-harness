import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JsonValue } from './canonical.js'
import type { IssueCollector } from './issues.js'

interface SchemaError {
  readonly instancePath: string
  readonly message?: string
  readonly keyword: string
}

interface SchemaValidator {
  (data: unknown): boolean
  errors?: readonly SchemaError[] | null
}

interface AjvInstance {
  addSchema(schema: object, key?: string): void
  compile(schema: object): SchemaValidator
}

type AjvConstructor = new (options?: Record<string, unknown>) => AjvInstance

const require = createRequire(import.meta.url)

/**
 * Full 0.5 hardware-package validation at import time.
 *
 * The design contract's JSON Schema is vendored next to this module (its
 * SHA-256 is recorded in `schema/SOURCE.json`).  The store validates every
 * data file against the matching `$defs` entry and then checks the references
 * that JSON Schema cannot express: evidence ids, scope ids, pad/selector
 * references and source-checked evidence.  A package that fails here never
 * reaches the visible index.
 *
 * Task 1's executor repeats the same validation when it opens a package; this
 * gate exists so an invalid candidate is rejected before publication rather
 * than surfacing as `package_corrupt` on the first query.
 */

const SCHEMA_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'schema', 'hardware.schema.json')

/** File path → `$defs` entry that describes it. Dialect files stay loose. */
const DATA_DEFINITIONS: readonly (readonly [RegExp, string])[] = [
  [/^manifest\.json$/u, 'Manifest'],
  [/^system\/core\.json$/u, 'SystemSection'],
  [/^peripherals\/[^/]+\/core\.json$/u, 'PeripheralSection'],
  [/^evidence\.json$/u, 'EvidenceIndex'],
]

export interface PackageValidationContext {
  /** Parsed `manifest.json` exactly as written (including unknown fields). */
  readonly manifest: JsonValue
  /** Parsed JSON data files, keyed by package-relative POSIX path. */
  readonly files: ReadonlyMap<string, JsonValue>
  readonly issues: IssueCollector
}

function isObject(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asArray(value: JsonValue | undefined): readonly JsonValue[] {
  return Array.isArray(value) ? value : []
}

function text(value: JsonValue | undefined): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

interface CompiledSchema {
  readonly validate: (definition: string) => SchemaValidator | undefined
}

let compiled: CompiledSchema | undefined

function schemaCompiler(): CompiledSchema {
  if (compiled !== undefined) return compiled
  const document = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Record<string, unknown>
  const Ajv2020 = require('ajv/dist/2020.js').default as AjvConstructor
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false })
  ajv.addSchema(document, 'mcu-kb-hardware')
  const cache = new Map<string, SchemaValidator | undefined>()
  compiled = {
    validate: (definition) => {
      if (!cache.has(definition)) {
        try {
          cache.set(definition, ajv.compile({ $ref: `mcu-kb-hardware#/$defs/${definition}` }))
        } catch {
          cache.set(definition, undefined)
        }
      }
      return cache.get(definition)
    },
  }
  return compiled
}

function formatErrors(errors: readonly SchemaError[] | null | undefined): string {
  const list = errors ?? []
  return list.slice(0, 6).map((error) => {
    const at = error.instancePath === '' ? '/' : error.instancePath
    return `${at} ${error.message ?? error.keyword}`
  }).join('; ')
}

function validateJson(context: PackageValidationContext, path: string, definition: string): void {
  const value = path === 'manifest.json' ? context.manifest : context.files.get(path)
  if (value === undefined) return
  const validate = schemaCompiler().validate(definition)
  if (validate === undefined) {
    context.issues.error('structure_profile_violation', `the vendored Schema has no usable ${definition} definition`, path)
    return
  }
  if (!validate(value)) {
    context.issues.error('structure_profile_violation', `${path} does not satisfy ${definition}: ${formatErrors(validate.errors)}`, path)
  }
}

/** Every object that carries evidence/scope references in the package. */
function* records(value: JsonValue): Generator<Record<string, JsonValue>> {
  if (Array.isArray(value)) {
    for (const item of value) yield* records(item)
    return
  }
  if (!isObject(value)) return
  yield value
  for (const [key, item] of Object.entries(value)) {
    if (key === 'evidence' || key === 'sources' || key === 'files') continue
    yield* records(item)
  }
}

function referenceList(value: JsonValue | undefined): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (typeof item === 'string') return [item]
    if (isObject(item) && typeof item['ref'] === 'string') return [item['ref']]
    return []
  })
}

function requireReferences(
  context: PackageValidationContext,
  owner: string,
  label: string,
  refs: readonly string[],
  index: ReadonlyMap<string, JsonValue>,
): void {
  for (const ref of refs) {
    if (!index.has(ref)) {
      context.issues.error('reference_missing', `${owner} ${label} references missing ${ref}`, owner)
    }
  }
}

/**
 * Validate one staged hardware package. `files` must contain every parsed JSON
 * data file except `manifest.json`; no file is published here.
 */
export function validateHardwarePackage(context: PackageValidationContext): void {
  validateJson(context, 'manifest.json', 'Manifest')
  for (const path of context.files.keys()) {
    for (const [pattern, definition] of DATA_DEFINITIONS) {
      if (pattern.test(path)) validateJson(context, path, definition)
    }
  }

  const systemValue = context.files.get('system/core.json')
  const system = isObject(systemValue) ? systemValue : undefined
  if (system === undefined) return
  const scopeObjects = [
    ...(isObject(system['scope']) ? [system['scope']] : []),
    ...asArray(system['scopes']).filter(isObject),
  ]
  const scopes = new Map<string, JsonValue>()
  for (const scope of scopeObjects) {
    const id = text(scope['scope_id'])
    if (id !== undefined) scopes.set(id, scope)
  }

  const evidenceDocument = context.files.get('evidence.json')
  const evidenceRecords = isObject(evidenceDocument) && isObject(evidenceDocument['evidence'])
    ? evidenceDocument['evidence']
    : {}
  const evidence = new Map<string, JsonValue>(Object.entries(evidenceRecords))
  const pads = new Map<string, JsonValue>()
  for (const pad of asArray(system['pads'])) {
    if (isObject(pad) && text(pad['id']) !== undefined) pads.set(text(pad['id']) as string, pad)
  }
  const selectors = new Map<string, JsonValue>()
  for (const selector of asArray(system['selectors'])) {
    if (isObject(selector) && text(selector['id']) !== undefined) selectors.set(text(selector['id']) as string, selector)
  }

  const sections: Record<string, JsonValue>[] = [system]
  for (const [path, value] of context.files) {
    if (/^peripherals\/[^/]+\/core\.json$/u.test(path) && isObject(value)) sections.push(value)
  }
  for (const section of sections) {
    for (const record of records(section)) {
      const id = text(record['id']) ?? (section === system ? 'system' : 'peripheral')
      const scopeRef = text(record['scope_ref'])
      if (scopeRef !== undefined && !scopes.has(scopeRef)) {
        context.issues.error('reference_missing', `${id} references missing scope ${scopeRef}`, id)
      }
      const refs = referenceList(record['evidence_refs'])
      requireReferences(context, id, 'evidence_refs', refs, evidence)
      if (record['review_status'] === 'source_checked') {
        for (const ref of refs) {
          const target = evidence.get(ref)
          if (isObject(target) && target['review'] !== 'source_checked') {
            context.issues.error('reference_missing', `${id} is source_checked but ${ref} is not`, id)
          }
        }
      }
      const padRef = text(record['pad_ref'])
      if (padRef !== undefined && pads.size > 0 && !pads.has(padRef)) {
        context.issues.error('reference_missing', `${id} references missing pad ${padRef}`, id)
      }
      if (isObject(record['requires'])) {
        for (const selectorRef of Object.keys(record['requires'])) {
          if (selectors.size > 0 && !selectors.has(selectorRef)) {
            context.issues.error('reference_missing', `${id} requires missing selector ${selectorRef}`, id)
          }
        }
      }
    }
  }

  // Resources are the only place where a peripheral names system records directly.
  for (const section of sections.slice(1)) {
    const resources = section['resources']
    if (!isObject(resources)) continue
    for (const [instance, resource] of Object.entries(resources)) {
      if (!isObject(resource)) continue
      for (const route of referenceList(resource['routes'])) {
        const routeExists = asArray(system['routes']).some(routeRecord => isObject(routeRecord) && routeRecord['id'] === route)
        if (!routeExists) context.issues.error('reference_missing', `${instance} references missing route ${route}`, instance)
      }
      const gate = text(resource['clock_gate'])
      if (gate !== undefined) {
        const exists = asArray(system['clock_gates']).some(record => isObject(record) && record['id'] === gate)
        if (!exists) context.issues.error('reference_missing', `${instance} references missing clock gate ${gate}`, instance)
      }
      const clock = text(resource['clock_input_ref']) ?? text(resource['clock_node'])
      if (clock !== undefined) {
        const exists = asArray(system['clock_nodes']).some(record => isObject(record) && record['id'] === clock)
        if (!exists) context.issues.error('reference_missing', `${instance} references missing clock node ${clock}`, instance)
      }
    }
  }
}
