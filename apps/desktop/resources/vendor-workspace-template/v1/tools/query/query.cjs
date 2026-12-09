const fs = require('node:fs')
const path = require('node:path')
const { resolveClock, validateClockValues, activePath, optionOf } = require('../clock-resolve.cjs')
const { pwm, deadTime } = require('./calculations/tim.cjs')
const { adcConversion } = require('./calculations/adc.cjs')

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const answer = (status, data, details = {}) => ({ status, data, ...details })
const ok = (data) => answer('ok', data)
const missingInput = (missing) => answer('missing_input', null, { missing })
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const evidenceOf = (evidence, key) => {
  const refs = evidence?.[key]
  return Array.isArray(refs) && refs.length > 0
    ? refs.map(({ match: _match, ...ref }) => ref)
    : undefined
}
function readEvidence(packPath) {
  const file = path.join(packPath, 'evidence-map.json')
  if (!fs.existsSync(file)) return null
  try {
    const map = readJson(file)
    return map?.format === 'mcu-knowledge-evidence/0.1' && isRecord(map.facts) ? map.facts : null
  } catch {
    return null
  }
}

function flattenParameterModules(profile) {
  if (profile.parameters) return { ...profile.parameters }
  const output = {}
  const add = (items) => Object.assign(output, items ?? {})
  const addGroup = (group) => {
    add(group.parameters)
    for (const nested of Object.values(group.groups ?? {})) addGroup(nested)
  }
  for (const module of Object.values(profile.modules ?? {})) {
    add(module.parameters)
    for (const group of Object.values(module.groups ?? {})) addGroup(group)
  }
  return output
}

function collectHints(profile) {
  const hints = []
  const add = (scope, hint) => hints.push(typeof hint === 'string' ? { scope, text: hint } : { scope, ...hint })
  for (const hint of profile.hints ?? []) add(hint.scope ?? 'profile', hint)
  const addGroups = (moduleName, groups) => {
    for (const [groupName, group] of Object.entries(groups ?? {})) {
      for (const hint of group.hints ?? []) add(moduleName + '.' + groupName, hint)
      addGroups(moduleName, group.groups)
    }
  }
  for (const [moduleName, module] of Object.entries(profile.modules ?? {})) {
    for (const hint of module.hints ?? []) add(moduleName, hint)
    addGroups(moduleName, module.groups)
  }
  return hints
}

function evaluate(condition, selections) {
  const missing = []
  for (const [key, rule] of Object.entries(condition)) {
    if (!Object.hasOwn(selections, key)) {
      missing.push(key)
      continue
    }
    const actual = selections[key]
    let matches
    if (Object.hasOwn(rule, 'eq')) matches = actual === rule.eq
    else if (Object.hasOwn(rule, 'in')) matches = rule.in.includes(actual)
    else if (Object.hasOwn(rule, 'notIn')) matches = !rule.notIn.includes(actual)
    else throw new Error('Unrecognized rule for ' + key)
    if (!matches) return false
  }
  return missing.length ? missing : true
}

function describe(parameter, selections) {
  const applicable = evaluate(parameter.appliesWhen ?? {}, selections)
  if (applicable === false) return { status: 'not_applicable' }
  if (Array.isArray(applicable)) return { status: 'missing_input', missing: applicable }

  const { appliesWhen, templateInitial, options, ...properties } = parameter
  if (!options) return { status: 'available', ...properties, templateInitial }

  const available = []
  const missing = new Set()
  for (const { disabledWhen, ...option } of options) {
    const disabled = disabledWhen ? evaluate(disabledWhen, selections) : false
    if (disabled === false) available.push(option)
    else if (Array.isArray(disabled)) disabled.forEach((field) => missing.add(field))
  }
  if (missing.size) return { status: 'missing_input', missing: [...missing] }
  return {
    status: 'available',
    ...properties,
    options: available,
    ...(available.some(({ value }) => value === templateInitial) && { templateInitial })
  }
}

function checkSignalGroups(definitions, selections) {
  const groups = new Map()
  for (const [field, definition] of Object.entries(definitions)) {
    if (definition.role !== 'signal-source') continue
    const group = definition.signalGroup ?? field
    if (!groups.has(group)) groups.set(group, { fields: [], maxSelected: definition.maxSelected })
    groups.get(group).fields.push(field)
  }
  for (const [group, value] of groups) {
    const selected = value.fields.filter((field) => selections[field] === true)
    if (value.maxSelected !== undefined && selected.length > value.maxSelected) {
      return answer('invalid_value', null, { field: group, value: selected })
    }
  }
  return null
}

function checkSelections(definitions, selections) {
  for (const [field, value] of Object.entries(selections)) {
    const definition = Object.hasOwn(definitions, field) ? definitions[field] : null
    if (!definition) return answer('invalid_value', null, { field, value })
    const allowed = definition.type === 'enum'
      ? definition.options.some((option) => option.value === value)
      : definition.type === 'boolean'
        ? typeof value === 'boolean'
        : Number.isSafeInteger(value) && value >= (definition.min ?? -Infinity) && value <= (definition.max ?? Infinity)
    if (!allowed) return answer(definition.role === 'mode' ? 'unsupported' : 'invalid_value', null, { field, value })
  }

  const groupError = checkSignalGroups(definitions, selections)
  if (groupError) return groupError
  for (const [field, value] of Object.entries(selections)) {
    const description = describe(definitions[field], selections)
    if (description.status === 'missing_input') return missingInput(description.missing)
    if (description.status === 'not_applicable' ||
        (description.options && !description.options.some((option) => option.value === value))) {
      return answer('invalid_value', null, { field, value })
    }
  }
  return null
}

