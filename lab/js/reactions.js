import {clamp} from './util.js';

// CSS 像素和秒：与镜头、设备像素比、物理子步无关。
const RUB_SPEED = 345;
const RUB_AVERAGE = 240;
const RUB_LEG = 20;
const RUB_TURN = 11;
const RUB_GAP = 0.31;
const RUB_LEG_TIME = 0.29;

/** 每笔记录转向前的最远点，零碎的来回抖动不能凑成完整一笔。 */
export class TailRub {
  constructor() {
    this.reset();
  }

  reset() {
    this.prev = null;
    this.leg = null;
    this.streak = [];
    this.lastContact = -Infinity;
  }

  sample(x, y, t, contact) {
    const previous = this.prev;
    this.prev = {x, y, t};
    if (contact) {
      if (t - this.lastContact > RUB_GAP) {
        this.leg = null;
        this.streak = [];
      }
      this.lastContact = t;
    }
    if (!previous || t <= previous.t || t - previous.t > RUB_LEG_TIME || t - this.lastContact > RUB_GAP) {
      this.leg = null;
      this.streak = [];
      return false;
    }
    const dx = x - previous.x;
    const dy = y - previous.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.1) return false;
    const fastSample = distance >= 6 && distance / (t - previous.t) >= RUB_SPEED;

    if (!this.leg || t - this.leg.start.t > RUB_LEG_TIME) {
      if (this.leg) this.streak = [];
      this.leg = {start: previous, peak: previous, reach: 0, ux: dx / distance, uy: dy / distance, contact: false, fast: false};
    }
    const leg = this.leg;
    const along = (x - leg.start.x) * leg.ux + (y - leg.start.y) * leg.uy;
    if (along >= leg.reach) {
      leg.peak = this.prev;
      leg.reach = along;
      leg.contact ||= contact;
      leg.fast ||= fastSample;
      return false;
    }

    if (leg.reach - along < RUB_TURN || dx * leg.ux + dy * leg.uy > 0) {
      leg.contact ||= contact;
      return false;
    }
    const duration = leg.peak.t - leg.start.t;
    const average = duration > 0 ? leg.reach / duration : 0;
    const fastLeg = average >= RUB_SPEED || (leg.fast && average >= RUB_AVERAGE);
    if (leg.reach >= RUB_LEG && fastLeg) {
      this.streak.push(leg.contact);
      if (this.streak.length > 3) this.streak.shift();
    } else {
      this.streak = [];
    }
    const rx = x - leg.peak.x;
    const ry = y - leg.peak.y;
    const reach = Math.hypot(rx, ry);
    this.leg = {start: leg.peak, peak: this.prev, reach, ux: rx / reach, uy: ry / reach, contact, fast: fastSample};
    // 至少三笔，最近三笔中至少两笔摸到当前显示的尾巴。躲闪后可容忍一笔落空。
    const fastTurn = fastSample || reach / (t - leg.peak.t) >= RUB_SPEED;
    return this.streak.length === 3 && this.streak.filter(Boolean).length >= 2 &&
      t - this.lastContact < 0.13 && fastTurn;
  }
}

const REST_TAIL = {angle: 0, down: 0, root: 0};
const DODGE_POSES = [
  {angle: -0.58, down: 30}, {angle: -0.72, down: 125}, {angle: -0.82, down: 115},
  {angle: -0.49, down: -90}, {angle: -0.16, down: -138}, {angle: -0.28, down: 130},
  {angle: 0.29, down: -42}, {angle: 0.23, down: 45}, {angle: 0.08, down: 105},
  {angle: -0.53, down: 94, root: 48}, {angle: -0.24, down: -100, root: -43},
];

function mixTail(from, to, t) {
  return {
    angle: from.angle + (to.angle - from.angle) * t,
    down: from.down + (to.down - from.down) * t,
    root: from.root + (to.root - from.root) * t,
  };
}

function tailPoint(x, y, pose) {
  const dx = x - 485;
  const dy = y - 735;
  const distance = Math.hypot(dx, dy);
  const t = clamp((distance - 82) / 420, 0, 1);
  const bend = t * t * (3 - 2 * t);
  const short = clamp((distance - 28) / 126, 0, 1);
  const root = short * short * (3 - 2 * short) * (1 - bend);
  const angle = bend * pose.angle;
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  return {x: 485 + dx * cs - dy * sn, y: 735 + dx * sn + dy * cs + bend * pose.down + root * pose.root};
}

