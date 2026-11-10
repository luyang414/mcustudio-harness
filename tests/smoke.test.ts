import { describe, expect, it } from 'vitest'
import { packageName as domainPackageName } from '../packages/domain/src/index.ts'
import { packageName as runtimePiPackageName } from '../packages/runtime-pi/src/index.ts'

describe('workspace smoke', () => {
  it('resolves the domain and runtime-pi placeholder packages', () => {
    expect(domainPackageName).toBe('@agent-desktop/domain')
    expect(runtimePiPackageName).toBe('@agent-desktop/runtime-pi')
  })
})
