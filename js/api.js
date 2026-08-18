/* ==========================================================================
   api.js — Open-Meteo 통신 레이어 (fetch + 캐시 + 에러 정규화)
   landmarks.js 다음, main.js 앞에 로드된다.
   ========================================================================== */

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';

const REQUEST_TIMEOUT = 8000; // ms
const CACHE_TTL = 10 * 60 * 1000; // 10분 (PRD 9: 동일 지점 반복 조회 시 재요청 방지)

/* key: "lat,lon" (소수 3자리 반올림) → { data, ts } */
const weatherCache = new Map();

/* 화면단이 PRD 5.2 표대로 메시지를 고를 수 있도록 type을 붙여 던진다.
   'network' = 통신/서버 실패, 'nodata' = 응답은 왔지만 날씨 값이 비어 있음 */
function apiError(type, message) {
  const err = new Error(message);
  err.type = type;
  return err;
}

function cacheKey(lat, lon) {
  return `${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
}

/* AbortController로 타임아웃을 걸어 fetch가 무한정 매달리지 않게 한다 */
async function fetchJSON(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);

  let response;
  try {
    response = await fetch(url, { signal: controller.signal });
  } catch (e) {
    throw apiError('network', '네트워크 요청에 실패했습니다.');
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw apiError('network', `서버가 ${response.status} 응답을 반환했습니다.`);
  }

  try {
    return await response.json();
  } catch (e) {
    throw apiError('network', '응답을 해석하지 못했습니다.');
  }
}

/* Open-Meteo 응답 1건 → 앱 내부에서 쓰는 단일 형태로 정규화.
   두 가지 응답 형태를 모두 받는다:
   - current_weather=true  → raw.current_weather (배치 조회용, 체감 온도 없음)
   - current=...           → raw.current         (상세 조회용, 체감 온도 포함)
   두 파라미터를 동시에 보내면 current 쪽이 무시되므로 요청을 나눠서 쓴다. */
function normalizeWeather(raw) {
  const legacy = raw && raw.current_weather;
  const modern = raw && raw.current;

  let tempC;
  let code;
  let isDay;
  let wind;
  let apparent = null;

  if (modern && typeof modern.temperature_2m === 'number') {
    tempC = modern.temperature_2m;
    code = modern.weather_code;
    isDay = modern.is_day;
    wind = modern.wind_speed_10m;
    if (typeof modern.apparent_temperature === 'number') apparent = Math.round(modern.apparent_temperature);
  } else if (legacy && typeof legacy.temperature === 'number') {
    tempC = legacy.temperature;
    code = legacy.weathercode;
    isDay = legacy.is_day;
    wind = legacy.windspeed;
  } else {
    throw apiError('nodata', '날씨 데이터가 비어 있습니다.');
  }

  const info = describeWeather(code);

  return {
    tempC: Math.round(tempC),
    feelsLike: apparent,
    windSpeed: wind,
    code: code,
    category: info.category,
    label: info.label,
    isDay: isDay === 1,
    utcOffset: raw.utc_offset_seconds || 0,
    timezone: raw.timezone || 'UTC',
    fetchedAt: Date.now()
  };
}

/* 여러 좌표를 요청 1회로 처리한다.
   Open-Meteo는 latitude/longitude에 콤마 목록을 받으면 같은 순서의 배열을 돌려준다. */
async function fetchWeatherBatch(points) {
  if (!points.length) return [];

  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat).join(','),
    longitude: points.map((p) => p.lon).join(','),
    current_weather: 'true',
    timezone: 'auto'
  });

  const raw = await fetchJSON(`${FORECAST_URL}?${params}`);
  // 좌표가 1개면 객체, 2개 이상이면 배열로 온다
  const list = Array.isArray(raw) ? raw : [raw];

  return points.map((point, i) => {
    try {
      const weather = normalizeWeather(list[i]);
      weatherCache.set(cacheKey(point.lat, point.lon), { data: weather, ts: Date.now() });
      return { point, weather, error: null };
    } catch (e) {
      // 일부 지점만 실패해도 나머지 카드는 살린다
      return { point, weather: null, error: e.type || 'nodata' };
    }
  });
}

/* 단건 조회 — 상세 화면용. 체감 온도와 풍속까지 함께 요청한다. */
async function fetchWeather(lat, lon, options) {
  const opts = options || {};
  const key = cacheKey(lat, lon);
  const cached = weatherCache.get(key);

  // 체감 온도가 이미 채워진 캐시만 상세 화면에서 재사용한다 (PRD 9)
  if (!opts.force && cached && Date.now() - cached.ts < CACHE_TTL && cached.data.feelsLike !== null) {
    return cached.data;
  }

  const params = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: 'temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m',
    timezone: 'auto'
  });

  const raw = await fetchJSON(`${FORECAST_URL}?${params}`);
  const weather = normalizeWeather(Array.isArray(raw) ? raw[0] : raw);
  weatherCache.set(key, { data: weather, ts: Date.now() });
  return weather;
}

/* 캐시에 살아 있는 값만 꺼낸다 (없으면 null) */
function getCachedWeather(lat, lon) {
  const cached = weatherCache.get(cacheKey(lat, lon));
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;
  return null;
}

/* 도시 검색 (PRD 5.3) — 결과가 0건이면 'search-empty'로 구분해 던진다 */
async function searchCity(query) {
  const params = new URLSearchParams({
    name: query,
    count: '8',
    language: 'ko',
    format: 'json'
  });

  const raw = await fetchJSON(`${GEOCODING_URL}?${params}`);
  const results = raw && raw.results;

  if (!results || !results.length) {
    throw apiError('search-empty', '검색 결과가 없습니다.');
  }

  return results.map((r) => ({
    id: `geo-${r.id}`,
    name: r.name,
    city: r.name,
    country: r.country || '',
    admin: r.admin1 || '',
    continent: continentFromTimezone(r.timezone, r.latitude),
    lat: r.latitude,
    lon: r.longitude,
    isSearched: true
  }));
}

/* 지오코딩 결과에는 대륙 필드가 없어, 타임존 앞부분(+위도)으로 대륙 필터 값을 추론한다.
   (Asia/Seoul → 아시아, America/Sao_Paulo → 남미)
   추론에 실패하면 '기타'로 두며, 이 경우 대륙 필터에는 걸리지 않는다. */
function continentFromTimezone(timezone, latitude) {
  const region = String(timezone || '').split('/')[0];
  switch (region) {
    case 'Europe': return '유럽';
    case 'Asia': return '아시아';
    case 'Africa': return '아프리카';
    case 'Australia':
    case 'Pacific': return '오세아니아';
    case 'America': return latitude < 12 ? '남미' : '북미';
    default: return '기타';
  }
}
