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
  hide: QS.get('hide'),       // ?hide=chest-ruff,face —— 验证图层拆分
  px: QS.has('px') ? parseFloat(QS.get('px')) : null,
  py: QS.has('py') ? parseFloat(QS.get('py')) : null,
  grow: QS.has('grow') ? parseFloat(QS.get('grow')) : 1.005, // 三角形外扩：越大重叠越宽、半透明像素重复合成越明显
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

/**
 * 头部姿态：头是一个"弹簧驱动的整体"，不是被手指直接拖走的。
 * 在头上摸的时候它会朝手的方向靠一点、歪一点、沉一点；
 * 松手后带一点过冲地弹回去 —— 身体不会跟着倒。
 */
const headPose = {
  x: 0, y: 0, rot: 0,
  vx: 0, vy: 0, vrot: 0,
  tx: 0, ty: 0, trot: 0,
  active: 0,
};

function resetHeadPose() {
  headPose.x = headPose.y = headPose.rot = 0;
  headPose.vx = headPose.vy = headPose.vrot = 0;
  headPose.tx = headPose.ty = headPose.trot = 0;
  headPose.active = 0;
}

/** 每帧一次：根据手的位置算头想去的姿态，再用阻尼弹簧追过去 */
function updateHeadPose(dt) {
  if (!scene) return;
  const b = scene.body.part.bounds;
  const cx = b.x + b.w * 0.5;
  const headLine = b.y + b.h * 0.60; // 这条线以上算"头"

  const onHead = pointer.active && pointer.y < headLine && pointer.press > 0.02;
  let tx = 0;
  let ty = 0;
  let trot = 0;
  if (onHead) {
    const nx = clamp((pointer.x - cx) / (b.w * 0.5), -1, 1);
    tx = nx * 13 * pointer.press;
    ty = 7 * pointer.press;
    trot = nx * 0.055 * pointer.press;
  }
  headPose.tx = tx;
  headPose.ty = ty;
  headPose.trot = trot;

  const k = 150;
  const c = 14;
  headPose.vx += (tx - headPose.x) * k * dt - headPose.vx * c * dt;
  headPose.vy += (ty - headPose.y) * k * dt - headPose.vy * c * dt;
  headPose.vrot += (trot - headPose.rot) * k * dt - headPose.vrot * c * dt;
  headPose.x += headPose.vx * dt;
  headPose.y += headPose.vy * dt;
  headPose.rot += headPose.vrot * dt;
}

function smooth(t) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

/** 身体网格的目标位姿：头部区域整体随 headPose 走，下方不动 */
const BODY_PIVOT_Y = 620;
const HEAD_ZONE_TOP = 600;
const HEAD_ZONE_BOTTOM = 720;

function driveBody(item) {
  const mesh = item.mesh;
  const b = item.part.bounds;
  const px = b.x + b.w * 0.5;
  const py = BODY_PIVOT_Y;
  const {x: hx, y: hy, rot} = headPose;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);

  for (const p of mesh.parts) {
    // 头顶 w=1，脖子以下 0；胸毛领刚好盖住这段过渡
    const w = 1 - smooth((p.oy - HEAD_ZONE_TOP) / (HEAD_ZONE_BOTTOM - HEAD_ZONE_TOP));
    if (w > 0.001) {
      const dx = p.ox - px;
      const dy = p.oy - py;
      p.tx = px + dx * cos - dy * sin + hx * w;
      p.ty = py + dx * sin + dy * cos + hy * w;
      p.tWeight = 0.34 * w;
    } else {
      p.tx = p.ox;
      p.ty = p.oy;
      p.tWeight = 0;
    }
  }
}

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
  const followBase = item.followWeight ?? P[item.followCfg] ?? 0.5;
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
  if (state.autoPet) driveAutoPet();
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

  updateHeadPose(dt);

  const vx = (pointer.x - pointer.px) / sub;
  const vy = (pointer.y - pointer.py) / sub;

  // 按压方向：从手指指向角色身体内部（不是往外撑成放大镜）。
  // 头顶点按下去就是往下沉；侧面按就是往身体里收。
  const bb = scene.body.part.bounds;
  const icx = bb.x + bb.w * 0.5;
  const icy = bb.y + bb.h * 0.58;
  const idx = icx - pointer.x;
  const idy = icy - pointer.y;
  const idl = Math.hypot(idx, idy) || 1;
  const inX = idx / idl;
  const inY = idy / idl;

  let lastPointer = null;

  for (let s = 0; s < sub; s++) {
    pointer.vx = vx;
    pointer.vy = vy;

    const bodyItem = scene.body;
    driveBody(bodyItem);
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
      inX,
      inY,
      active: pointer.active,
    };

    for (const it of scene.items) {
      if (!it.dynamic) continue;
      it.mesh.step(h, P, livePointer);
    }

    lastPointer = livePointer;
  }

  // 性格反应一帧一次（以前写在子步里，相当于用力翻倍）
  if (lastPointer) reactions.update({items: scene.items, pointer: lastPointer, dt, P});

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

  for (const it of scene.items) {
    if (it.visible === false) continue;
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
      drawWarpedPart(ctx, it.part.canvas, it.mesh, it.part.offset, DEBUG.grow, state.showMesh, it.part.pr || 1);
    }
  }

  if (state.showMesh) drawMeshOverlay();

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

