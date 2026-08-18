# CLAUDE.md

이 파일은 이 저장소에서 작업하는 Claude Code(claude.ai/code)에게 제공하는 가이드입니다.

## 프로젝트

"지금, 저 도시는" — 전 세계 랜드마크 30곳의 실시간 날씨와 현지 시각을 보여주고, 날씨·시간대에 따라 배경 씬이 전환되는 반응형 날씨 사이트입니다. 날씨/도시 검색 데이터는 Open-Meteo API를 사용합니다.

`PRD.md`와 `DESIGN.md`가 기능과 비주얼 스펙의 기준 문서입니다. 구조나 콘텐츠를 바꾸기 전에 먼저 읽으세요.
- `PRD.md` — 화면 구성(로딩/에러/검색/필터/리스트/상세), 고정 랜드마크 30개 목록, API 엔드포인트, 유저 플로우, MVP 범위를 정의합니다.
- `DESIGN.md` — 무드, 컬러(유리 표면 UI + `#FFD770` 포인트), 타이포, **날씨×낮/밤 10개 배경 씬 규칙**, 브레이크포인트(375/768/1440)를 정의합니다. 배경 색을 바꾸려면 DESIGN.md 4.2 표와 `css/weather-bg.css`의 팔레트 블록을 함께 고쳐야 합니다.

## 명령어

빌드 단계, 패키지 매니저, 테스트 스위트가 없습니다 — 의존성 없는 정적 HTML/CSS/JS 사이트입니다.

- **로컬 실행**: `index.html`을 브라우저에서 바로 열면 됩니다. Open-Meteo가 `Access-Control-Allow-Origin: *`를 주므로 `file://`에서도 API가 동작합니다.
- 서버로 띄우려면 `npx -y serve -l 4189` (`.claude/launch.json`과 동일 설정).
- 실행할 lint/build/test 명령어는 없습니다.

## 아키텍처

프레임워크 없는 순수 정적 사이트이며, **전 화면이 `index.html` 한 문서 안**에 있습니다. 별도 라우팅/페이지 없이 `.view` 섹션에 `.is-active`를 토글해 화면을 전환합니다(로딩 → 리스트 → 상세 → 에러).

- `index.html` — 전역 배경 씬(`#scene`)과 네 개의 뷰(`view-loading`, `view-list`, `view-detail`, `view-error`) 마크업. 스크립트는 **`landmarks.js` → `api.js` → `main.js` 순서로 로드해야 합니다** (번들러/import가 없어 전역 변수로 참조합니다).
- `css/style.css` — 토큰/레이아웃/컴포넌트. 폰트·컬러·라운드·컨테이너 폭 같은 값은 파일 상단 `:root`에 한 번만 정의되고 전체에서 재사용됩니다. 개별 규칙에 색을 하드코딩하지 말고 이 토큰을 고치세요. 모바일 퍼스트이며 미디어쿼리는 `768px`, `1440px`(+초광폭 `1800px`) 뿐입니다.
- `css/weather-bg.css` — 배경 씬 전용. 씬 컨테이너의 `data-weather`(clear/cloudy/rain/snow/storm) × `data-daytime`(day/night) 조합에 따라 레이어(태양·별·달·구름·비·눈·번개·비네트)의 `opacity`를 켜고 끕니다. 하늘 그라디언트는 `@property`로 등록한 `--sky-top`/`--sky-bottom`을 전환해 부드럽게 보간합니다. 외부 이미지를 쓰지 않으며, 카드용 축소 씬(`.scene--card`)은 같은 마크업에 스케일만 다르게 적용합니다.
- `js/landmarks.js` — 데이터만 담당: 고정 랜드마크 30개 `LANDMARKS`, 필터용 `CONTINENTS` / `WEATHER_CATEGORIES`, WMO weathercode 매핑 `WEATHER_CODES`와 조회 함수 `describeWeather()` / `weatherIcon()`. 매핑에 없는 코드는 `cloudy`로 폴백합니다.
- `js/api.js` — Open-Meteo 통신 전담. 아래 "API 사용 시 주의" 참고.
- `js/main.js` — IIFE 하나에 상태(`state`)·렌더·필터·검색·뷰 전환이 모두 들어 있습니다. DOM은 `$(id)` 헬퍼로 잡고, 필터 칩은 이벤트 위임으로 처리합니다.

