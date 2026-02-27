"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const dotenv = require("dotenv");

/**
 * 환경 변수 문자열을 boolean으로 변환합니다.
 *
 * @param {unknown} value 원본 값
 * @param {boolean} defaultValue 변환 실패 시 기본값
 * @returns {boolean}
 */
function toBool(value, defaultValue) {
  if (value === undefined || value === null) {
    return defaultValue;
  }

  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "n", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

/**
 * 환경 변수 문자열을 정수로 변환하고 최소값을 보장합니다.
 *
 * @param {unknown} value 원본 값
 * @param {number} defaultValue 변환 실패 시 기본값
 * @param {number} minValue 허용 최소값
 * @returns {number}
 */
function toInt(value, defaultValue, minValue) {
  const parsed = Number.parseInt(String(value ?? defaultValue), 10);
  if (Number.isNaN(parsed)) {
    return defaultValue;
  }
  return Math.max(minValue, parsed);
}

/**
 * `~`로 시작하는 홈 경로를 실제 절대 경로로 확장합니다.
 *
 * @param {string | undefined | null} filePath 입력 경로
 * @returns {string | undefined | null}
 */
function expandHome(filePath) {
  if (!filePath) {
    return filePath;
  }
  if (filePath.startsWith("~")) {
    return path.join(os.homedir(), filePath.slice(1));
  }
  return filePath;
}

/**
 * MCP 서버 실행 설정을 환경 변수에서 로딩합니다.
 *
 * 우선순위:
 * 1) 실행 프로세스의 env
 * 2) 프로젝트 루트의 .env
 *
 * @returns {{
 *   amadeusClientId: string,
 *   amadeusClientSecret: string,
 *   amadeusHost: string,
 *   timeoutSeconds: number,
 *   cacheTtlSeconds: number,
 *   priceCacheTtlSeconds: number,
 *   maxRequestsPerMinute: number,
 *   maxRequestsPerDay: number,
 *   allowStaleCacheOnLimit: boolean,
 *   quotaStateFile: string
 * }}
 */
function loadSettings() {
  // MCP 표준 출력(JSON-RPC)을 오염시키지 않도록 dotenv 로그를 비활성화합니다.
  dotenv.config({ quiet: true });

  const clientId = String(process.env.AMADEUS_CLIENT_ID ?? "").trim();
  const clientSecret = String(process.env.AMADEUS_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret) {
    throw new Error("AMADEUS_CLIENT_ID and AMADEUS_CLIENT_SECRET are required.");
  }

  const defaultQuotaState = path.join(os.homedir(), ".amadeus_mcp", "quota_state.json");
  const quotaFileEnv = process.env.QUOTA_STATE_FILE;
  const quotaStateFile = path.resolve(expandHome(quotaFileEnv || defaultQuotaState));

  const settings = {
    amadeusClientId: clientId,
    amadeusClientSecret: clientSecret,
    amadeusHost: String(process.env.AMADEUS_HOST ?? "https://test.api.amadeus.com").trim().replace(/\/+$/, ""),
    timeoutSeconds: toInt(process.env.AMADEUS_TIMEOUT_SECONDS, 20, 5),
    cacheTtlSeconds: toInt(process.env.CACHE_TTL_SECONDS, 20, 1),
    priceCacheTtlSeconds: toInt(process.env.PRICE_CACHE_TTL_SECONDS, 15, 1),
    maxRequestsPerMinute: toInt(process.env.MAX_REQUESTS_PER_MINUTE, 12, 1),
    maxRequestsPerDay: toInt(process.env.MAX_REQUESTS_PER_DAY, 250, 1),
    allowStaleCacheOnLimit: toBool(process.env.ALLOW_STALE_CACHE_ON_LIMIT, true),
    quotaStateFile
  };

  fs.mkdirSync(path.dirname(settings.quotaStateFile), { recursive: true });
  return settings;
}

module.exports = { loadSettings };
