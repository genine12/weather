/* ==========================================================================
   intro.js — 인트로 3D 씬 (intro.html 전용)

   ES 모듈이고 .glb를 fetch로 읽기 때문에 file://에서는 동작하지 않는다.
   반드시 로컬 서버로 띄울 것:  npx -y serve -l 4189
   ========================================================================== */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const MODEL_URL = '3d/weather-island.glb';

/* GLB 안에서 섬 위에 떠 있는 날씨 아이콘 그룹들.
   각 노드의 extras.sky(baseY/phase)는 three.js가 userData로 옮겨준다. */
const SKY_NAMES = ['sun', 'cloudy', 'rain', 'storm', 'snow'];

/* 상단은 타이틀 몫으로 비워 둔다. 이 비율의 절반만큼 모델을 화면 중앙보다 아래로 내린다. */
const HEADROOM = 0.16;

/* 세로로 차지할 수 있는 최대 비율. 상단 여백과 따로 두는 이유는,
   태블릿처럼 가로세로비가 1에 가까운 화면에서 섬이 세로로 부풀어
   제목과 붙어버리기 때문이다. 이 값이 섬의 세로 크기 상한이 된다. */
const FIT_HEIGHT_SHARE = 0.52;
const FIT_MARGIN = 1.20;   // 모델 실측 크기에 주는 여유
const TILT_DEG = 8;        // 살짝 내려다보는 각도 — 섬의 윗면과 아래 절벽이 함께 보인다

const ROTATION_PERIOD = 26;  // 초/바퀴. "천천히"
const BOUNCE_HZ = 1.25;      // 바운스 각속도(rad/s)
const BOUNCE_AMP = 0.13;     // 섬 반경 1.77 대비 약 7%

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const canvas = document.getElementById('intro-canvas');
const enterBtn = document.getElementById('intro-enter');

enterBtn.addEventListener('click', () => {
  window.location.href = 'index.html';
});

/* ---------- 렌더러 ---------- */

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: true          // 배경은 CSS 하늘 그라디언트가 비치게 둔다
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); // 모바일 발열/성능
renderer.outputColorSpace = THREE.SRGBColorSpace;
/* ACES는 이 모델의 채도 높은 저폴리 색을 눌러버린다. Neutral이 원색을 살린다. */
renderer.toneMapping = THREE.NeutralToneMapping ?? THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;

const scene = new THREE.Scene();

/* 하늘 아래쪽 색과 맞춘 안개. 섬 뒷면이 하늘에 녹아들며 깊이가 생긴다 —
   공간감의 3D 쪽 절반이다. 실제 거리는 카메라를 잡은 뒤 fitCamera()에서 정한다. */
const FOG_COLOR = 0xb9dcf2;
scene.fog = new THREE.Fog(FOG_COLOR, 1, 100);

const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);

/* ---------- 조명 ----------
   머티리얼이 전부 무광(metallic 0)이라 세 개면 충분하다. */

scene.add(new THREE.HemisphereLight(0xdff0ff, 0x86c06a, 1.2));

const keyLight = new THREE.DirectionalLight(0xfffaf0, 2.2);
keyLight.position.set(4, 6, 4);
scene.add(keyLight);

/* 반대편 채움광 — 그림자면이 새까매지지 않게 */
const fillLight = new THREE.DirectionalLight(0xbfddf5, 0.6);
fillLight.position.set(-5, 2, -3);
scene.add(fillLight);

/* ---------- 섬을 담을 피벗 ----------
   모델 중심을 원점으로 옮겨 담아야 회전이 제자리에서 돈다.
   회전·바운스는 전부 이 피벗에만 적용한다. */

const pivot = new THREE.Group();
scene.add(pivot);

/* 프레이밍 기준. 바운딩 스피어를 쓰면 날씨 아이콘까지 감싼 대각선 반경(약 2.9)이
   잡혀 실제 보이는 폭(3.54)에 비해 카메라가 과하게 물러난다. 가로/세로를 따로 잰다.
   섬이 원반 모양이라 Y축으로 돌아도 가로 반경은 거의 변하지 않는다. */
let fitRadiusX = 1.8;    // 가로 반경 (로드 후 실측으로 대체)
let fitRadiusY = 1.5;    // 세로 반절
let modelRadius = 2.3;   // 안개 거리 계산용
let skyGroups = [];
let ready = false;

