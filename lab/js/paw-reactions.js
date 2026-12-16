/** One captured paw gesture. Positions are world units, cx/cy are client CSS px, dt is seconds. */
export const PAW_PULL_LIMITS = Object.freeze({css: 30, world: 36, hold: 0.07, sudden: 1.45});
const CENTER = 364;
const ROOT_Y = 710;
const TOE_Y = 785;
const MAX_STRETCH = 86;
const TAU = 2 * Math.PI;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const unit = n => clamp(n, 0, 1);
const smooth = n => { const t = unit(n); return t * t * (3 - 2 * t); };
const ease = (from, to, rate, dt) => from + (to - from) * -Math.expm1(-rate * dt);
const validScale = n => Number.isFinite(n) && n > 0 ? n : 1;

function snapZero(value, target) {
  return target === 0 && Math.abs(value) < 0.002 ? 0 : value;
}

// Prevent a large vertical/inward curl from turning over a visible mesh cell.
// Candidate signed area is quadratic in the overlay multiplier; find its first crossing.
function orientationLimit(mesh, offsets) {
  let limit = 1;
  for (const {a, b, c} of mesh.triangles ?? []) {
    const p = mesh.parts[a], q = mesh.parts[b], r = mesh.parts[c];
    const ux = q.x - p.x, uy = q.y - p.y, vx = r.x - p.x, vy = r.y - p.y;
    const area = ux * vy - uy * vx;
    if (area <= 1e-6) continue; // Never try to repair an unrelated PBD inversion here.
    const ax = offsets[b * 2] - offsets[a * 2], ay = offsets[b * 2 + 1] - offsets[a * 2 + 1];
    const bx = offsets[c * 2] - offsets[a * 2], by = offsets[c * 2 + 1] - offsets[a * 2 + 1];
    if (ax === 0 && ay === 0 && bx === 0 && by === 0) continue;
    const linear = ux * by + ax * vy - uy * bx - ay * vx;
    const quad = ax * by - ay * bx;
    const at = t => area * 0.72 + (linear + quad * t) * t;
    const min = quad > 0 ? clamp(-linear / (2 * quad), 0, limit) : limit;
    if (at(min) >= 0) continue;
    let lo = 0, hi = min;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (at(mid) >= 0) lo = mid;
      else hi = mid;
    }
    limit = lo;
  }
  return limit;
}

export class PawReaction {
  constructor() { this.reset(); }

  reset() {
    this.clear();
    this.active = false;
    this.side = null;
    this.phase = 'idle';
    this.enjoy = this.shy = this.anger = this.grab = this.pull = 0;
    this._beyond = this._motion = this._angerHold = this._rebound = 0;
    this._latched = this._onPaw = false;
    this._dx = this._dy = this._distanceCss = this._distanceWorld = 0;
    this._stretchX = this._stretchY = this._vx = this._vy = 0;
    this._baseX = this._baseY = 0;
    this._wave = this._wobble = 0;
    this._axisX = 0;
    this._axisY = 1;
    this._tipSigned = this._rootOffset = this._maxOffset = 0;
    this._scale = 1;
    this._start = this._last = null;
  }

  /** Returns false for invalid or competing starts. A new capture replaces an old rebound. */
  begin({x, y, cx, cy, side, worldPerCss} = {}) {
    if (this.active || !Number.isFinite(x) || !Number.isFinite(y) || (side !== 'left' && side !== 'right')) return false;
    if (side === this.side) {
      // A regrab starts a new gesture at the current toe, not at its rest pose.
      this._baseX = this._stretchX;
      this._baseY = this._stretchY;
      this._beyond = this._motion = this._rebound = 0;
      this._latched = false;
      this._dx = this._dy = this._distanceCss = this._distanceWorld = 0;
    } else {
      const anger = this.anger, hold = this._angerHold;
      this.reset();
      this.anger = anger;
      this._angerHold = hold;
    }
    this.active = this._onPaw = true;
    this.side = side;
    this.phase = 'held';
    this._scale = validScale(worldPerCss);
    this._start = this._last = {x, y, cx, cy};
    return true;
  }

