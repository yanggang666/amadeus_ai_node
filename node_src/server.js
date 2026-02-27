"use strict";

const crypto = require("node:crypto");

const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");

const { loadSettings } = require("./config");
const { TTLCache } = require("./cache");
const { QuotaExceeded, QuotaGuard } = require("./quota");
const { AmadeusClient } = require("./amadeusClient");
const { offersToExcelRows, summarizeOffer } = require("./formatters");

const server = new McpServer({ name: "amadeus-flight-mcp", version: "0.1.0" });

let runtime = null;

/**
 * 객체 키 순서를 고정해 캐시 키 생성 시 입력 순서 차이를 제거합니다.
 *
 * @param {unknown} value 원본 값
 * @returns {unknown}
 */
function stableSortValue(value) {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * 안정적인 JSON 문자열을 생성합니다.
 *
 * @param {unknown} payload 직렬화 대상
 * @returns {string}
 */
function stableJson(payload) {
  return JSON.stringify(stableSortValue(payload));
}

/**
 * 캐시 키를 생성합니다.
 *
 * @param {string} prefix 키 접두사(search/price)
 * @param {unknown} payload 해시 대상 페이로드
 * @returns {string}
 */
function cacheKey(prefix, payload) {
  const digest = crypto.createHash("sha256").update(stableJson(payload), "utf8").digest("hex");
  return `${prefix}:${digest}`;
}

/**
 * 검색 인자를 정규화합니다.
 *
 * @param {{
 *   origin: string,
 *   destination: string,
 *   departure_date: string,
 *   return_date?: string,
 *   adults?: number,
 *   travel_class?: string,
 *   currency_code?: string,
 *   non_stop?: boolean,
 *   max_results?: number
 * }} args 도구 입력
 * @returns {{
 *   origin: string,
 *   destination: string,
 *   departure_date: string,
 *   return_date: string | null,
 *   adults: number,
 *   travel_class: string | null,
 *   currency_code: string | null,
 *   non_stop: boolean,
 *   max_results: number
 * }}
 */
function normalizeSearchArgs({
  origin,
  destination,
  departure_date,
  return_date,
  adults,
  travel_class,
  currency_code,
  non_stop,
  max_results
}) {
  return {
    origin: String(origin).trim().toUpperCase(),
    destination: String(destination).trim().toUpperCase(),
    departure_date: String(departure_date).trim(),
    return_date: return_date ? String(return_date).trim() : null,
    adults: Math.max(1, Number(adults || 1)),
    travel_class: travel_class ? String(travel_class).trim().toUpperCase() : null,
    currency_code: currency_code ? String(currency_code).trim().toUpperCase() : null,
    non_stop: Boolean(non_stop),
    max_results: Math.min(20, Math.max(1, Number(max_results || 5)))
  };
}

/**
 * 검색 응답에서 오퍼 배열을 추출합니다.
 *
 * @param {Record<string, any>} payload API 응답
 * @param {number} maxResults 최대 건수
 * @returns {Array<Record<string, any>>}
 */
function extractOffers(payload, maxResults) {
  const offers = payload && Array.isArray(payload.data) ? payload.data : [];
  return offers.slice(0, Math.max(1, maxResults));
}

/**
 * 가격 조회 응답에서 첫 번째 priced offer를 추출합니다.
 *
 * @param {Record<string, any>} payload API 응답
 * @returns {Array<Record<string, any>>}
 */
function extractPricedOffers(payload) {
  if (!payload || typeof payload !== "object") {
    return [];
  }
  if (Array.isArray(payload.data)) {
    return payload.data.slice(0, 1);
  }
  if (payload.data && typeof payload.data === "object") {
    if (Array.isArray(payload.data.flightOffers)) {
      return payload.data.flightOffers.slice(0, 1);
    }
    if (Array.isArray(payload.data.data)) {
      return payload.data.data.slice(0, 1);
    }
  }
  return [];
}

/**
 * MCP 도구 응답 포맷(text + structuredContent)으로 감쌉니다.
 *
 * @param {Record<string, any>} data 응답 페이로드
 * @returns {{ content: Array<{ type: "text", text: string }>, structuredContent: Record<string, any> }}
 */
function toToolResult(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data
  };
}

/**
 * 런타임 싱글턴을 초기화/반환합니다.
 *
 * @returns {Promise<{
 *   settings: ReturnType<typeof loadSettings>,
 *   client: AmadeusClient,
 *   searchCache: TTLCache,
 *   priceCache: TTLCache,
 *   quota: QuotaGuard
 * }>}
 */
