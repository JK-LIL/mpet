import {clamp} from './util.js';

/**
 * physics.js —— 软体物理内核
 *
 * 用 PBD（Position Based Dynamics）+ Verlet 积分。
 * 选它的理由：大形变下不会炸，约束迭代次数就是"软硬"旋钮，
 * 而且"手指按下去"这种局部强位移正是 PBD 擅长的。
 *
 * 每个部件是一张矩形网格（质点 + 三种约束）：
 *   structural  相邻横纵 —— 决定整体形状
 *   shear       对角线   —— 决定抗剪切（不然会塌成平行四边形）
 *   bend        隔一个点 —— 决定弯曲刚度（毛发/尾巴的柔软度主要靠它）
 *
 * 所有坐标都是 1280×900 设计稿世界坐标。
 */

export class Particle {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    this.px = x;
    this.py = y;
    this.ox = x; // 静止位置（世界坐标）
    this.oy = y;
    this.pinned = false;
    this.pinWeight = 0; // 0=自由, 1=完全钉住
    this.tx = x; // 目标位置（呼吸等驱动）
    this.ty = y;
    this.tWeight = 0;
    this.hit = 0; // 本帧被指针影响了多少（调试用）
  }
}

export class SoftMesh {
  /**
   * @param {object} opt
   * @param {{x:number,y:number,w:number,h:number}} opt.bounds 网格覆盖范围（世界坐标）
   * @param {number} opt.cell 目标格子边长（越小越精细、越慢）
   * @param {number} opt.pad 向外扩的边距
   */
  constructor({bounds, cell = 28, pad = 6}) {
    this.bx = bounds.x - pad;
    this.by = bounds.y - pad;
    this.bw = bounds.w + pad * 2;
    this.bh = bounds.h + pad * 2;

    this.cols = Math.max(2, Math.round(this.bw / cell));
    this.rows = Math.max(2, Math.round(this.bh / cell));
    this.dx = this.bw / this.cols;
    this.dy = this.bh / this.rows;

    this.parts = [];
    this.constraints = [];
    /** 对指针的敏感度：头发这类"覆盖物"应该少自作主张，多跟着头走 */
    this.touchScale = 1;
    /** 刚度倍率：脸的网格要硬一些，别变成橡皮脸 */
    this.kScale = 1;
    /** 位移上限倍率（相对 P.maxPush） */
    this.clampScale = 1;

    const idx = (c, r) => r * (this.cols + 1) + c;

    for (let r = 0; r <= this.rows; r++) {
      for (let c = 0; c <= this.cols; c++) {
        const x = this.bx + c * this.dx;
        const y = this.by + r * this.dy;
        this.parts.push(new Particle(x, y));
      }
    }

    const add = (i, j, kind) => {
      const a = this.parts[i];
      const b = this.parts[j];
      const rest = Math.hypot(b.ox - a.ox, b.oy - a.oy);
      this.constraints.push({i, j, rest, kind});
    };

    for (let r = 0; r <= this.rows; r++) {
      for (let c = 0; c <= this.cols; c++) {
        const i = idx(c, r);
        if (c < this.cols) add(i, idx(c + 1, r), 's');
        if (r < this.rows) add(i, idx(c, r + 1), 's');
        if (c < this.cols && r < this.rows) {
          add(i, idx(c + 1, r + 1), 'x');
          add(idx(c + 1, r), idx(c, r + 1), 'x');
        }
        if (c < this.cols - 1) add(i, idx(c + 2, r), 'b');
        if (r < this.rows - 1) add(i, idx(c, r + 2), 'b');
      }
    }
  }

  /** 世界坐标 → 最近的网格行列 */
  locate(x, y) {
    const c = clamp(Math.round((x - this.bx) / this.dx), 0, this.cols);
    const r = clamp(Math.round((y - this.by) / this.dy), 0, this.rows);
    return {c, r};
  }

