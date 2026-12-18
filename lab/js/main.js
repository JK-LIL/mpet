/**
 * main.js —— 主循环、输入、调参面板
 */

import {DEFAULTS, SCHEMA} from './config.js';
import {clamp} from './util.js';
import {loadParts} from './loader.js';
import {buildScene, sampleDisp, sampleStencil} from './scene.js';
import {createSVGRenderer} from './svg-render.js';
import {createGPURenderer} from './gpu-render.js';
import {createGPUExpression} from './gpu-expression.js';
import {loadGPUAssets} from './gpu-assets.js';
import {Reactions, TailDodge, TailRub} from './reactions.js';
import {PawReaction, PAW_PULL_LIMITS} from './paw-reactions.js';
import {resolvePawExpression} from './paw-expression.js';

const W = 1280;
const H = 900;
const SVG_NS = 'http://www.w3.org/2000/svg';

const PARAMS_KEY = 'mera-lab-params';
const P = {...DEFAULTS};

const QS = new URLSearchParams(location.search);
const EMBED_AVATAR = QS.get('embed') === 'avatar';
const EMBED_PET = QS.get('embed') === 'pet';
const EMBEDDED = EMBED_AVATAR || EMBED_PET;
if (EMBED_AVATAR) {
  document.documentElement.classList.add('embed-avatar');
  document.documentElement.dataset.meraReady = 'false';
  document.documentElement.dataset.meraAvatarReady = 'false';
}
const AVATAR_STATES = new Set(['idle', 'working', 'happy', 'shy']);
const WORK_FACES = ['effort', 'happy', 'angry', 'serious', 'expect'];
const AVATAR_FACE_ASSETS = ['serious', 'effort', 'expect'];
const avatarState = {
  requested: AVATAR_STATES.has(QS.get('avatarState')) ? QS.get('avatarState') : 'idle',
  active: 'idle',
  expression: null,
  nextExpressionAt: 0,
  faceAsset: null,
  assets: null,
  groups: null,
  items: null,
  typing: null,
};
window.meraAvatarSetState = state => {
  if (!EMBED_AVATAR || !AVATAR_STATES.has(state)) return false;
  avatarState.requested = state;
  if (scene) activateAvatarState(performance.now());
  return true;
};
const DEBUG = {
  static: QS.has('static'),   // 强制静态绘制（验证部件拼装是否像素级正确）
  freeze: QS.has('freeze'),   // 冻结物理（只看初始姿态）
  mesh: QS.has('mesh'),       // 显示网格
  info: QS.has('info'),       // HUD 里打印诊断数字
  only: QS.get('only'),       // 只画某个部件（定位串图层用）
  probe: QS.get('probe'),     // press / drag / release 或 paw-pet / paw-pull / paw-release 等确定性探针
  steps: parseInt(QS.get('steps') || '90', 10),
  hide: QS.get('hide'),       // ?hide=chest-ruff,face —— 验证图层拆分
  px: QS.has('px') ? parseFloat(QS.get('px')) : null,
  py: QS.has('py') ? parseFloat(QS.get('py')) : null,
};

const state = {
  t: 0,
  running: false,
  showMesh: false,
  autoPet: false,
  fps: 0,
  lastDisp: 0,
  frozen: false, // ?probe=... 跑完固定步数后冻结，截图/验收不受 rAF 继续演化影响
};

const pointer = {
  id: null,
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
  speed: 0, // 世界单位/秒，由 simulate 每帧算
  cssSpeed: 0, // 屏幕 CSS 像素/秒（快速抚摸的阈值用这个，跨设备手感一致）
  eventSpeed: 0, // 由 pointermove 事件时间戳估的屏幕速度（不依赖帧率）
  lastEventT: 0, // 最近一次有效移动事件的时间
  lastMoveT: 0, // 上一次 pointermove 的时间
  lastCX: 0,
  lastCY: 0,
  zone: 'none', // none / head / ear-left / ear-right / tail / body / paw
};

const stage = document.getElementById('stage');
const gpuStage = document.getElementById('gpuStage');
const overlay = document.getElementById('overlay');
const overlayWorld = document.getElementById('overlayWorld');
const meshOverlay = document.getElementById('meshOverlay');
const pointerOverlay = document.getElementById('pointerOverlay');
const pointerRing = document.getElementById('pointerRing');
const svgRenderer = createSVGRenderer(stage);
const workspace = stage.parentElement;
workspace.tabIndex = -1;
const assetLoading = document.getElementById('assetLoading');
const assetLoadingPhase = document.getElementById('assetLoadingPhase');
const assetLoadingBar = document.getElementById('assetLoadingBar');
const assetLoadingCount = document.getElementById('assetLoadingCount');
const skipGPUButton = document.getElementById('btnSkipGPU');
const loadingControls = [document.getElementById('hud'), document.getElementById('panel')];
// 手机互动页的加载层由 CSS 隐藏，但 hidden 属性必须同步为 true，
// 否则帧循环和指针事件会把“后台准备纹理”误判成前台阻塞加载。
if (EMBED_PET) assetLoading.hidden = true;
const assetLoadStats = {done: 0, total: null, label: assetLoadingPhase.textContent, error: '', generationCount: 0, durationMs: 0, textureSource: ''};
let loadingReturnFocus = null;
let embedLastFrame = -Infinity;
let stageRect = null;
let stageViewBox = '';
const rendererParam = QS.get('renderer');
// Android fast path (explicit opt-in): expression atlases arrive in a local
// classic script next to this page; everything else still generates at runtime.
const prebuiltAtlasUrl = QS.get('gpuAtlas') === 'prebuilt'
  ? new URL('gpu-atlas-prebuilt.js', location.href).href : null;
// 嵌入手机互动页默认走低开销的原生 SVG；?renderer=gpu 仍可显式用于对照。
let requestedRenderer = rendererParam === 'gpu' || rendererParam === 'svg' ? rendererParam : (EMBEDDED ? 'svg' : 'auto');
let activeRenderer = 'svg';
let gpuRenderer = null;
let gpuExpression = null;
let gpuAssetsPromise = null;
let gpuSourceParts = null;
let gpuPreparation = null;
let gpuPreparedItems = null;
let gpuFailure = '';
// 手机互动页显式请求 GPU 时，先展示可交互的 SVG 首帧；纹理在 ready 后分批准备，
// 完成后再自动切换到 WebGL2，避免首屏被整套纹理生成长时间挡住。
const backgroundGPU = EMBED_PET && requestedRenderer === 'gpu';
let backgroundGPUStarted = false;
document.documentElement.dataset.meraRenderer = activeRenderer;

/**
 * 摄像机：世界坐标 1280×900，屏幕可以是任意比例。
 * 把角色包围盒按"contain"塞进画布，这样竖屏手机上角色也能占满屏幕，
 * 而不是缩成中间一条小横带。
 */
const cam = {s: 1, tx: 0, ty: 0, dpr: 1, cw: W, ch: H, availW: W};
// 手机互动页可把前爪向下拉：实测含回弹中重抓的最大形变会让前爪越过静止包围盒下沿
// 约 62~65 世界单位（横屏压力测试 64.5），叠加默认呼吸上限约 68.5；取景预留 70，
// 仅当底部空间不足时（常见为横屏）才缩小并上移取景。
const PET_BOTTOM_REACH = 70;

function fitCamera() {
  if (!scene) return;
  clearPawDrawFrames();
  if (pawSide) endContact(true);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // 舞台 SVG 可能由渲染器做 CSS 合成，输入坐标基准取无变换容器。
  const rect = stageRect = workspace.getBoundingClientRect();
  const cssW = rect.width || W;
  const cssH = rect.height || H;
  cam.dpr = dpr;
  cam.cw = Math.round(cssW * dpr);
  cam.ch = Math.round(cssH * dpr);
  stageViewBox = `0 0 ${cam.cw} ${cam.ch}`;
  if (gpuStage.width !== cam.cw) gpuStage.width = cam.cw;
  if (gpuStage.height !== cam.ch) gpuStage.height = cam.ch;

  // 角色包围盒（各部件 bounds 的并集）
  let x0 = 1e9;
  let y0 = 1e9;
  let x1 = -1e9;
  let y1 = -1e9;
  for (const it of scene.items) {
    // 工作道具只覆盖在角色上方，不参与头像构图包围盒。
    if (it.part.avatarProp) continue;
    const b = it.part.bounds;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  const bw = x1 - x0;
  const bh = y1 - y0;
  // 宽屏时右侧有面板，把可用宽度让出来，免得角色被压在面板下面；
  // 嵌入模式不显示面板（pet 的参数区由样式隐藏），使用完整舞台宽度。
  const panelEl = document.getElementById('panel');
  const wide = cssW > 720;
  const panelW = wide && !EMBED_PET && !panelEl.classList.contains('closed')
    ? (panelEl.offsetWidth + 12) * cam.cw / cssW
    : 0;

  const availW = cam.availW = cam.cw - panelW;
  // 头像嵌入由宿主裁成圆形。静态占位图把角色铺到直径的约 93%，这里用同样的方形取景，
  // 占位图切到 WebView 时大小保持一致（外接圆取景会把角色缩到约七成，出现明显缩小）。
  const fitW = EMBED_AVATAR ? cam.cw : availW;
  let s = Math.min(fitW / bw, cam.ch / bh) * (EMBED_AVATAR ? 0.93 : 0.94);
  let tx = (fitW - bw * s) / 2 - x0 * s;
  let ty = (cam.ch - bh * s) / 2 - y0 * s;
  if (EMBED_PET) {
    // 竖屏通常在这一步之后底部仍留有充足空间，画面与按原 Lab 取景的构图逐像素一致；
    // 只有真正放不下前爪最大下拉时才把前爪预留算进取景框（必要时缩小，且整体略上移）。
    const bottomRoom = (cam.ch - (ty + y1 * s)) / s;
    if (bottomRoom < PET_BOTTOM_REACH) {
      s = Math.min(fitW / bw, cam.ch / (bh + PET_BOTTOM_REACH)) * 0.94;
      tx = (fitW - bw * s) / 2 - x0 * s;
      ty = (cam.ch - (bh + PET_BOTTOM_REACH) * s) / 2 - y0 * s;
    }
  }
  cam.s = s;
  cam.tx = tx;
  cam.ty = ty;

  // 嵌入页面没有调参面板，忽略本地保存的查看缩放：
  // 头像固定按静态占位图的方形取景；pet 让整只角色按 contain 铺满 WebView。
  const zoom = EMBEDDED ? 1 : P.viewZoom;
  if (zoom !== 1) {
    const face = scene.items.find((it) => it.id === 'face')?.part.bounds;
    const eyes = scene.items.find((it) => it.id === 'eyes-open')?.part.bounds;
    const fx = face ? face.x + face.w * 0.5 : x0 + bw * 0.5;
    const fy = face && eyes ? (eyes.y + face.y + face.h) * 0.5 : y0 + bh * 0.5;
    const focusX = fx * s + cam.tx;
    const focusY = fy * s + cam.ty;
    const reframe = clamp(zoom - 1, 0, 1);
    const visibleH = !wide && panelEl.classList.contains('sheet')
      ? (panelEl.getBoundingClientRect().top - rect.top) * cam.ch / cssH
      : cam.ch;
    cam.s *= zoom;
    cam.tx += (1 - zoom) * fx * s + (availW * 0.5 - focusX) * reframe;
    cam.ty += (1 - zoom) * fy * s + (visibleH * 0.5 - focusY) * reframe;
  }

  // 窗口变化时把按住的真实触点重新投影，避免凭空产生一次划动。
  if (pointer.id !== null) {
    const p = toWorld({clientX: pointer.lastCX, clientY: pointer.lastCY}, rect);
    if (p) {
      pointer.x = pointer.px = p.x;
      pointer.y = pointer.py = p.y;
    }
  }
}

let scene = null;
let allParts = null;
let quality = 1; // 网格密度倍率：越小越精细也越慢
const reactions = new Reactions();
const tailDodge = new TailDodge();
const tailRub = new TailRub();
const pawReaction = new PawReaction();
const PAW_SPLIT_X = 364;
const PAW_REGRAB_MAX_AGE_MS = 100;
const PAW_REGRAB_RADIUS_CSS = 6;
const PAW_REGRAB_DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2], [-Math.SQRT1_2, Math.SQRT1_2], [-Math.SQRT1_2, -Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]];
// 最近两张已提交给渲染器的脚姿态；不保留任何会继续被物理修改的质点引用。
const pawDrawFrames = [{time: -Infinity}, {time: -Infinity}];
let nextPawDrawFrame = 0;
let tailItem = null;
let pawItem = null;
let pawHitBounds = null;
let pawSide = null; // 按下时锁定的原稿侧；不随指针越过中线而改变
let pawContact = false;
let pawStartSource = null;
let poutHold = 0;

function bindInteractionItems() {
  tailItem = scene.items.find(it => it.id === 'tail');
  pawItem = scene.items.find(it => it.id === 'limbs') ?? null;
  cachePawHitBounds();
}

function resetTail() {
  if (tailItem) tailDodge.clear(tailItem.mesh);
  tailDodge.reset();
  tailRub.reset();
  poutHold = 0;
}

/**
 * 性格状态机（每帧由 updateMood 更新）：
 *   fast     0..1   头上够快、够持续的抚摸 → 伸出脖子并闭眼
 *   eyes     0..1   闭眼程度（渲染时用来压扁睁眼 + 淡入闭眼）
 *   tail     0..1   躲闪姿态的目标强度，带动偏头和竖耳
 *   pout     0..1   连续追蹭尾巴后微恼的程度
 *   earL/R   -0.3..1.4 左右耳下压量（负值 = 竖起/警觉）
 * 面板参数 earFold / tailPet / fastPet 在应用时乘上去，方便单独关掉某一种反应。
 */
