/* ==========================================================================
   stage.js — 본 화면의 3D 무대 (index.html)

   캔버스 하나 위에서 "날씨 섬"과 "지구본"이 교대로 산다.
   둘이 동시에 보일 일이 없어 WebGL 컨텍스트를 둘 만들 이유가 없고,
   조명·톤매핑·리사이즈를 한 벌만 유지하면 된다.

   classic 스크립트(main.js)와는 전역 이벤트로 주고받는다:
     document.dispatchEvent(new CustomEvent('weather:change', { detail: weather }))
   모듈 스크립트는 defer라 main.js보다 늦게 실행되므로,
   초기화 때 window.__weather 를 한 번 읽어 이미 지나간 상태를 따라잡는다.
   ========================================================================== */

import {
  THREE, reduceMotion, createRenderer, createLoader, createLights,
  collectSamplePoints, fitCamera, createLoop, onResize, easeOutBack
} from './three-common.js';
import { createGlobe } from './globe.js';
import { createIslandAnimator } from './island-anim.js';

/* 날씨 카테고리 → 섬. 뇌우 전용 섬이 없어 비 섬을 함께 쓴다. */
const ISLAND_BY_CATEGORY = {
  clear: '3d/sunny-island.glb',
  cloudy: '3d/overcast-island.glb',
  rain: '3d/rainy-island.glb',
  storm: '3d/rainy-island.glb',
  snow: '3d/snow-island.glb'
};

/* 유리바가 위쪽을 쓰므로 섬은 화면 아래쪽 절반에 앉힌다 */
const FIT_ISLAND = { maxWidthShare: 0.78, maxHeightShare: 0.4, offsetShare: 0.2, tiltDeg: 8 };

/* 지구본 모드에서는 유리바가 물러나므로 가운데에 크게 놓는다.
   상단에는 대륙 이름, 하단에는 독이 있어 여백을 조금 남긴다. */
const FIT_GLOBE = { maxWidthShare: 0.82, maxHeightShare: 0.56, offsetShare: 0.04, tiltDeg: 3 };

const ROTATION_PERIOD = 26;   // 초/바퀴
const BOUNCE_HZ = 1.25;
const BOUNCE_AMP = 0.13;
const ENTRANCE_MS = 900;
const FADE_MS = 420;

/* ---------- 섬 직접 회전 ----------
   드래그로 돌리고, 손을 떼면 미끄러지다 멈추고, 잠시 뒤 자동 회전이 이어진다.
   지구본(globe.js)과 같은 감각이어야 하므로 값도 같게 둔다. */
const DRAG_SPEED = 0.006;        // px → rad
const INERTIA_DECAY = 0.94;
const IDLE_BEFORE_AUTO = 2500;   // ms
const TAP_SLOP = 8;              // 이만큼 안 움직였으면 탭으로 본다 (px)

/* ---------- 하늘 요소 반응 ----------
   섬 위에 떠 있는 해·구름·먹구름은 호버하면 살짝 떠오르고, 탭하면 통통 튄다.
   스프링 하나(pop)로 둘 다 처리한다 — 호버는 목표치를 올리고, 탭은 속도를 준다.
   감쇠를 임계보다 낮게 둬야(c < 2√k) 한두 번 출렁이며 자리 잡는 "반응"이 된다. */
const POP_K = 90;               // 스프링 강성
const POP_C = 9;                // 감쇠 (임계 ≈ 19)
const POP_HOVER = 0.6;          // 호버 중 목표 변위
const POP_TAP_VEL = 5;          // 탭 임펄스
const POP_LIFT = 0.16;          // pop 1당 떠오르는 높이 (섬 반경 1.77 기준)
const POP_SCALE = 0.1;          // pop 1당 커지는 비율

const canvas = document.getElementById('stage');
if (!canvas) throw new Error('[stage] #stage 캔버스가 없습니다');

const renderer = createRenderer(canvas);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
const lights = createLights(scene);

/* 뇌우 섬광용 점광원. 번개 위치에서 켜졌다 꺼진다. 항상 씬에 두고 세기만 바꾼다 —
   조명을 넣었다 뺐다 하면 그때마다 셰이더가 다시 컴파일되어 한 프레임이 튄다. */
