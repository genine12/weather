/* ==========================================================================
   three-common.js — 인트로와 본 화면이 공유하는 three.js 셋업

   여기 담긴 값들은 인트로를 만들며 실측으로 맞춘 것이다.
   각 상수 위 주석의 "왜"를 읽지 않고 고치면 대개 되돌아온다.
   ========================================================================== */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

export const reduceMotion =
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- 렌더러 ---------- */

export function createRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true            // 배경은 CSS(하늘 그라디언트/배경 씬)가 비치게 둔다
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); // 모바일 발열/성능
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  /* ACES는 이 모델들의 채도 높은 저폴리 색을 눌러버린다. Neutral이 원색을 살린다. */
  renderer.toneMapping = THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  return renderer;
}

/* GLB는 전부 meshopt로 압축되어 있다(3d/ 23MB → 1.2MB).
   디코더를 물리지 않으면 EXT_meshopt_compression 미지원으로 로드가 실패한다. */
export function createLoader() {
  return new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
}

/* ---------- 조명 ----------
   머티리얼이 전부 무광(metallic 0)이라 환경맵 없이 이 셋이면 충분하다. */

export function createLights(scene) {
  const hemi = new THREE.HemisphereLight(0xdff0ff, 0x86c06a, 1.2);
  const key = new THREE.DirectionalLight(0xfffaf0, 2.2);
  key.position.set(4, 6, 4);
  /* 반대편 채움광 — 그림자면이 새까매지지 않게 */
  const fill = new THREE.DirectionalLight(0xbfddf5, 0.6);
  fill.position.set(-5, 2, -3);

  scene.add(hemi, key, fill);
  return { hemi, key, fill };
}

/* ---------- 카메라 프레이밍 ----------

   눈으로 계산하지 말 것. 저폴리 섬·지구본은 둥근 형상이라
   바운딩 스피어나 AABB 모서리로 재면 √2배까지 부풀어 잡히고,
   원근 투영 때문에 앞면이 중심 깊이 기준 계산보다 크게 맺힌다.
   그래서 실제 정점을 project()해서 재는 방식을 쓴다.

   fitObject()는 성기게 뽑은 정점 표본을 화면에 투영해 실측하고,
   목표 점유율에 닿을 때까지 카메라 거리를 조정한다.               */

/* 실루엣을 잡는 데는 메시당 60점이면 충분하다 (35k~90k 정점 모델 기준) */
const SAMPLES_PER_MESH = 60;

export function collectSamplePoints(object) {
  const pts = [];
  object.updateWorldMatrix(true, true);
  object.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    const pos = o.geometry.attributes.position;
    const step = Math.max(1, Math.floor(pos.count / SAMPLES_PER_MESH));
    for (let i = 0; i < pos.count; i += step) pts.push({ o, i });
  });
  return pts;
}

const _v = new THREE.Vector3();

/* 표본을 투영해 화면에서 차지하는 비율(0~1)과 세로 위치를 잰다 */
export function measureOnScreen(points, camera) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

  for (const { o, i } of points) {
    _v.fromBufferAttribute(o.geometry.attributes.position, i);
    o.localToWorld(_v).project(camera);
    if (_v.x < minX) minX = _v.x;
    if (_v.x > maxX) maxX = _v.x;
    if (_v.y < minY) minY = _v.y;
    if (_v.y > maxY) maxY = _v.y;
  }
  return {
    widthShare: (maxX - minX) / 2,
    heightShare: (maxY - minY) / 2,
    top: (1 - maxY) / 2,        // 화면 위에서의 비율
    bottom: (1 - minY) / 2
  };
}

/* 회전하는 물체는 각도에 따라 투영 크기가 흔들린다.
   한 바퀴를 훑어 최악값을 기준으로 맞춰야 어느 각도에서도 잘리지 않는다. */