const mood = {
  fast: 0,
  fastClock: 0,
  fastHold: 0,
  fastAmt: 0,
  eyes: 0,
  tail: 0,
  tailAmt: 0,
  pout: 0,
  poutBlink: 0, // 0..1 为眼睛的闭合进度，1..2 为闭眼停顿
  poutFace: 0, // 口鼻与腮红的过渡进度
  poutEyes: false, // 当前睁眼时使用微恼眉眼
  earL: 0,
  earR: 0,
  speed: 0,
  cssSpeed: 0,
};

function resetMood() {
  mood.fast = 0;
  mood.fastClock = 0;
  mood.fastHold = 0;
  mood.fastAmt = 0;
  mood.eyes = 0;
  mood.tail = 0;
  mood.tailAmt = 0;
  mood.pout = 0;
  mood.poutBlink = 0;
  mood.poutFace = 0;
  mood.poutEyes = false;
  resetTail();
  mood.earL = 0;
  mood.earR = 0;
  mood.speed = 0;
  mood.cssSpeed = 0;
}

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

  // 摸头时头会靠向手；快速抚摸时反过来抬起/前伸，过渡带（脖子）被拉开。
  // 摸尾巴时头会稍稍偏过去看一眼——这也是“摸尾巴特化”的一部分。
  const onHead = pointer.active && pointer.press > 0.02 && HEAD_ZONES.has(pointer.zone);
  let tx = 0;
  let ty = 0;
  let trot = 0;
  const fast = clamp(mood.fastAmt, 0, 1.3);
  if (onHead) {
    const nx = clamp((pointer.x - cx) / (b.w * 0.5), -1, 1);
    tx = nx * (13 * pointer.press + 5 * Math.min(1, fast));
    ty = 7 * pointer.press * (1 - Math.min(1, fast)) - Math.min(30, 27 * fast);
    trot = nx * (0.055 * pointer.press + 0.012 * Math.min(1, fast));
  } else if (mood.tailAmt > 0.002 && tailDodge.lastContact) {
    const nx = clamp((tailDodge.lastContact.x - cx) / (b.w * 0.5), -1, 1);
    const amt = clamp(mood.tailAmt, 0, 1);
    tx = nx * 14 * amt;
    ty = -4 * amt;
    trot = nx * 0.055 * amt;
  }
  headPose.tx = tx;
  headPose.ty = ty;
  headPose.trot = trot;

  const k = 150 + 55 * Math.min(1, onHead ? fast : 0);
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

const followerDisp = {x: 0, y: 0};

function driveFollowers(item) {
  const mesh = item.mesh;
  const followBase = item.followWeight ?? P[item.followCfg] ?? 0.5;
  const lag = item.tipCfg ? P[item.tipCfg] ?? 0 : 0;

  for (const p of mesh.parts) {
    const d = sampleStencil(p.bodyStencil, followerDisp);
    const t = p.rootT ?? 0; // 0 根 1 尖
    const w = followBase * (1 - t * lag);
    p.tx = p.ox + d.x;
    p.ty = p.oy + d.y;
    p.tWeight = w;
  }
}

/**
 * 耳朵的姿态不是刚体旋转：
 *   - 仍然跟着身体移动（父级位移采样）
 *   - 再加上以耳根为轴的 fold 旋转（左耳逆时针、右耳顺时针），
 *     耳尖离轴最远，所以会明显地“垂下来”
 *   - 耳朵中间没有颜料，所以同一张网格可以直接分左右两半各自转。
 */
const EAR_SPLIT_X = 364;
function driveEars(item) {
  const mesh = item.mesh;
  const followBase = item.followWeight ?? P[item.followCfg] ?? 0.5;
  const lag = item.tipCfg ? P[item.tipCfg] ?? 0 : 0;
  const foldScale = P.earFold ?? 1;
  const foldL = clamp(mood.earL * foldScale, -0.5, 1.7);
  const foldR = clamp(mood.earR * foldScale, -0.5, 1.7);
  // 左耳负角 = 往左下方折，右耳正角 = 往右下方折。
  const angleL = -foldL * 0.36;
  const angleR = foldR * 0.36;
  const csL = Math.cos(angleL);
  const csR = Math.cos(angleR);
  const snL = Math.sin(angleL);
  const snR = Math.sin(angleR);

  for (const p of mesh.parts) {
    const left = p.ox < EAR_SPLIT_X;
    const fold = left ? foldL : foldR;
    const pivotX = left ? 304 : 424;
    const cs = left ? csL : csR;
    const sn = left ? snL : snR;
    const dx = p.ox - pivotX;
    const dy = p.oy - 344;
    const amount = Math.max(0, fold); // 负折（尾巴模式下竖耳）不额外挪位置
    const fx = pivotX + dx * cs - dy * sn + (left ? -5 : 5) * amount;
    const fy = 344 + dx * sn + dy * cs + 9 * amount;

    const d = sampleStencil(p.bodyStencil, followerDisp);
    p.tx = fx + d.x;
    p.ty = fy + d.y;
    const t = p.rootT ?? 0;
    p.tWeight = Math.min(0.92, followBase * (1 - t * lag) + 0.28 * Math.abs(fold));
  }
}

/* ------------------------------------------------------------------ */
/* 命中检测：手指现在摸在哪个部位上？                                    */
/* ------------------------------------------------------------------ */

/** 从低分辨率 alpha 掩码采样：只判断手指中心落在哪块颜料上 */
function partAlphaAt(part, x, y) {
  const h = part.hit;
  if (!h) return 0;
  const b = part.bounds;
  const fx = ((x - b.x) / b.w) * (h.w - 1);
  const fy = ((y - b.y) / b.h) * (h.h - 1);
  if (fx < 0 || fy < 0 || fx > h.w - 1 || fy > h.h - 1) return 0;
  return h.data[Math.round(fy) * h.w + Math.round(fx)];
}

const EXPRESSION_PARTS = new Set(['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed']);

/** 回查网格三角形；返回原稿 X，既能检测透明度，也能锁定变形前的左右脚。 */
function warpedRestX(it, x, y, paw = false, positions = null) {
  const {parts, triangles} = it.mesh;
  for (const {a, b, c} of triangles) {
    const p = parts[a];
    const q = parts[b];
    const r = parts[c];
    const px = positions ? positions[a * 2] : p.x;
    const py = positions ? positions[a * 2 + 1] : p.y;
    const qx = positions ? positions[b * 2] : q.x;
    const qy = positions ? positions[b * 2 + 1] : q.y;
    const rx0 = positions ? positions[c * 2] : r.x;
    const ry0 = positions ? positions[c * 2 + 1] : r.y;
    if (x < Math.min(px, qx, rx0) || x > Math.max(px, qx, rx0) ||
        y < Math.min(py, qy, ry0) || y > Math.max(py, qy, ry0)) continue;
    const ux = qx - px, uy = qy - py;
    const vx = rx0 - px, vy = ry0 - py;
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-6) continue;
    const s = ((x - px) * vy - (y - py) * vx) / det;
    const t = (ux * (y - py) - uy * (x - px)) / det;
    if (s < -1e-6 || t < -1e-6 || s + t > 1.000001) continue;
    const rx = p.ox + s * (q.ox - p.ox) + t * (r.ox - p.ox);
    const ry = p.oy + s * (q.oy - p.oy) + t * (r.oy - p.oy);
    if (partAlphaAt(it.part, rx, ry) > 24 && (!paw || insidePawArt(rx, ry))) return rx;
  }
  return null;
}

// limbs.svg 的 pawLeft：实心底形、毛口及三趾。alpha 掩码还含脚下柔影，
// 因此必须与这三类实心轮廓相交，而不能把整个含影图层当命中区。
function flattenPawOutline(start, segments) {
  const points = [start];
  let [x, y] = start;
  for (const segment of segments) {
    const [cx, cy, ax, ay, bx, by] = segment;
    if (segment.length === 2) points.push(segment);
    else for (let i = 1; i <= 8; i++) {
      const t = i / 8, s = 1 - t;
      points.push(segment.length === 4
        ? [s * s * x + 2 * s * t * cx + t * t * ax, s * s * y + 2 * s * t * cy + t * t * ay]
        : [s ** 3 * x + 3 * s * s * t * cx + 3 * s * t * t * ax + t ** 3 * bx,
          s ** 3 * y + 3 * s * s * t * cy + 3 * s * t * t * ay + t ** 3 * by]);
    }
    x = segment[segment.length - 2];
    y = segment[segment.length - 1];
  }
  return points;
}

const PAW_BASE = flattenPawOutline([-55, -16], [
  [-60, -59, -23, -72], [13, -88, 41, -60], [56, -49, 54, -25],
  [78, -7, 61, 28, 28, 24], [10, 40, -15, 29], [-46, 37, -77, 13, -55, -16],
]);
const PAW_CUFF = flattenPawOutline([-53, -20], [
  [-53, -45, -44, -59], [-26, -82, 7, -76], [47, -72, 53, -46], [61, -24],
  [53, -24, 46, -30], [46, -20, 53, -16], [36, -15, 29, -25], [28, -17, 35, -11],
  [17, -9, 8, -21], [6, -12, 9, -8], [-8, -8, -19, -21], [-19, -15, -25, -13],
  [-38, -14, -41, -26], [-45, -21, -53, -20],
]);
const PAW_TOES = [[-37, 2, -17, 26], [38, 0, 12, 27], [0, 5, -2, 29]].map(([x, y, angle, rx]) => {
  const radians = angle * Math.PI / 180;
  return {x, y, rx, cos: Math.cos(radians), sin: Math.sin(radians)};
});
const PAW_ANGLE = 5 * Math.PI / 180;
const PAW_COS = Math.cos(PAW_ANGLE), PAW_SIN = Math.sin(PAW_ANGLE);

function pointInPawOutline(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j], [bx, by] = points[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function insidePawArt(x, y) {
  const dx = (Math.min(x, PAW_SPLIT_X * 2 - x) - PAW_SPLIT_X) / 1.042 + 90;
  const dy = (y - 789) / 1.048 + 30;
  // 反解 pawLeft 的 -5°；右脚先镜像到左脚的作者坐标。
  const u = PAW_COS * dx - PAW_SIN * dy;
  const v = PAW_SIN * dx + PAW_COS * dy;
  if (Math.abs(u) > 69 || v < -80 || v > 33) return false;
  if (pointInPawOutline(u, v, PAW_BASE) || (v < 0 && pointInPawOutline(u, v, PAW_CUFF))) return true;
  if (v < -28) return false;
  for (const {x, y, rx, cos, sin} of PAW_TOES) {
    const px = u - x, py = v - y;
    if (((cos * px + sin * py) / rx) ** 2 + ((cos * py - sin * px - 1) / 26) ** 2 <= 1) return true;
  }
  return false;
}

function cachePawHitBounds() {
  if (!pawItem) return;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const {x, y} of pawItem.mesh.parts) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  pawHitBounds = {minX, minY, maxX, maxY};
}

/** 从上到下找最上层、在触点处真的有颜料的部件。脚交互另取原稿侧别。 */
function hitTestAt(x, y, aboveTail = false, pawHit = null) {
  if (!scene) return null;
  if (pawHit && (!pawItem || !isVisible(pawItem) || (!DEBUG.static && pawHitBounds &&
      (x < pawHitBounds.minX || x > pawHitBounds.maxX || y < pawHitBounds.minY || y > pawHitBounds.maxY)))) return null;
  let eyeFx;
  let expressionAlpha;
  let expressionMood;
  let atlasArgs;
  for (let i = scene.items.length - 1; i >= 0; i--) {
    const it = scene.items[i];
    if (aboveTail && it.id === 'tail') break;
    if (!isVisible(it) || !it.part?.hit || it.id === 'shadow') continue;
    if (it.id === 'limbs') {
      if (!DEBUG.static && pawHitBounds &&
          (x < pawHitBounds.minX || x > pawHitBounds.maxX || y < pawHitBounds.minY || y > pawHitBounds.maxY)) continue;
      const rx = it.mesh && !DEBUG.static ? warpedRestX(it, x, y, true)
        : partAlphaAt(it.part, x, y) > 24 && insidePawArt(x, y) ? x : null;
      if (rx !== null) {
        if (pawHit) pawHit.side = rx < PAW_SPLIT_X ? 'left' : 'right';
        return it;
      }
      if (pawHit) return null;
      continue;
    }
    if (it.id === 'tail' && it.mesh && !DEBUG.static) {
      if (warpedRestX(it, x, y) !== null) return it;
      continue;
    }
    let rx = x;
    let ry = y;
    if (EXPRESSION_PARTS.has(it.id)) {
      if (!eyeFx) {
        expressionMood = renderMood();
        eyeFx = eyeRenderState(expressionMood);
        if (activeRenderer === 'gpu' && gpuExpression) {
          atlasArgs = {items: scene.items, only: DEBUG.only, forceStatic: DEBUG.static, mood: expressionMood, P};
        }
      }
      const affine = atlasArgs && gpuExpression.affineForHit(it, atlasArgs);
      const alpha = atlasArgs && !affine
        ? (expressionAlpha ??= gpuExpressionAlpha(scene.items, eyeFx.alpha, expressionMood))
        : eyeFx.alpha;
      if (alpha[it.id] <= 0.003) continue;
      if (affine) {
        // 图集已烘焙闭眼和下落，反解与渲染相同的头部仿射即可。
        const [a, b, c, d, tx, ty] = affine;
        const det = a * d - b * c;
        if (Math.abs(det) > 1e-6) {
          rx = (d * (x - tx) - c * (y - ty)) / det;
          ry = (a * (y - ty) - b * (x - tx)) / det;
          if (partAlphaAt(it.part, rx, ry) > 24) return it;
          continue;
        }
      }
      const sq = eyeFx.squash[it.id];
      if (sq) ry = sq.y + (y - sq.y) / sq.s;
    }
    if (it.dynamic && it.mesh && !DEBUG.static) {
      const hitY = ry;
      for (let k = 0; k < 2; k++) {
        const d = sampleDisp(it.mesh, rx, ry);
        rx = x - d.x;
        ry = hitY - d.y;
      }
    }
    if (partAlphaAt(it.part, rx, ry) > 24) return it;
  }
  return null;
}

