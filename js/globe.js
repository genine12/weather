/* ==========================================================================
   globe.js — 3D 지구본 (index.html)

   stage.js가 소유한 렌더러·씬·카메라를 빌려 쓴다. 캔버스가 하나뿐이라
   섬과 지구본이 동시에 살지 않는다.

   GLB는 대륙이 이미 분리되어 있다 — clay_earth 아래
   north_america / south_america / africa / europe / asia / oceania / antarctica.
   대륙마다 고유 머티리얼(asia_land 등)이 있어 하이라이트가 쉽고,
   7개 land 메시의 삼각형 합이 4만 개뿐이라 일반 레이캐스팅으로 충분하다.
   ========================================================================== */

import { THREE, reduceMotion, easeOutBack } from './three-common.js';

const MODEL_URL = '3d/low-poly-earth.glb';

/* GLB 노드명 → 화면 표기 / landmarks.js 의 continent 값.
   남극에는 랜드마크가 없다 (landmarks 값이 null). */
export const CONTINENTS = [
  { node: 'north_america', label: '북아메리카', key: '북미' },
  { node: 'south_america', label: '남아메리카', key: '남미' },
  { node: 'africa',        label: '아프리카',   key: '아프리카' },
  { node: 'europe',        label: '유럽',       key: '유럽' },
  { node: 'asia',          label: '아시아',     key: '아시아' },
  { node: 'oceania',       label: '오세아니아', key: '오세아니아' },
  { node: 'antarctica',    label: '남극',       key: null }
];

const AUTO_ROTATE_PERIOD = 40;   // 초/바퀴 — 섬보다 느리게 (읽을 시간을 준다)
const IDLE_BEFORE_AUTO = 2000;   // 손을 뗀 뒤 자동 회전 재개까지
const BOUNCE_HZ = 0.9;
const BOUNCE_AMP = 0.05;
const ENTRANCE_MS = 900;
const DRAG_SPEED = 0.006;        // px → rad
const INERTIA_DECAY = 0.94;
const MAX_PITCH = Math.PI / 3;   // ±60°. 극이 뒤집히면 방향 감각을 잃는다.

/* 호버한 대륙은 달아오르면서(emissive) 지표에서 살짝 떠오른다.
   구 위에서 "위"는 바깥(반지름 방향)이다 — 대륙 그룹(땅 + 나무)을 통째로
   그 대륙 무게중심 방향으로 밀어낸다. 지구 반지름(≈1.8) 대비 4% 남짓. */
const LIFT = 0.075;
const LIFT_TAP_VEL = 2.2;        // 선택 순간 한 번 더 튕긴다 (목록이 열려 있는 동안은 떠 있는다)

