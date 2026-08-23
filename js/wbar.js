/* ==========================================================================
   wbar.js — 날씨 유리바 렌더
   landmarks.js / icons.js 다음에 로드된다.
   ========================================================================== */

/* 화살표·핀 — 유리바 안에서만 쓰는 작은 선형 글리프 */
const GLYPH = {
  up:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9.5l6 6 6-6"/></svg>',
  pin:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11Z"/><circle cx="12" cy="10" r="2.4"/></svg>'
};

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
const WEEKDAY_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* 그 도시의 벽시계 날짜. Date의 로컬 타임존을 쓰면 안 되고,
   utc_offset_seconds를 더한 뒤 UTC 게터로 읽어야 현지 날짜가 나온다. */
function localDate(utcOffset) {
  return new Date(Date.now() + (utcOffset || 0) * 1000);
}

/* 레퍼런스 표기: "Sunday 12, Apr 2026" */
function formatBarDate(utcOffset) {
  const d = localDate(utcOffset);
  return `${WEEKDAY_EN[d.getUTCDay()]} ${d.getUTCDate()}, ${MONTH_EN[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/* 'YYYY-MM-DD'를 요일로. Date 파싱의 타임존 해석에 휘둘리지 않도록
   문자열을 직접 쪼개 UTC로 만든다 (new Date('2026-08-23')는 UTC 자정으로 해석되지만
   런타임마다 다를 수 있어 명시적으로 처리한다). */
function weekdayFromISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return WEEKDAY_KO[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function esc(v) {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* 강수 확률은 0%여도 항상 쓴다. 어떤 날만 비우면 행 높이가 들쭉날쭉해져
   표가 고르지 않게 보인다. 값이 아예 없으면 '–'. */
function popText(v) {
  return typeof v === 'number' ? `${Math.round(v)}%` : '–';
}

function dayRowHTML(day, index) {
  const name = index === 0 ? '오늘' : weekdayFromISO(day.date);

  return `
    <div class="wbar__day${index === 0 ? ' wbar__day--today' : ''}">
      <span class="wbar__day-name">${esc(name)}</span>
      <span class="wbar__day-weather">
        ${weatherIconSVG(day.category, day.code)}
        <span class="wbar__day-pop${typeof day.precipProb === 'number' && day.precipProb >= 30 ? ' wbar__day-pop--wet' : ''}">${popText(day.precipProb)}</span>
      </span>
      <span class="wbar__day-range">
        <span class="wbar__day-min">${day.tempMin === null ? '—' : day.tempMin + '°'}</span>
        <span class="wbar__day-max">${day.tempMax === null ? '—' : day.tempMax + '°'}</span>
      </span>
    </div>`;
}

/* 장소 라벨 — 현재 위치 / 폴백 / 랜드마크를 구분해 보여준다 */
function placeHTML(place) {
  if (place.isFallback) {
    return `${GLYPH.pin.replace('<svg', '<svg class="wbar__place-pin"')}
      <span>서울</span>
      <span class="wbar__fallback">· 위치를 확인할 수 없어 기본 도시를 보여드려요</span>`;
  }

  const parts = place.isHere
    ? ['현재 위치', place.city]
    : [place.name, place.city !== place.name ? place.city : null, place.country];

  return `${GLYPH.pin.replace('<svg', '<svg class="wbar__place-pin"')}
    <span>${esc(parts.filter(Boolean).join(' · '))}</span>`;
}

/* 유리바 하나를 만든다. weather는 api.js의 normalizeWeather() 결과. */
function renderWeatherBar(container, place, weather) {
  container.innerHTML = `
    <div class="wbar glass">
      <p class="wbar__place">${placeHTML(place)}</p>

      <div class="wbar__top">
        <p class="wbar__date">${formatBarDate(weather.utcOffset)}</p>
        <span class="wbar__icon">${weatherIconSVG(weather.category, weather.code)}</span>
      </div>

      <div class="wbar__main">
        <p class="wbar__temp">
          <span class="wbar__temp-value">${weather.tempC}</span>
          <span class="wbar__temp-deg">°</span>
          <span class="wbar__temp-unit">C</span>
        </p>
        <div class="wbar__right">
          <p class="wbar__feels">Feels like ${weather.feelsLike === null ? '—' : weather.feelsLike + '°'}</p>
          <div class="wbar__range">
            <span class="wbar__pill">${GLYPH.up}${weather.tempMax === null ? '—' : weather.tempMax + '°'}</span>
            <span class="wbar__pill">${GLYPH.down}${weather.tempMin === null ? '—' : weather.tempMin + '°'}</span>
          </div>
        </div>
      </div>

      <button type="button" class="wbar__toggle" aria-expanded="false"
              aria-controls="wbar-forecast" aria-label="10일 예보 펼치기">
        ${GLYPH.chevron}
      </button>

      <div class="wbar__forecast" id="wbar-forecast">
        <div class="wbar__forecast-inner">
          <div class="wbar__days">
            ${weather.daily.slice(0, 10).map(dayRowHTML).join('')}
          </div>
        </div>
      </div>
    </div>`;

  const toggle = container.querySelector('.wbar__toggle');
  const forecast = container.querySelector('.wbar__forecast');

  toggle.addEventListener('click', () => {
    setForecastOpen(container.querySelector('.wbar'), !forecast.classList.contains('is-open'));
  });
}

/* 10일 예보 펼침/접힘. 셰브런과 "바 바깥 클릭"(main.js)이 함께 쓴다. */
function setForecastOpen(wbar, open) {
  const toggle = wbar.querySelector('.wbar__toggle');
  const forecast = wbar.querySelector('.wbar__forecast');
  if (!toggle || !forecast) return;
  forecast.classList.toggle('is-open', open);
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? '10일 예보 접기' : '10일 예보 펼치기');
}

function collapseForecast(wbar) { setForecastOpen(wbar, false); }

/* ==========================================================================
   랜드마크 목록 — 유리 패널 한 장에, 10일 예보 행과 같은 문법으로 쌓는다
   (이름·도시 | 아이콘 | 현재 | 최저/최고)
   ========================================================================== */

function landmarkRowHTML(entry, index) {
  const { point, weather } = entry;

  const right = weather
    ? `<span class="lrow__icon">${weatherIconSVG(weather.category, weather.code)}</span>
       <span class="lrow__temp">${weather.tempC}°</span>
       <span class="lrow__range">
         <span class="lrow__min">${weather.tempMin === null ? '—' : weather.tempMin + '°'}</span>
         <span class="lrow__max">${weather.tempMax === null ? '—' : weather.tempMax + '°'}</span>
       </span>`
    : `<span></span><span class="lrow__temp lrow__temp--none">정보 없음</span><span></span>`;

  return `
    <button type="button" class="lrow" data-index="${index}"
            style="animation-delay:${Math.min(index, 9) * 40}ms">
      <span class="lrow__place">
        <span class="lrow__name">${esc(point.name)}</span>
        <span class="lrow__city">${esc([point.city, point.country].filter(Boolean).join(' · '))}</span>
      </span>
      ${right}
    </button>`;
}

/* results 는 fetchWeatherBatch() 결과. onPick(entry)로 선택을 알린다.
   대륙 이름은 위의 .continent-label이, 닫기는 패널 바깥 탭이 맡으므로
   여기에는 헤더도 뒤로 가기 버튼도 없다. */
function renderLandmarkList(container, results, onPick) {
  container.innerHTML = `
    <div class="llist glass" role="list">
      <div class="llist__rows">
        ${results.map(landmarkRowHTML).join('')}
      </div>
    </div>`;

  container.querySelectorAll('.lrow').forEach((el) => {
    el.addEventListener('click', () => {
      const entry = results[Number(el.dataset.index)];
      if (entry) onPick(entry);
    });
  });
}
