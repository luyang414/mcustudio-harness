/**
 * 知识库审阅记录。只由应用随包资源提供，不接受项目或 ZIP 自带记录。
 * 记录同时绑定内容指纹和 query.cjs / project-generate.mjs 的哈希。
 * 查询审阅用于记录。独立工程模板的审阅可按部署启用。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const KNOWLEDGE_REVIEW_FORMAT = 'mcu-desktop-knowledge-reviews/0.1'
const SHA = /^sha256:[a-f0-9]{64}$/u
const HEX = /^[a-f0-9]{64}$/u

/** 受信审阅文件位置；开发方可用 MCU_KNOWLEDGE_REVIEWS 覆盖。 */
export function defaultKnowledgeReviewFile(): string {
  return join(import.meta.dirname, '../../resources/knowledge-reviews.json')
}

/** Return a review source only when the deployment requires generator reviews. */
export function generatorReviewFile(env: NodeJS.ProcessEnv, override?: string): string | undefined {
  return env.MCU_REQUIRE_GENERATOR_REVIEW === '1'
    ? override ?? (env.MCU_KNOWLEDGE_REVIEWS?.trim() || defaultKnowledgeReviewFile())
    : undefined
}

export type KnowledgeReviewScope = 'query' | 'generator' | 'all'

export interface KnowledgeReview {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly querySha256?: string
  readonly generatorSha256?: string
  readonly reviewedAt: string
  readonly reviewer: string
  readonly scope: KnowledgeReviewScope
}

export interface KnowledgeReviewIndex {
  readonly reviews: ReadonlyMap<string, KnowledgeReview>
  readonly generatorReviews: ReadonlyMap<string, KnowledgeReview>
  readonly problem?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function reviewKey(contentFingerprint: string, digest: string): string {
  return `${contentFingerprint}\u0000${digest}`
}

export function readKnowledgeReviews(file: string | undefined): KnowledgeReviewIndex {
  const empty = { reviews: new Map(), generatorReviews: new Map() }
  if (file === undefined || file.trim() === '') return { ...empty, problem: 'knowledge review records are not configured' }
  if (!existsSync(file)) return { ...empty, problem: 'knowledge review records are missing' }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return { ...empty, problem: `knowledge review records are unreadable: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isRecord(value) || value['format'] !== KNOWLEDGE_REVIEW_FORMAT || !Array.isArray(value['reviews'])) {
    return { ...empty, problem: 'knowledge review records have an invalid format' }
  }
  const reviews = new Map<string, KnowledgeReview>()
  const generatorReviews = new Map<string, KnowledgeReview>()
  for (const [index, row] of value['reviews'].entries()) {
    if (!isRecord(row) || typeof row['skill_id'] !== 'string' || typeof row['version'] !== 'string'
      || typeof row['content_fingerprint'] !== 'string' || !SHA.test(row['content_fingerprint'])
      || typeof row['reviewed_at'] !== 'string' || typeof row['reviewer'] !== 'string') {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    const scope = row['scope']
    const querySha256 = row['query_sha256'] === undefined ? undefined : row['query_sha256']
    const generatorSha256 = row['generator_sha256'] === undefined ? undefined : row['generator_sha256']
    if (scope !== 'query' && scope !== 'generator' && scope !== 'all') {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    if (querySha256 !== undefined && (typeof querySha256 !== 'string' || !HEX.test(querySha256))) {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    if (generatorSha256 !== undefined && (typeof generatorSha256 !== 'string' || !HEX.test(generatorSha256))) {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    if ((scope === 'query' || scope === 'all') && querySha256 === undefined) {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    if ((scope === 'generator' || scope === 'all') && generatorSha256 === undefined) {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    if (scope === 'query' && generatorSha256 !== undefined) {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    if (scope === 'generator' && querySha256 !== undefined) {
      return { ...empty, problem: `knowledge review record ${index} is invalid` }
    }
    const review: KnowledgeReview = {
      skillId: row['skill_id'],
      version: row['version'],
      contentFingerprint: row['content_fingerprint'],
      ...(querySha256 === undefined ? {} : { querySha256 }),
      ...(generatorSha256 === undefined ? {} : { generatorSha256 }),
      reviewedAt: row['reviewed_at'],
      reviewer: row['reviewer'],
      scope,
    }
    if (querySha256 !== undefined) reviews.set(reviewKey(review.contentFingerprint, querySha256), review)
    if (generatorSha256 !== undefined) generatorReviews.set(reviewKey(review.contentFingerprint, generatorSha256), review)
  }
  return { reviews, generatorReviews }
}

export function reviewedForQuery(
  index: KnowledgeReviewIndex,
  entry: { readonly skillId: string; readonly version: string; readonly contentFingerprint: string; readonly querySha256?: string },
): KnowledgeReview | undefined {
  if (entry.querySha256 === undefined) return undefined
  const review = index.reviews.get(reviewKey(entry.contentFingerprint, entry.querySha256))
  if (review === undefined || review.skillId !== entry.skillId || review.version !== entry.version) return undefined
  return review
}

export function reviewedForGenerator(
  index: KnowledgeReviewIndex,
  entry: { readonly skillId: string; readonly version: string; readonly contentFingerprint: string; readonly generatorSha256?: string },
): KnowledgeReview | undefined {
  if (entry.generatorSha256 === undefined) return undefined
  const review = index.generatorReviews.get(reviewKey(entry.contentFingerprint, entry.generatorSha256))
  if (review === undefined || review.skillId !== entry.skillId || review.version !== entry.version) return undefined
  return review
}