export function createGlobe(ctx) {
  const { scene, camera, renderer, loader, canvas } = ctx;

  const pivot = new THREE.Group();   // 바운스·등장
  const spin = new THREE.Group();    // 회전 (드래그 + 자동)
  pivot.add(spin);
  pivot.visible = false;
  scene.add(pivot);

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  const st = {
    root: null,
    lands: [],          // { node, label, key, mesh, material, base, glow }
    loaded: false,
    visible: false,
    t: 0,
    entrance: 0,
    yaw: 0,
    pitch: 0,
    velYaw: 0,
    velPitch: 0,
    dragging: false,
    lastX: 0,
    lastY: 0,
    idleSince: 0,
    hovered: null,
    selected: null,     // 탭/클릭으로 고른 대륙 — 목록이 열려 있는 동안 떠 있는다 (터치에는 호버가 없다)
    needsPick: false,
    pickX: 0,
    pickY: 0
  };

  /* ---------- 로드 ---------- */

  async function load() {
    if (st.loaded) return;

    const gltf = await new Promise((res, rej) => loader.load(MODEL_URL, res, undefined, rej));
    const root = gltf.scene;

    const box = new THREE.Box3().setFromObject(root);
    root.position.sub(box.getCenter(new THREE.Vector3()));
    spin.add(root);
    st.root = root;

    /* 대륙별 land 메시를 찾아 머티리얼을 복제해 둔다.
       복제하지 않으면 하이라이트가 GLB 원본 머티리얼을 건드려
       같은 머티리얼을 쓰는 다른 것까지 함께 빛난다. */
    st.lands = CONTINENTS.map((c) => {
      const mesh = root.getObjectByName(c.node + '_land');
      if (!mesh) return null;

      mesh.material = mesh.material.clone();
      const base = mesh.material.color.clone();

      // 하이라이트는 베이스 컬러 쪽으로 emissive를 올려 "달아오르게" 한다.
      // 흰색으로 올리면 색이 날아가 어느 대륙인지 알아보기 어려워진다.
      mesh.material.emissive = new THREE.Color(0x000000);

      // 떠오를 방향 — 땅 메시의 중심이 지구 중심에서 바라보는 방향.
      // 그룹(땅+나무)을 함께 옮기므로 그룹 기준 좌표로 잰다.
      const group = root.getObjectByName(c.node) || mesh;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const center = mesh.geometry.boundingBox.getCenter(new THREE.Vector3());
      mesh.localToWorld(center);
      group.worldToLocal(center);
      const dir = center.normalize();

      return {
        ...c, mesh, material: mesh.material, base,
        group, basePos: group.position.clone(), dir,
        glow: 0, lift: 0, liftVel: 0
      };
    }).filter(Boolean);

    st.loaded = true;
  }

  /* ---------- 표시 ---------- */

  async function show() {
    await load();
    st.visible = true;
    st.entrance = 0;
    st.yaw = 0;
    st.pitch = 0.15;
    pivot.visible = true;
    canvas.classList.add('is-interactive');
  }

  function clearSelection() {
    st.selected = null;
  }

  function hide() {
    st.visible = false;
    pivot.visible = false;
    canvas.classList.remove('is-interactive');
    setHovered(null);
    st.selected = null;
    for (const land of st.lands) {
      land.lift = land.liftVel = land.glow = 0;
      land.group.position.copy(land.basePos);
      land.material.emissive.setHex(0x000000);
    }
  }

  /* ---------- 호버 판정 ----------
     7개 land만 레이캐스트한다. 삼각형 합이 4만 개라 프레임당 1회면 부담이 없다. */

  function pick(x, y) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((x - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((y - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const hits = raycaster.intersectObjects(st.lands.map((l) => l.mesh), false);
    if (!hits.length) return null;

    const mesh = hits[0].object;
    return st.lands.find((l) => l.mesh === mesh) || null;
  }

  function setHovered(land) {
    if (st.hovered === land) return;
    st.hovered = land;
    canvas.classList.toggle('is-hover', !!land);   // 커서 힌트 (app.css .stage.is-hover)
    if (ctx.onHover) ctx.onHover(land);
  }

  /* ---------- 입력 ----------
     포인터 이벤트 하나로 마우스·터치를 함께 받는다.
     호버는 마우스에서만 — 터치는 탭이 곧 선택이라 호버 개념이 없다. */

  let downX = 0, downY = 0, moved = 0;

  function onPointerDown(e) {
    if (!st.visible) return;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 합성 이벤트 등 — 없어도 동작한다 */ }
    st.dragging = true;
    canvas.classList.add('is-dragging');
    st.lastX = e.clientX;
    st.lastY = e.clientY;
    downX = e.clientX;
    downY = e.clientY;
    moved = 0;
    st.velYaw = st.velPitch = 0;
  }

  function onPointerMove(e) {
    if (!st.visible) return;

    if (st.dragging) {
      const dx = e.clientX - st.lastX;
      const dy = e.clientY - st.lastY;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);

      st.yaw += dx * DRAG_SPEED;
      st.pitch = THREE.MathUtils.clamp(st.pitch + dy * DRAG_SPEED, -MAX_PITCH, MAX_PITCH);
      st.velYaw = dx * DRAG_SPEED;
      st.velPitch = dy * DRAG_SPEED;
      st.idleSince = performance.now();
      return;
    }

    if (e.pointerType === 'mouse') {
      // 실제 판정은 프레임에서 한 번만 한다 (pointermove는 훨씬 자주 온다)
      st.needsPick = true;
      st.pickX = e.clientX;
      st.pickY = e.clientY;
    }
  }

  function onPointerUp(e) {
    if (!st.visible) return;
    // 이 캔버스에서 시작하지 않은 포인터(막을 닫으며 흘러온 up 등)는 선택으로 보지 않는다
    if (!st.dragging) return;
    st.dragging = false;
    canvas.classList.remove('is-dragging');
    st.idleSince = performance.now();

    // 끌지 않고 누른 것이면 선택으로 본다 (터치에서 특히 중요)
    const drift = Math.abs(e.clientX - downX) + Math.abs(e.clientY - downY);
    if (drift < 8 && moved < 8) {
      const land = pick(e.clientX, e.clientY);
      if (land) {
        // 고른 대륙은 목록이 닫힐 때까지 떠 있는다(clearSelection). 들어갈 때 한 번 튕긴다.
        st.selected = land;
        land.liftVel += LIFT_TAP_VEL;
        if (ctx.onSelect) ctx.onSelect(land);
      }
    }
  }

  function onPointerLeave() {
    st.dragging = false;
    setHovered(null);
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', onPointerLeave);

  /* ---------- 프레임 ---------- */

  function update(dt) {
    if (!st.visible || !st.root) return;

    if (st.entrance < 1) {
      st.entrance = Math.min(1, st.entrance + (dt * 1000) / ENTRANCE_MS);
    }
    const e = easeOutBack(st.entrance);

    if (st.needsPick) {
      st.needsPick = false;
      setHovered(pick(st.pickX, st.pickY));
    }

    if (!reduceMotion) {
      st.t += dt;

      // 관성 — 손을 뗀 뒤 미끄러진다
      if (!st.dragging) {
        st.yaw += st.velYaw;
        st.pitch = THREE.MathUtils.clamp(st.pitch + st.velPitch, -MAX_PITCH, MAX_PITCH);
        st.velYaw *= INERTIA_DECAY;
        st.velPitch *= INERTIA_DECAY;

        // 충분히 멈췄고 손을 뗀 지 오래면 자동 회전을 재개한다
        const idle = performance.now() - st.idleSince > IDLE_BEFORE_AUTO;
        if (idle && Math.abs(st.velYaw) < 0.0004) {
          st.yaw += dt * ((Math.PI * 2) / AUTO_ROTATE_PERIOD);
        }
      }
    }

    spin.rotation.y = st.yaw;
    spin.rotation.x = st.pitch;

    const b = reduceMotion ? 0 : Math.sin(st.t * BOUNCE_HZ);
    const scale = (0.86 + 0.14 * e);
    pivot.position.y = b * BOUNCE_AMP + (-0.5 * (1 - e));
    pivot.scale.setScalar(scale);

    // 하이라이트를 부드럽게 따라가게 한다 (튀면 싸구려로 보인다)
    for (const land of st.lands) {
      const target = (land === st.hovered || land === st.selected) ? 1 : 0;
      land.glow += (target - land.glow) * Math.min(1, dt * 9);
      land.material.emissive.copy(land.base).multiplyScalar(land.glow * 0.38);

      // 떠오름은 스프링으로 — 호버에 들어올 때 살짝 넘쳤다 자리 잡고,
      // 선택 순간엔 liftVel 임펄스로 한 번 더 튕긴다 (감쇠 c < 2√k 라 출렁인다)
      const acc = 110 * (target - land.lift) - 11 * land.liftVel;
      land.liftVel += acc * dt;
      land.lift += land.liftVel * dt;
      land.group.position.copy(land.basePos).addScaledVector(land.dir, land.lift * LIFT);
    }
  }

  return { show, hide, update, load, clearSelection, pivot, get visible() { return st.visible; } };
}
