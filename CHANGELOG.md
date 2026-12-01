# 변경 기록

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
