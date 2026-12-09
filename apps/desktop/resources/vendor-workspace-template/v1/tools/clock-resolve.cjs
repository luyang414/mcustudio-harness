'use strict'

/**
 * mcu-clock-tree/1 resolver and validator.
 *
 * The file is deliberately dependency-free and CommonJS so the knowledge-pack
 * bundler can inline the exact same source into the single-file query.cjs
 * (the agent-host query runner only allows `fs` and `path`).
 */

const KINDS = new Map([
  ['_SRC', 'source'],
  ['_SEL', 'mux'],
  ['_MUL', 'multiplier'],
  ['_DIV', 'divider'],
  ['_CLK', 'output']
])

const unknown = (issue) => ({ hz: null, known: false, valid: null, issues: [issue] })
const invalid = (issue, extra = {}) => ({ hz: null, known: false, valid: false, issues: [issue], ...extra })
const inherit = (input, hz, id) => ({
  hz,
  known: true,
  valid: input.valid,
  issues: [...input.issues, ...(input.valid === false ? [`upstream_invalid:${id}`] : [])],
  ...(input.sourceConflict && { sourceConflict: input.sourceConflict })
})

function indexNodes(clock) {
  const byId = new Map()
  if (Array.isArray(clock?.nodes)) {
    for (const node of clock.nodes) byId.set(node.id, node)
  }
  return byId
}

function optionOf(node, value) {
  if (!Array.isArray(node?.options)) return undefined
  if (typeof value === 'number' && (node.kind === 'divider' || node.kind === 'multiplier')) {
    const matches = node.options.filter((option) => option.factor === value)
    return matches.length === 1 ? matches[0] : undefined
  }
  return node.options.find((option) => option.value === value)
}

function selectedFactor(node, values) {
  if (node?.fixedFactor !== undefined) return node.fixedFactor
  const option = optionOf(node, values?.[node?.id])
  return option?.factor
}

function collectFieldValues(clock, values) {
  const fields = new Map()
  for (const node of clock.nodes ?? []) {
    if (typeof node.field !== 'string') continue
    const option = optionOf(node, values?.[node.id])
    if (option && Number.isInteger(option.bit)) fields.set(node.field, option.bit)
  }
  return fields
}