function getSignals(definitions, selections) {
  const modeEntry = Object.entries(definitions).find(([, definition]) => definition.role === 'mode')
  let signals = []
  if (modeEntry) {
    const [modeField, modeDefinition] = modeEntry
    if (!Object.hasOwn(selections, modeField)) return missingInput([modeField])
    const selected = modeDefinition.options.find(({ value }) => value === selections[modeField])
    signals.push(...(selected?.signals ?? []))
  }

  const sourceEntries = Object.entries(definitions).filter(([, definition]) => definition.role === 'signal-source')
  const requiredSources = sourceEntries.filter(([, definition]) => definition.signalGroup !== undefined)
  for (const [field, definition] of sourceEntries) {
    if (selections[field] === true) signals.push(...(definition.signals ?? []))
  }
  if (!modeEntry && requiredSources.length && !requiredSources.some(([field]) => selections[field] === true)) {
    return missingInput([...new Set(requiredSources.map(([, definition]) => definition.signalGroup))])
  }

  const directionEntry = Object.entries(definitions).find(([, definition]) => definition.role === 'direction')
  if (directionEntry) {
    const [directionField, directionDefinition] = directionEntry
    if (!Object.hasOwn(selections, directionField)) return missingInput([directionField])
    const allowed = directionDefinition.signalMap?.[selections[directionField]]
    if (allowed?.every((signal) => signals.includes(signal))) {
      signals = signals.filter((signal) => allowed.includes(signal))
    }
  }

  for (const [field, definition] of Object.entries(definitions)) {
    if (definition.role !== 'signal-add') continue
    const applicable = evaluate(definition.appliesWhen ?? {}, selections)
    if (applicable === false) continue
    if (Array.isArray(applicable)) return missingInput(applicable)
    if (!Object.hasOwn(selections, field)) return missingInput([field])
    const option = definition.options.find(({ value }) => value === selections[field])
    signals.push(...(option?.signals ?? []))
  }
  return [...new Set(signals)]
}

function signalName(instance, signal) {
  const name = signal.trim()
  return name.startsWith('=') ? name.slice(1) : instance + '_' + name
}

function indexPins({ pins }) {
  const index = new Map()
  for (const { pad, number, port, pin, functions } of pins) {
    for (const { signal, af, value, shareGroup } of functions ?? []) {
      if (!index.has(signal)) index.set(signal, [])
      index.get(signal).push({ pad, number, port, pin, af, value, ...(shareGroup && { shareGroup }) })
    }
  }
  return index
}

function filterByPackage(definitions, instance, pinIndex) {
  const pins = new Map()
  for (const [field, definition] of Object.entries(definitions)) {
    if (definition.role === 'signal-source' && definition.signals?.length) {
      const names = definition.signals.map((signal) => signalName(instance, signal))
      if (!names.every((name) => pinIndex.has(name))) {
        delete definitions[field]
        continue
      }
      for (const name of names) pins.set(name, pinIndex.get(name))
      continue
    }
    if (!definition.options?.some(({ signals }) => signals?.length)) continue

    const options = definition.options.filter(({ signals = [] }) => {
      const names = signals.map((signal) => signalName(instance, signal))
      if (!names.every((name) => pinIndex.has(name))) return false
      for (const name of names) pins.set(name, pinIndex.get(name))
      return true
    })
    const effective = { ...definition, options }
    if (!options.some(({ value }) => value === effective.templateInitial)) delete effective.templateInitial
    definitions[field] = effective
  }
  return Object.fromEntries(pins)
}

function listSignals(pinIndex, instance) {
  const prefix = `${instance}_`
  return [...new Set([...pinIndex.keys()]
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length)))].sort()
}

function decorateCandidates(candidates, instance, signal, evidence) {
  const short = signal.startsWith('=') ? signal.slice(1) : signal
  const keySignal = short.startsWith(instance + '_') ? short.slice(instance.length + 1) : short
  return candidates.map((candidate) => {
    const compact = {
      pad: candidate.pad,
      number: candidate.number,
      ...(candidate.af === undefined ? {} : { af: candidate.af }),
      ...(candidate.value === undefined ? {} : { value: candidate.value })
    }
    const refs = evidenceOf(evidence, `pins:${instance}:${keySignal}:${candidate.pad}:${candidate.af}`)
    return refs === undefined
      ? compact
      : { ...compact, evidence_refs: refs, evidence_status: 'mapped' }
  })
}

function listPins(pinIndex, request, definitions, selections, evidence) {
  const { signals, selectedPins, occupiedPins } = request
  if (signals !== undefined &&
      (!Array.isArray(signals) || signals.some((signal) => typeof signal !== 'string' || !/^=?[A-Z0-9_]+$/.test(signal)))) {
    return answer('invalid_input', null, { field: 'signals' })
  }
  let wanted
  if (signals !== undefined) wanted = signals
  else if (selections !== undefined && Object.keys(selections).length > 0) wanted = getSignals(definitions, selections)
  else {
    const derived = getSignals(definitions, selections ?? {})
    wanted = Array.isArray(derived)
      ? (derived.length > 0 ? derived : listSignals(pinIndex, request.instance))
      : derived
  }
  if (!Array.isArray(wanted)) return wanted
  const candidates = Object.fromEntries(wanted.map((signal) => [
    signal, decorateCandidates(pinIndex.get(signalName(request.instance, signal)) ?? [], request.instance, signal, evidence)
  ]))

  const emptySignals = wanted.filter((signal) => candidates[signal].length === 0)
  const data = { candidates, ...(emptySignals.length && { emptySignals }) }
  if (wanted.length > 0 && emptySignals.length === wanted.length) return answer('not_covered', data)
  if (selectedPins === undefined) return ok(data)
  if (!isRecord(selectedPins) ||
      (occupiedPins !== undefined && (!Array.isArray(occupiedPins) || occupiedPins.some((name) => typeof name !== 'string')))) {
    return answer('invalid_input', data, { field: !isRecord(selectedPins) ? 'selectedPins' : 'occupiedPins' })
  }
  const chosenPads = new Set()
  for (const [signal, selection] of Object.entries(selectedPins)) {
    if (!isRecord(selection) || !Object.hasOwn(candidates, signal) ||
        !candidates[signal].some(({ pad, af }) => pad === selection.pad && af === selection.af)) {
      return answer('invalid_value', data, { field: 'selectedPins.' + signal })
    }
    if (chosenPads.has(selection.pad) || occupiedPins?.includes(selection.pad)) {
      return answer('conflict', data, { field: 'selectedPins.' + signal, pad: selection.pad })
    }
    chosenPads.add(selection.pad)
  }
  const missing = wanted.filter((signal) => !Object.hasOwn(selectedPins, signal)).map((signal) => 'selectedPins.' + signal)
  if (occupiedPins === undefined) missing.push('occupiedPins')
  return ok({ ...data, selectionStatus: missing.length ? 'missing_input' : 'matches_project_inputs', ...(missing.length && { missing }) })
}

