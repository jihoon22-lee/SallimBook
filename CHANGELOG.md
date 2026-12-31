# 변경 기록

## 2.2.1 — 휴대폰 아래 메뉴 (2026-12)

- 화면을 내릴 때 휴대폰 아래 메뉴 뒤로 글자가 비치지 않는다. 밝은 화면과 어두운 화면에 모두 적용했다.
- 설정의 로그인한 기기 목록에 `웹 브라우저`를 두 번 적지 않는다.
- **업데이트 주의**. Android 버전 코드는 30이다. DB와 API는 2.2.0과 같다. 2.2.0 APK를 설치하지 않았어도 2.1.2에서 바로 올릴 수 있다.

## 2.2.0 — 화면 정돈과 기능 연결, 편의 제한 조정 (2026-12)

- 모든 화면의 글자, 목록, 단추 모양을 하나로 맞췄다. 목록은 이름과 금액을 먼저 보여 주고 배지는 예외일 때만 붙인다. 누르는 곳을 넓히고 휴대폰에서 옆으로 넘치던 화면을 고쳤다. 휴대폰의 글자 크기를 키워도 금액이 끊기지 않는다.
- 홈은 순자산, 남는 돈, 곧 나갈 돈, 챙길 일, 최근 활동 순서로 보여 준다. 챙길 일, 최근 활동, 알림, 전체 검색을 누르면 해당 항목이 바로 열린다.
- 자산은 종류별로 묶어 소계를 보여 주고, 월말 금액은 `모두 전월 유지` 한 번으로 채운다. 항목 상세에서 그 계좌로 나가는 지출과 결제되는 카드를 본다.
- 납부 일정은 아직 내지 않은 것과 낸 것을 날짜순으로 나눈다. 들어올 수입은 예상 금액 그대로 한 번에 기록한다. 체크와 기록은 바로 되돌릴 수 있다. 지출 줄마다 결제수단을 적고, 카드 상세에서 그 카드로 나가는 지출을 본다.
- 보험 계약을 추가하면서 보험료 지출을 함께 만든다. 새 사건은 만들면 바로 열리고, 청구에는 아직 청구하지 않은 영수증을 미리 골라 둔다. 사건, 청구, 받은 보험금, 보험 계약을 서로 오간다.
- 소모품은 교체할 때가 된 순서로 보여 준다. 재고가 모자라면 산 수량을 더하고 교체까지 한 번에 적거나 살 목록에 담는다. 쓰지 않는 가전과 소모품을 보관할 수 있다.
- 카드번호, 계좌번호, 증권번호는 화면을 닫거나 앱이 잠길 때까지 보인다. 적던 카드번호는 다른 앱에 다녀와도 남는다. 복사한 번호는 3분 뒤에, 그때 다른 앱을 쓰고 있으면 앱으로 돌아왔을 때 클립보드에서 지운다.
- 앱 잠금은 화면이 꺼져도 고른 시간을 지킨다. 15분, 30분, 1시간을 추가했다.
- 편집이나 인쇄만 제한된 PDF, HEIC 사진, 확장자와 실제 형식이 다른 사진을 첨부할 수 있다. 첨부하지 못한 까닭을 구분해서 알려 준다. Android의 `촬영`이 카메라 대신 파일 선택 창을 열던 결함을 고쳤다. 첨부는 모두 시간과 메모리에 한도를 둔 별도 프로세스에서 읽는다. [결정 기록](docs/adr/everyday-viewing-and-attachments.md)을 참고한다.
- 계좌나 자산의 이름, 소유자, 종료일을 바꿔도 그달에 적어 둔 금액이 남는다. 월말 금액을 적는 동안 달이 바뀌어도 적던 내용이 사라지지 않는다. 지운 예상 수입과 상여를 다시 추가할 수 있고, 끝난 결제수단이 연결된 지출도 다른 내용을 고칠 수 있다.
- 병원에서 환불받은 돈은 청구할 금액에서, 보험사에 돌려준 돈은 돌려준 해의 받은 보험금에서 뺀다. 한 입금을 여러 청구에 나누면 청구마다 자기 몫을 보여 준다.
- **업데이트 주의**. Android 버전 코드는 29이다. DB 변경은 없고 `0030_document_reservation`을 그대로 쓴다. 서버를 먼저 올린 뒤 두 APK를 설치한다. 그 전까지 이전 앱도 새 서버에서 동작한다.

## 2.1.2 — 부부 동시 편집과 가계 기록 정산 (2026-12)

