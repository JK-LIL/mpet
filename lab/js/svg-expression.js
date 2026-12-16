import {sampleDisp} from './scene.js';
import {clamp} from './util.js';
import {bindPawBlush} from './paw-expression.js';

const SVG = 'http://www.w3.org/2000/svg';
const PARTS = ['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed'];
const authoredAttributes = new WeakMap();
let nextClip = 0;

const mix = (a, b, t) => a + (b - a) * t;
const unit = (x) => clamp(x, 0, 1);
const smooth = (x) => { const t = unit(x); return t * t * (3 - 2 * t); };
const round = (x) => Math.round(x * 1000) / 1000;

function basis(node, name) {
  if (!authoredAttributes.has(node)) authoredAttributes.set(node, new Map());
  const attrs = authoredAttributes.get(node);
  if (!attrs.has(name)) attrs.set(name, node.getAttribute(name));
  return attrs.get(name);
}

function set(node, name, value) {
  if (value == null) {
    if (node.hasAttribute(name)) node.removeAttribute(name);
  } else {
    const text = String(value);
    if (node.getAttribute(name) !== text) node.setAttribute(name, text);
  }
}

function opacity(node, value) {
  const a = basis(node, 'opacity');
  set(node, 'opacity', value === 1 ? a : round(Number(a ?? 1) * value));
}

function mark(node, name, prefix) {
  return node?.querySelector(`[data-expr="${name}"]`) ??
    (prefix ? [...(node?.querySelectorAll('path') ?? [])].find((p) => p.getAttribute('d')?.startsWith(prefix)) : null);
}

function affine(item, x, y, forceStatic) {
  if (forceStatic || !item?.mesh) return '';
  const d = sampleDisp(item.mesh, x, y);
  const r = sampleDisp(item.mesh, x + 22, y);
  const b = sampleDisp(item.mesh, x, y + 22);
  const a = (r.x - d.x) / 22;
  const c = (b.x - d.x) / 22;
  const s = (r.y - d.y) / 22;
  const e = (b.y - d.y) / 22;
  const matrix = [1 + a, s, c, 1 + e, d.x - a * x - c * y, d.y - s * x - e * y].map(round);
  return matrix.join(' ') === '1 0 0 1 0 0' ? '' : `matrix(${matrix.join(' ')})`;
}

function transform(node, pose, extra = '') {
  const initial = basis(node, 'transform');
  const value = [pose, initial, extra].filter(Boolean).join(' ');
  set(node, 'transform', value || initial);
}

// 对应控制点在绑定时整理成同样的曲线段。每帧只插值数值并写回 d。
function curve(template, from, to) {
  const fragments = template.split('#');
  return (t) => {
    let d = fragments[0];
    for (let i = 0; i < from.length; i++) d += round(mix(from[i], to[i], t)) + fragments[i + 1];
    return d;
  };
}

function compatiblePath(from, to) {
  const number = /-?(?:\d*\.\d+|\d+)/g;
  const template = from.replace(number, '#');
  if (template !== to.replace(number, '#')) return null;
  return curve(template, from.match(number).map(Number), to.match(number).map(Number));
}

const mouthPath = curve('M# # C# # # # # # C# # # # # # C# # # # # # C# # # # # # C# # # # # # C# # # # # # Z',
  [346, 568, 356.667, 568, 362.667, 565.667, 364, 561,
    366, 563, 368.583, 564.417, 371.75, 565.5, 374.917, 566.583, 378.667, 567.5, 383, 568,
    379.667, 584, 373.333, 591.667, 364, 591,
    359.667, 590.667, 356, 588.5, 353, 584.75, 350, 581, 347.667, 575.667, 346, 568],
  [343, 570, 349, 568, 353, 559, 361, 560, 367, 561, 369, 565, 374, 563,
    378, 561, 382, 562.667, 386, 568, 378, 567, 376, 572, 371, 572,
    366, 573, 360, 567, 356, 568, 353.333, 571.333, 349, 572, 343, 570]);

const smileLip = curve('M# # L# # C# # # # # # M# # C# # # # # #',
  [364, 544, 364, 559, 359, 572, 342, 572, 335, 562, 364, 559, 370, 572, 387, 572, 393, 562],
  [364, 544, 362, 557, 357, 557, 349, 568, 343, 570, 362, 557, 369, 565, 377, 563, 386, 568]);