function getDma(readDevice, request) {
  let dma
  try {
    dma = readDevice('dma.json')
  } catch {
    return answer('not_covered', null, { field: 'dma' })
  }
  const { channels, requests } = dma
  const { direction, channel, occupiedChannels } = request
  const available = [...new Set((requests[request.instance] ?? []).map((item) => item.direction))]
  if (direction === undefined) return missingInput(['direction'])
  if (!available.includes(direction)) {
    return available.length ? answer('invalid_value', null, { field: 'direction', value: direction })
      : answer('not_covered', null, { field: 'direction' })
  }
  if (occupiedChannels !== undefined &&
      (!Array.isArray(occupiedChannels) || occupiedChannels.some((name) => typeof name !== 'string'))) {
    return answer('invalid_input', null, { field: 'occupiedChannels' })
  }
  const matching = (requests[request.instance] ?? []).filter((item) => item.direction === direction)
  const data = matching.map((item) => ({
    ...item,
    channels: channels.filter(({ name }) => item.channels.includes(name)).map((entry) => ({
      ...entry,
      ...(occupiedChannels && { occupied: occupiedChannels.includes(entry.name) })
    }))
  }))
  if (channel === undefined) return ok(data)
  if (!data.some((item) => item.channels.some(({ name }) => name === channel))) {
    return answer('invalid_value', data, { field: 'channel', value: channel })
  }
  if (!occupiedChannels) return answer('missing_input', data, { missing: ['occupiedChannels'] })
  return occupiedChannels.includes(channel) ? answer('conflict', data, { field: 'channel', value: channel }) : ok(data)
}

function getDmaDirections(readDevice, instance) {
  let dma
  try {
    dma = readDevice('dma.json')
  } catch {
    return []
  }
  return [...new Set((dma.requests[instance] ?? []).map((item) => item.direction))]
}

function clockConsumerId(clock, instanceName) {
  if (!clock || !Array.isArray(clock.nodes)) return null
  const ids = new Set(clock.nodes.map((node) => node.id))
  const candidates = [`${instanceName}_CLK`, `${instanceName.replace(/\d+$/, '')}_CLK`]
  return candidates.find((id) => ids.has(id)) ?? null
}

function clockPathFor(clock, instanceName) {
  return clock?.consumerPaths?.[instanceName] ??
    clock?.consumerPaths?.[instanceName.replace(/\d+$/, '')] ?? null
}

function clockFactor(clock, nodeId, values) {
  const node = clock?.nodes?.find((candidate) => candidate.id === nodeId)
  if (!node) return undefined
  if (node.fixedFactor !== undefined) return node.fixedFactor
  const option = optionOf(node, values?.[nodeId])
  return option?.factor
}

function clockFactors(clock, nodeId) {
  const node = clock?.nodes?.find((candidate) => candidate.id === nodeId)
  if (!node) return []
  if (node.fixedFactor !== undefined) return [node.fixedFactor]
  return [...new Set((node.options ?? []).map((option) => option.factor).filter((factor) => typeof factor === 'number' && factor > 0))]
}

function timDividerFor(clockPath) {
  if (clockPath?.includes('APB2_DIV')) return 'APB2_DIV'
  if (clockPath?.includes('APB1_DIV')) return 'APB1_DIV'
  return 'APB_DIV'
}

function isPclkConsumer(clockPath) {
  return Array.isArray(clockPath) &&
    (clockPath.includes('PCLK_CLK') || clockPath.includes('PCLK1_CLK') || clockPath.includes('PCLK2_CLK') ||
      clockPath.includes('APB_DIV') || clockPath.includes('APB1_DIV') || clockPath.includes('APB2_DIV'))
}

function missingClockInputs(result) {
  const missing = new Set()
  for (const issue of result?.issues ?? []) {
    const match = /^(?:missing_value|missing_factor|missing_node|missing_hz|control_unknown):(.+)$/.exec(issue)
    if (match) missing.add(match[1])
  }
  return [...missing]
}

function getMeasuredClockHz(clock, values, measured, clockPath, isTim, isAdc, isPclk) {
  if (measured.pclkHz === undefined) return { hz: null }
  const timerMode = isTim && clockPath?.map(id => clock.nodes.find(node => node.id === id))
    .find(node => node?.kind === 'mux' && node.options.some(option => option.source === 'TIM_DIV')
      && node.options.some(option => option.source === 'PCLK_CLK'))
  if (!isPclk && !timerMode) return { hz: null }
  if (!Number.isSafeInteger(measured.pclkHz) || measured.pclkHz <= 0) {
    return { error: { field: 'clock.measured.pclkHz', value: measured.pclkHz } }
  }
  if (isTim) {
    if (timerMode) {
      const option = optionOf(timerMode, values[timerMode.id])
      if (!option) return { missing: [timerMode.id] }
      if (option.source === 'PCLK_CLK') return { hz: measured.pclkHz, inputs: { pclkHz: measured.pclkHz } }
    }
    const ppre = measured.ppre ?? clockFactor(clock, timDividerFor(clockPath), values)
    if (ppre === undefined) return { missing: ['ppre'] }
    if (!Number.isSafeInteger(ppre) || ppre <= 0) return { error: { field: 'clock.measured.ppre', value: measured.ppre } }
    const allowed = clockFactors(clock, timDividerFor(clockPath))
    if (!allowed.includes(ppre)) return { error: { field: 'clock.measured.ppre', value: ppre } }
    return { hz: ppre === 1 ? measured.pclkHz : measured.pclkHz * 2, inputs: { pclkHz: measured.pclkHz, ppre } }
  }
  if (isAdc) {
    const adcDiv = measured.adcDiv ?? clockFactor(clock, 'ADC_DIV', values)
    if (adcDiv === undefined) return { missing: ['adcDiv'] }
    if (typeof adcDiv !== 'number' || !Number.isFinite(adcDiv) || adcDiv <= 0) {
      return { error: { field: 'clock.measured.adcDiv', value: measured.adcDiv } }
    }
    if (!clockFactors(clock, 'ADC_DIV').includes(adcDiv)) {
      return { error: { field: 'clock.measured.adcDiv', value: adcDiv } }
    }
    return { hz: measured.pclkHz / adcDiv, inputs: { pclkHz: measured.pclkHz, adcDiv } }
  }
  return { hz: measured.pclkHz, inputs: { pclkHz: measured.pclkHz } }
}