- 월 잔액 저장에 작성본 ID와 버전을 함께 확인한다. 재개방한 달의 이전 초안은 409로 거절하고 화면에서 변경된 값을 비교할 수 있다. 계좌와 연결 자산을 함께 수정해도 한쪽만 저장되지 않는다.
- 저장 응답이 끊기면 같은 세션에서 재시도 키를 유지하고, 오프라인에서 누른 버튼이 재연결 뒤 실행되지 않도록 했다. 납부 체크와 취소에도 버전과 회차를 확인한다.
- 공동 지분, 월말 보유 범위, 선택 월 지출, 100건을 넘는 실제 수입 합계를 바로잡았다. 정정할 때 상여 상세와 의료비 명세를 보존한다. 홈의 계산 근거와 가계 데이터 점검을 추가했다.
- 사건별 보험금 배분과 직접 수령, 환불·반환, 보험료 연결을 지원한다. 카드 결제계좌와 연결 계획 변경, 소모품 교체 취소와 90일 구매 계획도 개선했다.
- 홈과 보험 사건의 초기 요청을 줄이고, 월말 일괄 변경과 연간 결산의 중복 처리를 줄였다. [초기 코드 리뷰와 측정 결과](docs/testing/household-review.md)를 참고한다.
- **업데이트 주의**. Android 버전 코드는 28이다. 이미지 정리 후 크기가 달라지는 첨부를 처리하려면 DB를 `0030_document_reservation`까지 적용해야 한다. 기존 입력의 저장 여부를 확인하고 API·웹·두 APK를 같은 점검 시간에 갱신한다. 이전 앱의 기존 월 저장과 납부 취소 요청은 새 서버에서 거절된다.
- 업데이트 전후의 API 이미지로 이전 데이터 적용·복귀·재적용을 리허설하도록 운영 도구를 수정했다. Vite, semver와 OpenTelemetry API의 수정 버전을 잠금 파일에 반영했다.

## 2.1.1 — 보안·정합성·성능·테스트 전면 개선 (2026-12)

전체 4-영역(백엔드·프론트엔드·Android·운영) 코드리뷰를 바탕으로 보안 경계, 데이터 무결성, 실사용 버그, 테스트 피라미드, 렌더링/쿼리 성능을 일괄 보강했습니다.

- **보안 및 데이터 무결성 (P0)**:
  - **Android**: 앱 잠금 상태에서 잠금 설정 해제/재구성 차단(`APP_LOCKED`), `ApiBoundaryPolicy` 경로 정규화·`%` 인코딩·`/api/v1/auth/native` 접두사 차단, 홈 위젯 프라이버시 토글을 비공개 리시버(`android:exported="false"`)로 분리하고 잠금 중 금액 노출 및 `dueSummary` 마스킹 보강, API 30–32 민감 클립보드 플래그·SHA-256 다이제스트 기반 자동 삭제 및 `setRecentsScreenshotEnabled(false)` 적용, `parseSafeContentUri` 권한 화이트리스트 제한.
  - **백엔드**: PDF 액티브 스크립트 검사 fail-closed(탐색 한도 초과·간접 객체 예외·`/AA`·`/RichMedia`·`/XFA`·`/GoToE`·`/GoToR`·`/SubmitForm`·`/ImportData`) 및 Pillow `MAX_IMAGE_PIXELS` 모듈 초기화 고정, 운영 코드 `assert` 6건 전부 명시적 `ValueError`로 교체, `batch-values`/`quick-visit` `Idempotency-Key` 및 기존 월 `If-Match` 필수화, `verify_carried=True` 범위 변경 시 `owned_amount_krw` 오염 방지.
  - **프론트엔드**: 오프라인 IndexedDB에서 의료 사건 상세(`insurance/case`, `case-nodes`, `case-expenses`) 제외·`householdId` 태깅·로그아웃/초기화 세대 카운터 경합 제거, 계좌/카드/보험 평문 열람 30초 TTL 자동 마스킹 및 앱 잠금·화면 전환 시 즉시 제거, 시트 닫기 시 민감 입력 초기화, 프로토콜 상대 URL(`//`) 차단.
  - **운영**: `ops/backup.py` `os.umask(0o077)` 및 `0o600` 원자적 파일 생성으로 복구 시 권한 노출·TOCTOU 제거.
