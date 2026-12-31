# SallimBook · 살림북

**부부가 함께 관리하는 우리 집 자산·지출·보험·생활 기록.**  
Android 앱을 중심으로, PC 웹에서도 완전히 동일한 React 기반 화면과 데이터를 다룹니다.

기준 버전 **v2.1.2** · 최근 개편: **2026-12** ([v2 전면 개편 ADR](docs/adr/v2-pragmatic-household-architecture.md))

---

## 핵심 기능

| 영역 | 주요 기능 |
|---|---|
| **홈 대시보드** | 순자산 히어로 + 12개월 터치/키보드 인터랙티브 차트, 가족별(`전체/공동/나/배우자/가족`) 원탭 필터, 이번 달 지출 계획 여유, 오늘 챙길 일, 부부 최근 활동 |
| **자산·계좌** | 은행·증권·개인연금·IRP 계좌(계좌번호 원탭 열람·복사)와 부동산·보증금·대출 통합 관리, **월말 일괄 잔액 입력(전월 유지 + 실시간 순자산 미리보기)**, **미확정 실시간 월간 비교** |
| **지출·수입·카드** | 단일 월 지출 계획 + **자동 납부 캘린더(원탭 납부 체크)**, 예상·실제 수입 및 상여, 카드번호·유효기간·CVC **별도 암호 없는 원탭 열람·복사·수정** |
| **보험·의료비** | 내 보험 계약(증권번호 열람 + 최대 50MB PDF 약관 첨부), **원스톱 사건 워크스페이스**(진료+약국 한 번에 추가, 영수증 자동 합산 청구, 청구에서 바로 수령 기록) |
| **가전·소모품** | 오늘 교체(원탭 교체 + 5초 되돌리기 토스트), 재고 빠른 입고/차감, 90일 부족 구매 계획·주문 입고, 가전 보증 및 서류 첨부 |
| **v2 편의 기능** | `⌘K` 전체 통합 검색, **연간 가계 결산 리포트**, **콜드 스타트 오프라인 읽기 전용 캐시**(민감 평문 제외), Android 스트리밍 파일 다운로드(`Downloads/SallimBook`)·카메라 영수증 촬영·옵트인 로컬 리마인더·홈 화면 위젯(다크 모드·금액 숨김 토글), 라이트/다크/시스템 테마 |

---

## 제품·보안 원칙

- **부부 2계정 · 1개 공동 가계**: 두 계정 모두 배우자·자녀·부모님 명의를 포함한 가계 전체 기록을 동등하게 조회·등록·수정합니다. 소유자/대상자는 `household_people`로 통합하며 부모님 자산은 기본 별도 관리(항목별 변경 가능)입니다.
- **실용적이고 안전한 단일 보안 경로**:
  - 카드번호·유효기간·CVC·계좌번호·보험증권번호는 별도 보관함 암호 없이 **서버 필드 암호화(AES-256-GCM + AAD)**로 저장하며, 로그인된 부부 세션에서 즉시 열람·복사·수정합니다. (일반 목록·오프라인 캐시·로그·내보내기에는 평문 제외)
  - Android 생체 앱 잠금은 **선택형(기본 OFF)**이며 설정에서 1분~1시간 유예로 켤 수 있습니다.
  - 첨부 서류는 앱 내 경량 검증(JPEG·PNG·WebP·HEIC의 EXIF 제거 재인코딩 + `pypdf` 50 MiB 페이지 제한 없는 스크립트/실행 차단)으로 처리합니다. (ClamAV/Tesseract 별도 컨테이너 없음)
- **스냅샷 기반 자산 관리**: 상세 거래 원장을 두지 않으며, 입력한 수입·보험금·납부 체크로 월별 자산 잔액을 자동 가감하지 않습니다.

---

## 기술 스택

| 계층 | 기술 |
|---|---|
| **프론트엔드** | React 19, TypeScript 5.9, Vite 8, **Tailwind CSS v4**, **TanStack Query** + IndexedDB 읽기 전용 캐시, Lucide Icons, 동적 서브셋 Pretendard, OpenAPI 생성 클라이언트(`@sallimbook/api-client`) |
| **Android** | Capacitor 8 + 슬림 Kotlin 네이티브 모듈 (Android Keystore 토큰, 6-스레드 병렬 제네릭 `apiRequest` 프록시, 선택형 DayNight 앱 잠금, 민감 클립보드, 로컬 알림, 홈 위젯, Release R8 축소) |
| **백엔드** | Python 3.14, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 18, Pillow, pypdf |
| **운영** | Docker Compose (4-컨테이너: `db`, `api`, `web`, `proxy`) + Caddy (2MB API / 55MB 업로드 제한) + 암호화 백업·복원 |
| **검증** | pytest + PG18 DB 통합 테스트, Python unittest, ESLint/Prettier/TypeScript, Playwright (Desktop + Pixel 7 모바일), Kotlin JVM 유닛 테스트 & Android Gradle 빌드 |