function getRccFromClock(base, clock, clockRequest, instanceName, isTim, isAdc, requireFrequency) {
  if (!clock || clock.format !== 'mcu-clock-tree/1') return answer('not_covered', base, { field: 'clock' })
  const values = isRecord(clockRequest.values) ? clockRequest.values : {}
  const measured = isRecord(clockRequest.measured) ? clockRequest.measured : {}
  const valueIssues = validateClockValues(clock, { format: 'mcu-clock-config/1', values })
  if (valueIssues.length > 0) {
    const allowedValues = {}
    const optionIds = {}
    for (const node of clock.nodes) {
      if (!valueIssues.includes(`invalid_value:${node.id}`) || !node.options?.length) continue
      optionIds[node.id] = node.options.map((option) => option.value)
      const factors = [...new Set(node.options.map((option) => option.factor))]
      allowedValues[node.id] = node.kind === 'divider' || node.kind === 'multiplier'
        ? factors.filter((factor) => typeof factor === 'number' && optionOf(node, factor))
        : optionIds[node.id]
    }
    return answer('invalid_value', base, { field: 'clock.values', issues: valueIssues, allowedValues, optionIds })
  }

  const nodeId = clockConsumerId(clock, instanceName)
  if (nodeId === null) return answer('not_covered', base, { field: 'clock' })
  const results = resolveClock(clock, values)
  const result = results[nodeId]
  const active = activePath(clock, values, nodeId)
  const data = {
    ...base,
    frequencySource: 'unknown',
    ...(active && { activePath: active }),
    ...(result && { valid: result.valid }),
    ...(result?.issues?.length && { issues: result.issues }),
    ...(result?.sourceConflict && { sourceConflict: result.sourceConflict })
  }
  const measuredResult = getMeasuredClockHz(clock, values, measured, base.clockPath, isTim, isAdc, isPclkConsumer(active ?? base.clockPath))
  if (measuredResult.error) return answer('invalid_value', data, measuredResult.error)
  if (measuredResult.missing) return answer('missing_input', data, { missing: measuredResult.missing })

  const derivedHz = result?.known ? result.hz : null
  const measuredHz = measuredResult.hz
  if (measuredHz !== null) {
    data.frequencySource = 'request'
    data.frequencyHz = measuredHz
    if (measuredResult.inputs) data.inputs = measuredResult.inputs
    if (derivedHz !== null && derivedHz !== measuredHz) {
      data.frequencyMismatch = { derivedHz, requestHz: measuredHz }
    }
  } else if (derivedHz !== null) {
    data.frequencySource = 'clock.values'
    data.frequencyHz = derivedHz
  } else if (requireFrequency) {
    const missing = missingClockInputs(result)
    return answer('missing_input', data, { missing: missing.length > 0 ? missing : ['clock'] })
  }

  if (data.frequencyHz !== undefined && result?.valid === false) {
    return answer('invalid_value', data, { field: 'clock', issues: result.issues })
  }
  return ok(data)
}

function getRcc(instance, request, clock, instanceName, evidence, options = {}) {
  const { pclkHz, ppre, adcDiv, includeFrequency } = request
  if (includeFrequency !== undefined && typeof includeFrequency !== 'boolean') {
    return answer('invalid_input', null, { field: 'includeFrequency' })
  }
  const clockPath = clockPathFor(clock, instanceName)
  const baseRcc = { ...(instance.rcc ?? {}), ...(clockPath && { clockPath }) }
  const isTim = baseRcc.source === 'TIM_PCLK' ||
    clockPath?.includes('TIM_DIV') === true || clockPath?.includes('TIM_PCLK_CLK') === true
  const isAdc = baseRcc.divider === 'ADC_CLK_DIV' || clockPath?.includes('ADC_DIV') === true
  const refs = {}
  const evidenceStatus = {}
  for (const field of ['gate', ...(isAdc ? ['divider'] : []), ...(isTim ? ['multiplier'] : [])]) {
    const locators = evidenceOf(evidence, `rcc:${instanceName}:${field}`)
    evidenceStatus[field] = locators === undefined || locators.length === 0 ? 'missing' : 'mapped'
    if (evidenceStatus[field] === 'mapped') refs[field] = locators
  }
  const base = { ...baseRcc, evidence_status: evidenceStatus, ...(Object.keys(refs).length > 0 && { evidence_refs: refs }) }

  const clockRequest = request.clock === undefined ? null : request.clock
  if (clockRequest !== null && !isRecord(clockRequest)) {
    return answer('invalid_input', null, { field: 'clock' })
  }
  if (clockRequest !== null) {
    if (clockRequest.values !== undefined && !isRecord(clockRequest.values)) {
      return answer('invalid_input', base, { field: 'clock.values' })
    }
    if (clockRequest.measured !== undefined && !isRecord(clockRequest.measured)) {
      return answer('invalid_input', base, { field: 'clock.measured' })
    }
    for (const field of ['pclkHz', 'ppre', 'adcDiv', 'clockValues']) {
      if (clockRequest[field] !== undefined) return answer('invalid_input', base, { field: `clock.${field}` })
    }
  }
  for (const field of ['pclkHz', 'ppre', 'adcDiv', 'clockValues']) {
    if (request[field] !== undefined) return answer('invalid_input', base, { field })
  }
  const newClockRequest = clockRequest !== null &&
    (clockRequest.values !== undefined || clockRequest.measured !== undefined)
  if (newClockRequest) {
    return getRccFromClock(base, clock, clockRequest, instanceName, isTim, isAdc, options.requireFrequency === true || newClockRequest)
  }
  if (options.requireFrequency === true || includeFrequency === true) {
    return answer('missing_input', base, { missing: ['clock'] })
  }
  return ok({ ...base, frequencySource: 'unknown' })
}

function getVectors(readDevice, name) {
  let data
  try {
    data = readDevice('nvic.json')
  } catch {
    return answer('not_covered', null, { field: 'nvic' })
  }
  const { vectors } = data
  const matches = Object.entries(vectors).flatMap(([key, vector]) => vector.instances.includes(name) ? [{ name: key, ...vector }] : [])
  return matches.length ? ok(matches) : answer('not_covered', null)
}

function getPin(readDevice, pad) {
  let data
  try {
    data = readDevice('pins.json')
  } catch {
    return answer('not_covered', null, { field: 'pins' })
  }
  const row = (data.pins ?? []).find((pin) => pin.pad === pad)
  if (row === undefined) return answer('not_covered', null, { field: 'pad' })
  const functions = (row.functions ?? []).map(({ signal, af, value }) => ({
    signal,
    ...(af === undefined ? {} : { af }),
    ...(value === undefined ? {} : { value })
  }))
  return ok({ pad: row.pad, number: row.number, functions })
}