/** 给命中部件分配语义区域 */
function zoneForHit(it, x, y) {
  if (!it) return 'none';
  switch (it.id) {
    case 'tail':
      return 'tail';
    case 'ears':
      return x < EAR_SPLIT_X ? 'ear-left' : 'ear-right';
    case 'ahoge':
    case 'hair-wings':
    case 'hair-locks':
    case 'face':
    case 'face-pout':
    case 'eyes-open':
    case 'eyes-pout':
    case 'eyes-closed':
      return 'head';
    case 'limbs':
      return 'paw';
    case 'chest-ruff':
    case 'haunches':
      return 'body';
    case 'body': {
      const b = scene.body.part.bounds;
      return y < b.y + b.h * 0.60 ? 'head' : 'body';
    }
    default:
      return 'none';
  }
}

/**
 * 指针中心没压到像素时，用 18px 外的一圈补一下：
 * 快速抚摸时手很容易从发丝/耳尖的边缘擦过去，不该因此断触。
 * 不在背景里到处扩散，所以不会把尾巴/身体误判成对方。
 */
function findZoneAt(x, y) {
  const direct = zoneForHit(hitTestAt(x, y), x, y);
  if (direct !== 'none') return direct;
  const r = 18;
  for (const [ox, oy] of [[0, r], [0, -r], [r, 0], [-r, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) {
    const z = zoneForHit(hitTestAt(x + ox, y + oy), x + ox, y + oy);
    if (z !== 'none') return z;
  }
  return 'none';
}

function pawSideAt(x, y) {
  const hit = {};
  hitTestAt(x, y, false, hit);
  return hit.side ?? null;
}

function clearPawDrawFrames() {
  for (const frame of pawDrawFrames) frame.time = -Infinity;
}

function rememberPawDraw(now, pivot) {
  if (DEBUG.static || !pawItem || !isVisible(pawItem) || !pawReaction.side || pawReaction.phase === 'idle') {
    clearPawDrawFrames();
    return;
  }
  const {parts} = pawItem.mesh;
  const frame = pawDrawFrames[nextPawDrawFrame];
  nextPawDrawFrame ^= 1;
  if (frame.positions?.length !== parts.length * 2) frame.positions = new Float64Array(parts.length * 2);
  for (let i = 0; i < parts.length; i++) {
    frame.positions[i * 2] = parts[i].x;
    frame.positions[i * 2 + 1] = parts[i].y;
  }
  frame.time = now;
  frame.mesh = pawItem.mesh;
  frame.side = pawReaction.side;
  frame.scale = breathScale;
  frame.px = pivot.x;
  frame.py = pivot.y;
  Object.assign(frame, pawHitBounds);
}

/** 只供按下重抓。当前命中永远优先，移动和抚摸不读旧轮廓。 */
function pawDownHit(x, y, now) {
  const hit = {};
  const current = hitTestAt(x, y, false, hit);
  if (hit.side) return {side: hit.side, source: 'current'};
  if (current || DEBUG.static || !pawItem || !isVisible(pawItem) || pawReaction.phase !== 'rebound') return null;
  // 爪专用查询可能在 limbs 提前退出；容错前还须查下面的身体和尾巴。
  if (hitTestAt(x, y)) return null;
  const side = pawReaction.side;
  if (!side) return null;
  for (const frame of [pawDrawFrames[nextPawDrawFrame ^ 1], pawDrawFrames[nextPawDrawFrame]]) {
    if (frame.mesh !== pawItem.mesh || frame.side !== side || now < frame.time || now - frame.time > PAW_REGRAB_MAX_AGE_MS) continue;
    const scale = breathScale / frame.scale;
    const fx = frame.px + (x - frame.px) * scale;
    const fy = frame.py + (y - frame.py) * scale;
    if (fx < frame.minX || fx > frame.maxX || fy < frame.minY || fy > frame.maxY) continue;
    const rx = warpedRestX(pawItem, fx, fy, true, frame.positions);
    if (rx !== null && (rx < PAW_SPLIT_X ? 'left' : 'right') === side) return {side, source: 'recent-frame'};
  }
  // 只补当前脚掌轮廓旁很窄的一圈。不能把脚影、根部或双脚中缝变成热区。
  const radius = PAW_REGRAB_RADIUS_CSS * pawWorldPerCss();
  if ((side === 'left' ? x >= PAW_SPLIT_X - radius : x <= PAW_SPLIT_X + radius) ||
      (pawHitBounds && (x < pawHitBounds.minX - radius || x > pawHitBounds.maxX + radius ||
        y < pawHitBounds.minY - radius || y > pawHitBounds.maxY + radius)) ||
      warpedRestX(pawItem, x, y) !== null) return null;
  let inner = false, outer = false;
  for (const [dx, dy] of PAW_REGRAB_DIRECTIONS) {
    for (const distance of [radius / 2, radius]) {
      const near = pawSideAt(x + dx * distance, y + dy * distance);
      if (near && near !== side) return null;
      if (near && distance < radius) inner = true;
      if (near && distance === radius) outer = true;
    }
  }
  return inner && outer ? {side, source: 'near-current'} : null;
}

function updatePointerZone() {
  if (pawSide) {
    // 抓住某只脚后，路过头、尾、另一只脚都不转交这根手指。
    pointer.zone = 'paw';
    return;
  }
  if (!scene || !pointer.active) {
    pointer.zone = 'none';
    return;
  }
  // 只用当前真实命中的部位：指针语义区域仍反映当前实际命中。
  // 18px 的半径补偿已经能兜住快速划过发丝边缘的字形缝隙。
  pointer.zone = findZoneAt(pointer.x, pointer.y);
}

function updatePointerMotion(dt) {
  const raw = pointer.active
    ? Math.hypot(pointer.x - pointer.px, pointer.y - pointer.py) / Math.max(dt, 1 / 240)
    : 0;
  const capped = Math.min(raw, 6000);
  // 世界单位速度给物理/反应用；再换算成屏幕 CSS 像素/秒给“快速抚摸”判定。
  // 手机上的镜头更小，若直接拿世界速度判会过于容易触发；按屏幕速度才跨设备一致。
  const frameCss = Math.min(raw * cam.s / cam.dpr, 6000);
  // 帧间位移在 20fps 的无头环境/掉帧时会漏掉快速滑动；优先用 pointermove 事件速度。
  // 停止移动后 300ms 内衰减到 0：手机触控事件经常被合批/延迟，窗口太短会误把快摸当成停手。
  const idle = pointer.lastEventT ? Math.max(0, performance.now() - pointer.lastEventT) : 1e9;
  const eventCss = pointer.active && idle < 300 ? pointer.eventSpeed * (1 - idle / 300) : 0;
  const cssRaw = Math.min(Math.max(frameCss, eventCss), 6000);
  // 轻微的平滑，避免一帧的 pointermove 抖动误触发“快速抚摸”。
  const k = Math.min(1, dt * 20);
  mood.speed += (capped - mood.speed) * k;
  mood.cssSpeed += (cssRaw - mood.cssSpeed) * k;
  pointer.speed = mood.speed;
  pointer.cssSpeed = mood.cssSpeed;
}

const HEAD_ZONES = new Set(['head', 'ear-left', 'ear-right']);

/**
 * 每帧更新性格状态机。
 *  - 快速抚摸：在头/耳上以 > 500px/s 持续 ~0.1s，保持 0.5s 的“快摸惯性”，
 *    这样不会在每一笔之间眨回睁眼；停下后 0.5s 再慢慢松开。
 *  - 摸尾巴：接触后躲开，短暂失去接触仍保持躲闪。
 *  - 耳朵：头的每个区域都会让两耳往下；单独摸某只耳朵则该侧更多；
 *    摸尾巴时耳朵反而微微竖起（负 fold）。
 */
function updateMood(dt, expressionDt) {
  const zone = pointer.zone;
  const onHead = pointer.active && HEAD_ZONES.has(zone);
  const sp = mood.speed;
  const fastSp = mood.cssSpeed;
  const fastSpeed = 500; // 屏幕 CSS 像素/秒

  if (onHead) {
    if (fastSp > fastSpeed) {
      mood.fastClock += dt;
      if (mood.fastClock >= 0.1) mood.fastHold = 0.5;
    } else {
      mood.fastClock = Math.max(0, mood.fastClock - dt * 3);
    }
    mood.fastHold = Math.max(0, mood.fastHold - dt);
  } else {
    mood.fastClock = 0;
    mood.fastHold = Math.max(0, mood.fastHold - dt * 1.8);
  }
  const fastTarget = onHead && (fastSp > fastSpeed || mood.fastHold > 0) ? 1 : 0;
  mood.fast += (fastTarget - mood.fast) * Math.min(1, dt * (fastTarget > mood.fast ? 9 : 4));
  mood.fast = clamp(mood.fast, 0, 1);
  mood.fastAmt = mood.fast * (P.fastPet ?? 1);

  // 低帧率下按实际经过的时间推进表情，物理步长仍独立限幅。
  const eyeTarget = (P.fastPet ?? 0) > 0 ? smooth((mood.fast - 0.12) / 0.7) : 0;
  mood.eyes += (eyeTarget - mood.eyes) * Math.min(1, expressionDt * (eyeTarget > mood.eyes ? 16 : 9));
  mood.eyes = clamp(mood.eyes, 0, 1);

  const tailScale = clamp(P.tailPet ?? 1, 0, 1.5);
  // 在 clear 移除上一帧躲避形变以前，按画面上的尾巴位置跟踪手指。
  const tailVisible = tailItem && isVisible(tailItem);
  const contact = tailScale > 0 && tailVisible && pointer.active && zone === 'tail';
  const tailPointer = pawSide ? {...pointer, active: false} : pointer;
  const alert = tailItem ? tailDodge.track(tailItem, tailPointer, dt, tailViewport(),
    tailVisible ? tailScale : 0, contact, tailContactAt, tailOccludedAt) : 0;
  mood.tail += (alert - mood.tail) * (1 - Math.exp(-dt * (alert > mood.tail ? 15 : 7)));
  mood.tailAmt = mood.tail * tailScale;
  // 表情时钟可以多走几小步，避免掉帧延长眨眼和恢复的时间。
  const expressionSteps = Math.max(1, Math.ceil(expressionDt / Math.max(dt, 1 / 60)));
  for (let i = 0; i < expressionSteps; i++) updatePout(expressionDt / expressionSteps, tailScale);

  const speedFrac = clamp(sp / 800, 0, 1);
  let earL = 0;
  let earR = 0;
  if (pointer.active && pointer.press > 0.02) {
    if (zone === 'ear-left') {
      earL = 0.95 * pointer.press + 0.15 * speedFrac;
      earR = 0.30 * pointer.press;
    } else if (zone === 'ear-right') {
      earR = 0.95 * pointer.press + 0.15 * speedFrac;
      earL = 0.30 * pointer.press;
    } else if (zone === 'head') {
      earL = earR = 0.70 * pointer.press + 0.18 * speedFrac + 0.15 * smooth(mood.fast);
    }
  }
  if (!onHead) earL = earR = -0.16 * clamp(mood.tailAmt, 0, 1);
  earL = clamp(earL, -0.3, 1.4);
  earR = clamp(earR, -0.3, 1.4);
  const earRate = dt * (Math.abs(earL) + Math.abs(earR) > Math.abs(mood.earL) + Math.abs(mood.earR) ? 10 : 5);
  mood.earL += (earL - mood.earL) * Math.min(1, earRate);
  mood.earR += (earR - mood.earR) * Math.min(1, earRate);
}

function updatePout(dt, tailScale) {
  const poutActive = tailScale > 0 && poutHold > 0;
  const poutDecay = tailScale > 0 ? Math.max(0, dt - poutHold) : dt;
  poutHold = tailScale > 0 ? Math.max(0, poutHold - dt) : 0;
  mood.pout = tailScale > 0
    ? clamp(mood.pout + (poutActive ? (dt - poutDecay) / 0.24 : 0) - poutDecay / 1.2, 0, 1)
    : 0;

  // 尾巴反复触发时只续保持。回程的眨眼排在恢复末段，约在最后一次触发后 2 秒睁完。
  const poutEyes = poutActive || (mood.poutEyes && mood.pout > 0.29);
  const blink = mood.poutBlink;
  if (blink >= 1) {
    // 1 到 2 是闭眼停顿。重触若赶在这段，沿用同一次闭眼换回微恼。
    mood.poutEyes = poutEyes;
    const hold = blink + dt / 0.045;
    // 1 以下继续睁眼，0.999 处理刚好用完停顿的一帧。
    mood.poutBlink = hold < 2 ? hold : clamp(1 - (hold - 2) * 0.045 / (poutEyes ? 0.14 : 0.17), 0, 0.999);
  } else if (poutEyes !== mood.poutEyes) {
    const closeTime = poutEyes ? 0.12 : 0.14;
    const close = blink + dt / closeTime;
    if (close >= 1 || mood.eyes >= 0.74) {
      // 快速摸头已闭眼时直接利用现有闭眼，避免再眨一次。
      mood.poutEyes = poutEyes;
      mood.poutBlink = 1 + Math.max(0, close - 1) * closeTime / 0.045;
    } else {
      mood.poutBlink = close;
    }
  } else {
    mood.poutBlink = Math.max(0, blink - dt / (poutEyes ? 0.14 : 0.17));
  }
  const faceTarget = Number(mood.poutEyes);
  const faceStep = dt / 0.09;
  mood.poutFace += clamp(faceTarget - mood.poutFace, -faceStep, faceStep);

}

/* ------------------------------------------------------------------ */
/* 输入                                                                */
/* ------------------------------------------------------------------ */

function toWorld(e, rect = stageRect) {
  if (!scene || !rect?.width || !rect.height) return;
  // 取整后的 viewBox 可能与 CSS 尺寸的 DPR 倍略有出入，按实际比例反算。
  const px = (e.clientX - rect.left) * cam.cw / rect.width;
  const py = (e.clientY - rect.top) * cam.ch / rect.height;
  const pv = breathPivot();
  return {
    x: pv.x + ((px - cam.tx) / cam.s - pv.x) / breathScale,
    y: pv.y + ((py - cam.ty) / cam.s - pv.y) / breathScale,
  };
}

function tailViewport() {
  const pv = breathPivot();
  const s = cam.s * breathScale;
  const tx = cam.tx + cam.s * pv.x * (1 - breathScale);
  const ty = cam.ty + cam.s * pv.y * (1 - breathScale);
  return {
    worldPerCss: cam.dpr / s,
    left: -tx / s + 8, right: (cam.availW - tx) / s - 8,
    top: -ty / s + 8, bottom: (cam.ch - ty) / s - 8,
  };
}

function sampleTailRub(x, y, t, contact) {
  if ((P.tailPet ?? 1) <= 0 || !tailItem || !isVisible(tailItem)) return;
  if (tailRub.sample(x, y, t, contact)) poutHold = 0.8;
}

function tailOccludedAt(x, y) {
  return !!hitTestAt(x, y, true);
}

function tailContactAt(x, y) {
  return hitTestAt(x, y)?.id === 'tail';
}

let newContact = false;

function pawWorldPerCss() {
  return cam.cw / ((stageRect?.width || W) * cam.s * breathScale);
}

function beginContact(w, cx, cy, time) {
  newContact = true;
  tailRub.reset();
  const hit = pawDownHit(w.x, w.y, performance.now());
  const started = hit && pawReaction.begin({x: w.x, y: w.y, cx, cy, side: hit.side, worldPerCss: pawWorldPerCss()});
  pawSide = started ? hit.side : null;
  pawStartSource = started ? hit.source : null;
  pawContact = pawStartSource === 'current';
  if (!pawSide) sampleTailRub(cx, cy, time, tailContactAt(w.x, w.y));
  pointer.x = pointer.px = w.x;
  pointer.y = pointer.py = w.y;
  pointer.active = true;
  pointer.dragging = true;
  pointer.targetPress = 1;
  pointer.speed = 0;
  pointer.eventSpeed = 0;
  pointer.lastEventT = 0;
  pointer.lastMoveT = performance.now();
  pointer.lastCX = cx;
  pointer.lastCY = cy;
  pointer.zone = pawSide ? 'paw' : 'none';
}

function movePaw(w, cx, cy) {
  pawContact = pawSideAt(w.x, w.y) === pawSide;
  pawReaction.move({x: w.x, y: w.y, cx, cy, worldPerCss: pawWorldPerCss(), onPaw: pawContact});
}

function onDown(e) {
  if (!assetLoading.hidden || pointer.id !== null || e.button !== 0 ||
      (e.target !== workspace && !stage.contains(e.target))) return;
  const w = toWorld(e);
  if (!w) return;
  pointer.id = e.pointerId;
  try { workspace.setPointerCapture?.(e.pointerId); } catch {}
  beginContact(w, e.clientX, e.clientY, e.timeStamp / 1000);
  state.autoPet = false;
  toggleState.btnAuto = false;
  syncToggles();
  document.getElementById('hint')?.classList.add('gone');
}

function onMove(e) {
  if (!assetLoading.hidden) return;
  if (pointer.id !== null && e.pointerId !== pointer.id) return;
  if (pointer.id === null && e.target !== workspace && !stage.contains(e.target)) return;
  const w = toWorld(e);
  if (!w) return;
  const now = performance.now();
  if (pointer.active) {
    if (pawSide || ((P.tailPet ?? 1) > 0 && tailItem && isVisible(tailItem))) {
      const samples = e.getCoalescedEvents?.();
      for (const sample of samples?.length ? samples : [e]) {
        const point = sample === e ? w : toWorld(sample);
        if (pawSide) movePaw(point, sample.clientX, sample.clientY);
        else sampleTailRub(sample.clientX, sample.clientY, sample.timeStamp / 1000, tailContactAt(point.x, point.y));
      }
    }
    pointer.px = pointer.x;
    pointer.py = pointer.y;
    // 直接用移动事件之间的时间估速度：rAF 掉帧时也不容易漏掉“快速摸”。
    if (pointer.lastMoveT > 0) {
      const dts = (now - pointer.lastMoveT) / 1000;
      if (dts > 0.0005) {
        const inst = Math.hypot(e.clientX - pointer.lastCX, e.clientY - pointer.lastCY) / dts;
        pointer.eventSpeed = pointer.eventSpeed * 0.35 + inst * 0.65;
        pointer.lastEventT = now;
      }
    }
  }
  pointer.lastMoveT = now;
  pointer.lastCX = e.clientX;
  pointer.lastCY = e.clientY;
  pointer.x = w.x;
  pointer.y = w.y;
}

function endContact(cancel = false) {
  const id = pointer.id;
  pointer.id = null;
  tailRub.reset();
  if (cancel) {
    pawReaction.reset();
    clearPawDrawFrames();
    cachePawHitBounds();
    pointer.press = pointer.vx = pointer.vy = pointer.cssSpeed = 0;
    mood.speed = mood.cssSpeed = 0;
  } else if (pawSide) {
    pawReaction.release();
  }
  pawSide = null;
  pawContact = false;
  pawStartSource = null;
  newContact = false;
  pointer.active = false;
  pointer.dragging = false;
  pointer.targetPress = 0;
  pointer.zone = 'none';
  pointer.speed = 0;
  pointer.eventSpeed = 0;
  pointer.lastEventT = 0;
  pointer.lastMoveT = 0;
  if (id !== null) {
    try { workspace.releasePointerCapture?.(id); } catch {}
  }
}

function onUp(e) {
  if (e.pointerId === pointer.id) endContact();
}

function onCancel(e) {
  if (e.pointerId === pointer.id) endContact(true);
}

function interruptInteraction() {
  state.autoPet = toggleState.btnAuto = false;
  endContact(true);
  syncToggles();
}

workspace.addEventListener('pointerdown', onDown);
workspace.addEventListener('pointermove', onMove);
workspace.addEventListener('lostpointercapture', onCancel);
workspace.addEventListener('contextmenu', (e) => {
  if (e.target === workspace || stage.contains(e.target)) e.preventDefault();
});
window.addEventListener('pointerup', onUp);
window.addEventListener('pointercancel', onCancel);
window.addEventListener('blur', interruptInteraction);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (EMBED_PET) suspendFrames();
    else interruptInteraction();
  } else {
    resumeFrames();
  }
});
window.addEventListener('pagehide', () => suspendFrames());
window.addEventListener('pageshow', () => resumeFrames());

