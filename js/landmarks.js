/* ==========================================================================
   landmarks.js — 고정 랜드마크 데이터 & WMO weathercode 매핑 테이블
   번들러가 없으므로 전역 변수로 노출한다. main.js보다 먼저 로드되어야 한다.
   ========================================================================== */

/* 고정 랜드마크 30개 (PRD 6) — 좌표는 도시 중심이 아니라 랜드마크 실제 위치 기준.
   전부 배치 조회 1회로 가져오므로 개수가 늘어도 요청 수는 그대로다. */
const LANDMARKS = [
  /* ---- 유럽 (9) ---- */
  { id: 'eiffel',     name: '에펠탑',            city: '파리',           country: '프랑스',       continent: '유럽',       lat: 48.8584,  lon: 2.2945 },
  { id: 'colosseum',  name: '콜로세움',          city: '로마',           country: '이탈리아',     continent: '유럽',       lat: 41.8902,  lon: 12.4922 },
  { id: 'bigben',     name: '빅벤',              city: '런던',           country: '영국',         continent: '유럽',       lat: 51.5007,  lon: -0.1246 },
  { id: 'redsquare',  name: '붉은광장',          city: '모스크바',       country: '러시아',       continent: '유럽',       lat: 55.7539,  lon: 37.6208 },
  { id: 'sagrada',    name: '사그라다 파밀리아',  city: '바르셀로나',     country: '스페인',       continent: '유럽',       lat: 41.4036,  lon: 2.1744 },
  { id: 'brandenburg',name: '브란덴부르크 문',   city: '베를린',         country: '독일',         continent: '유럽',       lat: 52.5163,  lon: 13.3777 },
  { id: 'parthenon',  name: '파르테논 신전',     city: '아테네',         country: '그리스',       continent: '유럽',       lat: 37.9715,  lon: 23.7267 },
  { id: 'praguecast', name: '프라하 성',         city: '프라하',         country: '체코',         continent: '유럽',       lat: 50.0911,  lon: 14.4016 },
  { id: 'hagiasophia',name: '아야 소피아',       city: '이스탄불',       country: '튀르키예',     continent: '유럽',       lat: 41.0086,  lon: 28.9802 },

  /* ---- 아시아 (9) ---- */
  { id: 'tokyotower', name: '도쿄타워',          city: '도쿄',           country: '일본',         continent: '아시아',     lat: 35.6586,  lon: 139.7454 },
  { id: 'namsan',     name: '남산타워',          city: '서울',           country: '대한민국',     continent: '아시아',     lat: 37.5512,  lon: 126.9882 },
  { id: 'forbidden',  name: '자금성',            city: '베이징',         country: '중국',         continent: '아시아',     lat: 39.9163,  lon: 116.3972 },
  { id: 'burj',       name: '부르즈 할리파',     city: '두바이',         country: '아랍에미리트', continent: '아시아',     lat: 25.1972,  lon: 55.2744 },
  { id: 'tajmahal',   name: '타지마할',          city: '아그라',         country: '인도',         continent: '아시아',     lat: 27.1751,  lon: 78.0421 },
  { id: 'marinabay',  name: '마리나 베이 샌즈',  city: '싱가포르',       country: '싱가포르',     continent: '아시아',     lat: 1.2834,   lon: 103.8607 },
  { id: 'watarun',    name: '왓 아룬',           city: '방콕',           country: '태국',         continent: '아시아',     lat: 13.7437,  lon: 100.4889 },
  { id: 'angkor',     name: '앙코르와트',        city: '시엠레아프',     country: '캄보디아',     continent: '아시아',     lat: 13.4125,  lon: 103.867 },
  { id: 'taipei101',  name: '타이베이 101',      city: '타이베이',       country: '대만',         continent: '아시아',     lat: 25.034,   lon: 121.5645 },

  /* ---- 북미 (4) ---- */
  { id: 'liberty',    name: '자유의 여신상',     city: '뉴욕',           country: '미국',         continent: '북미',       lat: 40.6892,  lon: -74.0445 },
  { id: 'goldengate', name: '골든게이트 브리지', city: '샌프란시스코',   country: '미국',         continent: '북미',       lat: 37.8199,  lon: -122.4783 },
  { id: 'cntower',    name: 'CN 타워',           city: '토론토',         country: '캐나다',       continent: '북미',       lat: 43.6426,  lon: -79.3871 },
  { id: 'chichen',    name: '치첸이트사',        city: '유카탄',         country: '멕시코',       continent: '북미',       lat: 20.6843,  lon: -88.5678 },

  /* ---- 남미 (3) ---- */
  { id: 'redeemer',   name: '예수상',            city: '리우데자네이루', country: '브라질',       continent: '남미',       lat: -22.9519, lon: -43.2105 },
  { id: 'machupicchu',name: '마추픽추',          city: '쿠스코',         country: '페루',         continent: '남미',       lat: -13.1631, lon: -72.545 },
  { id: 'obelisco',   name: '오벨리스크',        city: '부에노스아이레스', country: '아르헨티나', continent: '남미',       lat: -34.6037, lon: -58.3816 },

  /* ---- 아프리카 (3) ---- */
  { id: 'pyramids',   name: '기자 피라미드',     city: '카이로',         country: '이집트',       continent: '아프리카',   lat: 29.9792,  lon: 31.1342 },
  { id: 'tablemtn',   name: '테이블 마운틴',     city: '케이프타운',     country: '남아프리카공화국', continent: '아프리카', lat: -33.9628, lon: 18.4098 },
  { id: 'hassan2',    name: '하산 2세 모스크',   city: '카사블랑카',     country: '모로코',       continent: '아프리카',   lat: 33.6083,  lon: -7.6325 },

  /* ---- 오세아니아 (2) ---- */
  { id: 'operahouse', name: '시드니 오페라하우스', city: '시드니',       country: '호주',         continent: '오세아니아', lat: -33.8568, lon: 151.2153 },
  { id: 'skytower',   name: '스카이 타워',       city: '오클랜드',       country: '뉴질랜드',     continent: '오세아니아', lat: -36.8485, lon: 174.7622 }
];

