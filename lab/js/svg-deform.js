// Bind drawing coordinates to the same two triangles per cell as SoftMesh.
const IDENTITY = [1, 0, 0, 1, 0, 0];
const SOFT_PARTS = new Set([
  'body', 'ears', 'tail', 'ahoge', 'hair-wings', 'hair-locks', 'limbs', 'haunches', 'chest-ruff',
]);
const bindings = new WeakMap();
let definitionId = 0;

function multiply(a, b) {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}

function inverse([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-10) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

function transformList(list) {
  let result = IDENTITY;
  for (let i = 0; i < (list?.numberOfItems ?? 0); i++) {
    const {a, b, c, d, e, f} = list.getItem(i).matrix;
    result = multiply(result, [a, b, c, d, e, f]);
  }
  return result;
}

function point(m, [x, y]) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

const PATH_ARGS = {M: 2, L: 2, H: 1, V: 1, Q: 4, T: 2, C: 6, S: 4, A: 7};

function arcCurves(start, end, [rx, ry, rotation, large, sweep]) {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry) return [{op: 'L', points: [start, end]}];
  if (start[0] === end[0] && start[1] === end[1]) return [];
  const phi = rotation * Math.PI / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (start[0] - end[0]) / 2;
  const dy = (start[1] - end[1]) / 2;
  const x = cos * dx + sin * dy;
  const y = -sin * dx + cos * dy;
  const fit = Math.max(1, Math.hypot(x / rx, y / ry));
  rx *= fit;
  ry *= fit;
  const u = x / rx;
  const v = y / ry;
  const length = u * u + v * v;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / length - 1));
  const a = k * v;
  const b = -k * u;
  const cx = (start[0] + end[0]) / 2 + cos * a * rx - sin * b * ry;
  const cy = (start[1] + end[1]) / 2 + sin * a * rx + cos * b * ry;
  const from = Math.atan2(v - b, u - a);
  let turn = Math.atan2(-v - b, -u - a) - from;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  const count = Math.ceil(Math.abs(turn) / (Math.PI / 2)) || 1;
  const delta = turn / count;
  const along = (angle, t = 0) => {
    const xx = rx * (Math.cos(angle) - t * Math.sin(angle));
    const yy = ry * (Math.sin(angle) + t * Math.cos(angle));
    return [cx + cos * xx - sin * yy, cy + sin * xx + cos * yy];
  };
  const segments = [];
  const tangent = 4 / 3 * Math.tan(delta / 4);
  let current = start;
  for (let i = 0; i < count; i++) {
    const first = from + i * delta;
    const last = first + delta;
    const target = i + 1 === count ? end : along(last);
    segments.push({op: 'C', points: [current, along(first, tangent), along(last, -tangent), target]});
    current = target;
  }
  return segments;
}

