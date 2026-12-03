export interface BoundedLruCacheOptions<V> {
  /** Maximum number of entries retained in RAM */
  maxEntries: number;
  /** Optional time-to-live in milliseconds; expired items are never returned and swept automatically */
  ttlMs?: number;
  /** Optional total byte budget across all stored values */
  maxTotalBytes?: number;
  /** Byte size estimator used when maxTotalBytes is configured */
  sizeOf?: (value: V) => number;
  /** Background expired-entry cleanup interval (ms). Set 0 to disable periodic sweep. Defaults to 10 minutes. */
  sweepIntervalMs?: number;
}

interface CacheNode<V> {
  value: V;
  expiresAt: number; // 0 = no TTL
  bytes: number;
}

/**
 * Lightweight, bounded LRU + TTL in-memory cache built on JS Map insertion ordering.
 * Guarantees strict upper bounds on both entry count and RAM bytes so server caches can never leak memory.
 */
export class BoundedLruCache<K, V> {
  private readonly store = new Map<K, CacheNode<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly maxTotalBytes: number;
  private readonly sizeOf?: (value: V) => number;
  private totalBytes = 0;

  constructor(options: BoundedLruCacheOptions<V>) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.ttlMs = Math.max(0, Math.floor(options.ttlMs || 0));
    this.maxTotalBytes = Math.max(0, Math.floor(options.maxTotalBytes || 0));
    this.sizeOf = options.sizeOf;

    const sweepMs = options.sweepIntervalMs ?? 10 * 60 * 1000;
    if (sweepMs > 0 && this.ttlMs > 0) {
      const timer = setInterval(() => {
        this.pruneExpired();
      }, sweepMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    }
  }

  private computeBytes(value: V): number {
    if (!this.maxTotalBytes || !this.sizeOf) return 0;
    const n = Number(this.sizeOf(value));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  private removeEntry(key: K, node?: CacheNode<V>): boolean {
    const existing = node ?? this.store.get(key);
    if (!existing) return false;
    this.store.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
    return true;
  }

  get(key: K): V | undefined {
    const node = this.store.get(key);
    if (!node) return undefined;

    if (node.expiresAt > 0 && Date.now() >= node.expiresAt) {
      this.removeEntry(key, node);
      return undefined;
    }

    // Refresh LRU recency by moving key to the end of the Map
    this.store.delete(key);
    this.store.set(key, node);
    return node.value;
  }

  has(key: K): boolean {
    const node = this.store.get(key);
    if (!node) return false;
    if (node.expiresAt > 0 && Date.now() >= node.expiresAt) {
      this.removeEntry(key, node);
      return false;
    }
    return true;
  }

  set(key: K, value: V, customTtlMs?: number): void {
    const bytes = this.computeBytes(value);
    if (this.maxTotalBytes > 0 && bytes > this.maxTotalBytes) {
      // Single value exceeds entire cache byte budget — skip storing instead of thrashing everything
      this.delete(key);
      return;
    }

    if (this.store.has(key)) {
      this.removeEntry(key);
    }

    const effectiveTtl = customTtlMs !== undefined ? customTtlMs : this.ttlMs;
    const expiresAt = effectiveTtl > 0 ? Date.now() + effectiveTtl : 0;
    this.store.set(key, { value, expiresAt, bytes });
    this.totalBytes += bytes;

    // Evict least-recently-used entries until within both entry & byte budgets
    while (
      this.store.size > this.maxEntries ||
      (this.maxTotalBytes > 0 && this.totalBytes > this.maxTotalBytes && this.store.size > 0)
    ) {
      const oldestKey = this.store.keys().next().value as K | undefined;
      if (oldestKey === undefined) break;
      this.removeEntry(oldestKey);
    }
  }

  delete(key: K): boolean {
    return this.removeEntry(key);
  }

  clear(): void {
    this.store.clear();
    this.totalBytes = 0;
  }

  keys(): K[] {
    this.pruneExpired();
    return Array.from(this.store.keys());
  }

  get size(): number {
    return this.store.size;
  }

  get byteSize(): number {
    return this.totalBytes;
  }

  pruneExpired(): number {
    if (this.ttlMs <= 0) return 0;
    const now = Date.now();
    let removed = 0;
    for (const [key, node] of this.store.entries()) {
      if (node.expiresAt > 0 && now >= node.expiresAt) {
        this.removeEntry(key, node);
        removed++;
      }
    }
    return removed;
  }
}
