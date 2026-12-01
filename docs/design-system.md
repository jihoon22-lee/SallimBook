# 디자인 시스템 (v2)

SallimBook v2는 **차분한 한국형 핀테크(토스·뱅크샐러드 감성)** 톤으로, 부부가 모바일과 데스크톱에서 숫자·추이·할 일을 편안하게 읽고 빠르게 입력할 수 있도록 설계했습니다.

## 1. 스타일 스택 & 타이포그래피

- **Tailwind CSS v4** (`@tailwindcss/vite`) + 시맨틱 CSS 토큰([styles.css](../apps/client/src/styles.css))
- **폰트**: `pretendard` 동적 유니코드 서브셋(`pretendardvariable-dynamic-subset.css`) — 기존 2.06 MB 단일 폰트 대신 화면에 쓰인 한글/숫자 서브셋만 오프라인 번들에서 로드합니다.
- **숫자 정렬**: 모든 금액·날짜·퍼센트 표시에는 `tabular-nums` (`font-variant-numeric: tabular-nums`)를 적용합니다.
- **아이콘**: `lucide-react` 통일.

---

## 2. 컬러 팔레트 (라이트 / 다크 / 시스템 전환)

[ThemeProvider.tsx](../apps/client/src/shared/ThemeProvider.tsx)가 `light`, `dark`, `system` 모드를 `localStorage`에 저장하고 `data-theme` 및 `<meta name="theme-color">`를 동기화합니다.

| 토큰 | 라이트 | 다크 | 용도 |
|---|---|---|---|
| `--bg` | `#f5f7f9` | `#101817` | 페이지 바탕 |
| `--surface` | `#ffffff` | `#182221` | 카드·시트·입력 표면 |
| `--surface-subtle` | `#f0f3f6` | `#202c2b` | 보조 타일·세그먼트 탭 배경 |
| `--text` | `#191f28` | `#eef3f2` | 본문·제목 텍스트 |
| `--text-muted` | `#6b7684` | `#8ea09c` | 보조 설명·메타 정보 |
| `--accent` | `#22675f` | `#3aa093` | 브랜드 강조·주요 버튼·차트 |
| `--positive` | `#15803d` | `#4ade80` | 순자산 증가·보험금 수령·완료 |
| `--danger` | `#dc2626` | `#f87171` | 부채·연체·서류 보완·삭제 |
| `--warning` | `#b45309` | `#fbbf24` | 만료 임박·재고 부족·오프라인 배너 |

---

## 3. 공통 UI 컴포넌트 규격 (`apps/client/src/shared/`)

| 컴포넌트 | 역할 및 UX 규격 |
|---|---|
| [BottomSheet.tsx](../apps/client/src/shared/BottomSheet.tsx) | 모바일 하단 슬라이드업 시트 / 데스크톱 중앙 모달, ESC·백드롭 닫기, 안전 영역 패딩(`pb-safe`) |
| [ToastProvider.tsx](../apps/client/src/shared/ToastProvider.tsx) | 플로팅 알림 토스트 + 선택형 5초 **되돌리기(Undo)** 액션 버튼 |
| [Skeleton.tsx](../apps/client/src/shared/Skeleton.tsx) | 쉬머 스켈레톤, 빈 상태(`EmptyState`), 오류 배너(`ErrorBanner`), 뱃지(`Badge`), 세그먼트 탭(`SegmentedTabs`) |
| [OwnerFilterBar.tsx](../apps/client/src/shared/OwnerFilterBar.tsx) | `[전체 \| 공동 \| 나 \| 배우자 \| 가족]` 원탭 필터 칩 + 선택 소유자 소계 표시 |
| [Charts.tsx](../apps/client/src/shared/Charts.tsx) | 반응형 SVG 차트(`TrendLineChart`, `DualBarChart`, `ShareBar`) — 터치 탭·드래그 스크러빙, 키보드 좌우 화살표(`role="slider"`), 한국식 축 단위(`1.2억`, `450만`) |
| [GlobalSearchModal.tsx](../apps/client/src/shared/GlobalSearchModal.tsx) | `⌘K` / `Ctrl+K` 및 헤더 돋보기 버튼으로 여는 전체 통합 검색 모달 |
| [DocumentSection.tsx](../apps/client/src/shared/DocumentSection.tsx) | 50MB PDF / 15MB 이미지 원클릭 첨부·다운로드·삭제 (불필요한 확인 체크박스 없음) |

---

## 4. 카피라이팅 & 반응형 원칙

- 개발자 용어(`버전`, `원본`, `날짜 정밀도`, `약국 노드`, `MiB`, `오등록`) 대신 자연스러운 한국어(`보유 목록`, `월말 업데이트`, `진료 + 약국 한 번에 추가`, `되돌리기`)를 사용합니다.
- 모든 주요 터치 타깃은 최소 44px 높이를 확보하며, 390~412px 모바일 뷰포트에서 가로 스크롤 오버플로가 없어야 합니다.
