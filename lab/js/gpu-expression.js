import {sampleDisp} from './scene.js';
import {pawBlushTexture} from './paw-expression.js';

const FACE_PARTS = ['face', 'face-pout'];
const EYE_PARTS = ['eyes-open', 'eyes-pout', 'eyes-closed'];
const SKIP = {frames: []};
const unit = x => Math.min(1, Math.max(0, x));
const smooth = x => { const t = unit(x); return t * t * (3 - 2 * t); };

function interval(axis, value) {
  const last = axis.length - 1;
  if (value <= axis[0]) return [0, 0];
  if (value >= axis[last]) return [last, 0];
  let hi = 1;
  while (axis[hi] <= value) hi++;
  const lo = hi - 1;
  return [lo, (value - axis[lo]) / (axis[hi] - axis[lo])];
}

function headPose(mesh, forceStatic) {
  if (forceStatic || !mesh) return [1, 0, 0, 1, 0, 0];
  const x = 364, y = 500, span = 22;
  const pivot = sampleDisp(mesh, x, y);
  const right = sampleDisp(mesh, x + span, y);
  const down = sampleDisp(mesh, x, y + span);
  const a = (right.x - pivot.x) / span;
  const b = (right.y - pivot.y) / span;
  const c = (down.x - pivot.x) / span;
  const d = (down.y - pivot.y) / span;
  return [1 + a, b, c, 1 + d, pivot.x - a * x - c * y, pivot.y - b * x - d * y];
}

function weights([f, ft], [c, ct], [d, dt], faceCount, closureCount) {
  const stride = closureCount * faceCount;
  const index = d * stride + c * faceCount + f;
  // 三轴使用一致的四面体划分，快速闭眼与尾巴眨眼交接时帧权重连续。
  const corners = [[ft, 1], [ct, faceCount], [dt, stride]].sort((a, b) => b[0] - a[0]);
  const [[u, x], [v, y], [w, z]] = corners;
  return [[index, 1 - u], [index + x, u - v], [index + x + y, v - w], [index + x + y + z, w]];
}

function collect(frames, pairs) {
  const selected = [];
  for (const [index, alpha] of pairs) {
    if (alpha <= 0) continue;
    const gpu = frames[index];
    const previous = selected.find(frame => frame.gpu === gpu);
    if (previous) previous.alpha += alpha;
    else selected.push({gpu, alpha});
  }
  return selected;
}

function validAxis(axis) {
  return Array.isArray(axis) && axis.length >= 2 && axis[0] === 0 && axis.at(-1) === 1 &&
    axis.every((value, i) => !i || value > axis[i - 1]);
}

/** 两个相邻 z 层沿用同一个头部仿射。选择器的帧权重由 GPU 预乘合成。 */
export function createGPUExpression(manifest, images) {
  const {axes, tracks, pages} = manifest;
  if (manifest.version !== 1 || !Array.isArray(pages) || pages.length !== images.length ||
      ![axes?.face, axes?.closure, axes?.drop].every(validAxis)) throw new Error('表情图集清单无效');
  const faceCount = axes.face.length;
  const closureCount = axes.closure.length;
  const textures = images.map(image => ({image}));
  const readTrack = (track, count) => {
    if (track?.frames?.length !== count) throw new Error('表情图集轨道无效');
    const unique = new Map();
    return track.frames.map(({page, rect, bounds}) => {
      const texture = textures[page];
      if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) ||
          bounds[2] <= 0 || bounds[3] <= 0) throw new Error('表情图集帧坐标无效');
      if (!texture?.image || !Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isInteger) ||
          rect[0] < 0 || rect[1] < 0 || rect[2] <= 0 || rect[3] <= 0 ||
          rect[0] + rect[2] > pages[page].width || rect[1] + rect[3] > pages[page].height) {
        throw new Error('表情图集帧区域无效');
      }
      const key = `${page}:${rect}`;
      if (!unique.has(key)) unique.set(key, {image: texture.image, bounds, rect});
      return unique.get(key);
    });
  };
  const faceFrames = readTrack(tracks?.face, faceCount);
  const eyeFrames = readTrack(tracks?.eyes, faceCount * closureCount * axes.drop.length);

  function activeTrack(item, items, only) {
    if (only || !items) return null;
    const ids = FACE_PARTS.includes(item.id) ? FACE_PARTS : EYE_PARTS;
    if (!ids.includes(item.id) || !ids.every(id => items.some(layer => layer.id === id && layer.visible !== false))) return null;
    return ids;
  }

  function affineForHit(item, {items, only, forceStatic = false} = {}) {
    if (!activeTrack(item, items, only)) return null;
    const face = items.find(layer => layer.id === 'face');
    return headPose(face?.mesh, forceStatic);
  }

  const blush = pawBlushTexture();
  function expression(item, {items, mood = {}, P = {}, only, forceStatic = false} = {}) {
    const ids = activeTrack(item, items, only);
    if (!ids) return undefined;
    if (item.id !== ids[0]) {
      // 口鼻图集已在 face 绘制；复用其后、眼睛前的槽位做 source-over 腮红。
      if (item.id !== 'face-pout' || !(mood.pawBlush > 0)) return SKIP;
      const face = items.find(layer => layer.id === 'face');
      const alpha = unit(mood.pawBlush);
      const warm = unit(mood.pawShyMarks ?? 0);
      const frames = collect([blush.hot, blush.warm], [[0, alpha * (1 - warm)], [1, alpha * warm]]);
      return {frames, affine: headPose(face?.mesh, forceStatic)};
    }
    const face = items.find(layer => layer.id === 'face');
    const faceMix = Math.max(smooth(mood.poutFace ?? 0), unit(P.expressionPreview ?? 0));
    const f = interval(axes.face, faceMix);
    const affine = headPose(face?.mesh, forceStatic);
    if (ids === FACE_PARTS) return {frames: collect(faceFrames, [[f[0], 1 - f[1]], [f[0] + 1, f[1]]]), affine};

    const fast = Math.max(unit(mood.eyes ?? 0), unit(P.eyePreview ?? 0));
    const tail = smooth(mood.poutBlink ?? 0);
    const closure = Math.max(fast, tail);
    const maxDrop = smooth(closure / 0.4);
    const drop = maxDrop > 0 ? unit(smooth((tail - fast) / 0.4) / maxDrop) : 0;
    const c = interval(axes.closure, closure);
    const d = interval(axes.drop, drop);
    const pairs = weights(f, c, d, faceCount, closureCount);
    return {frames: collect(eyeFrames, pairs), affine};
  }

  expression.atlasTextures = textures;
  expression.textures = [...textures, blush];
  expression.affineForHit = affineForHit;
  return expression;
}