const LAYER_COLORS = {
  shadow: '#c9b8dd',
  tail: '#f0b3c8',
  haunches: '#d9c4ef',
  ears: '#f6b7a8',
  body: '#e9dff7',
  'chest-ruff': '#cbb7ea',
  limbs: '#f7c6d4',
  face: '#ffd3c2',
  ahoge: '#9b86bc',
  'hair-wings': '#b9a4dd',
  'hair-locks': '#cdbde8',
};

function applyDebugVisibility() {
  const hide = (DEBUG.hide || '').split(',').filter(Boolean);
  for (const it of scene.items) {
    it.visible = parseHide(hide, it.id);
  }
}

function parseHide(hide, id) {
  return !hide.includes(id);
}

function buildLayerPanel() {
  const old = document.getElementById('layerGroup');
  if (old) old.remove();
  if (!scene) return;

  const box = document.createElement('section');
  box.className = 'group';
  box.id = 'layerGroup';
  const h = document.createElement('h3');
  h.textContent = '图层（可单独关掉）';
  box.appendChild(h);

  const wrap = document.createElement('div');
  wrap.className = 'layers';
  for (const it of scene.items) {
    const lab = document.createElement('label');
    lab.className = 'layer';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = it.visible !== false;
    cb.addEventListener('change', () => {
      it.visible = cb.checked;
    });
    const dot = document.createElement('i');
    dot.style.background = LAYER_COLORS[it.id] || '#ccc';
    const name = document.createElement('span');
    name.textContent = it.id;
    lab.append(cb, dot, name);
    wrap.appendChild(lab);
  }
  box.appendChild(wrap);
  panel.appendChild(box);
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
    if (!state.autoPet) {
      pointer.active = false;
      pointer.dragging = false;
      pointer.targetPress = 0;
    }
    syncToggles();
  });

  document.getElementById('btnReset').addEventListener('click', () => {
    for (const it of scene.items) if (it.dynamic) it.mesh.reset();
    reactions.reset();
    resetHeadPose();
  });

  window.addEventListener('resize', () => {
    fitCamera();
  });

  const q = document.getElementById('quality');
  if (q) {
    q.addEventListener('change', () => {
      quality = parseFloat(q.value);
      scene = buildScene(allParts, P, quality);
      applyDebugVisibility();
      fitCamera();
      buildLayerPanel();
      reactions.reset();
      resetHeadPose();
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

/** 自动摸头：在头顶上来回轻抚（由主循环调用，避免与物理帧抢指针位置） */
function driveAutoPet() {
  const t = state.t;
  pointer.x = 380 + Math.sin(t * 0.9) * 120;
  pointer.y = 282 + Math.cos(t * 1.3) * 22;
  pointer.active = true;
  pointer.dragging = true;
  pointer.targetPress = 0.55;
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
  applyDebugVisibility();
  fitCamera();

  buildPanel();
  buildLayerPanel();
  wireButtons();

  if (DEBUG.mesh) {
    state.showMesh = true;
    toggleState.btnMesh = true;
    syncToggles();
  }
  if (DEBUG.probe) runProbe(DEBUG.probe, DEBUG.steps);
  updateHud();

  requestAnimationFrame(frame);

  if (QS.has('debug')) {
    window.__mera = {
      P, DEBUG, QS, pointer, scene, reactions, state, cam, headPose,
      simulate, render, updateBreath, fingerRadius,
    };
  }

  const loading = document.getElementById('loading');
  loading.classList.add('hide');
  setTimeout(() => loading.remove(), 500);
}

/** 脚本化摸头：不靠人手，用固定步数推进物理，出可复现的截图 */
function runProbe(mode, steps) {
  const dt = 1 / 60;
  const cx = DEBUG.px ?? 380;
  const cy = DEBUG.py ?? 300;
  const wantsPointer =
    mode === 'press' || mode === 'drag' || mode === 'release' || mode === 'verify' || mode === 'dragdown' || mode === 'tilt';
  pointer.active = wantsPointer;
  pointer.dragging = wantsPointer;
  pointer.x = pointer.px = cx;
  pointer.y = pointer.py = cy;
  pointer.targetPress = wantsPointer ? 1 : 0;

  if (mode === 'tilt') {
    // 按住头顶左侧，看头是不是单独歪过去、身体不动
    pointer.x = pointer.px = 285;
    pointer.y = pointer.py = 315;
    for (let i = 0; i < steps; i++) simulate(dt);
  } else if (mode === 'auto') {
    // 走一遍自动摸头
    state.autoPet = true;
    for (let i = 0; i < steps; i++) {
      state.t += dt;
      updateBreath();
      driveAutoPet();
      simulate(dt);
    }
  } else if (mode === 'press') {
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
  } else if (mode === 'dragdown') {
    // 用户反馈的动作：按住头顶一路往下拖
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = cx;
      pointer.y = cy + t * 300;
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
