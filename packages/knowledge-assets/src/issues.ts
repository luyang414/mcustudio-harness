import type { KnowledgeAssetCode } from './errors.js'

/**
 * Import verification collects every defect it can prove instead of stopping at
 * the first one. Each issue is safe to show in the host confirmation dialog: it
 * never contains a physical path outside the managed root.
 */
export interface ImportIssue {
  readonly code: KnowledgeAssetCode
  readonly severity: 'error' | 'warning'
  readonly message: string
  readonly path?: string
}

/** Non-severity issue used by resolution and verification reports. */
export interface AssetIssue {
  readonly code: KnowledgeAssetCode
  readonly message: string
  readonly path?: string
}

export class IssueCollector {
  private readonly collected: ImportIssue[] = []

  error(code: KnowledgeAssetCode, message: string, path?: string): void {
    this.collected.push(path === undefined ? { code, severity: 'error', message } : { code, severity: 'error', message, path })
  }

  warning(code: KnowledgeAssetCode, message: string, path?: string): void {
    this.collected.push(path === undefined ? { code, severity: 'warning', message } : { code, severity: 'warning', message, path })
  }

  get issues(): readonly ImportIssue[] {
    return this.collected
  }

  /** Append issues proven by another verification pass without re-labelling them. */
  merge(issues: readonly ImportIssue[]): void {
    this.collected.push(...issues)
  }

  get errors(): readonly ImportIssue[] {
    return this.collected.filter(issue => issue.severity === 'error')
  }

  get hasErrors(): boolean {
    return this.collected.some(issue => issue.severity === 'error')
  }
}
