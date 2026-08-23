/* ==========================================================================
   island-anim.js — 날씨 섬의 생활 애니메이션 (index.html)

   섬 GLB 4종에는 애니메이션이 구워져 있지 않다(애니메이션 0). 대신 원본 씬을
   내보낼 때 익스포터가 각 노드의 extras에 "어떻게 움직이는지"의 파라미터를
   남겨 두었다(three.js가 userData로 옮겨준다):

     userData.pop     꽃       { base, delay, cycle }          — 주기마다 뿅 하고 솟는다
     userData.path    나비     { r, y, amp, speed, tilt, phase } — 섬 둘레를 돈다
     userData.deck    구름층   { home, phase, drift }           — 제자리에서 느리게 떠돈다 (흐림)
     userData.drop    빗방울/눈송이 { baseY, phase, spin }      — 구름 아래로 떨어진다
     userData.ripple  물결     { phase, speed, max }            — 퍼지며 옅어진다
     userData.pet     펭귄     { baseY, phase }                 — 뒤뚱거리고, 건드리면 날개를 퍼덕인다
   이름으로만 알 수 있는 것:
     sun_rays / sun_core (해), downpour·blizzard 아래 streak·flake (배경 비·눈),
     storm_bolt (번개), fish·fish_splash·fish_tail (물고기)

   stage.js가 섬을 로드할 때 createIslandAnimator(root)를 한 번 만들어 루트에 붙여
   두고(캐시된 섬은 다시 만들지 않는다), 매 프레임 update(t, dt)를 부른다.

   규칙:
   - 여기서는 노드의 "기준값"을 처음 한 번 읽어 두고(basePos/baseScale/baseRot),
     매 프레임 기준값 + 변위로 다시 쓴다. 누적(+=)하지 않아야 탭 복귀 등으로
     dt가 튀어도 제자리를 잃지 않는다.
   - 하늘 요소(구름·해)의 y는 stage.js가 소유한다(바운스·호버 pop). 여기서는
     건드리지 않는다 — 둘이 같은 값을 쓰면 한쪽이 다른 쪽을 덮는다.
   - 투명도는 material.opacity를 직접 쓰지 않고 mesh.userData.baseOpacity에 쓴다.
     stage.js의 setOpacity()가 크로스페이드 값에 이걸 곱해 최종값을 정한다.
   ========================================================================== */

/* 꽃 — 한 주기(cycle) 안에서: 튀어나옴(0~14%) → 머무름 → 쏙 들어감(86~92%) → 잠깐 없음.
   튀어나올 때 살짝 넘쳤다 자리 잡는(overshoot) 곡선이 "뿅"을 만든다. */