function insideTailView(x, y, view) {
  return x > view.left && x < view.right && y > view.top && y < view.bottom;
}

// 只在建网格后做一次稀疏轮廓缓存。用与渲染一致的三角形插值，避免弯曲较大时误判。
function tailSamples(item) {
  const {bounds, hit} = item.part;
  const {bx, by, dx, dy, cols, rows} = item.mesh;
  const points = [];
  const step = Math.max(1, Math.round(Math.max(hit.w, hit.h) / 23));
  for (let row = 0; row < hit.h; row += step) {
    for (let col = 0; col < hit.w; col += step) {
      if (hit.data[row * hit.w + col] < 32) continue;
      const x = bounds.x + col * bounds.w / Math.max(1, hit.w - 1);
      const y = bounds.y + row * bounds.h / Math.max(1, hit.h - 1);
      const c = clamp(Math.floor((x - bx) / dx), 0, cols - 1);
      const r = clamp(Math.floor((y - by) / dy), 0, rows - 1);
      const u = clamp((x - bx) / dx - c, 0, 1);
      const v = clamp((y - by) / dy - r, 0, 1);
      const index = r * (cols + 1) + c;
      const lower = u + v <= 1;
      points.push({
        a: lower ? index : index + cols + 2,
        b: index + 1,
        c: index + cols + 1,
        wa: lower ? 1 - u - v : u + v - 1,
        wb: lower ? u : 1 - v,
        wc: lower ? v : 1 - u,
        // 只在原本可能露出的中上段抽点检查隐藏程度。
        exposed: x > 700 && y < 700 && (row + col * 2) % (step * 5) === 0,
      });
    }
  }
  return points;
}

// 用候选姿态的网格反查命中掩码，与画面上的尾巴命中规则一致。
function coversTail(mesh, vertices, part, x, y) {
  const {bounds: b, hit: h} = part;
  for (const {a, b: j, c} of mesh.triangles) {
    const p = vertices[a], q = vertices[j], r = vertices[c];
    if (x < Math.min(p.x, q.x, r.x) || x > Math.max(p.x, q.x, r.x) ||
        y < Math.min(p.y, q.y, r.y) || y > Math.max(p.y, q.y, r.y)) continue;
    const ux = q.x - p.x, uy = q.y - p.y;
    const vx = r.x - p.x, vy = r.y - p.y;
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-6) continue;
    const s = ((x - p.x) * vy - (y - p.y) * vx) / det;
    const t = (ux * (y - p.y) - uy * (x - p.x)) / det;
    if (s < -1e-6 || t < -1e-6 || s + t > 1.000001) continue;
    const pa = mesh.parts[a], pb = mesh.parts[j], pc = mesh.parts[c];
    const fx = (pa.ox + s * (pb.ox - pa.ox) + t * (pc.ox - pa.ox) - b.x) / b.w * (h.w - 1);
    const fy = (pa.oy + s * (pb.oy - pa.oy) + t * (pc.oy - pa.oy) - b.y) / b.h * (h.h - 1);
    if (fx >= 0 && fy >= 0 && fx <= h.w - 1 && fy <= h.h - 1 &&
        h.data[Math.round(fy) * h.w + Math.round(fx)] > 24) return true;
  }
  return false;
}

/** 弯曲单独加到 Verlet 的两个位置，物理步前移除。 */
export class TailDodge {
  constructor() {
    this.reset();
  }

  reset() {
    this.pose = null;
    this.current = REST_TAIL;
    this.target = REST_TAIL;
    this.amount = 0;
    this.alert = 0;
    this.samples = [];
    this.item = null;
    this.lastContact = null;
    this.previous = null;
    this.vx = this.vy = 0;
    this.cooldown = this.quiet = 0;
    this.planAt = null;
    this.wasContact = this.needsDodge = this.pausedForChase = false;
    this.poseHold = this.stillTime = 0;
    this.canCorrect = false;
  }

  clear(mesh) {
    for (const p of mesh.parts) {
      if (!p.dodgeX && !p.dodgeY) continue;
      p.x -= p.dodgeX;
      p.y -= p.dodgeY;
      p.px -= p.dodgeX;
      p.py -= p.dodgeY;
      p.dodgeX = p.dodgeY = 0;
    }
  }

