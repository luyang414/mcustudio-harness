import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readJson } from '../series.mjs'

const isText = value => typeof value === 'string' && value.trim() !== ''

function indexRows(rows, path, keyOf) {
  assert.ok(Array.isArray(rows), path + ': expected an array')
  const indexed = new Map()
  for (const row of rows) {
    const key = keyOf(row)
    assert.ok(isText(key), path + ': missing or invalid identifier')
    assert.ok(!indexed.has(key), path + ': duplicate identifier ' + key)
    indexed.set(key, row)
  }
  return indexed
}

function indexPins(rows, path) {
  const pins = indexRows(rows, path, pin => {
    const number = pin?.number
    return isText(number) || (Number.isSafeInteger(number) && number > 0) ? String(number).trim() : undefined
  })
  for (const [number, pin] of pins) {
    assert.ok(isText(pin.pad) || isText(pin.name), path + ': missing pin name at ' + number)
    if (pin.functions === undefined) continue
    assert.ok(Array.isArray(pin.functions), path + ': functions must be an array at ' + number)
    for (const route of pin.functions) {
      assert.ok(isText(route?.signal), path + ': missing function signal at ' + number)
      const { af } = route
      assert.ok(af === undefined || (Number.isSafeInteger(af) && af >= 0),
        path + ': ' + number + ' / ' + route.signal + ' af must be a non-negative integer when supplied')
    }
  }
  return pins
}

function indexPinouts(document) {
  const pinouts = new Map()
  assert.ok(Array.isArray(document.pinouts), 'package-pinouts.json: expected pinouts array')
  for (const group of document.pinouts) {
    const label = 'package-pinouts.json: ' + String(group?.package)
    assert.ok(isText(group?.package) && Array.isArray(group.parts) && group.parts.length, label + ' needs a package and parts')
    const pins = indexPins(group.pins, label)
    for (const id of group.parts) {
      assert.ok(isText(id) && !pinouts.has(id), label + ' invalid or duplicate part ' + String(id))
      pinouts.set(id, { package: group.package, pins })
    }
  }
  return pinouts
}

export function verifyDeviceInventory(root, module, scope) {
  const read = path => readJson(join(root, path))
  const optional = path => existsSync(join(root, path)) ? read(path) : undefined
  const productTable = optional('products.json')
  const pinoutTable = optional('package-pinouts.json')
  const products = productTable === undefined ? undefined : indexRows(productTable.products, 'products.json', row => row?.part)
  const pinouts = pinoutTable === undefined ? undefined : indexPinouts(pinoutTable)
  for (const part of module.parts) {
    const base = 'devices/' + part.id + '/'
    const info = read(base + 'info.json')
    assert.ok(info?.device === part.id && info.package === part.package, base + 'info.json: device or package mismatch')
    if (products) {
      const product = products.get(part.id)
      assert.equal(product?.package, part.package, 'products.json: missing part or package mismatch for ' + part.id)
      if (product.fields !== undefined) {
        assert.ok(Array.isArray(product.fields) && isDeepStrictEqual(info.specifications, product.fields),
          base + 'info.json: specifications do not match products.json')
      }
    }

    const document = optional(base + 'pins.json')
    const pinout = pinouts?.get(part.id)
    if (document === undefined && pinout === undefined) continue
    assert.equal(document?.package, part.package, base + 'pins.json: missing pin table or package mismatch')
    const pins = indexPins(document.pins, base + 'pins.json')
    if (scope === 'series' && pins.size && part.pinCount !== undefined) {
      assert.equal(pins.size, part.pinCount, base + 'pins.json: expected ' + part.pinCount + ' positions, found ' + pins.size)
    }
    if (pinout) {
      const label = 'package-pinouts.json: ' + part.id
      assert.equal(pinout.package, part.package, label + ' package mismatch')
      assert.equal(pinout.pins.size, pins.size, label + ' position count does not match pins.json')
      for (const [number, pin] of pins) {
        const row = pinout.pins.get(number)
        assert.ok(row && (row.pad ?? row.name) === (pin.pad ?? pin.name) &&
          isDeepStrictEqual(row.functions ?? [], pin.functions ?? []),
          label + ' position ' + number + ' differs from pins.json')
      }
    }
  }
  if (scope === 'series' && products) {
    assert.equal(products.size, module.parts.length, 'products.json: includes parts outside the series registration')
  }
}
