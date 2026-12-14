/**
 * main.js —— 主循环、输入、调参面板
 */

import {DEFAULTS, SCHEMA} from './config.js';
import {clamp} from './util.js';
import {loadParts} from './loader.js';
import {buildScene, sampleDisp} from './scene.js';
import {drawWarpedPart, drawStatic} from './warp.js';
import {Reactions} from './reactions.js';

const W = 1280;
const H = 900;

const P = {...DEFAULTS};

const QS = new URLSearchParams(location.search);
const DEBUG = {
  static: QS.has('static'),   // 强制静态绘制（验证部件拼装是否像素级正确）
  freeze: QS.has('freeze'),   // 冻结物理（只看初始姿态）
  mesh: QS.has('mesh'),       // 显示网格
  info: QS.has('info'),       // HUD 里打印诊断数字
  only: QS.get('only'),       // 只画某个部件（定位串图层用）
  probe: QS.get('probe'),     // press / drag / release：脚本化摸头，出确定性截图
  steps: parseInt(QS.get('steps') || '90', 10),
};

const state = {
  t: 0,
  running: false,
  showMesh: false,
  autoPet: false,
  fps: 0,
  lastDisp: 0,
};

const pointer = {
  x: W * 0.5,
  y: H * 0.32,
  px: W * 0.5,
  py: H * 0.32,
  vx: 0,
  vy: 0,
  radius: P.radius,
  press: 0, // 0~1 平滑按压
  targetPress: 0,
  active: false,
  dragging: false,
};

const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d', {alpha: true});
canvas.width = W;
canvas.height = H;

/**
 * 摄像机：世界坐标 1280×900，屏幕可以是任意比例。
 * 把角色包围盒按"contain"塞进画布，这样竖屏手机上角色也能占满屏幕，
 * 而不是缩成中间一条小横带。
 */
const cam = {s: 1, tx: 0, ty: 0, dpr: 1, cw: W, ch: H};

function fitCamera() {
  if (!scene) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || W;
  const cssH = canvas.clientHeight || H;
  cam.dpr = dpr;
  cam.cw = Math.round(cssW * dpr);
  cam.ch = Math.round(cssH * dpr);
  if (canvas.width !== cam.cw || canvas.height !== cam.ch) {
    canvas.width = cam.cw;
    canvas.height = cam.ch;
  }

  // 角色包围盒（各部件 bounds 的并集）
  let x0 = 1e9;
  let y0 = 1e9;
  let x1 = -1e9;
  let y1 = -1e9;
  for (const it of scene.items) {
    const b = it.part.bounds;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  // 宽屏时右侧有面板，把可用宽度让出来，免得角色被压在面板下面
  const panel = document.getElementById('panel');
  const wide = window.innerWidth > 720;
  const panelW = wide && panel && !panel.classList.contains('closed')
    ? (panel.offsetWidth + 12) * dpr
    : 0;

  const availW = cam.cw - panelW;
  const pad = 0.94;
  const s = Math.min(availW / bw, cam.ch / bh) * pad;
  cam.s = s;
  cam.tx = (availW - bw * s) / 2 - x0 * s;
  cam.ty = (cam.ch - bh * s) / 2 - y0 * s;
}

let scene = null;
let allParts = null;
let quality = 1; // 网格密度倍率：越小越精细也越慢
const reactions = new Reactions();

/* ------------------------------------------------------------------ */
/* 目标位置驱动：呼吸 + 部件跟随                                        */
/* ------------------------------------------------------------------ */

/**
 * 呼吸不走网格：它只是整体轻微胀缩，用渲染时的整体缩放即可，
 * 而且这样"没人摸"的时候所有部件都能走静态绘制，几乎不花时间。
 */
let breathScale = 1;

function updateBreath() {
  breathScale = 1 + Math.sin(state.t * Math.PI * 2 * P.breathSpeed) * P.breathAmp;
}

function breathPivot() {
  const b = scene.body.part.bounds;
  return {x: b.x + b.w * 0.5, y: b.y + b.h * 0.62};
}

function driveFollowers(item, bodyItem) {
  const mesh = item.mesh;
  const followBase = P[item.followCfg] ?? 0.5;
  const lag = item.tipCfg ? P[item.tipCfg] ?? 0 : 0;

  for (const p of mesh.parts) {
    const d = sampleDisp(bodyItem.mesh, p.ox, p.oy);
    const t = p.rootT ?? 0; // 0 根 1 尖
    const w = followBase * (1 - t * lag);
    p.tx = p.ox + d.x;
    p.ty = p.oy + d.y;
    p.tWeight = w;
  }
}

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

function toWorld(e) {
  const r = canvas.getBoundingClientRect();
  const px = (e.clientX - r.left) * cam.dpr;
  const py = (e.clientY - r.top) * cam.dpr;
  return {x: (px - cam.tx) / cam.s, y: (py - cam.ty) / cam.s};
}

function onDown(e) {
  canvas.setPointerCapture?.(e.pointerId);
  const w = toWorld(e);
  pointer.x = pointer.px = w.x;
  pointer.y = pointer.py = w.y;
  pointer.active = true;
  pointer.dragging = true;
  pointer.targetPress = 1;
  state.autoPet = false;
  syncToggles();
  document.getElementById('hint')?.classList.add('gone');
}

function onMove(e) {
  const w = toWorld(e);
  if (pointer.active) {
    pointer.px = pointer.x;
    pointer.py = pointer.y;
  }
  pointer.x = w.x;
  pointer.y = w.y;
}

function onUp(e) {
  pointer.active = false;
  pointer.dragging = false;
  pointer.targetPress = 0;
  try {
    canvas.releasePointerCapture?.(e.pointerId);
  } catch {}
}

canvas.addEventListener('pointerdown', onDown);
canvas.addEventListener('pointermove', onMove);
window.addEventListener('pointerup', onUp);
window.addEventListener('pointercancel', onUp);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

/* ------------------------------------------------------------------ */
/* 主循环                                                              */
/* ------------------------------------------------------------------ */

let last = performance.now();
let fpsAcc = 0;
let fpsN = 0;

function frame(now) {
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.05) dt = 0.05; // 切后台回来别炸

  state.t += dt;
  updateBreath();
  simulate(dt);
  render();

  // FPS
  fpsAcc += dt;
  fpsN++;
  if (fpsAcc >= 0.5) {
    state.fps = Math.round(fpsN / fpsAcc);
    fpsAcc = 0;
    fpsN = 0;
    updateHud();
  }

  requestAnimationFrame(frame);
}