function getGuide(packPath, entry, manifest) {
  const relative = entry.guide ?? manifest.ipGuides?.[entry.ipType]
  if (typeof relative !== 'string' || relative === '') return answer('not_covered', null, { field: 'guide' })
  if (!relative.startsWith('ips/') || relative.includes('\\')
    || relative.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    return answer('not_covered', null, { field: 'guide' })
  }
  return fs.existsSync(path.join(packPath, relative))
    ? ok({ path: relative })
    : answer('not_covered', null, { field: 'guide' })
}

function evaluateParameters(definitions, selections) {
  return Object.fromEntries(Object.entries(definitions).map(([field, definition]) => [
    field, describe(definition, selections)
  ]))
}

function verifyCoverage(packPath, entry, device, instance) {
  const file = path.join(packPath, 'coverage.json')
  if (!fs.existsSync(file)) return { status: 'not_covered', gaps: ['coverage.json is missing'] }
  const coverage = readJson(file)
  const item = (coverage.items ?? []).find((entryItem) => entryItem.ipType === entry.ipType
    && (!entryItem.instances || (entryItem.instances.includes(instance) && entryItem.parts.includes(device))))
  if (item === undefined) return { status: 'not_covered', gaps: [`${entry.ipType} is not listed in coverage.json`] }
  if (Array.isArray(item.parts) && !item.parts.includes(device)) {
    return { status: 'not_covered', gaps: [`${entry.ipType} is not covered for ${device}`] }
  }
  const gaps = Array.isArray(item.gaps) ? item.gaps : []
  return gaps.length ? { status: 'gap', gaps } : { status: 'pass' }
}

function verifyBuild(build) {
  if (!isRecord(build)) return { id: 'build', status: 'incomplete', missing: ['build'] }
  const missing = []
  if (typeof build.command !== 'string' || build.command.trim() === '') missing.push('build.command')
  if (!Number.isSafeInteger(build.exitCode)) missing.push('build.exitCode')
  if (typeof build.artifact !== 'string' || build.artifact.trim() === '') missing.push('build.artifact')
  for (const field of ['artifactSha256', 'sourceManifestSha256']) {
    if (typeof build[field] !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(build[field])) {
      missing.push(`build.${field}`)
    }
  }
  if (missing.length) return { id: 'build', status: 'incomplete', missing }
  return build.exitCode === 0
    ? { id: 'build', status: 'pass', evidence: { artifactSha256: build.artifactSha256, sourceManifestSha256: build.sourceManifestSha256 } }
    : { id: 'build', status: 'failed' }
}