/* ---------- 섬 아래 안개 ----------
   떠 있는 섬이라 그림자를 받을 바닥이 없다. 대신 카메라를 향하는 옅은 안개 한 장을
   깔아 섬이 무언가 위에 얹혀 있는 듯한 무게감을 준다. */

function makeMistTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  // 흰 하늘 위의 흰 안개는 보이지 않는다. 옅은 청회색이라야
  // 섬 아래에 드리운 그림자처럼 읽히며 무게감이 생긴다.
  g.addColorStop(0, 'rgba(96,146,190,.55)');
  g.addColorStop(0.45, 'rgba(120,168,206,.24)');
  g.addColorStop(1, 'rgba(140,182,214,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const mist = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({
    map: makeMistTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.55,
    fog: false
  })
);
mist.scale.set(5.2, 1.6, 1);
mist.renderOrder = -1;
pivot.add(mist);

/* ---------- 카메라 프레이밍 ----------
   모델을 화면 전체가 아니라 FIT_HEIGHT_SHARE 만큼의 띠에 맞추고 HEADROOM 만큼 내린다.
   그래야 세로로 긴 모바일 화면에서 타이틀과 날씨 아이콘이 겹치지 않는다. */

function fitCamera() {
  const w = window.innerWidth;
  const h = window.innerHeight;

  camera.aspect = w / h;

  const halfV = THREE.MathUtils.degToRad(camera.fov) / 2;
  const halfH = Math.atan(Math.tan(halfV) * camera.aspect);

  // 세로는 화면 전체가 아니라 FIT_HEIGHT_SHARE 만큼의 띠에만 맞춘다
  const halfVUsable = Math.atan(Math.tan(halfV) * FIT_HEIGHT_SHARE);

  // 가로·세로 각각에 필요한 거리를 구해 더 먼 쪽을 택한다
  const distH = fitRadiusX / Math.tan(halfH);
  const distV = fitRadiusY / Math.tan(halfVUsable);
  const dist = FIT_MARGIN * Math.max(distH, distV);

  // 모델 중심을 화면 중앙보다 HEADROOM/2 만큼 아래로 내린다
  const offsetY = (HEADROOM / 2) * 2 * dist * Math.tan(halfV);
  const tiltY = dist * Math.tan(THREE.MathUtils.degToRad(TILT_DEG));

  camera.position.set(0, offsetY + tiltY, dist);
  camera.lookAt(0, offsetY, 0);
  camera.updateProjectionMatrix();

  // 안개는 카메라 거리에 붙여야 화면 크기가 바뀌어도 같은 깊이감이 유지된다
  scene.fog.near = dist - modelRadius * 0.7;
  scene.fog.far = dist + modelRadius * 2.1;

  renderer.setSize(w, h, false);
}

/* ---------- 모델 로드 ---------- */

/* GLB는 meshopt로 압축되어 있다(3d/ 전체 23MB → 1.2MB). 디코더를 물리지 않으면
   "Unsupported extension: EXT_meshopt_compression" 로 로드가 실패한다. */
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

loader.load(
  MODEL_URL,
  (gltf) => {
    const root = gltf.scene;

    // 실측 바운딩박스로 중심을 원점에 맞추고 반경을 얻는다
    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());

    root.position.sub(center);
    modelRadius = sphere.radius;

    const size = box.getSize(new THREE.Vector3());
    fitRadiusX = Math.max(size.x, size.z) / 2;
    fitRadiusY = size.y / 2;

    pivot.add(root);

    // 안개는 섬 아래쪽에
    mist.position.y = box.min.y - center.y - 0.35;

    // 날씨 아이콘 5개를 찾아 개별 호버용 기준값을 챙긴다.
    // 5개가 제각각 움직여야 살아 있어 보인다 — 다 같이 움직이면 섬이 흔들리는 것과 구분이 안 된다.
    skyGroups = SKY_NAMES.map((name, i) => {
      const obj = root.getObjectByName(name);
      if (!obj) return null;
      const sky = obj.userData && obj.userData.sky;
      return {
        obj,
        baseY: obj.position.y,
        // GLB에 들어 있는 phase를 그대로 쓴다. 없으면 고르게 흩어 놓는다.
        phase: sky && typeof sky.phase === 'number' ? sky.phase : i * 1.27
      };
    }).filter(Boolean);

    fitCamera();
    ready = true;
    canvas.classList.add('is-ready');

    if (reduceMotion) {
      // 회전·바운스 없이 완성 상태로 한 프레임만 그린다
      entrance = 1;
      applyFrame(0);
      renderer.render(scene, camera);
    } else {
      start();
    }
  },
  undefined,
  (err) => {
    // 인트로가 안 떠도 앱 진입까지 막히면 안 된다. 하늘과 글씨만 남긴다.
    console.warn('[intro] 3D 모델을 불러오지 못했습니다:', err);
  }
);

