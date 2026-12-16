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
  const blush = 0.48 * shy;
  const flush = blush + (0.88 - blush) * smooth(anger / 0.86);
  return {
    ...mood,
    eyes,
    poutFace: Math.max(unit(mood.poutFace), pawPout),
    poutEyes: Boolean(mood.poutEyes || pawPout >= 0.5),
    pawClosure,
    pawAnger: anger,
    pawBlush: Math.max(blush, flush),
  };
}

// 叠在既有腮红上，不混入微恼五官；小椭圆避开眼线、鼻口和大部分胡须。
// 两后端使用同一个几何及颜色，SVG 无滤镜，Canvas 也只在 GPU 初始化时绘制一次。
const BOUNDS = [144, 514, 440, 72];
const CHEEKS = [207, 521];
const Y = 550, RX = 58, RY = 32;
const COLOR = '#ee557c';
const STOPS = [[0, 0.63], [0.42, 0.43], [0.74, 0.13], [1, 0]];
let cachedTexture;
let nextGradient = 0;

export function pawBlushTexture() {
  if (cachedTexture) return cachedTexture;
  const [x, y, w, h] = BOUNDS;
  const image = document.createElement('canvas');
  const scale = 0.75;
  image.width = w * scale;
  image.height = h * scale;
  const ctx = image.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
  for (const cx of CHEEKS) {
    ctx.save();
    ctx.translate(cx, Y);
    ctx.scale(RX, RY);
    const shade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [offset, alpha] of STOPS) shade.addColorStop(offset, `${COLOR}${Math.round(255 * alpha).toString(16).padStart(2, '0')}`);
    ctx.fillStyle = shade;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  cachedTexture = {image, bounds: BOUNDS};
  return cachedTexture;
}

/** 懒挂载：不含脚状态的 SVG/离线图集导出不会新增节点。 */
export function bindPawBlush(anchor) {
  let overlay;
  return {
    update(alpha, pose) {
      alpha = Math.round(unit(alpha) * 1000) / 1000;
      if (!overlay && alpha > 0) {
        const svg = name => anchor.ownerDocument.createElementNS(SVG, name);
        overlay = svg('g');
        overlay.setAttribute('data-expr-runtime', 'paw-blush');
        overlay.setAttribute('pointer-events', 'none');
        const defs = svg('defs');
        const gradient = svg('radialGradient');
        gradient.id = `mera-paw-blush-${++nextGradient}`;
        for (const [offset, opacity] of STOPS) {
          const stop = svg('stop');
          stop.setAttribute('offset', offset);
          stop.setAttribute('stop-color', COLOR);
          stop.setAttribute('stop-opacity', opacity);
          gradient.appendChild(stop);
        }
        defs.appendChild(gradient);
        overlay.appendChild(defs);
        for (const cx of CHEEKS) {
          const ellipse = svg('ellipse');
          for (const [name, value] of Object.entries({cx, cy: Y, rx: RX, ry: RY, fill: `url(#${gradient.id})`})) {
            ellipse.setAttribute(name, value);
          }
          overlay.appendChild(ellipse);
        }
        anchor.after(overlay);
      }
      if (!overlay) return;
      const opacity = String(alpha);
      if (overlay.getAttribute('opacity') !== opacity) overlay.setAttribute('opacity', opacity);
      if (alpha > 0 && overlay.getAttribute('transform') !== pose) overlay.setAttribute('transform', pose);
    },
    destroy() {
      overlay?.remove();
      overlay = null;
    },
  };
}
