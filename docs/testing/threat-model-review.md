# SB-009 · v2 실용적 가계 보안 모델 및 위협 검토

> **v2 아키텍처 전환 안내 ([v2 전면 개편 ADR](../adr/v2-pragmatic-household-architecture.md))**:
> v1에서 설계·검토했던 별도 E2EE 카드 보관함(11개 테이블, HVK/PBKDF2/HKDF, Android 로컬 CVC 전용 화면)은
> v2 전면 개편에서 폐기되었으며, 모든 민감 정보(카드번호·유효기간·CVC·계좌번호·보험증권번호)는
> **서버 필드 암호화(AES-256-GCM + AAD)** 단일 경로로 통합되었다.
> 이 문서는 v2 기준의 보안 경계와 검증 근거를 정리한다.

## 1. 보호 자산과 신뢰 경계

| 자산 / 경계 | 신뢰하는 것 | 금지하거나 서버에서 재검증하는 것 |
|---|---|---|
| 계정·가계 접근 | 서버 세션/기기/구성원 상태 (`identity`), Web CSRF, Android Keystore refresh token | 프런트 boolean 플래그, 타 가계 ID 전달, 폐기된 기기/세션 |
| 카드·계좌·보험 민감 번호 | 로그인된 부부 세션 + 서버 AES-256-GCM 필드 암호화 + AAD (`household_id`, `entity_id`, `field`) | 일반 목록 API·오프라인 캐시·로그·감사·내보내기 평문 노출, E2EE 과장 표기 |
| Android 네이티브 브리지 | 고정 HTTPS origin + `/api/v1/` 경로·헤더 검증 ([ApiBoundaryPolicy.kt](../../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/auth/ApiBoundaryPolicy.kt)), Keystore 토큰, 선택형 생체 앱 잠금 | 경로 이탈(`..`), `/auth/native/refresh` JS 직접 호출, 임의 외부 도메인 프록시 |
| 첨부 문서 (최대 50 MiB PDF / 15 MiB 이미지) | 앱 내 Pillow EXIF 제거 재인코딩 + `pypdf` 스크립트/실행 차단 ([validation.py](../../services/api/src/sallimbook/documents/validation.py)), 모든 첨부는 한도를 둔 별도 프로세스에서 읽기 ([inspection.py](../../services/api/src/sallimbook/documents/inspection.py)) | `/JavaScript`, `/JS`, `/Launch` PDF, 읽지 못하는 객체가 든 PDF, 비인가 타 가계 다운로드 |
| 오프라인 읽기 전용 캐시 | 비민감 읽기 전용 쿼리 키 화이트리스트 ([offlineCache.ts](../../apps/client/src/platform/offlineCache.ts)) | `/reveal`, `/stored-details`, CVC 등 민감 평문 캐싱 |

## 2. 인증 및 비밀 처리 흐름

1. **인증 도메인**: 계정 비밀번호(Argon2id)와 패스키(WebAuthn)는 [인증 서비스](../../services/api/src/sallimbook/identity/service.py) 및 [인증 라우터](../../services/api/src/sallimbook/identity/router.py)가 전담한다.
2. **민감 번호 열람·저장**: 로그인된 부부 세션에서 전용 reveal/저장 엔드포인트(`POST /api/v1/cards/{id}/stored-details/reveal`, `POST /api/v1/accounts/{id}/reveal`, `POST /api/v1/insurance/policies/{id}/reveal`)만 복호화 평문을 반환하며, 로그 및 일반 목록 응답에서는 제외한다.
3. **Android 선택형 앱 잠금**: 기본값은 비활성(`enabled=false`)이며, 사용자가 설정에서 켠 경우에만 유예(1분~1시간, 화면이 꺼져도 유지) 후 생체 인증 커튼을, 켜 둔 동안 `FLAG_SECURE`를 적용한다. ([AppLockPolicy.kt](../../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/auth/AppLockPolicy.kt), [MainActivity.kt](../../apps/client/android/app/src/main/java/io/github/jihoon22lee/sallimbook/MainActivity.kt))
4. **백업 및 내보내기 경계**:
   - 사용자 내보내기([exports/catalog.py](../../services/api/src/sallimbook/exports/catalog.py))는 평문 카드번호·CVC·계좌번호·증권번호 및 인증 토큰을 제외한다.
   - 운영 백업([ops/backup.py](../../ops/backup.py))은 DB와 암호화된 문서 저장소를 대상으로 하며 Android 로컬 Keystore를 수집하지 않는다.
   - Android 백업 제외 설정은 [AndroidManifest.xml](../../apps/client/android/app/src/main/AndroidManifest.xml) 및 [data_extraction_rules.xml](../../apps/client/android/app/src/main/res/xml/data_extraction_rules.xml)에 유지된다.

## 3. 자동화 검증 근거

- **API·DB 권한 및 암호화**: [v2 통합 테스트](../../services/api/tests/test_v2_features.py), [문서 검증 테스트](../../services/api/tests/test_document_validation.py), [카드 저장 상세 테스트](../../services/api/tests/test_card_stored_details.py)
- **Android 브리지 및 잠금 정책**: [ApiBoundaryPolicyTest.kt](../../apps/client/android/app/src/test/java/io/github/jihoon22lee/sallimbook/auth/ApiBoundaryPolicyTest.kt), [AppLockPolicyTest.kt](../../apps/client/android/app/src/test/java/io/github/jihoon22lee/sallimbook/auth/AppLockPolicyTest.kt)
- **웹·모바일 E2E**: [v2 E2E 테스트](../../apps/client/tests/v2-overhaul.spec.ts)

## 4. 명시된 신뢰 경계 및 잔여 위험

- 서버 필드 암호화는 DB 덤프·백업 유출 시 평문 노출을 방지하지만, **종단간 암호화(E2EE)가 아니다**. 서버 런타임과 필드 키 관리자는 복호화 권한을 가진다.
- 열람한 번호는 시트를 닫거나 앱이 잠길 때까지 보인다. 화면을 켠 채 두는 상황은 보호하지 않는다. ([사용자 결정](../adr/everyday-viewing-and-attachments.md))
- 루팅되거나 악성 키보드·접근성 앱에 감염된 단말기, 화면 외부 촬영은 소프트웨어만으로 완전히 차단할 수 없다.
- 지문·얼굴 인증은 특정 개인의 신원 증명이 아니라 기기에 등록된 OS 인증 수단의 검증으로 해석한다.
