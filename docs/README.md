# SallimBook 문서 안내

현재 저장소는 **SallimBook v2** 기준으로 정리되어 있습니다. 중복되거나 폐기된 v1 작업 일지와 구형 E2EE 보관함 문서는 제거하고, 실제 코드와 일치하는 핵심 설계·운영 문서만 유지합니다.

## 1. 시작 및 제품 원칙

| 문서 | 설명 |
|---|---|
| [README.md](../README.md) | 프로젝트 개요, 기술 스택, 로컬 개발·검증 명령 |
| [AGENTS.md](../AGENTS.md) | 개발자·에이전트 공통 작업 규칙 및 불변식 |
| [CHANGELOG.md](../CHANGELOG.md) | 주요 버전별 변경 이력 |
| [제품 요구사항](product-requirements.md) | 필수 도메인 범위 및 요구사항 정의(R-01~R-22) |
| [도메인·계산 규칙](domain-and-calculation-rules.md) | 순자산, 소유자 합계, 월간 비교, 보험 정산, 소모품 재고 규칙 |
| [월 지출 계획 안내](expense-plans.md) | 단일 지출 계획 및 납부 캘린더 모델 |
| [보험 사건 흐름](insurance-workflows.md) | 사건 → 진료/약국 트리 → 청구 → 지급 정산 워크플로 |

## 2. 아키텍처 · API · 데이터 · UI

| 문서 | 설명 |
|---|---|
| [아키텍처](architecture.md) | 모듈형 단일 API, 4-컨테이너 운영, 통합 `unifiedFetch` 구조 |
| [DB 모델](data-model.md) | PostgreSQL 18 스키마, 제약조건, `0030_document_reservation` 기준 |
| [API 계약](api-contract.md) | REST API 엔드포인트, 멱등성·충돌(409), OpenAPI 생성 흐름 |
| [네이티브 브리지 계약](native-bridge-contract.md) | Android `SallimBookAuth` 제네릭 `apiRequest` 및 네이티브 기능 계약 |
| [화면 명세](screen-specifications.md) | 5-탭 IA, 원스톱 사건 워크스페이스, 연간 리포트, 전체 검색 |
| [디자인 시스템](design-system.md) | Tailwind CSS v4, 틸/슬레이트 팔레트, 다크 모드, 차트·컴포넌트 규격 |

## 3. 보안 · 테스트 · 운영

| 문서 | 설명 |
|---|---|
| [보안·인증](security-authentication.md) | 인증, 서버 AES-256-GCM 필드 암호화, 선택형 앱 잠금, 오프라인 캐시 경계 |
| [위협 모델 리뷰](testing/threat-model-review.md) | v2 실용적 가계 보안 모델 및 신뢰 경계 정리 |
| [테스트·인수 기준](testing-and-acceptance.md) | 계산 검증 예제 및 계층별 테스트 기준 |
| [가계 기록 정확성 및 성능 검증](testing/household-review.md) | v2.1.1 코드 리뷰, 개선 전후 측정과 재현 방법 |
| [Android CI 안내](testing/android-ci.md) | Android 빌드·테스트 CI 구성 |
| [개발 환경](development-environment.md) | 도구 버전, 로컬 포트, 의존성 관리 |
| [배포·백업·운영 설계](deployment-backup-operations.md) | 격리 배포, 백업·복원, APK 서명 정책 |
| [운영 도구 실행 런북](operations-runbook.md) | 배포/백업/복원/마이그레이션 CLI 실행 절차 |

## 4. 계획 · 추적 · 의사결정 기록 (ADR)

- [주요 결정·리스크·남은 과제](decisions-risks-open-items.md)
- [로드맵·마일스톤](roadmap-and-milestones.md) · [요구사항 추적표](requirements-traceability.md)
- [향후 연동 구상](future-integrations.md) · [월 계획 일괄 가져오기](expense-plan-import.md)
- [저장소 게시 안내](repository-publishing.md) · [참고 자료](references.md)

### 주요 ADR (`docs/adr/`)

- **[v2-pragmatic-household-architecture.md](adr/v2-pragmatic-household-architecture.md)** — v2 전면 개편 핵심 아키텍처 결정 (최우선 기준)
- [passwordless-card-details.md](adr/passwordless-card-details.md) — 별도 암호 없는 서버 필드 암호화 카드 상세
- [everyday-viewing-and-attachments.md](adr/everyday-viewing-and-attachments.md) — 번호 열람·앱 잠금 유예·첨부 형식 제한 조정
- [dashboard-first-household-status.md](adr/dashboard-first-household-status.md) · [household-flow-dashboard.md](adr/household-flow-dashboard.md) — 대시보드 우선 홈 및 월간 흐름
- [household-people.md](adr/household-people.md) — 가족 구성원(`household_people`) 통합 소유자 모델
- [android-web-shared-ui.md](adr/android-web-shared-ui.md) · [client-implementation-and-tests.md](adr/client-implementation-and-tests.md) — Android/웹 단일 React UI 및 클라이언트 구성
- [authoritative-server-online-first.md](adr/authoritative-server-online-first.md) · [snapshot-first-not-ledger.md](adr/snapshot-first-not-ledger.md) — 서버 권위 모델 및 스냅샷 우선 원칙
- [auth-domains-and-recovery.md](adr/auth-domains-and-recovery.md) · [mobile-first-start.md](adr/mobile-first-start.md) · [private-network-and-app-identity.md](adr/private-network-and-app-identity.md) — 인증·온보딩·사설망 경계
- [insurance-case-and-payment.md](adr/insurance-case-and-payment.md) · [insurance-misregistration.md](adr/insurance-misregistration.md) · [late-insurance-records.md](adr/late-insurance-records.md) — 보험 사건·정산 규칙
- [react-diagnostics.md](adr/react-diagnostics.md) — React ESLint/진단 규칙