---

## 로컬 개발 & 검증 명령

Node `24.18.0`, pnpm `9.15.9`, Python `3.14` (`uv`), Android 빌드용 JDK 21을 사용합니다. 모든 로컬 명령은 SallimBook 전용 포트(`18741~18745`)를 사용하며 호스트의 다른 서비스·DB·Tailscale 설정을 변경하지 않습니다.

```bash
# 1. 의존성 설치 및 개발 DB 시작
pnpm install --frozen-lockfile
uv sync --project services/api --frozen
python3 scripts/setup_dev.py   # 최초 1회: .env 초기화
pnpm db:up                     # 개발 DB (127.0.0.1:18744)
pnpm db:migrate

# 2. API & 프론트엔드 개발 서버 실행
pnpm dev:api                   # http://127.0.0.1:18741
pnpm dev                       # http://127.0.0.1:18742
```

### 주요 검증 명령

```bash
pnpm api:generate              # OpenAPI 스키마 및 TS 클라이언트 재생성
pnpm format:check              # Prettier 검사 (자동 정리: pnpm format)
pnpm typecheck                 # TypeScript 전체 검사
pnpm lint                      # ESLint (React Hooks + jsx-a11y, 경고 0개)
pnpm build                     # 프로덕션 Vite 빌드
pnpm test:api                  # FastAPI 단위 테스트
pnpm test:database             # PG18 일회용 DB(18745) 마이그레이션 + 전체 통합 테스트 + alembic check
pnpm test:web                  # Playwright E2E (Desktop Chrome + Pixel 7 모바일)
pnpm test:unit                 # 금액·커서·캐시·입력 재시도 단위 시험
pnpm test:docs                 # 문서 링크/매니페스트 검증 + 운영·도구 unittest

# Android 빌드 & 단위 테스트
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export ANDROID_HOME="$HOME/Android/Sdk"
pnpm android:build             # Vite 빌드 + Capacitor sync + Debug APK + Kotlin 유닛 테스트
```

---

## 핵심 문서 안내

| 문서 | 설명 |
|---|---|
| [AGENTS.md](AGENTS.md) | 사람 개발자와 AI 에이전트 공통 개발 지침 |
| [v2 아키텍처 ADR](docs/adr/v2-pragmatic-household-architecture.md) | v2 전면 개편의 12가지 핵심 결정 사항 |
| [아키텍처](docs/architecture.md) | 전체 시스템 구성, 4-컨테이너 배포, 통합 브리지 구조 |
| [제품 요구사항](docs/product-requirements.md) | 필수 기능 범위 및 요구사항 목록(R-01~R-22) |
| [도메인·계산 규칙](docs/domain-and-calculation-rules.md) | 순자산·월간 비교·대출 원리금·보험 정산·재고 계산 규칙 |
| [DB 모델](docs/data-model.md) | 테이블, 관계, `0030_document_reservation` 스키마 기준 |
| [API 계약](docs/api-contract.md) | REST API 엔드포인트, 오류 코드, OpenAPI 생성 규칙 |
| [화면 명세](docs/screen-specifications.md) | 5-탭 IA 및 핵심 사용자 흐름 |
| [디자인 시스템](docs/design-system.md) | Tailwind v4 토큰, 라이트/다크 팔레트, 컴포넌트 규칙 |
| [보안·인증](docs/security-authentication.md) | 인증, 서버 필드 암호화, 선택형 앱 잠금, 오프라인 캐시 경계 |
| [네이티브 브리지 계약](docs/native-bridge-contract.md) | Android `SallimBookAuth` 플러그인 인터페이스 및 보안 경계 |
| [운영·백업 런북](docs/operations-runbook.md) | 격리 배포, 암호화 백업·복원, 마이그레이션·롤백 절차 |
| [v2.1.1 코드 리뷰 후속 검증](docs/testing/household-review.md) | 재현한 오류와 수정 근거, 성능 비교, 출시 전 검증 범위 |
| [전체 문서 목차](docs/README.md) | 모든 설계 문서와 ADR 안내 |