/* ------------------------------------------------------------------ */
/* 主循环                                                              */
/* ------------------------------------------------------------------ */

let lastFrameTime = null;
let fpsStart = null;
let fpsN = 0;
const SAMPLE_MS = 5000;
let fpsSample = null;

function stopFrameSample(message) {
  if (!fpsSample) return;
  fpsSample = null;
  fpsSampleButton.textContent = '再测 5 秒';
  fpsSampleButton.removeAttribute('aria-disabled');
  fpsSampleResult.textContent = message;
}

function collectFrameSample(now, simulateMs, renderMs) {
  const sample = fpsSample;
  if (!sample) return;
  if (sample.start === null) sample.start = sample.last = now;
  const interval = now - sample.last;
  sample.last = now;
  if (interval > 0) {
    sample.intervals.push(interval);
    sample.simulateMs += sample.lastSimulateMs;
    sample.renderMs += sample.lastRenderMs;
    if (interval > 25) sample.slowFrames++;
  }
  // 该帧的 JS 开销计入随后的 rAF 间隔。
  sample.lastSimulateMs = simulateMs;
  sample.lastRenderMs = renderMs;
  const elapsed = now - sample.start;
  if (elapsed < SAMPLE_MS) return;

  const intervals = sample.intervals.sort((a, b) => a - b);
  const count = intervals.length;
  const fps = count * 1000 / elapsed;
  const p95 = intervals[Math.ceil(count * 0.95) - 1];
  stopFrameSample(`${rendererName(activeRenderer)} · rAF ${fps.toFixed(1)} FPS · P95 ${p95.toFixed(1)} ms · >25 ms ${sample.slowFrames} 帧` +
    ` · JS 均值 模拟 ${(sample.simulateMs / count).toFixed(2)} / 渲染 ${(sample.renderMs / count).toFixed(2)} ms`);
}

let frameRaf = 0;
let pageSuspended = false;
let appStarted = false;

function scheduleFrame() {
  if (frameRaf || pageSuspended) return;
  frameRaf = requestAnimationFrame(frame);
}

function suspendFrames() {
  // 页面进后台/被宿主暂停时停止重绘并放开接触；可见或 pageshow 后从当前姿态继续。
  if (!EMBED_PET || pageSuspended) return;
  pageSuspended = true;
  if (frameRaf) {
    cancelAnimationFrame(frameRaf);
    frameRaf = 0;
  }
  lastFrameTime = fpsStart = null;
  fpsN = 0;
  interruptInteraction();
}

function resumeFrames() {
  if (!EMBED_PET || document.hidden) return;
  pageSuspended = false;
  lastFrameTime = fpsStart = null;
  fpsN = 0;
  // pageshow 会在首次加载完成前触发；等 boot 完成第一次渲染后再允许起帧。
  if (appStarted) scheduleFrame();
}

function frame(now) {
  frameRaf = 0;
  if (pageSuspended || (EMBED_PET && document.hidden)) return;
  // 头像只占屏幕很小一块：30 Hz 足以保留呼吸和表情，减少常驻绘制开销。
  if (EMBED_AVATAR && now - embedLastFrame < 1000 / 30) {
    scheduleFrame();
    return;
  }
  embedLastFrame = now;
  if (!assetLoading.hidden) {
    lastFrameTime = fpsStart = null;
    fpsN = 0;
    scheduleFrame();
    return;
  }
  // 帧间真实时间用于 rAF 统计，物理仍限制步长以保护 PBD。
  const elapsed = lastFrameTime === null ? 0 : Math.max(0, (now - lastFrameTime) / 1000);
  lastFrameTime = now;
  const dt = Math.min(elapsed, 0.05);

  let simulateMs = 0;
  if (!state.frozen && dt > 0) {
    state.t += dt;
    updateBreath();
    if (state.autoPet) driveAutoPet();
    const simulateStart = fpsSample ? performance.now() : 0;
    simulate(dt, Math.min(elapsed, 0.25));
    if (fpsSample) simulateMs = performance.now() - simulateStart;
  }
  render(now);
  if (fpsSample) collectFrameSample(now, simulateMs, updateMs);

  if (fpsStart === null) {
    fpsStart = now;
  } else {
    fpsN++;
    if (now - fpsStart >= 500) {
      state.fps = Math.round(fpsN * 1000 / (now - fpsStart));
      fpsStart = now;
      fpsN = 0;
      updateHud();
    }
  }

  scheduleFrame();
}

// 延续原有触摸半径手感，按舞台宽度做尺寸补偿。
function worldPerCss() {
  return W * cam.dpr / cam.cw;
}

/**
 * 手指在世界坐标里的半径。
 * 按屏幕像素定义更符合"手指是固定大小"这件事；但桌面端画布很大时会显得像针尖，
 * 所以给一个下限，保证任何屏尺寸下都能摸出一块明显的凹。
 */
function fingerRadius() {
  return Math.max(68, P.radius * worldPerCss()) * (0.75 + 0.25 * pointer.press);
}

/** 推进物理；表情默认与固定步长探针同步。 */
function simulate(dt, expressionDt = dt) {
  if (!assetLoading.hidden) return;
  const sub = Math.max(1, Math.round(P.substeps));
  const h = dt / sub;

  // 按压平滑：手指按下有一点点缓冲，松手回弹也一样
  pointer.press += (pointer.targetPress - pointer.press) * Math.min(1, dt * 14);

  if (!scene) return;

  if (pawSide && pointer.id !== null) {
    // 呼吸或相机移动时，仍从当前真实触点反投影，不把场景移动当成手势。
    const w = toWorld({clientX: pointer.lastCX, clientY: pointer.lastCY});
    if (w) {
      pointer.x = w.x;
      pointer.y = w.y;
    }
  }
  updatePointerMotion(dt);
  updatePointerZone();
  if (pawSide) pawContact = pawSideAt(pointer.x, pointer.y) === pawSide;
  if (pawItem) pawReaction.update(expressionDt, {onPaw: pawContact});
  updateMood(dt, expressionDt);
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

  if (tailItem) tailDodge.clear(tailItem.mesh);
  if (pawItem) pawReaction.clear(pawItem.mesh);
  const rubPointer = (P.tailPet ?? 1) > 0 && (pointer.zone === 'tail' || tailDodge.amount > 0.03);
  for (let s = 0; s < sub; s++) {
    pointer.vx = vx;
    pointer.vy = vy;

    const bodyItem = scene.body;
    driveBody(bodyItem);
    for (const it of scene.items) {
      if (!it.dynamic || !it.follow) continue;
      if (it.id === 'ears') driveEars(it);
      else driveFollowers(it);
    }

    const livePointer = {
      x: pointer.x,
      y: pointer.y,
      radius: fingerRadius(),
      press: pointer.press,
      dragging: pointer.dragging,
      vx: pointer.vx,
      vy: pointer.vy,
      speed: pointer.speed,
      zone: pointer.zone,
      onHead: HEAD_ZONES.has(pointer.zone),
      inX,
      inY,
      active: pointer.active && !pawSide,
    };

    for (const it of scene.items) {
      if (!it.dynamic) continue;
      // 爪子由独立的果冻弹簧驱动，不把拉力送进通用按压/拖动。
      it.mesh.step(h, P, pawSide || (it.id === 'tail' && rubPointer) ? null : livePointer);
    }

    lastPointer = livePointer;
  }

  // 性格反应一帧一次（以前写在子步里，相当于用力翻倍）
  if (lastPointer) reactions.update({items: scene.items, pointer: lastPointer, dt, P, mood});
  if (tailItem) tailDodge.update(tailItem.mesh, dt);
  if (pawItem) {
    // 松手后仍施加独立弹簧，直到越过零点的回摆自然停稳。
    pawReaction.apply(pawItem.mesh, dt);
    cachePawHitBounds();
  }

  pointer.px = pointer.x;
  pointer.py = pointer.y;
}

