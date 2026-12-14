/**
 * scene.js —— 部件装配成「一套可动骨架」
 *
 * 结构上是父子关系：
 *   body（主体软体，一切的根）
 *     ├─ hair   刘海        → 跟着头走，但有一点点延迟
 *     ├─ ears   双耳        → 根部跟得紧、耳尖滞后最多
 *     ├─ tail   尾巴        → 根跟得紧、尾尖滞后最多
 *     └─ ahoge  呆毛        → 同上
 *
 * 子部件的驱动方式：每帧把「父级在该点的位移」采样出来，作为自己的目标位置
 * （tx,ty），再乘一个跟随权重。权重从根到尖递减，就自然产生了滞后和甩动。
 * 这比写死动画好：摸头时头发耳朵会自己跟上来。
 */

import {SoftMesh} from './physics.js';
import {MESH_CELL} from './config.js';

/** 在软体网格上双线性采样位移场 */
export function sampleDisp(mesh, x, y) {
  const fx = (x - mesh.bx) / mesh.dx;
  const fy = (y - mesh.by) / mesh.dy;
  const c0 = Math.max(0, Math.min(mesh.cols - 1, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(mesh.rows - 1, Math.floor(fy)));
  const c1 = Math.min(mesh.cols, c0 + 1);
  const r1 = Math.min(mesh.rows, r0 + 1);
  const tx = Math.max(0, Math.min(1, fx - c0));
  const ty = Math.max(0, Math.min(1, fy - r0));

  const idx = (c, r) => r * (mesh.cols + 1) + c;
  const p00 = mesh.parts[idx(c0, r0)];
  const p10 = mesh.parts[idx(c1, r0)];
  const p01 = mesh.parts[idx(c0, r1)];
  const p11 = mesh.parts[idx(c1, r1)];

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

  return {x: dx, y: dy};
}

/**
 * @param {Array} parts loader 返回的部件
 * @param {object} P 参数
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
  };
  // 坐在地上：底部一条 pinned，脚不会滑走
  const b = bodyPart.bounds;
  for (const p of bodyItem.mesh.parts) {
    if (p.y > b.y + b.h * 0.93) p.pinWeight = 0.85;
  }
  itemById.set('body', bodyItem);

  // ---------- 跟随型部件 ----------
  const followers = [
    {id: 'hair', cfg: 'followHair', tip: null, touch: 0.3},
    {id: 'ears', cfg: 'followEars', tip: 'earTipLag', touch: 0.45},
    {id: 'tail', cfg: 'followTail', tip: 'tailTipLag', touch: 0.55},
    {id: 'ahoge', cfg: 'followAhoge', tip: 'ahogeTipLag', touch: 0.8},
  ];

  for (const f of followers) {
    const part = byId.get(f.id);
    if (!part) continue;
    const mesh = new SoftMesh({bounds: part.bounds, cell: (MESH_CELL[f.id] || 32) * quality, pad: 8});
    mesh.touchScale = f.touch ?? 1;

    // 找出「离根部最远」的点：根跟得紧、尖滞后多，甩动就是从这来的
    let maxDist = 1;
    const dist = new Map();
    for (const p of mesh.parts) {
      const d = rootDistance(f.id, p.ox, p.oy, bodyPart.bounds);
      dist.set(p, d);
      if (d > maxDist) maxDist = d;
    }
    for (const p of mesh.parts) p.rootT = Math.min(1, dist.get(p) / maxDist);

    itemById.set(f.id, {
      id: f.id,
      part,
      mesh,
      dynamic: true,
      follow: 'body',
      followCfg: f.cfg,
      tipCfg: f.tip,
    });
  }

  // ---------- 按 z 序组装 ----------
  const items = parts.map((p) => itemById.get(p.id) || {id: p.id, part: p, mesh: null, dynamic: false});

  return {items, body: bodyItem};
}

/** 根点距离：不同部件按几何特点选择"根部"参考位置 */
function rootDistance(id, x, y, bodyBounds) {
  switch (id) {
    case 'hair': {
      // 刘海：从头顶往下越来越"尖"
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
      return Math.hypot(x - bodyBounds.x, y - bodyBounds.y);
  }
}
