'use strict'

const isNumberIn = (value, min, max) => Number.isFinite(value) && value >= min && value <= max
const isIntegerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const timInvalid = (field, allowedValues) => ({
  status: 'invalid_value',
  details: { field, ...(allowedValues && { allowedValues }) }
})
const timMissing = (field) => ({ status: 'missing_input', details: { missing: [field] } })
const timUnattainable = (field, limits) => ({ status: 'unattainable', details: { field, limits } })

function pwmTiming(clockHz, targetHz, pscMin, pscMax, arrMin, arrMax) {
  let best
  for (let psc = pscMin; psc <= pscMax; psc++) {
    const counterHz = clockHz / (psc + 1)
    const idealTicks = counterHz / targetHz
    for (const ticks of [Math.floor(idealTicks), Math.ceil(idealTicks)]) {
      const arr = Math.max(arrMin, Math.min(arrMax, ticks - 1))
      const error = Math.abs(counterHz / (arr + 1) - targetHz)
      if (!best || error < best.error || (error === best.error && arr > best.arr)) {
        best = { psc, arr, error }
      }
    }
    if (best.error === 0) break
  }
  return best
}

function pwm(inputs, limits) {
  const { clockHz, targetHz, counterHz, dutyPercent, ccr: initialCcr } = inputs
  const { pscMax, arrMin, arrMax, ccrMax } = limits
  let { psc, arr } = inputs
  if (psc !== undefined && !isIntegerIn(psc, 0, pscMax)) return timInvalid('psc')
  if (dutyPercent !== undefined && !isNumberIn(dutyPercent, 0, 100)) return timInvalid('dutyPercent')
  if (initialCcr !== undefined && !isIntegerIn(initialCcr, 0, ccrMax)) return timInvalid('ccr')
  if (dutyPercent !== undefined && initialCcr !== undefined) return timInvalid('dutyPercent/ccr')
  if (counterHz !== undefined) {
    if (psc !== undefined || !isNumberIn(counterHz, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)) return timInvalid('counterHz')
    const divisor = Math.round(clockHz / counterHz)
    if (divisor < 1 || divisor > pscMax + 1 || clockHz / divisor !== counterHz) {
      return timUnattainable('counterHz', { minCounterHz: clockHz / (pscMax + 1), maxCounterHz: clockHz })
    }
    psc = divisor - 1
  }
  if (targetHz !== undefined) {
    if (arr !== undefined || initialCcr !== undefined) return timInvalid('targetHz/arr/ccr')
    if (!isNumberIn(targetHz, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER)) return timInvalid('targetHz')
    const maxPeriod = dutyPercent === 100 ? Math.min(arrMax, ccrMax - 1) : arrMax
    const match = pwmTiming(clockHz, targetHz, psc ?? 0, psc ?? pscMax, arrMin, maxPeriod)
    psc = match.psc
    arr = match.arr
  } else {
    if (psc === undefined) return timMissing('psc')
    if (arr === undefined) return timMissing('arr')
    if (!isIntegerIn(arr, arrMin, arrMax)) return timInvalid('arr')
  }
  if (initialCcr === undefined && dutyPercent === undefined) return timMissing('dutyPercent')
  const ticks = arr + 1
  const ccr = initialCcr ?? Math.round(ticks * dutyPercent / 100)
  if (ccr > ccrMax) return timUnattainable('dutyPercent', { maxDutyPercent: ccrMax * 100 / ticks })
  const frequencyHz = clockHz / (psc + 1) / ticks
  const actualDutyPercent = Math.min(ccr, ticks) * 100 / ticks
  return {
    status: 'ok',
    data: {
      configuration: { psc, arr, ccr },
      actual: { counterHz: clockHz / (psc + 1), frequencyHz, dutyPercent: actualDutyPercent },
      error: {
        ...(targetHz !== undefined && { frequencyHz: frequencyHz - targetHz }),
        ...(dutyPercent !== undefined && { dutyPercent: actualDutyPercent - dutyPercent })
      },
      dutyRule: { periodTicks: ticks, rounding: 'nearest', maxCcr: ccrMax, supportsFullDuty: ticks <= ccrMax }
    }
  }
}

function deadTime(inputs, { ckdOptions, segments }) {
  const { clockHz, ckd, minDeadTimeNs } = inputs
  let { dtg } = inputs
  if (ckd === undefined) return timMissing('ckd')
  if (!ckdOptions.includes(ckd)) return timInvalid('ckd', ckdOptions)
  const maxDtg = segments[segments.length - 1].last
  const ticksFor = (encoded) => {
    const segment = segments.find(({ last }) => encoded <= last)
    return (segment.base + encoded - segment.first) * segment.multiplier
  }
  const tDtsNs = ckd * 1e9 / clockHz
  const timeFor = (encoded) => ticksFor(encoded) * tDtsNs
  if (minDeadTimeNs !== undefined) {
    if (dtg !== undefined || !isNumberIn(minDeadTimeNs, 0, Number.MAX_SAFE_INTEGER)) return timInvalid('minDeadTimeNs')
    for (let candidate = 0; candidate <= maxDtg; candidate++) {
      if (timeFor(candidate) >= minDeadTimeNs) { dtg = candidate; break }
    }
    if (dtg === undefined) return timUnattainable('minDeadTimeNs', { maxDeadTimeNs: timeFor(maxDtg) })
  }
  if (dtg === undefined) return timMissing('dtg')
  if (!isIntegerIn(dtg, 0, maxDtg)) return timInvalid('dtg')
  const deadTimeNs = timeFor(dtg)
  return {
    status: 'ok',
    data: {
      configuration: { ckd, dtg },
      actual: { deadTimeNs, tDtsNs },
      error: minDeadTimeNs === undefined ? {} : { deadTimeNs: deadTimeNs - minDeadTimeNs }
    }
  }
}

module.exports = { pwm, deadTime }