const flashLight = new THREE.PointLight(0xdce8ff, 0, 7, 1.6);
scene.add(flashLight);
const _flashPos = new THREE.Vector3();

/* 하늘 아래쪽 색과 맞춘 안개. 섬 뒷면이 배경에 녹아들며 깊이가 생긴다.
   실제 거리는 카메라를 잡은 뒤 정한다. */
scene.fog = new THREE.Fog(0xb9dcf2, 1, 100);

const loader = createLoader();

/* 섬 하나가 사는 피벗. 회전·바운스는 전부 여기에만 적용한다. */
const pivot = new THREE.Group();
scene.add(pivot);

const state = {
  url: null,            // 지금 붙어 있는 섬
  root: null,
  points: null,         // 프레이밍 실측용 표본
  t: 0,
  entrance: 0,
  fade: 1,              // 교체 크로스페이드 (0 → 1)
  outgoing: null,
  pending: null,        // 로딩 중인 섬 (마지막 요청만 반영하기 위한 표식)
  isDay: true,

  // 회전 (드래그 + 자동)
  yaw: 0,
  velYaw: 0,
  dragging: false,
  lastX: 0,
  idleSince: 0,

  // 하늘 요소
  sky: [],              // { kind:'sky', obj, baseY, baseScale, phase, pop, vel, target }
  anim: null,           // island-anim.js 의 애니메이터 (꽃·나비·펭귄 등 + 그쪽 탭 대상)
  hitMeshes: [],        // 레이캐스트 대상 전체 (mesh.userData.__hit 로 항목을 되찾는다)
  hovered: null,
  needsPick: false,
  pickX: 0,
  pickY: 0
};

const cache = new Map();  // url → gltf.scene (한 번 받은 섬은 다시 받지 않는다)

/* ---------- 밤 조명 ----------
   섬 GLB에 밤 버전이 없다. 배경 씬은 이미 밤하늘로 바뀌므로
   섬만 낮처럼 밝으면 붕 뜬다. 주광을 줄이고 반구광을 푸른 쪽으로 옮긴다. */

/* sunny-island / overcast-island 에는 해 모델(`sun`)이 들어 있다.
   맑은 밤에 해가 떠 있으면 곧바로 어색해 보이므로 밤에는 감춘다.
   (비·눈 섬에는 해가 없어 아무 일도 일어나지 않는다) */
function applySunVisibility(root, isDay) {
  if (!root) return;
  const sun = root.getObjectByName('sun');
  if (sun) sun.visible = isDay;
}

function applyDaylight(isDay) {
  state.isDay = isDay;
  applySunVisibility(state.root, isDay);

  if (isDay) {
    lights.hemi.color.setHex(0xdff0ff);
    lights.hemi.groundColor.setHex(0x86c06a);
    lights.hemi.intensity = 1.2;
    lights.key.color.setHex(0xfffaf0);
    lights.key.intensity = 2.2;
    lights.fill.intensity = 0.6;
    scene.fog.color.setHex(0xb9dcf2);
  } else {
    /* 밤 — 달빛. 배경 씬(밤하늘)보다 섬이 한 단계 밝아야 "달빛을 받아 빛나는"
       미니어처로 읽힌다. 예전 값(hemi 0.6 / key 0.62)은 배경에 묻혀 섬이 죽어
       보였고, 빗방울·물결 같은 작은 애니메이션이 전혀 보이지 않았다. */
    lights.hemi.color.setHex(0x8fb0e6);
    lights.hemi.groundColor.setHex(0x34465e);
    lights.hemi.intensity = 1.15;
    lights.key.color.setHex(0xd6e4ff);
    lights.key.intensity = 1.7;
    lights.fill.intensity = 0.55;
    scene.fog.color.setHex(0x33496a);
  }

  // 섬광이 여기에 얹힌다. 기준값을 기억해 둬야 번쩍인 뒤 제자리로 돌아온다.
  lights.baseKey = lights.key.intensity;
  lights.baseHemi = lights.hemi.intensity;
}

/* 뇌우 섬광 — 애니메이터의 flash(0~1)를 조명에 얹는다.
   점광원은 번개 위치에서, 주광·반구광은 전체적으로 한 단계 밝아진다. */