async function getRuntime() {
  if (runtime) {
    return runtime;
  }

  const settings = loadSettings();
  runtime = {
    settings,
    client: new AmadeusClient(settings),
    searchCache: new TTLCache(settings.cacheTtlSeconds),
    priceCache: new TTLCache(settings.priceCacheTtlSeconds),
    quota: new QuotaGuard(settings.quotaStateFile, settings.maxRequestsPerMinute, settings.maxRequestsPerDay)
  };
  return runtime;
}

/**
 * 캐시 + 쿼터 + API 호출 공통 처리 함수입니다.
 *
 * @param {{
 *   runtimeRef: Awaited<ReturnType<typeof getRuntime>>,
 *   cache: TTLCache,
 *   key: string,
 *   ttlSeconds: number,
 *   fetcher: () => Promise<Record<string, any>>
 * }} args 호출 인자
 * @returns {Promise<{
 *   payload: Record<string, any>,
 *   fromCache: boolean,
 *   staleCache: boolean,
 *   warnings: string[]
 * }>}
 */
async function cachedCall({ runtimeRef, cache, key, ttlSeconds, fetcher }) {
  const warnings = [];
  const cached = cache.get(key, runtimeRef.settings.allowStaleCacheOnLimit);

  if (cached.hit && !cached.stale && cached.value && typeof cached.value === "object") {
    return { payload: cached.value, fromCache: true, staleCache: false, warnings };
  }

  try {
    runtimeRef.quota.acquire();
  } catch (error) {
    if (error instanceof QuotaExceeded) {
      if (cached.hit && cached.stale && cached.value && typeof cached.value === "object") {
        warnings.push(`쿼터 초과로 만료 캐시를 반환했습니다. 재시도 가능까지: ${error.retryAfterSeconds}초`);
        return { payload: cached.value, fromCache: true, staleCache: true, warnings };
      }
      throw new Error(error.message);
    }
    throw error;
  }

  const payload = await fetcher();
  cache.set(key, payload, ttlSeconds);
  return { payload, fromCache: false, staleCache: false, warnings };
}

/**
 * 항공권 검색의 핵심 로직입니다.
 *
 * @param {Record<string, any>} input 도구 입력
 * @param {boolean} includeRawOffers 원본 오퍼 포함 여부
 * @returns {Promise<Record<string, any>>}
 */
async function searchFlightOffersCore(input, includeRawOffers = false) {
  const runtimeRef = await getRuntime();
  const args = normalizeSearchArgs(input);
  const key = cacheKey("search", args);

  const { payload, fromCache, staleCache, warnings } = await cachedCall({
    runtimeRef,
    cache: runtimeRef.searchCache,
    key,
    ttlSeconds: runtimeRef.settings.cacheTtlSeconds,
    fetcher: async () => runtimeRef.client.searchFlightOffers(args)
  });

  const offers = extractOffers(payload, args.max_results);
  const result = {
    cached: fromCache,
    stale_cache: staleCache,
    warnings,
    offers_count: offers.length,
    rows: offersToExcelRows(offers),
    usage: runtimeRef.quota.currentUsage()
  };
  if (includeRawOffers) {
    result.offers = offers;
  }
  return result;
}

/**
 * 오퍼 1건의 실시간 가격 조회 핵심 로직입니다.
 *
 * @param {{ flight_offer: Record<string, any>, currency_code?: string | null }} args 도구 입력
 * @returns {Promise<Record<string, any>>}
 */
async function priceFlightOfferCore({ flight_offer, currency_code = null }) {
  const runtimeRef = await getRuntime();
  const currencyCode = currency_code ? String(currency_code).trim().toUpperCase() : null;
  const key = cacheKey("price", { flight_offer, currency_code: currencyCode });

  const { payload, fromCache, staleCache, warnings } = await cachedCall({
    runtimeRef,
    cache: runtimeRef.priceCache,
    key,
    ttlSeconds: runtimeRef.settings.priceCacheTtlSeconds,
    fetcher: async () => runtimeRef.client.priceFlightOffer(flight_offer, currencyCode)
  });

  const pricedOffers = extractPricedOffers(payload);
  return {
    cached: fromCache,
    stale_cache: staleCache,
    warnings,
    summary_row: pricedOffers[0] ? summarizeOffer(pricedOffers[0], 1) : {},
    priced_offer: pricedOffers[0] || null,
    usage: runtimeRef.quota.currentUsage()
  };
}