function verifyRequest(packPath, readDevice, request, instances, clock, evidence) {
  const names = Array.isArray(request.instances) ? request.instances : [request.instance]
  if (!Array.isArray(names) || names.length === 0 ||
      names.some((name) => typeof name !== 'string' || name.trim() === '')) {
    return answer('invalid_input', null, { field: 'instances' })
  }
  const checks = [{ id: 'binding', status: 'pass' }]
  const missing = new Set()
  const gaps = new Set()
  const statuses = []
  const rccByInstance = {}
  const addStatus = (status) => {
    if (status !== undefined && status !== 'ok' && status !== 'pass') statuses.push(status)
  }
  const addMissing = (items) => {
    for (const item of items ?? []) missing.add(item)
  }
  const selectionsByInstance = isRecord(request.selectionsByInstance) ? request.selectionsByInstance : {}
  const selectedPinsByInstance = isRecord(request.selectedPinsByInstance) ? request.selectedPinsByInstance : {}
  const occupiedPinsByInstance = isRecord(request.occupiedPinsByInstance) ? request.occupiedPinsByInstance : {}
  const dmaByInstance = isRecord(request.dmaByInstance) ? request.dmaByInstance : {}
  const pinOwners = new Map()
  const pinConflicts = []
  const dmaOwners = new Map()
  const dmaConflicts = []
  const dmaRequestFor = (name) => {
    if (isRecord(dmaByInstance[name])) return { ...dmaByInstance[name], instance: name }
    if (isRecord(request.dma)) return { ...request.dma, instance: name }
    if (request.direction !== undefined || request.channel !== undefined || request.occupiedChannels !== undefined) {
      return {
        instance: name,
        direction: request.direction,
        channel: request.channel,
        occupiedChannels: request.occupiedChannels,
      }
    }
    return undefined
  }
  const recordPins = (name, selectedPins) => {
    if (!isRecord(selectedPins)) return
    for (const [signal, selection] of Object.entries(selectedPins)) {
      if (!isRecord(selection) || typeof selection.pad !== 'string') continue
      const owner = pinOwners.get(selection.pad)
      if (owner === undefined) {
        pinOwners.set(selection.pad, { instance: name, signal })
      } else if (owner.instance !== name) {
        pinConflicts.push({ pad: selection.pad, instances: [owner.instance, name], signals: [owner.signal, signal] })
      }
    }
  }
  for (const name of names) {
    const dmaRequest = dmaRequestFor(name)
    if (dmaRequest !== undefined && typeof dmaRequest.channel === 'string' && dmaRequest.channel !== '') {
      const owner = dmaOwners.get(dmaRequest.channel)
      if (owner === undefined) {
        dmaOwners.set(dmaRequest.channel, name)
      } else if (owner !== name) {
        dmaConflicts.push({ channel: dmaRequest.channel, instances: [owner, name] })
      }
    }
  }
  const pinIndex = indexPins(readDevice('pins.json', { pins: [] }))

  for (const name of names) {
    const entry = instances[name]
    if (entry === undefined) {
      checks.push({ instance: name, id: 'instance', status: 'not_covered' })
      gaps.add(`instance ${name} is not covered`)
      addStatus('not_covered')
      continue
    }
    const selections = {
      ...(isRecord(request.selections) ? request.selections : {}),
      ...(isRecord(selectionsByInstance[name]) ? selectionsByInstance[name] : {}),
    }
    const parameterPath = path.join(packPath, 'ips', entry.ipType, 'parameters.json')
    if (!fs.existsSync(parameterPath)) {
      checks.push({ instance: name, id: 'parameters', status: 'not_covered' })
      gaps.add(`${entry.ipType} parameters are not covered`)
      addStatus('not_covered')
      continue
    }
    const catalog = readJson(parameterPath)
    let profile = catalog.profiles?.[entry.profile]
    if (profile && typeof profile === 'object' && profile.path) {
      profile = readJson(path.join(path.dirname(parameterPath), profile.path))
    }
    if (!profile) {
      checks.push({ instance: name, id: 'parameters', status: 'not_covered' })
      gaps.add(`${entry.ipType} profile ${entry.profile} is not covered`)
      addStatus('not_covered')
      continue
    }
    const definitions = { ...flattenParameterModules(profile), ...entry.parameterOverrides }
    for (const key of entry.removedParameters ?? []) delete definitions[key]

    const selectionError = checkSelections(definitions, selections)
    if (selectionError) {
      checks.push({
        instance: name, id: 'parameters', status: selectionError.status,
        ...(selectionError.missing ? { missing: selectionError.missing } : {}),
        ...(selectionError.field ? { field: selectionError.field } : {}),
      })
      addMissing(selectionError.missing)
      addStatus(selectionError.status)
    } else {
      checks.push({ instance: name, id: 'parameters', status: 'pass' })
    }

    const instanceSelectedPins = Object.hasOwn(selectedPinsByInstance, name)
      ? selectedPinsByInstance[name]
      : request.selectedPins
    const instanceOccupiedPins = Object.hasOwn(occupiedPinsByInstance, name)
      ? occupiedPinsByInstance[name]
      : request.occupiedPins
    const pinResult = listPins(pinIndex, {
      ...request, instance: name, selections, selectedPins: instanceSelectedPins, occupiedPins: instanceOccupiedPins,
    }, definitions, selections, evidence)
    let pinStatus = pinResult.status
    const pinMissing = pinResult.missing ?? pinResult.data?.missing
    if (pinStatus === 'ok' && pinResult.data?.selectionStatus === 'missing_input') pinStatus = 'missing_input'
    checks.push({
      instance: name, id: 'pins', status: pinStatus === 'ok' ? 'pass' : pinStatus,
      ...(pinMissing ? { missing: pinMissing } : {}),
    })
    addMissing(pinMissing)
    addStatus(pinStatus)
    if (pinResult.status === 'ok') recordPins(name, instanceSelectedPins)

    const nvic = getVectors(readDevice, name)
    checks.push({ instance: name, id: 'nvic', status: nvic.status === 'ok' ? 'pass' : nvic.status })
    addStatus(nvic.status)

    const dmaRequest = dmaRequestFor(name)
    if (dmaRequest !== undefined) {
      const otherChannels = [...dmaOwners.entries()]
        .filter(([channel, owner]) => owner !== name && channel !== dmaRequest.channel)
        .map(([channel]) => channel)
      const checkedDma = Array.isArray(dmaRequest.occupiedChannels) && otherChannels.length > 0
        ? { ...dmaRequest, occupiedChannels: [...new Set([...dmaRequest.occupiedChannels, ...otherChannels])] }
        : dmaRequest
      const dma = getDma(readDevice, checkedDma)
      checks.push({
        instance: name, id: 'dma', status: dma.status === 'ok' ? 'pass' : dma.status,
        ...(dma.missing ? { missing: dma.missing } : {}),
      })
      addMissing(dma.missing)
      addStatus(dma.status)
    }

    const rcc = getRcc(entry, {
      ...request,
      includeFrequency: true,
    }, clock, name, evidence, { requireFrequency: true })
    rccByInstance[name] = rcc.data
    checks.push({
      instance: name, id: 'rcc', status: rcc.status === 'ok' ? 'pass' : rcc.status,
      ...(rcc.missing ? { missing: rcc.missing } : {}),
    })
    addMissing(rcc.missing)
    addStatus(rcc.status)

    const coverage = verifyCoverage(packPath, entry, request.device, name)
    checks.push({ instance: name, id: 'coverage', status: coverage.status })
    for (const gap of coverage.gaps ?? []) gaps.add(`${name}: ${gap}`)
    if (coverage.status !== 'pass') addStatus(coverage.status === 'not_covered' ? 'not_covered' : 'incomplete')
  }

  if (pinConflicts.length > 0) {
    checks.push({ id: 'pins.cross-instance', status: 'conflict', conflicts: pinConflicts })
    addStatus('conflict')
  }
  if (dmaConflicts.length > 0) {
    checks.push({ id: 'dma.cross-instance', status: 'conflict', conflicts: dmaConflicts })
    addStatus('conflict')
  }

  const build = verifyBuild(request.build)
  checks.push(build)
  addMissing(build.missing)
  if (build.status !== 'pass') addStatus('incomplete')

  const priority = ['conflict', 'missing_input', 'invalid_input', 'invalid_value', 'unsupported', 'not_covered', 'incomplete']
  const status = priority.find((candidate) => statuses.includes(candidate)) ?? 'ok'
  return answer(status, { checks, missing: [...missing], gaps: [...gaps], resources: { rcc: rccByInstance } })
}

function resolveInstance(packPath, readDevice, request, entry, definitions, selections, pinIndex, pins, clock, hints, evidence, manifest) {
  const { instance, selectedPins, occupiedPins, occupiedChannels } = request
  if (selectedPins !== undefined && !isRecord(selectedPins)) {
    return answer('invalid_input', null, { field: 'selectedPins' })
  }
  if (occupiedPins !== undefined && (!Array.isArray(occupiedPins) || occupiedPins.some((name) => typeof name !== 'string'))) {
    return answer('invalid_input', null, { field: 'occupiedPins' })
  }

  const data = {
    instance,
    ipType: entry.ipType,
    profile: entry.profile,
    package: readDevice('info.json').package,
    parameters: definitions,
    ...(hints.length && { hints }),
    resources: {
      pins: Object.fromEntries(Object.entries(pins).map(([signal, candidates]) => [
        signal, decorateCandidates(candidates, instance, signal, evidence)
      ])),
      nvic: getVectors(readDevice, instance),
      dma: Object.fromEntries(getDmaDirections(readDevice, instance).map((direction) => [
        direction, getDma(readDevice, { instance, direction, occupiedChannels })
      ])),
      rcc: getRcc(entry, request, clock, instance, evidence),
      guide: getGuide(packPath, entry, manifest)
    }
  }
  if (request.selections !== undefined || selectedPins !== undefined) {
    data.evaluation = {
      parameters: evaluateParameters(definitions, selections),
      pins: listPins(pinIndex, { instance, selectedPins, occupiedPins }, definitions, selections, evidence)
    }
  }
  return ok(data)
}