- **기능·동시성·운영 복원력 수정 (P1)**:
  - **백엔드**: 이미지 EXIF 재인코딩 멱등 재전송 허용, 내보내기 `image/webp` 확장자 지원, 지출 규칙 삭제 시 첨부 링크 FK 검사(`409 RULE_IN_USE`), 지출 캘린더 월중 버전 평가 및 월별 단일 행 유지, 자산 비교 월중 종료 자산 포함, 홈케어 예정일/활동 이벤트 중복·ID 정규화, 통합 검색 최신 버전 제목·계좌 연동 자산 SQL 필터링, 연간 리포트 실제 지급 기준 집계.
  - **Android**: `dropSession()` 잠금 외부 실행으로 AB-BA 데드락 제거, 불변 `AccessTokenState` 도입, `downloadFile` 응답 키(`sizeBytes`)·헤더·MediaStore 파일명 정합화, `requestId` 중복·잠금 검증, 고아 `.new` 파일 복구, `ReminderScheduler` `VISIBILITY_PRIVATE` 및 실제 예약 건수 반환.
  - **운영**: 릴리스 교체 후 `latest_backup()` `BACKUP_ANCHOR_CHANGED` 오탐 방지, `pg_isready -h 127.0.0.1` 명시, `db` `memswap_limit` 지정, 백업 타임아웃 1800s 상향 및 `ROLLBACK`/`pg_advisory_unlock` 예외 마스킹 방지, API Docker 빌드 컨텍스트에서 테스트/서명 스크립트 제외.
  - **프론트엔드**: 모달 스택 최상단 Escape·참조 카운트 스크롤 잠금, 리마인더 옵트인 키 통일, 다중 배분 보험금 수정 보존, 지출 계획 수정 시 연간/일주기 필드 지원, `EditCaseSheet` 백그라운드 리패치 덮어쓰기 방지, 409 충돌 시 자동 무효화, `requestWebReauth` 동시 호출 병합, `formatDateKo` `Asia/Seoul` 보정 및 `formatKrwCompact` 순수 `BigInt` 계산.
- **테스트 피라미드 및 CI 게이트**:
  - Node 24 네이티브 프론트엔드 단위 테스트(`pnpm test:unit`, 16건) 추가 및 CI `types-contract` 잡 편입, Playwright `testMatch` 분리.
  - 백엔드 DB 테스트 36개 함수(44건) `@pytest.mark.database` 마커 누락 해소(`pytest -m 'not database'` 0 skipped 달성), Android 단위 테스트(`ReminderSchedulerTest`, `RefreshDecryptFailureTest`, `AppLockPolicyTest`, `ApiBoundaryPolicyTest`) 보강.
- **성능·안정성·접근성**:
  - **백엔드**: `SignedKrwString`/`YearMonth` `TypeAdapter` 싱글톤 캐싱, 내보내기 키 로드 루프 외부 호이스팅, `get_trends()` 평가액 조회 범위 한정, `payment_switch_service` `plan_only` SQL `~exists` 필터링, OpenAPI 버전 `2.1.1` 동기화.
  - **프론트엔드**: `AppShell` `<OfflineBanner />` 분리, 4개 Context Provider(`Month`/`Theme`/`Toast`/`Auth`) `value` 메모이제이션, 라우트 단위 `RouteErrorBoundary` 도입, `observeAppResume` 400ms 쿨다운, `CaseWorkspacePage` `expensesByNodeId` 맵 사전 그룹핑, 첨부 업로드 `ArrayBuffer` 1회 재사용, `SegmentedTabs` 키보드 탐색 및 검색·카드·납부 체크 ARIA 라벨 보강.

---

## 2.1.0 — 안정성·정확성·운영·Android 전반 고도화 (2026-12)

v2 전면 개편 이후 실사용 피드백과 4-도메인 교차 감사를 바탕으로 백엔드 불변식, 프론트엔드 UX/CRUD, Android 네이티브 브리지, 운영·보안을 전반적으로 정비했습니다.

- **백엔드 불변식·정확성**:
  - 연간 결산(`GET /api/v1/reports/annual`)에서 보험금 실제 수령(`insurance_receipt`) 집계 누락, 카드 `started_on` 미래 연도 포함, 음수 순자산 증감 0원 클램핑 수정.
  - 월말 일괄 잔액 저장(`PUT /api/v1/asset-months/{month}/batch-values`)에 `If-Match` 낙관적 잠금, `Idempotency-Key` 멱등성, 마감월 재개방 감사 이력(`action="reopen"`), 부적격 자산 행 정리 보강.
  - 지출 캘린더(`GET /api/v1/expense-plans/calendar`)의 다개월 주기(`interval_count > 1`)·일 단위(`days`) 다중 회차(`occurrence_dates`)·유효기간(`[effective_from, effective_until)`) 정확도 개선 및 납부 체크 동시성(`before_version`)·활성 대상자 검증 보강.
  - 보험 빠른 방문(`quick-visit`) 멱등성 지원 및 읽기 스냅샷(`REPEATABLE READ`) 적용, 첨부파일 서버 측 크기 제한(이미지 15 MiB / PDF 50 MiB) 및 가계 할당량(1 GiB, 전역 4 GiB) 상향, 첨부 다운로드 lock-free 조회.
  - ZIP 전체 내보내기(`POST /api/v1/exports`)를 일반 로그인 세션에서 바로 실행할 수 있도록 개선(5분 재로그인 강제 해제)하고 읽기용 HTML에서 비로그인 가족(`household_people`) 이름 표시 보강.
