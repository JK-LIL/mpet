const SVG = 'http://www.w3.org/2000/svg';
const unit = value => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
const smooth = value => { const t = unit(value); return t * t * (3 - 2 * t); };

/**
 * 运动模块已经平滑 enjoy / shy / anger；这里只决定各渲染层的份额。
 * 不把脚的效果写回头/尾状态机，停止后直接回到原有表情。
 */
export function resolvePawExpression(mood, pawReaction, {headContact = false} = {}) {
  const enjoy = unit(pawReaction?.enjoy);
  const shy = unit(pawReaction?.shy);
  const anger = unit(pawReaction?.anger);
  if (!(enjoy || shy || anger)) return mood;

  // 先从羞涩闭眼睁开，再让眉嘴进入噘嘴；有效猛拽能达到作者的微恼端点。
  const opening = smooth(anger / 0.53);
  const pawClosure = smooth((enjoy - 0.16) / 0.71) * (1 - opening);
  const pawPout = unit((anger - 0.16) / 0.66);
  const eyes = Math.max(unit(mood.eyes) * (headContact ? 1 : 1 - opening), pawClosure);
  const blush = 0.80 * smooth(shy);
  const flush = blush + (0.96 - blush) * smooth(anger / 0.86);
  // 轻按也有羞纹；但真生气时先退掉羞纹，只留下更深的红晕。
  const marks = unit(shy / 0.26) * (1 - smooth(anger / 0.56));
  return {
    ...mood,
    eyes,
    poutFace: Math.max(unit(mood.poutFace), pawPout),
    poutEyes: Boolean(mood.poutEyes || pawPout >= 0.5),
    pawClosure,
    pawAnger: anger,
    pawBlush: flush,
    pawShyMarks: marks,
  };
}

// 羞色沿颧骨舒展，怒红更浓且内收；羞纹正好重合普通脸已有的三笔，不新增第二排。
// 两后端共用几何。两个小槽自带透明边，放在同一张独立 Canvas，不影响表情主图集。
const BOUNDS = [136, 506, 456, 76];
const AXIS = 728;
const HOT = {cx: 214, cy: 549, rx: 55, ry: 30, color: '#e4486a', alphas: [0.72, 0.49, 0.14, 0]};
const WARM = {cx: 203, cy: 541, rx: 64, ry: 32, color: '#f37688', alphas: [0.65, 0.51, 0.21, 0]};
const OFFSETS = [0, 0.42, 0.74, 1];
const HATCH = [[175, 545, 182, 535], [188, 548, 196, 536], [203, 549, 209, 540]];
const HATCH_COLOR = '#c85972';
const HATCH_WIDTH = 4.2;
const HATCH_ALPHA = 0.89;
const X = (x, right) => right ? AXIS - x : x;
let cachedTexture;
let nextGradient = 0;

export function pawBlushTexture() {
  if (cachedTexture) return cachedTexture;
  const [x, y, w, h] = BOUNDS;
  const image = document.createElement('canvas');
  const scale = 0.75;
  const width = w * scale, height = h * scale;
  image.width = width;
  image.height = height * 2;
  const ctx = image.getContext('2d');
  if (!ctx) throw new Error('无法创建脚部表情纹理画布');
  const frame = ({cx, cy, rx, ry, color, alphas}, slot, hatch) => {
    ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale + slot * height);
    for (const right of [false, true]) {
      ctx.save();
      ctx.translate(X(cx, right), cy);
      ctx.scale(rx, ry);
      const shade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      OFFSETS.forEach((offset, i) => shade.addColorStop(offset, `${color}${Math.round(255 * alphas[i]).toString(16).padStart(2, '0')}`));
      ctx.fillStyle = shade;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
      if (!hatch) continue;
      ctx.save();
      ctx.strokeStyle = HATCH_COLOR;
      ctx.lineWidth = HATCH_WIDTH;
      ctx.lineCap = 'round';
      ctx.globalAlpha = HATCH_ALPHA;
      ctx.beginPath();
      for (const [x0, y0, x1, y1] of HATCH) {
        ctx.moveTo(X(x0, right), y0);
        ctx.lineTo(X(x1, right), y1);
      }
      ctx.stroke();
      ctx.restore();
    }
    return {image, bounds: BOUNDS, rect: [0, slot * height, width, height]};
  };
  cachedTexture = {image, hot: frame(HOT, 0, false), warm: frame(WARM, 1, true)};
  return cachedTexture;
}

function attr(node, name, value) {
  const text = String(value);
  if (node.getAttribute(name) !== text) node.setAttribute(name, text);
}

/** 懒挂载：不含脚状态的 SVG/离线图集导出不会新增节点。 */
export function bindPawBlush(anchor) {
  let overlay, hot, warm;
  return {
    update(alpha, pose, marks) {
      alpha = Math.round(unit(alpha) * 1000) / 1000;
      if (!overlay && alpha > 0) {
        const svg = name => anchor.ownerDocument.createElementNS(SVG, name);
        overlay = svg('g');
        overlay.setAttribute('data-expr-runtime', 'paw-blush');
        overlay.setAttribute('pointer-events', 'none');
        const defs = svg('defs');
        overlay.appendChild(defs);
        const layer = ({cx, cy, rx, ry, color, alphas}, mode) => {
          const group = svg('g');
          group.setAttribute('data-paw-blush-style', mode);
          const gradient = svg('radialGradient');
          gradient.id = `mera-paw-blush-${++nextGradient}`;
          for (const [i, offset] of OFFSETS.entries()) {
            const stop = svg('stop');
            stop.setAttribute('offset', offset);
            stop.setAttribute('stop-color', color);
            stop.setAttribute('stop-opacity', alphas[i]);
            gradient.appendChild(stop);
          }
          defs.appendChild(gradient);
          for (const right of [false, true]) {
            const ellipse = svg('ellipse');
            for (const [name, value] of Object.entries({cx: X(cx, right), cy, rx, ry, fill: `url(#${gradient.id})`})) {
              ellipse.setAttribute(name, value);
            }
            group.appendChild(ellipse);
            if (mode !== 'warm') continue;
            const hatch = svg('path');
            hatch.setAttribute('d', HATCH.map(([x0, y0, x1, y1]) => `M${X(x0, right)} ${y0} L${X(x1, right)} ${y1}`).join(' '));
            hatch.setAttribute('fill', 'none');
            hatch.setAttribute('stroke', HATCH_COLOR);
            hatch.setAttribute('stroke-width', HATCH_WIDTH);
            hatch.setAttribute('stroke-linecap', 'round');
            hatch.setAttribute('opacity', HATCH_ALPHA);
            group.appendChild(hatch);
          }
          overlay.appendChild(group);
          return group;
        };
        hot = layer(HOT, 'hot');
        warm = layer(WARM, 'warm');
        anchor.after(overlay);
      }
      if (!overlay) return;
      attr(overlay, 'opacity', alpha);
      if (alpha > 0) {
        const t = Math.round(unit(marks) * 1000) / 1000;
        // SVG 用 source-over 淡变，GPU 用预乘帧权重；端点相同，中段为短促的暖→浓红过渡。
        attr(hot, 'opacity', 1 - t);
        attr(warm, 'opacity', t);
        attr(overlay, 'transform', pose);
      }
    },
    destroy() {
      overlay?.remove();
      overlay = hot = warm = null;
    },
  };
}