function peripheralConfig(ipPath, readDevice, request, evidence) {
  const { action, instance, field } = request
  const configPath = path.join(ipPath, 'peripheral-config.json')
  if (!fs.existsSync(configPath)) return answer('not_covered', null, { field: 'instance' })
  const config = readJson(configPath)
  if (!config.instances.some(({ names }) => names.includes(instance))) {
    return answer('not_covered', null, { field: 'instance' })
  }

  const responses = { instance, configId: config.id }
  const appliesTo = (item) => item.appliesTo === undefined || item.appliesTo.includes(instance)
  if (action === 'peripheral_fields') {
    if (field === undefined) return missingInput(['field'])
    if (typeof field !== 'string' || field.trim() === '') return answer('invalid_input', null, { field: 'field' })
    const fieldsPath = path.join(ipPath, 'peripheral-fields.json')
    const fields = fs.existsSync(fieldsPath) ? readJson(fieldsPath) : []
    const matches = fields.filter((item) => appliesTo(item) && (item.name === field || item.sdkPath === field))
    if (matches.length > 1) return answer('invalid_input', null, { field: 'field', reason: 'ambiguous_field_use_sdkPath' })
    const entry = matches[0]
    const refs = entry && evidenceOf(evidence, `peripheral-field.${entry.sdkPath}`)
    if (!refs) return answer('not_covered', { ...responses, field, gap: 'No verified SDK field projection in this package.' })
    const { rangeFromConfig, appliesTo: _appliesTo, ...projection } = entry
    if (rangeFromConfig === true) {
      const mode = projection.modes?.[0]
      const scopedRanges = config.parameters.filter((parameter) => parameter.sdkPath === projection.sdkPath
        && appliesTo(parameter) && parameter.modes?.includes(mode) && parameter.range)
      if (projection.modes?.length !== 1 || !config.modes.some((item) => item.name === mode && appliesTo(item))
        || scopedRanges.length !== 1) {
        return answer('not_covered', { ...responses, field, gap: 'No unambiguous operating range for this instance and mode.' })
      }
      projection.range = scopedRanges[0].range
    }
    return ok({ ...responses, ...projection, evidence_refs: refs, evidence_status: 'mapped' })
  }
  const pins = indexPins(readDevice('pins.json', { pins: [] }))
  const modes = config.modes.filter(appliesTo).map(({ appliesTo: _appliesTo, signals = [], ...mode }) => ({
    ...mode,
    signals: signals.filter((signal) => pins.has(signalName(instance, signal)))
  }))
  const modeNames = new Set(modes.map(({ name }) => name))
  const parameters = config.parameters.filter(appliesTo).flatMap(({ appliesTo: _appliesTo, modes: allowed, ...parameter }) => {
    if (allowed === undefined) return [parameter]
    const supported = allowed.filter((name) => modeNames.has(name))
    return supported.length > 0 ? [{ ...parameter, modes: supported }] : []
  })
  const constraints = config.constraints.filter(appliesTo).map(({ appliesTo: _appliesTo, ...constraint }) => {
    const refs = evidenceOf(evidence, `peripheral-config.${config.kind}.${constraint.id}`)
    return { ...constraint, verified: constraint.verified && refs !== undefined,
      ...(refs ? { evidence_refs: refs, evidence_status: 'mapped' } : { evidence_status: 'missing' }) }
  })
  return ok({ ...responses, kind: config.kind, modes, parameters, constraints, coverage: config.coverage })
}

function queryMiddleware(packPath, instances, { action, instance, selections }) {
  if ((action !== 'guide' && action !== 'parameters') || !/^[A-Za-z0-9_-]+$/.test(instance)) {
    return answer('not_covered', null, { field: 'instance' })
  }
  const coveragePath = path.join(packPath, 'coverage.json')
  const catalog = fs.existsSync(coveragePath) ? readJson(coveragePath).middleware ?? {} : {}
  const entry = Object.hasOwn(catalog, instance) ? catalog[instance] : undefined
  if (!entry || (entry.requiresInstance !== undefined && !Object.hasOwn(instances, entry.requiresInstance))) {
    return answer('not_covered', null, { field: 'instance' })
  }
  const directory = `middleware/${instance}`
  if (action === 'guide') {
    const relative = `${directory}/README.md`
    return fs.existsSync(path.join(packPath, relative))
      ? ok({ path: relative })
      : answer('not_covered', null, { field: 'guide' })
  }
  if (!isRecord(selections)) return answer('invalid_input', null, { field: 'selections' })
  const file = path.join(packPath, directory, 'parameters.json')
  if (!fs.existsSync(file)) return answer('not_covered', null, { field: 'parameters' })
  const definition = readJson(file)
  const parameters = flattenParameterModules(definition)
  const invalid = checkSelections(parameters, selections)
  if (invalid) return invalid
  const hints = collectHints(definition)
  return ok({
    kind: 'middleware',
    parameters: Object.keys(selections).length ? evaluateParameters(parameters, selections) : parameters,
    ...(hints.length && { hints })
  })
}

const calculators = new Map([
  ['tim.pwm', pwm],
  ['tim.dead_time', deadTime],
  ['adc.conversion_time', adcConversion]
])

function calculationProfiles(packPath) {
  const file = path.join(packPath, 'calculations.json')
  return fs.existsSync(file) ? readJson(file) : []
}

function calculate(packPath, request, evidence) {
  const { calculation, instance, inputs } = request
  if (calculation === undefined) return missingInput(['calculation'])
  const run = calculators.get(calculation)
  if (!run) return answer('not_covered', null, { field: 'calculation' })
  if (!isRecord(inputs)) return missingInput(['inputs'])
  const profiles = calculationProfiles(packPath).filter((profile) =>
    profile.id === calculation && profile.instance === instance)
  if (inputs.mode === undefined && profiles.length > 1) {
    return answer('missing_input', null, { missing: ['mode'], allowedModes: profiles.map(({ mode }) => mode) })
  }
  const profile = profiles.find((candidate) => inputs?.mode === undefined || inputs.mode === candidate.mode)
  if (!profile) return answer('not_covered', null, { field: 'instance/mode', allowedModes: profiles.map(({ mode }) => mode) })
  if (inputs.clockHz === undefined) return missingInput(['clockHz'])
  if (typeof inputs.clockHz !== 'number' || !Number.isFinite(inputs.clockHz) || inputs.clockHz < 1 || inputs.clockHz > Number.MAX_SAFE_INTEGER) {
    return answer('invalid_value', null, { field: 'clockHz' })
  }
  const result = run(inputs, profile.limits)
  if (result.status !== 'ok') return answer(result.status, null, result.details)
  const refs = evidenceOf(evidence, `calculation.${calculation}`)
  return ok({
    calculation, instance, mode: profile.mode, inputs,
    ...result.data,
    evidence_status: refs ? 'mapped' : 'missing',
    ...(refs && { evidence_refs: refs })
  })
}

