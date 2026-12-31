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
  - 새 클라이언트는 자산, 계좌, 카드, 보험계약, 보험 사건, 가전, 소모품의 최초 등록에도 키를 보낸다. 이 일곱 경로는 이전 앱 호환을 위해 키 없는 등록을 허용한다. 이 경우 재송신 보호가 없다.
  - 같은 사용자·연산·키로 같은 내용을 다시 보내면 같은 원본을 참조한다. 내용이 다르거나 등록한 원본의 버전이 이미 바뀌었다면 409로 거절한다. 번호 필드는 키를 사용해 구분하며 재시도 기록에 평문이나 응답 전체를 넣지 않는다.
  - 웹과 Android는 전송 결과가 불명확한 키를 현재 앱 세션의 메모리에만 보존한다. 같은 경로의 동시 전송을 막고 사용자가 재시도할 때 키를 재사용한다. 앱 종료·세션 전환 후에는 기존 기록을 먼저 확인한다. 오프라인에서 쓰기를 예약하지 않는다.
  - 여러 페이지가 있는 목록은 `next_cursor`가 사라질 때까지 읽는다. 페이지 일부가 빠지거나 커서가 반복되면 정상 합계로 표시하지 않는다.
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
- `GET /api/v1/household-overview?month=YYYY-MM` — 홈 통합 현황(보유 자산·소유자 정보·투자·지출 여유·보험·가전/소모품 알림·곧 나갈 돈·챙길 일·최근 활동)
- `GET /api/v1/household-trends?to=YYYY-MM&months=12` — 12개월 순자산 및 계획 흐름 추이. 자산 추이에는 `ownership_kind` 또는 `owner_member_id` 필터를 적용한다. 지출 계획은 가계 전체 기준을 유지한다.
- 홈의 월 여유는 현재 예상 수입에서 선택월 지출을 뺀 값이다. `plan.as_of`는 이번 달이면 서울 기준 오늘, 다른 달이면 해당 월말이다. 소비·대출·자산 이동과 미정·환산 불가·제외 금액을 구분한다.
- 홈의 `upcoming_payments`와 `attention`은 조회한 월과 무관하게 서울 기준 오늘을 따른다. `upcoming_payments`는 오늘부터 7일 뒤까지(`from_date`~`through`) 체크하지 않은 납부 예정이다. `count`·`known_krw`·`unknown_count`는 전체 기준이고 `items`는 날짜가 빠른 5건이다. `attention`은 챙길 일 최대 20건이다. `kind`는 `replacement`(소모품 교체)·`claim_documents`(청구 서류 보완)·`warranty`(보증 만료), `days_left`는 `due_on`까지 남은 날(지났으면 음수), `route`는 처리할 화면이다. 대상과 순서는 [계산 규칙](domain-and-calculation-rules.md)에 정리했다.
- 홈의 `holdings.items[].display_group`은 화면에서 묶는 기준이다(`cash`·`savings`·`investment`·`real_estate`·`deposit`·`other`·`loan`). 계좌는 계좌 종류, 계좌 없는 자산은 자산 분류로 정한다. `groups` 합계는 기존 `group`을 그대로 쓴다.
- `route`와 `target_path`는 앱 화면 경로다. `focus`는 그 화면에서 찾아갈 기록, `month`는 열 달을 뜻한다: `/assets?focus=`, `/assets?tab=monthly&month=`, `/living?tab={cards,plans,calendar,income}&focus=`(납부 체크와 수입 기록은 `month` 포함), `/insurance?tab={policies,payouts}&focus=`, `/insurance/cases/{case_id}?focus=`, `/homecare?tab={appliances,stock,due,orders}&focus=`, `/settings`.
- 인증이 끝난 일반 GET 조회는 하나의 PostgreSQL 읽기 전용 반복 읽기 트랜잭션에서 처리한다. 세션 갱신과 별도 쓰기가 필요한 경로는 명시적으로 분리한다.
- `GET /api/v1/search?q=...` — 자산·계좌·카드·지출 계획·보험 계약/사건·가전·소모품 통합 검색. 가계별로 범위를 제한한 뒤 종류마다 최대 8건을 반환한다. `total`은 반환 항목 수다.
- `GET /api/v1/reports/annual?year=YYYY` — 연간 순자산 변화, 수입·상여, 카드 연회비, 의료비·보험 회수율, 월별/소유자별 집계

