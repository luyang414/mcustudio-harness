import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import modules from '../../lib/parameter-modules.cjs'
import { readSourceFile } from '../../vendor-knowledge/sources.mjs'
import { readJson } from '../series.mjs'

const { flattenParameterModules } = modules
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isValue = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)

function verifyGroups(group, label) {
  assert.ok(isRecord(group), label + ' must be an object')
  assert.ok(group.parameters === undefined || isRecord(group.parameters), label + '.parameters must be an object')
  if (group.groups === undefined) return
  assert.ok(isRecord(group.groups), label + '.groups must be an object')
  for (const [name, nested] of Object.entries(group.groups)) verifyGroups(nested, label + ' / ' + name)
}

function verifyCondition(condition, definitions, label) {
  if (condition === undefined) return
  assert.ok(isRecord(condition), label + ' must be an object')
  for (const [field, rule] of Object.entries(condition)) {
    assert.ok(Object.hasOwn(definitions, field), label + ' refers to unknown parameter ' + field)
    assert.ok(isRecord(rule) && Object.keys(rule).length === 1, label + ' must define one rule for ' + field)
    const [[operation, value]] = Object.entries(rule)
    const valid = operation === 'eq' ? isValue(value)
      : ['in', 'notIn'].includes(operation) && Array.isArray(value) && value.every(isValue)
    assert.ok(valid, label + ' must use eq, in or notIn with JSON scalar values for ' + field)
  }
}

function verifyDefinitions(definitions, profileLabel) {
  for (const [field, definition] of Object.entries(definitions)) {
    const label = profileLabel + ' / ' + field
    assert.ok(isRecord(definition) && ['enum', 'integer', 'boolean'].includes(definition.type), label + ' has an invalid parameter type')
    const { appliesWhen, type, options, min, max, templateInitial } = definition
    verifyCondition(appliesWhen, definitions, label + '.appliesWhen')
    if (type === 'enum') {
      assert.ok(Array.isArray(options) && options.length, label + ' needs enum options')
      const values = new Set()
      for (const option of options) {
        assert.ok(isRecord(option) && isValue(option.value), label + ' has an invalid enum value')
        assert.ok(!values.has(option.value), label + ' has a duplicate enum value ' + JSON.stringify(option.value))
        values.add(option.value)
        verifyCondition(option.disabledWhen, definitions, label + '.disabledWhen')
      }
      assert.ok(templateInitial === undefined || values.has(templateInitial), label + '.templateInitial must match an enum option')
    } else if (type === 'integer') {
      for (const key of ['min', 'max', 'templateInitial']) {
        assert.ok(definition[key] === undefined || Number.isSafeInteger(definition[key]), label + '.' + key + ' must be a JSON integer')
      }
      assert.ok((min ?? -Infinity) <= (max ?? Infinity), label + '.min exceeds max')
      assert.ok(templateInitial === undefined || (templateInitial >= (min ?? -Infinity) && templateInitial <= (max ?? Infinity)),
        label + '.templateInitial is outside min/max')
    } else {
      assert.ok(templateInitial === undefined || typeof templateInitial === 'boolean', label + '.templateInitial must be a JSON boolean')
    }
  }
}

export function readPeripheralCatalog(file) {
  const document = readJson(file)
  assert.ok(isRecord(document?.profiles) && Object.keys(document.profiles).length, file + ' needs a profiles object')
  const profiles = new Map()
  for (const [id, entry] of Object.entries(document.profiles)) {
    const label = file + ' / profile ' + id
    try {
      assert.ok(isRecord(entry), 'expected a profile object')
      let profile = entry
      if (entry.path !== undefined) {
        try {
          profile = JSON.parse(readSourceFile(dirname(file), entry.path).toString('utf8'))
        } catch (error) {
          throw new Error(String(entry.path) + ': ' + error.message)
        }
      }
      assert.ok(isRecord(profile) && (isRecord(profile.parameters) || isRecord(profile.modules)), 'expected parameters or modules')
      assert.ok(profile.parameters === undefined || profile.modules === undefined, 'use either parameters or modules')
      for (const [name, module] of Object.entries(profile.modules ?? {})) verifyGroups(module, label + ' / ' + name)
      const definitions = flattenParameterModules(profile)
      verifyDefinitions(definitions, label)
      profiles.set(id, definitions)
    } catch (error) {
      if (error.message.startsWith(label)) throw error
      throw new Error(label + ': ' + error.message)
    }
  }
  return { ipType: document.ipType, profiles }
}

export function verifyPeripheralInstance(catalog, instance, label) {
  const profile = catalog.profiles.get(instance.profile)
  assert.ok(profile, label + ' does not resolve profile ' + String(instance.profile))
  const { parameterOverrides, removedParameters } = instance
  if (parameterOverrides === undefined && removedParameters === undefined) return
  assert.ok(parameterOverrides === undefined || isRecord(parameterOverrides), label + '.parameterOverrides must be an object')
  assert.ok(removedParameters === undefined || (Array.isArray(removedParameters) && removedParameters.every(field => typeof field === 'string')),
    label + '.removedParameters must be an array of field names')
  const definitions = { ...profile, ...parameterOverrides }
  for (const field of removedParameters ?? []) delete definitions[field]
  verifyDefinitions(definitions, label)
}
