# amadeus_ai

Amadeus Self-Service API를 Claude 코워크(MCP) + Excel 흐름으로 쓰기 위한 MCP 서버 프로젝트입니다.

현재 저장소는 **Node.js 서버(`node_src`) 기준**으로 `.mcpb` 패키징까지 지원합니다.

## 1. 핵심 목표

- 개인 사용 기준 최소 비용 운영
- 쿼터 초과 방지(분/일 제한)
- Excel에 붙여넣기 쉬운 row 형태 데이터 제공
- 필요한 경우 오퍼 1건만 재조회해 최신 운임 확인

## 2. 환경 변수

`.env.example`를 `.env`로 복사 후 값 입력:

```env
AMADEUS_CLIENT_ID=your_client_id
AMADEUS_CLIENT_SECRET=your_client_secret
AMADEUS_HOST=https://api.amadeus.com
AMADEUS_TIMEOUT_SECONDS=20

CACHE_TTL_SECONDS=20
PRICE_CACHE_TTL_SECONDS=15

MAX_REQUESTS_PER_MINUTE=12
MAX_REQUESTS_PER_DAY=250
ALLOW_STALE_CACHE_ON_LIMIT=true
# QUOTA_STATE_FILE=C:\path\to\quota_state.json
```

메모:

- 테스트: `AMADEUS_HOST=https://test.api.amadeus.com`
- 실사용: `AMADEUS_HOST=https://api.amadeus.com`
- `QUOTA_STATE_FILE` 미설정 시 기본값: `~/.amadeus_mcp/quota_state.json`

## 3. 코워크 env 와 .env 우선순위

현재 코드(`dotenv`) 기준 우선순위:

1. 코워크 MCP 설정의 `env`
2. 프로젝트 루트 `.env`

즉, 코워크에 키를 넣으면 그 값이 우선 사용됩니다.

권장:

- 개인 단독 사용: `.env`만 관리
- 팀/코워크 공유: 사용자별 코워크 `env`에서 각자 키 관리

## 4. Node 서버 로컬 실행

```bash
cd node_src
npm install
npm run start
```

또는 루트에서:

```bash
node node_src/server.js
```

## 5. Claude 코워크 MCP 등록 예시(개발 폴더 직접 실행)

```json
{
  "mcpServers": {
    "amadeus-flight": {
      "command": "node",
      "args": ["E:\\amadeus_ai\\node_src\\server.js"],
      "cwd": "E:\\amadeus_ai",
      "env": {
        "AMADEUS_CLIENT_ID": "YOUR_ID",
        "AMADEUS_CLIENT_SECRET": "YOUR_SECRET",
        "AMADEUS_HOST": "https://api.amadeus.com",
        "AMADEUS_TIMEOUT_SECONDS": "20",
        "MAX_REQUESTS_PER_MINUTE": "12",
        "MAX_REQUESTS_PER_DAY": "250",
        "CACHE_TTL_SECONDS": "20",
        "PRICE_CACHE_TTL_SECONDS": "15",
        "ALLOW_STALE_CACHE_ON_LIMIT": "true"
      }
    }
  }
}
```

## 6. 제공 MCP 도구

- `quota_status`: 현재 사용량/제한값 조회
- `search_flight_offers`: 검색 + 요약 데이터
- `search_flights_excel_rows`: Excel용 row 데이터
- `price_flight_offer`: 오퍼 1건 가격 재조회
- `search_and_price_top`: 검색 후 상위 N건(최대 3건) 가격 재조회

## 7. 개인 사용 비용/쿼터 운영 가이드

권장 시작값:

- `MAX_REQUESTS_PER_MINUTE=8~15`
- `MAX_REQUESTS_PER_DAY=150~300`
- `CACHE_TTL_SECONDS=15~30`
- `PRICE_CACHE_TTL_SECONDS=10~20`

운영 팁:

- 전체 오퍼 재조회는 피하고 선택 오퍼만 `price_flight_offer` 사용
- `search_and_price_top`는 보통 `top_n=1~2` 권장

## 8. 원클릭 배포용 `.mcpb` 만들기(Node)

> 확장자는 `.mcpb` 입니다. (`mcbp`가 아님)

포함 파일:

- Node manifest 템플릿: `mcpb/manifest.windows-node.json`
- Node 빌드 스크립트: `scripts/build_mcpb_node.js`

실행:

```bash
node scripts/build_mcpb_node.js
```

기본 출력:

- `dist/amadeus-flight-mcp-win-node.mcpb`

옵션:

```bash
node scripts/build_mcpb_node.js --skip-pack
node scripts/build_mcpb_node.js --output dist/my-amadeus-node.mcpb
node scripts/build_mcpb_node.js --mcpb-version 2.1.2
```

동작:

1. `build/mcpb/...` 스테이징 생성
2. `node_src`를 `server/`로 복사
3. `server`에서 런타임 의존성 설치(`npm ci --omit=dev` 또는 `npm install --omit=dev`)
4. `mcpb validate`
5. `mcpb pack`

## 9. 사용자 Python 설치 필요 여부

- 이 Node `.mcpb`를 설치한 최종 사용자는 **Python 설치가 필요 없습니다.**
- Python이 필요한 경우는 Python 서버 타입으로 패키징했을 때뿐입니다.

## 10. 참고

- Python 구현도 `src/amadeus_mcp/`에 남아 있지만, 배포 기준은 Node 버전(`node_src/`)입니다.