/** 推进一帧物理（帧步长 dt 秒）。探针会重复调用它做确定性截图。 */
/** 屏幕 1 像素 = 多少世界单位。手指半径按屏幕像素定义，这样手机和桌面上大小一致。 */
function worldPerCss() {
  const r = canvas.getBoundingClientRect();
  return r.width > 0 ? W / r.width : 1;
}

/**
 * 手指在世界坐标里的半径。
 * 按屏幕像素定义更符合"手指是固定大小"这件事；但桌面端画布很大时会显得像针尖，
 * 所以给一个下限，保证任何屏尺寸下都能摸出一块明显的凹。
 */
function fingerRadius() {
  return Math.max(68, P.radius * worldPerCss()) * (0.75 + 0.25 * pointer.press);
}

function simulate(dt) {
  const sub = Math.max(1, Math.round(P.substeps));
  const h = dt / sub;

  // 按压平滑：手指按下有一点点缓冲，松手回弹也一样
  pointer.press += (pointer.targetPress - pointer.press) * Math.min(1, dt * 14);

  if (!scene) return;

  const vx = (pointer.x - pointer.px) / sub;
  const vy = (pointer.y - pointer.py) / sub;

  for (let s = 0; s < sub; s++) {
    pointer.vx = vx;
    pointer.vy = vy;

    const bodyItem = scene.body;
    for (const it of scene.items) {
      if (it.dynamic && it.follow) driveFollowers(it, bodyItem);
    }

    const livePointer = {
      x: pointer.x,
      y: pointer.y,
      radius: fingerRadius(),
      press: pointer.press,
      dragging: pointer.dragging,
      vx: pointer.vx,
      vy: pointer.vy,
      active: pointer.active,
    };

    for (const it of scene.items) {
      if (!it.dynamic) continue;
      it.mesh.step(h, P, livePointer);
    }

    reactions.update({items: scene.items, pointer: livePointer, dt: h});
  }

  pointer.px = pointer.x;
  pointer.py = pointer.y;
}

function maxDisp(mesh) {
  const d = mesh.displacement;
  return Math.max(d.x, d.y);
}

let renderMs = 0;
let benchResult = '';

