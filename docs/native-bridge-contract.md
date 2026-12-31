# Android 네이티브 브리지 계약 (v2)

이 문서는 Capacitor 플러그인 `SallimBookAuth`([definitions.ts](../plugins/sallimbook-auth/src/definitions.ts), [SallimBookAuthPlugin.kt](../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/auth/SallimBookAuthPlugin.kt))의 v2 계약을 정의합니다.

## 1. 설계 원칙

SallimBook은 출처와 최상위 프레임을 검증하는 WebMessageListener만 사용합니다. Capacitor 8은 HTTP·쿠키 덮어쓰기가 꺼져 있어도 두 선택 기능의 JS 인터페이스 등록을 요청합니다. 고정된 각 플러그인 클래스와 이름이 모두 일치할 때는 이를 설치하지 않고 계속 시작합니다. `androidBridge` 레거시 대체 경로 또는 그 밖의 등록 요청이 있으면 로드를 중단합니다. 계측 시험은 두 선택 기능이 실제 WebView에 노출되지 않았는지도 확인합니다.

- **단일 제네릭 프록시**: 도메인별 네이티브 스키마 이중 검증과 전용 네이티브 폼 화면을 제거하고, 모든 업무 API는 `apiRequest` 한 경로로 통과합니다.
- **병렬 실행 & 단일 토큰 갱신**: `NativeAuthSession`은 6-스레드 풀(`Executors.newFixedThreadPool(6)`)로 최대 16개 동시 호출을 처리하며, `401` 시 `refreshLock` mutex로 refresh token을 1회만 회전시킨 뒤 요청을 자동 재시도합니다.
- **엄격한 경계 정책 ([ApiBoundaryPolicy.kt](../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/auth/ApiBoundaryPolicy.kt))**:
  - 빌드 시 고정된 HTTPS origin(`sallimbookApiOrigin`)만 허용합니다.
  - 경로는 `/api/v1/`로 시작해야 하며 `..` 경로 이탈과 `/api/v1/auth/native/refresh` 직접 호출을 차단합니다.
  - 허용 헤더 화이트리스트(`Accept`, `Content-Type`, `If-Match`, `Idempotency-Key`, `X-SallimBook-People`, `X-Step-Up-Token`) 외 임의 헤더와 `Authorization`/`Cookie` 주입을 거부합니다.
  - 바이너리 요청/응답은 문서 업로드·다운로드 및 내보내기 경로에서 최대 64 MiB까지 허용하며, 대용량 파일 다운로드는 `downloadFile`이 OkHttp 스트리밍으로 `MediaStore.Downloads/SallimBook`에 직접 저장합니다.

---

## 2. 플러그인 메서드 목록

### API 프록시 및 파일 다운로드
| 메서드 | 용도 |
|---|---|
| `apiRequest({ method, path, headers?, bodyText?, bodyBase64?, responseAsBase64?, requestId? })` | 인증 토큰 자동 첨부 + 401 자동 갱신 재시도가 포함된 범용 API 호출 (최대 32개 대기열) |
| `cancelApiRequest({ requestId })` | 진행 중인 `apiRequest` OkHttp 호출 취소 |
| `downloadFile({ method, path, headers?, bodyText?, fileName, mimeType? })` | 인증 스트리밍 다운로드 후 `Downloads/SallimBook` 저장 (`uri`, `displayName`, `sizeBytes` 반환) |
| `openDownloadedFile({ uri, mimeType })` / `shareDownloadedFile({ uri, mimeType, title? })` | 저장된 다운로드 파일 열기(`ACTION_VIEW`) 및 공유(`ACTION_SEND`) |

### 인증 · 온보딩 · 패스키
| 메서드 | 용도 |
|---|---|
| `getSession()` / `getSetupStatus()` | 기기 인증 모듈 사용 가능 여부와 로컬 세션 존재 여부만 확인, 초기 가계 설정 가능 여부 조회 |
| `createHousehold()` / `connectHousehold()` / `createConnectionCode()` | 최초 가계 생성 및 8자리 배우자 연결 코드 흐름 |
| `login()` / `loginWithPasskey()` / `logout()` | 비밀번호·패스키 로그인 및 로그아웃(로컬 토큰·위젯·알림 즉시 파기) |
| `reauthenticate()` / `changePassword()` / `revokeOtherDevices()` | 재인증, 비밀번호 변경, 다른 기기 세션 일괄 해제 |
| `acceptInvitation()` / `createInvitation()` / `createInvitationWithPasskey()` | 초대 코드 수락 및 생성 |
| `registerPasskey()` / `revokePasskey()` / `revokeDeviceWithPasskey()` | Android Credential Manager 패스키 관리 |