function flowerEnvelope(u) {
  if (u < 0.14) {
    const x = u / 0.14;
    // back-out: 1.25배까지 넘쳤다 돌아온다
    const c1 = 2.2, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  if (u < 0.86) return 1;
  if (u < 0.92) return 1 - (u - 0.86) / 0.06;   // 빠르게 쏙
  return 0;
}

const smooth = (x) => x * x * (3 - 2 * x);
const frac = (x) => x - Math.floor(x);

/* 호버/탭 반응용 스프링 — stage.js의 하늘 요소와 같은 느낌(k=90, c=9) */
const SPRING_K = 90;
const SPRING_C = 9;

function stepSpring(e, dt) {
  const acc = SPRING_K * (e.target - e.pop) - SPRING_C * e.vel;
  e.vel += acc * dt;
  e.pop += e.vel * dt;
}

function springEntry(kind, obj) {
  return { kind, obj, pop: 0, vel: 0, target: 0, timer: null };
}

export function createIslandAnimator(root) {
  const flowers = [], butterflies = [], deck = [], drops = [], ripples = [],
        pets = [], streaks = [];
  let sunRays = null, sunCore = null, bolt = null, stormCloud = null;
  let fish = null;
  const stormPuffs = [];   // 먹구름 퍼프 머티리얼 — 번개 순간 안에서 빛난다
  let flash = 0;           // 섬광 세기 0~1. stage.js가 읽어 조명에 반영한다

  const hitMeshes = [];   // 탭/호버 대상 (mesh.userData.__hit 로 항목을 되찾는다)

  const tagMeshes = (obj, entry) => {
    obj.traverse((o) => {
      if (o.isMesh) { o.userData.__hit = entry; hitMeshes.push(o); }
    });
  };

  root.traverse((o) => {
    const ud = o.userData || {};

    if (ud.pop) {
      const e = springEntry('flower', o);
      Object.assign(e, {
        base: o.scale.x,                       // 내보낼 때의 크기가 곧 만개 크기
        delay: ud.pop.delay || 0,
        cycle: ud.pop.cycle || 5.6,
        offset: 0                              // 탭하면 주기를 지금 시점으로 되감는다
      });
      flowers.push(e);
      tagMeshes(o, e);
      return;
    }

    if (ud.path) {
      const p = ud.path;
      butterflies.push({
        obj: o,
        r: p.r || 1.15, y: p.y || 0.8, amp: p.amp || 0.2,
        speed: p.speed || 0.55, tilt: p.tilt || 0.1, phase: p.phase || 0,
        wingL: o.getObjectByName(o.name + '_wing_left'),
        wingR: o.getObjectByName(o.name + '_wing_right')
      });
      return;
    }

    if (ud.deck) {
      deck.push({
        obj: o,
        homeX: o.position.x, homeZ: o.position.z,
        phase: ud.deck.phase || 0,
        drift: ud.deck.drift || 1
      });
      return;
    }

    if (ud.drop) {
      drops.push({
        obj: o,
        baseY: ud.drop.baseY,
        phase: ud.drop.phase || 0,
        spin: !!ud.drop.spin,
        x0: o.position.x,
        baseScale: o.scale.x
      });
      return;
    }

    if (ud.ripple) {
      ripples.push({ obj: o, phase: ud.ripple.phase || 0, speed: ud.ripple.speed || 0.9, max: ud.ripple.max || 0.3 });
      return;
    }

    if (ud.pet) {
      const e = springEntry('pet', o);
      Object.assign(e, {
        baseY: o.position.y,
        phase: ud.pet.phase || 0,
        wing1: o.getObjectByName(o.name + '_wing1'),
        wing2: o.getObjectByName(o.name + '_wing2'),
        head: o.getObjectByName(o.name + '_head')
      });
      if (e.wing1) e.wing1.userData.baseRotZ = e.wing1.rotation.z;
      if (e.wing2) e.wing2.userData.baseRotZ = e.wing2.rotation.z;
      pets.push(e);
      tagMeshes(o, e);
      return;
    }

    switch (o.name) {
      case 'sun_rays': sunRays = o; break;
      case 'sun_core': sunCore = o; sunCore.userData.baseScale = o.scale.x; break;
      case 'storm_bolt': bolt = o; break;
      case 'storm_cloud':
        stormCloud = o;
        o.traverse((m) => { if (m.isMesh && m.material && m.material.emissive) stormPuffs.push(m.material); });
        break;
      case 'fish':
        fish = {
          obj: o,
          baseY: o.position.y,
          baseRotZ: o.rotation.z,
          tail: o.getObjectByName('fish_tail'),
          splash: root.getObjectByName('fish_splash')
        };
        if (fish.splash) fish.splash.userData.baseScale = fish.splash.scale.x;
        break;
      default:
        break;
    }
  });

  /* 배경 비·눈 — downpour / blizzard 아래 메시들. 섬 전체 높이(0.15 ~ 2.4)를
     위에서 아래로 흐르며 바닥에 닿으면 위로 되감는다. 각자 시작 높이가 다르므로
     그 높이를 위상으로 삼으면 따로 흩뿌릴 필요가 없다. */
  for (const name of ['downpour', 'blizzard']) {
    const group = root.getObjectByName(name);
    if (!group) continue;
    const isSnow = name === 'blizzard';
    group.children.forEach((o, i) => {
      streaks.push({
        obj: o, isSnow,
        x0: o.position.x, y0: o.position.y, z0: o.position.z,
        seed: i * 0.73
      });
    });
  }

  const STREAK_TOP = 2.45, STREAK_BOTTOM = 0.12;
  const STREAK_SPAN = STREAK_TOP - STREAK_BOTTOM;

  /* ---------- 프레임 ---------- */

  function update(t, dt, opts = {}) {
    const ambient = !opts.reduceMotion;   // 모션 최소화에서는 주변 움직임을 멈추고 반응(스프링)만 남긴다

    // 꽃
    for (const f of flowers) {
      stepSpring(f, dt);
      let env = 1;
      if (ambient) {
        const u = frac((t - f.delay - f.offset) / f.cycle);
        env = flowerEnvelope(u);
      }
      const s = f.base * Math.max(0, env) * (1 + f.pop * 0.12);
      f.obj.scale.setScalar(s);
      // 살짝 흔들리며 햇빛 쪽을 본다
      if (ambient) f.obj.rotation.z = Math.sin(t * 1.3 + f.delay * 4) * 0.05;
    }

    // 나비 — 섬 둘레의 원 궤도 + 위아래 파도 + 날개짓
    if (ambient) {
      for (const b of butterflies) {
        const a = b.phase + t * b.speed;
        const y = b.y + Math.sin(t * 1.7 + b.phase * 3) * b.amp;
        b.obj.position.set(Math.cos(a) * b.r, y, Math.sin(a) * b.r);
        // 진행 방향(접선)을 본다. 몸통 축이 z라 rotation.y = -a, 거꾸로 도는 나비는 반 바퀴 더
        const facing = -a + (b.speed < 0 ? Math.PI : 0);
        b.obj.rotation.set(Math.sin(t * 1.7 + b.phase * 3) * 0.25, facing, Math.sin(t * 0.9 + b.phase) * b.tilt);
        // 날개는 몸통(z축) 둘레로 접었다 편다. 편 상태(≈14°)와 모은 상태(≈69°) 사이 —
        // 수직(90°)을 넘기면 좌우 날개가 겹쳐 옆에서 선 하나로 보인다.
        const h = 0.5 + 0.5 * Math.sin(t * 13 + b.phase * 5);
        const wing = 0.25 + 0.95 * h;
        if (b.wingL) b.wingL.rotation.z = -wing;   // -x 쪽 날개는 음의 각이 "위"
        if (b.wingR) b.wingR.rotation.z = wing;
      }
    }

    // 해 — 광선은 천천히 돌고 중심은 숨쉬듯 커졌다 작아진다
    if (ambient && sunRays) sunRays.rotation.z = t * 0.25;
    if (ambient && sunCore) sunCore.scale.setScalar(sunCore.userData.baseScale * (1 + Math.sin(t * 1.6) * 0.035));

    // 흐림 구름층 — 제자리에서 느리게 떠돈다 (y는 stage.js의 바운스가 맡는다)
    if (ambient) {
      for (const c of deck) {
        c.obj.position.x = c.homeX + Math.sin(t * 0.23 + c.phase) * 0.09 * c.drift;
        c.obj.position.z = c.homeZ + Math.cos(t * 0.19 + c.phase * 1.3) * 0.06 * c.drift;
      }
    }

    // 구름 아래 빗방울·눈송이 — 구름(부모) 좌표계에서 baseY에서 출발해 바닥까지
    if (ambient) {
      for (const d of drops) {
        const speed = d.spin ? 0.22 : 0.85;          // 눈은 천천히
        const fall = d.spin ? 1.55 : 1.7;
        const u = frac(t * speed + d.phase);
        d.obj.position.y = d.baseY - u * fall;
        // 끝에서 쏙 사라지며 위로 되감긴다 (갑자기 점프하지 않게)
        const fade = u > 0.88 ? 1 - (u - 0.88) / 0.12 : (u < 0.06 ? u / 0.06 : 1);
        d.obj.scale.setScalar(d.baseScale * Math.max(0.001, fade));
        if (d.spin) {
          d.obj.position.x = d.x0 + Math.sin(t * 1.3 + d.phase * 9) * 0.06;
          d.obj.rotation.y = t * 2 + d.phase * 7;
          d.obj.rotation.x = Math.sin(t * 1.1 + d.phase) * 0.6;
        }
      }
    }

    // 배경 비·눈
    if (ambient) {
      for (const s of streaks) {
        const speed = s.isSnow ? 0.28 : 2.4;
        const y = STREAK_TOP - frac((s.y0 - STREAK_BOTTOM) / STREAK_SPAN - (t * speed) / STREAK_SPAN + s.seed) * STREAK_SPAN;
        s.obj.position.y = y;
        if (s.isSnow) {
          s.obj.position.x = s.x0 + Math.sin(t * 0.9 + s.seed * 5) * 0.12;
          s.obj.position.z = s.z0 + Math.cos(t * 0.7 + s.seed * 3) * 0.08;
          s.obj.rotation.y = t * 1.5 + s.seed;
        }
      }
    }

    // 물결 — 퍼지며 옅어진다
    if (ambient) {
      for (const r of ripples) {
        const u = frac(t * r.speed + r.phase);
        r.obj.scale.setScalar(r.max * (0.18 + 0.82 * u));
        r.obj.userData.baseOpacity = (1 - smooth(u)) * 0.9;
      }
    }

    // 번개 — 4.2초 주기, 두 번 번쩍(0.18s + 0.16s). 먹구름도 그 순간 살짝 부푼다.
    // 창이 너무 짧으면(0.1s 미만) 프레임이 떨어지는 기기에서 통째로 건너뛴다.
    // 번개 모양만 켜지는 게 아니라 "섬광"이 함께 간다: 켜진 동안 flash=1, 꺼지면
    // 빠르게 잦아든다(감쇠 7/s). 먹구름 안쪽이 빛나고, stage.js가 flash를 읽어
    // 섬 전체 조명을 순간 올린다 — 이게 있어야 실제 뇌우처럼 읽힌다.
    if (bolt) {
      let on = false;
      if (ambient) {
        const c = frac((t + 1.3) / 4.2) * 4.2;
        on = c < 0.18 || (c > 0.3 && c < 0.46);
      }
      bolt.visible = on;
      flash = on ? 1 : Math.max(0, flash - dt * 7);
      if (stormCloud) stormCloud.scale.setScalar(1 + flash * 0.05);
      for (const m of stormPuffs) m.emissive.setRGB(flash * 0.55, flash * 0.6, flash * 0.75);
    } else {
      flash = 0;
    }

    // 물고기 — 5초마다 웅덩이에서 뛰어올랐다 떨어진다. 떨어질 때 물보라.
    // 쉴 때는 수면 아래(REST_DEPTH만큼)로 완전히 숨긴다 — 내보낸 기준 위치(baseY)는
    // 수면에 머리가 살짝 나온 높이라, 그대로 두면 "들어가다 멈춘" 것처럼 보인다.
    if (fish) {
      const JUMP_PERIOD = 5, JUMP_DUR = 1.1, REST_DEPTH = 0.14, JUMP_HEIGHT = 0.42;
      const phase = ambient ? frac((t + 2) / JUMP_PERIOD) * JUMP_PERIOD : 99;
      const u = phase / JUMP_DUR;
      const restY = fish.baseY - REST_DEPTH;
      if (u < 1) {
        fish.obj.position.y = restY + Math.sin(u * Math.PI) * JUMP_HEIGHT;
        fish.obj.rotation.z = fish.baseRotZ + (0.5 - u) * 1.6;     // 코를 들었다가 내리꽂는다
        if (fish.tail) fish.tail.rotation.y = Math.sin(t * 16) * 0.5;
      } else {
        fish.obj.position.y = restY;
        fish.obj.rotation.z = fish.baseRotZ;
        if (fish.tail) fish.tail.rotation.y = 0;
      }
      if (fish.splash) {
        // 입수 직후 0.4초 동안 퍼진다
        const v = (phase - JUMP_DUR * 0.96) / 0.4;
        const s = v > 0 && v < 1 ? Math.sin(v * Math.PI) : 0;
        fish.splash.visible = s > 0.001;
        fish.splash.scale.setScalar(fish.splash.userData.baseScale * (0.4 + 1.2 * v));
        fish.splash.userData.baseOpacity = s;
      }
    }

    // 펭귄 — 뒤뚱거리고, 건드리면(pop) 날개를 퍼덕이며 콩 뛴다
    for (const p of pets) {
      stepSpring(p, dt);
      const w = ambient ? Math.sin(t * 2.4 + p.phase) : 0;
      p.obj.rotation.z = w * 0.07 + p.pop * 0.05;
      p.obj.position.y = p.baseY + Math.abs(w) * 0.012 + Math.max(0, p.pop) * 0.09;
      const flap = Math.sin(t * 22) * Math.max(0, p.pop) * 0.9;
      if (p.wing1) p.wing1.rotation.z = p.wing1.userData.baseRotZ + flap + Math.max(0, p.pop) * 0.5;
      if (p.wing2) p.wing2.rotation.z = p.wing2.userData.baseRotZ - flap - Math.max(0, p.pop) * 0.5;
      if (p.head) p.head.rotation.z = w * 0.08;
    }
  }

  /* 탭 — stage.js가 레이캐스트로 찾은 항목을 넘긴다 */
  function tap(entry, t) {
    if (entry.kind === 'flower') {
      // 주기를 지금으로 되감아 즉시 다시 "뿅" 하게 한다
      entry.offset = t - entry.delay;
      entry.vel += 3;
    } else if (entry.kind === 'pet') {
      entry.vel += 7;
    }
  }

  /* 스프링이 전부 잠잠한가 (모션 최소화에서 루프를 멈출지 판단용) */
  function atRest() {
    return [...flowers, ...pets].every((e) => Math.abs(e.pop - e.target) < 0.002 && Math.abs(e.vel) < 0.01);
  }

  return {
    update, tap, atRest, hitMeshes,
    get flash() { return flash; },   // 섬광 세기 (0~1)
    bolt                              // 섬광의 광원 위치 기준 (없으면 null)
  };
}