// 直接扫描路径字符串，跳过正则 tokens 与逐段 Number() 的临时数组；
// 与旧实现产生逐点相同的规范化命令（由离线等价测试锁定）。
function parsePath(data) {
  const result = [];
  const len = data.length;
  let i = 0;
  let cursor = [0, 0];
  let start = cursor;
  let previous = '';
  let control = cursor;
  let command = '';
  const skip = () => {
    while (i < len) {
      const c = data.charCodeAt(i);
      if (c === 44 || c <= 32) i++;
      else break;
    }
  };
  const readNumber = () => {
    skip();
    if (i >= len) return NaN;
    const begin = i;
    let c = data.charCodeAt(i);
    if (c === 43 || c === 45) i++;
    let digits = 0;
    while (i < len) {
      c = data.charCodeAt(i);
      if (c >= 48 && c <= 57) { i++; digits++; } else break;
    }
    if (i < len && data.charCodeAt(i) === 46) {
      i++;
      while (i < len) {
        c = data.charCodeAt(i);
        if (c >= 48 && c <= 57) { i++; digits++; } else break;
      }
    }
    if (!digits) return NaN;
    if (i < len) {
      c = data.charCodeAt(i);
      if (c === 101 || c === 69) {
        let j = i + 1;
        if (j < len && (data.charCodeAt(j) === 43 || data.charCodeAt(j) === 45)) j++;
        let expDigits = 0;
        while (j < len) {
          const d = data.charCodeAt(j);
          if (d >= 48 && d <= 57) { j++; expDigits++; } else break;
        }
        if (expDigits) i = j;
      }
    }
    const value = parseFloat(data.slice(begin, i));
    return value;
  };
  for (;;) {
    skip();
    if (i >= len) break;
    let c = data.charCodeAt(i);
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
      command = data[i++];
    }
    const op = command.toUpperCase();
    if (!op) return null;
    if (op === 'Z') {
      result.push({op: 'Z', points: [cursor, start]});
      cursor = start;
      previous = op;
      command = '';
      continue;
    }
    const count = PATH_ARGS[op];
    if (!count) return null;
    const args = new Array(count);
    for (let k = 0; k < count; k++) args[k] = readNumber();
    if (!args.every(Number.isFinite)) return null;
    const relative = op !== command;
    const [ox, oy] = relative ? cursor : [0, 0];
    const at = (n) => [args[n] + ox, args[n + 1] + oy];
    const reflect = () => [2 * cursor[0] - control[0], 2 * cursor[1] - control[1]];
    let points;
    let normalized = op;
    switch (op) {
      case 'M':
        start = at(0);
        points = [start];
        command = relative ? 'l' : 'L';
        break;
      case 'H': normalized = 'L'; points = [cursor, [ox + args[0], cursor[1]]]; break;
      case 'V': normalized = 'L'; points = [cursor, [cursor[0], oy + args[0]]]; break;
      case 'L': points = [cursor, at(0)]; break;
      case 'Q': points = [cursor, at(0), at(2)]; break;
      case 'T':
        normalized = 'Q';
        points = [cursor, /[QT]/.test(previous) ? reflect() : cursor, at(0)];
        break;
      case 'C': points = [cursor, at(0), at(2), at(4)]; break;
      case 'S':
        normalized = 'C';
        points = [cursor, /[CS]/.test(previous) ? reflect() : cursor, at(0), at(2)];
        break;
      case 'A': {
        const end = at(5);
        result.push(...arcCurves(cursor, end, args));
        cursor = end;
        previous = op;
        continue;
      }
    }
    result.push({op: normalized, points});
    cursor = points[points.length - 1];
    control = points[points.length - 2] ?? cursor;
    previous = op;
  }
  return result;
}

function meshPoint(mesh, x, y) {
  const gx = Math.max(0, Math.min(mesh.cols, (x - mesh.bx) / mesh.dx));
  const gy = Math.max(0, Math.min(mesh.rows, (y - mesh.by) / mesh.dy));
  const c = Math.min(mesh.cols - 1, Math.floor(gx));
  const r = Math.min(mesh.rows - 1, Math.floor(gy));
  const u = gx - c;
  const v = gy - r;
  const first = r * (mesh.cols + 1) + c;
  return u + v <= 1
    ? [first, first + 1, first + mesh.cols + 1, 1 - u - v, u, v]
    : [first + mesh.cols + 2, first + 1, first + mesh.cols + 1, u + v - 1, 1 - v, 1 - u];
}

function bindPoint(local, world, mesh, matrix) {
  const [a, b, c, wa, wb, wc] = meshPoint(mesh, world[0], world[1]);
  return {x: local[0], y: local[1], a, b, c, wa, wb, wc,
    xx: matrix[0], xy: matrix[2], yx: matrix[1], yy: matrix[3]};
}

function splitCurve(points) {
  const left = [points[0]];
  const right = [points[points.length - 1]];
  let row = points;
  while (row.length > 1) {
    row = row.slice(1).map(([x, y], i) => [(row[i][0] + x) / 2, (row[i][1] + y) / 2]);
    left.push(row[0]);
    right.push(row[row.length - 1]);
  }
  return [left, right.reverse()];
}