function resolveClock(clock, values = {}) {
  const byId = indexNodes(clock)
  const memo = new Map()
  const resolving = new Set()
  const stack = []

  const resolve = (id) => {
    if (memo.has(id)) return memo.get(id)
    const node = byId.get(id)
    if (!node) return unknown(`missing_node:${id}`)
    if (resolving.has(id)) {
      return { hz: null, known: false, valid: false, issues: [`cycle:${[...stack, id].join('>')}`] }
    }
    resolving.add(id)
    stack.push(id)
    let result
    let input = null
    try {
      switch (node.kind) {
        case 'source': {
          if (node.fixedHz !== undefined) {
            result = { hz: node.fixedHz, known: true, valid: true, issues: [] }
          } else if (Array.isArray(node.options) && node.options.length > 0) {
            const value = values[node.id]
            if (value === undefined) {
              result = unknown(`missing_value:${node.id}`)
              break
            }
            const option = optionOf(node, value)
            if (!option) {
              result = invalid(`invalid_value:${node.id}`)
              break
            }
            const hz = option.hz ?? (typeof option.value === 'number' ? option.value : null)
            result = hz === null
              ? unknown(`missing_hz:${node.id}`)
              : { hz, known: true, valid: true, issues: [] }
          } else {
            const value = values[node.id]
            if (value === undefined) {
              result = unknown(`missing_value:${node.id}`)
              break
            }
            if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
              result = invalid(`invalid_value:${node.id}`)
              break
            }
            result = { hz: value, known: true, valid: true, issues: [] }
          }
          break
        }
        case 'mux': {
          const value = values[node.id]
          if (value === undefined) {
            result = unknown(`missing_value:${node.id}`)
            break
          }
          const option = optionOf(node, value)
          if (!option) {
            result = invalid(`invalid_value:${node.id}`)
            break
          }
          input = resolve(option.source)
          if (!input.known) {
            result = { ...input, issues: [...input.issues, `upstream_unknown:${node.id}`] }
            break
          }
          result = inherit(input, input.hz, node.id)
          break
        }
        case 'divider': {
          if (!node.inid) {
            result = unknown(`missing_input:${node.id}`)
            break
          }
          input = resolve(node.inid)
          if (!input.known) {
            result = { ...input, issues: [...input.issues, `upstream_unknown:${node.id}`] }
            break
          }
          let factor
          if (node.mode === 'doubleUnlessDiv1') {
            const control = byId.get(node.control)
            const controlFactor = control ? selectedFactor(control, values) : undefined
            if (controlFactor === undefined) {
              result = unknown(`control_unknown:${node.id}`)
              break
            }
            factor = controlFactor === 1 ? 1 : 0.5
          } else {
            if (node.fixedFactor === undefined && values[node.id] === undefined) {
              result = unknown(`missing_value:${node.id}`)
              break
            }
            if (Array.isArray(node.options) && !optionOf(node, values[node.id])) {
              result = invalid(`invalid_value:${node.id}`)
              break
            }
            factor = selectedFactor(node, values)
          }
          if (factor === undefined) {
            result = unknown(`missing_factor:${node.id}`)
            break
          }
          if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
            result = invalid(`invalid_factor:${node.id}`)
            break
          }
          result = inherit(input, input.hz / factor, node.id)
          break
        }
        case 'multiplier': {
          if (!node.inid) {
            result = unknown(`missing_input:${node.id}`)
            break
          }
          input = resolve(node.inid)
          if (!input.known) {
            result = { ...input, issues: [...input.issues, `upstream_unknown:${node.id}`] }
            break
          }
          if (node.fixedFactor === undefined && values[node.id] === undefined) {
            result = unknown(`missing_value:${node.id}`)
            break
          }
          if (Array.isArray(node.options) && !optionOf(node, values[node.id])) {
            result = invalid(`invalid_value:${node.id}`)
            break
          }
          const factor = selectedFactor(node, values)
          if (factor === undefined) {
            result = unknown(`missing_factor:${node.id}`)
            break
          }
          if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) {
            result = invalid(`invalid_factor:${node.id}`)
            break
          }
          result = inherit(input, input.hz * factor, node.id)
          break
        }
        case 'output': {
          if (!node.inid) {
            result = unknown(`missing_input:${node.id}`)
            break
          }
          input = resolve(node.inid)
          if (!input.known) {
            result = { ...input, issues: [...input.issues, `upstream_unknown:${node.id}`] }
            break
          }
          result = inherit(input, input.hz, node.id)
          break
        }
        default:
          result = invalid(`unknown_kind:${node.id}`)
      }

      result = applyLimits(node, result, input)
      result = applyConstraints(node, result, clock, values)
      memo.set(id, result)
      return result
    } finally {
      resolving.delete(id)
      stack.pop()
    }
  }

  const results = {}
  for (const node of clock.nodes ?? []) results[node.id] = resolve(node.id)
  return results
}

function applyLimits(node, result, input) {
  if (!result.known || result.hz === null) return result
  const limits = node.limits
  if (!limits) return result
  const fail = (issue) => {
    result.valid = false
    result.issues.push(issue)
  }
  if (limits.minHz !== undefined && result.hz < limits.minHz) fail(`below_min_hz:${node.id}`)
  if (limits.maxHz !== undefined && result.hz > limits.maxHz) fail(`above_max_hz:${node.id}`)
  if (limits.inputMinHz !== undefined && input?.known && input.hz < limits.inputMinHz) fail(`input_below_min_hz:${node.id}`)
  if (limits.inputMaxHz !== undefined && input?.known && input.hz > limits.inputMaxHz) fail(`input_above_max_hz:${node.id}`)
  if (limits.requiredHz !== undefined) {
    const accepted = Array.isArray(limits.requiredHz) ? limits.requiredHz : [limits.requiredHz]
    if (!accepted.includes(result.hz)) fail(`required_hz:${node.id}`)
  }
  return result
}

