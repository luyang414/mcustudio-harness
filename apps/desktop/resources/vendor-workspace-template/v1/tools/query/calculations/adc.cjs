'use strict'

function adcConversion(inputs, { resolutions, samples }) {
  const { clockHz, resolutionBits, sampleCycles, minSampleTimeNs } = inputs
  const invalid = (field, allowedValues) => ({ status: 'invalid_value', details: { field, allowedValues } })
  const missing = (field) => ({ status: 'missing_input', details: { missing: [field] } })
  if (resolutionBits === undefined) return missing('resolutionBits')
  const resolution = resolutions.find(({ bits }) => bits === resolutionBits)
  if (!resolution) return invalid('resolutionBits', resolutions.map(({ bits }) => bits))
  const timeFor = (cycles) => cycles * 1e9 / clockHz
  let sample
  if (minSampleTimeNs !== undefined) {
    if (sampleCycles !== undefined || !Number.isFinite(minSampleTimeNs) || minSampleTimeNs < 0) {
      return invalid('minSampleTimeNs')
    }
    sample = samples.find(({ cycles }) => timeFor(cycles) >= minSampleTimeNs)
    if (!sample) return {
      status: 'unattainable',
      details: { field: 'minSampleTimeNs', limits: { maxSampleTimeNs: timeFor(samples[samples.length - 1].cycles) } }
    }
  } else {
    if (sampleCycles === undefined) return missing('sampleCycles')
    sample = samples.find(({ cycles }) => cycles === sampleCycles)
    if (!sample) return invalid('sampleCycles', samples.map(({ cycles }) => cycles))
  }
  const sampleTimeNs = timeFor(sample.cycles)
  const totalCycles = sample.cycles + resolution.cycles
  return {
    status: 'ok',
    data: {
      configuration: { resolutionBits, sampleCycles: sample.cycles, samplingTime: sample.sdk },
      actual: {
        sampleTimeNs,
        processingTimeNs: timeFor(resolution.cycles),
        conversionTimeNs: timeFor(totalCycles),
        theoreticalMaxConversionsPerSecond: clockHz / totalCycles
      },
      error: minSampleTimeNs === undefined ? {} : { sampleTimeNs: sampleTimeNs - minSampleTimeNs }
    }
  }
}

module.exports = { adcConversion }