function bindPath(data, mesh, matrix, inverseMatrix, sample) {
  const source = parsePath(data);
  if (!source) return null;
  const prefixes = [];
  const commandCounts = [];
  const positions = [];
  const indices = [];
  const weights = [];
  const nodes = new Set();
  const mxx = matrix[0], mxy = matrix[2], mtx = matrix[4];
  const myx = matrix[1], myy = matrix[3], mty = matrix[5];
  const ix = inverseMatrix[0], ixy = inverseMatrix[2];
  const iyx = inverseMatrix[1], iyy = inverseMatrix[3];
  const maxSpanX = mesh.dx * 1.1;
  const maxSpanY = mesh.dy * 1.1;
  const cols = mesh.cols, rows = mesh.rows;
  const bx = mesh.bx, by = mesh.by, invDx = 1 / mesh.dx, invDy = 1 / mesh.dy;
  const stride = cols + 1;
  // 只用一个可变载体交给 poseFitter.sample，避免为每个控制点保留长生命周期对象。
  const control = {x: 0, y: 0, a: 0, b: 0, c: 0, wa: 0, wb: 0, wc: 0, xx: 0, xy: 0, yx: 0, yy: 0};
  let previousOp = '';
  const append = (op, points, depth = 0) => {
    const n = points.length;
    // 世界坐标只在当前递归层计算；子段会按原算法重新计算自己的控制点。
    const world = new Array(n);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const q = points[i];
      const wx = mxx * q[0] + mxy * q[1] + mtx;
      const wy = myx * q[0] + myy * q[1] + mty;
      world[i] = [wx, wy];
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
    // Subdivision keeps the curve intact while allowing different sections to move independently.
    if (n > 1 && depth < 3 && (maxX - minX > maxSpanX || maxY - minY > maxSpanY)) {
      const [left, right] = splitCurve(points);
      append(op === 'Z' ? 'L' : op, left, depth + 1);
      append(op, right, depth + 1);
      return;
    }
    const prefix = previousOp === op && op !== 'M' && op !== 'Z' ? ' ' : op;
    previousOp = op;
    if (op === 'Z') {
      prefixes.push(prefix);
      commandCounts.push(0);
      return;
    }
    const first = op === 'M' ? 0 : 1;
    let count = 0;
    for (let i = first; i < n; i++) {
      const q = points[i];
      const w = world[i];
      // 与 meshPoint 相同的双线性插值（三角形拆分）。
      let gx = (w[0] - bx) * invDx;
      let gy = (w[1] - by) * invDy;
      gx = gx < 0 ? 0 : gx > cols ? cols : gx;
      gy = gy < 0 ? 0 : gy > rows ? rows : gy;
      const c = Math.min(cols - 1, Math.floor(gx));
      const r = Math.min(rows - 1, Math.floor(gy));
      const u = gx - c;
      const v = gy - r;
      const cell = r * stride + c;
      let a, b, cc, wa, wb, wc;
      if (u + v <= 1) {
        a = cell; b = cell + 1; cc = cell + stride; wa = 1 - u - v; wb = u; wc = v;
      } else {
        a = cell + stride + 1; b = cell + 1; cc = cell + stride; wa = u + v - 1; wb = 1 - v; wc = 1 - u;
      }
      control.x = q[0]; control.y = q[1];
      control.a = a; control.b = b; control.c = cc;
      control.wa = wa; control.wb = wb; control.wc = wc;
      control.xx = ix; control.xy = ixy; control.yx = iyx; control.yy = iyy;
      sample(w, control);
      if (wa > 0) nodes.add(a);
      if (wb > 0) nodes.add(b);
      if (wc > 0) nodes.add(cc);
      prefixes.push(count === 0 ? prefix : ' ');
      positions.push(q[0], q[1]);
      indices.push(a, b, cc);
      weights.push(wa, wb, wc);
      count++;
    }
    commandCounts.push(count);
  };
  for (const {op, points} of source) append(op, points);
  return {
    // Precompile SVG punctuation and flat buffers so the frame loop only interpolates and serializes.
    prefixes,
    pointsPerCommand: Uint8Array.from(commandCounts),
    positions: Float32Array.from(positions),
    indices: Uint16Array.from(indices),
    weights: Float32Array.from(weights),
    nodes: [...nodes],
  };
}

// Design coordinates normally lie within this range, including nested transform spaces.
// A tenth of a design unit stays below one physical pixel at the supported scales.
const COORD_MIN = -2048;
const COORD_MAX = 2048;
let coordText;
function pathData(path, matrix, dx, dy) {
  coordText ??= Array.from({length: (COORD_MAX - COORD_MIN) * 10 + 1}, (_, i) => String((i + COORD_MIN * 10) / 10));
  const {prefixes, pointsPerCommand, positions, indices, weights} = path;
  const [xx, yx, xy, yy] = matrix;
  let data = '';
  let token = 0, c = 0, k = 0;
  for (let cmd = 0; cmd < pointsPerCommand.length; cmd++) {
    const count = pointsPerCommand[cmd];
    if (!count) data += prefixes[token++];
    for (let i = 0; i < count; i++) {
      const a = indices[k], b = indices[k + 1], cc = indices[k + 2];
      const wa = weights[k], wb = weights[k + 1], wc = weights[k + 2];
      const mx = wa * dx[a] + wb * dx[b] + wc * dx[cc];
      const my = wa * dy[a] + wb * dy[b] + wc * dy[cc];
      const x = Math.round((positions[c] + xx * mx + xy * my) * 10);
      const y = Math.round((positions[c + 1] + yx * mx + yy * my) * 10);
      data += prefixes[token++] + (coordText[x - COORD_MIN * 10] ?? x / 10) + ' ' + (coordText[y - COORD_MIN * 10] ?? y / 10);
      c += 2;
      k += 3;
    }
  }
  return data;
}