- **프론트엔드 UX · CRUD · 오프라인**:
  - FastAPI 422 `FieldError`·네트워크·충돌 오류 한국어 메시지 통일, `BottomSheet`/`GlobalSearchModal` 포커스 트랩·접근성 보강, 목록 검색 `?focus=` 하이라이트 연결.
  - 보험 사건 워크스페이스 전면 보완: 청구 상태 라벨(`reviewing`/`decided`/`closed`) 수정, `RecordPayoutSheet` 금액 지우기/재입력 수정, 사건·진료노드·의료비·청구·수령 전 항목 수정/삭제 및 `EditCaseSheet` `diagnosis_note` 보존.
  - 연간 결산 상여 이중 합산 제거, 월말 마감 0건 편집 시 직접 마감 지원, 가전·소모품 수동 주기·재고 기준 `0`·주문 제출/취소 확인 보강.
  - 설정 화면에 비밀번호 변경·연결 기기 목록/다른 기기 로그아웃·패스키 목록/해제·인앱 비밀번호 재인증 모달(`runWithReauth`)·Android 옵트인 리마인더 토글 추가.
  - 콜드 스타트 오프라인 읽기 전용 모드(비민감 회원 스냅샷 + IndexedDB 캐시, 앱 잠금 존중, 민감 평문 제외).
- **Android 네이티브 (v2.1.0 · `versionCode 26`)**:
  - OkHttp 스트리밍 파일 다운로드(`Downloads/SallimBook` `MediaStore.Downloads`) 및 열기/공유 토스트 액션, 카메라 영수증 촬영(`FileProvider`).
  - 앱 잠금 생체 인증 라이프사이클 안정화(유예 변경 시 불필요 잠금 제거, `DEVICE_CREDENTIAL` 전환 시 프롬프트 유지, 오프라인/오류 상태 구분), `RefreshStore` 일시 오류 시 토큰 보호.
  - 옵트인 로컬 알림 리마인더(`BOOT_COMPLETED` 재등록 + 탭 딥링크 + 빈 목록 자동 취소), 민감 클립보드 60초 자동 삭제, 홈 위젯 다크 모드 및 로그아웃 시 초기화.
- **운영 · 의존성 보안 · CI 정리**:
  - 사문화된 v1 ClamAV/CVD 코드(`infra/documents/`, `ops/cvd_retention.py`, `ops/inspector_probe.py`) 및 `cvd-refresh.timer` 완전 제거.
  - 매일 `04:00 Asia/Seoul` 고아 첨부파일 정리 타이머(`document-cleanup.timer`) 추가, API 컨테이너 메모리 한도 `1024m` 상향, `ops/backup.py` `MAX_OBJECT` 50 MiB 지원, `ops/recovery.py` `card_stored_details` 복호화 검증 반영, `web`/`public`/`node` Compose healthcheck 추가.
  - `react-router` `7.18.7` 및 개발 의존성 취약점 패치(`pnpm audit` 취약점 0건).

---

## 2.0.3 — 세션 유지 기간 연장 (2026-12)

- 웹 세션 만료를 30일 미사용 / 최대 90일 슬라이딩 연장, Android 리프레시 토큰을 90일 슬라이딩 연장으로 확대하고 일시 네트워크 오류 시 로컬 세션 보존.

## 2.0.2 — 계좌번호 수정 충돌 및 실사용 수정 (2026-12)

- 계좌번호 미등록 계좌에 번호 추가 및 이름 동시 수정 시 `PATCH /accounts` 선행 호출로 409 버전 충돌 해결.
- 카드번호 4자리 그룹 마스킹 및 `X-SallimBook-People` 헤더·문서 업로드·ZIP 내보내기 실사용 버그 수정.

## 2.0.1 — 계좌번호 입력·자산 지분 단순화 (2026-12)

- 계좌 등록/수정 시 계좌번호 직접 입력·열람 지원, 자산 등록 UI에서 불필요한 가계 지분 항목 단순화.