let updateMs = 0;
let probeResult = '';

function renderMood() {
  const base = resolvePawExpression(mood, pawReaction, {headContact: pointer.active && HEAD_ZONES.has(pointer.zone)});
  return applyAvatarMood(base);
}

/** 同一组闭眼线稿接管眨眼和享受闭眼，两个睁眼图层只会显示一个。 */
function pawSnapshot() {
  const diagnostics = Object.freeze({...pawReaction.diagnostics});
  const {eyes, poutFace, poutEyes, poutBlink, pawBlush = 0, pawClosure = 0, pawAnger = 0, pawShyMarks = 0} = renderMood();
  return Object.freeze({
    ...diagnostics, capturedSide: pawSide, inContact: pawContact, startSource: pawStartSource, diagnostics,
    thresholds: PAW_PULL_LIMITS,
    expression: Object.freeze({eyes, poutFace, poutEyes, poutBlink, pawBlush, pawClosure, pawAnger, pawShyMarks}),
  });
}

function eyeRenderState(mood = renderMood()) {
  const tailClosure = smooth(mood.poutBlink);
  const c = Math.max(mood.eyes, tailClosure);
  // 尾巴眨眼向稍低的位置合拢。快摸闭眼接管时连续回到原来的闭眼中心。
  const tailWeight = smooth((tailClosure - mood.eyes) / 0.4);
  let eyeCenterY = 459 + 8 * tailWeight;
  if (scene) eyeCenterY += sampleDisp(scene.body.mesh, 364, 459).y;
  const open = 1 - smooth((c - 0.64) / 0.07);
  const closed = smooth((c - (0.67 - 0.03 * tailWeight)) / 0.07);
  const eyeSquash = {y: eyeCenterY, s: 1 - 0.9 * smooth(c)};
  // 眨眼末段先接住压窄的眼睛，再让闭眼弧线舒展。只快摸时保留原图的大小。
  const lidSquash = {y: eyeCenterY, s: 1 - 0.45 * tailWeight * (1 - smooth((c - 0.67) / 0.33))};
  const poutFace = smooth(mood.poutFace);
  // 两层的鼻子是同一轮廓，少量补偿叠画中段的透明度损失。
  const faceGain = 1 / (1 - 0.65 * poutFace * (1 - poutFace));
  return {
    alpha: {
      face: (1 - poutFace) * faceGain,
      'face-pout': poutFace * faceGain,
      'eyes-open': mood.poutEyes ? 0 : open,
      'eyes-pout': mood.poutEyes ? open : 0,
      'eyes-closed': closed,
    },
    squash: {
      'eyes-open': eyeSquash,
      'eyes-pout': eyeSquash,
      'eyes-closed': lidSquash,
    },
  };
}

function isVisible(it) {
  return it.visible !== false && (!DEBUG.only || it.id === DEBUG.only);
}

/** 当图集退回独立纹理时，和 SVG 使用同一套图层透明度规则。 */
function gpuExpressionAlpha(items, alpha, mood) {
  const shown = id => items.some(it => it.id === id && isVisible(it));
  const face = shown('face');
  const pout = shown('face-pout');
  const open = shown('eyes-open');
  const angry = shown('eyes-pout');
  const closed = shown('eyes-closed');
  if (face && pout && open && angry && closed) return alpha;

  const opacity = {...alpha};
  if (face && !pout) opacity.face = 1;
  if (pout && !face) opacity['face-pout'] = 1;
  if ((open || angry || closed) && !(open && angry && closed)) {
    const preview = clamp(P.eyePreview ?? 0, 0, 1);
    const closure = Math.max(clamp(mood.eyes, 0, 1), smooth(mood.poutBlink), preview);
    const lid = smooth((closure - 0.73) / 0.20);
    if (open && angry) {
      const faceMix = Math.max(smooth(mood.poutFace), clamp(P.expressionPreview ?? 0, 0, 1));
      const exactPout = faceMix === 1 && closure === 0;
      opacity['eyes-open'] = exactPout ? 0 : 1 - lid;
      opacity['eyes-pout'] = exactPout ? 1 : 0;
    } else if (preview > 0) {
      opacity['eyes-open'] *= 1 - lid;
      opacity['eyes-pout'] *= 1 - lid;
      opacity['eyes-closed'] = Math.max(opacity['eyes-closed'], lid);
    }
  }
  return opacity;
}

let overlayTransform = '';
let overlayViewBox = '';
let overlayMeshVisible = false;
let overlayPointerVisible = false;
let overlayPointerActive = false;
let overlayPointerTransform = '';
let overlayPointerStrokeScale = 0;

function usesBackgroundGPU() {
  return EMBED_PET && requestedRenderer === 'gpu';
}

function setActiveRenderer(mode) {
  if (activeRenderer === mode) return;
  activeRenderer = mode;
  stage.toggleAttribute('hidden', mode === 'gpu');
  gpuStage.hidden = mode !== 'gpu';
  document.documentElement.dataset.meraRenderer = mode;
  window.dispatchEvent(new Event('mera-renderer'));
  stopFrameSample('渲染器已切换，请重新采样');
  syncRendererUi();
}

function autoUsesSoftwareGL() {
  return requestedRenderer === 'auto' && Boolean(gpuRenderer?.diagnostics.softwareHint);
}

function allowsWebGL() {
  return requestedRenderer !== 'svg' && !autoUsesSoftwareGL();
}

function updateAssetLoading(label, done = 0, total = null) {
  Object.assign(assetLoadStats, {label, done, total});
  if (assetLoadingPhase.textContent !== label) assetLoadingPhase.textContent = label;
  if (Number.isFinite(total) && total > 0) {
    assetLoadingBar.max = total;
    assetLoadingBar.value = done;
    assetLoadingCount.textContent = `${done} / ${total} · ${Math.floor(done / total * 100)}%`;
  } else {
    assetLoadingBar.removeAttribute('value');
    assetLoadingCount.textContent = '';
  }
}

function showAssetLoading() {
  if (assetLoading.hidden) loadingReturnFocus = document.activeElement;
  assetLoading.hidden = false;
  skipGPUButton.hidden = false;
  loadingControls.forEach(control => { control.inert = true; });
  interruptInteraction();
  stopFrameSample('已暂停，进入互动后可重新采样');
  skipGPUButton.focus({preventScroll: true});
}

function hideAssetLoading() {
  if (assetLoading.hidden) return;
  const restoreFocus = assetLoading.contains(document.activeElement);
  assetLoading.hidden = true;
  loadingControls.forEach(control => { control.inert = false; });
  if (restoreFocus) (loadingReturnFocus ?? workspace).focus({preventScroll: true});
  loadingReturnFocus = null;
  lastFrameTime = fpsStart = null;
  fpsN = 0;
}

// 嵌入页先把舞台隐藏，等完整首帧提交后再一次性显示，避免 WebView 露出加载中的半成品。
// 头像与手机互动页共用 dataset.meraReady / mera-ready 约定；头像额外保留旧的就绪标记。
function markEmbedReady() {
  if (!EMBEDDED) return;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!scene) return;
    document.documentElement.classList.add('is-ready');
    document.documentElement.dataset.meraReady = 'true';
    if (EMBED_AVATAR) document.documentElement.dataset.meraAvatarReady = 'true';
    window.dispatchEvent(new Event('mera-ready'));
  }));
}

