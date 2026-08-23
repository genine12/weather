/* ==========================================================================
   api.js — Open-Meteo 통신 레이어 (fetch + 캐시 + 에러 정규화)
   landmarks.js 다음, main.js 앞에 로드된다.
   ========================================================================== */

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const REVERSE_GEOCODING_URL = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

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

/* 배치와 단건이 같은 필드를 쓰도록 통일한 파라미터.
   구형 `current_weather=true`는 체감 온도를 주지 않고, 두 파라미터를 함께 보내면
   `current` 쪽이 무시된다. 그래서 어디서나 `current=`만 쓴다. */
const CURRENT_FIELDS = 'temperature_2m,apparent_temperature,is_day,weather_code,wind_speed_10m';

/* 유리바의 오늘 최저/최고와 펼침 예보가 쓰는 필드.
   `current=`와 함께 보내도 서로 무시되지 않는다(배치 요청에서도 동일). */
const DAILY_FIELDS = 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max';
const FORECAST_DAYS = 10;

/* 배치·단건이 같은 파라미터를 보내야 캐시를 공유할 수 있다 */
function forecastParams(lat, lon) {
  return new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: CURRENT_FIELDS,
    daily: DAILY_FIELDS,
    forecast_days: String(FORECAST_DAYS),
    timezone: 'auto'
  });
}

/* daily 블록 → 10일 배열. 값이 없는 날은 null로 두고 화면단이 판단하게 한다. */
function normalizeDaily(daily) {
  if (!daily || !Array.isArray(daily.time)) return [];

  return daily.time.map((date, i) => {
    const code = daily.weather_code ? daily.weather_code[i] : null;
    const info = describeWeather(code);
    const max = daily.temperature_2m_max ? daily.temperature_2m_max[i] : null;
    const min = daily.temperature_2m_min ? daily.temperature_2m_min[i] : null;
    const pop = daily.precipitation_probability_max
      ? daily.precipitation_probability_max[i]
      : null;

    return {
      date,                                   // 'YYYY-MM-DD' (해당 도시의 현지 날짜)
      code,
      category: info.category,
      label: info.label,
      tempMax: typeof max === 'number' ? Math.round(max) : null,
      tempMin: typeof min === 'number' ? Math.round(min) : null,
      precipProb: typeof pop === 'number' ? pop : null
    };
  });
}

/* Open-Meteo 응답 1건 → 앱 내부에서 쓰는 단일 형태로 정규화 */
function normalizeWeather(raw) {
  const current = raw && raw.current;

  if (!current || typeof current.temperature_2m !== 'number') {
    throw apiError('nodata', '날씨 데이터가 비어 있습니다.');
  }

  const info = describeWeather(current.weather_code);
  const daily = normalizeDaily(raw && raw.daily);
  const today = daily[0] || null;

  return {
    daily,                                    // 오늘부터 10일
    tempMax: today ? today.tempMax : null,    // 유리바의 ↑
    tempMin: today ? today.tempMin : null,    // 유리바의 ↓
    tempC: Math.round(current.temperature_2m),
    feelsLike: typeof current.apparent_temperature === 'number'
      ? Math.round(current.apparent_temperature)
      : null,
    windSpeed: current.wind_speed_10m,
    code: current.weather_code,
    category: info.category,
    label: info.label,
    isDay: current.is_day === 1,
    utcOffset: raw.utc_offset_seconds || 0,
    timezone: raw.timezone || 'UTC',
    fetchedAt: Date.now()
  };
}

/* 여러 좌표를 요청 1회로 처리한다.
   Open-Meteo는 latitude/longitude에 콤마 목록을 받으면 같은 순서의 배열을 돌려준다. */
async function fetchWeatherBatch(points) {
  if (!points.length) return [];

  const params = forecastParams(
    points.map((p) => p.lat).join(','),
    points.map((p) => p.lon).join(',')
  );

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

  // 배치와 같은 필드를 받으므로 배치가 채운 캐시를 그대로 재사용할 수 있다 (PRD 9)
  if (!opts.force && cached && Date.now() - cached.ts < CACHE_TTL) {
    return cached.data;
  }

  const params = forecastParams(lat, lon);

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

/* ---------- 현재 위치 ---------- */

/* 서울 — 위치를 못 얻었을 때의 기본값 */
const FALLBACK_PLACE = {
  id: 'fallback-seoul',
  name: '서울',
  city: '서울',
  country: '대한민국',
  admin: '',
  continent: '아시아',
  lat: 37.5665,
  lon: 126.978,
  isFallback: true
};

const GEOLOCATION_TIMEOUT = 6000;

/* 브라우저 위치를 프로미스로 감싼다.
   거부·실패·타임아웃을 구분하지 않고 전부 null을 돌려준다 — 호출부가 할 일이
   "서울로 폴백"으로 모두 같기 때문이다. 여기서 던지면 화면단이 매번 감싸야 한다. */
function getCurrentPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }

    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    // 일부 브라우저는 권한 프롬프트를 띄운 채 콜백을 영원히 부르지 않는다.
    // enableHighAccuracy를 끄고도 자체 타임아웃이 필요한 이유다.
    const timer = setTimeout(() => done(null), GEOLOCATION_TIMEOUT);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        done({ lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      () => {
        clearTimeout(timer);
        done(null);
      },
      { enableHighAccuracy: false, timeout: GEOLOCATION_TIMEOUT, maximumAge: 10 * 60 * 1000 }
    );
  });
}

/* 좌표 → 도시 이름. Open-Meteo 지오코딩은 이름 검색만 되고 역방향이 없어
   BigDataCloud를 쓴다 (키 불필요, Access-Control-Allow-Origin: *, 한글 지원).
   도시 이름은 부가 정보이므로 실패해도 던지지 않고 null을 돌려준다 —
   이것 때문에 날씨 화면이 막히면 안 된다. */
async function reverseGeocode(lat, lon) {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    localityLanguage: 'ko'
  });

  try {
    const raw = await fetchJSON(`${REVERSE_GEOCODING_URL}?${params}`);
    const city = raw.city || raw.locality || raw.principalSubdivision;
    if (!city) return null;

    return {
      city,
      country: raw.countryName || '',
      admin: raw.principalSubdivision || ''
    };
  } catch (e) {
    return null;
  }
}

/* 현재 위치의 장소 정보. 위치를 못 얻으면 서울을 돌려준다.
   반환값의 isFallback으로 화면단이 안내 문구를 띄울지 정한다. */
async function resolveCurrentPlace() {
  const coords = await getCurrentPosition();
  if (!coords) return { ...FALLBACK_PLACE };

  const named = await reverseGeocode(coords.lat, coords.lon);

  return {
    id: 'here',
    name: named ? named.city : '현재 위치',
    city: named ? named.city : '현재 위치',
    country: named ? named.country : '',
    admin: named ? named.admin : '',
    // 대륙은 날씨 응답의 timezone을 받은 뒤 채운다 (여기서는 알 수 없다)
    continent: '',
    lat: coords.lat,
    lon: coords.lon,
    isHere: true
  };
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