  measure(mesh, pose, pointer, ahead, view, options = {}) {
    const vertices = options.current ? mesh.parts : mesh.parts.map((p) => {
      const q = tailPoint(p.ox, p.oy, pose);
      return {x: q.x + p.x - p.ox - (p.dodgeX || 0), y: q.y + p.y - p.oy - (p.dodgeY || 0)};
    });
    let gap = Infinity;
    let future = Infinity;
    let overflow = 0;
    let visible = 0;
    let checked = 0;
    let visibilityChecks = 0;
    for (const point of this.samples) {
      const {a, b, c, wa, wb, wc, exposed} = point;
      const x = vertices[a].x * wa + vertices[b].x * wb + vertices[c].x * wc;
      const y = vertices[a].y * wa + vertices[b].y * wb + vertices[c].y * wc;
      const d = (x - pointer.x) ** 2 + (y - pointer.y) ** 2;
      const next = (x - ahead.x) ** 2 + (y - ahead.y) ** 2;
      // 当前真有无遮挡的尾羽才算被追上。只对手指附近的少量点做命中回调。
      if ((d < gap || next < future) && (!options.seen ||
        Math.min(d, next) > 135 ** 2 || visibilityChecks++ >= 12 || options.seen(x, y))) {
        gap = Math.min(gap, d);
        future = Math.min(future, next);
      }
      overflow = Math.max(overflow, view.left - x, x - view.right, view.top - y, y - view.bottom);
      if (exposed && options.occluded && checked < 10) {
        checked++;
        if (insideTailView(x, y, view) && !options.occluded(x, y)) visible++;
      }
    }
    const covered = options.clearPart && coversTail(mesh, vertices, options.clearPart, pointer.x, pointer.y);
    return {gap: Math.sqrt(gap), future: Math.sqrt(future), overflow, visible, covered};
  }

  plan(mesh, pointer, ahead, view, scale, radius, danger, occluded, clearPart) {
    const options = {occluded, clearPart};
    const choices = [this.target, this.current].filter((pose) => pose !== REST_TAIL);
    for (const pose of DODGE_POSES) {
      choices.push(mixTail(REST_TAIL, {...pose, root: pose.root ?? 0}, scale));
    }
    if (clearPart) {
      // 标准姿态都可能盖住同一片尾羽，停稳后允许再向下收一截。
      choices.push(mixTail(REST_TAIL, {angle: -0.72, down: 195, root: 0}, scale));
    }
    const rootDistance = Math.hypot(pointer.x - 485, pointer.y - 735);
    if (rootDistance < 230) {
      const sign = pointer.y < 743 ? 1 : -1;
      choices.push({angle: -0.24 * scale, down: 25 * sign * scale, root: 48 * sign * scale});
    }
    let best = clearPart ? null : this.target;
    let bestScore = -Infinity;
    for (const pose of choices) {
      const end = this.measure(mesh, pose, pointer, ahead, view, options);
      if (clearPart && (end.covered || end.gap < radius * 0.28)) continue;
      const half = this.measure(mesh, mixTail(this.current, pose, 0.52), pointer, ahead, view);
      const early = this.measure(mesh, mixTail(this.current, pose, 0.24), pointer, ahead, view);
      const startOverlap = Math.max(0, radius - danger);
      const crossing = Math.max(0, radius - half.gap - startOverlap * 0.45,
        radius - early.gap - startOverlap * 0.8);
      const travel = Math.abs(pose.angle - this.current.angle) * 105 +
        Math.abs(pose.down - this.current.down) * 0.4 + Math.abs(pose.root - this.current.root) * 0.25;
      const clearance = Math.min(radius * 1.8, end.gap) * 1.45;
      const anticipation = Math.min(radius * 1.25, end.future) * 0.45;
      const visibility = end.visible * 2.1 - (occluded && end.visible === 0 ? 16 : 0);
      const overflow = Math.max(end.overflow, half.overflow, early.overflow);
      const score = clearance + anticipation + visibility - overflow * 8 - crossing * 2 - travel * 0.22;
      if (score > bestScore) {
        bestScore = score;
        best = pose;
      }
    }
    return best;
  }