export function measureWorstCase(pivot, points, camera, steps = 16) {
  const keep = pivot.rotation.y;
  let w = 0, h = 0;

  for (let i = 0; i < steps; i++) {
    pivot.rotation.y = (i / steps) * Math.PI * 2;
    pivot.updateMatrixWorld(true);
    const m = measureOnScreen(points, camera);
    if (m.widthShare > w) w = m.widthShare;
    if (m.heightShare > h) h = m.heightShare;
  }
  pivot.rotation.y = keep;
  pivot.updateMatrixWorld(true);
  return { widthShare: w, heightShare: h };
}

/* 목표 점유율에 맞춰 카메라 거리·높이를 정한다.

   opts.maxWidthShare  가로로 차지할 최대 비율
   opts.maxHeightShare 세로로 차지할 최대 비율 — 가로세로비가 1에 가까운 화면에서
                       물체가 세로로 부풀어 UI와 붙는 걸 막는다. 가로와 따로 둬야 한다.
   opts.offsetShare    화면 중앙보다 아래로 내릴 비율 (상단 UI 몫)
   opts.tiltDeg        내려다보는 각도                                            */
export function fitCamera(camera, pivot, points, opts) {
  const o = Object.assign(
    { maxWidthShare: 0.8, maxHeightShare: 0.52, offsetShare: 0.08, tiltDeg: 8 },
    opts
  );

  const halfV = THREE.MathUtils.degToRad(camera.fov) / 2;

  // 거리를 k배 하면 투영 크기는 대략 1/k배가 된다. 한 번 재고 비례로 잡은 뒤
  // 원근 때문에 생기는 오차를 몇 번 더 좁힌다.
  let dist = 10;

  for (let pass = 0; pass < 4; pass++) {
    const offsetY = o.offsetShare * 2 * dist * Math.tan(halfV);
    camera.position.set(0, offsetY + dist * Math.tan(THREE.MathUtils.degToRad(o.tiltDeg)), dist);
    camera.lookAt(0, offsetY, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    const m = measureWorstCase(pivot, points, camera);
    const needW = m.widthShare / o.maxWidthShare;
    const needH = m.heightShare / o.maxHeightShare;
    const factor = Math.max(needW, needH);

    if (Math.abs(factor - 1) < 0.01) break;
    dist *= factor;
  }

  return dist;
}

/* ---------- 루프 ---------- */

export function createLoop(step) {
  const timer = new THREE.Timer();
  let rafId = null;

  function tick() {
    rafId = requestAnimationFrame(tick);
    timer.update();
    /* GC 멈춤 같은 긴 프레임 하나가 물체를 순간이동시키는 걸 막는 상한.
       탭 복귀 시의 큰 점프는 start()에서 누적 시간을 버리는 것으로 처리하므로
       여기서는 느슨하게 잡는다 — 0.05로 조이면 20fps 미만 기기에서
       애니메이션 전체가 실시간보다 느리게 흐른다. */
    step(Math.min(timer.getDelta(), 0.1));
  }

  const loop = {
    start() {
      if (rafId !== null) return;
      timer.update();   // 멈춰 있던 동안 누적된 시간을 버린다
      rafId = requestAnimationFrame(tick);
    },
    stop() {
      if (rafId === null) return;
      cancelAnimationFrame(rafId);
      rafId = null;
    },
    get running() { return rafId !== null; }
  };

  /* 배경 탭에서는 돌릴 이유가 없다 (배터리) */
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) loop.stop();
    else if (loop.wanted) loop.start();
  });

  return loop;
}

/* ---------- 리사이즈 ----------
   모바일 주소창이 접히고 펴질 때마다 resize가 잦게 오므로 디바운스한다. */

export function onResize(handler, delay = 150) {
  let timer = null;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(handler, delay);
  };
  window.addEventListener('resize', fire);
  window.addEventListener('orientationchange', fire);
  return fire;
}

/* ---------- 이징 ---------- */

/* 오버슈트가 있는 back-out — 살짝 튀어오르며 자리를 잡는다 */
export function easeOutBack(x) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

export { THREE };
