# 화면 명세 (v2 · 5-탭 IA)

SallimBook v2는 기존의 75개 분산 화면을 **5개 핵심 탭 + 원스톱 워크스페이스 + 2개 전용 허브(연간 리포트·전체 검색)**로 통합했습니다. 기존 v1 경로(`/accounts`, `/cards`, `/income`, `/fixed-payments`, `/appliances`, `/consumables` 등)는 모두 해당 v2 탭으로 안전하게 리다이렉트됩니다.

## 1. 내비게이션 구조 ([AppShell.tsx](../apps/client/src/app/AppShell.tsx))

- **모바일**: 상단 월 전환기 + 검색/테마 아이콘, 하단 5-탭 고정 내비게이션(`홈`, `자산`, `지출·수입`, `보험`, `생활·설정`).
- **데스크톱**: 좌측 사이드바(5개 탭 + 가전·소모품 / 연간 리포트 / 설정 바로가기 + `⌘K` 검색) + 상단 월 전환기·테마 전환.
- **오프라인 배너**: 네트워크가 끊기면 상단에 `오프라인 읽기 전용 모드예요` 배너와 마지막 동기화 시각을 표시합니다.

---

## 2. 탭별 화면 구성

### ① 홈 (`/`, [HomePage.tsx](../apps/client/src/features/dashboard/HomePage.tsx))
- **가족별 필터 칩**: `[전체 | 공동 | 나 | 배우자 | 가족]` 선택 시 순자산과 총자산/총부채를 즉시 재집계합니다.
- **순자산 히어로 + 12개월 추이**: 자산 구성 막대(`ShareBar`) + 터치/키보드 인터랙티브 12개월 순자산 차트(`TrendLineChart`).
- **이번 달 지출 계획 & 여유**: 예상 수입 대비 계획 지출·대출·저축 및 여유 금액(단일 카드).
- **오늘 챙길 일**: 교체 지연/예정 소모품, 보증 만료 임박 가전, 서류 보완 보험 청구, 잔액 업데이트 필요 항목을 카드로 안내하고 바로 이동합니다.
- **요약 타일 & 부부 최근 활동**: 투자·연금 수익률, 보험·카드 현황, 부부의 최근 5건 활동 피드.
- **Android 자동 동기화**: 홈 데이터 로드 시 홈 화면 위젯과 로컬 알림 리마인더를 자동 갱신합니다.

### ② 자산·계좌 (`/assets`, [AssetsPage.tsx](../apps/client/src/features/assets/AssetsPage.tsx))
세그먼트 탭: **`보유 목록 | 월말 업데이트 | 월간 비교`** + 가족별 필터 칩
- **보유 목록**: 은행·증권·개인연금·IRP 계좌(원탭 계좌번호 열람·복사)와 부동산·보증금·대출을 통합 표시. 계좌/자산 추가 시트에서 부모님 명의 선택 시 자동으로 `별도 관리(excluded)`가 기본 체크됩니다.
- **월말 업데이트**: 한 화면 인라인 일괄 잔액 입력 표. 항목별 `전월 유지` 원탭 버튼, 실시간 예상 순자산 미리보기, 하단 고정 `변경사항 일괄 저장` 바, 선택형 1클릭 `이 달 마감` / `마감 열기`.
- **월간 비교**: 마감하지 않은 작성 중 달도 즉시 비교 가능한 실시간 월간 순자산 증감 화면(`GET /api/v1/household-comparison`).

### ③ 지출·수입·카드 (`/living`, [MoneyFlowPage.tsx](../apps/client/src/features/living/MoneyFlowPage.tsx))
세그먼트 탭: **`지출 계획 | 납부 캘린더 | 수입·상여 | 카드 | 월별 흐름`** + 가족별 필터 칩
- **지출 계획**: 단일 지출 계획 목록 + 실시간 검색 + `due_day`(1~31일) 포함 추가 시트.
- **납부 캘린더**: 월별 납부 진행률 바와 항목별 **원탭 납부 체크/해제** (`POST/DELETE /paid-check`).
- **수입·상여**: 월 예상 수입, 해당 월 실제 수입 기록, 성과급·상여 목록(기존 `TAI`/`OPI` 보존).
- **카드**: 카드 선택 시 바텀시트에서 별도 암호 없이 원탭으로 4자리 그룹 카드번호·유효기간·CVC 열람/복사/수정.
- **월별 흐름**: 최근 12개월 수입 대비 지출·대출·저축 `DualBarChart`.

### ④ 보험·의료비 (`/insurance`, `/insurance/cases/:id`)
- **목록 화면 ([InsurancePage.tsx](../apps/client/src/features/insurance/InsurancePage.tsx))**: **`사건·청구 | 내 보험 계약 | 수령 내역`** + 가족별 필터 칩. 보험 계약 카드에서 증권번호 원탭 열람·복사 및 최대 50MB PDF 약관 첨부.
- **원스톱 사건 워크스페이스 ([CaseWorkspacePage.tsx](../apps/client/src/features/insurance/CaseWorkspacePage.tsx))**:
  - 상단 KPI 4종(순 의료비, 실제 수령 보험금, 최종 본인부담, 보험 회수율).
  - **`진료 + 약국 한 번에 추가`** 시트(병원·약국 노드와 양쪽 비용 동시 기록).
  - 진료·약국 트리, 영수증 자동 합산 청구 등록, 청구 카드에서 바로 **`보험금 수령 기록`**, 진단서·영수증 파일 첨부.

### ⑤ 생활·설정 (`/more`, `/homecare`, `/reports/annual`, `/settings`, `/activity`)
- **가전·소모품 ([HomecarePage.tsx](../apps/client/src/features/homecare/HomecarePage.tsx))**: **`오늘 교체 | 재고 | 구매·주문 | 가전`** 4-탭 통합. `지금 교체 완료` 원탭 기록 + **5초 `되돌리기` 토스트**, 재고 +1/-1, 90일 부족 소모품 주문·원탭 입고, 가전 영수증·설명서 첨부.
- **연간 결산 리포트 ([AnnualReportPage.tsx](../apps/client/src/features/reports/AnnualReportPage.tsx))**: 연도 전환기, 연간 순자산 증감·총 수입/상여·의료비 보험 회수율·카드 연회비 KPI, 12개월 순자산/현금흐름 차트, 가족·소유자별 순자산 비중.
- **설정 ([MoreAndSettingsPages.tsx](../apps/client/src/features/household/MoreAndSettingsPages.tsx))**: 가족 구성원 추가, 화면 테마(시스템/라이트/다크), Android 선택형 앱 잠금(ON/OFF + 1/3/5분 유예), 배우자 연결 코드, 패스키 등록, 전체 자료 ZIP 내보내기, 로그아웃.
