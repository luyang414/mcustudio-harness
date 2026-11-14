export class ValidatedHistoryCache<T> {
  private readonly entries = new Map<string, { fingerprint: string; value: T; weight: number }>()
  private weight = 0
  constructor(private readonly maxEntries = 256, private readonly maxWeight = Number.POSITIVE_INFINITY) {}

  find(key: string, fingerprint: string): T | undefined {
    const cached = this.entries.get(key)
    if (cached?.fingerprint !== fingerprint || cached === undefined) return undefined
    this.entries.delete(key)
    this.entries.set(key, cached)
    return cached.value
  }

  store(key: string, fingerprint: string, value: T, weight: number): void {
    const previous = this.entries.get(key)
    if (previous !== undefined) { this.weight -= previous.weight; this.entries.delete(key) }
    if (weight > this.maxWeight) return
    this.entries.set(key, { fingerprint, value, weight })
    this.weight += weight
    while (this.entries.size > this.maxEntries || this.weight > this.maxWeight) {
      const oldest = this.entries.keys().next().value!
      this.weight -= this.entries.get(oldest)!.weight
      this.entries.delete(oldest)
    }
  }

  async get(key: string, fingerprint: string, load: () => Promise<T>, weigh: (value: T) => number = () => 1): Promise<T> {
    const cached = this.find(key, fingerprint)
    if (cached !== undefined) return cached
    const value = await load()
    this.store(key, fingerprint, value, weigh(value))
    return value
  }
}
