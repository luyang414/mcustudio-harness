import { describe, expect, it } from 'vitest'
import { defaultKnowledgeReviewFile } from '../src/knowledge/review.ts'
import { readKnowledgeReviews, reviewedForGenerator, reviewedForQuery } from '../src/knowledge/index.ts'

const RELEASE = {
  skillId: 'kb-mcu-puya-py32f072e',
  version: '0.1.17',
  contentFingerprint: 'sha256:7a1462693bfa64a8180d0f4f455f41ee8e74acc68e277753d5bf9fcd76c95239',
  querySha256: '77a2faba1cb08e47302289d3c55cba26108e7c08c1b98f86aaf5e67dcf5b5942',
  generatorSha256: '3324973109c3a5624ad85e65e8d6a0f7162b4dee5f0f4d70548115bda449eb2a',
} as const

describe('shipped knowledge review table', () => {
  it('reviews the release query bundle for execution', () => {
    const index = readKnowledgeReviews(defaultKnowledgeReviewFile())
    expect(index.problem).toBeUndefined()
    const review = reviewedForQuery(index, RELEASE)
    expect(review).toMatchObject({
      skillId: RELEASE.skillId,
      version: RELEASE.version,
      contentFingerprint: RELEASE.contentFingerprint,
      querySha256: RELEASE.querySha256,
      scope: 'all',
    })
    expect(review?.reviewer).not.toBe('')
    expect(Number.isNaN(Date.parse(review?.reviewedAt ?? ''))).toBe(false)
    expect(reviewedForQuery(index, { ...RELEASE, querySha256: '0'.repeat(64) })).toBeUndefined()
    expect(reviewedForQuery(index, { ...RELEASE, contentFingerprint: `sha256:${'0'.repeat(64)}` })).toBeUndefined()
    expect(reviewedForQuery(index, { ...RELEASE, version: '0.1.0' })).toBeUndefined()
  })

  it('reviews the release generator entry for execution', () => {
    const index = readKnowledgeReviews(defaultKnowledgeReviewFile())
    expect(index.problem).toBeUndefined()
    const review = reviewedForGenerator(index, RELEASE)
    expect(review).toMatchObject({
      skillId: RELEASE.skillId,
      version: RELEASE.version,
      contentFingerprint: RELEASE.contentFingerprint,
      generatorSha256: RELEASE.generatorSha256,
      scope: 'all',
    })
    expect(reviewedForGenerator(index, { ...RELEASE, generatorSha256: '0'.repeat(64) })).toBeUndefined()
    expect(reviewedForGenerator(index, { ...RELEASE, contentFingerprint: `sha256:${'0'.repeat(64)}` })).toBeUndefined()
    expect(reviewedForGenerator(index, { ...RELEASE, version: '0.1.0' })).toBeUndefined()
  })
})