function applyFlash() {
  const anim = state.anim;
  const f = anim && anim.bolt ? anim.flash : 0;

  lights.key.intensity = lights.baseKey + f * (state.isDay ? 1.2 : 2.2);
  lights.hemi.intensity = lights.baseHemi + f * (state.isDay ? 0.6 : 1.1);

  if (f > 0.001) {
    anim.bolt.getWorldPosition(_flashPos);
    flashLight.position.copy(_flashPos);
    flashLight.intensity = f * (state.isDay ? 25 : 45);
  } else {
    flashLight.intensity = 0;
  }
}

/* ---------- 로드 ---------- */

function loadIsland(url) {
  if (cache.has(url)) return Promise.resolve(cache.get(url));

  return new Promise((resolve, reject) => {
    loader.load(url, (gltf) => {
      const root = gltf.scene;

      // 중심을 원점에 맞춰야 회전이 제자리에서 돈다
      const box = new THREE.Box3().setFromObject(root);
      root.position.sub(box.getCenter(new THREE.Vector3()));

      // 크로스페이드를 위해 머티리얼을 복제해 둔다 —
      // 캐시된 섬끼리 머티리얼을 공유하면 한쪽 페이드가 다른 쪽에 번진다
      root.traverse((o) => {
        if (o.isMesh && o.material) {
          o.material = o.material.clone();
          o.material.transparent = true;
        }
      });

      // 생활 애니메이션(꽃·나비·비·눈·물고기·펭귄…)은 루트당 한 번만 만든다
      root.userData.__anim = createIslandAnimator(root);

      cache.set(url, root);
      resolve(root);
    }, undefined, reject);
  });
}

/* 크로스페이드 값 × 메시 고유 투명도(물결·물보라처럼 애니메이션이 정하는 값).
   애니메이션 쪽은 material.opacity를 직접 건드리지 않고 userData.baseOpacity에 쓴다. */
function setOpacity(root, value) {
  root.traverse((o) => {
    if (o.isMesh && o.material) {
      const base = o.userData.baseOpacity;
      const opacity = value * (base === undefined ? 1 : base);
      o.material.opacity = opacity;
      /* 완전히 불투명한 메시는 투명 패스에서 빼 준다. transparent가 켜진 채로 두면
         섬의 메시 200~300개가 전부 뒤→앞 정렬 + 알파 블렌딩으로 그려져
         큰 화면(고 DPR)에서 프레임이 눈에 띄게 떨어진다. 크로스페이드 중이거나
         애니메이션이 정한 반투명(물결·물보라)만 transparent로 남긴다. */
      o.material.transparent = opacity < 1;
    }
  });
}

/* ---------- 섬 교체 ---------- */

async function showIsland(category) {
  const url = ISLAND_BY_CATEGORY[category] || ISLAND_BY_CATEGORY.cloudy;
  if (url === state.url) return;

  // 로딩을 기다리는 사이 또 바뀔 수 있다. 마지막 요청만 반영한다.
  state.pending = url;

  let root;
  try {
    root = await loadIsland(url);
  } catch (e) {
    console.warn('[stage] 섬을 불러오지 못했습니다:', url, e);
    return;
  }

  // 기다리는 사이 다른 섬으로 또 바뀌었으면 이 결과는 버린다
  if (state.pending !== url) return;

  if (state.root) {
    state.outgoing = state.root;
    state.fade = 0;
  }

  state.url = url;
  state.root = root;
  state.points = collectSamplePoints(root);
  state.entrance = 0;
  setHovered(null);
  collectSky(root);

  pivot.add(root);
  setOpacity(root, 0);
  applySunVisibility(root, state.isDay);

  resize();
  loop.wanted = true;
  loop.start();
}

/* ---------- 하늘 요소 ----------
   섬 GLB마다 "떠 있는 것"의 이름이 다르다:
     sunny    sun / cloud_left / cloud_right          (userData.sky)
     rainy    rain_cloud_left / storm / rain_cloud_right (userData.sky)
     snow     snow_cloud_left / _main / _right        (userData.sky)
     overcast sun + cloud_deck 아래 cloud_cluster_N    (userData.deck)
   익스포터가 남긴 extras(sky/deck)를 기준으로 모으고, 이름은 보조로만 쓴다.
   GLB에 들어 있는 phase를 그대로 써야 제각각의 박자로 움직인다 — 같은 위상이면
   섬 전체가 흔들리는 것과 구분이 안 된다. */

