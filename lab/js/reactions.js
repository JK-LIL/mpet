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

function tailOffset(x, y, amount, pose) {
  const dx = x - 485;
  const dy = y - 735;
  const t = clamp((Math.hypot(dx, dy) - 96) / 405, 0, 1);
  const bend = t * t * (3 - 2 * t) * amount;
  const angle = bend * pose.angle;
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  return {x: dx * (cs - 1) - dy * sn, y: dx * sn + dy * (cs - 1) + bend * pose.down};
}

const DODGE_POSES = [
  {angle: -0.58, down: 28}, {angle: -0.78, down: 33},
  {angle: -0.82, down: 115}, {angle: -0.49, down: -100},
  {angle: -0.18, down: -125}, {angle: 0.30, down: -23},
  {angle: 0.28, down: 60}, {angle: 0.08, down: 105},
];

/**
 * 从尾根向尾尖逐渐增加弯曲。偏移同时加到 Verlet 的两个位置，
 * 下个物理步前移除，约束只求解局部软体，弯曲保持自己的姿势。
 */
export class TailDodge {
  constructor() {
    this.pose = null;
    this.amount = 0;
    this.velocity = 0;
  }

  clear(mesh) {
    for (const p of mesh.parts) {
      if (p.dodgeX === undefined) continue;
      p.x -= p.dodgeX;
      p.y -= p.dodgeY;
      p.px -= p.dodgeX;
      p.py -= p.dodgeY;
      p.dodgeX = p.dodgeY = 0;
    }
  }

  /** 在尾羽真实轮廓上选能让触点净空、并留在视口内的弧线。 */
  choose(contact, view, part, scale) {
    if (!part.hit) return;
    const {bounds, hit} = part;
    const pixels = [];
    for (let row = 0; row < hit.h; row += 3) {
      for (let col = 0; col < hit.w; col += 3) {
        if (hit.data[row * hit.w + col] <= 24) continue;
        pixels.push({x: bounds.x + col / (hit.w - 1) * bounds.w, y: bounds.y + row / (hit.h - 1) * bounds.h});
      }
    }
    let bestScore = -Infinity;
    for (const pose of DODGE_POSES) {
      let clearance = Infinity;
      let overflow = 0;
      for (const p of pixels) {
        const d = tailOffset(p.x, p.y, scale, pose);
        const x = p.x + d.x;
        const y = p.y + d.y;
        clearance = Math.min(clearance, (x - contact.x) ** 2 + (y - contact.y) ** 2);
        overflow = Math.max(overflow, view.left - x, x - view.right, view.top - y, y - view.bottom);
      }
      const score = Math.min(110, Math.sqrt(clearance)) - overflow * 6 - Math.abs(pose.angle) * 14;
      if (score > bestScore) {
        this.pose = pose;
        bestScore = score;
      }
    }
  }

  update(mesh, dt, target) {
    if (!mesh || !this.pose) return;
    // 快速收走，放开时慢一点，带一小段回弹。
    const decay = Math.exp(-dt * (target > 0 ? 26 : 9));
    if (target > 0) {
      this.amount = target + (this.amount - target) * decay;
      this.velocity = 0;
    } else {
      const w = 18;
      const cs = Math.cos(w * dt);
      const sn = Math.sin(w * dt);
      const a = this.amount;
      const b = (this.velocity + 9 * a) / w;
      this.amount = decay * (a * cs + b * sn);
      this.velocity = decay * (w * (-a * sn + b * cs) - 9 * (a * cs + b * sn));
      this.amount = Math.max(-0.065, this.amount);
    }
    if (target === 0 && Math.abs(this.amount) < 0.001 && Math.abs(this.velocity) < 0.025) {
      this.amount = this.velocity = 0;
      this.pose = null;
      return;
    }
    const a = clamp(this.amount, -0.065, 1);
    for (const p of mesh.parts) {
      const d = tailOffset(p.ox, p.oy, a, this.pose);
      p.dodgeX = d.x;
      p.dodgeY = d.y;
      p.x += d.x;
      p.y += d.y;
      p.px += d.x;
      p.py += d.y;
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