---

## 2.0.0 — v2 전면 개편 (2026-12)

부부 실사용 피로도를 낮추고 성능·품질·디자인을 한 단계 끌어올린 전면 개편입니다. ([v2 전면 개편 ADR](docs/adr/v2-pragmatic-household-architecture.md))

- **보안·UX 단순화**:
  - 구형 E2EE 카드 보관함(11개 테이블) 및 Android 로컬 CVC 전용 화면을 폐기하고, 카드번호·유효기간·CVC·계좌번호·증권번호를 **서버 필드 암호화(AES-256-GCM + AAD)** 단일 경로로 통합.
  - Android 생체 앱 잠금을 **선택형(기본 OFF, 1/3/5분 유예, DayNight 커튼)**으로 전환.
  - ClamAV·Tesseract 및 `scanner`/`inspector` 컨테이너를 제거하고 앱 내 경량 검증(Pillow EXIF 제거 재인코딩 + `pypdf` 50 MiB 페이지 제한 없는 스크립트 차단)으로 단순화.
- **백엔드 성능 & 도메인 기능 (`0029_v2_overhaul`)**:
  - Lock-free `REPEATABLE READ` 읽기 스냅샷, 순수 ASGI 미들웨어, `overview` 배치 조회, 누락 인덱스 14개 추가.
  - 5개 도메인 소유자 FK를 `household_people`로 통합(부모님 자산 기본 별도 관리).
  - 월말 일괄 잔액 입력(`PUT /api/v1/asset-months/{month}/batch-values`), 미확정 실시간 월간 비교(`GET /api/v1/household-comparison`), 자동 납부 캘린더(`GET /api/v1/expense-plans/calendar`) & 원탭 체크, 보험 진료+약국 동시 입력(`POST /api/v1/insurance/cases/{case_id}/quick-visit`), 전체 검색(`GET /api/v1/search`), 연간 결산 리포트(`GET /api/v1/reports/annual`) 추가.
- **Android 네이티브 경량화 & 신규 기능**:
  - 도메인별 중복 정책·네이티브 화면 48+개 파일 제거 → 6-스레드 병렬 제네릭 `apiRequest` 프록시 단일화.
  - 민감 클립보드(`EXTRA_IS_SENSITIVE`), 로컬 알림 리마인더, 홈 화면 위젯(금액 숨김 토글), Release R8/리소스 축소 적용.
- **프론트엔드 현대화 & 5-탭 핀테크 UI**:
  - Tailwind CSS v4, TanStack Query + 비민감 읽기 전용 IndexedDB 오프라인 캐시, 동적 유니코드 서브셋 Pretendard 폰트, Vite 청크 분리 도입.
  - Web/Android 단일 `unifiedFetch` 클라이언트, 5-탭 IA(`홈`, `자산`, `지출·수입`, `보험`, `생활·설정`), 가족별 원탭 필터 칩, 터치·키보드 인터랙티브 차트, 원탭 소모품 교체 + 5초 되돌리기 토스트, `⌘K` 전체 검색, 라이트/다크/시스템 테마 전환 구현.

---

## 0.1.20 — 화면 다듬기 (#211)

- 밑줄 링크를 강조색 글씨 링크로, 진한 테두리 버튼을 옅은 테두리 버튼으로 정리.
- 월 선택을 한 줄의 둥근 컨트롤로 줄이고 모바일 하단 메뉴에 반투명 바탕 적용.

## 0.1.19 — 자산 흐름 대시보드 (#205)

- 홈 첫 영역에 등록 기준 순자산과 최근 12개월 추이, 투자·연금 원금 대비 수익률, 보험료 대비 수령 비율 표시 추가.
- 새 읽기 API `GET /household-trends`, `GET /insurance/summary` 및 마이그레이션 `0028_dashboard_inputs`.

## 0.1.16 ~ 0.1.18 — 등록 기록 중심 대시보드 & 신뢰성 개선

- 등록 기록 기반 홈 현황(`GET /household-overview`), 월 지출 계획(`0026_expense_plans`), 별도 암호 없는 카드 상세(`0025_card_stored_details`) 도입.
- 재시도 멱등성·동시 수정 충돌 보호 및 운영 복구 절차 보강.

## 0.1.0 ~ 0.x — 초기 설계 및 기초 구현

- React/Vite + Capacitor Android + FastAPI + PostgreSQL 기본 골격, 부부 계정·초대·패스키, 7대 가계 관리 도메인, 격리 배포 및 백업/복원 도구 구축.
