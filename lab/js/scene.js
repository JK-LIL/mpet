/**
 * scene.js —— 部件装配成「一套可动骨架」
 *
 * 结构上是父子关系：
 *   body（主体软体，一切的根）
 *     ├─ haunches    胯/下腹     → 跟着身体
 *     ├─ chest-ruff  胸毛领      → 很软的次级运动
 *     ├─ limbs       前爪        → 跟着身体，但自己不怎么被拖
 *     ├─ face        腮红/口鼻    → 网格很硬，别变橡皮脸
 *     ├─ face-pout   微恼口鼻腮红 → 按脸部参数跟随
 *     ├─ eyes-open   普通眉眼    → 和脸同步跟随，闭合时纵向压扁
 *     ├─ eyes-pout   微恼眉眼    → 与普通眉眼共用跟随和闭合参数
 *     ├─ eyes-closed 闭眼        → 摸头或眨眼时显示
 *     ├─ hair-wings  两侧长发    → 跟着头走、被手带着飘
 *     ├─ hair-locks  中分刘海    → 跟着头走，发梢滞后
 *     ├─ ears        双耳        → 根部跟得紧、耳尖滞后最多
 *     ├─ tail        尾巴        → 根跟得紧、尾尖滞后最多
 *     └─ ahoge       呆毛        → 同上
 *
 * 子部件的驱动方式：每个子步把「父级在该点的位移」采样出来，作为自己的目标位置
 * （tx,ty），再乘一个跟随权重。权重从根到尖递减，就自然产生了滞后和甩动。
 *
 * 每个部件都有自己的刚度 / 位移上限 / 被摸敏感度，所以摸头时不是"整只一起动"：
 * 头会歪、刘海会跟、胸毛会晃、爪子基本不动。
 */

import {SoftMesh} from './physics.js';
import {MESH_CELL} from './config.js';

/** 在软体网格上双线性采样位移场 */
export function sampleDisp(mesh, x, y) {
  return sampleStencil(dispStencil(mesh, x, y));
}

function dispStencil(mesh, x, y) {
  const fx = (x - mesh.bx) / mesh.dx;
  const fy = (y - mesh.by) / mesh.dy;
  const col = Math.max(0, Math.min(mesh.cols - 1, Math.floor(fx)));
  const row = Math.max(0, Math.min(mesh.rows - 1, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - col));
  const ty = Math.max(0, Math.min(1, fy - row));
  const stride = mesh.cols + 1;
  const i = row * stride + col;
  const {parts} = mesh;
  return {p00: parts[i], p10: parts[i + 1], p01: parts[i + stride], p11: parts[i + stride + 1], tx, ty};
}

export function sampleStencil({p00, p10, p01, p11, tx, ty}, out = {}) {

  const dx =
    (p00.x - p00.ox) * (1 - tx) * (1 - ty) +
    (p10.x - p10.ox) * tx * (1 - ty) +
    (p01.x - p01.ox) * (1 - tx) * ty +
    (p11.x - p11.ox) * tx * ty;
  const dy =
    (p00.y - p00.oy) * (1 - tx) * (1 - ty) +
    (p10.y - p10.oy) * tx * (1 - ty) +
    (p01.y - p01.oy) * (1 - tx) * ty +
    (p11.y - p11.oy) * tx * ty;

  out.x = dx;
  out.y = dy;
  return out;
}

const FACE_FOLLOW = {followWeight: 0.86, touch: 0.25, pressScale: 0.3, kScale: 2.2, clampScale: 0.55};
const EYES_FOLLOW = {followWeight: 0.86, touch: 0.12, pressScale: 0.1, kScale: 2.4, clampScale: 0.55};

/**
 * 跟随件配置。
 *  - followCfg  : 可调参数名（面板里的滑杆）
 *  - followWeight: 不暴露到面板的固定跟随权重
 *  - tipCfg     : 尖端滞后的参数名
 *  - touch      : 手指**拖动**的敏感度（0=完全跟着父级，1=直接受力）
 *  - pressScale : 手指**按压**的敏感度（往角色内侧压下去，不往外撑）
 *  - tipFlow    : 发梢对拖动的额外倍率（根不动、梢先走，才有"梳毛"的感觉）
 *  - kScale     : 自身刚度倍率
 *  - clampScale : 相对 P.maxPush 的位移上限倍率
 *  - pinBottom  : 底部钉住（爪子坐在垫面上）
 */