  /** 把某片区域内的质点权重设为 pin（1=完全不动） */
  pinCircle(x, y, radius, weight = 1) {
    for (const p of this.parts) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < radius) {
        const w = weight * (1 - d / radius);
        p.pinWeight = Math.max(p.pinWeight, w);
      }
    }
  }

  /** 把某片区域内的质点钉在静止位置（比较硬，用于根部） */
  pinRest(x0, y0, x1, y1, weight = 1) {
    for (const p of this.parts) {
      if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) {
        p.pinWeight = Math.max(p.pinWeight, weight);
      }
    }
  }

  reset() {
    for (const p of this.parts) {
      p.x = p.px = p.ox;
      p.y = p.py = p.oy;
      p.tx = p.ox;
      p.ty = p.oy;
      p.tWeight = 0;
      p.hit = 0;
    }
  }

  /**
   * 一步积分 + 约束求解。
   * @param {number} dt 秒
   * @param {object} P  参数
   * @param {object|null} pointer 手指（有则参与求解，让凹陷每轮都被维持住）
   */
  step(dt, P, pointer = null) {
    const g = P.gravity;
    const damp = 1 - P.damping;
    const xmax = 1400;
    const ymax = 1000;

    // ---- Verlet 积分 ----
    for (const p of this.parts) {
      if (p.pinWeight >= 1) {
        p.px = p.x;
        p.py = p.y;
        continue;
      }
      let vx = (p.x - p.px) * damp;
      let vy = (p.y - p.py) * damp;
      // 限速，防止拖拽后飞出去
      const sp = Math.hypot(vx, vy);
      const cap = P.maxSpeed * dt;
      if (sp > cap) {
        vx *= cap / sp;
        vy *= cap / sp;
      }
      p.px = p.x;
      p.py = p.y;
      p.x += vx;
      p.y += vy + g * dt * dt;
      // 边界夹住，避免网格跑到画面外
      p.x = clamp(p.x, -400, xmax);
      p.y = clamp(p.y, -400, ymax);
    }

    // ---- 约束迭代 ----
    const iters = P.iterations;
    for (let it = 0; it < iters; it++) {
      this._solveDistance(P);
      this._solvePins();
    }

    // 目标位姿（头姿态 / 父级跟随）每个子步只拉一次。
    // 如果也跟着迭代重复，权重 0.34 × 4 次 ≈ 81%，手指根本按不出坑。
    this._solveTargets(P);
    this._solvePins();

    // ---- 手指接触 ----
    // 每个子步只施加一次，而且放在约束/目标之后：
    // 这样按下去的形变才不会被目标位姿立刻拉回去。
    // （之前写在迭代里，等于被放大 iterations × substeps 次，
    //  手指一拖就把整只拖走 —— 那就是"往下摸直接崩"的根因。）
    if (pointer && pointer.active) this.touch(pointer, P);

    // ---- 位移安全阀 ----
    // 以"目标位姿"（tx,ty：头部姿态 / 父级位移 + 自身静止位）为中心，
    // 把每个质点夹在 maxPush 之内。拖拽再剧烈也不可能把角色拉出画外。
    this._clampToTarget(P);
  }

  /** 把质点限制在距目标位姿一定范围内 */
  _clampToTarget(P) {
    const lim = Math.max(1, P.maxPush * (this.clampScale ?? 1));
    for (const p of this.parts) {
      const dx = p.x - p.tx;
      const dy = p.y - p.ty;
      const d = Math.hypot(dx, dy);
      if (d > lim) {
        const s = lim / d;
        p.x = p.tx + dx * s;
        p.y = p.ty + dy * s;
      }
    }
  }

  _solveDistance(P) {
    const parts = this.parts;
    const cs = this.constraints;
    for (let k = 0; k < cs.length; k++) {
      const c = cs[k];
      const a = parts[c.i];
      const b = parts[c.j];

      let w = c.kind === 's' ? P.kStruct : c.kind === 'x' ? P.kShear : P.kBend;
      w *= this.kScale;
      if (w > 1) w = 1;
      if (w <= 0) continue;

      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1e-6;
      const diff = (d - c.rest) / d * w;

      const wa = a.pinWeight >= 1 ? 0 : 1 - a.pinWeight;
      const wb = b.pinWeight >= 1 ? 0 : 1 - b.pinWeight;
      const wsum = wa + wb;
      if (wsum <= 0) continue;

      const ax = dx * diff * (wa / wsum);
      const ay = dy * diff * (wa / wsum);
      const bx = dx * diff * (wb / wsum);
      const by = dy * diff * (wb / wsum);

      if (wa > 0) {
        a.x += ax;
        a.y += ay;
      }
      if (wb > 0) {
        b.x -= bx;
        b.y -= by;
      }
    }
  }

  _solveTargets(P) {
    for (const p of this.parts) {
      if (p.tWeight <= 0 || p.pinWeight >= 1) continue;
      const w = p.tWeight;
      p.x += (p.tx - p.x) * w;
      p.y += (p.ty - p.y) * w;
    }
  }

  _solvePins() {
    for (const p of this.parts) {
      if (p.pinWeight <= 0) continue;
      const w = Math.min(1, p.pinWeight);
      p.x += (p.ox - p.x) * w;
      p.y += (p.oy - p.y) * w;
    }
  }

  /**
   * 手指接触：圆内质点被推开，并带上切向摩擦。
   * @returns {number} 受影响质点数的比例
   */
  touch(pointer, P) {
    let count = 0;
    const press = pointer.press * this.touchScale;
    if (press <= 0.001) return 0;
    const r = pointer.radius;
    const r2 = r * r;
    for (const p of this.parts) {
      if (p.pinWeight >= 1) continue;
      const dx = p.x - pointer.x;
      const dy = p.y - pointer.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) {
        p.hit *= 0.85;
        continue;
      }
      const d = Math.sqrt(d2) || 1e-6;
      // 距离中心越近推得越狠；用平方让中心更"硬"
      const falloff = 1 - d / r;
      const pushLen = Math.min(P.maxPush, falloff * falloff * press * P.pressForce);
      const nx = dx / d;
      const ny = dy / d;
      p.x += nx * pushLen;
      p.y += ny * pushLen;
      // 切向摩擦：皮肤被拖着走
      // 注意：摩擦也必须乘以 touchScale，否则头发会被整片拖走、露出底下的头
      if (pointer.dragging) {
        const fr = falloff * P.friction * this.touchScale;
        const cap = P.maxPush * 0.6;
        let dx2 = pointer.vx * fr;
        let dy2 = pointer.vy * fr;
        const len2 = Math.hypot(dx2, dy2);
        if (len2 > cap) {
          dx2 *= cap / len2;
          dy2 *= cap / len2;
        }
        p.x += dx2;
        p.y += dy2;
      }
      p.hit = Math.min(1, falloff * 1.6);
      count++;
    }
    return count / this.parts.length;
  }

  /** 把网格整体位移场清掉（重置用） */
  get displacement() {
    let mx = 0;
    let my = 0;
    for (const p of this.parts) {
      mx = Math.max(mx, Math.abs(p.x - p.ox));
      my = Math.max(my, Math.abs(p.y - p.oy));
    }
    return {x: mx, y: my};
  }
}