  /** 在上一帧的姿态还在网格上时调用，返回偏头/竖耳用的警觉度。 */
  track(item, pointer, dt, view, scale, contact, isVisible, occludedAt) {
    if (!item?.mesh || !item.part.hit || item.visible === false || scale <= 0) {
      this.target = REST_TAIL;
      this.alert = this.quiet = this.cooldown = 0;
      this.wasContact = this.needsDodge = this.pausedForChase = false;
      this.poseHold = this.stillTime = 0;
      this.canCorrect = false;
      this.previous = this.lastContact = this.planAt = null;
      return 0;
    }
    if (item !== this.item) {
      this.reset();
      this.item = item;
      this.samples = tailSamples(item);
    }
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.poseHold = Math.max(0, this.poseHold - dt);
    if (!pointer.active) {
      this.target = REST_TAIL;
      this.previous = this.lastContact = this.planAt = null;
      this.vx = this.vy = this.alert = this.quiet = this.cooldown = 0;
      this.wasContact = this.needsDodge = this.pausedForChase = false;
      this.poseHold = this.stillTime = 0;
      this.canCorrect = false;
      return 0;
    }
    const css = view.worldPerCss ?? 1.8;
    const radius = clamp(css * 15, 25, 56);
    const scope = clamp(scale, 0, 1);
    const prev = this.previous ?? pointer;
    const unit = 1 / Math.max(0.008, dt);
    const ease = 1 - Math.exp(-dt * 18);
    this.vx += (clamp((pointer.x - prev.x) * unit, -1500, 1500) - this.vx) * ease;
    this.vy += (clamp((pointer.y - prev.y) * unit, -1500, 1500) - this.vy) * ease;
    this.previous = {x: pointer.x, y: pointer.y};
    const ahead = {x: pointer.x + clamp(this.vx * 0.065, -radius, radius),
      y: pointer.y + clamp(this.vy * 0.065, -radius, radius)};
    if (contact) this.lastContact = this.previous;
    if (contact && !this.wasContact) {
      this.needsDodge = true;
      // 快速追上时短暂停一下，给连续折返留时间，随后还会再次躲避。
      if (this.planAt && !this.pausedForChase && Math.hypot(this.vx, this.vy) / css > 165) {
        this.target = this.current;
        this.poseHold = Math.max(this.poseHold, 0.32);
        this.pausedForChase = true;
      }
    }
    this.wasContact = contact;
    if (!this.lastContact) return 0;

    const movement = this.planAt ? Math.hypot(pointer.x - this.planAt.x, pointer.y - this.planAt.y) : Infinity;
    if (contact || movement <= radius * 0.6) this.quiet = 0;
    else this.quiet += dt;

    // 一个节拍内先处理追上，再试探回程；单纯离开不会被未命中的追踪占去节拍。
    const moved = movement > radius * 0.28;
    const engaged = this.target !== REST_TAIL || this.amount > 0.025;
    if (this.cooldown <= 0 && (this.needsDodge || engaged && moved)) {
      this.cooldown = 0.085;
      const near = this.measure(item.mesh, this.current, pointer, ahead, view, {current: true, seen: isVisible});
      if (contact || near.gap < radius * 0.76 || near.future < radius * 0.68) {
        if (this.poseHold > 0) return this.alert;
        this.target = this.plan(item.mesh, pointer, ahead, view, scope, radius, near.gap, occludedAt);
        this.canCorrect = this.planAt !== null && (moved || this.canCorrect);
        this.stillTime = 0;
        this.planAt = this.previous;
        this.poseHold = 0.24;
        this.pausedForChase = false;
        this.quiet = 0;
      } else if (engaged && this.quiet > 0.17) {
        const probe = mixTail(this.current, REST_TAIL, 0.36);
        const next = this.measure(item.mesh, probe, pointer, ahead, view);
        if (next.gap > radius * 1.15 && next.future > radius && !next.overflow) {
          const small = Math.abs(probe.angle) < 0.035 && Math.abs(probe.down) < 12 && Math.abs(probe.root) < 10;
          const rest = small ? this.measure(item.mesh, REST_TAIL, pointer, ahead, view) : null;
          this.target = rest && rest.gap > radius * 1.5 && rest.future > radius * 1.25 && !rest.overflow
            ? REST_TAIL : probe;
        } else {
          // 上一段试探还没走完、手指又移到回程上，停住而不是完成上一个目标。
          this.target = this.current;
        }
      }
      this.needsDodge = false;
    }
    const settled = Math.abs(this.current.angle - this.target.angle) < 0.02 &&
      Math.abs(this.current.down - this.target.down) < 4 && Math.abs(this.current.root - this.target.root) < 4;
    if (this.canCorrect && this.poseHold <= 0 && settled && contact && !moved &&
        Math.hypot(this.vx, this.vy) / css < 20 && isVisible?.(pointer.x, pointer.y)) {
      this.stillTime += dt;
      // 连续折返时仍保留追蹭窗口；停住仍压着尾羽才换姿一次。
      if (this.stillTime >= 0.16) {
        this.canCorrect = false;
        const near = this.measure(item.mesh, this.current, pointer, pointer, view, {current: true});
        const escape = this.plan(item.mesh, pointer, pointer, view, scope, radius, near.gap, occludedAt, item.part);
        if (escape) {
          this.target = escape;
          this.planAt = this.previous;
          this.poseHold = 0.24;
        }
      }
    } else {
      this.stillTime = 0;
    }
    this.alert = this.target !== REST_TAIL || this.amount > 0.025 ? 1 : 0;
    return this.alert;
  }

