# 데이터베이스 모델 (v2 · `0030_document_reservation` 기준)

PostgreSQL 18 + SQLAlchemy 2 + Alembic을 사용합니다. 모든 가계 데이터 테이블은 `household_id`로 스코프를 격리하며, 금액은 `BIGINT` 또는 `NUMERIC` 정수 원 단위로 저장합니다.

## 이미지 정리와 용량 예약

[0030_document_reservation.py](../services/api/migrations/versions/0030_document_reservation.py)는 데이터 변경 없이 문서 저장 규칙을 수정한다. 파일을 쓰기 전에 별도 트랜잭션이 용량을 예약하므로, 이때 읽는 대기 문서에는 사용자가 올린 원본 크기가 남아 있다. 서버의 이미지 정리 결과가 더 작거나 커질 수 있다.

원본의 크기와 체크섬을 확인한 뒤 JPEG·PNG·WebP는 각각 최대 15 MiB 이내에서 다시 인코딩한다. HEIC는 등록할 때부터 JPEG로 적고 같은 방법으로 저장한다. 예약량과 가계·전체 한도는 실제 저장할 크기에 인증 태그 16바이트를 더해 계산한다. 대기 상태에서 저장 완료로 바꾸려면 같은 가계·문서·저장 키로 잡은 유효한 예약량과 실제 크기가 일치하고 활성 연결이 있어야 한다. 파일 형식은 바꿀 수 없으며 PDF는 원본 크기와 체크섬도 그대로 보존한다. 저장이 끝난 파일의 메타데이터와 예약 이력은 변경할 수 없다.

`0030`에서 `0029`로 되돌려도 기존 문서와 파일을 삭제하지 않는다. 크기가 바뀌는 새 이미지 업로드는 다시 실패할 수 있다. `0029`는 일방향 마이그레이션이다.

## 1. v2 스키마 주요 변경 (`0029_v2_overhaul`)

[0029_v2_overhaul.py](../services/api/migrations/versions/0029_v2_overhaul.py)는 기존 실데이터를 보존하면서 다음 변경을 수행하는 일방향 업그레이드입니다.

1. **구형 E2EE Vault 11개 테이블 제거**:
   - 활성 보관함 행이 있으면 마이그레이션을 안전 중단하는 가드 포함.
   - `vault_*` 11개 테이블을 삭제하고 카드 비밀은 `card_stored_details`(서버 AES-256-GCM 암호화) 단일 테이블로 유지.
2. **가족 소유자(`household_people`) FK 통합**:
   - `assets.owner_member_id`, `cards.owner_member_id`, `insurance_policies.policyholder_member_id`, `insurance_policies.insured_member_id`, `recurring_rule_versions.subject_member_id`가 모두 `household_people.id`를 참조하도록 백필 후 외래키를 전환했습니다.
   - 부부(`member`), 자녀(`child`), 부모님(`parent`), 기타(`other`) 모두 동일한 소유자/대상자 모델로 관리됩니다.
3. **자동 납부 캘린더 테이블 추가**:
   - `recurring_rule_versions.due_day` (`SMALLINT`, `1..31` 체크 제약) 추가.
   - `expense_plan_checks` 테이블 신설 (`(household_id, rule_id, month)` 유니크 제약으로 월별 원탭 납부 체크 기록).
4. **첨부 문서 확장**:
   - `documents` 및 `document_storage_reservations` 최대 크기를 PDF **50 MiB (`52,428,800` bytes)**, 이미지 **15 MiB (`15,728,640` bytes)**(서버 검증)로 설정하고 `image/webp` 허용. 가계 저장 할당량은 **1 GiB**, 전역 상한은 **4 GiB**입니다.
   - `document_links.target_kind`에 `recurring_rule`, `cash_record` 추가.
   - Pillow 재인코딩 후 `size_bytes`/`checksum_sha256` 갱신이 안전하도록 `protect_document()` DB 트리거 보완.
5. **성능 인덱스 14개 추가**:
   - `asset_month_values`, `cash_records`, `medical_expenses`, `insurance_claims`, `insurance_payouts`, `appliance_consumables`, `documents`, `audit_events` 등의 가계별 조회 경로에 복합 인덱스를 추가했습니다.

---

## 2. 핵심 테이블 그룹 요약

| 도메인 | 주요 테이블 |
|---|---|
| **인증·가계** | `households`, `users`, `household_members`, `household_people`, `devices`, `sessions`, `webauthn_credentials`, `household_invitations`, `household_connection_codes` |
| **자산·계좌** | `assets`, `accounts`, `asset_months`, `asset_month_revisions`, `asset_month_values` |
| **지출·수입·카드** | `cards`, `card_stored_details`, `recurring_rules`, `recurring_rule_versions`, `expense_plan_checks`, `obligations`, `settlements`, `cash_records`, `expected_incomes`, `bonus_awards` |
| **보험·의료** | `insurance_policies`, `insurance_coverages`, `insurance_policy_premium_links`, `insurance_cases`, `medical_nodes`, `medical_expenses`, `medical_refunds`, `insurance_claims`, `insurance_claim_expenses`, `insurance_payouts`, `insurance_payout_allocations`, `insurance_returns` |
| **가전·소모품** | `appliances`, `consumables`, `appliance_consumables`, `stock_movements`, `consumable_replacements`, `consumable_orders` |
| **문서·이력** | `documents`, `document_links`, `document_storage_reservations`, `idempotency_keys`, `audit_events`, `activity_events` |

---

## 3. 데이터 불변식

- **중복 합산 방지**: 계좌(`accounts`)는 반드시 1개의 금융 자산(`assets`)과 1:1 연결되며 계좌 잔액과 자산 평가액을 이중 합산하지 않습니다.
- **청구·지급 정합성**: 청구에 연결된 의료비는 청구 건수만큼 중복 합산하지 않으며, 보험금은 실제 수령과 반환의 순액으로 집계합니다.
- **월 마감 이력**: 마감(`confirmed`)된 월 스냅샷은 직접 덮어쓰지 않고 재개방(`reopen`) 리비전을 통해 정정 이력을 남깁니다.
- **스키마 검증**: `pnpm test:database` 실행 시 `alembic upgrade head` → 전체 PG18 통합 테스트 → `alembic check`로 모델과 마이그레이션의 일치를 검증합니다.