server.registerTool(
  "quota_status",
  { description: "현재 API 사용량과 제한값을 조회합니다." },
  async () => {
    const runtimeRef = await getRuntime();
    return toToolResult({
      usage: runtimeRef.quota.currentUsage(),
      cache_ttl_seconds: runtimeRef.settings.cacheTtlSeconds,
      price_cache_ttl_seconds: runtimeRef.settings.priceCacheTtlSeconds,
      allow_stale_cache_on_limit: runtimeRef.settings.allowStaleCacheOnLimit,
      host: runtimeRef.settings.amadeusHost
    });
  }
);

server.registerTool(
  "search_flight_offers",
  {
    description: "항공권 오퍼를 조회하고 요약 데이터를 반환합니다.",
    inputSchema: {
      origin: z.string(),
      destination: z.string(),
      departure_date: z.string(),
      return_date: z.string().optional(),
      adults: z.number().int().min(1).max(9).optional(),
      travel_class: z.string().optional(),
      currency_code: z.string().optional(),
      non_stop: z.boolean().optional(),
      max_results: z.number().int().min(1).max(20).optional(),
      include_raw_offers: z.boolean().optional()
    }
  },
  async (args) => {
    const result = await searchFlightOffersCore(args, Boolean(args.include_raw_offers));
    return toToolResult(result);
  }
);

server.registerTool(
  "search_flights_excel_rows",
  {
    description: "Excel에 붙여넣기 쉬운 행(row) 데이터만 반환합니다.",
    inputSchema: {
      origin: z.string(),
      destination: z.string(),
      departure_date: z.string(),
      return_date: z.string().optional(),
      adults: z.number().int().min(1).max(9).optional(),
      travel_class: z.string().optional(),
      currency_code: z.string().optional(),
      non_stop: z.boolean().optional(),
      max_results: z.number().int().min(1).max(20).optional()
    }
  },
  async (args) => {
    const result = await searchFlightOffersCore(args, false);
    return toToolResult({
      cached: result.cached,
      stale_cache: result.stale_cache,
      warnings: result.warnings,
      offers_count: result.offers_count,
      rows: result.rows,
      usage: result.usage
    });
  }
);

server.registerTool(
  "price_flight_offer",
  {
    description: "선택한 오퍼 1건을 가격 재조회해 최신 운임을 확인합니다.",
    inputSchema: {
      flight_offer: z.record(z.string(), z.any()),
      currency_code: z.string().optional()
    }
  },
  async (args) => {
    const result = await priceFlightOfferCore(args);
    return toToolResult(result);
  }
);

server.registerTool(
  "search_and_price_top",
  {
    description: "검색 후 상위 N개(최대 3개) 오퍼의 가격을 재조회합니다.",
    inputSchema: {
      origin: z.string(),
      destination: z.string(),
      departure_date: z.string(),
      return_date: z.string().optional(),
      adults: z.number().int().min(1).max(9).optional(),
      travel_class: z.string().optional(),
      currency_code: z.string().optional(),
      non_stop: z.boolean().optional(),
      max_results: z.number().int().min(1).max(20).optional(),
      top_n: z.number().int().min(1).max(3).optional()
    }
  },
  async (args) => {
    const normalizedTopN = Math.max(1, Math.min(3, Number(args.top_n ?? 1)));
    const searchResult = await searchFlightOffersCore(
      { ...args, max_results: Math.max(Number(args.max_results ?? 5), normalizedTopN) },
      true
    );

    const rawOffers = Array.isArray(searchResult.offers) ? searchResult.offers : [];
    const pricedRows = [];
    const pricedOffers = [];
    const warnings = Array.isArray(searchResult.warnings) ? [...searchResult.warnings] : [];

    for (const offer of rawOffers.slice(0, normalizedTopN)) {
      try {
        const priced = await priceFlightOfferCore({ flight_offer: offer, currency_code: args.currency_code });
        if (priced.summary_row && typeof priced.summary_row === "object") {
          pricedRows.push(priced.summary_row);
        }
        if (priced.priced_offer && typeof priced.priced_offer === "object") {
          pricedOffers.push(priced.priced_offer);
        }
        if (Array.isArray(priced.warnings)) {
          warnings.push(...priced.warnings);
        }
      } catch (error) {
        warnings.push(`가격 조회 실패: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const runtimeRef = await getRuntime();
    return toToolResult({
      search_rows: searchResult.rows,
      priced_rows: pricedRows,
      priced_offers: pricedOffers,
      warnings,
      usage: runtimeRef.quota.currentUsage()
    });
  }
);

/**
 * MCP 서버를 stdio 전송으로 시작합니다.
 */
async function main() {
  // 시작 시 필수 설정 유효성을 먼저 확인해 빠르게 실패시킵니다.
  await getRuntime();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(message);
  process.exit(1);
});