앱 시작 시 잠금 해제 여부를 먼저 확인한다. `getSession()`의 `{ available, hasLocalSession }`은 로컬 상태이며 인증 성공으로 취급하지 않는다. 로컬 세션이 있으면 공통 API 클라이언트가 `GET /api/v1/me`를 한 번 요청해 계정을 확인한 뒤 홈을 불러온다. 네트워크가 끊긴 경우에만 기존 읽기 전용 캐시를 사용할 수 있다. 잠금 확인 실패, 세션 없음, 인증 거부에는 캐시를 열지 않는다.

### 선택형 앱 잠금 (기본 OFF)
| 메서드 / 이벤트 | 용도 |
|---|---|
| `getAppLock()` | `{ enabled, locked, graceMillis }` 현재 잠금 설정·상태 조회 |
| `setAppLockSettings({ enabled, graceMillis? })` | 앱 잠금 켜기/끄기 및 유예 시간(1·3·5·15·30분·1시간, 1분~1시간으로 제한) 저장. 화면이 꺼져도 유예를 지킨다 |
| `lockApp()` | 앱 잠금 활성화 상태에서 즉시 잠금 |
| `addListener("appLockChanged", cb)` | 잠금 상태 변경 알림 (WebView React 상태를 파괴하지 않는 오버레이 커튼) |

### 플랫폼 편의 기능
| 메서드 / 이벤트 | 용도 |
|---|---|
| `copySensitiveText({ text, label? })` | Android 13+ `ClipDescription.EXTRA_IS_SENSITIVE` 민감 클립보드 복사. 3분 뒤, 그때 다른 앱을 쓰고 있으면 앱으로 돌아왔을 때 지움 |
| `getNotificationPermission()` / `requestNotificationPermission()` | Android 13+ 알림 권한(`POST_NOTIFICATIONS`) 확인 및 요청 |
| `scheduleReminders({ items })` | `AlarmManager` 기반 소모품 교체·보험 서류 로컬 알림 예약(`BOOT_COMPLETED` 재등록, 빈 목록 시 자동 취소) |
| `updateWidgetData({ netWorth, margin, dueSummary, updatedLabel })` | 4x2 홈 화면 위젯([SallimWidgetProvider.kt](../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/widget/SallimWidgetProvider.kt)) 갱신 (다크 모드·금액 숨김 토글 지원) |
| `addListener("deepLink", cb)` | 로컬 알림 탭 시 앱 내부 경로(`/homecare`, `/insurance` 등) 이동 전달 |

### 매일 알림과 세션

알림은 사용자가 직접 켠 기기에서 최근 조회한 가계 현황을 바탕으로 예약한다. 소모품 교체는 서울 09시, 보험 서류 보완은 09시 5분을 기준으로 한다. 백그라운드에서 서버를 자동 조회하지 않는다. 알림 본문은 건별 진료·계좌 정보 없이 최근 확인한 내역을 안내한다.

수신 시 예약 ID와 예정 시각이 현재 예약과 모두 일치하면 다음 알림을 예약한다. 늦거나 중복된 전달, 해제된 예약은 다시 만들지 않는다. 재부팅·앱 교체·시각 변경 시 남아 있는 항목을 복구한다. 세션이 없거나 알림 권한이 꺼져 있으면 예약하지 않는다. 사용자가 끄거나 로그아웃하면 예약과 표시를 지운다. 전화기의 절전 상태에 따라 실제 도착 시각은 달라질 수 있다.

JVM에서는 윤년을 포함한 7일간의 다음 시각, 중복 전달, 해제와 재부팅 복구를 계산해 검증한다. 실기기 인수에서는 권한 부여·철회, 앱 종료 후 수신, 절전, 재부팅, 로그아웃, 위젯과 알림 탭 이동을 따로 검증한다.