/* 필터용 대륙 목록 (PRD 5.4) */
const CONTINENTS = ['유럽', '아시아', '북미', '남미', '아프리카', '오세아니아'];

/* 날씨 카테고리 정의 (DESIGN.md 4.1) — 필터 칩과 배경 씬이 이 키를 공유한다 */
const WEATHER_CATEGORIES = [
  { key: 'clear',  label: '맑음', icon: '☀︎' },
  { key: 'cloudy', label: '흐림', icon: '☁︎' },
  { key: 'rain',   label: '비',   icon: '☂︎' },
  { key: 'snow',   label: '눈',   icon: '❋'  },
  { key: 'storm',  label: '뇌우', icon: '⚡︎' }
];

/* WMO weathercode → { category, label } 상세 매핑
   category는 배경 씬/필터에 쓰이고, label은 상세 화면 텍스트에 쓰인다. */
const WEATHER_CODES = {
  0:  { category: 'clear',  label: '맑음' },
  1:  { category: 'clear',  label: '대체로 맑음' },
  2:  { category: 'cloudy', label: '구름 조금' },
  3:  { category: 'cloudy', label: '흐림' },
  45: { category: 'cloudy', label: '안개' },
  48: { category: 'cloudy', label: '서리 안개' },
  51: { category: 'rain',   label: '약한 이슬비' },
  53: { category: 'rain',   label: '이슬비' },
  55: { category: 'rain',   label: '짙은 이슬비' },
  56: { category: 'rain',   label: '어는 이슬비' },
  57: { category: 'rain',   label: '짙게 어는 이슬비' },
  61: { category: 'rain',   label: '약한 비' },
  63: { category: 'rain',   label: '비' },
  65: { category: 'rain',   label: '강한 비' },
  66: { category: 'rain',   label: '어는 비' },
  67: { category: 'rain',   label: '강하게 어는 비' },
  71: { category: 'snow',   label: '약한 눈' },
  73: { category: 'snow',   label: '눈' },
  75: { category: 'snow',   label: '강한 눈' },
  77: { category: 'snow',   label: '싸락눈' },
  80: { category: 'rain',   label: '약한 소나기' },
  81: { category: 'rain',   label: '소나기' },
  82: { category: 'rain',   label: '강한 소나기' },
  85: { category: 'snow',   label: '약한 소낙눈' },
  86: { category: 'snow',   label: '강한 소낙눈' },
  95: { category: 'storm',  label: '뇌우' },
  96: { category: 'storm',  label: '우박 동반 뇌우' },
  99: { category: 'storm',  label: '강한 우박 뇌우' }
};

/* 매핑에 없는 코드는 흐림으로 폴백한다 (DESIGN.md 4.1) */
function describeWeather(code) {
  const found = WEATHER_CODES[code];
  if (found) return found;
  return { category: 'cloudy', label: '정보 없음' };
}

/* 카테고리 키 → 아이콘 문자.
   맑음은 낮/밤에 따라 해와 달이 갈린다 — 배경 씬이 밤인데 아이콘만 해면 어긋나 보인다.
   isDay를 넘기지 않으면 필터 칩처럼 시간대와 무관한 자리로 보고 낮 아이콘을 쓴다. */
function weatherIcon(category, isDay) {
  if (category === 'clear' && isDay === false) return '☾';
  const found = WEATHER_CATEGORIES.find((c) => c.key === category);
  return found ? found.icon : '☁︎';
}
