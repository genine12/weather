/* ==========================================================================
   main.js — 상태 · 렌더 · 필터 · 검색 · 뷰 전환
   landmarks.js, api.js 다음에 로드된다.
   ========================================================================== */

(function () {
  'use strict';

  const MIN_LOADING_MS = 700; // 응답이 빨라도 로딩이 깜빡이지 않게 (PRD 5.1)
  const SEARCH_DEBOUNCE_MS = 300;

  /* ---------- 상태 ---------- */

  const state = {
    entries: [],        // { point, weather, error } — 고정 랜드마크 + 검색 추가 도시
    filters: {
      continent: new Set(),
      weather: new Set(),
      time: new Set()
    },
    detailEntry: null,
    retryAction: null,  // 에러 화면의 "다시 시도" 가 실행할 동작
    cardClocks: []      // [{ el, utcOffset }] — 리스트의 현지 시각 갱신 대상
  };

  let searchTimer = null;
  let listClockTimer = null;
  let detailClockTimer = null;

  /* ---------- DOM ---------- */

  const $ = (id) => document.getElementById(id);

  const scene = $('scene');
  const views = {
    loading: $('view-loading'),
    list: $('view-list'),
    detail: $('view-detail'),
    error: $('view-error')
  };

  const loaderMessage = $('loader-message');
  const grid = $('grid');
  const listCount = $('list-count');
  const filterEmpty = $('filter-empty');
  const filterReset = $('filter-reset');

  const searchInput = $('search-input');
  const searchClear = $('search-clear');
  const searchPanel = $('search-results');

  /* ---------- 유틸 ---------- */

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /* 최소 노출 시간을 보장한 채 promise를 기다린다. 실패해도 최소 시간은 지킨다. */
  async function withMinDelay(promise, ms) {
    const [settled] = await Promise.allSettled([promise, sleep(ms)]);
    if (settled.status === 'rejected') throw settled.reason;
    return settled.value;
  }

  function escapeHTML(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* utc_offset_seconds 기준으로 그 도시의 벽시계 시각을 만든다.
     UTC 게터를 쓰면 브라우저 로컬 타임존의 영향을 받지 않는다. */
  function localDate(utcOffset) {
    return new Date(Date.now() + utcOffset * 1000);
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function formatTime(utcOffset, withSeconds) {
    const d = localDate(utcOffset);
    const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
    return withSeconds ? `${hm}:${pad(d.getUTCSeconds())}` : hm;
  }

  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  function formatDate(utcOffset) {
    const d = localDate(utcOffset);
    return `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${WEEKDAYS[d.getUTCDay()]}요일`;
  }

  function entryKey(point) {
    return `${Number(point.lat).toFixed(3)},${Number(point.lon).toFixed(3)}`;
  }

  /* 두 좌표 사이 거리(km). 등거리 원통 근사 — 수십 km 규모 비교에는 충분하다. */
  function distanceKm(a, b) {
    const toRad = Math.PI / 180;
    const meanLat = ((a.lat + b.lat) / 2) * toRad;
    const x = (b.lon - a.lon) * toRad * Math.cos(meanLat);
    const y = (b.lat - a.lat) * toRad;
    return Math.sqrt(x * x + y * y) * 6371;
  }

  /* 검색 결과가 이미 리스트에 있는 지점인지 판정한다.
     지오코딩 좌표는 도시 중심이라 랜드마크 좌표와 어긋나고(에펠탑 vs 파리),
     표기도 다를 수 있어("서울" vs "서울특별시") 이름과 거리를 함께 본다.
     15km는 같은 도시는 묶고 인접 도시(도쿄–요코하마 약 25km)는 남기는 값이다. */
  const SAME_PLACE_KM = 15;

  function isSamePlace(a, b) {
    if (entryKey(a) === entryKey(b)) return true;
    if (a.city === b.city && a.country === b.country) return true;
    return a.country === b.country && distanceKm(a, b) < SAME_PLACE_KM;
  }

  /* ---------- 배경 씬 ---------- */

  /* weather-bg.css가 기대하는 레이어 구조. 카드용 축소 씬도 같은 마크업을 쓴다. */
  function sceneLayersHTML() {
    return [
      'sky', 'sun', 'stars', 'moon'
    ].map((n) => `<div class="scene__${n}"></div>`).join('') +
      '<div class="scene__clouds scene__clouds--back"></div>' +
      '<div class="scene__clouds scene__clouds--front"></div>' +
      '<div class="scene__rain"></div>' +
      '<div class="scene__snow"></div>' +
      '<div class="scene__flash"></div>' +
      '<div class="scene__vignette"></div>';
  }

  function paintScene(el, category, isDay) {
    el.dataset.weather = category || 'cloudy';
    el.dataset.daytime = isDay ? 'day' : 'night';
  }

  /* 리스트 화면의 전역 배경은 보는 사람의 현재 시간대를 따라간다 */
  function paintAmbientScene() {
    const hour = new Date().getHours();
    paintScene(scene, 'clear', hour >= 6 && hour < 19);
  }

  /* ---------- 뷰 전환 ---------- */

  function showView(name) {
    Object.keys(views).forEach((key) => {
      views[key].classList.toggle('is-active', key === name);
    });

    // 상세 화면에서만 초 단위 시계가 돈다
    if (name !== 'detail') stopDetailClock();
    if (name === 'list') paintAmbientScene();

    window.scrollTo(0, 0);
  }

  function showLoading(message) {
    loaderMessage.textContent = message || '전 세계 하늘을 살펴보는 중…';
    showView('loading');
  }

  /* ---------- 에러 화면 (PRD 5.2) ---------- */

  const ERROR_COPY = {
    network: {
      title: '날씨 정보를 불러오지 못했어요',
      message: '네트워크 상태를 확인한 뒤 다시 시도해 주세요.',
      action: '다시 시도'
    },
    nodata: {
      title: '일시적으로 정보를 가져올 수 없어요',
      message: '좌표는 찾았지만 날씨 데이터가 비어 있습니다.',
      action: '다시 시도'
    }
  };

  function showError(type, retryAction, options) {
    const opts = options || {};
    const copy = ERROR_COPY[type] || ERROR_COPY.network;

    $('error-title').textContent = copy.title;
    $('error-message').textContent = copy.message;
    $('error-retry').textContent = copy.action;
    $('error-back').hidden = !opts.showBack;

    state.retryAction = retryAction;
    showView('error');
  }

  /* ---------- 초기 로드 (PRD 8-1) ---------- */

  async function loadLandmarks() {
    showLoading('전 세계 하늘을 살펴보는 중…');

    try {
      const results = await withMinDelay(fetchWeatherBatch(LANDMARKS), MIN_LOADING_MS);

      // 검색으로 추가된 도시는 유지하고 고정 랜드마크만 교체한다.
      // 응답을 기다리는 사이 추가된 도시가 방금 도착한 랜드마크와 겹칠 수 있어 여기서도 걸러낸다.
      const searched = state.entries.filter((e) =>
        e.point.isSearched && !results.some((r) => isSamePlace(r.point, e.point)));
      state.entries = results.concat(searched);

      renderFilters();
      renderGrid();
      showView('list');
      startListClock();
    } catch (e) {
      showError(e.type || 'network', loadLandmarks);
    }
  }

  /* ---------- 필터 (PRD 5.4) ---------- */

  function renderFilters() {
    buildChips($('chips-continent'), CONTINENTS.map((c) => ({ value: c, label: c })), 'continent');
    buildChips($('chips-weather'), WEATHER_CATEGORIES.map((w) => ({ value: w.key, label: `${w.icon} ${w.label}` })), 'weather');
    buildChips($('chips-time'), [{ value: 'day', label: '낮' }, { value: 'night', label: '밤' }], 'time');
  }

  function buildChips(container, items, group) {
    container.innerHTML = '';
    items.forEach((item) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = item.label;
      chip.dataset.group = group;
      chip.dataset.value = item.value;
      chip.setAttribute('aria-pressed', 'false');
      container.appendChild(chip);
    });
  }

  function toggleFilter(group, value) {
    const set = state.filters[group];
    if (set.has(value)) set.delete(value);
    else set.add(value);
    syncChipStates();
    renderGrid();
  }

  function resetFilters() {
    Object.keys(state.filters).forEach((g) => state.filters[g].clear());
    syncChipStates();
    renderGrid();
  }

  function activeFilterCount() {
    return Object.keys(state.filters).reduce((sum, g) => sum + state.filters[g].size, 0);
  }

  function syncChipStates() {
    document.querySelectorAll('.chip').forEach((chip) => {
      const on = state.filters[chip.dataset.group].has(chip.dataset.value);
      chip.classList.toggle('is-active', on);
      chip.setAttribute('aria-pressed', String(on));
    });
    filterReset.hidden = activeFilterCount() === 0;
  }

  /* 그룹 간 AND, 그룹 내 OR (PRD 5.4) */
  function filterEntries() {
    const { continent, weather, time } = state.filters;

    return state.entries.filter((entry) => {
      if (continent.size && !continent.has(entry.point.continent)) return false;

      // 날씨/시간대 조건은 데이터가 있어야 판정할 수 있다
      if (weather.size || time.size) {
        if (!entry.weather) return false;
        if (weather.size && !weather.has(entry.weather.category)) return false;
        if (time.size && !time.has(entry.weather.isDay ? 'day' : 'night')) return false;
      }
      return true;
    });
  }

  /* ---------- 리스트 렌더 (PRD 5.5) ---------- */

  function renderGrid() {
    const items = filterEntries();

    grid.innerHTML = '';
    state.cardClocks = [];

    const hasFilters = activeFilterCount() > 0;
    filterEmpty.hidden = items.length > 0 || !hasFilters;

    if (!items.length) {
      listCount.textContent = '';
      // 필터가 없는데도 0개면 초기 로드가 실패한 상황이므로 에러 화면이 이미 떠 있다
      return;
    }

    listCount.textContent = hasFilters
      ? `조건에 맞는 ${items.length}곳`
      : `${items.length}곳의 지금`;

    const frag = document.createDocumentFragment();
    items.forEach((entry, i) => frag.appendChild(createCard(entry, i)));
    grid.appendChild(frag);
  }

  function createCard(entry, index) {
    const { point, weather } = entry;
    const card = document.createElement('div');
    card.className = weather ? 'card' : 'card card--error';
    card.style.animationDelay = `${Math.min(index, 11) * 40}ms`;

    const place = [point.city, point.country].filter(Boolean).join(' · ');
    const isLandmark = point.name && point.name !== point.city;

    card.innerHTML = `
      <div class="scene scene--card" data-weather="${weather ? weather.category : 'cloudy'}" data-daytime="${weather && weather.isDay ? 'day' : 'night'}" aria-hidden="true">
        ${sceneLayersHTML()}
      </div>
      <div class="card__overlay"></div>
      <div class="card__body">
        <p class="card__name">${escapeHTML(isLandmark ? point.name : point.city)}</p>
        <p class="card__place">${escapeHTML(place)}</p>
        <div class="card__spacer"></div>
        <div class="card__row">
          <div>
            <p class="card__temp">${weather ? `${weather.tempC}°` : '정보 없음'}</p>
            <p class="card__weather">
              <span class="card__icon" aria-hidden="true">${weather ? weatherIcon(weather.category, weather.isDay) : '—'}</span>
              <span>${weather ? escapeHTML(weather.label) : '다시 시도해 주세요'}</span>
            </p>
          </div>
          ${weather ? `
          <p class="card__time">
            <span data-clock>${formatTime(weather.utcOffset, false)}</span>
            <span class="card__badge">${weather.isDay ? '낮' : '밤'}</span>
          </p>` : ''}
        </div>
      </div>`;

    if (weather) {
      const clockEl = card.querySelector('[data-clock]');
      state.cardClocks.push({ el: clockEl, utcOffset: weather.utcOffset });
    }

    // 카드 전체를 덮는 버튼. 카드 본문에 <p>가 들어가므로 버튼을 밖에 두어야
    // <button> 안에 흐름 콘텐츠가 들어가는 잘못된 마크업을 피할 수 있다.
    const hit = document.createElement('button');
    hit.type = 'button';
    hit.className = 'card__hit';
    hit.setAttribute('aria-label', `${point.name || point.city} 상세 보기`);
    hit.addEventListener('click', () => openDetail(entry));
    card.appendChild(hit);

    return card;
  }

  /* 리스트의 현지 시각은 분 단위로만 보여주므로 20초마다 갱신하면 충분하다 */
  function startListClock() {
    if (listClockTimer) return;
    listClockTimer = setInterval(() => {
      state.cardClocks.forEach((c) => {
        if (c.el.isConnected) c.el.textContent = formatTime(c.utcOffset, false);
      });
    }, 20000);
  }

  /* ---------- 상세 화면 (PRD 5.6) ---------- */

  async function openDetail(entry) {
    const { point } = entry;
    showLoading(`${point.city}의 하늘을 여는 중…`);

    try {
      const weather = await withMinDelay(fetchWeather(point.lat, point.lon), MIN_LOADING_MS);
      entry.weather = weather;
      entry.error = null;
      state.detailEntry = entry;
      renderDetail(entry);
      showView('detail');
      startDetailClock();
      $('detail-back').focus();
    } catch (e) {
      showError(e.type || 'network', () => openDetail(entry), { showBack: true });
    }
  }

  function renderDetail(entry) {
    const { point, weather } = entry;
    const isLandmark = point.name && point.name !== point.city;

    $('detail-country').textContent = point.country || '';
    $('detail-city').textContent = point.city;
    // 랜드마크명이 없는 검색 도시는 행정구역으로 대신하되, 도시명과 같으면 비워둔다
    const subtitle = isLandmark ? point.name : (point.admin === point.city ? '' : point.admin || '');
    $('detail-landmark').textContent = subtitle;

    $('detail-icon').textContent = weatherIcon(weather.category, weather.isDay);
    $('detail-temp').textContent = `${weather.tempC}°`;
    $('detail-label').textContent = weather.label;
    $('detail-date').textContent = formatDate(weather.utcOffset);

    $('detail-feels').textContent = weather.feelsLike === null ? '—' : `${weather.feelsLike}°`;
    $('detail-wind').textContent = typeof weather.windSpeed === 'number'
      ? `${Math.round(weather.windSpeed)} km/h`
      : '—';
    $('detail-daynight').textContent = weather.isDay ? '낮' : '밤';

    paintScene(scene, weather.category, weather.isDay);
    tickDetailClock();
  }

  function tickDetailClock() {
    if (!state.detailEntry || !state.detailEntry.weather) return;
    $('detail-clock').textContent = formatTime(state.detailEntry.weather.utcOffset, true);
  }

  function startDetailClock() {
    stopDetailClock();
    detailClockTimer = setInterval(tickDetailClock, 1000);
  }

  function stopDetailClock() {
    if (detailClockTimer) {
      clearInterval(detailClockTimer);
      detailClockTimer = null;
    }
  }

  function backToList() {
    state.detailEntry = null;
    renderGrid();
    showView('list');
  }

  /* ---------- 검색 (PRD 5.3) ---------- */

  function closeSearchPanel() {
    searchPanel.hidden = true;
    searchPanel.innerHTML = '';
    searchInput.setAttribute('aria-expanded', 'false');
  }

  function showSearchStatus(text) {
    searchPanel.innerHTML = `<p class="search__status">${escapeHTML(text)}</p>`;
    searchPanel.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
  }

  async function runSearch(query) {
    showSearchStatus('찾는 중…');

    try {
      const results = await searchCity(query);
      renderSearchResults(results);
    } catch (e) {
      // 검색 결과 없음과 통신 실패를 구분해 안내한다 (PRD 5.2)
      // 일부 도시는 한글명으로 색인되어 있지 않아, 영문 표기를 함께 안내한다
      showSearchStatus(e.type === 'search-empty'
        ? '검색 결과가 없어요. 영문 이름으로도 찾을 수 있어요 (예: Seoul)'
        : '검색에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  function renderSearchResults(results) {
    searchPanel.innerHTML = '';

    results.forEach((city) => {
      const sub = [city.admin, city.country].filter(Boolean).join(', ');
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'search__item';
      item.setAttribute('role', 'option');
      item.innerHTML = `
        <span class="search__item-name">${escapeHTML(city.name)}</span>
        <span class="search__item-sub">${escapeHTML(sub)}</span>`;
      item.addEventListener('click', () => selectCity(city));
      searchPanel.appendChild(item);
    });

    searchPanel.hidden = false;
    searchInput.setAttribute('aria-expanded', 'true');
  }

  /* 검색으로 고른 도시는 세션 리스트에 남고, 곧바로 상세 화면으로 넘어간다 */
  function selectCity(city) {
    closeSearchPanel();
    searchInput.value = '';
    searchClear.hidden = true;

    // 이미 리스트에 있는 지점이면 카드를 새로 만들지 않고 그대로 연다
    let entry = state.entries.find((e) => isSamePlace(e.point, city));

    if (!entry) {
      entry = { point: city, weather: getCachedWeather(city.lat, city.lon), error: null };
      state.entries.push(entry);
    }

    openDetail(entry);
  }

  /* ---------- 이벤트 바인딩 ---------- */

  function bindEvents() {
    // 필터 칩 (이벤트 위임 — 칩은 다시 그려질 수 있다)
    $('filters').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (chip) toggleFilter(chip.dataset.group, chip.dataset.value);
    });

    filterReset.addEventListener('click', resetFilters);
    $('filter-empty-reset').addEventListener('click', resetFilters);

    // 상세 / 에러
    $('detail-back').addEventListener('click', backToList);
    $('error-back').addEventListener('click', backToList);
    $('error-retry').addEventListener('click', () => {
      if (state.retryAction) state.retryAction();
    });

    // 검색 입력 (디바운스)
    searchInput.addEventListener('input', () => {
      const query = searchInput.value.trim();
      searchClear.hidden = query.length === 0;
      clearTimeout(searchTimer);

      if (!query) {
        closeSearchPanel();
        return;
      }
      searchTimer = setTimeout(() => runSearch(query), SEARCH_DEBOUNCE_MS);
    });

    searchClear.addEventListener('click', () => {
      searchInput.value = '';
      searchClear.hidden = true;
      closeSearchPanel();
      searchInput.focus();
    });

    // 바깥 클릭 / Escape 로 검색 패널 닫기
    document.addEventListener('click', (e) => {
      if (!$('search').contains(e.target)) closeSearchPanel();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!searchPanel.hidden) {
        closeSearchPanel();
      } else if (views.detail.classList.contains('is-active')) {
        backToList();
      }
    });
  }

  /* ---------- 시작 ---------- */

  paintAmbientScene();
  bindEvents();
  loadLandmarks();
})();
