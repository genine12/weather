/* ==========================================================================
   main.js — 상태 · 화면 전환 · 데이터 로드
   landmarks.js → icons.js → api.js → wbar.js 다음에 로드된다.
   (번들러가 없어 전역 변수로 참조한다)
   ========================================================================== */

(function () {
  'use strict';

  const MIN_LOADING_MS = 700; // 응답이 빨라도 로딩이 깜빡이지 않게

  const state = {
    place: null,       // 지금 보고 있는 장소
    home: null,        // 처음 잡은 "내 위치"(실패 시 서울) — "현위치로 돌아가기"의 목적지
    weather: null,
    globe: false,      // 지구본 모드인가
    retryAction: null
  };

  const $ = (id) => document.getElementById(id);

  const scene = $('scene');
  const views = {
    loading: $('view-loading'),
    main: $('view-main'),
    error: $('view-error')
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* 최소 노출 시간을 보장한 채 기다린다. 실패해도 최소 시간은 지킨다. */
  async function withMinDelay(promise, ms) {
    const [settled] = await Promise.allSettled([promise, sleep(ms)]);
    if (settled.status === 'rejected') throw settled.reason;
    return settled.value;
  }

  /* ---------- 화면 전환 ---------- */

  function showView(name) {
    Object.keys(views).forEach((k) => {
      views[k].classList.toggle('is-active', k === name);
    });
  }

  function showLoading(message) {
    $('loader-message').textContent = message || '지금 하늘을 살펴보는 중…';
    showView('loading');
  }

  const ERROR_COPY = {
    network: {
      title: '날씨 정보를 불러오지 못했어요',
      message: '네트워크 상태를 확인한 뒤 다시 시도해 주세요.'
    },
    nodata: {
      title: '일시적으로 정보를 가져올 수 없어요',
      message: '좌표는 찾았지만 날씨 데이터가 비어 있습니다.'
    }
  };

  function showError(type, retryAction) {
    const copy = ERROR_COPY[type] || ERROR_COPY.network;
    $('error-title').textContent = copy.title;
    $('error-message').textContent = copy.message;
    state.retryAction = retryAction;
    showView('error');
  }

  /* ---------- 배경 씬 ---------- */

  function paintScene(weather) {
    scene.dataset.weather = weather.category || 'cloudy';
    scene.dataset.daytime = weather.isDay ? 'day' : 'night';

    /* 3D 무대(stage.js)는 모듈이라 defer로 늦게 실행된다.
       이벤트로 알리고, 아직 초기화 전이라면 읽어갈 수 있게 전역에도 남긴다. */
    window.__weather = weather;
    document.dispatchEvent(new CustomEvent('weather:change', { detail: weather }));
  }

  /* ---------- 장소 표시 ---------- */

  /* 장소를 하나 골라 화면 전체(배경 · 유리바)를 그 날씨로 칠한다 */
  async function showPlace(place, loadingMessage) {
    showLoading(loadingMessage);

    try {
      const weather = await withMinDelay(
        fetchWeather(place.lat, place.lon),
        MIN_LOADING_MS
      );

      // 현재 위치는 대륙을 몰랐다. 응답의 타임존으로 이제 채운다.
      if (!place.continent) {
        place.continent = continentFromTimezone(weather.timezone, place.lat);
      }

      state.place = place;
      state.weather = weather;

      paintScene(weather);
      renderWeatherBar($('wbar-slot'), place, weather);
      updateHomeButton();
      showView('main');
    } catch (e) {
      showError(e.type || 'network', () => showPlace(place, loadingMessage));
    }
  }

  /* ---------- 시작 ---------- */

  async function start() {
    showLoading('지금 있는 곳의 하늘을 여는 중…');

    // 위치는 실패해도 서울을 돌려주므로 여기서 분기할 필요가 없다
    const place = await resolveCurrentPlace();
    state.home = place;
    await showPlace(place);
  }

  /* ---------- 현위치로 돌아가기 ----------
     다른 장소(랜드마크·검색)를 보고 있을 때만 하단 가운데에 작게 뜬다. */

  const homeBtn = $('btn-home');

  function updateHomeButton() {
    homeBtn.hidden = !state.home || state.place === state.home;
  }

  homeBtn.addEventListener('click', () => {
    if (!state.home || state.place === state.home) return;
    if (state.globe) setGlobeMode(false);
    showPlace(state.home, '내 위치의 하늘로 돌아가는 중…');
  });

  /* ---------- 10일 예보 바깥 클릭 시 접기 ----------
     펼친 예보는 바(.wbar) 바깥 어디를 눌러도 접힌다 — 섬·독·빈 하늘 모두.
     캔버스가 포인터를 받으므로 document 캡처 단계에서 본다. */
  document.addEventListener('pointerdown', (e) => {
    const wbar = $('wbar-slot').querySelector('.wbar');
    if (!wbar || wbar.contains(e.target)) return;
    const forecast = wbar.querySelector('.wbar__forecast.is-open');
    if (!forecast) return;
    collapseForecast(wbar);
  }, true);

  /* ---------- 지구본 ---------- */

  const globeBtn = $('btn-globe');
  const continentLabel = $('continent-label');
  const landmarkList = $('landmark-list');

  function setGlobeMode(on) {
    state.globe = on;
    views.main.classList.toggle('is-globe', on);
    globeBtn.setAttribute('aria-pressed', String(on));
    globeBtn.setAttribute('aria-label', on ? '지구본 닫기' : '지구본으로 다른 곳 보기');
    document.dispatchEvent(new CustomEvent(on ? 'globe:open' : 'globe:close'));

    if (!on) {
      showContinentLabel(null);
      hideLandmarkList();
    }
  }

  globeBtn.addEventListener('click', () => setGlobeMode(!state.globe));

  function showContinentLabel(text) {
    continentLabel.textContent = text || '';
    continentLabel.classList.toggle('is-on', !!text);
  }

  document.addEventListener('globe:hover', (e) => {
    // 목록이 열려 있으면 그 대륙 이름이 제목 역할이다. 오버레이가 캔버스를 덮으며
    // 날아오는 pointerleave(호버 null)에 지워지면 안 된다.
    if (!landmarkList.hidden) return;
    showContinentLabel(e.detail ? e.detail.label : null);
  });

  document.addEventListener('globe:select', (e) => {
    const land = e.detail;
    if (!land) return;

    // 남극에는 랜드마크가 없다 (globe.js의 key: null)
    if (!land.key) {
      showContinentLabel('남극 · 아직 랜드마크가 없어요');
      setTimeout(() => showContinentLabel(null), 2200);
      return;
    }
    openContinent(land);
  });

  /* ---------- 대륙별 랜드마크 ---------- */

  function hideLandmarkList() {
    if (landmarkList.hidden) return;
    landmarkList.hidden = true;
    landmarkList.innerHTML = '';
    views.main.classList.remove('is-list');
    // 목록이 걷히면 위에 떠 있던 대륙 이름도 함께 걷고, 떠 있던 대륙도 내려놓는다
    showContinentLabel(null);
    document.dispatchEvent(new CustomEvent('globe:deselect'));
  }

  let openingContinent = null;   // 응답을 기다리는 사이 다른 대륙을 골랐을 때 옛 결과를 버리기 위해
  let listOpenedAt = 0;          // 목록이 열린 시각 — 터치의 지연 click을 걸러내기 위해

  async function openContinent(land) {
    const spots = LANDMARKS.filter((l) => l.continent === land.key);
    if (!spots.length) return;

    // 대륙 이름은 상단에 그대로 띄워 두고, 그 아래로 패널이 올라온다
    showContinentLabel(land.label);
    landmarkList.hidden = false;
    listOpenedAt = performance.now();
    views.main.classList.add('is-list');   // 독이 물러난다 (패널 뒤로 비치지 않게)
    landmarkList.innerHTML =
      '<div class="llist glass"><p class="landmark-list__status">날씨를 모으는 중…</p></div>';
    openingContinent = land;

    try {
      // 대륙 하나는 최대 9곳. 배치 요청 1회로 전부 가져온다.
      const results = await fetchWeatherBatch(spots);
      if (openingContinent !== land || landmarkList.hidden) return;
      renderLandmarkList(landmarkList, results, (entry) => {
        setGlobeMode(false);
        showPlace(entry.point);
      });
    } catch (e) {
      if (openingContinent !== land || landmarkList.hidden) return;
      landmarkList.innerHTML =
        '<div class="llist glass"><p class="landmark-list__status">날씨를 불러오지 못했어요. 다시 시도해 주세요.</p></div>';
    }
  }

  // 패널 바깥(막)을 누르면 지구본으로 돌아간다 — 별도의 뒤로 가기 버튼은 없다.
  // 단, 열린 직후의 click은 무시한다: 터치 기기는 대륙을 탭한 뒤 호환용 마우스
  // 이벤트(mousedown/mouseup/click)를 "뒤늦게" 보내는데, 그 click이 방금 열린 막에
  // 떨어져 목록이 열리자마자 닫혔다(모바일에서 대륙 선택이 안 되는 것처럼 보였다).
  const LIST_CLICK_GUARD_MS = 500;
  landmarkList.addEventListener('click', (e) => {
    if (e.target !== landmarkList) return;
    if (performance.now() - listOpenedAt < LIST_CLICK_GUARD_MS) return;
    hideLandmarkList();
  });

  /* ---------- 검색 ---------- */

  const SEARCH_DEBOUNCE_MS = 300;

  const searchPanel = $('searchpanel');
  const searchInput = $('search-input');
  const searchResults = $('search-results');
  let searchTimer = null;

  /* 검색이 열리면 유리바와 독이 물러나고(is-search) 검색창만 남는다.
     닫기 버튼은 따로 없다 — 검색창 바깥(막)을 누르면 이전 화면으로 돌아간다. */
  let searchOpenedAt = 0;

  function openSearch() {
    searchPanel.hidden = false;
    searchOpenedAt = performance.now();
    views.main.classList.add('is-search');
    searchResults.innerHTML = '';
    searchInput.value = '';
    searchInput.focus();
  }

  function closeSearch() {
    if (searchPanel.hidden) return;
    searchPanel.hidden = true;
    views.main.classList.remove('is-search');
    clearTimeout(searchTimer);
    searchInput.setAttribute('aria-expanded', 'false');
  }

  function searchStatus(text) {
    searchResults.innerHTML = `<p class="searchpanel__status">${text}</p>`;
    searchInput.setAttribute('aria-expanded', 'true');
  }

  async function runSearch(query) {
    searchStatus('찾는 중…');
    try {
      renderSearchResults(await searchCity(query));
    } catch (e) {
      // 결과 없음과 통신 실패를 구분해 안내한다.
      // 일부 도시는 한글명으로 색인되어 있지 않아 영문 표기를 함께 알려준다.
      searchStatus(e.type === 'search-empty'
        ? '검색 결과가 없어요. 영문 이름으로도 찾을 수 있어요 (예: Seoul)'
        : '검색에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  function renderSearchResults(cities) {
    searchResults.innerHTML = '';

    cities.forEach((city) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'searchpanel__item';
      item.setAttribute('role', 'option');
      item.innerHTML =
        `<span class="searchpanel__item-name"></span>
         <span class="searchpanel__item-sub"></span>`;
      item.querySelector('.searchpanel__item-name').textContent = city.name;
      item.querySelector('.searchpanel__item-sub').textContent =
        [city.admin, city.country].filter(Boolean).join(', ');

      item.addEventListener('click', () => {
        closeSearch();
        if (state.globe) setGlobeMode(false);
        showPlace(city);
      });
      searchResults.appendChild(item);
    });

    searchInput.setAttribute('aria-expanded', 'true');
  }

  $('btn-search').addEventListener('click', openSearch);

  // 막(검색창 바깥)을 누르면 닫는다. 상자 안의 클릭은 버블링돼 올라오지만 target이 다르다.
  // 열린 직후의 click은 무시한다 (랜드마크 목록과 같은 이유 — 터치의 지연 click).
  searchPanel.addEventListener('click', (e) => {
    if (e.target !== searchPanel) return;
    if (performance.now() - searchOpenedAt < 500) return;
    closeSearch();
  });

  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim();
    clearTimeout(searchTimer);
    if (!q) {
      searchResults.innerHTML = '';
      return;
    }
    searchTimer = setTimeout(() => runSearch(q), SEARCH_DEBOUNCE_MS);
  });

  /* ---------- 이벤트 ---------- */

  $('error-retry').addEventListener('click', () => {
    if (state.retryAction) state.retryAction();
  });

  // 지구본이 열려 있으면 Escape로 닫는다
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // 위에 덮인 것부터 하나씩 걷는다: 검색 → 랜드마크 목록 → 지구본
    if (!searchPanel.hidden) closeSearch();
    else if (!landmarkList.hidden) hideLandmarkList();
    else if (state.globe) setGlobeMode(false);
  });

  start();
})();
