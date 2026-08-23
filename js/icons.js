/* ==========================================================================
   icons.js — 날씨 선형 아이콘 (인라인 SVG)

   3d/icon-*.glb 6종이 있지만 쓰지 않는다. 레퍼런스가 선형(line-art)이고,
   유리바 안 20px 아이콘 하나를 위해 3D를 띄우는 건 과하다.

   전부 stroke 기반이라 색은 currentColor를 따르고, 크기는 CSS(width/height)로 정한다.
   landmarks.js의 describeWeather() 카테고리를 그대로 키로 쓴다.
   ========================================================================== */

/* 24×24 viewBox 공통. stroke-width 1.5 / 둥근 캡 — 레퍼런스의 가는 선 느낌. */
function svg(paths) {
  return `<svg class="wicon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

/* 해 — 원 + 8방향 광선 */
const SUN_RAYS = [
  'M12 2.4v2.1', 'M12 19.5v2.1', 'M2.4 12h2.1', 'M19.5 12h2.1',
  'M5.2 5.2l1.5 1.5', 'M17.3 17.3l1.5 1.5', 'M18.8 5.2l-1.5 1.5', 'M6.7 17.3l-1.5 1.5'
].map((d) => `<path d="${d}"/>`).join('');

/* 구름 윤곽 — 아래가 평평한 뭉게구름 한 덩이 */
const CLOUD = '<path d="M6.6 17.4h9.6a3.7 3.7 0 0 0 .45-7.37 5 5 0 0 0-9.45-1.03 4 4 0 0 0-.6 8.4Z"/>';

const WEATHER_ICONS = {
  /* 맑음 */
  clear: svg(`<circle cx="12" cy="12" r="4.2"/>${SUN_RAYS}`),

  /* 구름 조금 — 해가 왼쪽 위에서 구름 뒤로 반쯤 숨는다.
     22px에서도 해와 구름이 각각 무엇인지 알아볼 수 있어야 하므로
     해는 온전한 원 + 짧은 광선 4개로 크게 잡고, 구름은 오른쪽 아래로 내린다. */
  partly: svg(`
    <circle cx="8.4" cy="7.8" r="2.9"/>
    <path d="M8.4 2.3v1.3"/><path d="M2.9 7.8h1.3"/>
    <path d="M4.5 3.9l.93.93"/><path d="M12.3 3.9l-.93.93"/>
    <path d="M10.2 20.4h7.2a3.5 3.5 0 0 0 .42-6.98 4.7 4.7 0 0 0-8.86-1.02 3.8 3.8 0 0 0 1.24 8Z"/>`),

  /* 흐림 — 구름 두 겹. 뒤 구름을 위로 확실히 빼고 앞 구름과 겹치지 않게 띄워야
     작은 크기에서 한 덩어리로 뭉치지 않는다. */
  cloudy: svg(`
    <path d="M9.6 7.6a4 4 0 0 1 7.3 1.5 2.9 2.9 0 0 1 1.5 5.2"/>
    <path d="M6.2 20.4h8.3a3.5 3.5 0 0 0 .42-6.98 4.7 4.7 0 0 0-8.86-1.02 3.8 3.8 0 0 0 .14 8Z"/>`),

  /* 안개 — 구름 + 가로선 */
  fog: svg(`${CLOUD}<path d="M4.8 20.2h6.2"/><path d="M13.6 20.2h5.6"/><path d="M7.4 23h9"/>`),

  /* 비 — 빗줄기 3개를 사선으로 */
  rain: svg(`${CLOUD}<path d="M8.6 19.4l-1 2.4"/><path d="M12.4 19.4l-1 2.4"/><path d="M16.2 19.4l-1 2.4"/>`),

  /* 눈 — 육각 눈송이 대신 작은 별표 3개 (20px에서도 뭉개지지 않는다) */
  snow: svg(`${CLOUD}
    <path d="M8.4 19.4v2.6"/><path d="M7.3 20l2.2 1.3"/><path d="M9.5 20l-2.2 1.3"/>
    <path d="M15 19.4v2.6"/><path d="M13.9 20l2.2 1.3"/><path d="M16.1 20l-2.2 1.3"/>`),

  /* 뇌우 — 구름 + 번개 */
  storm: svg(`${CLOUD}<path d="M13 18.6l-3.1 3.5h2.7l-1 2.6"/>`)
};

/* 카테고리(+ weathercode)로 아이콘 하나를 고른다.
   describeWeather()의 5개 카테고리 위에, 눈으로 구분되는 두 가지를 코드로 더 갈라낸다:
   - 안개(45,48)는 흐림 카테고리지만 아이콘은 달라야 알아본다
   - 구름 조금(1,2)과 흐림(3)도 마찬가지 */
function weatherIconSVG(category, code) {
  if (code === 45 || code === 48) return WEATHER_ICONS.fog;
  if (code === 1 || code === 2) return WEATHER_ICONS.partly;
  return WEATHER_ICONS[category] || WEATHER_ICONS.cloudy;
}
