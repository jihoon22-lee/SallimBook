# 개발 환경 (v2)

## 1. 도구 및 런타임 버전

| 항목 | 버전 | 비고 |
|---|---|---|
| Node.js | `24.18.x` | `.nvmrc` / `package.json` `engines` 기준 |
| pnpm | `9.15.9` | 워크스페이스 패키지 매니저 |
| Python | `3.14.x` (`uv`) | `services/api/pyproject.toml` & `uv.lock` 고정 |
| PostgreSQL | `18` (Docker) | 개발 DB `127.0.0.1:18744`, 테스트 DB `127.0.0.1:18745` |
| Android 빌드 | JDK `21` + Android SDK `36` | `JAVA_HOME`, `ANDROID_HOME` 명시적 지정 |

> 기존 PC/WSL의 다른 서버·컨테이너·DB·Tailscale 설정은 절대 건드리지 않으며, SallimBook 전용 포트(`18741~18745`)와 전용 Compose 프로젝트(`sallimbook-dev`)만 사용합니다.

---

## 2. 주요 의존성 구성

- **프론트엔드 (`apps/client`)**: React 19, React Router 7, Vite 8, Tailwind CSS v4 (`@tailwindcss/vite`), `@tanstack/react-query`, `lucide-react`, `pretendard`(동적 유니코드 서브셋), `@sallimbook/api-client`, Playwright.
- **백엔드 (`services/api`)**: FastAPI, SQLAlchemy 2, Alembic, psycopg 3, Argon2id, WebAuthn, `cryptography`(AES-256-GCM), `Pillow`, `pypdf`. (ClamAV·Tesseract 외부 의존성 제거)
- **Android (`apps/client/android`)**: Capacitor 8, Kotlin, OkHttp, AndroidX Biometric / Credential Manager / AppCompat, Gradle dependency lock.

---

## 3. 최초 설정 및 실행

```bash
pnpm install --frozen-lockfile
uv sync --project services/api --frozen
python3 scripts/setup_dev.py
pnpm db:up
pnpm db:migrate

# 별도 터미널에서 실행
pnpm dev:api   # http://127.0.0.1:18741
pnpm dev       # http://127.0.0.1:18742
```

---

## 4. 검증 명령 모음

```bash
# OpenAPI 스키마 & TS 클라이언트 동기화
pnpm api:generate

# 정적 검사 & 빌드
pnpm format:check
pnpm typecheck
pnpm lint
pnpm build
uv run --project services/api ruff check services/api/src

# 백엔드 & PG18 DB 통합 테스트 (Alembic upgrade + pytest + alembic check)
pnpm test:api
pnpm test:database

# 웹·모바일 E2E (Desktop Chrome + Pixel 7)
pnpm test:web

# Android 동기화 + Debug APK + Kotlin JVM 유닛 테스트
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export ANDROID_HOME="$HOME/Android/Sdk"
pnpm android:build

# 문서 링크·매니페스트 & 운영 도구 unittest
pnpm test:docs
```