function bindWhiskers(face, pout, overlay) {
  const whiteFrom = 'M304 545 Q254 522';
  const whiteTo = 'M306 548 Q267 526';
  const select = (group, prefix) => [...group.querySelectorAll('path')]
    .filter((node) => node.getAttribute('d')?.startsWith(prefix));
  const sources = select(face, whiteFrom);
  const targets = select(pout, whiteTo);
  if (sources.length !== 2 || targets.length !== 2) return null;
  const whiskerNodes = (line) => {
    const nodes = [line];
    for (let n = line.previousElementSibling; n?.localName === 'circle'; n = n.previousElementSibling) nodes.unshift(n);
    return nodes;
  };
  const tracks = sources.map((line, i) => [whiskerNodes(line), whiskerNodes(targets[i])]);
  if (tracks.some(([from, to]) => from.length !== to.length)) return null;
  const bindings = tracks.flatMap(([from, to], side) => {
    const group = overlay.ownerDocument.createElementNS(SVG, 'g');
    if (side === 1) group.setAttribute('transform', 'translate(728 0) scale(-1 1)');
    overlay.prepend(group);
    return from.map((source, i) => {
      const target = to[i];
      const node = source.cloneNode(false);
      group.appendChild(node);
      const attrs = source.localName === 'circle' ? ['cx', 'cy', 'r'] : ['stroke-width'];
      const numbers = attrs.map((attr) => [attr, Number(basis(source, attr)), Number(basis(target, attr))]);
      const path = source.localName === 'path' ? compatiblePath(basis(source, 'd'), basis(target, 'd')) : null;
      const style = source.localName === 'circle' ? 'fill' : 'stroke';
      const fromColor = basis(source, style);
      const toColor = basis(target, style);
      const fromAlpha = Number(basis(source, 'opacity') ?? 1);
      const toAlpha = Number(basis(target, 'opacity') ?? 1);
      return {
        update(t, shared) {
          opacity(source, shared ? 0 : 1);
          opacity(target, shared ? 0 : 1);
          set(node, 'opacity', shared ? round(mix(fromAlpha, toAlpha, t)) : 0);
          if (!shared) return;
          for (const [attr, a, b] of numbers) set(node, attr, round(mix(a, b, t)));
          if (path) set(node, 'd', path(t));
          set(node, style, color(fromColor, toColor, t));
        },
        restore() {
          opacity(source, 1);
          opacity(target, 1);
        },
      };
    });
  });
  return bindings;
}

