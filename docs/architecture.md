# SallimBook v2 아키텍처

## 1. 전체 구조

SallimBook은 **하나의 모노레포**와 **모듈형 단일 API**를 유지합니다. 마이크로서비스, Kafka, Celery, Redis, ClamAV/Tesseract 별도 컨테이너를 두지 않습니다.

```text
[ Android App (Capacitor 8 + WebView) ]        [ PC / Mobile Browser ]
          │                                               │
          │ SallimBookAuth.apiRequest                     │ fetch (Cookie + CSRF)
          │ (6-스레드 병렬 OkHttp + Keystore 토큰)        │
          └──────────────────────┬────────────────────────┘
                                 ▼
                  [ Caddy Reverse Proxy (HTTPS) ]
                    (API 2MB / 문서 업로드 55MB)
                        │                │
         ┌──────────────┘                └──────────────┐
         ▼                                              ▼
 [ Web Static (Vite) ]                     [ FastAPI Modular Monolith ]
                                            ├─ identity (인증·세션·패스키)
                                            ├─ household (가족 구성원)
                                            ├─ assets / accounts / months
                                            ├─ cards / income / expense_plans
                                            ├─ insurance (계약·사건·청구·수령)
                                            ├─ homecare (가전·소모품·주문)
                                            ├─ documents (Pillow + pypdf 검증)
                                            ├─ overview / search / reports / exports
                                            └──────────────┬──────────────┘
                                                           ▼
                                            [ PostgreSQL 18 + 비공개 암호화 스토리지 ]
```

---

## 2. 클라이언트 통합 구조 (Web & Android 단일 코드 경로)

- **단일 React UI**: `apps/client/src/`에서 Web과 Android가 100% 동일한 화면·상태·검증을 공유합니다.
- **통합 네트워크 레이어 ([api.ts](../apps/client/src/platform/api.ts))**:
  - `packages/api-client`의 OpenAPI 생성 클라이언트(`openapi-fetch`)에 `unifiedFetch`를 주입합니다.
  - **Web**: 브라우저 `fetch` + 쿠키 세션 + `X-CSRF-Token` 자동 주입 및 1회 재시도.
  - **Android**: `SallimBookAuth.apiRequest` 제네릭 프록시로 JSON 및 최대 55 MiB 바이너리(업로드/다운로드)를 병렬 처리.
  - 결과적으로 비즈니스 화면에는 `isNativeAuth()` 분기가 필요 없습니다.
- **상태 관리 & 오프라인 캐시**:
  - `@tanstack/react-query`로 서버 상태를 캐싱하고, [offlineCache.ts](../apps/client/src/platform/offlineCache.ts)가 비민감 읽기 전용 쿼리만 IndexedDB에 보존합니다.
  - 민감 열람(`/reveal`, `/stored-details`) 데이터는 오프라인 캐시에 절대 저장하지 않으며 로그아웃 시 캐시를 즉시 비웁니다.

---

## 3. Android 네이티브 경계

네이티브 Kotlin 코드는 **플랫폼 고유 기능 6가지**만 담당합니다. ([네이티브 브리지 계약](native-bridge-contract.md))

1. **인증 토큰 저장**: Android Keystore 기반 refresh token 보관 및 자동 갱신(단일 갱신 mutex).
2. **제네릭 병렬 HTTP 프록시**: 고정 HTTPS origin + `/api/v1/` 경로/헤더 검증([ApiBoundaryPolicy.kt](../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/auth/ApiBoundaryPolicy.kt))을 통과한 요청만 6-스레드 풀로 병렬 전달.
3. **선택형 생체 앱 잠금**: 기본 OFF, 설정 시 1분~1시간 유예(화면이 꺼져도 유지) + DayNight 커튼(WebView 상태 유지) + `FLAG_SECURE` 조건부 적용.
4. **민감 클립보드**: Android 13+ `EXTRA_IS_SENSITIVE` 플래그 복사.
5. **로컬 알림 리마인더**: `AlarmManager` + `NotificationChannel` 기반 소모품 교체·보험 서류 알림.
6. **홈 화면 위젯**: 순자산·월간 여유·할 일 요약 및 원탭 금액 숨김 토글.

---

## 4. 백엔드 성능 및 데이터 경계

- **읽기 경로**: Lock-free `REPEATABLE READ` 읽기 스냅샷과 `authenticate()`의 스로틀된 `last_seen_at` 갱신으로 대시보드·조회 병목을 제거했습니다.
- **쓰기 경로**: 모든 금전 이벤트·재고 이동·배치 저장은 `Idempotency-Key`와 낙관적 잠금(`If-Match` / 409)으로 중복·덮어쓰기를 방지합니다.
- **문서 처리**: 별도 스캐너/인스펙터 컨테이너 없이 API 내부에서 Pillow(EXIF/메타데이터 제거 재인코딩, 이미지 최대 15 MiB)와 `pypdf`(최대 50 MiB, 페이지 수 무제한, `/JavaScript`/`/JS`/`/Launch`/`/EmbeddedFile` 차단)로 검증한 뒤 암호화 저장합니다.
- **운영 배포**: `db`, `api`, `web`, `proxy` 4개 컨테이너 구성으로 유지하며, 호스트의 기존 서비스·DB·Tailscale과 완전히 격리된 프로젝트·네트워크·볼륨을 사용합니다.