function armBackgroundGPU() {
  if (backgroundGPUStarted || !usesBackgroundGPU()) return;
  backgroundGPUStarted = true;
  // ready 之后先让首帧和触摸跑起来；空闲时再开始着色器/纹理工作。
  const start = () => {
    if (!usesBackgroundGPU()) return;
    void prepareGPU();
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(start, {timeout: 700});
  else setTimeout(start, 300);
}

function avatarSvg(name) {
  return document.createElementNS(SVG_NS, name);
}

async function readAvatarText(name) {
  const path = `assets/avatar/${name}.svg`;
  const embedded = document.getElementById('mera-assets');
  if (embedded) {
    embedded.assetMap ??= JSON.parse(embedded.textContent);
    const value = embedded.assetMap[path];
    return typeof value === 'string' && value ? value : null;
  }
  try {
    const response = await fetch(path);
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

async function loadAvatarAssets() {
  if (!EMBED_AVATAR) return null;
  const names = ['laptop', 'typing-paws', 'face-serious', 'face-effort', 'face-expect'];
  const assets = {};
  try {
    await Promise.all(names.map(async name => {
      const text = await readAvatarText(name);
      if (!text) return;
      const root = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
      if (root.localName === 'svg') assets[name] = root;
    }));
  } catch {
    // 单件素材缺失或损坏时保留占位形态，不让整个头像启动失败。
  }
  avatarState.assets = assets;
  return assets;
}

function appendAvatarAsset(target, root) {
  for (const child of Array.from(root.children)) target.append(document.importNode(child, true));
}

function placeholderLaptop() {
  const group = avatarSvg('g');
  group.setAttribute('data-avatar-placeholder', 'laptop');
  group.innerHTML = `
    <path id="keyboard" d="M241 784L317 709L517 727L474 804Z" fill="#6d5b88" stroke="#b8a7db" stroke-width="3"/>
    <path d="m337 726 154 14m-165-2 155 14m-168-2 157 14m-169-3 155 14" stroke="#d7c9ed" stroke-width="3"/>
    <g id="screen" transform="translate(-10 0)">
      <path d="M158 685L252 615L327 710L246 787Z" fill="#342843" stroke="#b8a7db" stroke-width="3"/>
      <path id="screen-light" d="M174 686L252 626L315 709L247 772Z" fill="#9472cf" opacity=".22"/>
    </g>`;
  return group;
}

function placeholderTypingPaws() {
  const group = avatarSvg('g');
  group.setAttribute('data-avatar-placeholder', 'typing-paws');
  for (const [side, px, py, x, y] of [['left', 352, 663, 357, 751], ['right', 457, 662, 442, 759]]) {
    const wrap = avatarSvg('g');
    wrap.setAttribute('data-typing-paw', side);
    wrap.setAttribute('data-pivot', `${px} ${py}`);
    wrap.innerHTML = `<ellipse data-typing-shadow="" cx="${x}" cy="${y}" rx="28" ry="6" fill="#352947"/>
      <g data-typing-motion="">
        <path d="M${px} ${py}Q${px - 16} ${py + 37} ${x} ${y - 18}" fill="none" stroke="#f5eaf6" stroke-width="32"/>
        <ellipse cx="${x}" cy="${y - 15}" rx="27" ry="16" fill="#fffaf5" stroke="#b9a5d7" stroke-width="2"/>
        <ellipse cx="${x}" cy="${y - 7}" rx="13" ry="4" fill="#f4a6b8"/>
      </g>`;
    group.append(wrap);
  }
  return group;
}

function installAvatarArt() {
  if (!EMBED_AVATAR || !scene || avatarState.groups) return;
  const breath = stage.querySelector(':scope > [data-mera-camera] > [data-mera-breath]');
  const eyes = scene.items.find(it => it.id === 'eyes-open')?.part.group;
  if (!breath) return;
  const assets = avatarState.assets ?? {};
  const faceGroup = avatarSvg('g');
  faceGroup.setAttribute('data-avatar-overlay', 'face');
  const faceWrappers = {};
  for (const state of AVATAR_FACE_ASSETS) {
    const wrapper = avatarSvg('g');
    wrapper.setAttribute('data-avatar-face', state);
    wrapper.style.display = 'none';
    if (assets[`face-${state}`]) appendAvatarAsset(wrapper, assets[`face-${state}`]);
    faceWrappers[state] = wrapper;
    faceGroup.append(wrapper);
  }
  if (eyes) breath.insertBefore(faceGroup, eyes);
  else breath.append(faceGroup);

  const laptopGroup = avatarSvg('g');
  laptopGroup.setAttribute('data-avatar-prop', 'laptop');
  if (assets.laptop) appendAvatarAsset(laptopGroup, assets.laptop);
  else laptopGroup.append(placeholderLaptop());

  const pawsGroup = avatarSvg('g');
  pawsGroup.setAttribute('data-avatar-prop', 'typing-paws');
  const typing = {};
  if (assets['typing-paws']) {
    appendAvatarAsset(pawsGroup, assets['typing-paws']);
    for (const side of ['left', 'right']) {
      const original = pawsGroup.querySelector(`#typing-${side}`);
      if (!original) continue;
      const wrap = avatarSvg('g');
      wrap.setAttribute('data-typing-paw', side);
      wrap.setAttribute('data-pivot', original.getAttribute('data-pivot') ?? '');
      original.replaceWith(wrap);
      wrap.append(original);
      typing[side] = wrap;
    }
  } else {
    const placeholder = placeholderTypingPaws();
    for (const wrap of Array.from(placeholder.children)) {
      pawsGroup.append(wrap);
      typing[wrap.getAttribute('data-typing-paw')] = wrap;
    }
  }
  breath.append(laptopGroup, pawsGroup);

  const makeItem = (id, group) => ({
    id,
    part: {id, group, defs: null, bounds: {x: 0, y: 0, w: 1, h: 1}, avatarProp: true},
    mesh: null,
    dynamic: false,
    visible: false,
  });
  const faceItem = makeItem('avatar-face', faceGroup);
  const laptopItem = makeItem('avatar-laptop', laptopGroup);
  const pawsItem = makeItem('avatar-typing-paws', pawsGroup);
  const eyeIndex = scene.items.findIndex(it => it.id === 'eyes-open');
  scene.items.splice(eyeIndex < 0 ? scene.items.length : eyeIndex, 0, faceItem);
  scene.items.push(laptopItem, pawsItem);

  avatarState.groups = {faceGroup, faceWrappers, laptopGroup, pawsGroup};
  avatarState.eyeGroups = ['eyes-open', 'eyes-pout', 'eyes-closed']
    .map(id => scene.items.find(it => it.id === id)?.part.group)
    .filter(Boolean);
  avatarState.items = {face: faceItem, laptop: laptopItem, paws: pawsItem};
  avatarState.typing = Object.entries(typing).map(([side, wrap]) => {
    const [px, py] = wrap.getAttribute('data-pivot').trim().split(/\s+/).map(Number);
    return {side, px, py, motion: wrap.querySelector('[data-typing-motion]'), shadow: wrap.querySelector('[data-typing-shadow]')};
  });
  avatarState.screenLight = laptopGroup.querySelector('#screen-light');
}

function chooseWorkExpression(now) {
  let next;
  do next = WORK_FACES[Math.floor(Math.random() * WORK_FACES.length)];
  while (next === avatarState.expression && WORK_FACES.length > 1);
  avatarState.expression = next;
  avatarState.nextExpressionAt = now + 1200 + Math.random() * 1600;
  avatarState.faceAsset = AVATAR_FACE_ASSETS.includes(next) && avatarState.assets?.[`face-${next}`] ? next : null;
}

function activateAvatarState(now) {
  if (!EMBED_AVATAR) return;
  avatarState.active = avatarState.requested;
  avatarState.expression = null;
  avatarState.faceAsset = null;
  avatarState.nextExpressionAt = 0;
  if (avatarState.active === 'working') chooseWorkExpression(now);
  updateAvatarProps(now);
}

function updateAvatarState(now) {
  if (!EMBED_AVATAR) return;
  if (avatarState.active === 'working' && now >= avatarState.nextExpressionAt) chooseWorkExpression(now);
}

function avatarFaceAffine() {
  if (!scene || DEBUG.static) return '';
  const face = scene.items.find(it => it.id === 'face');
  if (!face?.mesh) return '';
  const x = 364, y = 548, span = 22;
  const pivot = sampleDisp(face.mesh, x, y);
  const right = sampleDisp(face.mesh, x + span, y);
  const down = sampleDisp(face.mesh, x, y + span);
  const a = (right.x - pivot.x) / span;
  const b = (right.y - pivot.y) / span;
  const c = (down.x - pivot.x) / span;
  const d = (down.y - pivot.y) / span;
  const matrix = [1 + a, b, c, 1 + d, pivot.x - a * x - c * y, pivot.y - b * x - d * y]
    .map(value => Math.round(value * 1000) / 1000);
  return matrix.join(' ') === '1 0 0 1 0 0' ? '' : `matrix(${matrix.join(' ')})`;
}

function avatarFaceAssetActive() {
  return EMBED_AVATAR && avatarState.active === 'working' && Boolean(avatarState.faceAsset);
}

function updateAvatarProps(now) {
  if (!EMBED_AVATAR || !avatarState.groups) return;
  const working = avatarState.active === 'working';
  const faceAsset = working ? avatarState.faceAsset : null;
  avatarState.items.face.visible = Boolean(faceAsset);
  for (const [state, wrapper] of Object.entries(avatarState.groups.faceWrappers)) {
    wrapper.style.display = state === faceAsset ? '' : 'none';
  }
  for (const group of avatarState.eyeGroups ?? []) group.style.display = faceAsset ? 'none' : '';
  avatarState.groups.faceGroup.setAttribute('transform', avatarFaceAffine());
  avatarState.items.laptop.visible = working;
  avatarState.items.paws.visible = working;

  // 打字爪替换原前爪，不替换胸毛或后腿；退出时保留原有图层开关。
  if (working && pawItem && !avatarState.restingPaws) {
    avatarState.restingPaws = {item: pawItem, visible: pawItem.visible};
    pawItem.visible = false;
  } else if (!working && avatarState.restingPaws) {
    const {item, visible} = avatarState.restingPaws;
    item.visible = visible;
    avatarState.restingPaws = null;
  }
  if (!working) return;

  // 支点贴住胸毛；只缩短腕点以下的爪身来抬爪，键盘及键面阴影不随爪移动。
  // 只改变屏内发光层，屏框与深色玻璃始终不透明。
  avatarState.screenLight?.setAttribute('opacity', (0.24 + 0.1 * Math.sin(now / 440)).toFixed(3));
  for (const {side, px, py, motion, shadow} of avatarState.typing) {
    if (!motion || !Number.isFinite(px) || !Number.isFinite(py)) continue;
    const phase = now / 155 + (side === 'right' ? Math.PI : 0);
    const lift = 0.5 + 0.5 * Math.sin(phase);
    const angle = (side === 'left' ? -1 : 1) * 1.6 * lift;
    const sy = 1.016 - 0.091 * lift;
    motion.setAttribute('transform', `translate(${px} ${py}) rotate(${angle.toFixed(3)}) scale(1 ${sy.toFixed(3)}) translate(${-px} ${-py})`);
    shadow?.setAttribute('opacity', (0.82 - 0.40 * lift).toFixed(3));
  }
}

function applyAvatarMood(base) {
  if (!EMBED_AVATAR || avatarState.active === 'idle') return base;
  if (avatarState.active === 'happy') {
    return {...base, eyes: 1, poutFace: 0, poutEyes: false, pawBlush: 0, pawShyMarks: 0};
  }
  if (avatarState.active === 'shy') {
    return {...base, eyes: Math.min(base.eyes, 0.15), poutFace: 0, poutEyes: false,
      pawBlush: Math.max(base.pawBlush ?? 0, 0.92), pawShyMarks: Math.max(base.pawShyMarks ?? 0, 1)};
  }
  if (avatarState.active !== 'working') return base;
  if (avatarState.expression === 'happy') {
    return {...base, eyes: 1, poutFace: 0, poutEyes: false, pawBlush: 0, pawShyMarks: 0};
  }
  if (avatarState.expression === 'angry') {
    return {...base, eyes: 0, poutFace: 1, poutEyes: true, pawBlush: 0, pawShyMarks: 0};
  }
  if (avatarState.faceAsset) {
    return {...base, eyes: 0, poutFace: 0, poutEyes: false, pawBlush: 0, pawShyMarks: 0};
  }
  if (avatarState.expression === 'effort') {
    return {...base, eyes: 0, poutFace: 0.55, poutEyes: true, pawBlush: 0, pawShyMarks: 0};
  }
  if (avatarState.expression === 'serious') {
    return {...base, eyes: 0.14, poutFace: 0, poutEyes: false, pawBlush: 0, pawShyMarks: 0};
  }
  return {...base, eyes: 0, poutFace: 0, poutEyes: false, pawBlush: 0, pawShyMarks: 0};
}

// 让用户先看到阶段变化，再开始下一项耗时工作。
const assetLoadingPaint = () => new Promise(resolve => {
  if (document.hidden) return resolve();
  const timeout = setTimeout(resolve, 120);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    clearTimeout(timeout);
    resolve();
  }));
});

function cancelGPUPreparation() {
  if (!gpuPreparation) return;
  gpuPreparation.finishTiming();
  gpuPreparation.controller.abort();
  gpuPreparation = null;
  if (!gpuExpression) gpuAssetsPromise = null;
  hideAssetLoading();
}

async function prepareGPU() {
  if (!allowsWebGL() || !scene || gpuPreparation || gpuRenderer?.diagnostics.contextLost) return;
  if (gpuPreparedItems === scene.items && gpuRenderer?.diagnostics.ready && !gpuFailure) return;
  const background = usesBackgroundGPU();
  gpuFailure = '';
  try {
    if (!gpuRenderer) {
      gpuRenderer = createGPURenderer(gpuStage);
      if (!gpuRenderer) throw new Error('无法初始化 WebGL2');
      gpuRenderer.onStatusChange = ({ready, contextLost, error}) => {
        if (ready) gpuFailure = '';
        if (!allowsWebGL()) cancelGPUPreparation();
        else if (!contextLost && !error && gpuPreparedItems !== scene.items) void prepareGPU();
        syncRendererUi();
      };
    }
  } catch (error) {
    gpuFailure = error.message || String(error);
  }
  // 只探测图形通道；自动模式确认软件渲染时不生成任何纹理。
  if (gpuFailure || !allowsWebGL()) {
    if (!background) hideAssetLoading();
    syncRendererUi();
    return;
  }

  const items = scene.items;
  const job = gpuPreparation = {controller: new AbortController()};
  const {signal} = job.controller;
  const current = () => gpuPreparation === job && !signal.aborted && allowsWebGL();
  let generated = 0;
  let generationStarted = null;
  job.finishTiming = () => {
    if (generationStarted === null) return;
    if (gpuPreparation === job) assetLoadStats.durationMs = performance.now() - generationStarted;
    generationStarted = null;
  };
  const generating = !gpuAssetsPromise;
  if (generating) {
    Object.assign(assetLoadStats, {error: '', durationMs: 0, textureSource: ''});
    delete document.documentElement.dataset.meraGpuAtlas;
    updateAssetLoading('正在读取纹理生成清单…');
    // 嵌入互动页首帧已可见：不显示遮罩、不打断触摸，进度只留在调试状态里。
    if (!background) showAssetLoading();
  }
  syncRendererUi();
  try {
    if (generating) {
      await assetLoadingPaint();
      if (!current()) return;
      generationStarted = performance.now();
      assetLoadStats.generationCount++;
      gpuAssetsPromise = loadGPUAssets(gpuSourceParts, {signal, prebuiltAtlasUrl, onProgress(done, total, label) {
        if (!current()) return;
        generated = total;
        updateAssetLoading(label, done, total + 1);
      }});
      const {partTextures, expressionManifest, expressionImages, prebuiltAtlas} = await gpuAssetsPromise;
      job.finishTiming();
      if (!current()) return;
      assetLoadStats.textureSource = prebuiltAtlas ? 'prebuilt' : 'generated';
      document.documentElement.dataset.meraGpuAtlas = assetLoadStats.textureSource;
      gpuExpression = createGPUExpression(expressionManifest, expressionImages);
      for (let i = 0; i < allParts.length; i++) allParts[i].gpu = partTextures[i];
      gpuSourceParts = null;
    }
    if (!current() || items !== scene.items) return;
    if (generating) {
      updateAssetLoading('正在上传纹理到 WebGL2…', generated, generated + 1);
      await assetLoadingPaint();
      if (!current() || items !== scene.items) return;
    }
    // 失效期间也允许登记待上传的资源，由 renderer 在上下文恢复后重建。
    const ready = await gpuRenderer.prepare(items, {textures: gpuExpression.textures});
    if (!current() || items !== scene.items) return;
    if (!ready && !gpuRenderer.diagnostics.contextLost) throw new Error('WebGL2 纹理上传未完成');
    gpuPreparedItems = items;
    if (generating && ready) {
      // 后台准备的下一帧渲染会自行切到 WebGL2；普通 Lab 则先画完再收起遮罩。
      if (!background) {
        render();
        if (activeRenderer === 'gpu') {
          updateAssetLoading('加载完成', generated + 1, generated + 1);
          await assetLoadingPaint();
        }
      }
    }
  } catch (error) {
    if (!current()) return;
    if (!gpuExpression) gpuAssetsPromise = null;
    gpuFailure = error.message || String(error);
    assetLoadStats.error = gpuFailure;
  } finally {
    job.finishTiming();
    if (gpuPreparation === job) {
      gpuPreparation = null;
      if (items !== scene.items) void prepareGPU();
      if (!gpuPreparation || gpuExpression) {
        if (!background) hideAssetLoading();
      }
      syncRendererUi();
    }
  }
}

// 只影响部件绘制近似，物理和触摸仍逐帧按原网格计算。
const motion = {nowMs: 0, active: false, started: false, speedCss: 0, tailDodging: false};
function render(now = performance.now()) {
  if (!scene) return;
  motion.nowMs = now;
  motion.started = pointer.active && (newContact || !motion.active);
  newContact = false;
  motion.active = pointer.active;
  motion.speedCss = pointer.active ? Math.max(0, mood.cssSpeed) : 0;
  motion.tailDodging = tailDodge.amount > 0.01 || pointer.zone === 'tail';
  const t0 = performance.now();
  const pv = breathPivot();
  const items = scene.items;
  updateAvatarState(now);
  const expressionMood = renderMood();
  const eyeFx = eyeRenderState(expressionMood);
  if (avatarFaceAssetActive()) {
    eyeFx.alpha['eyes-open'] = 0;
    eyeFx.alpha['eyes-pout'] = 0;
    eyeFx.alpha['eyes-closed'] = 0;
  }
  updateAvatarProps(now);
  const args = {
    items,
    only: DEBUG.only,
    cam,
    breathScale,
    breathPivot: pv,
    forceStatic: DEBUG.static,
    exact: !!DEBUG.probe || DEBUG.static,
    motion,
    alpha: eyeFx.alpha,
    squash: eyeFx.squash,
    mood: expressionMood,
    P,
    quality,
    expression: gpuExpression,
  };
  let drawnByGPU = false;
  if (allowsWebGL() && !gpuFailure && gpuPreparedItems === items && gpuRenderer?.diagnostics.ready) {
    try {
      drawnByGPU = gpuRenderer.render({...args, alpha: gpuExpressionAlpha(items, args.alpha, expressionMood)});
      if (!drawnByGPU && !gpuRenderer.diagnostics.contextLost) gpuFailure = 'WebGL2 没有绘制画面';
    } catch (error) {
      gpuFailure = error.message || String(error);
    }
    if (gpuFailure) syncRendererUi();
  }
  setActiveRenderer(drawnByGPU ? 'gpu' : 'svg');
  if (!drawnByGPU) {
    svgRenderer.render(args);
    // 头像 WebView 只有几十像素：不强制整舞台进入单独合成层，减少小尺寸下的分层丢失。
    if (EMBED_AVATAR) stage.style.transform = stage.style.transform.replace(/ translateZ\(0(?:px)?\)$/, '');
  }
  rememberPawDraw(performance.now(), pv);
  updateOverlay(pv);
  updateMs = performance.now() - t0;
}

