# API 계약 (v2)

단일 진실 소스(Single Source of Truth)는 FastAPI에서 자동 생성한 [openapi.json](../packages/api-client/openapi.json)과 TypeScript 스키마 [schema.d.ts](../packages/api-client/src/schema.d.ts)입니다. 백엔드 스키마를 바꿀 때는 반드시 `pnpm api:generate`를 함께 실행합니다.

## 1. 공통 규약

- **기본 경로**: `/api/v1/*`
- **금액 표현**: 모든 KRW 금액은 정수 원 단위의 **십진 문자열**(`"180000000"`)로 주고받으며 float을 사용하지 않습니다.
- **시간/월**: 월 파라미터는 `Asia/Seoul` 기준 `YYYY-MM`, 타임스탬프는 UTC ISO-8601.
- **소유자 호환 헤더**: 클라이언트는 `X-SallimBook-People: 1`을 전송하여 `household_people` 통합 소유자 ID를 사용합니다.
- **낙관적 잠금 & 멱등성**:
  - 수정/삭제/취소 요청은 `If-Match: "<version>"`을 전달하며, 충돌 시 `409 Conflict` (`VERSION_CONFLICT`)를 반환합니다.
  - 금전 이벤트·재고 이동·배치 저장 등 중복 방지가 필요한 쓰기 요청은 `Idempotency-Key` 헤더를 요구합니다.
- **오류 응답 형식**: `{ "error": { "code": "...", "message": "...", "fields"?: [...] } }` (422 검증 오류 시 안전하게 필드명 목록을 반환합니다.)

---

## 2. 도메인별 주요 엔드포인트

### 인증 · 가계 · 가족
- `GET /api/v1/me` — 현재 로그인 구성원 정보
- `GET /api/v1/household/setup`, `POST /api/v1/auth/{web,native}/{setup,connect,login,logout,reauthenticate}`, `GET /api/v1/auth/web/csrf`
- `POST /api/v1/household/connection-code`, `POST /api/v1/household/invitations`
- `GET / POST /api/v1/household/people`, `PATCH /api/v1/household/people/{person_id}` — 부부·자녀·부모님 통합 구성원 관리
- `GET /api/v1/devices`, `DELETE /api/v1/devices/{device_id}`, `POST /api/v1/devices/revoke-others`, `/api/v1/auth/passkeys/*`

### 대시보드 · 검색 · 연간 리포트
- `GET /api/v1/household-overview?month=YYYY-MM` — 홈 통합 현황(보유 자산·소유자 정보·투자·지출 여유·보험·가전/소모품 알림·최근 활동)
- `GET /api/v1/household-trends?to=YYYY-MM&months=12` — 12개월 순자산 및 계획 흐름 추이
- `GET /api/v1/search?q=...&limit=25` — 자산·계좌·카드·지출 계획·보험 계약/사건·가전·소모품 통합 검색
- `GET /api/v1/reports/annual?year=YYYY` — 연간 순자산 변화, 수입·상여, 카드 연회비, 의료비·보험 회수율, 월별/소유자별 집계

### 자산 · 계좌 · 월말 업데이트 · 비교
- `GET / POST /api/v1/assets`, `GET / PATCH / DELETE /api/v1/assets/{asset_id}`, `POST /api/v1/assets/{asset_id}/archive`
- `GET / POST /api/v1/accounts`, `GET / PATCH / DELETE /api/v1/accounts/{account_id}`, `POST /api/v1/accounts/{account_id}/reveal`
- `GET /api/v1/asset-months/{month}`, **`PUT /api/v1/asset-months/{month}/batch-values`** (초안 자동 생성·일괄 잔액 저장·선택 마감), `POST /api/v1/asset-months/{month}/{confirm,reopen}`
- **`GET /api/v1/household-comparison?from=YYYY-MM&to=YYYY-MM`** — 미확정 달 포함 실시간 월간 순자산 비교

### 지출 계획 · 납부 캘린더 · 수입 · 카드
- `GET / POST /api/v1/expense-plans`, `GET / PATCH / DELETE /api/v1/expense-plans/{plan_id}`
- **`GET /api/v1/expense-plans/calendar?month=YYYY-MM`** — 월별 자동 납부 캘린더
- **`POST / DELETE /api/v1/expense-plans/{plan_id}/paid-check`** — 원탭 납부 체크/해제
- `GET / POST /api/v1/income`, `GET / POST /api/v1/income-planning/expected`, `GET / POST /api/v1/income-planning/bonuses`
- `GET / POST /api/v1/cards`, `PUT / DELETE /api/v1/cards/{card_id}/stored-details`, `POST /api/v1/cards/{card_id}/stored-details/reveal`

### 보험 · 의료 사건
- `GET / POST /api/v1/insurance/policies`, `POST /api/v1/insurance/policies/{policy_id}/reveal`, `/coverages`, `/premium-links`
- `GET / POST /api/v1/insurance/cases`, `GET /api/v1/insurance/cases/{case_id}/summary`, `/nodes`
- **`POST /api/v1/insurance/cases/{case_id}/quick-visit`** — 병원 진료 + 약국 노드와 양쪽 의료비를 한 번에 생성
- `GET / POST /api/v1/insurance/medical-expenses`, `GET / POST /api/v1/insurance/claims`, `GET / POST /api/v1/insurance/payouts`

### 가전 · 소모품 · 첨부 문서 · 내보내기 · 활동
- `GET /api/v1/homecare/status`, `GET /api/v1/homecare/purchase-plan`
- `GET / POST /api/v1/appliances`, `GET / POST /api/v1/consumables`, `POST /api/v1/consumables/{id}/stock-movements`
- `GET / POST /api/v1/appliance-consumables`, `POST /api/v1/appliance-consumables/{id}/replacements`, `POST .../cancel`
- `GET / POST /api/v1/consumable-orders`, `POST /api/v1/consumable-orders/{id}/{submit,receive,cancel}`
- `GET / POST /api/v1/documents`, `PUT /api/v1/documents/{id}/content` (PDF 50 MiB / 이미지 15 MiB), `GET /api/v1/documents/{id}/download`, `POST /api/v1/documents/{id}/delete`
- `POST /api/v1/exports` (JSON/CSV/ZIP), `GET /api/v1/activity-events`, `GET /api/v1/audit-events`

> v1의 `/api/v1/vault/*` 엔드포인트는 v2에서 제거되었습니다.
