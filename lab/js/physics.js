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
    this.pins = [];
    /** 三角单元（面积约束用）：每个格子拆成两个三角形，保持面积不变形 */
    this.triangles = [];
    /** 对指针拖动的敏感度：头发这类"覆盖物"应该少自作主张，多跟着头走 */
    this.touchScale = 1;
    /** 对指针按压（往角色内侧压）的敏感度 */
    this.pressScale = 1;
    /** 发梢对拖动的额外倍率：根部稳、梢先走，像在梳毛 */
    this.tipFlow = 0;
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

    // 数值 kind：0 结构 / 1 剪切 / 2 弯曲 —— 求解热循环里不再比较字符串。
    const add = (i, j, kind) => {
      const a = this.parts[i];
      const b = this.parts[j];
      const rest = Math.hypot(b.ox - a.ox, b.oy - a.oy);
      this.constraints.push({i, j, rest, kind});
    };

    for (let r = 0; r <= this.rows; r++) {
      for (let c = 0; c <= this.cols; c++) {
        const i = idx(c, r);
        if (c < this.cols) add(i, idx(c + 1, r), 0);
        if (r < this.rows) add(i, idx(c, r + 1), 0);
        if (c < this.cols && r < this.rows) {
          add(i, idx(c + 1, r + 1), 1);
          add(idx(c + 1, r), idx(c, r + 1), 1);
        }
        if (c < this.cols - 1) add(i, idx(c + 2, r), 2);
        if (r < this.rows - 1) add(i, idx(c, r + 2), 2);
      }
    }

    // 面积约束用的三角单元。网格是规则矩形，两个三角形面积相等 = dx*dy/2。
    // 坐标是屏幕坐标（y 向下），所以用有向面积；静止时两个三角形都是正的。
    const restArea = (this.dx * this.dy) / 2;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const i00 = idx(c, r);
        const i10 = idx(c + 1, r);
        const i01 = idx(c, r + 1);
        const i11 = idx(c + 1, r + 1);
        this.triangles.push({a: i00, b: i10, c: i01, rest: restArea});
        this.triangles.push({a: i10, b: i11, c: i01, rest: restArea});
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
    const g = P.gravity * dt * dt;
    const damp = 1 - P.damping;
    const cap = P.maxSpeed * dt;
    const capSq = cap * cap;
    const xmax = 1400;
    const ymax = 1000;
    const pins = this.pins;
    pins.length = 0;

    // ---- Verlet 积分 ----
    for (const p of this.parts) {
      if (p.pinWeight > 0) pins.push(p);
      if (p.pinWeight >= 1) {
        p.px = p.x;
        p.py = p.y;
        continue;
      }
      let vx = (p.x - p.px) * damp;
      let vy = (p.y - p.py) * damp;
      // 限速，防止拖拽后飞出去
      // 正常网格用平方距离比较，只在需要限速时计算长度。
      if (vx * vx + vy * vy > capSq || cap < 0) {
        const sp = Math.hypot(vx, vy);
        vx *= cap / sp;
        vy *= cap / sp;
      }
      p.px = p.x;
      p.py = p.y;
      p.x += vx;
      p.y += vy + g;
      // 边界夹住，避免网格跑到画面外
      p.x = clamp(p.x, -400, xmax);
      p.y = clamp(p.y, -400, ymax);
    }

    // ---- 约束迭代 ----
    const iters = P.iterations;
    const struct = Math.min(1, P.kStruct * this.kScale);
    const shear = Math.min(1, P.kShear * this.kScale);
    const bend = Math.min(1, P.kBend * this.kScale);
    // 钉住权重在一帧内不变：每个子步开始前缓存一次，求解循环里不再逐约束读取。
    const free = this._freeWeights ??= new Float64Array(this.parts.length);
    const parts = this.parts;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].pinWeight;
      free[i] = p >= 1 ? 0 : 1 - p;
    }
    for (let it = 0; it < iters; it++) {
      this._solveDistance(struct, shear, bend, free);
      this._solveAreas(P, free);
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
    if (pointer && pointer.active) {
      this.touch(pointer, P);
      // 接触是"硬加"的位移，会在一帧之内把局部三角形撑大（旧版就是这个问题）。
      // 紧跟着把面积约束再解两次，将撑大的部分收回来 —— 留形变、不留放大镜。
      this._solveAreas(P, free);
      this._solveAreas(P, free);
      this._solvePins();
    }

    // ---- 位移安全阀 ----
    // 以"目标位姿"（tx,ty：头部姿态 / 父级位移 + 自身静止位）为中心，
    // 把每个质点夹在 maxPush 之内。拖拽再剧烈也不可能把角色拉出画外。
    this._clampToTarget(P);
  }

  /** 把质点限制在距目标位姿一定范围内 */
  _clampToTarget(P) {
    const lim = Math.max(1, P.maxPush * (this.clampScale ?? 1));
    const limSq = lim * lim;
    for (const p of this.parts) {
      const dx = p.x - p.tx;
      const dy = p.y - p.ty;
      if (dx * dx + dy * dy > limSq) {
        const s = lim / Math.hypot(dx, dy);
        p.x = p.tx + dx * s;
        p.y = p.ty + dy * s;
      }
    }
  }

  _solveDistance(struct, shear, bend, free) {
    const parts = this.parts;
    const cs = this.constraints;
    const weights = this._kindWeights ??= new Float64Array(3);
    weights[0] = struct;
    weights[1] = shear;
    weights[2] = bend;
    for (let k = 0; k < cs.length; k++) {
      const c = cs[k];
      const w = weights[c.kind];
      if (w <= 0) continue;
      const a = parts[c.i];
      const b = parts[c.j];
      const wa = free[c.i];
      const wb = free[c.j];
      const wsum = wa + wb;
      if (wsum <= 0) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      // 世界坐标有界，不需要 hypot 的溢出/下溢保护。
      const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
      const diff = (d - c.rest) / d * w;
      const daX = dx * diff;
      const daY = dy * diff;

      if (wa > 0) {
        const share = wa / wsum;
        a.x += daX * share;
        a.y += daY * share;
      }
      if (wb > 0) {
        const share = wb / wsum;
        b.x -= daX * share;
        b.y -= daY * share;
      }
    }
  }

  /**
   * 面积保持（PBD）。
   *
   * 距离约束只固定每条边，网格照样能被局部拉大——手指按下去时，粒子沿半径
   * 向外散开，中心那圈三角形面积变大，贴图就被"撑大"成放大镜。
   * 对每个三角单元再加一个面积约束：当前有向面积要回到静止面积。
   * 这是图形学里 2D 软体常用的 cell/volume constraint（Rapier 的 2D soft-body
   * 也把三角形单元作为抗面积变形的单元）。
   */
  _solveAreas(P, free) {
    const kArea = P.kArea;
    if (!(kArea > 0)) return;
    const parts = this.parts;
    const tris = this.triangles;
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti];
      const a = parts[t.a];
      const b = parts[t.b];
      const c = parts[t.c];
      const wa = free[t.a];
      const wb = free[t.b];
      const wc = free[t.c];
      if (wa + wb + wc <= 0) continue;

      const area = ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5;
      // 绝对面积误差（px²）：太大就要缩回去
      const diff = area - t.rest;
      if (Math.abs(diff) < 1e-4) continue;

      // 面积对三个顶点的梯度
      const gax = (b.y - c.y) * 0.5;
      const gay = (c.x - b.x) * 0.5;
      const gbx = (c.y - a.y) * 0.5;
      const gby = (a.x - c.x) * 0.5;
      const gcx = (a.y - b.y) * 0.5;
      const gcy = (b.x - a.x) * 0.5;

      const denom = wa * (gax * gax + gay * gay) + wb * (gbx * gbx + gby * gby) + wc * (gcx * gcx + gcy * gcy);
      if (denom < 1e-9) continue;

      // 一次修正只修 kArea 比例，避免硬压导致抖动
      const lambda = (diff / denom) * Math.min(1, kArea);
      if (!Number.isFinite(lambda)) continue;
      a.x -= lambda * gax * wa;
      a.y -= lambda * gay * wa;
      b.x -= lambda * gbx * wb;
      b.y -= lambda * gby * wb;
      c.x -= lambda * gcx * wc;
      c.y -= lambda * gcy * wc;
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
    for (const p of this.pins) {
      const w = Math.min(1, p.pinWeight);
      p.x += (p.ox - p.x) * w;
      p.y += (p.oy - p.y) * w;
    }
  }

  /**
   * 手指接触。
   *
   * 旧版是"以手指为中心把质点往外推"——那是拿一根棍子戳软体，中心被顶起来，
   * 周围被撑开，局部面积变大，所以看起来像放大镜。
   * 现在拆成两件事：
   *   1) 拖动：接触区跟着手指的位移走（切向摩擦），发梢还有额外倍率；
   *   2) 按压：沿"往角色内侧"的方向轻轻压下去，不是向外鼓。
   * 面积保持约束再把纹理的局部缩放压住。
   *
   * @returns {number} 受影响质点数的比例
   */
  touch(pointer, P) {
    let count = 0;
    const press = pointer.press;
    if (press <= 0.001) return 0;
    const r = pointer.radius;
    const r2 = r * r;
    // 往角色内侧的方向：由 main.js 根据手指相对身体中心的方向算好
    const ix = pointer.inX ?? 0;
    const iy = pointer.inY ?? 1;
    // 按压力度换算成最大下陷；默认 46 → 约 13px，比旧版的 30px 外撑克制得多
    const dentMax = Math.min(P.maxPush, press * P.pressForce * 0.28);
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
      // 距离中心越近权重越大；接触区边缘平滑到 0
      const t = 1 - d / r;
      const falloff = t * t * (3 - 2 * t);

      // 1) 按压：沿固定方向往内侧压（局部整体内移，中心附近的面积基本不变）
      if (this.pressScale > 0) {
        const dent = dentMax * (t * t) * this.pressScale;
        p.x += ix * dent;
        p.y += iy * dent;
      }

      // 2) 拖动：皮毛发跟着手指走；tipFlow 让发梢比发根走得更多
      if (pointer.dragging) {
        const tipMul = 1 + this.tipFlow * (p.rootT ?? 0);
        const fr = falloff * P.friction * this.touchScale * tipMul;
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
