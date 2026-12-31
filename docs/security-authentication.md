# 보안 및 인증 정책 (v2)

## 1. 계정 및 세션 모델

- **부부 2계정 · 공동 가계 1개**: 두 계정(`owner`, `partner`)은 배우자·자녀·부모님 명의를 포함한 가계 전체 기록에 동등한 읽기/쓰기 권한을 가집니다.
- **웹 인증**: `HttpOnly` + `Secure` + `SameSite` 세션 쿠키와 `X-CSRF-Token` 이중 검증을 사용합니다. ([api.ts](../apps/client/src/platform/api.ts)가 변경 요청에 CSRF 토큰을 자동 주입하고 1회 재시도합니다.) **30일 미사용 시 만료 · 최대 90일 유지** 정책이며, 활동 시 세션 만료 시각과 쿠키 `Max-Age`가 자동으로 연장됩니다.
- **Android 네이티브 인증**: Android Keystore에 refresh token을 암호화 보관하며, 일반 웹 상태에 토큰을 노출하지 않습니다. 리프레시 토큰은 **90일 유지(사용 시 자동 연장)**되며, 일시적 네트워크 끊김이나 백그라운드 전환 시 로컬 세션을 지우지 않고 유지합니다.
- **패스키 (WebAuthn)**: PC 브라우저와 Android Credential Manager 모두 지원하며 비밀번호와 병행 사용합니다.

---

## 2. 민감 번호 보호 (서버 필드 암호화 단일 경로)

구형 E2EE 카드 보관함(11개 테이블) 및 Android 로컬 CVC 전용 화면은 v2에서 폐기했습니다.

- **대상 필드**: 카드번호(PAN)·유효기간·CVC, 계좌번호, 보험증권번호.
- **암호화 방식**: 서버에서 **AES-256-GCM + AAD (`household_id`, `entity_id`, `field`)**로 암호화하여 PostgreSQL에 저장합니다. (종단간 암호화 E2EE가 아닙니다.)
- **열람·수정·내보내기 UX**: 로그인된 부부 세션에서 전용 reveal/수정 API(`POST /api/v1/cards/{id}/stored-details/reveal`, `POST /api/v1/accounts/{id}/reveal`, `POST /api/v1/insurance/policies/{id}/reveal`)와 전체 자료 ZIP 내보내기(`POST /api/v1/exports`)를 별도 보관함 암호나 5분 재로그인 없이 즉시 사용할 수 있습니다. 비밀번호 변경·다른 기기 해제·패스키 삭제 같은 계정 보안 변경만 인앱 비밀번호 재인증 모달(`runWithReauth`)로 확인합니다.
- **비노출 경계**:
  - 일반 목록 API는 마스킹된 값(`masked_number`, `last_four`, `has_stored_details`)만 반환합니다.
  - 서버 요청/응답/예외 로그, 감사 로그, 사용자 내보내기(JSON/CSV/ZIP), IndexedDB 오프라인 캐시에는 민감 평문을 절대 포함하지 않습니다.
  - Android에서 민감 번호 복사 시 `ClipDescription.EXTRA_IS_SENSITIVE` 플래그를 적용하고 3분 뒤 클립보드에서 지웁니다. 그때 다른 앱을 쓰고 있으면 앱으로 돌아왔을 때 지우며, 그사이 다른 내용을 복사했으면 건드리지 않습니다.
  - 열람한 번호와 입력 중인 번호는 그 시트를 닫거나 앱이 잠길 때까지 유지됩니다. 다른 앱에 다녀와도 지우지 않습니다. ([열람·잠금·첨부 제한 조정](adr/everyday-viewing-and-attachments.md))

---

## 3. 앱 잠금 (선택형 · 기본 OFF)

- **기본값**: Android 앱 잠금은 기본적으로 **꺼져(OFF)** 있어 일상 진입 마찰을 없앴습니다.
- **활성화 시 동작**: 설정에서 켜면 유예 시간을 1분·3분·5분·15분·30분·1시간 중에서 고릅니다. 앱이 보이지 않게 된 때부터 재며, 다른 앱으로 바꿀 때와 화면이 꺼질 때 모두 고른 시간을 지킵니다. 앱을 새로 시작하면 항상 잠겨 있습니다. 잠금 시 DayNight 커튼 오버레이(WebView React 상태 보존)와 생체 인증 프롬프트, `FLAG_SECURE` 화면 보호가 함께 동작합니다.
- **주의**: 지문·얼굴 인증은 특정 개인의 신원 증명이 아니라 기기에 등록된 OS 인증 수단의 검증입니다. 프런트 플래그만으로 잠금이나 서버 권한을 우회할 수 없습니다.