### 자산 · 계좌 · 월말 업데이트 · 비교
- `GET / POST /api/v1/assets`, `GET / PATCH / DELETE /api/v1/assets/{asset_id}`, `POST /api/v1/assets/{asset_id}/archive`
- `GET / POST /api/v1/accounts`, `GET / PATCH / DELETE /api/v1/accounts/{account_id}`, `POST /api/v1/accounts/{account_id}/reveal`
- `GET /api/v1/asset-months/{month}`, **`PUT /api/v1/asset-months/{month}/batch-values`** (초안 자동 생성·일괄 잔액 저장·선택 마감), `POST /api/v1/asset-months/{month}/{confirm,reopen}`
- **`GET /api/v1/household-comparison?from=YYYY-MM&to=YYYY-MM`** — 미확정 달 포함 실시간 월간 순자산 비교

- `PATCH /api/v1/accounts/{account_id}`에 연결 자산을 함께 수정할 때는 계좌의 `If-Match`와 `asset`의 `version`, 이름, 소유자, 합계 포함 여부를 보낸다. 한쪽 버전이 다르면 두 변경 모두 409로 거절한다.
- 월 최초 작성 시에는 버전과 작성본 ID를 생략한다. 기존 월을 일괄 수정할 때는 조회한 `revision_id`와 `If-Match`를 함께 보낸다. 확정 월은 이력을 남긴 새 작성본으로 정정한다. 버전 숫자가 같아도 이전 작성본 요청은 409다.
- 한 자산당 `input_amount_krw` 또는 `verify_carried=true` 중 하나만 지정한다. 명시한 `null`은 미입력, `"0"`은 확인한 0원이다. 이월 확인은 미확인 이월액에만 적용한다. `confirm=true`를 보내도 응답 `state`가 `confirmed`일 때만 마감한 것이다.
- 작성 대상은 그 달에 보유한 기간이 있는 자산이다. 홈·추이·실시간 비교는 각 월말의 보유 여부와 그때까지 확인한 최근 값을 사용한다. 양쪽 모두 보유했지만 한쪽 금액을 모르는 항목은 순자산 기여 증감도 `null`이다.

### 지출 계획 · 납부 캘린더 · 수입 · 카드
- `GET / POST /api/v1/expense-plans`, `GET / PATCH / DELETE /api/v1/expense-plans/{plan_id}`
- **`GET /api/v1/expense-plans/calendar?month=YYYY-MM`** — 월별 자동 납부 캘린더
- **`POST / DELETE /api/v1/expense-plans/{plan_id}/paid-check`** — 원탭 납부 체크/해제
- `GET / POST /api/v1/income`, `GET / POST /api/v1/income-planning/expected`, `GET / POST /api/v1/income-planning/bonuses`
- **`POST /api/v1/income-planning/expected/{record_id}/receive`** — 예상 수입을 그 달의 실제 수입으로 기록
- `GET / POST /api/v1/cards`, `PUT / DELETE /api/v1/cards/{card_id}/stored-details`, `POST /api/v1/cards/{card_id}/stored-details/reveal`

