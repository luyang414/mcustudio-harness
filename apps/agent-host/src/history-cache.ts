export class ValidatedHistoryCache<T> {
  private readonly entries = new Map<string, { fingerprint: string; value: T }>()
  constructor(private readonly maxEntries = 256) {}

  async get(key: string, fingerprint: string, load: () => Promise<T>): Promise<T> {
    const cached = this.entries.get(key)
    if (cached?.fingerprint === fingerprint) return cached.value
    const value = await load()
    this.entries.set(key, { fingerprint, value })
    if (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!)
    return value
  }
}