function render() {
  const t0 = performance.now();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cam.cw, cam.ch);

  if (!scene) return;

  ctx.setTransform(cam.s, 0, 0, cam.s, cam.tx, cam.ty);

  // 被摸的时候整只往手的方向轻轻靠过去（最多几像素，但很勾人）
  const b = scene.body.part.bounds;
  const cxw = b.x + b.w * 0.5;
  const lean = clamp(((pointer.x - cxw) / b.w) * 9, -6, 6) * pointer.press;
  const sag = pointer.press * 2.2;

  ctx.save();
  ctx.translate(lean, sag);

  for (const it of scene.items) {
    if (DEBUG.only && it.id !== DEBUG.only) continue;
    if (!it.dynamic) {
      drawStatic(ctx, it.part.canvas, it.part.offset, it.part.pr || 1);
      continue;
    }
    const d = maxDisp(it.mesh);
    if (DEBUG.static || d < 0.35) {
      const pv = breathPivot();
      ctx.save();
      ctx.translate(pv.x, pv.y);
      ctx.scale(breathScale, breathScale);
      ctx.translate(-pv.x, -pv.y);
      drawStatic(ctx, it.part.canvas, it.part.offset, it.part.pr || 1);
      ctx.restore();
    } else {
      drawWarpedPart(ctx, it.part.canvas, it.mesh, it.part.offset, 1.06, state.showMesh, it.part.pr || 1);
    }
  }

  if (state.showMesh) drawMeshOverlay();

  ctx.restore();

  if (pointer.active || pointer.press > 0.02) drawPointer();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  renderMs = performance.now() - t0;
}

