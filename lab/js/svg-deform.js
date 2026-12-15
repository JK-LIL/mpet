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

const PATH_TOKENS = /[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi;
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

function parsePath(data) {
  const tokens = data.match(PATH_TOKENS) || [];
  const result = [];
  let cursor = [0, 0];
  let start = cursor;
  let previous = '';
  let control = cursor;
  let command = '';
  for (let i = 0; i < tokens.length;) {
    if (/^[a-z]$/i.test(tokens[i])) command = tokens[i++];
    const op = command.toUpperCase();
    if (op === 'Z') {
      result.push({op: 'Z', points: [cursor, start]});
      cursor = start;
      previous = op;
      command = '';
      continue;
    }
    const count = PATH_ARGS[op];
    if (!count || i + count > tokens.length) return null;
    const args = tokens.slice(i, i + count).map(Number);
    if (!args.every(Number.isFinite)) return null;
    i += count;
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

function bindPath(data, mesh, matrix, inverseMatrix) {
  const source = parsePath(data);
  if (!source) return null;
  const commands = [];
  const nodes = new Set();
  const append = (op, points, depth = 0) => {
    const world = points.map((p) => point(matrix, p));
    // Subdivision keeps the curve intact while allowing different sections to move independently.
    if (points.length > 1 && depth < 3) {
      const xs = world.map((p) => p[0]);
      const ys = world.map((p) => p[1]);
      if (Math.max(...xs) - Math.min(...xs) > mesh.dx * 1.1 || Math.max(...ys) - Math.min(...ys) > mesh.dy * 1.1) {
        const [left, right] = splitCurve(points);
        append(op === 'Z' ? 'L' : op, left, depth + 1);
        append(op, right, depth + 1);
        return;
      }
    }
    const coords = [];
    const start = op === 'M' ? 0 : 1;
    for (let i = start; i < points.length && op !== 'Z'; i++) {
      const p = bindPoint(points[i], world[i], mesh, inverseMatrix);
      nodes.add(p.a);
      nodes.add(p.b);
      nodes.add(p.c);
      coords.push(p);
    }
    commands.push({op, coords});
  };
  for (const {op, points} of source) append(op, points);
  const coords = commands.flatMap(({coords}) => coords);
  return {
    // Precompile SVG punctuation and flat buffers so the frame loop only interpolates and serializes.
    prefixes: commands.flatMap(({op, coords}, i) => {
      const prefix = commands[i - 1]?.op === op && op !== 'M' && op !== 'Z' ? ' ' : op;
      return coords.length ? coords.map((_, j) => j ? ' ' : prefix) : [prefix];
    }),
    pointsPerCommand: Uint8Array.from(commands, ({coords}) => coords.length),
    positions: Float32Array.from(coords.flatMap(({x, y}) => [x, y])),
    indices: Uint16Array.from(coords.flatMap(({a, b, c}) => [a, b, c])),
    weights: Float32Array.from(coords.flatMap(({wa, wb, wc}) => [wa, wb, wc])),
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

function pathBinding(element, mesh, matrix) {
  const original = element.getAttribute('d');
  const inverseMatrix = inverse(matrix);
  const path = original && inverseMatrix && bindPath(original, mesh, matrix, inverseMatrix);
  if (!path) return null;
  const {nodes} = path;
  const lastX = new Float32Array(nodes.length);
  const lastY = new Float32Array(nodes.length);
  let dirty = true;
  return {
    update(dx, dy) {
      if (!dirty && !nodes.some((node, i) => Math.abs(dx[node] - lastX[i]) > 0.23 || Math.abs(dy[node] - lastY[i]) > 0.23)) return 0;
      dirty = false;
      for (let i = 0; i < nodes.length; i++) {
        lastX[i] = dx[nodes[i]];
        lastY[i] = dy[nodes[i]];
      }
      return Number(useAttribute(element, 'd', original, pathData(path, inverseMatrix, dx, dy)));
    },
    restore() {
      dirty = true;
      return Number(useAttribute(element, 'd', original, null));
    },
  };
}

function matrixText(matrix) {
  return `matrix(${matrix.map((value) => Math.round(value * 1e6) / 1e6).join(' ')})`;
}

function affineBinding(element, attribute, originalMatrix, space, mesh, box) {
  const {x, y, width, height} = box;
  const home = [[x, y], [x + Math.max(2, width), y], [x, y + Math.max(2, height)]];
  const back = inverse(space);
  if (!back || !home.every((p) => p.every(Number.isFinite))) return null;
  const controls = home.map((p) => bindPoint(p, point(space, p), mesh, back));
  const original = element.getAttribute(attribute);
  let revised = null;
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
      return Number(useAttribute(element, attribute, original, next));
    },
    restore() {
      revised = null;
      return Number(useAttribute(element, attribute, original, null));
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
  let restored = true;
  let active = true;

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
        multiply(matrix, transform), mesh, gradientBox(copy));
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
      const bind = box ? affineBinding(element, 'transform', transform, matrix, mesh, box)
        : pathBinding(element, mesh, matrix);
      if (bind) {
        work.push(bind);
        stats[box ? 'affine' : 'paths']++;
      } else stats.unsupported++;
    } else if (AFFINE_SHAPES.has(tag)) {
      const box = shapeBox(element);
      const bind = box && affineBinding(element, 'transform', transform, matrix, mesh, box);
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
  const api = {
    stats,
    update(forceStatic = false) {
      if (!active) return 0;
      let peak = 0;
      if (!forceStatic) {
        for (let i = 0; i < mesh.parts.length; i++) {
          const p = mesh.parts[i];
          dx[i] = p.x - p.ox;
          dy[i] = p.y - p.oy;
          peak = Math.max(peak, Math.abs(dx[i]), Math.abs(dy[i]));
        }
      }
      let writes = 0;
      if (forceStatic || peak < 0.17) {
        if (!restored) for (const binding of work) writes += binding.restore();
        restored = true;
      } else {
        for (const binding of work) writes += binding.update(dx, dy);
        restored = false;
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