function updateOverlay(pv) {
  // 手机互动页不显示指针环/网格，省掉隐藏诊断层每帧的变换更新。
  if (EMBED_PET) return;
  const showPointer = pointer.active || pointer.press > 0.02;
  if (state.showMesh !== overlayMeshVisible) {
    overlayMeshVisible = state.showMesh;
    meshOverlay.classList.toggle('is-hidden', !overlayMeshVisible);
  }
  if (showPointer !== overlayPointerVisible) {
    overlayPointerVisible = showPointer;
    pointerOverlay.classList.toggle('is-hidden', !overlayPointerVisible);
  }
  if (!state.showMesh && !showPointer) return;

  // 两个诊断层都沿用舞台的世界→viewBox 变换。
  const s = cam.s * breathScale;
  const dx = cam.tx + cam.s * pv.x * (1 - breathScale);
  const dy = cam.ty + cam.s * pv.y * (1 - breathScale);
  if (state.showMesh) {
    if (stageViewBox !== overlayViewBox) {
      overlay.setAttribute('viewBox', stageViewBox);
      overlayViewBox = stageViewBox;
    }
    const transform = `matrix(${s} 0 0 ${s} ${dx} ${dy})`;
    if (transform !== overlayTransform) {
      overlayWorld.setAttribute('transform', transform);
      overlayTransform = transform;
    }
    drawMeshOverlay();
  }

  if (showPointer) {
    // 只合成这张小 SVG，网格隐藏时整屏 SVG 无需重绘。
    const ratioX = stageRect.width / cam.cw;
    const ratioY = stageRect.height / cam.ch;
    const strokeScale = 64 / fingerRadius();
    const sx = s * ratioX / strokeScale;
    const sy = s * ratioY / strokeScale;
    const x = (dx + pointer.x * s) * ratioX - 72 * sx;
    const y = (dy + pointer.y * s) * ratioY - 72 * sy;
    const transform = `matrix(${sx},0,0,${sy},${x},${y})`;
    if (transform !== overlayPointerTransform) {
      pointerOverlay.style.transform = transform;
      overlayPointerTransform = transform;
    }
    if (strokeScale !== overlayPointerStrokeScale) {
      const dash = 4 * strokeScale;
      const gap = 5 * strokeScale;
      pointerRing.style.strokeWidth = 1.2 * strokeScale;
      pointerRing.style.strokeDasharray = `${dash} ${gap}`;
      overlayPointerStrokeScale = strokeScale;
    }
    if (pointer.active !== overlayPointerActive) {
      overlayPointerActive = pointer.active;
      pointerRing.classList.toggle('is-active', overlayPointerActive);
    }
  }
}

function drawMeshOverlay() {
  const commands = [];
  for (const it of scene.items) {
    if (!it.dynamic || !isVisible(it)) continue;
    const m = it.mesh;
    const stride = m.cols + 1;
    const point = (c, r, first) => {
      const p = m.parts[r * stride + c];
      const x = DEBUG.static ? p.ox : p.x;
      const y = DEBUG.static ? p.oy : p.y;
      commands.push(`${first ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`);
    };
    for (let r = 0; r <= m.rows; r++) {
      for (let c = 0; c <= m.cols; c++) point(c, r, c === 0);
    }
    for (let c = 0; c <= m.cols; c++) {
      for (let r = 0; r <= m.rows; r++) point(c, r, r === 0);
    }
  }
  meshOverlay.setAttribute('d', commands.join(''));
}

/* ------------------------------------------------------------------ */
/* UI                                                                  */
/* ------------------------------------------------------------------ */

const hud = document.getElementById('hudText');
const fpsSampleButton = document.getElementById('btnFpsSample');
const fpsSampleResult = document.getElementById('fpsSampleResult');
const rendererChoice = document.getElementById('rendererChoice');
const rendererStatus = document.getElementById('rendererStatus');
const glRendererText = document.getElementById('glRendererText');
const panel = document.getElementById('panelBody');
const zoomInput = document.getElementById('viewZoom');
const zoomValue = document.getElementById('viewZoomValue');
const toggleState = {};

const ZONE_NAMES = {
  none: '无', head: '头部', 'ear-left': '左耳', 'ear-right': '右耳',
  tail: '尾巴', body: '身体', paw: '爪子',
};

function rendererName(mode) {
  return mode === 'gpu' ? 'WebGL2' : '原生 SVG';
}

function syncRendererUi() {
  const diagnostics = gpuRenderer?.diagnostics;
  const active = rendererName(activeRenderer);
  const allowsGPU = allowsWebGL();
  const error = gpuFailure || diagnostics?.error;
  let status = '';
  if (autoUsesSoftwareGL()) {
    status = '检测到软件图形通道，自动使用 SVG。';
  } else if (allowsGPU && diagnostics?.contextLost) {
    status = 'WebGL2 上下文丢失，等待恢复。当前使用原生 SVG。';
  } else if (allowsGPU && error) {
    status = `WebGL2 不可用，已回退到原生 SVG。${error}`;
  } else if (allowsGPU && activeRenderer !== 'gpu') {
    status = '正在准备 WebGL2，当前使用原生 SVG。';
  }
  if (rendererStatus.textContent !== status) rendererStatus.textContent = status;

  const gl = diagnostics?.unmaskedRenderer || diagnostics?.renderer;
  const softwareHint = diagnostics?.softwareHint;
  const fallbackParts = diagnostics?.svgFallbackParts;
  glRendererText.textContent = `当前渲染器 ${active} · GL ${gl || '未取得设备信息'}` +
    (softwareHint ? ` · 检测到软件渲染 ${softwareHint}` : ' · 硬件加速状态未知') +
    (fallbackParts?.length ? ` · 运行时 SVG 栅格化 ${fallbackParts.join('、')}` : '') +
    (diagnostics?.restoreCount ? ` · 上下文恢复 ${diagnostics.restoreCount} 次` : '');
  updateHud();
}

function updateHud() {
  const fps = state.fps > 0 ? `rAF ${state.fps} FPS` : 'rAF — FPS';
  const parts = scene?.items.filter((it) => it.dynamic && isVisible(it)) ?? [];
  let txt = `${fps} · ${rendererName(activeRenderer)} · ${parts.length} 个软体部件`;
  const details = [];
  if (DEBUG.info) {
    for (const it of parts) {
      let bad = 0;
      let mx = 0;
      let mnx = 1e9;
      let mxx = -1e9;
      for (const p of it.mesh.parts) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) bad++;
        const d = Math.hypot(p.x - p.ox, p.y - p.oy);
        if (d > mx) mx = d;
        if (p.x < mnx) mnx = p.x;
        if (p.x > mxx) mxx = p.x;
      }
      details.push({id: it.id, text: `${PART_NAMES[it.id]} 位移 ${mx.toFixed(1)} 横坐标 [${mnx.toFixed(0)},${mxx.toFixed(0)}] 异常 ${bad}`});
    }
    txt += ` | 命中 ${ZONE_NAMES[pointer.zone]} · 速度 ${mood.speed.toFixed(0)}（${mood.cssSpeed.toFixed(0)} CSS px/s）` +
      ` · 快摸 ${mood.fast.toFixed(2)} 闭眼 ${mood.eyes.toFixed(2)}` +
      ` · 尾巴 ${mood.tail.toFixed(2)} 微恼 ${mood.pout.toFixed(2)}` +
      ` · 双耳 ${mood.earL.toFixed(2)}/${mood.earR.toFixed(2)}` +
      ` · 渲染更新 JS ${updateMs.toFixed(1)} ms`;
  }
  if (probeResult) txt += ` | ${probeResult}`;
  const fullText = txt + details.map(({text}) => ` | ${text}`).join('');
  if (hud.textContent === fullText) return;
  hud.textContent = txt;
  for (const {id, text} of details) {
    const span = document.createElement('span');
    span.title = id;
    span.textContent = text;
    hud.append(' | ', span);
  }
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
      input.dataset.param = k.k;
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

const PART_NAMES = {
  shadow: '地面阴影', tail: '尾巴', haunches: '后腿', ears: '耳朵', body: '身体',
  'chest-ruff': '胸毛', limbs: '前爪', face: '平静脸', 'face-pout': '微恼脸',
  'eyes-open': '睁眼', 'eyes-pout': '微恼眼', 'eyes-closed': '闭眼', ahoge: '呆毛',
  'hair-wings': '两侧头发', 'hair-locks': '额前头发',
};

