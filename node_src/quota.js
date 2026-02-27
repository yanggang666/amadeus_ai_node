"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * API 쿼터 초과 시 던지는 예외입니다.
 */
class QuotaExceeded extends Error {
  /**
   * @param {"minute" | "day"} limitType 초과한 제한 종류
   * @param {number} retryAfterSeconds 재시도 가능까지 남은 초
   * @param {string} message 에러 메시지
   */
  constructor(limitType, retryAfterSeconds, message) {
    super(message);
    this.name = "QuotaExceeded";
    this.limitType = limitType;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * 분/일 단위 호출량을 제한하는 가드입니다.
 *
 * - 분당 제한: 메모리(프로세스 생존 동안)
 * - 일간 제한: 파일(`quota_state.json`)로 지속
 */
class QuotaGuard {
  /**
   * @param {string} stateFile 일간 사용량 저장 파일 경로
   * @param {number} maxRequestsPerMinute 분당 최대 호출 수
   * @param {number} maxRequestsPerDay 일간 최대 호출 수
   */
  constructor(stateFile, maxRequestsPerMinute, maxRequestsPerDay) {
    this.stateFile = stateFile;
    this.maxRequestsPerMinute = maxRequestsPerMinute;
    this.maxRequestsPerDay = maxRequestsPerDay;
    this.minuteEvents = [];
    this.state = this.loadState();
  }

  /**
   * UTC 기준 오늘 날짜 키(`YYYY-MM-DD`)를 반환합니다.
   *
   * @returns {string}
   */
  todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * 일간 카운터 상태를 파일에서 로드합니다.
   *
   * @returns {{ dayKey: string, usedToday: number }}
   */
  loadState() {
    const dayKey = this.todayKey();
    if (!fs.existsSync(this.stateFile)) {
      return { dayKey, usedToday: 0 };
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, "utf-8"));
      const loadedDay = String(raw.day_key ?? dayKey);
      const loadedUsed = Number.parseInt(String(raw.used_today ?? 0), 10);
      if (loadedDay !== dayKey) {
        return { dayKey, usedToday: 0 };
      }
      return { dayKey: loadedDay, usedToday: Number.isNaN(loadedUsed) ? 0 : Math.max(0, loadedUsed) };
    } catch {
      return { dayKey, usedToday: 0 };
    }
  }

  /**
   * 일간 카운터 상태를 파일에 저장합니다.
   */
  saveState() {
    const payload = {
      day_key: this.state.dayKey,
      used_today: this.state.usedToday
    };

    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(payload), "utf-8");
  }

  /**
   * 날짜가 바뀌면 일간 카운터를 초기화합니다.
   */
  rolloverDay() {
    const dayKey = this.todayKey();
    if (dayKey !== this.state.dayKey) {
      this.state = { dayKey, usedToday: 0 };
      this.saveState();
    }
  }

  /**
   * 1분 창(window) 바깥의 이벤트를 제거합니다.
   *
   * @param {number} nowMs 현재 시간(ms)
   */
  pruneMinuteEvents(nowMs) {
    const cutoff = nowMs - 60_000;
    while (this.minuteEvents.length > 0 && this.minuteEvents[0] < cutoff) {
      this.minuteEvents.shift();
    }
  }

  /**
   * 현재 사용량과 제한값을 반환합니다.
   *
   * @returns {{
   *   used_last_minute: number,
   *   limit_per_minute: number,
   *   used_today: number,
   *   limit_per_day: number
   * }}
   */
  currentUsage() {
    const nowMs = Date.now();
    this.pruneMinuteEvents(nowMs);
    this.rolloverDay();
    return {
      used_last_minute: this.minuteEvents.length,
      limit_per_minute: this.maxRequestsPerMinute,
      used_today: this.state.usedToday,
      limit_per_day: this.maxRequestsPerDay
    };
  }

  /**
   * 호출 1회를 소비합니다.
   *
   * 제한을 초과하면 `QuotaExceeded` 예외를 던집니다.
   */
  acquire() {
    const nowMs = Date.now();
    this.pruneMinuteEvents(nowMs);
    this.rolloverDay();

    if (this.minuteEvents.length >= this.maxRequestsPerMinute) {
      const oldest = this.minuteEvents[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
      throw new QuotaExceeded("minute", retryAfterSeconds, `Per-minute quota exceeded. Retry after ${retryAfterSeconds}s.`);
    }

    if (this.state.usedToday >= this.maxRequestsPerDay) {
      const now = new Date();
      const tomorrowUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
      const retryAfterSeconds = Math.max(1, Math.ceil((tomorrowUtc - nowMs) / 1000));
      throw new QuotaExceeded("day", retryAfterSeconds, `Daily quota exceeded. Retry after ${retryAfterSeconds}s.`);
    }

    this.minuteEvents.push(nowMs);
    this.state.usedToday += 1;
    this.saveState();
  }
}

module.exports = { QuotaExceeded, QuotaGuard };