function useAttribute(element, name, original, value) {
  if (value === null) value = original;
  if (element.getAttribute(name) === value) return false;
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
  return true;
}

function pathBinding(element, mesh, matrix, sample) {
  const original = element.getAttribute('d');
  const inverseMatrix = inverse(matrix);
  const path = original && inverseMatrix && bindPath(original, mesh, matrix, inverseMatrix, sample);
  if (!path) return null;
  const {nodes} = path;
  const lastX = new Float32Array(nodes.length);
  const lastY = new Float32Array(nodes.length);
  let dirty = true;
  let written = null;
  return {
    update(dx, dy, exact) {
      const threshold = exact ? 0 : 0.16;
      if (!dirty && !nodes.some((node, i) => Math.abs(dx[node] - lastX[i]) > threshold || Math.abs(dy[node] - lastY[i]) > threshold)) return 0;
      dirty = false;
      for (let i = 0; i < nodes.length; i++) {
        lastX[i] = dx[nodes[i]];
        lastY[i] = dy[nodes[i]];
      }
      const next = pathData(path, inverseMatrix, dx, dy);
      if (next === written) return 0;
      written = next;
      element.setAttribute('d', next);
      return 1;
    },
    restore() {
      dirty = true;
      if (written === null) return 0;
      written = null;
      if (original === null) element.removeAttribute('d');
      else element.setAttribute('d', original);
      return 1;
    },
  };
}

function matrixText(matrix) {
  return `matrix(${matrix.map((value) => Math.round(value * 1e6) / 1e6).join(' ')})`;
}

function affineBinding(element, attribute, originalMatrix, space, mesh, box, sample) {
  const {x, y, width, height} = box;
  const home = [[x, y], [x + Math.max(2, width), y], [x, y + Math.max(2, height)]];
  const back = inverse(space);
  if (!back || !home.every((p) => p.every(Number.isFinite))) return null;
  const controls = home.map((p) => {
    const world = point(space, p);
    const control = bindPoint(p, world, mesh, back);
    sample(world, control);
    return control;
  });
  const original = element.getAttribute(attribute);
  let revised = null;
  let written = original;
  return {
    update(dx, dy) {
      const offsets = controls.map((p) => {
        const mx = p.wa * dx[p.a] + p.wb * dx[p.b] + p.wc * dx[p.c];
        const my = p.wa * dy[p.a] + p.wb * dy[p.b] + p.wc * dy[p.c];
        return [p.xx * mx + p.xy * my, p.yx * mx + p.yy * my];
      });
      const [[ex, ey], [hx, hy], [vx, vy]] = offsets;
      const a = (hx - ex) / (home[1][0] - x);
      const b = (hy - ey) / (home[1][0] - x);
      const c = (vx - ex) / (home[2][1] - y);
      const d = (vy - ey) / (home[2][1] - y);
      const local = [1 + a, b, c, 1 + d, ex - a * x - c * y, ey - b * x - d * y];
      const next = matrixText(multiply(originalMatrix, local));
      if (revised === next) return 0;
      revised = next;
      if (written === next) return 0;
      written = next;
      element.setAttribute(attribute, next);
      return 1;
    },
    restore() {
      revised = null;
      if (written === original) return 0;
      written = original;
      if (original === null) element.removeAttribute(attribute);
      else element.setAttribute(attribute, original);
      return 1;
    },
  };
}

function shapeBox(element) {
  // Only during binding. Layout queries are never used by update().
  try { return element.getBBox(); } catch { return null; }
}