export const FOLLOWERS = [
  {id: 'haunches', followWeight: 0.78, touch: 0.35, pressScale: 0.8, kScale: 1.0, clampScale: 1},
  {id: 'ears', followCfg: 'followEars', tipCfg: 'earTipLag', touch: 0.55, pressScale: 0.5, kScale: 0.95, clampScale: 1.5},
  {id: 'chest-ruff', followWeight: 0.62, touch: 0.45, pressScale: 0.65, kScale: 0.85, clampScale: 1.25},
  {id: 'limbs', followWeight: 0.55, touch: 0.22, pressScale: 0.3, kScale: 1.2, clampScale: 0.8, pinBottom: 0.6},
  {id: 'face', ...FACE_FOLLOW},
  {id: 'face-pout', ...FACE_FOLLOW},
  // 眼睛单独成件：跟随头部的权重跟脸一致，但自身几乎不被手指直接拖走。
  {id: 'eyes-open', ...EYES_FOLLOW},
  {id: 'eyes-pout', ...EYES_FOLLOW},
  {id: 'eyes-closed', ...EYES_FOLLOW},
  {id: 'hair-wings', followCfg: 'followHair', tipCfg: 'hairTipLag', touch: 0.82, pressScale: 0.6, tipFlow: 0.55, kScale: 0.75, clampScale: 1.6},
  {id: 'hair-locks', followCfg: 'followHair', tipCfg: 'hairTipLag', touch: 0.58, pressScale: 0.5, tipFlow: 0.3, kScale: 0.95, clampScale: 1.2},
  {id: 'tail', followCfg: 'followTail', tipCfg: 'tailTipLag', touch: 0.55, pressScale: 0.5, kScale: 0.85, clampScale: 1.7},
  {id: 'ahoge', followCfg: 'followAhoge', tipCfg: 'ahogeTipLag', touch: 0.9, pressScale: 0.6, tipFlow: 0.7, kScale: 0.8, clampScale: 1.7},
];

/**
 * @param {Array} parts loader 返回的部件
 * @param {object} P 参数
 * @param {number} quality 网格密度倍率
 */
export function buildScene(parts, P, quality = 1) {
  const byId = new Map(parts.map((p) => [p.id, p]));

  // 先建好每个动件的网格，最后**按 parts 数组顺序**（= 原设计的 z 序）输出 items。
  // 顺序错了会出现"耳朵的影子盖在脸上"这类问题，而且很难看出原因。
  const itemById = new Map();

  // ---------- 主体 ----------
  const bodyPart = byId.get('body');
  const bodyItem = {
    id: 'body',
    part: bodyPart,
    mesh: new SoftMesh({bounds: bodyPart.bounds, cell: MESH_CELL.body * quality, pad: 10}),
    dynamic: true,
    follow: null,
    visible: true,
  };
  // 坐在地上：底部一条 pinned，脚不会滑走
  const b = bodyPart.bounds;
  for (const p of bodyItem.mesh.parts) {
    if (p.y > b.y + b.h * 0.93) p.pinWeight = 0.85;
  }
  itemById.set('body', bodyItem);

  // ---------- 跟随型部件 ----------
  for (const f of FOLLOWERS) {
    const part = byId.get(f.id);
    if (!part) continue;
    const mesh = new SoftMesh({
      bounds: part.bounds,
      cell: (MESH_CELL[f.id] || 32) * quality,
      pad: 8,
    });
    mesh.touchScale = f.touch ?? 1;
    mesh.pressScale = f.pressScale ?? 1;
    mesh.tipFlow = f.tipFlow ?? 0;
    mesh.kScale = f.kScale ?? 1;
    mesh.clampScale = f.clampScale ?? 1;

    // 找出「离根部最远」的点：根跟得紧、尖滞后多，甩动就是从这来的
    let maxDist = 1;
    const dist = new Map();
    for (const p of mesh.parts) {
      const d = rootDistance(f.id, p.ox, p.oy, bodyPart.bounds);
      dist.set(p, d);
      if (d > maxDist) maxDist = d;
    }
    for (const p of mesh.parts) {
      p.rootT = Math.min(1, dist.get(p) / maxDist);
      // 父级采样始终使用这颗质点的静止坐标，单元和插值权重可一次求出。
      p.bodyStencil = dispStencil(bodyItem.mesh, p.ox, p.oy);
    }

    if (f.pinBottom) {
      const pb = f.pinBottom;
      for (const p of mesh.parts) {
        if (p.y > part.bounds.y + part.bounds.h * 0.75) p.pinWeight = Math.max(p.pinWeight, pb);
      }
    }

    itemById.set(f.id, {
      id: f.id,
      part,
      mesh,
      dynamic: true,
      follow: 'body',
      followCfg: f.followCfg ?? null,
      followWeight: f.followWeight ?? null,
      tipCfg: f.tipCfg ?? null,
      visible: true,
    });
  }

  // ---------- 按 z 序组装 ----------
  const items = parts.map((p) => itemById.get(p.id) || {id: p.id, part: p, mesh: null, dynamic: false, visible: true});

  return {items, body: bodyItem};
}

/** 根点距离：不同部件按几何特点选择"根部"参考位置 */
function rootDistance(id, x, y, bodyBounds) {
  switch (id) {
    case 'hair-wings':
    case 'hair-locks': {
      // 头发：从头顶往下越来越"尖"
      return Math.max(0, y - 200);
    }
    case 'ears': {
      // 耳朵：从左耳根到右耳根都算根，越往上越远
      return Math.max(0, 420 - y);
    }
    case 'tail': {
      // 尾巴：根部在左下（贴身体那侧）
      return Math.hypot(x - 470, y - 760) * -1 + 800 - y * 0.15;
    }
    case 'ahoge': {
      // 呆毛：根部在下方
      return Math.max(0, 262 - y);
    }
    default:
      return 0;
  }
}
