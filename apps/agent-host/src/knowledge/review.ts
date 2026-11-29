/**
 * 受信审阅记录：只由应用随包资源提供，不从项目或 ZIP 读取。
 * 记录绑定完整包指纹和 query.cjs 哈希；用户执行授权仍由 registry 单独记录。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const KNOWLEDGE_REVIEW_FORMAT = 'mcu-desktop-knowledge-reviews/0.1'
const SHA = /^sha256:[a-f0-9]{64}$/u
const HEX = /^[a-f0-9]{64}$/u

/** 随包审阅记录位置；调用方可用 MCU_KNOWLEDGE_REVIEWS 覆盖。 */
export function defaultKnowledgeReviewFile(): string {
  return join(import.meta.dirname, '../../resources/knowledge-reviews.json')
}

export interface KnowledgeReview {
  readonly skillId: string
  readonly version: string
  readonly contentFingerprint: string
  readonly querySha256: string
  readonly reviewedAt: string
  readonly reviewer: string
  readonly scope: 'query'
}

export interface KnowledgeReviewIndex {
  readonly reviews: ReadonlyMap<string, KnowledgeReview>
  readonly problem?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function reviewKey(contentFingerprint: string, querySha256: string): string {
  return `${contentFingerprint}\u0000${querySha256}`
}

export function readKnowledgeReviews(file: string | undefined): KnowledgeReviewIndex {
  if (file === undefined || file.trim() === '') return { reviews: new Map(), problem: 'knowledge review records are not configured' }
  if (!existsSync(file)) return { reviews: new Map(), problem: 'knowledge review records are missing' }
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return { reviews: new Map(), problem: `knowledge review records are unreadable: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isRecord(value) || value['format'] !== KNOWLEDGE_REVIEW_FORMAT || !Array.isArray(value['reviews'])) {
    return { reviews: new Map(), problem: 'knowledge review records have an invalid format' }
  }
  const reviews = new Map<string, KnowledgeReview>()
  for (const [index, row] of value['reviews'].entries()) {
    if (!isRecord(row) || typeof row['skill_id'] !== 'string' || typeof row['version'] !== 'string'
      || typeof row['content_fingerprint'] !== 'string' || !SHA.test(row['content_fingerprint'])
      || typeof row['query_sha256'] !== 'string' || !HEX.test(row['query_sha256'])
      || typeof row['reviewed_at'] !== 'string' || typeof row['reviewer'] !== 'string'
      || row['scope'] !== 'query') {
      return { reviews: new Map(), problem: `knowledge review record ${index} is invalid` }
    }
    const review: KnowledgeReview = {
      skillId: row['skill_id'],
      version: row['version'],
      contentFingerprint: row['content_fingerprint'],
      querySha256: row['query_sha256'],
      reviewedAt: row['reviewed_at'],
      reviewer: row['reviewer'],
      scope: 'query',
    }
    reviews.set(reviewKey(review.contentFingerprint, review.querySha256), review)
  }
  return { reviews }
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