function gradientBox(gradient) {
  if (gradient.localName === 'linearGradient') {
    const x1 = gradient.x1.baseVal.value;
    const x2 = gradient.x2.baseVal.value;
    const y1 = gradient.y1.baseVal.value;
    const y2 = gradient.y2.baseVal.value;
    return {x: Math.min(x1, x2) - 12, y: Math.min(y1, y2) - 12,
      width: Math.abs(x1 - x2) + 24, height: Math.abs(y1 - y2) + 24};
  }
  const x = gradient.cx.baseVal.value;
  const y = gradient.cy.baseVal.value;
  const r = gradient.r.baseVal.value;
  return {x: x - r, y: y - r, width: r * 2, height: r * 2};
}

const URL_REF = /^url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)$/;
const AFFINE_SHAPES = new Set(['ellipse', 'circle', 'rect', 'polygon', 'polyline', 'line']);
const POSE_ERROR_CSS = 1.35;
const TRANSFORM_STEP_CSS = 0.14;
const PRESS_PREVIEW_MS = 100;
const MAX_RESIDUAL_WORLD = 15;
const PART_REFRESH_PHASE = {
  body: 0, 'hair-wings': 1, 'hair-locks': 2, ears: 3, tail: 0,
  ahoge: 1, limbs: 2, haunches: 3, 'chest-ruff': 3,
};
const REFRESH_PHASES = 4;
const TAIL_ROTATION_LIMIT = Math.tan(10 * Math.PI / 180);
let lastRefreshFrame;
let refreshPhase = 0;

function phaseForFrame(now) {
  if (now !== lastRefreshFrame) {
    lastRefreshFrame = now;
    refreshPhase = (refreshPhase + 1) % REFRESH_PHASES;
  }
  return refreshPhase;
}