function collectSky(root) {
  const groups = [];
  const seen = new Set();

  const add = (obj, i) => {
    if (!obj || seen.has(obj)) return;
    seen.add(obj);
    const sky = obj.userData && (obj.userData.sky || obj.userData.deck);
    groups.push({
      kind: 'sky',
      obj,
      baseY: obj.position.y,
      baseScale: obj.scale.clone(),
      phase: sky && typeof sky.phase === 'number' ? sky.phase : i * 1.27,
      pop: 0, vel: 0, target: 0
    });
  };

  // gltf.scene 아래에 `<weather>_island` 루트가 한 겹 더 있으므로 깊이를 가정하지 않고 훑는다.
  // 표식이 있는 것(sky/deck)과, 표식 없이 들어 있는 overcast의 `sun`만 고른다.
  let i = 0;
  root.traverse((o) => {
    if (o === root) return;
    const ud = o.userData || {};
    if (ud.sky || ud.deck || o.name === 'sun') add(o, i++);
  });

  // 레이캐스트 대상 메시. 항목을 되찾을 수 있게 메시에 표식을 남긴다.
  const meshes = [];
  for (const g of groups) {
    g.obj.traverse((o) => {
      if (o.isMesh) { o.userData.__hit = g; meshes.push(o); }
    });
  }

  state.sky = groups;
  state.anim = root.userData.__anim || null;
  // 하늘 요소 + 애니메이터 쪽 탭 대상(꽃·펭귄)을 한 목록으로
  state.hitMeshes = state.anim ? meshes.concat(state.anim.hitMeshes) : meshes;
}

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