/* ---------- 애니메이션 ---------- */

const timer = new THREE.Timer();
let t = 0;
let entrance = 0;           // 0 → 1 등장 진행도
let rafId = null;

const ENTRANCE_MS = 900;

/* 오버슈트가 있는 back-out — 살짝 튀어오르며 자리를 잡는다 */
function easeOutBack(x) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
}

function applyFrame(dt) {
  if (!ready) return;

  // 등장
  if (entrance < 1) {
    entrance = Math.min(1, entrance + (dt * 1000) / ENTRANCE_MS);
  }
  const e = easeOutBack(entrance);
  const entranceScale = 0.82 + 0.18 * e;
  const entranceY = -0.6 * (1 - e);

  if (!reduceMotion) {
    t += dt;
    pivot.rotation.y += dt * ((Math.PI * 2) / ROTATION_PERIOD);
  }

  // 바운스 — 순수 사인파에 스쿼시&스트레치를 얹는다.
  // 올라갈 때 늘어나고 내려올 때 눌리는 2% 남짓의 변형이 "귀여움"을 담당한다.
  // 더 주면 젤리처럼 보여 미니어처 느낌이 깨진다.
  const b = reduceMotion ? 0 : Math.sin(t * BOUNCE_HZ);

  pivot.position.y = b * BOUNCE_AMP + entranceY;
  pivot.scale.set(
    entranceScale * (1 - b * 0.012),
    entranceScale * (1 + b * 0.022),
    entranceScale * (1 - b * 0.012)
  );

  // 섬이 올라가면 아래 안개는 옅어지고 살짝 벌어진다
  mist.material.opacity = 0.55 - b * 0.12;
  mist.scale.x = 5.2 - b * 0.35;
  // 회전하는 피벗 안에 있으므로 역회전시켜 항상 카메라를 향하게 한다
  mist.rotation.y = -pivot.rotation.y;

  // 날씨 아이콘 개별 호버 — phase만큼 어긋난 박자로 까딱거린다
  if (!reduceMotion) {
    for (const g of skyGroups) {
      g.obj.position.y = g.baseY + Math.sin(t * 0.9 + g.phase) * 0.055;
      g.obj.rotation.y = Math.sin(t * 0.35 + g.phase) * 0.12;
    }
  }
}

function tick() {
  rafId = requestAnimationFrame(tick);
  timer.update();
  // GC 멈춤 같은 긴 프레임 하나가 섬을 순간이동시키는 걸 막는 상한.
  // 탭 복귀 시의 큰 점프는 start()에서 누적 시간을 버리는 것으로 이미 처리하므로
  // 여기서는 느슨하게 잡는다 — 0.05로 조이면 20fps 미만 기기에서
  // 애니메이션 전체가 실시간보다 느리게 흐른다.
  const dt = Math.min(timer.getDelta(), 0.1);
  applyFrame(dt);
  renderer.render(scene, camera);
}

function start() {
  if (rafId !== null) return;
  timer.update();     // 멈춰 있던 동안 누적된 시간을 버리고 시작
  rafId = requestAnimationFrame(tick);
}

function stop() {
  if (rafId === null) return;
  cancelAnimationFrame(rafId);
  rafId = null;
}

/* 배경 탭에서는 돌릴 이유가 없다 (배터리) */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop();
  else if (ready && !reduceMotion) start();
});

/* ---------- 리사이즈 ----------
   모바일 주소창이 접히고 펴질 때마다 resize가 잦게 오므로 디바운스한다. */

let resizeTimer = null;

function onResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    fitCamera();
    if (rafId === null) renderer.render(scene, camera);
  }, 150);
}

window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', onResize);

fitCamera();
