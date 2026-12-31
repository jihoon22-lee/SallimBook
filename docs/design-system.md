# 디자인 시스템 (v2.2)

숫자가 먼저 보이고, 입력은 필요할 때만 묻는 차분한 화면을 목표로 합니다. 휴대폰 앱과 PC 웹이 같은 구성요소를 씁니다.

## 1. 바탕

- **Tailwind CSS v4** (`@tailwindcss/vite`)와 시맨틱 토큰([styles.css](../apps/client/src/styles.css)). 공통 모양은 `@layer components`의 `.sb-*` 한 벌에만 둡니다. 유틸리티 클래스가 공통 모양을 이겨야 하므로 `.sb-*`를 레이어 밖에 적지 않습니다.
- **글꼴**: `pretendard` 동적 서브셋. 화면에 쓰인 글자만 앱 안에서 불러옵니다.
- **아이콘**: `lucide-react`.
- **글자 크기** (아래 단계만 씁니다. 11px 이하는 쓰지 않습니다.)

| 단계 | 크기 | 쓰는 곳 |
|---|---|---|
| `text-xs` | 13px | 부가 설명, 입력칸 이름, 줄의 둘째 줄 |
| `text-sm` | 15px | 버튼, 짧은 본문 |
| `text-base` | 16px | 본문, 줄의 이름과 금액 |
| `text-lg` | 17px | 구역 제목, 구역 합계 |
| `text-xl` | 20px | 화면 제목 |
| `text-2xl` | 24px | 카드의 대표 금액 |
| `text-3xl` | 32px | 홈의 순자산 |

- 금액, 날짜, 비율에는 `tabular-nums`를 적용합니다.

## 2. 색

[ThemeProvider.tsx](../apps/client/src/shared/ThemeProvider.tsx)가 `light`, `dark`, `system`을 저장하고 `data-theme`과 `theme-color`를 맞춥니다. `dark:` 유틸리티와 토큰은 같은 조건(고른 테마, 없으면 기기 설정)을 따릅니다.

| 토큰 | 라이트 | 다크 | 용도 |
|---|---|---|---|
| `--bg` | `#f5f7f9` | `#101817` | 화면 바탕 |
| `--surface` | `#ffffff` | `#182221` | 구역, 시트, 입력칸 |
| `--surface-subtle` | `#f0f3f6` | `#212e2c` | 보조 버튼, 선택지 |
| `--text` | `#191f28` | `#eef3f2` | 본문, 금액 |
| `--text-secondary` | `#4e5968` | `#b7c5c2` | 덜 중요한 본문 |
| `--text-muted` | `#5f6a77` | `#98a9a5` | 부가 설명 |
| `--accent` | `#22675f` | `#3aa093` | 주요 버튼, 선택 상태, 차트의 기준색 |
| `--accent-text` | `#18514a` | `#72cfc3` | 누를 수 있는 글자 |
| `--positive` | `#15803d` | `#4ade80` | 완료, 받음 |
| `--danger` | `#c81e1e` | `#f98a8a` | 지남, 서류 보완, 삭제 |
| `--warning` | `#9a4a07` | `#fbbf24` | 곧 만료, 부족 |

차트는 `--flow-*` 토큰을 씁니다. 받은 돈은 `--flow-in`, 나갈 돈은 `--flow-out`이며 색만으로 구분하지 않고 항상 이름을 함께 적습니다.

## 3. 화면의 뼈대 ([ui.tsx](../apps/client/src/shared/ui.tsx))

| 구성요소 | 규칙 |
|---|---|
| `PageHeader` | 화면 제목 하나, 되돌아가기, 동작은 많아야 하나와 검색 |
| `Tabs` | 밑줄 탭. 넘치면 가로로 밀어 봅니다. 화살표 키로 옮깁니다. |
| `Section` | 테두리와 그림자 없는 흰 구역. 제목 옆에는 합계나 링크 하나만 둡니다. |
| `Rows`, `Row` | 이름과 금액 한 줄, 부가 정보 둘째 줄, 1px 구분선. 줄 전체를 누르면 그 항목이 열리고, 줄 안의 다른 단추는 따로 눌립니다. |
| `Amount` | 목록 금액은 원 단위 숫자. 미입력은 0원과 구분해 "금액 미정"처럼 적습니다. |
| `Field`, `MoneyInput`, `Choice` | 이름은 입력칸 위, 단위 "원"은 입력칸 안. 선택 입력에만 "(선택)"을 붙입니다. |
| `SheetFooter` | 시트의 저장 단추는 아래에 고정합니다. |
| `ConfirmButton` | 되돌리기 어려운 동작은 같은 자리에서 한 번 더 확인합니다. |
| `MonthStepper` | 월을 쓰는 화면이 각자 둡니다. 화면 위쪽에 공통 월 전환기를 두지 않습니다. |

그 밖의 공통 구성요소: [BottomSheet](../apps/client/src/shared/BottomSheet.tsx)(휴대폰은 아래에서, PC는 가운데), [ToastProvider](../apps/client/src/shared/ToastProvider.tsx)(5초 되돌리기 포함), [Skeleton](../apps/client/src/shared/Skeleton.tsx)(불러오는 중, 빈 화면, 오류), [OwnerFilterBar](../apps/client/src/shared/OwnerFilterBar.tsx)(누구 것을 볼지), [Charts](../apps/client/src/shared/Charts.tsx), [ActivityRows](../apps/client/src/shared/ActivityRows.tsx), [GlobalSearchModal](../apps/client/src/shared/GlobalSearchModal.tsx), [DocumentSection](../apps/client/src/shared/DocumentSection.tsx).

## 4. 지킬 것

- **배지는 예외에만** 씁니다. 모든 줄에 붙는 정보는 배지가 아니라 둘째 줄에 적습니다.
- **화면마다 주요 버튼은 하나**입니다. 입력을 재촉하는 버튼이나 배너를 첫 화면에 두지 않습니다.
- 누를 수 있는 영역은 44px을 기준으로 합니다. 줄 안의 작은 단추는 모양을 키우지 않고 누르는 영역만 넓히되, 줄을 여는 이름을 가리지 않습니다. 차트의 달처럼 가로로 나란한 칸은 세로로 넉넉하면 됩니다.
- 412px 너비에서 가로로 넘치는 요소가 없어야 합니다.
- 휴대폰의 글자 크기를 1.3배로 키워도 같습니다. 금액은 줄 중간에서 끊지 않고, 이름과 입력칸을 나란히 둘 자리가 모자라면 입력칸을 아랫줄로 내립니다. 우리말은 단어 사이에서 줄을 바꿉니다.
- 차트는 선 2px, 막대 24px 이하, 가는 실선 눈금을 쓰고 두 계열부터 범례를 둡니다. 누르거나 화살표 키로 옮기면 값을 글자로 보여 줍니다. 값이 없는 달은 선을 잇지 않습니다.
- 개발 용어 대신 쓰는 사람의 말로 적습니다. 버튼 이름과 저장 뒤 안내가 같은 낱말을 씁니다. 오류는 무엇을 하면 되는지 적습니다.