function pickSky(x, y) {
  if (!state.hitMeshes.length) return null;
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((x - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((y - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObjects(state.hitMeshes, false);
  return hits.length ? hits[0].object.userData.__hit : null;
}

function setHovered(g) {
  if (state.hovered === g) return;
  if (state.hovered) state.hovered.target = 0;
  state.hovered = g;
  if (g) {
    g.target = POP_HOVER;
    g.vel += 2;            // 들어올 때 살짝 튕긴다 — 목표치만 바뀌면 밋밋하게 미끄러진다
  }
  canvas.classList.toggle('is-hover', !!g);
}

function tapSky(g) {
  if (g.kind !== 'sky') {
    // 꽃·펭귄은 애니메이터가 각자의 방식으로 반응한다
    if (state.anim) state.anim.tap(g, state.t);
    return;
  }
  g.vel += POP_TAP_VEL;
  // 터치에는 호버가 없으니 탭이 곧 반응이다. 잠깐 떠올랐다 내려오게 둔다.
  g.target = POP_HOVER;
  clearTimeout(g.timer);
  g.timer = setTimeout(() => { if (state.hovered !== g) g.target = 0; }, 420);
}

function updateSky(dt) {
  const t = state.t;
  for (const g of state.sky) {
    // 스프링 — 반암시적 오일러. dt 상한이 0.1이라 k=90에서도 발산하지 않는다.
    const acc = POP_K * (g.target - g.pop) - POP_C * g.vel;
    g.vel += acc * dt;
    g.pop += g.vel * dt;

    const bob = reduceMotion ? 0 : Math.sin(t * 0.9 + g.phase) * 0.05;
    g.obj.position.y = g.baseY + bob + g.pop * POP_LIFT;
    if (!reduceMotion) g.obj.rotation.y = Math.sin(t * 0.35 + g.phase) * 0.12;

    const sc = 1 + g.pop * POP_SCALE;
    g.obj.scale.set(g.baseScale.x * sc, g.baseScale.y * (1 + g.pop * POP_SCALE * 1.4), g.baseScale.z * sc);
  }
}

/* ---------- 섬 입력 ----------
   지구본(globe.js)도 같은 캔버스에 리스너를 달고 있지만 보이지 않을 땐 무시한다.
   여기서는 반대로 지구본 모드면 무시한다. 포인터 이벤트 하나로 마우스·터치를 함께 받는다. */

let downX = 0, downY = 0, moved = 0;

function onIslandDown(e) {
  if (globeMode || !state.root) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 합성 이벤트 등 — 없어도 동작한다 */ }
  state.dragging = true;
  canvas.classList.add('is-dragging');
  state.lastX = e.clientX;
  downX = e.clientX;
  downY = e.clientY;
  moved = 0;
  state.velYaw = 0;
}

function onIslandMove(e) {
  if (globeMode || !state.root) return;

  if (state.dragging) {
    const dx = e.clientX - state.lastX;
    state.lastX = e.clientX;
    moved += Math.abs(dx) + Math.abs(e.movementY || 0);
    state.yaw += dx * DRAG_SPEED;
    state.velYaw = dx * DRAG_SPEED;
    state.idleSince = performance.now();
    return;
  }

  if (e.pointerType === 'mouse') {
    // 실제 판정은 프레임에서 한 번만 한다 (pointermove는 훨씬 자주 온다)
    state.needsPick = true;
    state.pickX = e.clientX;
    state.pickY = e.clientY;
  }
}

function onIslandUp(e) {
  if (globeMode || !state.root) return;
  if (!state.dragging) return;
  state.dragging = false;
  canvas.classList.remove('is-dragging');
  state.idleSince = performance.now();

  // 끌지 않고 누른 것이면 탭 — 하늘 요소를 건드렸는지 본다
  const drift = Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY);
  if (drift < TAP_SLOP && moved < TAP_SLOP) {
    const g = pickSky(e.clientX, e.clientY);
    if (g) tapSky(g);
  }
}

function onIslandLeave() {
  if (globeMode) return;
  setHovered(null);
}

canvas.addEventListener('pointerdown', onIslandDown);
canvas.addEventListener('pointermove', onIslandMove);
canvas.addEventListener('pointerup', onIslandUp);
canvas.addEventListener('pointercancel', onIslandUp);
canvas.addEventListener('pointerleave', onIslandLeave);

/* ---------- 프레이밍 ---------- */

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;

  // 백그라운드 탭·창 최소화 중에는 0×0 리사이즈가 올 수 있다. 그대로 받으면
  // aspect가 NaN이 되어 투영 행렬이 깨지고(그림도 레이캐스트도 멈춘다),
  // 다음 정상 리사이즈가 올 때까지 복구되지 않는다.
  if (!w || !h) return;

  camera.aspect = w / h;
  renderer.setSize(w, h, false);

  let dist = null;

  if (globeMode && globePoints) {
    dist = fitCamera(camera, globe.pivot, globePoints, FIT_GLOBE);
  } else if (state.root && state.points) {
    dist = fitCamera(camera, pivot, state.points, FIT_ISLAND);
  } else {
    camera.updateProjectionMatrix();
  }

  if (dist !== null) {
    // 안개는 카메라 거리에 붙여야 화면 크기가 바뀌어도 같은 깊이감이 유지된다
    scene.fog.near = dist * 0.72;
    scene.fog.far = dist * 1.6;
  }
}

/* ---------- 프레임 ---------- */

function skyAtRest() {
  return state.sky.every((g) => Math.abs(g.pop - g.target) < 0.002 && Math.abs(g.vel) < 0.01)
    && (!state.anim || state.anim.atRest());
}

/* 모션 최소화에서는 루프가 멈춰 있다. 입력이 오면 잠깐 다시 돌린다. */
function wake() {
  if (!reduceMotion) return;
  loop.wanted = true;
  loop.start();
}
canvas.addEventListener('pointerdown', wake);
canvas.addEventListener('pointermove', wake);

const loop = createLoop((dt) => {
  if (globeMode) {
    globe.update(dt);
    renderer.render(scene, camera);
    return;
  }

  if (!state.root) return;

  if (state.entrance < 1) {
    state.entrance = Math.min(1, state.entrance + (dt * 1000) / ENTRANCE_MS);
  }
  const e = easeOutBack(state.entrance);
  const entranceScale = 0.82 + 0.18 * e;
  const entranceY = -0.6 * (1 - e);

  if (state.needsPick) {
    state.needsPick = false;
    setHovered(pickSky(state.pickX, state.pickY));
  }

  if (!reduceMotion) {
    state.t += dt;

    if (!state.dragging) {
      // 관성 — 손을 뗀 뒤 미끄러진다
      state.yaw += state.velYaw;
      state.velYaw *= INERTIA_DECAY;

      // 충분히 멈췄고 손을 뗀 지 오래면 자동 회전이 이어진다
      const idle = performance.now() - state.idleSince > IDLE_BEFORE_AUTO;
      if (idle && Math.abs(state.velYaw) < 0.0004) {
        state.yaw += dt * ((Math.PI * 2) / ROTATION_PERIOD);
      }
    }
  } else if (!state.dragging) {
    // 모션 최소화에서도 직접 돌리는 건 허용한다 (관성·자동 회전만 없다)
    state.velYaw = 0;
  }
  pivot.rotation.y = state.yaw;

  updateSky(dt);
  if (state.anim) state.anim.update(state.t, dt, { reduceMotion });
  applyFlash();

  /* 바운스 — 순수 사인파에 스쿼시&스트레치를 얹는다.
     올라갈 때 늘어나고 내려올 때 눌리는 2% 남짓의 변형이 "귀여움"을 담당한다.
     더 주면 젤리처럼 보여 미니어처 느낌이 깨진다. */
  const b = reduceMotion ? 0 : Math.sin(state.t * BOUNCE_HZ);

  pivot.position.y = b * BOUNCE_AMP + entranceY;
  pivot.scale.set(
    entranceScale * (1 - b * 0.012),
    entranceScale * (1 + b * 0.022),
    entranceScale * (1 - b * 0.012)
  );

  // 교체 크로스페이드
  if (state.fade < 1) {
    state.fade = Math.min(1, state.fade + (dt * 1000) / FADE_MS);
    if (state.outgoing) setOpacity(state.outgoing, 1 - state.fade);
    if (state.fade >= 1 && state.outgoing) {
      pivot.remove(state.outgoing);
      state.outgoing = null;
    }
  }
  setOpacity(state.root, state.fade * Math.min(1, state.entrance * 1.6));

  renderer.render(scene, camera);

  if (reduceMotion && state.entrance >= 1 && state.fade >= 1 && !state.dragging && skyAtRest()) {
    loop.wanted = false;
    loop.stop();   // 정지 프레임 하나만 남긴다
  }
});

onResize(() => {
  resize();
  if (!loop.running) renderer.render(scene, camera);
});

/* ---------- 지구본 ---------- */

let globeMode = false;
let globePoints = null;

const globe = createGlobe({
  scene, camera, renderer, loader, canvas,
  onHover: (land) => {
    document.dispatchEvent(new CustomEvent('globe:hover', { detail: land }));
  },
  onSelect: (land) => {
    document.dispatchEvent(new CustomEvent('globe:select', { detail: land }));
  }
});

async function enterGlobe() {
  if (globeMode) return;

  await globe.show();
  globeMode = true;

  // 섬은 잠시 물러난다 (dispose하지 않는다 — 돌아올 때 즉시 보여야 한다)
  pivot.visible = false;
  setHovered(null);
  state.dragging = false;
  canvas.classList.remove('is-dragging');

  if (!globePoints) globePoints = collectSamplePoints(globe.pivot);

  // 지구본은 낮 조명으로 본다. 밤 조명이면 대륙 색이 구분되지 않는다.
  applyDaylight(true);
  flashLight.intensity = 0;

  resize();
  loop.wanted = true;
  loop.start();
}

function exitGlobe() {
  if (!globeMode) return;
  globeMode = false;
  globe.hide();
  pivot.visible = true;
  applyDaylight(state.isDay);
  resize();
  loop.wanted = true;
  loop.start();
}

/* ---------- 바깥과의 연결 ---------- */

function apply(weather) {
  if (!weather) return;
  applyDaylight(weather.isDay);
  showIsland(weather.category);
}

document.addEventListener('weather:change', (e) => apply(e.detail));
document.addEventListener('globe:open', enterGlobe);
document.addEventListener('globe:close', exitGlobe);
// 랜드마크 목록이 닫히면 떠 있던 대륙을 내려놓는다
document.addEventListener('globe:deselect', () => globe.clearSelection());

// 모듈은 defer라 main.js보다 늦게 실행된다. 이미 지나간 상태를 따라잡는다.
resize();
if (window.__weather) apply(window.__weather);
