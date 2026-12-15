import {clamp} from './util.js';

/**
 * reactions.js —— 被摸之后的"性格反应"
 *
 * 物理只负责"形变"，这里负责"表情"。被摸的时候如果只有一块肉凹下去，
 * 那是橡皮，不是宠物。所以要加：
 *   - 耳朵抖一下；摸头 / 摸耳时由 main 的耳朵姿态额外压下去
 *   - 尾巴摆起来（越摸越摆）；摸尾巴时整条尾巴绕着手指卷、摇得更欢
 *   - 呆毛跟着晃
 *   - 头发（两侧长发 + 中分刘海）起波浪、发梢滞后
 *   - 快速抚摸时 main 会伸脖子、闭眼；这里只负责把兴奋度推高、让头发甩起来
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
   * @param {object} ctx {items, pointer, dt, P, mood}
   *   mood.tailAmt 是摸尾巴的强度（已乘面板上的尾巴反应参数）
   */
  update({items, pointer, dt, P, mood}) {
    const hairSway = P?.hairSway ?? 1;
    const moving = pointer.active && pointer.dragging;
    const speed = pointer.speed ?? Math.hypot(pointer.vx || 0, pointer.vy || 0) * 60;
    const target = moving ? clamp(speed / 750, 0, 1) : 0;
    const tailMode = clamp(mood?.tailAmt ?? 0, 0, 1.5);

    // 越摸越兴奋，松手后慢慢平息
    const k = target > this.energy ? 0.12 : 0.025;
    this.energy += (target - this.energy) * k;
    if (moving) this.energy = Math.max(this.energy, 0.18);

    // 摸尾巴时尾巴摆得更急；平时只有轻轻的活气。
    this.phase += dt * (6 + this.energy * 5 + tailMode * 4.5);
    this.slow += dt * 0.9;

    // 平时也有一点点活气：尾巴慢慢摆、呆毛轻轻晃、耳朵微动。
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
          // 摸尾巴的时候耳朵会一颤一颤地听
          if (tailMode > 0.01) p.y += Math.sin(this.phase * 2.1 + t * 2.3) * tailMode * 1.15 * t;
        }
        // 头发平时不动：那会强制两个大网格每帧都走变形渲染（手机很贵），
        // 头发的摆动只在摸的时候（下面 energy 分支）出现。
      }
    }

    if (e < 0.01 && tailMode < 0.01) return;

    for (const it of items) {
      if (!it.dynamic || !it.follow) continue;
      const mesh = it.mesh;
      if (!mesh) continue;

      if (it.id === 'tail') {
        // 尾巴：整条侧向摆，越靠尖幅度越大。
        // 摸尾巴时叠一层更快的"摇尾巴"，并让接触点附近的毛绕着手指卷。
        for (const p of mesh.parts) {
          const t = p.rootT ?? 0;
          const baseWag = Math.sin(this.phase * 0.8 + t * 2.4) * e * 1.9 * t;
          const petWag = Math.sin(this.phase * 1.55 + t * 3.2) * tailMode * 5.6 * t;
          p.x += baseWag + petWag;
          p.y += Math.cos(this.phase * 0.95 + t * 2.2) * tailMode * 1.5 * t;
          p.y += Math.sin(this.phase * 0.65 + t * 2.0) * e * 0.4 * t;

          if (tailMode > 0.01) {
            const dx = p.x - pointer.x;
            const dy = p.y - pointer.y;
            const dist = Math.hypot(dx, dy);
            const reach = 230;
            if (dist < reach) {
              const f = 1 - dist / reach;
              const kk = f * f * Math.min(1.25, tailMode);
              const inv = 1 / (dist + 14);
              // 切向绕一下 + 朝手指收一点：尾巴会追着手指卷成弧。
              p.x += (-dy * 4.2 - dx * 1.6) * inv * kk;
              p.y += (dx * 4.2 - dy * 1.6) * inv * kk;
            }
          }
        }
      } else if (it.id === 'ears') {
        // 耳朵：小幅度抖动（压下去的姿态由 main 负责）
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
