import {clamp} from './util.js';

/**
 * reactions.js —— 被摸之后的"性格反应"
 *
 * 物理只负责"形变"，这里负责"表情"。被摸的时候如果只有一块肉凹下去，
 * 那是橡皮，不是宠物。所以要加：
 *   - 耳朵抖一下
 *   - 尾巴摆起来（越摸越摆）
 *   - 呆毛跟着晃
 *   - 头发（两侧长发 + 中分刘海）起波浪、发梢滞后
 *
 * 实现很省：直接往质点坐标上加位移（Verlet 里等价于给速度），
 * 剩下的交给约束求解自己化解。
 */

export class Reactions {
  constructor() {
    this.energy = 0; // 0~1：摸头强度
    this.phase = 0; // 摆动相位（被摸时用）
    this.slow = 0; // 平时呼吸般的慢相位
    this.idleAmp = 2.6; // 平时的活气幅度
  }

  /**
   * @param {object} ctx {items, pointer, dt, P}
   */
  update({items, pointer, dt, P}) {
    const hairSway = P?.hairSway ?? 1;
    const moving = pointer.active && pointer.dragging;
    const speed = Math.hypot(pointer.vx || 0, pointer.vy || 0);
    const target = moving ? clamp(speed / 6, 0, 1) : 0;

    // 越摸越兴奋，松手后慢慢平息
    const k = target > this.energy ? 0.12 : 0.025;
    this.energy += (target - this.energy) * k;
    if (moving) this.energy = Math.max(this.energy, 0.18);

    this.phase += dt * (6 + this.energy * 5);
    this.slow += dt * 0.9;

    // 平时也有一点点活气：尾巴慢慢摆、呆毛轻轻晃。
    // 只驱动尾巴/耳朵/呆毛这些小网格，身体和刘海保持静止绘制，几乎不花性能。
    const idle = this.idleAmp;
    const e = this.energy;

    for (const it of items) {
      if (!it.dynamic || !it.follow) continue;
      const mesh = it.mesh;
      if (!mesh) continue;
      const isTail = it.id === 'tail';
      const isEar = it.id === 'ears';
      const isAhoge = it.id === 'ahoge';
      if (!isTail && !isEar && !isAhoge) continue;

      for (const p of mesh.parts) {
        const t = p.rootT ?? 0;
        if (isTail) {
          p.x += Math.sin(this.slow + t * 2.1) * idle * 0.9 * t;
          p.y += Math.cos(this.slow * 0.7 + t * 2.1) * idle * 0.35 * t;
        } else if (isAhoge) {
          p.x += Math.sin(this.slow * 1.6 + 0.4) * idle * 1.1 * t;
          p.y += Math.cos(this.slow * 1.9) * idle * 0.4 * t;
        } else if (isEar) {
          p.y += Math.sin(this.slow * 1.2 + t * 1.4) * idle * 0.35 * t;
        }
        // 头发平时不动：那会强制两个大网格每帧都走变形渲染（手机很贵），
        // 头发的摆动只在摸的时候（下面 energy 分支）出现。
      }
    }

    if (e < 0.01) return;

    for (const it of items) {
      if (!it.dynamic || !it.follow) continue;
      const mesh = it.mesh;
      if (!mesh) continue;

      if (it.id === 'tail') {
        // 尾巴：整条侧向摆，越靠尖幅度越大
        for (const p of mesh.parts) {
          const t = p.rootT ?? 0;
          p.x += Math.sin(this.phase * 0.8 + t * 2.4) * e * 1.9 * t;
        }
      } else if (it.id === 'ears') {
        // 耳朵：小幅度上下抖
        for (const p of mesh.parts) {
          const t = p.rootT ?? 0;
          p.y += Math.sin(this.phase * 1.3 + t * 1.7) * e * 0.55 * t;
        }
      } else if (it.id === 'ahoge') {
        // 呆毛：频率最高、最"没出息"的那根
        for (const p of mesh.parts) {
          const t = p.rootT ?? 0;
          p.x += Math.sin(this.phase * 1.7 + 0.6) * e * 1.5 * t;
          p.y += Math.cos(this.phase * 1.9) * e * 0.5 * t;
        }
      } else if (it.id === 'hair-wings' || it.id === 'hair-locks') {
        // 头发：摸头时沿发束传一波，发梢幅度最大；两侧比中分摆得更凶
        const wings = it.id === 'hair-wings';
        const amp = e * (wings ? 5.0 : 3.2) * hairSway;
        for (const p of mesh.parts) {
          const t = p.rootT ?? 0;
          const ph = p.ox * 0.013 + p.oy * 0.007;
          p.x += Math.sin(this.phase * 0.95 + ph + t * 2.8) * amp * t;
          p.y += Math.cos(this.phase * 0.72 + ph * 0.8 + t * 2.0) * amp * 0.35 * t;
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
