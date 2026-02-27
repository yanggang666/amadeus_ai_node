# AMADEUS MCP 인수인계 백서 (Node 기준)

업데이트 일시: 2026-02-27
기준 경로: `E:\amadeus_ai_node`

## 1) 프로젝트 목적

이 프로젝트는 Amadeus Self-Service API를 MCP 서버로 감싸서 Claude 코워크/Excel 흐름에서 아래를 빠르게 처리하는 것이 목표다.

- 항공권 검색
- 선택 오퍼 가격 재조회
- 캐시 + 쿼터 제한으로 비용/호출량 통제
- `.mcpb` 원클릭 배포

## 2) 현재 기준 경로와 핵심 파일

- 서버 진입점: `node_src/server.js`
- API 클라이언트: `node_src/amadeusClient.js`
- 환경설정 로딩: `node_src/config.js`
- 쿼터 제어: `node_src/quota.js`
- 캐시: `node_src/cache.js`
- 응답 포맷터: `node_src/formatters.js`
- MCPB 매니페스트: `mcpb/manifest.windows-node.json`
- MCPB 빌드 스크립트: `scripts/build_mcpb_node.js`
- 산출물: `dist/amadeus-flight-mcp-win-node.mcpb`

주의:

- Python 소스(`src/`)는 과거 버전이며, 현재 배포 기준은 Node(`node_src/`)다.
- 실제 작업 폴더는 `E:\amadeus_ai_node`를 사용한다.

## 3) 도구(툴) 목록

- `quota_status`
- `search_flight_offers`
- `search_flights_excel_rows`
- `price_flight_offer`
- `search_and_price_top`

운영 권장:

- 대량 `price` 반복 대신 검색 후 선택 오퍼만 재조회
- `search_and_price_top`는 `top_n=1~2` 권장

## 4) 환경 변수

필수:

- `AMADEUS_CLIENT_ID`
- `AMADEUS_CLIENT_SECRET`

주요 옵션:

- `AMADEUS_HOST` (`https://test.api.amadeus.com` 또는 `https://api.amadeus.com`)
- `AMADEUS_TIMEOUT_SECONDS` (기본 20)
- `CACHE_TTL_SECONDS` (기본 20)
- `PRICE_CACHE_TTL_SECONDS` (기본 15)
- `MAX_REQUESTS_PER_MINUTE` (기본 12)
- `MAX_REQUESTS_PER_DAY` (기본 250)
- `ALLOW_STALE_CACHE_ON_LIMIT` (기본 true)
- `QUOTA_STATE_FILE` (미설정 시 `~/.amadeus_mcp/quota_state.json`)

우선순위:

1. Claude 코워크 MCP 설정 `env`
2. 프로젝트 `.env`

## 5) 빌드/검증/배포 명령

프로젝트 루트(`E:\amadeus_ai_node`)에서 실행:

```bash
node --check node_src/server.js
node --check scripts/build_mcpb_node.js
node scripts/build_mcpb_node.js
```

생성 파일:

- `dist/amadeus-flight-mcp-win-node.mcpb`

선택 옵션:

```bash
node scripts/build_mcpb_node.js --skip-pack
node scripts/build_mcpb_node.js --output dist/custom-name.mcpb
```

## 6) 장애 이력과 해결

### A. `Invalid JSON-RPC message: [dotenv...]`

원인:

- `dotenv` 로그가 `stdout`으로 출력되어 MCP JSON-RPC 스트림이 깨짐

해결:

- `node_src/config.js`에서 `dotenv.config({ quiet: true })` 적용
- `mcpb/manifest.windows-node.json`에 `DOTENV_CONFIG_QUIET=true` 추가
- 변경 후 `.mcpb` 재빌드/재설치 필요

### B. `fetch failed` / `SELF_SIGNED_CERT_IN_CHAIN`

원인:

- 회사망/보안장비 TLS 검사로 Node가 인증서 체인을 신뢰하지 못함

점검 결과(당시):

- TCP 443 연결은 가능
- Node `fetch`에서 `SELF_SIGNED_CERT_IN_CHAIN`

대응:

- 회사 루트 인증서 신뢰 설정(`NODE_EXTRA_CA_CERTS`) 또는 네트워크 정책 조정
- 네트워크 변경 후 재테스트 필요

### C. `401 invalid_client`

원인:

- Amadeus Client ID/Secret 불일치 또는 Host-키 환경 불일치

대응:

- 테스트 키 + 테스트 호스트 조합 확인
- 공백/복붙 오류 확인
- Claude Desktop 재시작 후 재검증

## 7) 다음 세션 시작 체크리스트

1. 작업 디렉터리가 `E:\amadeus_ai_node`인지 확인
2. `node_src/config.js`의 `dotenv.config({ quiet: true })` 유지 확인
3. Claude 설정값(특히 `AMADEUS_HOST`, ID/SECRET) 확인
4. 필요 시 `node scripts/build_mcpb_node.js`로 새 패키지 생성
5. `.mcpb` 재설치 후 Claude Desktop 완전 재시작

## 8) 권장 다음 작업(우선순위)

1. README의 예시 경로를 `E:\amadeus_ai_node` 기준으로 정리
2. `health_check` 도구 추가 (토큰 발급/기본 API 연결 검사)
3. 오류 메시지 표준화 (네트워크/인증/쿼터 분리 문구)
4. Excel용 컬럼 스키마 고정 문서 추가

## 9) 빠른 재개용 프롬프트(복붙용)

```text
E:\amadeus_ai_node 기준으로 작업해.
먼저 node_src/config.js, mcpb/manifest.windows-node.json, scripts/build_mcpb_node.js 상태를 확인하고,
현재 .mcpb를 재빌드한 뒤 Claude Desktop 재설치 전 체크리스트를 출력해.
```