// Within one mesh triangle and clamp region, residual is affine in the control
// position. Its maximum norm lies at a vertex of the controls' convex hull.
function controlHull(controls) {
  if (controls.length < 4) return controls;
  controls.sort((a, b) => a.x - b.x || a.y - b.y);
  function half(points) {
    const hull = [];
    for (const p of points) {
      while (hull.length >= 2) {
        const a = hull[hull.length - 2], b = hull[hull.length - 1];
        if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
        hull.pop();
      }
      hull.push(p);
    }
    return hull;
  }
  const lower = half(controls);
  const upper = half(controls.reverse());
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function poseFitter(mesh) {
  const count = mesh.parts.length;
  const influence = new Float32Array(count);
  const regions = new Map();
  const keyX = new Float32Array(count);
  const keyY = new Float32Array(count);
  const centeredX = new Float32Array(count);
  const centeredY = new Float32Array(count);
  const errorX = new Float32Array(count);
  const errorY = new Float32Array(count);
  const nodes = [];
  const affineControls = [];
  let hulls;
  let maxOffset = 0;
  let total = 0, mx = 0, my = 0, xx = 0, xy = 0, yy = 0;

  function sample([x, y], {a, b, c, wa, wb, wc}, affine = false) {
    // Peak barycentric weights keep dense tufts from outweighing a sparse outline.
    influence[a] = Math.max(influence[a], wa);
    influence[b] = Math.max(influence[b], wb);
    influence[c] = Math.max(influence[c], wc);
    const px = wa * mesh.parts[a].ox + wb * mesh.parts[b].ox + wc * mesh.parts[c].ox;
    const py = wa * mesh.parts[a].oy + wb * mesh.parts[b].oy + wc * mesh.parts[c].oy;
    const control = {x, y, a, b, c, wa, wb, wc, offsetX: x - px, offsetY: y - py};
    if (affine) {
      affineControls.push(control);
      return;
    }
    const ix = x < mesh.bx ? 1 : x > mesh.bx + mesh.bw ? 2 : 0;
    const iy = y < mesh.by ? 1 : y > mesh.by + mesh.bh ? 2 : 0;
    const key = (a * 2 + Number(c < a)) * 9 + ix * 3 + iy;
    if (!regions.has(key)) regions.set(key, []);
    regions.get(key).push(control);
  }

  function capture(dx, dy) {
    mx = my = 0;
    if (!hulls) {
      hulls = Array.from(regions.values(), controlHull).flat();
      for (const p of hulls) maxOffset = Math.max(maxOffset, Math.hypot(p.offsetX, p.offsetY));
      regions.clear();
      for (let i = 0; i < count; i++) {
        if (influence[i] === 0) continue;
        nodes.push(i);
        total += influence[i];
      }
    }
    for (const i of nodes) {
      const p = mesh.parts[i];
      keyX[i] = p.ox + (dx?.[i] ?? 0);
      keyY[i] = p.oy + (dy?.[i] ?? 0);
      mx += influence[i] * keyX[i];
      my += influence[i] * keyY[i];
    }
    mx /= total;
    my /= total;
    xx = xy = yy = 0;
    for (const i of nodes) {
      const x = centeredX[i] = keyX[i] - mx;
      const y = centeredY[i] = keyY[i] - my;
      xx += influence[i] * x * x;
      xy += influence[i] * x * y;
      yy += influence[i] * y * y;
    }
  }

  function fit(dx, dy, limit, constrainTail = false) {
    if (!total) return null;
    let tx = 0, ty = 0, ux = 0, uy = 0, vx = 0, vy = 0;
    for (const i of nodes) {
      const p = mesh.parts[i];
      const x = (p.ox + dx[i] - keyX[i]) * influence[i];
      const y = (p.oy + dy[i] - keyY[i]) * influence[i];
      tx += x;
      ty += y;
      ux += centeredX[i] * x;
      uy += centeredY[i] * x;
      vx += centeredX[i] * y;
      vy += centeredY[i] * y;
    }
    const det = xx * yy - xy * xy;
    const a = det > 1e-8 ? (ux * yy - uy * xy) / det : 0;
    const b = det > 1e-8 ? (vx * yy - vy * xy) / det : 0;
    const c = det > 1e-8 ? (uy * xx - ux * xy) / det : 0;
    const d = det > 1e-8 ? (vy * xx - vx * xy) / det : 0;
    const e = tx / total - a * mx - c * my;
    const f = ty / total - b * mx - d * my;
    if ((1 + a) * (1 + d) - b * c <= 0.15) return null;
    if (constrainTail && Math.abs(b - c) > TAIL_ROTATION_LIMIT * (2 + a + d)) return null;

    let peak = 0;
    for (const i of nodes) {
      const p = mesh.parts[i];
      const x = errorX[i] = p.ox + dx[i] - keyX[i] - a * keyX[i] - c * keyY[i] - e;
      const y = errorY[i] = p.oy + dy[i] - keyY[i] - b * keyX[i] - d * keyY[i] - f;
      peak = Math.max(peak, x * x + y * y);
    }
    const limitSquared = limit * limit;
    const residualX = (p) => p.wa * errorX[p.a] + p.wb * errorX[p.b] + p.wc * errorX[p.c] - a * p.offsetX - c * p.offsetY;
    const residualY = (p) => p.wa * errorY[p.a] + p.wb * errorY[p.b] + p.wc * errorY[p.c] - b * p.offsetX - d * p.offsetY;
    if (Math.sqrt(peak) + maxOffset * Math.hypot(a, b, c, d) > limit) {
      for (const p of hulls) {
        const x = residualX(p), y = residualY(p);
        if (x * x + y * y > limitSquared) return null;
      }
    }
    // Affine shapes interpolate the first three corners and extrapolate the fourth.
    for (let i = 0; i < affineControls.length; i += 3) {
      const p = affineControls[i], q = affineControls[i + 1], r = affineControls[i + 2];
      const px = residualX(p), py = residualY(p);
      const qx = residualX(q), qy = residualY(q);
      const rx = residualX(r), ry = residualY(r);
      const sx = qx + rx - px, sy = qy + ry - py;
      if (Math.max(px * px + py * py, qx * qx + qy * qy, rx * rx + ry * ry, sx * sx + sy * sy) > limitSquared) return null;
    }
    return [1 + a, b, c, 1 + d, e, f];
  }

  return {sample, capture, fit};
}

function poseStep(a, b, mesh) {
  const xx = a[0] - b[0], yx = a[1] - b[1];
  const xy = a[2] - b[2], yy = a[3] - b[3];
  const x = xx * (mesh.bx + mesh.bw / 2) + xy * (mesh.by + mesh.bh / 2) + a[4] - b[4];
  const y = yx * (mesh.bx + mesh.bw / 2) + yy * (mesh.by + mesh.bh / 2) + a[5] - b[5];
  return Math.hypot(x, y) + (Math.hypot(xx, yx) * mesh.bw + Math.hypot(xy, yy) * mesh.bh) / 2;
}

export function bindDeformer(item) {
  const group = item?.part?.group;
  const mesh = item?.mesh;
  const id = item?.id ?? item?.part?.id;
  if (!group || !mesh || !SOFT_PARTS.has(id)) return {update: () => 0, destroy() {}};
  bindings.get(group)?.destroy();
  const defs = item.part.defs;
  const work = [];
  const cloned = [];
  const sourceDefinitions = new Map(Array.from(defs?.querySelectorAll('[id]') ?? [], (el) => [el.id, el]));
  const stats = {paths: 0, affine: 0, clips: 0, gradients: 0, writes: 0, unsupported: 0};
  const dx = new Float32Array(mesh.parts.length);
  const dy = new Float32Array(mesh.parts.length);
  const fitter = poseFitter(mesh);
  const originalTransform = group.getAttribute('transform');
  const originalMatrix = transformList(group.transform?.baseVal);
  // 手机互动页用 CSS transform：不改写 SVG transform 属性，合成器可复用已光栅化的部件内容。
  const cssPose = group.ownerDocument.documentElement.classList.contains('embed-pet');
  let pose = IDENTITY;
  let restored = true;
  let active = true;
  let lastMotionTime;
  let contactTime = -Infinity;
  let filteredSpeed = 0;

  function motionLimit(motion, scale, moved) {
    if (!Number.isFinite(motion?.nowMs)) return POSE_ERROR_CSS / scale;
    const now = motion.nowMs;
    const phase = phaseForFrame(now);
    const dt = lastMotionTime === undefined ? 16.7 : Math.max(0, Math.min(100, now - lastMotionTime));
    lastMotionTime = now;
    if (motion.started) contactTime = now;
    const speed = motion.active && Number.isFinite(motion.speedCss) ? Math.max(0, motion.speedCss) : 0;
    filteredSpeed += (speed - filteredSpeed) * (1 - Math.exp(-dt / (speed > filteredSpeed ? 37 : 60)));
    if (!motion.active) filteredSpeed = 0;
    if (motion.tailDodging) {
      if (id === 'tail' && now - contactTime < PRESS_PREVIEW_MS) return POSE_ERROR_CSS / scale;
      const meshSpeed = moved * scale * 1000 / Math.max(1, dt);
      const activity = Math.min(1, Math.max(0, (meshSpeed - 24) / 65));
      return Math.min(MAX_RESIDUAL_WORLD, (POSE_ERROR_CSS + (6 - POSE_ERROR_CSS) * activity) / scale);
    }
    if (!motion.active || now - contactTime < PRESS_PREVIEW_MS) return POSE_ERROR_CSS / scale;
    // Slow movement gets a small allowance. During rapid motion, only the
    // scheduled part refreshes near the edge of the full error budget.
    const slow = Math.min(1, Math.max(0, (filteredSpeed - 14) / 120));
    const fast = Math.min(1, Math.max(0, (filteredSpeed - 105) / 200));
    const budget = POSE_ERROR_CSS + slow * 1.35 + fast * 3.30;
    const stagger = phase === PART_REFRESH_PHASE[id] ? 0.88 : 1;
    return Math.min(MAX_RESIDUAL_WORLD, (POSE_ERROR_CSS + (budget - POSE_ERROR_CSS) * stagger) / scale);
  }

  function setPose(matrix) {
    if (pose === matrix) return 0;
    pose = matrix;
    const value = matrix === IDENTITY ? null : matrixText(multiply(originalMatrix, matrix));
    if (!cssPose) return Number(useAttribute(group, 'transform', originalTransform, value));
    const next = value === null ? '' : value;
    if (group.style.transform === next) return 0;
    group.style.transform = next;
    return 1;
  }

  const sampleAffine = (world, p) => fitter.sample(world, p, true);

  function bindDefinition(element, name, matrix, ancestors) {
    const original = element.getAttribute(name);
    const sourceId = original?.match(URL_REF)?.[1];
    const source = sourceDefinitions.get(sourceId);
    if (!source || ancestors.includes(sourceId)) return;
    const clip = source.localName === 'clipPath' && source.getAttribute('clipPathUnits') !== 'objectBoundingBox';
    const gradient = /Gradient$/.test(source.localName) && source.getAttribute('gradientUnits') === 'userSpaceOnUse';
    if (!clip && !gradient) return;
    // A shared user-space definition may be evaluated under several different local transforms.
    const copy = source.cloneNode(true);
    copy.id = `${source.id}-soft-${++definitionId}`;
    for (const child of copy.querySelectorAll('[id]')) child.removeAttribute('id');
    defs.append(copy);
    element.setAttribute(name, `url(#${copy.id})`);
    cloned.push({element, name, original, copy});
    if (clip) {
      stats.clips++;
      const clipMatrix = multiply(matrix, transformList(copy.transform?.baseVal));
      for (const child of copy.children) visit(child, clipMatrix, [...ancestors, sourceId]);
    } else {
      stats.gradients++;
      const transform = transformList(copy.gradientTransform?.baseVal);
      const binding = affineBinding(copy, 'gradientTransform', transform,
        multiply(matrix, transform), mesh, gradientBox(copy), sampleAffine);
      if (binding) work.push(binding);
    }
  }

  function visit(element, parent, ancestors = []) {
    const tag = element.localName;
    const transform = transformList(element.transform?.baseVal);
    const matrix = multiply(parent, transform);
    for (const name of ['clip-path', 'fill', 'stroke']) bindDefinition(element, name, matrix, ancestors);
    if (tag === 'path') {
      const data = element.getAttribute('d') ?? '';
      // Tail hair turns with the plume: fitting the entire texture to one affine lets
      // individual strands slide across the silhouette during a large dodge.
      const textured = id !== 'tail' && data.length > 6000 && (data.match(/M/g)?.length ?? 0) > 60;
      const box = textured ? shapeBox(element) : null;
      const bind = box ? affineBinding(element, 'transform', transform, matrix, mesh, box, sampleAffine)
        : pathBinding(element, mesh, matrix, fitter.sample);
      if (bind) {
        work.push(bind);
        stats[box ? 'affine' : 'paths']++;
      } else stats.unsupported++;
    } else if (AFFINE_SHAPES.has(tag)) {
      const box = shapeBox(element);
      const bind = box && affineBinding(element, 'transform', transform, matrix, mesh, box, sampleAffine);
      if (bind) {
        work.push(bind);
        stats.affine++;
      }
    } else if (tag === 'g' || tag === 'a') {
      for (const child of element.children) visit(child, matrix, ancestors);
    } else if (tag === 'use') {
      stats.unsupported++;
    }
  }

  for (const child of group.children) visit(child, IDENTITY);
  fitter.capture();
  const api = {
    stats,
    update(forceStatic = false, cssScale = 1, exact = false, motion = null) {
      if (!active) return 0;
      const scale = Number.isFinite(cssScale) && cssScale > 0 ? cssScale : 1;
      const trackMotion = !forceStatic && !exact && motion?.tailDodging;
      let moved = 0;
      let peak = 0;
      if (!forceStatic) {
        for (let i = 0; i < mesh.parts.length; i++) {
          const p = mesh.parts[i];
          const x = p.x - p.ox, y = p.y - p.oy;
          if (trackMotion) moved = Math.max(moved, Math.abs(x - dx[i]), Math.abs(y - dy[i]));
          dx[i] = x;
          dy[i] = y;
          peak = Math.max(peak, Math.abs(dx[i]), Math.abs(dy[i]));
        }
      }
      const limit = !forceStatic && !exact ? motionLimit(motion, scale, moved) : POSE_ERROR_CSS / scale;
      let writes = 0;
      if (forceStatic || peak < (exact ? 1e-6 : 0.17)) {
        writes += setPose(IDENTITY);
        if (!restored) {
          for (const binding of work) writes += binding.restore();
          fitter.capture();
          restored = true;
        }
      } else {
        const next = exact ? null : fitter.fit(dx, dy, limit, id === 'tail' && motion?.tailDodging);
        if (next) {
          if (poseStep(next, pose, mesh) * scale >= TRANSFORM_STEP_CSS) writes += setPose(next);
        } else {
          writes += setPose(IDENTITY);
          for (const binding of work) writes += binding.update(dx, dy, exact);
          fitter.capture(dx, dy);
          restored = false;
        }
      }
      stats.writes = writes;
      return writes;
    },
    destroy() {
      if (!active) return;
      api.update(true);
      // Innermost references first, in case a cloned clip contains another reference.
      for (let i = cloned.length - 1; i >= 0; i--) {
        const {element, name, original, copy} = cloned[i];
        useAttribute(element, name, original, null);
        copy.remove();
      }
      bindings.delete(group);
      active = false;
    },
  };
  bindings.set(group, api);
  return api;
}