function bindMouth(face, pout) {
  const main = mark(face, 'mouth-main', 'M346 568');
  const other = mark(pout, 'mouth-main', 'M343 570');
  const lip = mark(face, 'mouth-smile', 'M364 544 L364 559');
  const philtrum = mark(pout, 'mouth-philtrum', 'M364 544 Q365');
  const tongue = mark(face, 'mouth-tongue', 'M350 577');
  const glint = mark(face, 'mouth-glint', 'M355 578');
  const shine = mark(face, 'mouth-shine', 'M349 594');
  const poutShine = mark(pout, 'mouth-shine', 'M355 577');
  if (!(main && other && lip && philtrum && tongue && glint && shine && poutShine)) return null;

  // 口部与共用鼻子放在腮红两层上方，始终只有一套实色轮廓。
  const overlay = face.ownerDocument.createElementNS(SVG, 'g');
  overlay.setAttribute('data-expr-runtime', 'mouth');
  pout.after(overlay);
  for (const attr of ['stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'fill', 'fill-rule', 'stroke', 'stroke-width', 'color']) {
    set(overlay, attr, face.getAttribute(attr));
  }
  const whiskers = bindWhiskers(face, pout, overlay);
  let lastMix;
  let lastShown;
  const nose = (after) => {
    const nodes = [];
    for (let n = after.nextElementSibling; n; n = n.nextElementSibling) nodes.push(n);
    return nodes;
  };
  const sourceNose = nose(shine);
  const targetNose = nose(poutShine);
  const originals = [main, tongue, glint, lip, shine, ...sourceNose].map((n) => {
    const place = face.ownerDocument.createComment('mera-expression');
    n.before(place);
    overlay.appendChild(n);
    return [place, n];
  });
  const hiddenTarget = [other, philtrum, poutShine, ...targetNose];
  const smileD = basis(main, 'd');
  const poutD = basis(other, 'd');
  const lipD = basis(lip, 'd');
  const puckerD = basis(philtrum, 'd');
  const shineD = basis(shine, 'd');
  const poutShineD = basis(poutShine, 'd');
  const fill = basis(main, 'fill');
  const poutFill = basis(other, 'fill');
  const stroke = basis(lip, 'stroke');
  const poutStroke = basis(philtrum, 'stroke');
  const width = Number(basis(lip, 'stroke-width'));
  const poutWidth = Number(basis(philtrum, 'stroke-width'));
  const lipOpacity = Number(basis(lip, 'opacity') ?? 1);
  const poutLipOpacity = Number(basis(philtrum, 'opacity') ?? 1);
  const shinePath = curve('M# # Q# # # #', [349, 594, 364, 599, 377, 594], [355, 577, 362, 580, 370, 578]);
  const shineStroke = basis(shine, 'stroke');
  const poutShineStroke = basis(poutShine, 'stroke');

  return {
    overlay,
    update(t, pose, showFace, showPout) {
      const showOverlay = showFace;
      transform(overlay, pose);
      t = showPout ? t : 0;
      const showBoth = showFace && showPout;
      if (t === lastMix && showOverlay === lastShown?.face && showBoth === lastShown?.both) return;
      lastMix = t;
      lastShown = {face: showOverlay, both: showBoth};
      opacity(overlay, Number(showOverlay));
      for (const node of hiddenTarget) opacity(node, showOverlay ? 0 : 1);
      for (const binding of whiskers ?? []) binding.update(t, showBoth);
      const pucker = smooth((t - 0.74) / 0.26);
      set(main, 'd', t === 0 ? smileD : t === 1 ? poutD : mouthPath(t));
      set(main, 'fill', color(fill, poutFill, t));
      set(lip, 'd', t === 0 ? lipD : pucker > 0.5 ? puckerD : smileLip(t));
      set(lip, 'stroke', color(stroke, poutStroke, t));
      set(lip, 'stroke-width', round(mix(width, poutWidth, t)));
      set(lip, 'opacity', round(Math.abs(1 - 2 * pucker) * mix(lipOpacity, poutLipOpacity, t)));
      set(shine, 'd', t === 0 ? shineD : t === 1 ? poutShineD : shinePath(t));
      set(shine, 'stroke', color(shineStroke, poutShineStroke, t));
      set(shine, 'opacity', round(mix(0.95, 0.91, t)));
      const tongueAmount = 1 - smooth(t / 0.55);
      const tonguePose = t === 0 ? '' : `translate(364 572) scale(${round(0.72 + 0.28 * tongueAmount)} ${round(0.1 + 0.9 * tongueAmount)}) translate(-364 -572)`;
      opacity(tongue, tongueAmount);
      opacity(glint, tongueAmount);
      transform(tongue, tonguePose);
      transform(glint, tonguePose);
    },
    destroy() {
      for (const [place, node] of originals) {
        for (const attr of ['d', 'fill', 'stroke', 'stroke-width', 'opacity', 'transform']) set(node, attr, basis(node, attr));
        place.replaceWith(node);
      }
      for (const node of hiddenTarget) opacity(node, 1);
      for (const binding of whiskers ?? []) binding.restore();
      overlay.remove();
    },
  };
}

function color(from, to, t) {
  if (t === 0 || from === to) return from;
  if (t === 1) return to;
  if (!/^#[\da-f]{6}$/i.test(from) || !/^#[\da-f]{6}$/i.test(to)) return t < 0.5 ? from : to;
  const a = Number.parseInt(from.slice(1), 16);
  const b = Number.parseInt(to.slice(1), 16);
  const channels = [16, 8, 0].map((shift) => Math.round(mix((a >> shift) & 255, (b >> shift) & 255, t)));
  return `rgb(${channels.join(' ')})`;
}

// 顺着上睑、内眼角和下睑配对，保留睑口整体曲率。
const smileAperture = [-56, 0, -50, -30, -31, -52, -2, -52, 31, -52, 50, -27, 55, 8,
  56, 17, 62, 23, 46, 30, 16, 67, -43, 58, -56, 0];
const poutAperture = [-56, -4, -44, -29, -22, -38, 2, -34, 28, -30, 42, -10, 57, 12,
  50, 15, 47, 23, 41, 25, 11, 48, -35, 43, -56, -4];
const browPath = curve('M# # C# # # # # # Q# # # # C# # # # # # Q# # # # Z',
  [-47, -62, -35.6, -77, -21.77, -82.55, -4.88, -78.93, -1.55, -78.11, 2, -77,
    -16, -77.67, -32.33, -72.67, -47, -62, -47, -62, -47, -62],
  [-42, -65, -25, -76, 1, -72, 23, -60, 29, -56, 25, -54,
    5, -57, -15, -68, -42, -63, -44, -63, -42, -65]);

const closedAperture = [-56, 9, -45, -18, -20, -33, 5, -32, 29, -31, 48, -14, 61, 10,
  48, -14, 29, -31, 5, -32, -20, -33, -45, -18, -56, 9];

function apertureGeometry(pout, closure, drop) {
  const points = smileAperture.map((n, i) => mix(mix(n, poutAperture[i], pout), closedAperture[i], closure) + (i % 2 ? drop : 0));
  points[0] = points[24];
  points[1] = points[25];
  const p = points.map(round);
  const pair = (i) => `${p[i]} ${p[i + 1]}`;
  const segment = (i) => `C${pair(i)} ${pair(i + 2)} ${pair(i + 4)}`;
  const top = `M${pair(0)} ${segment(2)} ${segment(8)}`;
  const rest = `${segment(14)} ${segment(20)}`;
  const fan = [0.08, 0.25, 0.43].map((t, i) => {
    const u = 1 - t;
    const at = (axis) => round(u ** 3 * p[axis] + 3 * u * u * t * p[2 + axis] + 3 * u * t * t * p[4 + axis] + t ** 3 * p[6 + axis]);
    const x = at(0);
    const y = at(1);
    const outer = mix(1, 0.85, closure);
    return `M${x - 4} ${y + 2} Q${x - 10} ${y - 1} ${round(x - (15 - 3 * i) * outer)} ${round(y - (9 + 2 * i) * outer)} Q${x - 4} ${y - 4} ${x + 3} ${y + 1}Z`;
  }).join(' ');
  return {full: `${top} ${rest}Z`, top, bottom: `M${pair(12)} ${rest}`, fan};
}

const EYE_TRANSFORMS = [
  ['translate(253 459)', 'translate(253 463) rotate(2)'],
  ['translate(475 459) scale(-1 1)', 'translate(475 460) scale(-1 1) rotate(-2)'],
];

function eyeNode(layer, index, pout = false) {
  if (!layer) return null;
  const side = index === 0 ? 'eye-left' : 'eye-right';
  const named = mark(layer, side);
  if (named) return named;
  const expected = EYE_TRANSFORMS[index][Number(pout)];
  return [...layer.querySelectorAll('g[transform]')].find((node) => basis(node, 'transform') === expected);
}

function bindBrow(openEye, poutEye, closedEye) {
  const normal = mark(openEye, 'brow', 'M-47 -62 Q-28');
  const target = mark(poutEye, 'brow', 'M-42 -65 C-25');
  const closed = mark(closedEye, 'brow', 'M-47 -62 Q-28');
  if (!(normal && target)) return () => {};
  const from = basis(normal, 'd');
  const to = basis(target, 'd');
  const closedD = closed && basis(closed, 'd');
  const fromFill = basis(normal, 'fill');
  const toFill = basis(target, 'fill');
  const fromAlpha = Number(basis(normal, 'opacity') ?? 1);
  const toAlpha = Number(basis(target, 'opacity') ?? 1);
  return (t) => {
    const path = t === 0 ? from : t === 1 ? to : browPath(t);
    const fill = color(fromFill, toFill, t);
    set(normal, 'd', path);
    set(normal, 'fill', fill);
    set(normal, 'opacity', round(mix(fromAlpha, toAlpha, t)));
    if (closed) {
      set(closed, 'd', t === 0 ? closedD : path);
      set(closed, 'fill', t === 0 ? basis(closed, 'fill') : fill);
      set(closed, 'opacity', t === 0 ? basis(closed, 'opacity') : round(mix(fromAlpha, toAlpha, t)));
    }
  };
}

function bindAperture(eye, poutEye, defs, index) {
  const aperture = mark(eye, 'aperture', 'M-56 0 C-50');
  const target = mark(poutEye, 'aperture', 'M-56 -4 C-44');
  const iris = mark(eye, 'iris') ?? eye?.querySelector('g[clip-path]');
  if (!(aperture && target && iris && defs)) return null;
  const originalD = basis(aperture, 'd');
  const targetD = basis(target, 'd');
  const originalClip = basis(iris, 'clip-path');
  const clip = defs.ownerDocument.createElementNS(SVG, 'clipPath');
  const clipPath = defs.ownerDocument.createElementNS(SVG, 'path');
  clip.id = `mera-expression-clip-${++nextClip}`;
  clip.appendChild(clipPath);
  defs.appendChild(clip);

  const irisPaint = defs.ownerDocument.createElementNS(SVG, 'g');
  irisPaint.append(...iris.childNodes);
  iris.appendChild(irisPaint);
  const brow = mark(eye, 'brow', 'M-47 -62 Q-28');
  const lashes = mark(eye, 'lashes', 'M-56 12 Q-58');
  const lower = mark(eye, 'lower-lid', 'M-56 0 C-46');
  const decorations = [...aperture.parentNode.children].filter((n) => n !== iris && n !== aperture && n !== brow && n !== lashes && n !== lower);
  const defineLine = (name, stroke) => {
    const line = defs.ownerDocument.createElementNS(SVG, 'path');
    line.setAttribute('data-expr-runtime', name);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', stroke);
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    (lashes ?? aperture).after(line);
    return line;
  };
  const upperLine = defineLine('upper-lid', lashes?.getAttribute('fill') ?? '#33203e');
  const lowerLine = defineLine('lower-lid', lower?.getAttribute('stroke') ?? '#784b72');
  const lashTips = defineLine('lash-tips', lashes?.getAttribute('fill') ?? '#33203e');
  set(lashTips, 'fill', lashes?.getAttribute('fill') ?? '#33203e');
  set(lashTips, 'stroke', 'none');
  const normalTransform = basis(eye, 'transform');
  const originalFill = basis(aperture, 'fill');
  const look = index === 0 ? 5 : -5;
  const right = index === 1;
  const runtimeMark = basis(aperture, 'data-expr-runtime');
  set(aperture, 'data-expr-runtime', 'aperture');
  return {
    update(t, closure, drop) {
      const neutral = t === 0 && closure === 0 && drop === 0;
      const shape = neutral ? null : apertureGeometry(t, closure, drop);
      const d = neutral ? originalD : shape.full;
      set(aperture, 'd', d);
      set(clipPath, 'd', d);
      set(iris, 'clip-path', neutral ? originalClip : `url(#${clip.id})`);
      transform(irisPaint, t === 0 && drop === 0 ? '' : `translate(${round(look * t)} ${round(drop * 0.45)})`);
      const pose = t === 0 ? normalTransform : right
        ? `translate(475 ${round(459 + t)}) scale(-1 1) rotate(${round(-2 * t)})`
        : `translate(253 ${round(459 + 4 * t)}) rotate(${round(2 * t)})`;
      set(eye, 'transform', pose);
      set(aperture, 'fill', neutral ? originalFill : '#fff8f7');
      const change = Math.max(t, closure);
      const vectorWeight = smooth(change / 0.18);
      if (lashes) opacity(lashes, 1 - vectorWeight);
      if (lower) opacity(lower, 1 - vectorWeight);
      for (const n of decorations) opacity(n, 1 - smooth(change / 0.26));
      if (shape) {
        set(upperLine, 'd', shape.top);
        set(lowerLine, 'd', shape.bottom);
        set(lashTips, 'd', shape.fan);
        set(upperLine, 'stroke-width', round(mix(7.8, 5.6, closure)));
        set(lowerLine, 'stroke-width', round(mix(2.1, 1.15, closure)));
      } else {
        for (const line of [upperLine, lowerLine, lashTips]) set(line, 'd', null);
      }
      opacity(upperLine, vectorWeight);
      opacity(lashTips, vectorWeight);
      opacity(lowerLine, vectorWeight * (1 - smooth((closure - 0.78) / 0.22)));
    },
    destroy() {
      set(aperture, 'data-expr-runtime', runtimeMark);
      clip.remove();
      upperLine.remove();
      lowerLine.remove();
      lashTips.remove();
      irisPaint.replaceWith(...irisPaint.childNodes);
    },
  };
}

/** 绑定分件作者坐标。精度切换时可用原 SVG 节点重新绑定新网格。 */
export function bindExpression(items) {
  const layers = Object.fromEntries(items.filter(({id, part}) => PARTS.includes(id) && part.group)
    .map((item) => [item.id, {item, group: item.part.group}]));
  const face = layers.face?.group;
  const pout = layers['face-pout']?.group;
  const open = layers['eyes-open']?.group;
  const angry = layers['eyes-pout']?.group;
  const closed = layers['eyes-closed']?.group;
  const mouth = bindMouth(face, pout);
  const pawBlush = face && pout && bindPawBlush(mouth?.overlay ?? pout);
  const eyes = [0, 1].map((i) => {
    const openEye = eyeNode(open, i);
    const poutEye = eyeNode(angry, i, true);
    const closedEye = eyeNode(closed, i);
    return {
      brow: bindBrow(openEye, poutEye, closedEye),
      aperture: bindAperture(openEye, poutEye, layers['eyes-open']?.item.part.defs, i),
    };
  });
  const morphEyes = eyes.every(({aperture}) => !!aperture);
  const entries = Object.entries(layers);
  let lastShape;
  return {
    update({forceStatic = false, alpha = {}, squash = {}, mood = {}, P = {}, shown, only} = {}) {
      const isShown = (layer) => !!layer && (shown ? shown.has(layer.group) : layer.item.visible !== false && (!only || only === layer.item.id));
      const showFace = isShown(layers.face);
      const showPout = isShown(layers['face-pout']);
      const showOpen = isShown(layers['eyes-open']);
      const showAngry = isShown(layers['eyes-pout']);
      const useMorph = morphEyes && showOpen && showAngry;
      const faceMix = Math.max(smooth(mood.poutFace ?? 0), unit(P.expressionPreview ?? 0));
      const preview = unit(P.eyePreview ?? 0);
      const tail = smooth(mood.poutBlink ?? 0);
      const fast = unit(mood.eyes ?? 0);
      const c = Math.max(fast, tail, preview);
      const drop = 6 * smooth((tail - Math.max(fast, preview)) / 0.4) * Math.sin(c * Math.PI);
      const closing = smooth(c / 0.88);
      const lid = smooth((c - 0.73) / 0.20);
      const openAmount = 1 - lid;
      const eyeMix = showAngry ? faceMix : 0;
      const exactPout = eyeMix === 1 && c === 0;
      const shape = `${round(eyeMix)} ${round(closing)} ${round(drop)} ${useMorph}`;
      if (shape !== lastShape) {
        for (const eye of eyes) {
          eye.brow(useMorph ? eyeMix : 0);
          eye.aperture?.update(useMorph ? eyeMix : 0, useMorph ? closing : 0, useMorph ? drop : 0);
        }
        lastShape = shape;
      }
      for (const [id, {item, group}] of entries) {
        const facePart = id === 'face' || id === 'face-pout';
        const pose = affine(item, 364, facePart ? 548 : 453, forceStatic);
        const sq = squash[id];
        const y = sq?.y ?? 459;
        const extra = !useMorph && !forceStatic && sq && sq.s < 1 ? `translate(0 ${y}) scale(1 ${sq.s}) translate(0 ${-y})` : '';
        transform(group, pose, extra);
        let a = alpha[id] ?? (id === 'eyes-open' ? 1 : 0);
        if (id === 'face') a = showPout ? 1 - faceMix : 1;
        if (id === 'face-pout') a = showFace ? faceMix : 1;
        if (useMorph) {
          if (id === 'eyes-open') a = exactPout ? 0 : openAmount;
          if (id === 'eyes-pout') a = exactPout ? 1 : 0;
          if (id === 'eyes-closed') a = lid;
        } else if (preview > 0 && !facePart) {
          a = id === 'eyes-closed' ? Math.max(a, lid) : a * openAmount;
        }
        opacity(group, a);
      }
      const mouthPose = affine(layers.face?.item, 364, 548, forceStatic);
      mouth?.update(faceMix, mouthPose, showFace, showPout);
      const blushAlpha = showFace && showPout && !only ? mood.pawBlush : 0;
      pawBlush?.update(blushAlpha, mouthPose, mood.pawShyMarks);
    },
    destroy() {
      pawBlush?.destroy();
      mouth?.destroy();
      for (const eye of eyes) {
        eye.brow(0);
        eye.aperture?.update(0, 0, 0);
        eye.aperture?.destroy();
      }
      for (const [, {group}] of entries) {
        opacity(group, 1);
        transform(group, '');
      }
    },
  };
}