function applyConstraints(node, result, clock, values) {
  if (!result.known || result.valid === false) return result
  const variants = node.constraints?.variants
  if (!Array.isArray(variants) || variants.length === 0) return result

  const actualFields = collectFieldValues(clock, values)
  let matched = null
  let unknownField = false
  for (const variant of variants) {
    let matches = true
    let complete = true
    for (const [field, expected] of Object.entries(variant.requiredFields ?? {})) {
      if (!actualFields.has(field)) {
        complete = false
        break
      }
      if (actualFields.get(field) !== expected) {
        matches = false
        break
      }
    }
    if (!complete) {
      unknownField = true
      continue
    }
    if (matches) {
      matched = variant
      break
    }
  }

  if (!matched) {
    result.valid = null
    result.issues.push(unknownField ? `constraint_unknown:${node.id}` : `constraint_unmatched:${node.id}`)
    return result
  }
  if (matched.status === 'source-conflict') {
    result.valid = null
    result.sourceConflict = matched.id
    result.issues.push(`source_conflict:${matched.id}`)
  }
  return result
}

function resolveNode(clock, values, nodeId) {
  return resolveClock(clock, values)[nodeId] ?? unknown(`missing_node:${nodeId}`)
}

function activePath(clock, values, nodeId) {
  const byId = indexNodes(clock)
  const chain = []
  const seen = new Set()
  let current = nodeId
  while (current !== undefined && current !== null) {
    if (seen.has(current)) return null
    seen.add(current)
    const node = byId.get(current)
    if (!node) return null
    chain.unshift(current)
    if (node.kind === 'source') {
      if (node.fixedHz !== undefined) return chain
      if (Array.isArray(node.options) && node.options.length > 0) {
        if (optionOf(node, values?.[node.id]) === undefined) return null
        return chain
      }
      if (values?.[node.id] === undefined) return null
      return chain
    }
    if (node.kind === 'divider' || node.kind === 'multiplier') {
      if (node.fixedFactor === undefined) {
        if (node.mode === 'doubleUnlessDiv1') {
          const control = byId.get(node.control)
          if (!control || selectedFactor(control, values) === undefined) return null
        } else if (optionOf(node, values?.[node.id]) === undefined) {
          return null
        }
      }
    }
    let parent
    if (node.kind === 'mux') {
      const option = optionOf(node, values?.[node.id])
      parent = option?.source
    } else {
      parent = node.inid
    }
    if (parent === undefined) return null
    current = parent
  }
  return null
}

function validateClockTree(clock) {
  const issues = []
  if (clock?.format !== 'mcu-clock-tree/1') issues.push('format')
  if (!Array.isArray(clock?.nodes) || clock.nodes.length === 0) {
    issues.push('nodes')
    return issues
  }
  const byId = new Map()
  for (const [index, node] of clock.nodes.entries()) {
    if (typeof node?.id !== 'string' || node.id.trim() === '') {
      issues.push(`node_id:${index}`)
      continue
    }
    if (byId.has(node.id)) issues.push(`duplicate_id:${node.id}`)
    byId.set(node.id, node)
    if (typeof node.label !== 'string' || node.label === '') issues.push(`label:${node.id}`)
    const suffix = suffixOf(node.id)
    if (!KINDS.has(suffix) || node.id.slice(0, -suffix.length).trim() === '') issues.push(`suffix:${node.id}`)
    else if (KINDS.get(suffix) !== node.kind) issues.push(`kind_suffix:${node.id}`)
  }

  for (const node of byId.values()) {
    const options = Array.isArray(node.options) ? node.options : []
    if (node.options !== undefined && (!Array.isArray(node.options) || options.some(option => !option || typeof option !== 'object' || Array.isArray(option)))) {
      issues.push(`options:${node.id}`)
      continue
    }
    const refs = new Set()
    if (node.inid !== undefined) refs.add(node.inid)
    if (node.control !== undefined) refs.add(node.control)
    for (const option of options) {
      if (node.kind === 'mux') {
        if (typeof option.source !== 'string' || !byId.has(option.source)) issues.push(`option_source:${node.id}:${String(option.value)}`)
        else refs.add(option.source)
      }
    }
    for (const ref of refs) {
      if (!byId.has(ref)) issues.push(`missing_ref:${node.id}->${ref}`)
    }
    if (node.kind === 'mux' && options.length === 0) issues.push(`mux_options:${node.id}`)
    if (node.kind === 'divider' || node.kind === 'multiplier') {
      if (node.inid === undefined) issues.push(`missing_input:${node.id}`)
    }
    if (node.kind !== 'source' && node.inid === undefined && !Array.isArray(node.options)) issues.push(`no_input:${node.id}`)
    if (node.kind === 'divider' || node.kind === 'multiplier') {
      if (node.fixedFactor !== undefined && (!Number.isFinite(node.fixedFactor) || node.fixedFactor <= 0)) issues.push(`fixed_factor:${node.id}`)
      if (node.mode !== 'doubleUnlessDiv1' && node.fixedFactor === undefined && options.length === 0) issues.push(`no_factor:${node.id}`)
      for (const option of options) {
        if (!Number.isFinite(option.factor) || option.factor <= 0) issues.push(`factor:${node.id}:${String(option.value)}`)
      }
    }
    if (node.mode === 'doubleUnlessDiv1' && node.control === undefined) issues.push(`control_missing:${node.id}`)
    if (node.control !== undefined) {
      const control = byId.get(node.control)
      if (!control || control.kind !== 'divider') issues.push(`control:${node.id}`)
      if (node.mode !== 'doubleUnlessDiv1') issues.push(`control_mode:${node.id}`)
    }
    for (const variant of node.constraints?.variants ?? []) {
      for (const field of Object.keys(variant.requiredFields ?? {})) {
        const owner = clock.nodes.find((candidate) => candidate?.field === field &&
          Array.isArray(candidate.options) && candidate.options.some((option) => Number.isInteger(option?.bit)))
        if (!owner) issues.push(`constraint_field:${node.id}:${field}`)
      }
    }
  }

  const state = new Map()
  const visit = (id) => {
    if (state.get(id) === 2) return
    if (state.get(id) === 1) {
      issues.push(`cycle:${id}`)
      return
    }
    state.set(id, 1)
    const node = byId.get(id)
    if (node) {
      const parents = []
      if (node.kind === 'mux') {
        for (const option of Array.isArray(node.options) ? node.options : []) {
          if (option?.source) parents.push(option.source)
        }
      } else if (node.inid) parents.push(node.inid)
      for (const parent of parents) if (byId.has(parent)) visit(parent)
    }
    state.set(id, 2)
  }
  for (const id of byId.keys()) visit(id)
  validateConsumerPaths(clock.consumerPaths, byId, issues)
  return issues
}

