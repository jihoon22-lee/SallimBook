# 요구사항 추적표 (v2)

[제품 요구사항](product-requirements.md)의 R-01 ~ R-22에 대한 v2 구현 위치 및 자동 검증 근거를 연결합니다. [코드 리뷰 후속 검증](testing/household-review.md)에서 변경 전후 수치와 미검증 범위를 확인할 수 있습니다.

| ID | 요구사항 요약 | v2 구현 위치 | 검증 근거 |
|---|---|---|---|
| R-01 | 부부 2계정·공동 가계 1개 동등 권한 | `services/api/src/sallimbook/identity/`, `household/` | `pnpm test:database` (`test_identity`, `test_onboarding`) |
| R-02 | Android 앱 우선 + PC 웹 동일 React UI | `apps/client/src/`, `apps/client/src/platform/api.ts` (`unifiedFetch`) | `pnpm test:web` (Desktop + Pixel 7), `pnpm android:build` |
| R-03 | 홈 현황 대시보드 (자산·여유·할 일·활동) | `overview/service.py`, `features/dashboard/HomePage.tsx`, `DataReviewPage.tsx` | `test_household_overview`, `test_v2_features`, `v2-overhaul.spec.ts`, `test_household_workflows` |
| R-04 | 현재 자산·부채·소유자(`household_people`) 관리 | `assets/`, `household/`, `features/assets/AssetsPage.tsx`, `HoldingsSection.tsx` | `test_assets`, `test_household_people`, `test_v2_features`, `test_projection_boundaries` |
| R-05 | 월말 잔액 입력·마감·재개방 및 실시간 비교 | `assets/months`, `PUT /batch-values`, `GET /household-comparison`, `MonthlyBatchSection.tsx`, `LiveComparisonSection.tsx` | `test_asset_months`, `test_asset_comparison`, `test_v2_features`, `test_review_regressions` |
| R-06 | 은행·증권·개인연금·IRP 계좌 및 중복 합산 방지 | `accounts/`, `features/assets/AssetsPage.tsx`, `AccountSheets.tsx` | `test_accounts`, `test_asset_calculations`, `test_household_integrity` |
| R-07 | 월간 예상·실제 수입 및 상여 관리 | `income/`, `income_planning/`, `features/living/MoneyFlowPage.tsx`, `IncomeSheets.tsx` | `test_income`, `test_income_planning`, `browser_contract.py` |
| R-08 | 월 지출 계획·자동 납부 캘린더·원리금 구분 | `recurring/`, `GET /expense-plans/calendar`, `POST/DELETE /paid-check`, `ExpensePlanSheets.tsx`, `PaymentCalendarTab.tsx` | `test_expense_plans`, `test_recurring`, `test_v2_features`, `test_review_regressions` |
| R-09 | 카드 관리 및 결제수단 연결·변경 | `cards/`, `features/living/MoneyFlowPage.tsx`, `PaymentMethods.tsx` | `test_cards`, `test_payment_links`, `test_payment_switch`, `browser_contract.py` |
| R-10 | 민감 번호(카드·계좌·증권) 서버 필드 암호화 | `card_stored_details`, `accounts/reveal`, `insurance/policies/reveal` | `test_card_stored_details`, `test_accounts`, [위협 모델 리뷰](testing/threat-model-review.md) |
| R-11 | 패스키·세션·기기 관리 | `identity/`, `NativePasskeyActivity.kt`, `AuthProvider.tsx` | `test_passkeys`, `PasskeyPolicyTest.kt`, `AuthPolicyTest.kt` |
| R-12 | Android 선택형 생체 앱 잠금 & 브리지 경계 | `AppLockPolicy.kt`, `ApiBoundaryPolicy.kt`, `SallimBookAuthPlugin.kt` | `AppLockPolicyTest.kt`, `ApiBoundaryPolicyTest.kt` |
| R-13 | 보험 계약·보장·보험료 연결 및 약관 첨부 | `insurance/policies`, `features/insurance/InsurancePage.tsx`, `PremiumLinks.tsx` | `test_insurance_core`, `v2-overhaul.spec.ts`, `browser_contract.py` |
| R-14 | 보험 사건 → 진료/약국 트리 → 비용 기록 | `insurance/cases`, `POST /quick-visit`, `CaseWorkspacePage.tsx`, `VisitSheets.tsx` | `test_insurance_events`, `test_v2_features`, `browser_contract.py` |
| R-15 | 보험 청구·실제 지급/반환 정산 (중복 집계 방지) | `insurance/claims`, `insurance/payouts`, `CaseWorkspacePage.tsx`, `InsurancePayments.tsx`, `CasesTab.tsx` | `test_insurance_events`, `test_insurance_contract`, `test_household_workflows` |
| R-16 | 비공개 첨부 문서 (50 MiB PDF / 15 MiB 이미지) | `documents/validation.py`, `shared/DocumentSection.tsx` | `test_document_validation`, `test_documents`, `test_document_storage` |
| R-17 | 가전·보증 관리 및 영수증 첨부 | `homecare/appliances`, `features/homecare/HomecarePage.tsx`, `AppliancesTab.tsx` | `test_homecare`, `test_homecare_database`, `ReminderCadenceTest.kt` |
| R-18 | 소모품 재고·원탭 교체(5초 Undo)·구매 계획·주문 | `homecare/consumables`, `orders`, `HomecarePage.tsx`, `DueReplacementsTab.tsx`, `OrdersTab.tsx` | `test_homecare_database`, `test_consumable_orders`, `v2-overhaul.spec.ts`, `browser_contract.py` |
| R-19 | 멱등성·동시 수정 충돌(409)·스냅샷 불변식 | `Idempotency-Key`, `If-Match`, DB 제약조건, `platform/writePolicy.ts` | `test_access_idempotency`, `test_database`, `test_household_integrity`, `writePolicy.test.ts` |
| R-20 | 감사·부부 최근 활동 이력 (민감 평문 제외) | `audit/`, `activity/`, `MoreAndSettingsPages.tsx` | `test_audit`, `test_activity` |
| R-21 | 사용자 자료 내보내기 (JSON/CSV/ZIP, 평문 비밀 제외) | `exports/`, `MoreAndSettingsPages.tsx` | `test_exports`, `test_exports_encoding`, `test_readable_reports` |
| R-22 | 격리 배포·암호화 백업·복원 및 운영 검증 | `ops/` (4-컨테이너 구성), `tests/operations/` | `pnpm test:docs` (`tests/operations/test_operations.py`, 합성 백업·복구 검증 별도) |