---

## 4. 첨부 문서 보안 (경량 앱 내 검증)

ClamAV·Tesseract 별도 컨테이너 없이 앱 안([validation.py](../services/api/src/sallimbook/documents/validation.py))에서 검증합니다. 파일을 읽는 일은 업로드마다 따로 띄우는 프로세스([inspection.py](../services/api/src/sallimbook/documents/inspection.py))가 맡습니다. 이 프로세스는 첨부 내용만 받고 API의 키·세션·설정을 물려받지 않으며, 읽기 시작한 뒤에는 파일과 연결을 새로 열 수 없습니다. 메모리(768 MiB)·시간(60초)·결과 크기에 한도를 두고, 손상된 파일은 422로 거절합니다.

- **이미지 (JPEG/PNG/WebP/HEIC, 최대 15 MiB)**: 서버에서 15 MiB 상한을 강제하고 디코딩 검증 후 EXIF/GPS/메타데이터를 제거해 재인코딩합니다. 형식은 파일 이름이 아니라 디코딩 결과로 판단합니다. 사진에 적힌 설명 글도 남기지 않습니다. HEIC는 JPEG로 바꿔 저장합니다. Android의 `촬영`은 카메라 권한 없이 기기의 카메라 앱을 엽니다. 찍은 사진은 앱 전용 저장소에 잠시 두고, 10분이 지난 것은 앱을 다시 볼 때 지웁니다.
- **PDF (최대 50 MiB, 페이지 수 제한 없음)**: `pypdf`로 문서 전체를 따라가며 스크립트(`/JavaScript`, `/JS`), 프로그램 실행(`/Launch`), 자동 동작(`/AA`), 양식 전송(`/SubmitForm`, `/ImportData`, `/XFA`), 다른 문서로의 이동(`/GoToR`, `/GoToE`)과 `/RichMedia`가 있으면 차단합니다. 문서에 있는 객체를 읽지 못하거나 쓰이지 않는 부분에 스크립트가 적혀 있어도 받지 않습니다. 파일을 붙여 둔 PDF는 받습니다. 편집·인쇄만 제한한 PDF는 비밀번호 없이 열어 같은 검사를 한 뒤 원본을 보관하고, 열 때 비밀번호가 필요한 PDF는 이유를 알리고 받지 않습니다.
- **저장·할당량·정리**: 모든 문서는 비공개 저장소에 암호화 저장(가계 할당량 1 GiB, 전역 4 GiB)되며 가계 권한(`household_id`) 검증을 통과한 lock-free 다운로드 요청으로만 스트리밍합니다. 고아·삭제 파일은 매일 04:00 KST `document-cleanup` 예약 작업이 정리합니다.

---

## 5. 오프라인 읽기 전용 캐시 경계

- [offlineCache.ts](../apps/client/src/platform/offlineCache.ts)는 비민감 읽기 전용 쿼리 키(`overview`, `trends`, `people`, `assets`, `accounts`, `cards`, `expense-plans`, `expense-calendar`, `income`, `insurance`, `homecare`, `annual-report`, `activity`)와 비민감 회원 스냅샷(`member_id`, `display_name`, `role`)만 IndexedDB에 저장하여 네트워크 단절 중 콜드 스타트 열람을 지원합니다.
- Android 앱 잠금이 켜진 상태에서는 잠금 해제 전까지 오프라인 캐시 화면을 노출하지 않으며, `/reveal`, `/stored-details`, `cvc`, `secret` 키는 화이트리스트 및 차단 필터로 이중 배제합니다. 로그아웃 시 캐시·위젯·로컬 알림을 즉시 초기화합니다.

관련 문서: [위협 모델 리뷰](testing/threat-model-review.md), [v2 아키텍처 ADR](adr/v2-pragmatic-household-architecture.md)