function validateConsumerPaths(paths, byId, issues) {
  if (paths === undefined) return
  if (!paths || typeof paths !== 'object' || Array.isArray(paths)) {
    issues.push('consumer_paths')
    return
  }
  for (const [instance, path] of Object.entries(paths)) {
    if (!Array.isArray(path) || path.length === 0) {
      issues.push(`consumer_path:${instance}`)
      continue
    }
    for (const [index, id] of path.entries()) {
      const node = byId.get(id)
      if (!node) {
        issues.push(`consumer_node:${instance}:${String(id)}`)
        continue
      }
      const previous = path[index - 1]
      if (index === 0 || !byId.has(previous)) continue
      const connected = node.kind === 'mux'
        ? Array.isArray(node.options) && node.options.some(option => option?.source === previous)
        : node.inid === previous
      if (!connected) issues.push(`consumer_edge:${instance}:${String(previous)}->${id}`)
    }
  }
}

function suffixOf(id) {
  const match = /_(SRC|SEL|MUL|DIV|CLK)$/.exec(id ?? '')
  return match ? `_${match[1]}` : ''
}

function validateClockValues(clock, config) {
  const issues = []
  if (config?.format !== 'mcu-clock-config/1') issues.push('format')
  if (!config?.values || typeof config.values !== 'object' || Array.isArray(config.values)) {
    issues.push('values')
    return issues
  }
  const byId = indexNodes(clock)
  for (const [id, value] of Object.entries(config.values)) {
    const node = byId.get(id)
    if (!node) {
      issues.push(`unknown_node:${id}`)
      continue
    }
    if (node.kind === 'source') {
      if (node.fixedHz !== undefined) {
        if (value !== node.fixedHz) issues.push(`fixed_source:${id}`)
      } else if (Array.isArray(node.options) && node.options.length > 0) {
        if (!optionOf(node, value)) issues.push(`invalid_value:${id}`)
      } else if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        issues.push(`invalid_value:${id}`)
      }
      continue
    }
    if (node.kind === 'mux' || node.kind === 'divider' || node.kind === 'multiplier') {
      if (!optionOf(node, value)) issues.push(`invalid_value:${id}`)
    }
  }
  return issues
}

module.exports = {
  optionOf,
  resolveClock,
  resolveNode,
  validateClockTree,
  validateClockValues,
  collectFieldValues,
  activePath
}