function drawMeshOverlay() {
  for (const it of scene.items) {
    if (!it.dynamic) continue;
    const m = it.mesh;
    const idx = (c, r) => r * (m.cols + 1) + c;
    ctx.save();
    ctx.strokeStyle = 'rgba(120,70,190,0.35)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let r = 0; r <= m.rows; r++) {
      for (let c = 0; c <= m.cols; c++) {
        const p = m.parts[idx(c, r)];
        if (c === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
    for (let c = 0; c <= m.cols; c++) {
      for (let r = 0; r <= m.rows; r++) {
        const p = m.parts[idx(c, r)];
        if (r === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
}

function drawPointer() {
  const r = fingerRadius();
  ctx.save();
  ctx.beginPath();
  ctx.arc(pointer.x, pointer.y, r, 0, Math.PI * 2);
  ctx.strokeStyle = pointer.active ? 'rgba(140,90,210,0.55)' : 'rgba(140,90,210,0.18)';
  ctx.lineWidth = 1.2;
  ctx.setLineDash([4, 5]);
  ctx.stroke();
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* UI                                                                  */
/* ------------------------------------------------------------------ */

const hud = document.getElementById('hud');
const panel = document.getElementById('panelBody');
const toggleState = {};

function updateHud() {
  let txt = `${state.fps} fps · ${scene ? scene.items.filter((i) => i.dynamic).length : 0} 个软体部件`;
  if (DEBUG.info && scene) {
    const bits = [];
    for (const it of scene.items) {
      if (!it.dynamic) continue;
      let bad = 0;
      let mx = 0;
      let mnx = 1e9;
      let mxx = -1e9;
      for (const p of it.mesh.parts) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) bad++;
        df: {
          const d = Math.hypot(p.x - p.ox, p.y - p.oy);
          if (d > mx) mx = d;
        }
        if (p.x < mnx) mnx = p.x;
        if (p.x > mxx) mxx = p.x;
      }
      bits.push(`${it.id}:d=${mx.toFixed(1)} x[${mnx.toFixed(0)},${mxx.toFixed(0)}] bad=${bad}`);
    }
    txt += ' | ' + bits.join(' | ');
  }
  if (DEBUG.info) txt += ` | render ${renderMs.toFixed(1)}ms`;
  if (benchResult) txt = benchResult;
  hud.textContent = txt;
}

function buildPanel() {
  for (const g of SCHEMA) {
    const box = document.createElement('section');
    box.className = 'group';
    const h = document.createElement('h3');
    h.textContent = g.group;
    box.appendChild(h);

    for (const k of g.keys) {
      const row = document.createElement('label');
      row.className = 'row';
      const name = document.createElement('span');
      name.textContent = k.label;
      const val = document.createElement('b');
      val.textContent = fmt(P[k.k]);
      const input = document.createElement('input');
      input.type = 'range';
      input.min = k.min;
      input.max = k.max;
      input.step = k.step;
      input.value = P[k.k];
      input.addEventListener('input', () => {
        P[k.k] = parseFloat(input.value);
        val.textContent = fmt(P[k.k]);
      });
      row.append(name, val, input);
      box.appendChild(row);
    }
    panel.appendChild(box);
  }
}

function fmt(v) {
  return Math.abs(v) >= 10 ? String(Math.round(v)) : String(Math.round(v * 1000) / 1000);
}

function syncToggles() {
  for (const [id, on] of Object.entries(toggleState)) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('on', on);
  }
}

function wireButtons() {
  const meshBtn = document.getElementById('btnMesh');
  meshBtn.addEventListener('click', () => {
    state.showMesh = !state.showMesh;
    toggleState.btnMesh = state.showMesh;
    syncToggles();
  });

  const autoBtn = document.getElementById('btnAuto');
  autoBtn.addEventListener('click', () => {
    state.autoPet = !state.autoPet;
    toggleState.btnAuto = state.autoPet;
    if (state.autoPet) {
      pointer.active = true;
      pointer.targetPress = 0.85;
    } else {
      pointer.active = false;
      pointer.targetPress = 0;
    }
    syncToggles();
  });

  document.getElementById('btnReset').addEventListener('click', () => {
    for (const it of scene.items) if (it.dynamic) it.mesh.reset();
    reactions.reset();
  });

  window.addEventListener('resize', () => {
    fitCamera();
  });

  const q = document.getElementById('quality');
  if (q) {
    q.addEventListener('change', () => {
      quality = parseFloat(q.value);
      scene = buildScene(allParts, P, quality);
      fitCamera();
      reactions.reset();
      toast(`网格精度：${q.selectedOptions[0].textContent}`);
    });
  }

  const panelEl = document.getElementById('panel');
  document.getElementById('btnPanel').addEventListener('click', () => {
    if (window.innerWidth <= 720) {
      panelEl.classList.toggle('sheet');
    } else {
      panelEl.classList.toggle('closed');
      fitCamera();
    }
  });

  document.getElementById('btnSave').addEventListener('click', () => {
    localStorage.setItem('mera-lab-params', JSON.stringify(P));
    toast('参数已存到本地');
  });
  document.getElementById('btnLoad').addEventListener('click', () => {
    const s = localStorage.getItem('mera-lab-params');
    if (!s) return toast('还没有存过参数');
    Object.assign(P, JSON.parse(s));
    location.reload();
  });
}

let toastTimer = 0;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
}

/* ------------------------------------------------------------------ */
/* 自动摸头（演示/自检用）                                              */
/* ------------------------------------------------------------------ */

function autoPet(now) {
  if (!state.autoPet) return;
  const t = now / 1000;
  const cx = 380;
  const cy = 300;
  pointer.px = pointer.x;
  pointer.py = pointer.y;
  pointer.x = cx + Math.sin(t * 1.1) * 120;
  pointer.y = cy + Math.sin(t * 1.7 + 1.1) * 42;
  pointer.active = true;
  pointer.dragging = true;
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  // ?set=pressForce:60,radius:70  —— 调参时不用改代码
  const setParam = QS.get('set');
  if (setParam) {
    for (const pair of setParam.split(',')) {
      const [k, v] = pair.split(':');
      if (k in P) P[k] = parseFloat(v);
    }
  }

  const saved = localStorage.getItem('mera-lab-params');
  if (saved) Object.assign(P, JSON.parse(saved));

  const parts = await loadParts('assets/parts');
  allParts = parts;
  scene = buildScene(parts, P, quality);
  fitCamera();

  buildPanel();
  wireButtons();

  if (DEBUG.mesh) {
    state.showMesh = true;
    toggleState.btnMesh = true;
    syncToggles();
  }
  if (DEBUG.probe) runProbe(DEBUG.probe, DEBUG.steps);
  updateHud();

  // 自动摸头单独挂一个轻量循环，保证帧同步
  const origFrame = frame;
  window.requestAnimationFrame(origFrame);

  const autoTick = (t) => {
    autoPet(t);
    requestAnimationFrame(autoTick);
  };
  requestAnimationFrame(autoTick);

  const loading = document.getElementById('loading');
  loading.classList.add('hide');
  setTimeout(() => loading.remove(), 500);
}

/** 脚本化摸头：不靠人手，用固定步数推进物理，出可复现的截图 */
function runProbe(mode, steps) {
  const dt = 1 / 60;
  const cx = 380;
  const cy = 300;
  const wantsPointer = mode === 'press' || mode === 'drag' || mode === 'release' || mode === 'verify';
  pointer.active = wantsPointer;
  pointer.dragging = wantsPointer;
  pointer.x = pointer.px = cx;
  pointer.y = pointer.py = cy;
  pointer.targetPress = wantsPointer ? 1 : 0;

  if (mode === 'press') {
    for (let i = 0; i < steps; i++) simulate(dt);
  } else if (mode === 'drag') {
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = cx - 130 + t * 300;
      pointer.y = cy + Math.sin(t * Math.PI) * 26;
      simulate(dt);
    }
  } else if (mode === 'release') {
    for (let i = 0; i < steps; i++) simulate(dt);
    pointer.active = false;
    pointer.dragging = false;
    pointer.targetPress = 0;
    for (let i = 0; i < 14; i++) simulate(dt);
  } else if (mode === 'idle') {
    for (let i = 0; i < steps; i++) simulate(dt);
  } else if (mode === 'sweep') {
    // 真正的"摸头"：轻按 + 快速来回抚过，而不是按住不动
    pointer.targetPress = 0.62;
    for (let i = 0; i < 40; i++) simulate(dt);
    for (let i = 0; i < steps; i++) {
      const t = i / 24;
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = 380 + Math.sin(t * Math.PI) * 150;
      pointer.y = 300 + Math.sin(t * Math.PI * 2) * 16;
      simulate(dt);
    }
  } else if (mode === 'verify') {
    // 按 → 松 → 观察回弹：最后残余形变应该接近 0，否则说明物理在"跑偏"
    // 先把平时的轻微摆动关掉，否则测到的是活气而不是回弹
    const savedIdle = reactions.idleAmp;
    reactions.idleAmp = 0;
    void savedIdle;
    const probeMax = () => {
      let m = 0;
      for (const it of scene.items) {
        if (!it.dynamic) continue;
        for (const p of it.mesh.parts) {
          const d = Math.hypot(p.x - p.ox, p.y - p.oy);
          if (Number.isFinite(d) && d > m) m = d;
        }
      }
      return m;
    };
    for (let i = 0; i < 60; i++) simulate(dt);
    const pressed = probeMax();
    pointer.active = false;
    pointer.dragging = false;
    pointer.targetPress = 0;
    let after = 0;
    const samples = [];
    for (let i = 0; i < 240; i++) {
      simulate(dt);
      after = probeMax();
      if ([2, 4, 6, 9, 12, 18, 30, 60, 120].includes(i)) samples.push(after.toFixed(1));
    }
    reactions.idleAmp = savedIdle;
    benchResult =
      `VERIFY 按压 ${pressed.toFixed(1)}px · 松手 4s 残余 ${after.toFixed(2)}px` +
      ` · 回弹轨迹(每帧) ${samples.join(' → ')}`;
    return;
  } else if (mode === 'bench') {
    // 同步跑 N 帧，量出"物理 + 渲染"每帧成本（不依赖 rAF，截图就能读到结果）
    const N = 40;
    const run = () => {
      let tSim = 0;
      let tDraw = 0;
      for (let i = 0; i < N; i++) {
        const a = performance.now();
        state.t += dt;
        updateBreath();
        simulate(dt);
        const b = performance.now();
        render();
        const c = performance.now();
        tSim += b - a;
        tDraw += c - b;
      }
      return {sim: tSim / N, draw: tDraw / N};
    };

    // 先热身，避免把 JIT / 首次上传的开销算进去
    pointer.active = false;
    pointer.targetPress = 0;
    for (let i = 0; i < 8; i++) {
      simulate(dt);
      render();
    }

    // 静止态
    const idle = run();

    // 按压态（最坏的交互情况）
    pointer.active = true;
    pointer.dragging = true;
    pointer.x = pointer.px = 380;
    pointer.y = pointer.py = 300;
    pointer.targetPress = 1;
    const hot = run();

    benchResult =
      `BENCH idle ${(idle.sim + idle.draw).toFixed(2)}ms` +
      ` (sim ${idle.sim.toFixed(2)} / draw ${idle.draw.toFixed(2)})` +
      ` · press ${(hot.sim + hot.draw).toFixed(2)}ms` +
      ` (sim ${hot.sim.toFixed(2)} / draw ${hot.draw.toFixed(2)})`;
    return;
  }
  render();
  updateHud();
}

boot().catch((e) => {
  console.error(e);
  document.getElementById('loading').textContent = '加载失败：' + e.message;
});