### 데이터 흐름

`LANDMARKS` → `fetchWeatherBatch()` 요청 1회 → `state.entries`(`{ point, weather, error }` 배열) → `filterEntries()`가 활성 필터로 좁힘 → `renderGrid()`가 카드 렌더 → 카드 클릭 시 `openDetail()`이 `fetchWeather()` 단건 조회(체감 온도 포함) → `renderDetail()` + 전역 씬 `paintScene()`.

검색으로 고른 도시도 같은 `state.entries`에 `isSearched: true`로 추가되어, 고정 랜드마크와 동일하게 카드/필터 대상이 됩니다(세션 한정, 저장 없음).

이때 `isSamePlace()`가 중복 카드를 막습니다 — 좌표 일치, `city`+`country` 일치, 또는 **같은 나라 안에서 15km 이내**면 기존 카드를 재사용합니다. 지오코딩 좌표는 도시 중심이라 랜드마크 좌표와 어긋나고("Barcelona" → 사그라다 파밀리아와 2km) 표기도 다를 수 있어("Seoul" → "서울특별시") 이름만으로는 부족합니다. 15km는 같은 도시는 묶으면서 인접 도시(도쿄–요코하마 약 25km)는 별도로 남기도록 고른 값이라, 조정할 때 이 두 경우를 함께 확인하세요.

## API 사용 시 주의

- **배치 조회**: Open-Meteo는 `latitude`/`longitude`에 콤마 목록을 받으면 **같은 순서의 배열**을 돌려줍니다. 랜드마크 30곳을 요청 1회로 가져오는 근거이며, 좌표가 1개면 배열이 아니라 객체가 오므로 `Array.isArray()` 분기가 필요합니다.
- **`current_weather=true`와 `current=...`는 함께 쓸 수 없습니다.** 둘 다 보내면 `current` 블록이 무시됩니다. 그래서 배치는 `current_weather`(체감 온도 없음), 상세는 `current=temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m`를 씁니다. `normalizeWeather()`가 두 응답 형태를 모두 받아 하나로 정규화합니다.
- **캐시**: `weatherCache`(Map, TTL 10분). 상세 화면은 체감 온도가 채워진 캐시만 재사용하므로, 배치로 채워진 항목은 상세 진입 시 한 번 더 조회됩니다.
- **현지 시각**: `Date` 객체의 로컬 타임존을 쓰면 안 됩니다. `utc_offset_seconds`를 더한 뒤 **UTC 게터**(`getUTCHours()` 등)로 읽어야 그 도시의 벽시계가 나옵니다 (`main.js`의 `localDate()`/`formatTime()`).
- **지오코딩 한글 검색**: `language=ko`는 결과 표기만 한글로 바꿔줄 뿐, 색인은 현지/영문 이름 기준입니다. 대부분의 한글 도시명은 매칭되지만 "서울"처럼 0건이 나오는 경우가 있어, 결과 없음 문구에서 영문 검색을 안내합니다.
- **에러 구분**: `api.js`는 에러에 `type`을 붙여 던집니다 — `network`(통신/서버 실패, 타임아웃 8초), `nodata`(응답은 왔으나 날씨 값 없음), `search-empty`(검색 0건). 화면단은 이 `type`으로 PRD 5.2 표의 메시지를 고릅니다.

## 반응형
- 모바일 (375) / 태블릿 (768) / 데스크탑 (1440) 브레이크포인트
- 카드 그리드 1열 → 2열 → 3열 (1800px 이상 4열)
- `prefers-reduced-motion` 에서 비·눈·번개·구름 애니메이션을 모두 정지시킵니다.
