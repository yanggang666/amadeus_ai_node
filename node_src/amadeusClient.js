"use strict";

/**
 * Amadeus Self-Service API 호출 클라이언트입니다.
 *
 * - OAuth2 Client Credentials 토큰 자동 갱신
 * - 401/429/5xx 재시도
 * - 요청 타임아웃 처리
 */
class AmadeusClient {
  /**
   * @param {{
   *   amadeusClientId: string,
   *   amadeusClientSecret: string,
   *   amadeusHost: string,
   *   timeoutSeconds: number
   * }} settings 실행 설정
   */
  constructor(settings) {
    this.settings = settings;
    this.accessToken = null;
    this.tokenExpiresAt = 0;
    this.tokenPromise = null;
  }

  /**
   * 현재 구현은 리소스 정리 동작이 없어 no-op 입니다.
   */
  async close() {
    // fetch 기반 구현이라 별도 close 동작이 필요하지 않습니다.
  }

  /**
   * OAuth 토큰을 새로 발급받습니다.
   *
   * @returns {Promise<string>} access token
   */
  async fetchToken() {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.settings.amadeusClientId,
      client_secret: this.settings.amadeusClientSecret
    });

    const response = await fetch(`${this.settings.amadeusHost}/v1/security/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(this.settings.timeoutSeconds * 1000)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Token request failed (${response.status}): ${text}`);
    }

    const payload = await response.json();
    const token = payload.access_token;
    const expiresIn = Number.parseInt(String(payload.expires_in ?? 1800), 10);
    if (!token) {
      throw new Error("Token response did not include access_token.");
    }

    this.accessToken = token;
    this.tokenExpiresAt = Date.now() + (Number.isNaN(expiresIn) ? 1800 : expiresIn) * 1000;
    return token;
  }

  /**
   * 유효한 토큰을 반환합니다.
   *
   * @param {boolean} [forceRefresh=false] 강제 재발급 여부
   * @returns {Promise<string>} access token
   */
  async getToken(forceRefresh = false) {
    if (!forceRefresh && this.accessToken && Date.now() < this.tokenExpiresAt - 30_000) {
      return this.accessToken;
    }

    if (!forceRefresh && this.tokenPromise) {
      return this.tokenPromise;
    }

    this.tokenPromise = this.fetchToken().finally(() => {
      this.tokenPromise = null;
    });
    return this.tokenPromise;
  }

  /**
   * API 에러 응답을 읽어 사람이 읽기 쉬운 메시지로 반환합니다.
   *
   * @param {Response} response fetch Response
   * @returns {Promise<string>} 오류 메시지
   */
  async errorMessage(response) {
    const text = await response.text();
    try {
      const payload = JSON.parse(text);
      if (Array.isArray(payload.errors) && payload.errors.length > 0) {
        const first = payload.errors[0];
        return String(first.detail || first.title || JSON.stringify(first));
      }
      return JSON.stringify(payload);
    } catch {
      return text;
    }
  }

  /**
   * 공통 HTTP 요청 메서드입니다.
   *
   * @param {"GET" | "POST"} method HTTP 메서드
   * @param {string} apiPath API 경로
   * @param {{
   *   params?: Record<string, unknown> | null,
   *   jsonBody?: Record<string, unknown> | null,
   *   maxRetries?: number
   * }} [options] 요청 옵션
   * @returns {Promise<Record<string, any>>}
   */
  async request(method, apiPath, { params = null, jsonBody = null, maxRetries = 2 } = {}) {
    const transientCodes = new Set([429, 500, 502, 503, 504]);

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const token = await this.getToken(false);
      const url = new URL(`${this.settings.amadeusHost}${apiPath}`);
      if (params && typeof params === "object") {
        for (const [key, value] of Object.entries(params)) {
          if (value === undefined || value === null) {
            continue;
          }
          url.searchParams.set(key, String(value));
        }
      }

      let response;
      try {
        response = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(jsonBody ? { "Content-Type": "application/json" } : {})
          },
          body: jsonBody ? JSON.stringify(jsonBody) : undefined,
          signal: AbortSignal.timeout(this.settings.timeoutSeconds * 1000)
        });
      } catch (error) {
        if (error && typeof error === "object" && "name" in error && error.name === "TimeoutError") {
          throw new Error(`Amadeus API timeout after ${this.settings.timeoutSeconds}s.`);
        }
        throw error;
      }

      if (response.status === 401 && attempt < maxRetries) {
        await this.getToken(true);
        continue;
      }

      if (transientCodes.has(response.status) && attempt < maxRetries) {
        const backoffMs = Math.floor((0.4 * (2 ** attempt) + Math.random() * 0.25) * 1000);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }

      if (!response.ok) {
        const message = await this.errorMessage(response);
        throw new Error(`Amadeus API error (${response.status}): ${message}`);
      }

      return response.json();
    }

    throw new Error("Request failed after retries.");
  }

  /**
   * Flight Offers Search API를 호출합니다.
   *
   * @param {{
   *   origin: string,
   *   destination: string,
   *   departure_date: string,
   *   return_date?: string | null,
   *   adults: number,
   *   travel_class?: string | null,
   *   currency_code?: string | null,
   *   non_stop?: boolean,
   *   max_results?: number
   * }} args 검색 파라미터
   * @returns {Promise<Record<string, any>>}
   */
  async searchFlightOffers({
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
    const params = {
      originLocationCode: origin,
      destinationLocationCode: destination,
      departureDate: departure_date,
      adults,
      nonStop: String(Boolean(non_stop)),
      max: max_results
    };

    if (return_date) {
      params.returnDate = return_date;
    }
    if (travel_class) {
      params.travelClass = travel_class;
    }
    if (currency_code) {
      params.currencyCode = currency_code;
    }

    return this.request("GET", "/v2/shopping/flight-offers", { params });
  }

  /**
   * Flight Offers Pricing API를 호출합니다.
   *
   * @param {Record<string, any>} flightOffer 검색 결과 오퍼 1건
   * @param {string | null} [currencyCode=null] 통화 코드
   * @returns {Promise<Record<string, any>>}
   */
  async priceFlightOffer(flightOffer, currencyCode = null) {
    const body = {
      data: {
        type: "flight-offers-pricing",
        flightOffers: [flightOffer]
      }
    };
    if (currencyCode) {
      body.data.currencyCode = currencyCode;
    }

    return this.request("POST", "/v1/shopping/flight-offers/pricing", { jsonBody: body });
  }
}

module.exports = { AmadeusClient };