  update(mesh, dt) {
    if (!mesh || this.current === REST_TAIL && this.target === REST_TAIL) return;
    const retreat = Math.abs(this.target.angle) * 90 + Math.abs(this.target.down) + Math.abs(this.target.root) <
      Math.abs(this.current.angle) * 90 + Math.abs(this.current.down) + Math.abs(this.current.root);
    this.current = mixTail(this.current, this.target, 1 - Math.exp(-dt * (retreat ? 8 : 15)));
    const pose = this.current;
    this.amount = clamp(Math.max(Math.abs(pose.angle) / 0.65, Math.abs(pose.down) / 110, Math.abs(pose.root) / 48), 0, 1);
    if (this.target === REST_TAIL && this.amount < 0.002) {
      this.current = REST_TAIL;
      this.amount = 0;
      this.pose = null;
      return;
    }
    this.pose = pose;
    for (const p of mesh.parts) {
      const q = tailPoint(p.ox, p.oy, pose);
      p.dodgeX = q.x - p.ox;
      p.dodgeY = q.y - p.oy;
      p.x += p.dodgeX;
      p.y += p.dodgeY;
      p.px += p.dodgeX;
      p.py += p.dodgeY;
    }
  }
}

/**
 * reactions.js —— 被摸之后的性格反应。轻量次级动作只往质点加小位移，
 * 留给下一步约束化解；尾巴躲闪由独立的姿态控制。
 */
export class Reactions {
  constructor() {
    this.energy = 0;
    this.phase = 0;
    this.slow = 0;
    this.idleAmp = 2.6;
  }

  update({items, pointer, dt, P, mood}) {
    const hairSway = P?.hairSway ?? 1;
    const moving = pointer.active && pointer.dragging && pointer.onHead;
    const target = moving ? clamp(pointer.speed / 750, 0, 1) : 0;
    const tailMode = clamp(mood.tailAmt, 0, 1);
    const idle = this.idleAmp;

    this.energy += (target - this.energy) * (target > this.energy ? 0.12 : 0.025);
    if (moving) this.energy = Math.max(this.energy, 0.18);
    this.phase += dt * (6 + this.energy * 5);
    this.slow += dt * 0.9;
    const e = this.energy;

    for (const it of items) {
      if (!it.dynamic || !it.follow) continue;
      for (const p of it.mesh.parts) {
        const t = p.rootT ?? 0;
        switch (it.id) {
          case 'tail':
            p.x += Math.sin(this.slow + t * 2.1) * idle * 0.9 * t * (1 - tailMode);
            p.y += Math.cos(this.slow * 0.7 + t * 2.1) * idle * 0.35 * t * (1 - tailMode);
            break;
          case 'ears':
            p.y += Math.sin(this.slow * 1.2 + t * 1.4) * idle * 0.35 * t;
            p.y += Math.sin(this.phase * 1.3 + t * 1.7) * e * 0.55 * t;
            break;
          case 'ahoge':
            p.x += Math.sin(this.slow * 1.6 + 0.4) * idle * 1.1 * t;
            p.y += Math.cos(this.slow * 1.9) * idle * 0.4 * t;
            p.x += Math.sin(this.phase * 1.7 + 0.6) * e * 1.5 * t;
            p.y += Math.cos(this.phase * 1.9) * e * 0.5 * t;
            break;
          case 'hair-wings':
          case 'hair-locks': {
            if (e < 0.01) break;
            const amp = e * (it.id === 'hair-wings' ? 5 : 3.2) * hairSway;
            const ph = p.ox * 0.013 + p.oy * 0.007;
            p.x += Math.sin(this.phase * 0.95 + ph + t * 2.8) * amp * t;
            p.y += Math.cos(this.phase * 0.72 + ph * 0.8 + t * 2) * amp * 0.35 * t;
            break;
          }
        }
      }
    }
  }

  reset() {
    this.energy = 0;
    this.phase = 0;
    this.slow = 0;
  }
}