- `GET /api/v1/income/summary?month=YYYY-MM`은 목록 크기와 무관하게 실제 수입을 합산한다. `GET /api/v1/expense-plan-summary?as_of=YYYY-MM-DD`는 기준일에 유효한 계획을 월 환산한다.
- 수입 요약의 `expected_receipts`는 그 달에 이미 받은 예상 수입(`expected_income_id`)과 수입 기록(`cash_record_id`)의 짝이다. 짝 규칙은 [계산 규칙](domain-and-calculation-rules.md)에 있다.
- `receive`는 `Idempotency-Key`와 `period_month`를 요구하고, 응답은 수입 등록과 같다. `occurred_on`을 생략하면 월 단위 기록이 된다. `amount_krw`를 생략하면 예상 금액을 쓰며, 예상 금액도 모르면 422 `EXPECTED_AMOUNT_REQUIRED`다. `account_id`를 생략하면 이름이나 종류가 같은 최근 수입의 계좌를 아직 사용 중일 때만 이어 쓰고, `null`이면 계좌 없이 기록한다. 그 달에 받은 기록이 이미 있으면 409 `EXPECTED_ALREADY_RECEIVED`, 사용을 멈춘 예상 수입은 409 `EXPECTED_INCOME_INACTIVE`, 아직 오지 않은 달이나 날짜는 422 `INVALID_OCCURRED_DATE`다.
- 납부 체크의 POST와 DELETE는 모두 `Idempotency-Key`를 요구한다. 최초 체크는 일정에 존재하는 월만 허용한다. 수정 시 본문의 `check_id`, 해제 시 쿼리의 `month`와 `check_id`, 두 경우 모두 `If-Match`에 달력의 `check_version`을 사용한다. 같은 달에 지우고 다시 만든 체크에는 예전 취소 요청이 적용되지 않는다.
- `GET /api/v1/{accounts,cards}/{resource_id}/payment-links` 응답의 `plan_count`와 `active_card_count`로 연결 상태를 확인한다. `POST /api/v1/expense-plan-payment-switch/preview`에서 변경 영향과 제한을 확인한 뒤 `POST /api/v1/expense-plan-payment-switch/{plan_id}`에 동일 조건, `preview_digest`, 버전과 멱등키를 보낸다.

### 보험 · 의료 사건
- `GET / POST /api/v1/insurance/policies`, `POST /api/v1/insurance/policies/{policy_id}/reveal`, `/coverages`, `/premium-links`
- `GET / POST /api/v1/insurance/cases`, `GET /api/v1/insurance/cases/{case_id}/summary`, `/nodes`
- **`POST /api/v1/insurance/cases/{case_id}/quick-visit`** — 병원 진료 + 약국 노드와 양쪽 의료비를 한 번에 생성
- `GET / POST /api/v1/insurance/medical-expenses`, `GET / POST /api/v1/insurance/claims`, `GET / POST /api/v1/insurance/payouts`

- `GET /api/v1/insurance/cases/{case_id}/workspace`는 사건·정산과 진료 노드·비용·청구·지급의 첫 페이지를 함께 반환한다. 각 목록의 나머지는 기존 개별 API로 이어서 조회한다. 사건 목록의 `follow_up`은 청구 미연결, 서류 보완, 접수·심사, 결정액과 지급액의 차이, 반환액을 구분한다.
- 청구 생성에도 새 클라이언트는 멱등키를 보낸다. 지급·정정 등의 금전 이벤트는 원본을 가리키는 ID와 버전을 반환한다. 배분·명세 확인에는 해당 상세 조회를 사용한다.
- 의료비의 `refunded_krw`는 그 영수증에서 환불받은 돈이고, `claimed`는 취하하지 않은 청구가 그 영수증을 근거로 삼는지다. 지급이 끝났다는 뜻은 아니다. 사건 목록의 청구 미연결 건수도 취하한 청구를 빼고 센다.
- 사건으로 조회한 지급은 `case_amount_krw`에 그 사건의 배분액을, 청구로 조회한 지급은 `claim_amount_krw`에 그 청구의 배분액을 담아 원입금과 구분한다. `returns`는 보험사에 돌려준 돈의 ID·날짜·금액이며 취소한 반환은 뺀다. 목록과 상세의 `cases`에는 입금을 배분한 사건의 ID와 이름을 한 번씩 담는다. 청구 없는 수령도 실손·정액으로 배분할 수 있다. 상세 정정 전에 원본의 명세, 영수증 참조, 부담액과 결제수단을 읽어 유지한다.
- `POST /api/v1/insurance/medical-expenses/{resource_id}/refunds`는 비용 환불, `POST /api/v1/insurance/payouts/{resource_id}/returns`는 보험사 반환이다. 서로 다른 사건에 배분한 지급은 반환 대상 배분을 지정한다. 보험료 연결은 `/insurance/policies/{policy_id}/premium-links`에서 관리한다.

