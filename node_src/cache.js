"use strict";

/**
 * 간단한 메모리 TTL 캐시입니다.
 *
 * - `allowStale=true`일 때 만료 데이터도 임시 반환할 수 있습니다.
 * - 프로세스 재시작 시 캐시는 초기화됩니다.
 */
class TTLCache {
  /**
   * @param {number} defaultTtlSeconds 기본 TTL(초)
   */
  constructor(defaultTtlSeconds) {
    this.defaultTtlSeconds = defaultTtlSeconds;
    this.entries = new Map();
  }

  /**
   * 캐시 값을 조회합니다.
   *
   * @param {string} key 캐시 키
   * @param {boolean} [allowStale=false] 만료 캐시 허용 여부
   * @returns {{ hit: boolean, stale: boolean, value: unknown }}
   */
  get(key, allowStale = false) {
    const entry = this.entries.get(key);
    if (!entry) {
      return { hit: false, stale: false, value: null };
    }

    const now = Date.now();
    if (entry.expiresAt >= now) {
      return { hit: true, stale: false, value: entry.value };
    }

    if (allowStale) {
      return { hit: true, stale: true, value: entry.value };
    }

    this.entries.delete(key);
    return { hit: false, stale: false, value: null };
  }

  /**
   * 캐시 값을 저장합니다.
   *
   * @param {string} key 캐시 키
   * @param {unknown} value 저장할 값
   * @param {number | undefined} ttlSeconds 항목별 TTL(초)
   */
  set(key, value, ttlSeconds) {
    const ttl = ttlSeconds ?? this.defaultTtlSeconds;
    const expiresAt = Date.now() + ttl * 1000;
    this.entries.set(key, { value, expiresAt });
  }
}

module.exports = { TTLCache };