  move({x, y, cx, cy, onPaw, worldPerCss} = {}) {
    if (!this.active || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const scale = Number.isFinite(worldPerCss) && worldPerCss > 0 ? worldPerCss : this._scale;
    const cssDelta = (point, origin) => [point.cx, point.cy, origin.cx, origin.cy].every(Number.isFinite)
      ? [point.cx - origin.cx, point.cy - origin.cy]
      : [(point.x - origin.x) / scale, (point.y - origin.y) / scale];
    const point = {x, y, cx, cy};
    const [cssX, cssY] = cssDelta(point, this._start);
    const step = Math.hypot(...cssDelta(point, this._last));
    this._last = point;
    this._distanceCss = Math.hypot(cssX, cssY);
    const rawX = x - this._start.x, rawY = y - this._start.y;
    const rawDistance = Math.hypot(rawX, rawY);
    // Use real screen travel to limit the world delta if breath or camera changed under the finger.
    this._distanceWorld = Math.min(rawDistance, this._distanceCss * scale);
    const ratio = rawDistance > 0 ? this._distanceWorld / rawDistance : 0;
    this._dx = rawX * ratio;
    this._dy = rawY * ratio;
    if (typeof onPaw === 'boolean') this._onPaw = onPaw;
    if (this._onPaw && step >= 0.45) this._motion = 0.20;
    const strength = this._strength();
    if (strength < 1) this._beyond = 0;
    if (strength >= PAW_PULL_LIMITS.sudden) this._latch();
    return true;
  }

  _strength() {
    return Math.min(this._distanceCss / PAW_PULL_LIMITS.css, this._distanceWorld / PAW_PULL_LIMITS.world);
  }

  _latch() {
    if (this._latched) return;
    this._latched = true;
    this.phase = 'pull';
    this._angerHold = 0.46;
    this.anger = Math.max(this.anger, 0.64);
  }

  release() {
    if (!this.active) return;
    this.active = this._onPaw = false;
    if (this._latched) this._angerHold = 0.46;
    this.phase = 'rebound';
    this._rebound = 0;
  }

  update(dt, {onPaw} = {}) {
    if (!Number.isFinite(dt) || dt <= 0 || !this.side) return;
    dt = Math.min(dt, 0.25);
    let wantEnjoy = 0, wantShy = 0, wantPull = 0, wantAnger = 0;
    const strength = this._strength();
    if (this.active) {
      if (typeof onPaw === 'boolean') this._onPaw = onPaw;
      this._held += dt;
      this._motion = Math.max(0, this._motion - dt);
      this._beyond = strength >= 1 ? this._beyond + dt : 0;
      if (this._beyond >= PAW_PULL_LIMITS.hold) this._latch();
      if (this._latched) {
        wantPull = unit((strength - 0.24) / 1.34);
        wantAnger = 0.86 + 0.14 * wantPull;
        this.phase = 'pull';
      } else if (this._onPaw && strength < 1) {
        wantEnjoy = this._motion > 0 ? 0.92 : 0.58;
        wantShy = this._motion > 0 ? 0.85 : 0.55;
        this.phase = 'pet';
      } else this.phase = 'held';
      const dead = this._latched ? 9 : 15;
      const travel = Math.min(MAX_STRETCH, Math.max(0, this._distanceWorld - dead) * (this._latched ? 0.82 : 0.34));
      const ratio = this._distanceWorld > 0 ? travel / this._distanceWorld : 0;
      const towardCenter = this.side === 'left' ? 1 : -1;
      const targetX = towardCenter * clamp(towardCenter * (this._baseX + this._dx * ratio), -MAX_STRETCH, 34);
      const targetY = clamp(this._baseY + this._dy * ratio, -64, MAX_STRETCH);
      const rate = this._latched ? 26 : 34;
      const decay = Math.exp(-rate * dt);
      const follow = (position, velocity, target) => {
        const a = position - target, b = velocity + rate * a;
        const delta = a + b * dt;
        return [target + decay * delta, decay * (b - rate * delta)];
      };
      [this._stretchX, this._vx] = follow(this._stretchX, this._vx, targetX);
      [this._stretchY, this._vy] = follow(this._stretchY, this._vy, targetY);
      const amount = Math.hypot(this._stretchX, this._stretchY);
      if (amount > 1) {
        this._axisX = this._stretchX / amount;
        this._axisY = this._stretchY / amount;
      }
    } else {
      this._rebound += dt;
      // Analytic damped spring: bounce timing and decay do not depend on display refresh rate.
      const damping = 4.0, omega = TAU * 3.45;
      const decay = Math.exp(-damping * dt), sin = Math.sin(omega * dt), cos = Math.cos(omega * dt);
      const step = (position, velocity) => {
        const b = (velocity + damping * position) / omega;
        const value = position * cos + b * sin;
        return [decay * value, decay * (omega * (b * cos - position * sin) - damping * value)];
      };
      [this._stretchX, this._vx] = step(this._stretchX, this._vx);
      [this._stretchY, this._vy] = step(this._stretchY, this._vy);
      if (this._angerHold > 0) {
        wantAnger = this.anger;
        this._angerHold = Math.max(0, this._angerHold - dt);
      }
    }
    this.grab = snapZero(ease(this.grab, Number(this.active), this.active ? 18 : 12, dt), Number(this.active));
    this.pull = snapZero(ease(this.pull, wantPull, this.active ? 20 : 10, dt), wantPull);
    this.enjoy = snapZero(ease(this.enjoy, wantEnjoy, wantEnjoy > this.enjoy ? 9 : this._latched && this.active ? 21 : 10, dt), wantEnjoy);
    this.shy = snapZero(ease(this.shy, wantShy, wantShy > this.shy ? 6 : this._latched && this.active ? 17 : 7, dt), wantShy);
    this.anger = snapZero(ease(this.anger, wantAnger, wantAnger > this.anger ? 23 : 5.5, dt), wantAnger);
    this._wave = (this._wave + dt * TAU * (this.active ? 2.35 : 4.2)) % TAU;
    const reboundWag = this.active ? 0 : Math.min(7.3, 0.085 * Math.hypot(this._stretchX, this._stretchY));
    this._wobble = ease(this._wobble, reboundWag, 20, dt);
    if (!this.active && this._rebound > 0.45 && !this.grab && !this.anger && !this.enjoy && !this.shy && !this.pull &&
      Math.hypot(this._stretchX, this._stretchY, this._vx / 22, this._vy / 22) < 0.07) this.reset();
  }

  /** Undo the previous overlay before PBD. Same offset in x/px avoids adding Verlet velocity. */
  clear(mesh = this._mesh) {
    if (!mesh || mesh !== this._mesh) return;
    const offsets = this._applied;
    for (let i = 0; i < mesh.parts.length; i++) {
      const x = offsets[2 * i], y = offsets[2 * i + 1];
      if (x === 0 && y === 0) continue;
      const p = mesh.parts[i];
      if (p.x === p.ox && p.y === p.oy && p.px === p.ox && p.py === p.oy) continue;
      p.x -= x; p.px -= x;
      p.y -= y; p.py -= y;
    }
    this._mesh = null;
  }

  /** Apply after the last PBD substep. The spring clock lives only in update(dt). */
  apply(mesh, _dt) {
    this.clear();
    this._tipSigned = this._rootOffset = this._maxOffset = 0;
    if (!mesh?.parts?.length || !this.side) return;
    const side = this.side === 'left' ? -1 : 1;
    const limbX = CENTER + side * 93.8;
    const halfCell = (mesh.dx || 0) * 0.5;
    const rootY = mesh.dy > 0 ? clamp(mesh.by + Math.ceil((ROOT_Y - mesh.by) / mesh.dy - 1e-9) * mesh.dy, ROOT_Y, 740) : ROOT_Y;
    const amplitude = Math.hypot(this._stretchX, this._stretchY);
    const cap = Math.min(1, MAX_STRETCH / Math.max(1e-6, amplitude));
    const squeeze = 0.19 * unit(amplitude / 70);
    const curl = 7 * this.enjoy * (1 - this.pull);
    const wag = Math.sin(this._wave) * (3.8 * this.enjoy * (1 - this.pull) + this._wobble);
    const acrossX = -this._axisY, acrossY = this._axisX;
    if (amplitude < 0.005 && Math.abs(curl) < 0.005 && Math.abs(wag) < 0.005) return;
    if (this._applied?.length !== mesh.parts.length * 2) this._applied = new Float64Array(mesh.parts.length * 2);
    const offsets = this._applied;
    offsets.fill(0);
    for (let i = 0; i < mesh.parts.length; i++) {
      const {ox, oy} = mesh.parts[i];
      const paw = smooth((side * (ox - CENTER) - halfCell + 1e-6) / 32);
      const depth = smooth((oy - rootY) / (TOE_Y - rootY));
      if (paw === 0 || depth === 0) continue;
      const w = paw * depth;
      const localX = ox - limbX;
      const cross = (localX * acrossX + (oy - 755) * acrossY) * squeeze * depth;
      offsets[2 * i] = w * (cap * this._stretchX + acrossX * (wag - cross) - localX * curl * 0.006);
      offsets[2 * i + 1] = w * (cap * this._stretchY + acrossY * (wag - cross) - curl);
    }
    const limit = orientationLimit(mesh, offsets);
    this._mesh = mesh;
    let tipWeight = Infinity;
    for (let i = 0; i < mesh.parts.length; i++) {
      const x = offsets[2 * i] *= limit, y = offsets[2 * i + 1] *= limit;
      if (x === 0 && y === 0) continue;
      const p = mesh.parts[i];
      p.x += x; p.px += x;
      p.y += y; p.py += y;
      const length = Math.hypot(x, y);
      this._maxOffset = Math.max(this._maxOffset, length);
      if (p.oy <= ROOT_Y) this._rootOffset = Math.max(this._rootOffset, length);
      const distance = Math.hypot(p.ox - limbX, p.oy - TOE_Y);
      if (distance < tipWeight) {
        tipWeight = distance;
        this._tipSigned = x * this._axisX + y * this._axisY;
      }
    }
  }

  get diagnostics() {
    return {phase: this.phase, active: this.active, side: this.side, enjoy: this.enjoy, shy: this.shy,
      anger: this.anger, grab: this.grab, pull: this.pull, distanceCss: this._distanceCss,
      distanceWorld: this._distanceWorld, stretchX: this._stretchX, stretchY: this._stretchY,
      tipSigned: this._tipSigned, rootOffsetWorld: this._rootOffset, maxOffsetWorld: this._maxOffset};
  }
}