### 가전 · 소모품 · 첨부 문서 · 내보내기 · 활동
- `GET /api/v1/homecare/status`, `GET /api/v1/homecare/purchase-plan?through=YYYY-MM-DD`. 화면은 서울 오늘로부터 90일 뒤까지 양 끝을 포함한다. `shortage_quantity`는 실물 부족량, `additional_quantity`는 주문·예정 수량 반영 후 추가할 수량이다.
- 교체 취소는 `POST /api/v1/appliance-consumables/{link_id}/replacements/{replacement_id}/cancel`을 사용한다. 재고 이동의 `id`와 교체의 `replacement_id`는 서로 다르다.
- `GET / POST /api/v1/appliances`, `GET / POST /api/v1/consumables`, `POST /api/v1/consumables/{id}/stock-movements`
- `GET / POST /api/v1/appliance-consumables`, `POST /api/v1/appliance-consumables/{id}/replacements`, `POST .../cancel`
- `GET / POST /api/v1/consumable-orders`, `POST /api/v1/consumable-orders/{id}/{submit,receive,cancel}`
- `GET / POST /api/v1/documents`, `PUT /api/v1/documents/{id}/content` (PDF 50 MiB / 이미지 15 MiB), `GET /api/v1/documents/{id}/download`, `POST /api/v1/documents/{id}/delete`
- 첨부 요청의 바이트 수와 SHA-256은 업로드 원본 기준이다. 이미지 저장 완료 뒤 조회하는 `size_bytes`와 `checksum_sha256`은 메타데이터를 제거하고 재인코딩한 파일 기준이다. PDF는 원본 값이 유지된다. `mime_type`에 `image/heic`·`image/heif`를 보내면 `image/jpeg`로 저장한다. `original_name`의 확장자는 저장 형식에 맞춰 바꾸거나 붙인다. 열 때 비밀번호가 필요한 PDF는 `DOCUMENT_PASSWORD_REQUIRED`, 스크립트가 든 PDF는 `DOCUMENT_MALWARE`, 읽지 못한 PDF와 사진은 `DOCUMENT_UNSAFE`와 `DOCUMENT_IMAGE_UNSUPPORTED`(모두 422)로 거부한다. 용량 예약과 저장 완료 규칙은 [DB 모델](data-model.md)에 정리했다.
- `POST /api/v1/exports` (JSON/CSV/ZIP), `GET /api/v1/activity-events`, `GET /api/v1/audit-events`
- `activity-events`는 한 번의 저장을 한 줄로 돌려준다. `target_name`은 지금 이름, `target_path`는 그 기록을 보여 주는 화면(없으면 `null`), `related_count`는 같은 저장에서 같은 종류·같은 동작으로 바뀐 다른 기록 수다. 첨부는 저장이 끝난 파일과 그 삭제만 나오며 연결된 항목의 화면을 연다. 커서는 저장 단위로 이어진다. 홈의 `recent_activity`는 이 목록의 맨 위 5줄이고, `audit-events`는 모든 이벤트를 하나씩 돌려준다.

> v1의 `/api/v1/vault/*` 엔드포인트는 v2에서 제거되었습니다.