const LAYER_COLORS = {
  shadow: '#c9b8dd',
  tail: '#f0b3c8',
  haunches: '#d9c4ef',
  ears: '#f6b7a8',
  body: '#e9dff7',
  'chest-ruff': '#cbb7ea',
  limbs: '#f7c6d4',
  face: '#ffd3c2',
  'face-pout': '#f4a5b5',
  'eyes-open': '#a78bfa',
  'eyes-pout': '#9165ce',
  'eyes-closed': '#7461a8',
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
    lab.title = it.id;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isVisible(it);
    cb.disabled = !!DEBUG.only && it.id !== DEBUG.only;
    cb.addEventListener('change', () => {
      it.visible = cb.checked;
      if (it === pawItem && !it.visible) {
        if (pawSide) endContact(true);
        else {
          pawReaction.reset();
          clearPawDrawFrames();
          cachePawHitBounds();
        }
      }
    });
    const dot = document.createElement('i');
    dot.style.background = LAYER_COLORS[it.id] || '#ccc';
    const name = document.createElement('span');
    name.textContent = PART_NAMES[it.id];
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

function setViewZoom(value) {
  // 交给滑杆同时约束范围和步长，使旧参数与画面读数一致。
  zoomInput.value = Number.isFinite(value) ? value : DEFAULTS.viewZoom;
  P.viewZoom = zoomInput.valueAsNumber;
  zoomValue.textContent = `${P.viewZoom.toFixed(2)}×`;
  fitCamera();
}

function wireButtons() {
  rendererChoice.value = requestedRenderer;
  rendererChoice.disabled = false;
  const selectRenderer = mode => {
    requestedRenderer = rendererChoice.value = mode;
    if (!allowsWebGL()) cancelGPUPreparation();
    else void prepareGPU();
    if (assetLoading.hidden) render();
    syncRendererUi();
  };
  rendererChoice.addEventListener('change', () => selectRenderer(rendererChoice.value));
  skipGPUButton.addEventListener('click', () => selectRenderer('svg'));
  const detailsButton = document.getElementById('btnRendererDetails');
  const details = document.getElementById('rendererDetails');
  detailsButton.addEventListener('click', () => {
    details.hidden = !details.hidden;
    detailsButton.setAttribute('aria-expanded', String(!details.hidden));
  });

  fpsSampleButton.disabled = false;
  fpsSampleButton.addEventListener('click', () => {
    if (fpsSample) return;
    fpsSample = {start: null, last: null, intervals: [], simulateMs: 0, renderMs: 0, slowFrames: 0};
    fpsSampleButton.textContent = '采样中，可继续摸';
    fpsSampleButton.setAttribute('aria-disabled', 'true');
    fpsSampleResult.textContent = '';
  });

  zoomInput.addEventListener('input', () => setViewZoom(zoomInput.valueAsNumber));
  const resetZoom = () => setViewZoom(DEFAULTS.viewZoom);
  zoomInput.addEventListener('dblclick', resetZoom);
  document.getElementById('btnZoomReset').addEventListener('click', resetZoom);

  const meshBtn = document.getElementById('btnMesh');
  meshBtn.addEventListener('click', () => {
    state.showMesh = !state.showMesh;
    toggleState.btnMesh = state.showMesh;
    syncToggles();
  });

  const autoBtn = document.getElementById('btnAuto');
  autoBtn.addEventListener('click', () => {
    if (pointer.id !== null || pawSide) return;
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
    interruptInteraction();
    for (const key of ['expressionPreview', 'eyePreview']) {
      const input = panel.querySelector(`[data-param="${key}"]`);
      input.value = DEFAULTS[key];
      input.dispatchEvent(new Event('input'));
    }
    resetMood();
    for (const it of scene.items) if (it.dynamic) it.mesh.reset();
    cachePawHitBounds();
    reactions.reset();
    resetHeadPose();
  });

  window.addEventListener('resize', () => {
    fitCamera();
    // 嵌入页被宿主按当前方框直接裁切或铺满：尺寸变化后立即用新 viewBox 重画，不留下旧构图的一帧。
    if (EMBEDDED) render();
  });

  const q = document.getElementById('quality');
  if (q) {
    q.addEventListener('change', () => {
      interruptInteraction();
      quality = parseFloat(q.value);
      svgRenderer.clear();
      resetTail();
      scene = buildScene(allParts, P, quality);
      bindInteractionItems();
      applyDebugVisibility();
      fitCamera();
      buildLayerPanel();
      reactions.reset();
      resetHeadPose();
      resetMood();
      void prepareGPU();
      toast(`网格精度：${q.selectedOptions[0].textContent}`);
    });
  }

  const panelEl = document.getElementById('panel');
  const panelBtn = document.getElementById('btnPanel');
  const narrow = window.matchMedia('(max-width: 720px)');
  const syncPanel = () => {
    const open = narrow.matches ? panelEl.classList.contains('sheet') : !panelEl.classList.contains('closed');
    const label = open ? '折叠调参面板' : '展开调参面板';
    panelBtn.textContent = open ? '−' : '+';
    panelBtn.title = label;
    panelBtn.setAttribute('aria-label', label);
    panelBtn.setAttribute('aria-expanded', open);
  };
  syncPanel();
  narrow.addEventListener('change', syncPanel);
  panelBtn.addEventListener('click', () => {
    panelEl.classList.toggle(narrow.matches ? 'sheet' : 'closed');
    syncPanel();
    fitCamera();
  });

  document.getElementById('btnSave').addEventListener('click', () => {
    try {
      localStorage.setItem(PARAMS_KEY, JSON.stringify(P));
      toast('参数已存到本地');
    } catch {
      toast('保存失败，请检查浏览器的本地存储设置');
    }
  });
  document.getElementById('btnLoad').addEventListener('click', () => {
    try {
      if (!readSavedParams()) return toast('还没有存过参数');
      location.reload();
    } catch {
      toast('读取失败，本地存储不可用或参数已损坏');
    }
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

function readSavedParams() {
  const saved = localStorage.getItem(PARAMS_KEY);
  if (saved === null) return null;
  const params = JSON.parse(saved);
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('参数格式错误');
  return params;
}

async function boot() {
  try {
    const saved = readSavedParams();
    if (saved) {
      for (const key of Object.keys(DEFAULTS)) {
        if (Number.isFinite(saved[key])) P[key] = saved[key];
      }
    }
  } catch {
    // 本地存储不可用时，仍可用默认参数启动。
  }

  // ?set=pressForce:60,radius:70  —— 调参时不用改代码
  const setParam = QS.get('set');
  if (setParam) {
    for (const pair of setParam.split(',')) {
      const [k, v] = pair.split(':');
      if (k in P) P[k] = parseFloat(v);
    }
  }

  setViewZoom(P.viewZoom);
  const [parts] = await Promise.all([loadParts('assets/parts'), loadAvatarAssets()]);
  allParts = parts;
  // SVG 绑定表情时会移动部分节点；为稍后生成留一份作者态表情源。
  // 嵌入页默认固定用原生 SVG，不会生成 GPU 纹理，省掉克隆和内存。
  if (!EMBEDDED || requestedRenderer !== 'svg') {
    gpuSourceParts = parts.map(part => EXPRESSION_PARTS.has(part.id)
      ? {...part, group: part.group.cloneNode(true), defs: part.defs.cloneNode(true)}
      : part);
  }
  scene = buildScene(parts, P, quality);
  bindInteractionItems();
  installAvatarArt();
  applyDebugVisibility();
  activateAvatarState(performance.now());

  buildPanel();
  buildLayerPanel();
  wireButtons();
  fitCamera();

  if (DEBUG.mesh) {
    state.showMesh = true;
    toggleState.btnMesh = true;
    syncToggles();
  }
  if (QS.has('debug')) {
    window.__mera = {
      P, DEBUG, QS, pointer, reactions, state, cam, headPose, mood,
      get scene() { return scene; },
      get activeRenderer() { return activeRenderer; },
      get gpuRenderer() { return gpuRenderer; },
      get assetLoading() { return !assetLoading.hidden; },
      get assetLoadState() { return Object.freeze({active: !assetLoading.hidden, ...assetLoadStats}); },
      get avatar() { return Object.freeze({requested: avatarState.requested, active: avatarState.active,
        expression: avatarState.expression, faceAsset: avatarState.faceAsset,
        hasArt: Boolean(avatarState.assets?.laptop && avatarState.assets?.['typing-paws'])}); },
      get gpuAtlasSizes() { return gpuExpression?.atlasTextures.map(({image}) => ({width: image.width, height: image.height})) ?? []; },
      get paw() { return pawSnapshot(); },
      simulate, render, updateBreath, fingerRadius, svgRenderer,
      tailDodge, tailRub, hitTestAt, findZoneAt, pawSideAt, eyeRenderState,
    };
  }

  if (!backgroundGPU) {
    const preparing = prepareGPU();
    const startupSignal = gpuPreparation?.controller.signal;
    if (startupSignal) {
      await Promise.race([preparing, new Promise(resolve => startupSignal.addEventListener('abort', resolve, {once: true}))]);
    } else {
      await preparing;
    }
    hideAssetLoading();
  }
  if (DEBUG.probe) runProbe(DEBUG.probe, DEBUG.steps);
  state.frozen = !!DEBUG.probe || DEBUG.freeze;
  render();
  markEmbedReady();
  syncRendererUi();
  appStarted = true;
  if (EMBED_PET && document.hidden) pageSuspended = true;
  scheduleFrame();
  if (backgroundGPU) armBackgroundGPU();
}

/** 在躲开的真实尾羽上找一小段往返路径，避免探针擦到遮挡尾巴的头发。 */
function tailProbePath(x, y) {
  const unit = cam.dpr / cam.s;
  let best = null;
  let bestScore = -Infinity;
  // 只在手指跟丢时重新瞄准。取渲染网格中可见的尾羽作落点，不修改命中或情绪。
  for (const {x: cx, y: cy} of tailItem.mesh.parts) {
    if (!tailContactAt(cx, cy)) continue;
    for (const [dx, dy] of [[1, 0], [0.71, 0.71], [0, 1], [-0.71, 0.71]]) {
      let hits = 0;
      for (const t of [-26, -13, 13, 26]) {
        if (tailContactAt(cx + dx * t * unit, cy + dy * t * unit)) hits++;
      }
      const score = hits - Math.hypot(cx - x, cy - y) / 235;
      if (score > bestScore) {
        bestScore = score;
        best = {x: cx, y: cy, dx, dy};
      }
    }
  }
  return best;
}

/** 双脚探针复用实际按下、移动、放手和逐帧命中/变形，不直接设置表情。 */
function runPawProbe(mode, steps, dt) {
  const x = DEBUG.px ?? 269;
  const y = DEBUG.py ?? 750;
  const scale = pawWorldPerCss();
  beginContact({x, y}, x / scale, y / scale, 0);
  if (!pawSide) {
    endContact(true);
    probeResult = '脚部探针：起点未命中可见脚掌';
    return;
  }
  const outward = pawSide === 'left' ? -1 : 1;
  for (let i = 1; i <= steps; i++) {
    const t = Math.min(1, i / 9);
    const dx = mode === 'paw-pet' ? Math.min(12, 12 * scale) * Math.sin(i * 0.26) : outward * Math.max(34, 30 * scale) * t;
    const dy = mode === 'paw-pet' ? Math.min(5, 5 * scale) * Math.sin(i * 0.18) : Math.max(126, 87 * scale) * t;
    const w = {x: x + dx, y: y + dy};
    movePaw(w, w.x / scale, w.y / scale);
    pointer.x = w.x;
    pointer.y = w.y;
    simulate(dt);
  }
  if (mode === 'paw-release') {
    endContact();
    const release = clamp(parseInt(QS.get('release') ?? '14', 10) || 0, 0, 600);
    for (let i = 0; i < release; i++) simulate(dt);
  }
}

/** 脚本化触摸：不靠人手，用固定步数推进物理，出可复现的截图。 */
function runProbe(mode, steps) {
  const dt = 1 / 60;
  if (mode === 'paw-pet' || mode === 'paw-pull' || mode === 'paw-release') {
    runPawProbe(mode, steps, dt);
    return;
  }
  const cx = DEBUG.px ?? 380;
  const cy = DEBUG.py ?? 300;
  const wantsPointer =
    mode === 'press' || mode === 'drag' || mode === 'release' || mode === 'verify' ||
    mode === 'dragdown' || mode === 'tilt' || mode === 'ear' || mode === 'tail' || mode === 'rub' || mode === 'fast' || mode === 'sweep';
  pointer.active = wantsPointer;
  pointer.dragging = wantsPointer;
  pointer.x = pointer.px = cx;
  pointer.y = pointer.py = cy;
  pointer.targetPress = wantsPointer ? 1 : 0;
  pointer.zone = 'none';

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
  } else if (mode === 'ear') {
    // 慢慢摸左耳：验证只有摸耳那侧明显下压（不触发快速抚摸）
    pointer.x = pointer.px = 152;
    pointer.y = pointer.py = 145;
    for (let i = 0; i < steps; i++) {
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = 152 + Math.sin(i / 10) * 12;
      pointer.y = 145 + i * 1.35;
      simulate(dt);
    }
  } else if (mode === 'tail' || mode === 'rub') {
    // 点在尾羽中段，先让她躲开，再用固定的屏幕距离追蹭躲开的尾巴。
    const x = DEBUG.px ?? 790;
    const y = DEBUG.py ?? 493;
    const css = cam.s / cam.dpr;
    pointer.x = pointer.px = x;
    pointer.y = pointer.py = y;
    const sample = (i) => sampleTailRub(pointer.x * css, pointer.y * css, i * dt,
      tailContactAt(pointer.x, pointer.y));
    let path = null;
    for (let i = 0; i < steps; i++) {
      if (mode === 'rub' && tailItem && i >= 18) {
        if (!path || ((i - 18) % 6 === 0 && !tailContactAt(path.x, path.y))) {
          path = tailProbePath(pointer.x, pointer.y) || path;
        }
        const cycle = (i - 18) % 12 / 12;
        const distance = (1 - Math.abs(cycle * 2 - 1) * 2) * 26 / css;
        if (path) {
          const dx = path.x + distance * path.dx - pointer.x;
          const dy = path.y + distance * path.dy - pointer.y;
          const step = Math.min(1, 16 / (css * Math.hypot(dx, dy) || 1));
          pointer.x += dx * step;
          pointer.y += dy * step;
        }
      }
      sample(i);
      simulate(dt);
    }
    const release = clamp(parseInt(QS.get('release'), 10) || 0, 0, 600);
    if (release > 0) {
      pointer.active = pointer.dragging = false;
      pointer.targetPress = 0;
      tailRub.reset();
      for (let i = 0; i < release; i++) simulate(dt);
    }
  } else if (mode === 'fast') {
    // 按 CSS 尺寸调节往返周期，让窄屏也能在头顶内划出连续的快速笔画。
    const x = DEBUG.px ?? 380;
    const y = DEBUG.py ?? 292;
    const span = 200;
    const cssSpan = span * cam.s / cam.dpr;
    const halfCycle = clamp(Math.floor(cssSpan / (900 * dt)), 2, 22);
    pointer.x = pointer.px = x - span / 2;
    pointer.y = pointer.py = y;
    for (let i = 1; i <= steps; i++) {
      const leg = i / halfCycle;
      const phase = 1 - Math.abs(leg % 2 - 1);
      pointer.x = x + (phase - 0.5) * span;
      pointer.y = y + Math.sin(i * 0.37) * 12;
      simulate(dt);
    }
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
    const probeMax = (onlyId) => {
      let m = 0;
      for (const it of scene.items) {
        if (!it.dynamic) continue;
        if (onlyId && it.id !== onlyId) continue;
        for (const p of it.mesh.parts) {
          const d = Math.hypot(p.x - p.ox, p.y - p.oy);
          if (Number.isFinite(d) && d > m) m = d;
        }
      }
      return m;
    };
    for (let i = 0; i < 60; i++) simulate(dt);
    const pressedBody = probeMax('body');
    const pressedAll = probeMax();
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
    probeResult =
      `VERIFY 身体按压 ${pressedBody.toFixed(1)}px（全部最大 ${pressedAll.toFixed(1)}px，含耳朵下压）` +
      ` · 松手 4s 残余 ${after.toFixed(2)}px` +
      ` · 回弹轨迹(每帧) ${samples.join(' → ')}`;
    return;
  } else if (mode === 'bench') {
    runBench(dt);
  }
}

function runBench(dt) {
  const frames = 40;
  const step = () => {
    state.t += dt;
    updateBreath();
    simulate(dt);
  };
  const finish = () => (activeRenderer === 'gpu' ? gpuRenderer : svgRenderer).finish();
  const measure = () => {
    for (let i = 0; i < 8; i++) {
      step();
      render();
      finish();
    }
    let sim = 0;
    let update = 0;
    let sync = 0;
    for (let i = 0; i < frames; i++) {
      const a = performance.now();
      step();
      const b = performance.now();
      render();
      const c = performance.now();
      finish();
      const d = performance.now();
      sim += b - a;
      update += c - b;
      sync += d - c;
    }
    return {sim: sim / frames, update: update / frames, sync: sync / frames};
  };

  const idle = measure();
  pointer.active = true;
  pointer.dragging = true;
  pointer.targetPress = 1;
  const press = measure();
  const cost = ({sim, update, sync}) => `${sim.toFixed(2)} / ${update.toFixed(2)} / ${sync.toFixed(2)}`;
  probeResult = `BENCH ${rendererName(activeRenderer)} ${frames} 步均值（模拟 JS / 渲染 JS / 同步，ms/步）` +
    ` · 待机 ${cost(idle)} · 按压 ${cost(press)} · 浏览器绘制不计入`;
}

boot().catch((e) => {
  console.error(e);
  assetLoadStats.error = e.message || String(e);
  updateAssetLoading(`角色部件加载失败：${assetLoadStats.error}`);
  assetLoadingBar.hidden = true;
  skipGPUButton.hidden = true;
});
