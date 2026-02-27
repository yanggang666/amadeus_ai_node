"use strict";

/**
 * Amadeus 응답에서 금액/통화를 안전하게 추출합니다.
 *
 * @param {Record<string, any>} offer 항공권 오퍼 객체
 * @returns {{ currency: string, total: string }}
 */
function safeGetPrice(offer) {
  const price = offer && typeof offer.price === "object" && offer.price ? offer.price : {};
  return {
    currency: String(price.currency ?? ""),
    total: String(price.total ?? "")
  };
}

/**
 * itinerary의 세그먼트 배열을 안전하게 반환합니다.
 *
 * @param {Record<string, any>} itinerary 여정 객체
 * @returns {Array<Record<string, any>>}
 */
function segmentChain(itinerary) {
  if (!itinerary || typeof itinerary !== "object") {
    return [];
  }
  return Array.isArray(itinerary.segments) ? itinerary.segments : [];
}

/**
 * 오퍼 1건을 Excel 친화적인 1행(row) 구조로 변환합니다.
 *
 * @param {Record<string, any>} offer 항공권 오퍼 객체
 * @param {number} rank 정렬 순번
 * @returns {Record<string, any>}
 */
function summarizeOffer(offer, rank) {
  const itineraries = Array.isArray(offer?.itineraries) ? offer.itineraries : [];
  const firstItinerary = itineraries.length > 0 ? itineraries[0] : {};
  const segments = segmentChain(firstItinerary);
  const firstSegment = segments.length > 0 ? segments[0] : {};
  const lastSegment = segments.length > 0 ? segments[segments.length - 1] : {};

  const dep = firstSegment && typeof firstSegment.departure === "object" ? firstSegment.departure : {};
  const arr = lastSegment && typeof lastSegment.arrival === "object" ? lastSegment.arrival : {};
  const { currency, total } = safeGetPrice(offer || {});

  const totalStops = itineraries.reduce((acc, itinerary) => {
    return acc + Math.max(0, segmentChain(itinerary).length - 1);
  }, 0);

  const validatingCodes = Array.isArray(offer?.validatingAirlineCodes) ? offer.validatingAirlineCodes : [];

  return {
    rank,
    carrier: String(firstSegment?.carrierCode ?? ""),
    flight_number: String(firstSegment?.number ?? ""),
    origin: String(dep?.iataCode ?? ""),
    destination: String(arr?.iataCode ?? ""),
    departure_at: String(dep?.at ?? ""),
    arrival_at: String(arr?.at ?? ""),
    duration: String(firstItinerary?.duration ?? ""),
    stops: totalStops,
    bookable_seats: offer?.numberOfBookableSeats ?? "",
    currency,
    total_price: total,
    last_ticketing_date: String(offer?.lastTicketingDate ?? ""),
    validating_airline_codes: validatingCodes.join(",")
  };
}

/**
 * 오퍼 목록을 Excel용 행 배열로 변환합니다.
 *
 * @param {Array<Record<string, any>>} offers 오퍼 목록
 * @returns {Array<Record<string, any>>}
 */
function offersToExcelRows(offers) {
  const rows = [];
  for (let i = 0; i < offers.length; i += 1) {
    rows.push(summarizeOffer(offers[i], i + 1));
  }
  return rows;
}

module.exports = { summarizeOffer, offersToExcelRows };
