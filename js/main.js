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
    detailSpots: [],       // [{ name, lat, lon, isHome, weather }] — 랜드마크 + 인근 지구
    detailSpotIndex: 0,    // 지도에서 현재 선택된 지점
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
    scene.classList.remove('scene--photo'); // 리스트에서는 랜드마크 사진을 걷는다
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

  /* ---------- 인근 지구 선형 지도 ---------- */

  const MAP_SIZE = 300;   // SVG viewBox 한 변
  const MAP_PAD = 46;     // 라벨이 잘리지 않도록 두는 여백
  const HULL_MARGIN = 24; // 지점들을 감싸는 윤곽선을 바깥으로 밀어내는 거리

  /* 멀리 떨어진 지구 하나가 나머지를 한 점에 뭉치게 하는 걸 막는다.
     중심에서의 방위와 거리 순서는 그대로 두고 거리만 완만하게 압축하는 축척이다.
     실제 축척은 아니지만, 이 지도는 위치를 가리키는 개념도이므로 읽히는 쪽을 택했다. */
  const MAP_COMPRESS = 0.62;

  function compressRadially(points) {
    const cx = points.reduce((s, p) => s + p.px, 0) / points.length;
    const cy = points.reduce((s, p) => s + p.py, 0) / points.length;

    const polar = points.map((p) => {
      const dx = p.px - cx, dy = p.py - cy;
      return { p, r: Math.hypot(dx, dy), a: Math.atan2(dy, dx) };
    });
    const maxR = Math.max(...polar.map((q) => q.r)) || 1;

    return polar.map(({ p, r, a }) => {
      const nr = Math.pow(r / maxR, MAP_COMPRESS);
      return { ...p, px: cx + Math.cos(a) * nr, py: cy + Math.sin(a) * nr };
    });
  }

  /* 좁은 범위에서는 경도 1도가 위도 1도보다 짧다. cos 보정을 해야 지도 비율이 실제와 맞는다.
     그 뒤 가로세로 비율을 유지한 채 viewBox 안에 가운데 정렬한다. */
  function projectPoints(points) {
    const meanLat = points.reduce((s, p) => s + p.lat, 0) / points.length;
    const k = Math.cos((meanLat * Math.PI) / 180);
    const raw = compressRadially(points.map((p) => ({ ...p, px: p.lon * k, py: -p.lat })));

    const xs = raw.map((p) => p.px);
    const ys = raw.map((p) => p.py);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const span = Math.max(maxX - minX, maxY - minY) || 1;
    const inner = MAP_SIZE - MAP_PAD * 2;
    const offX = (span - (maxX - minX)) / 2;
    const offY = (span - (maxY - minY)) / 2;

    return raw.map((p) => ({
      ...p,
      x: MAP_PAD + ((p.px - minX + offX) / span) * inner,
      y: MAP_PAD + ((p.py - minY + offY) / span) * inner
    }));
  }

  /* 볼록 껍질 (Andrew's monotone chain) — 바깥 지점들만 남긴다 */
  function convexHull(points) {
    const pts = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    if (pts.length < 3) return pts;

    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const half = (list) => {
      const out = [];
      for (const p of list) {
        while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
        out.push(p);
      }
      out.pop();
      return out;
    };
    return half(pts).concat(half(pts.slice().reverse()));
  }

  /* 껍질을 중심에서 바깥으로 밀어, 마커가 선 위에 얹히지 않고 안에 들어오게 한다 */
  function expandFromCenter(hull, margin) {
    const cx = hull.reduce((s, p) => s + p.x, 0) / hull.length;
    const cy = hull.reduce((s, p) => s + p.y, 0) / hull.length;
    return hull.map((p) => {
      const dx = p.x - cx, dy = p.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      return { x: p.x + (dx / d) * margin, y: p.y + (dy / d) * margin };
    });
  }

  /* 닫힌 Catmull-Rom 곡선 → 3차 베지어. 각진 다각형 대신 손으로 그린 듯한 윤곽이 된다. */
  function smoothClosedPath(pts) {
    const n = pts.length;
    if (n < 3) return '';
    const r = (v) => v.toFixed(1);
    let d = `M ${r(pts[0].x)} ${r(pts[0].y)}`;
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
      d += ` C ${r(p1.x + (p2.x - p0.x) / 6)} ${r(p1.y + (p2.y - p0.y) / 6)},` +
           ` ${r(p2.x - (p3.x - p1.x) / 6)} ${r(p2.y - (p3.y - p1.y) / 6)},` +
           ` ${r(p2.x)} ${r(p2.y)}`;
    }
    return d + ' Z';
  }

  function renderMap(spots) {
    const mapbox = $('mapbox');
    const detail = document.querySelector('.detail');

    if (!spots || spots.length < 2) {
      mapbox.hidden = true;
      detail.classList.add('detail--no-map');
      $('map').innerHTML = '';
      return;
    }

    mapbox.hidden = false;
    detail.classList.remove('detail--no-map');

    const pts = projectPoints(spots);
    const home = pts[0];
    const outline = smoothClosedPath(expandFromCenter(convexHull(pts), HULL_MARGIN));

    const spokes = pts.slice(1)
      .map((p) => `<line class="map__spoke" x1="${home.x.toFixed(1)}" y1="${home.y.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" />`)
      .join('');

    // 라벨 위치를 먼저 정한다: 중심보다 왼쪽 지점은 왼쪽으로 뽑아야 서로 부딪히지 않는다
    const placed = pts.map((p, i) => {
      const left = p.x < MAP_SIZE / 2;
      return { i, left, anchor: left ? 'end' : 'start', tx: p.x + (left ? -8 : 8), ty: p.y + 2 };
    });

    // 같은 쪽에 붙은 라벨끼리 겹치면 아래로 밀어낸다 (라벨 + 온도 두 줄 = 약 13px)
    const LABEL_H = 13;
    ['end', 'start'].forEach((side) => {
      placed.filter((l) => l.anchor === side).sort((a, b) => a.ty - b.ty)
        .reduce((prev, cur) => {
          if (prev && cur.ty - prev.ty < LABEL_H && Math.abs(cur.tx - prev.tx) < 70) {
            cur.ty = prev.ty + LABEL_H;
          }
          return cur;
        }, null);
    });

    const markers = pts.map((p, i) => {
      const l = placed[i];
      const cx = p.x.toFixed(1), cy = p.y.toFixed(1);
      const tx = l.tx.toFixed(1);
      return `
        <g class="map__point${i === 0 ? ' map__point--home' : ''}" data-spot="${i}"
           role="button" tabindex="0" aria-label="${escapeHTML(p.name)} 날씨 보기">
          <circle class="map__hit" cx="${cx}" cy="${cy}" r="15" />
          <circle class="map__dot" cx="${cx}" cy="${cy}" r="${i === 0 ? 4.5 : 3}" />
          <text class="map__label" x="${tx}" y="${l.ty.toFixed(1)}" text-anchor="${l.anchor}">${escapeHTML(p.name)}</text>
          <text class="map__temp" x="${tx}" y="${(l.ty + 9).toFixed(1)}" text-anchor="${l.anchor}" data-temp="${i}"></text>
        </g>`;
    }).join('');

    $('map').innerHTML =
      `<svg viewBox="0 0 ${MAP_SIZE} ${MAP_SIZE}" role="group" aria-label="인근 지역 지도">` +
      `<path class="map__outline" d="${outline}" />${spokes}${markers}</svg>`;
  }

  /* 지도 마커의 온도 뱃지를 채운다 (날씨를 받아온 뒤 호출) */
  function paintMapTemps(spots) {
    spots.forEach((spot, i) => {
      const el = $('map').querySelector(`[data-temp="${i}"]`);
      if (el) el.textContent = spot.weather ? `${spot.weather.tempC}°` : '';
    });
  }

  function markSelectedSpot(index) {
    $('map').querySelectorAll('.map__point').forEach((g) => {
      g.classList.toggle('is-selected', Number(g.dataset.spot) === index);
    });
  }

  /* ---------- 상세 화면 (PRD 5.6) ---------- */

  /* 상세로 들어갈 때 그 랜드마크의 사진을 배경에 깐다.
     검색으로 추가된 도시는 사진이 없으므로 CSS 씬만 남긴다. */
  function applyScenePhoto(landmarkId) {
    const known = landmarkId && LANDMARKS.some((l) => l.id === landmarkId);
    if (!known) {
      scene.classList.remove('scene--photo');
      return;
    }

    const src = `assets/images/${landmarkId}.jpg`;
    const img = new Image();
    img.onload = () => {
      // 로딩 중 화면이 바뀌었을 수 있으니 현재 상세와 같은 랜드마크일 때만 반영
      if (state.detailEntry && state.detailEntry.point.id === landmarkId) {
        $('scene-photo').style.backgroundImage = `url("${src}")`;
        scene.classList.add('scene--photo');
      }
    };
    img.onerror = () => scene.classList.remove('scene--photo');
    img.src = src;
  }

  async function openDetail(entry) {
    const { point } = entry;
    showLoading(`${point.city}의 하늘을 여는 중…`);

    // 랜드마크 + 인근 지구를 한 배열로 묶어 요청 1회로 모두 가져온다.
    // 그래야 지도에서 지점을 눌렀을 때 추가 요청 없이 즉시 바뀐다.
    const districts = districtsFor(point.id) || [];
    const spots = [{ name: point.name || point.city, lat: point.lat, lon: point.lon, isHome: true }]
      .concat(districts.map((d) => ({ ...d, isHome: false })));

    try {
      const results = await withMinDelay(fetchWeatherBatch(spots), MIN_LOADING_MS);

      if (!results[0].weather) throw { type: results[0].error || 'nodata' };
      results.forEach((r, i) => { spots[i].weather = r.weather; });

      entry.weather = spots[0].weather;
      entry.error = null;
      state.detailEntry = entry;
      state.detailSpots = spots;

      renderMap(districts.length ? spots : null);
      paintMapTemps(spots);
      applyScenePhoto(point.id);
      selectSpot(0);

      showView('detail');
      startDetailClock();
      $('detail-back').focus();
    } catch (e) {
      showError(e.type || 'network', () => openDetail(entry), { showBack: true });
    }
  }

  /* 지도에서 고른 지점(0 = 랜드마크 자신)의 날씨로 오른쪽 패널과 배경을 갱신한다.
     데이터는 이미 받아둔 상태라 네트워크 요청이 없다. */
  function selectSpot(index) {
    const spots = state.detailSpots;
    if (!spots || !spots[index] || !spots[index].weather) return;

    state.detailSpotIndex = index;
    markSelectedSpot(index);

    const entry = state.detailEntry;
    const point = entry.point;
    const spot = spots[index];
    const weather = spot.weather;

    $('detail-country').textContent = point.country || '';
    $('detail-city').textContent = point.city;

    // 0번은 랜드마크 자신, 그 외에는 선택한 지구 이름을 보여준다.
    // 검색 도시는 랜드마크명이 없으므로 행정구역으로 대신하되 도시명과 같으면 비운다.
    const isLandmark = point.name && point.name !== point.city;
    $('detail-spot').textContent = index === 0
      ? (isLandmark ? point.name : (point.admin === point.city ? '' : point.admin || ''))
      : spot.name;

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

  function currentSpotWeather() {
    const spots = state.detailSpots;
    const i = state.detailSpotIndex;
    return spots && spots[i] ? spots[i].weather : null;
  }

  function tickDetailClock() {
    const weather = currentSpotWeather();
    if (!weather) return;
    $('detail-clock').textContent = formatTime(weather.utcOffset, true);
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

    // 지도 지점 선택 (마커는 다시 그려지므로 위임으로 처리)
    $('map').addEventListener('click', (e) => {
      const g = e.target.closest('.map__point');
      if (g) selectSpot(Number(g.dataset.spot));
    });

    $('map').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const g = e.target.closest('.map__point');
      if (!g) return;
      e.preventDefault();
      selectSpot(Number(g.dataset.spot));
    });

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