function dispatch(packPath, readDevice, request, manifest) {
  const { action, instance, selections = {} } = request
  if (action === 'info') return ok(readDevice('info.json'))
  const { instances } = readDevice('ips.json')
  const clockPath = path.join(packPath, 'clock.json')
  const clock = fs.existsSync(clockPath) ? readJson(clockPath) : null
  if (action === 'instances') return ok(instances)
  if (action === 'coverage') {
    const coveragePath = path.join(packPath, 'coverage.json')
    if (!fs.existsSync(coveragePath)) return answer('not_covered', null, { field: 'coverage' })
    const calculations = calculationProfiles(packPath)
      .filter(({ instance }) => Object.hasOwn(instances, instance))
      .map(({ id, instance, mode }) => ({ id, instance, mode }))
    return ok({ ...readJson(coveragePath), ...(calculations.length && { calculations }) })
  }
  if (action === 'verify') return verifyRequest(packPath, readDevice, request, instances, clock, readEvidence(packPath))
  if (action === 'nvic' && request.channel !== undefined) return getVectors(readDevice, request.channel)
  if (action === 'pin') {
    if (typeof request.pad !== 'string' || request.pad.trim() === '') return missingInput(['pad'])
    return getPin(readDevice, request.pad.trim().toUpperCase())
  }
  if (typeof instance !== 'string') return missingInput(['instance'])
  if (action === 'calculate') {
    if (!Object.hasOwn(instances, instance)) return answer('not_covered', null, { field: 'instance' })
    return calculate(packPath, request, readEvidence(packPath))
  }
  if (!Object.hasOwn(instances, instance)) {
    if (action === 'rcc' && clockConsumerId(clock, instance) !== null) {
      return getRcc({ rcc: {} }, request, clock, instance, readEvidence(packPath))
    }
    return queryMiddleware(packPath, instances, { action, instance, selections })
  }
  const entry = instances[instance]
  const evidence = readEvidence(packPath)
  if (action === 'peripheral_config' || action === 'peripheral_fields') {
    return peripheralConfig(path.join(packPath, 'ips', entry.ipType), readDevice, request, evidence)
  }
  if (action === 'nvic') return getVectors(readDevice, instance)
  if (action === 'dma') return getDma(readDevice, request)
  if (action === 'rcc') return getRcc(entry, request, clock, instance, evidence)
  if (action === 'guide') return getGuide(packPath, entry, manifest)
  if (!['pins', 'parameters', 'resolve'].includes(action)) return answer('invalid_input', null, { field: 'action' })

  if (!isRecord(selections)) return answer('invalid_input', null, { field: 'selections' })
  const parameterPath = path.join(packPath, 'ips', entry.ipType, 'parameters.json')
  if (!fs.existsSync(parameterPath)) return answer('not_covered', null, { field: 'ipType' })
  const catalog = readJson(parameterPath)
  let profile = catalog.profiles?.[entry.profile]
  if (profile && typeof profile === 'object' && profile.path) {
    profile = readJson(path.join(path.dirname(parameterPath), profile.path))
  }
  if (!profile) return answer('not_covered', null, { field: 'profile' })
  const definitions = { ...flattenParameterModules(profile), ...entry.parameterOverrides }
  for (const key of entry.removedParameters ?? []) delete definitions[key]
  const hints = collectHints(profile)
  const pinData = readDevice('pins.json', null)
  if (action === 'pins' && !pinData?.pins?.length) return answer('not_covered', null, { field: 'pins' })
  const pinIndex = indexPins(pinData ?? { pins: [] })
  const pins = filterByPackage(definitions, instance, pinIndex)
  const invalid = checkSelections(definitions, selections)
  if (invalid) return invalid

  if (action === 'resolve') return resolveInstance(packPath, readDevice, request, entry, definitions, selections, pinIndex, pins, clock, hints, evidence, manifest)
  if (action === 'pins') return listPins(pinIndex, request, definitions, selections, evidence)
  const parameters = Object.keys(selections).length ? evaluateParameters(definitions, selections) : definitions
  return ok({ profile: entry.profile, parameters, ...(hints.length && { hints }) })
}

function query(packPath, request) {
  if (!isRecord(request)) return answer('invalid_input', null)
  const manifest = readJson(path.join(packPath, 'manifest.json'))
  const context = { packageId: manifest.id, packageVersion: manifest.version, device: request.device }
  if (manifest.format !== 'mcu-template-pack-sample/1') return { ...context, ...answer('unsupported_format', null) }
  if (request.packageId !== undefined && request.packageId !== manifest.id) {
    return { ...context, ...answer('binding_mismatch', null, { field: 'packageId' }) }
  }
  if (request.packageVersion !== manifest.version) {
    return { ...context, ...answer('binding_mismatch', null, { field: 'packageVersion' }) }
  }
  if (typeof request.device !== 'string' || !/^[A-Za-z0-9_-]+$/.test(request.device)) {
    return { ...context, ...answer('invalid_input', null, { field: 'device' }) }
  }
  if (!manifest.devices.includes(request.device)) return { ...context, ...answer('not_covered', null, { field: 'device' }) }

  const readDevice = (file, fallback) => {
    const devicePath = path.join(packPath, 'devices', request.device, file)
    return fallback !== undefined && !fs.existsSync(devicePath) ? fallback : readJson(devicePath)
  }
  const { package: packageName } = readDevice('info.json')
  const target = { ...context, package: packageName }
  if (request.package !== undefined && request.package !== packageName) {
    return { ...target, ...answer('binding_mismatch', null, { field: 'package' }) }
  }
  return { ...target, ...dispatch(packPath, readDevice, request, manifest) }
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2)
    const inline = args[0] === '--request'
    const target = args[inline ? 2 : 0]
    if ((inline && args.length < 2) || args.length > (inline ? 3 : 1)) {
      throw new Error('Usage: node query.cjs [--request <json>] [package-root]')
    }
    const bundled = path.join(__dirname, 'references', 'knowledge')
    if (!target && !fs.existsSync(bundled)) {
      throw new Error('Usage: node query.cjs <package-root> or --request <json> <package-root>')
    }
    const packPath = target ? path.resolve(target) : bundled
    const request = inline ? args[1] : fs.readFileSync(0, 'utf8')
    const input = JSON.parse(request.replace(/^\uFEFF/, ''))
    console.log(JSON.stringify(query(packPath, input), null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { query }

