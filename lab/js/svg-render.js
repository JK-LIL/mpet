import {bindDeformer} from './svg-deform.js';
import {bindExpression} from './svg-expression.js';

const FACE_PARTS = new Set(['face', 'face-pout', 'eyes-open', 'eyes-closed', 'eyes-pout']);

function setAttribute(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

// 等半径的 CSS 高斯模糊可在部件做仿射运动时复用合成结果。
function useCompositedBlur(group) {
  for (const element of group.querySelectorAll('[filter]')) {
    if (element.style.filter) continue;
    const id = element.getAttribute('filter').match(/^url\(#([^\s)]+)\)$/)?.[1];
    const filter = id && group.ownerDocument.getElementById(id);
    if (filter?.localName !== 'filter' || filter.children.length !== 1 ||
        filter.getAttribute('color-interpolation-filters') !== 'sRGB' ||
        filter.hasAttribute('primitiveUnits') || filter.hasAttribute('href')) continue;
    const blur = filter.firstElementChild;
    if (blur.localName !== 'feGaussianBlur' || blur.attributes.length !== 1 ||
        !blur.hasAttribute('stdDeviation')) continue;
    const x = blur.stdDeviationX.baseVal;
    if (x > 0 && x === blur.stdDeviationY.baseVal) element.style.filter = `blur(${x}px)`;
  }
}

/** 在加载器挂载的场景上更新 SVG 几何、视图与显隐。 */
export function createSVGRenderer(stage) {
  let camera = null;
  let breath = null;
  let groups = [];
  let lastBreathScale;
  let lastBreathOrigin;
  let lastQuality;
  const deformers = new Map();
  const faceItems = new Map();
  let expression = null;
  let expressionArgs = null;

  function clearExpression() {
    if (expression?.destroy) expression.destroy();
    else if (expression && expressionArgs) expression.update({...expressionArgs, forceStatic: true});
    expression = null;
    expressionArgs = null;
  }

  function clear() {
    for (const {deformer} of deformers.values()) {
      if (deformer.destroy) deformer.destroy();
      else deformer.update(true);
    }
    clearExpression();
    deformers.clear();
    faceItems.clear();
    lastQuality = undefined;
  }

  function render({items, cam, breathScale, breathPivot, forceStatic = false, exact = false, motion, alpha, squash, mood, P, quality, only}) {
    if (!camera || camera.parentNode !== stage) {
      clear();
      camera = stage.querySelector(':scope > [data-mera-camera]');
      breath = camera?.querySelector(':scope > [data-mera-breath]');
      groups = breath ? Array.from(breath.children) : [];
      for (const group of groups) useCompositedBlur(group);
    }
    if (!breath) return;
    if (lastQuality !== quality && lastQuality !== undefined) clear();
    lastQuality = quality;

    setAttribute(stage, 'viewBox', `0 0 ${cam.cw} ${cam.ch}`);
    setAttribute(camera, 'transform', `translate(${cam.tx} ${cam.ty}) scale(${cam.s})`);
    // 把世界坐标的呼吸原点投影到 SVG 根的 CSS 盒，内层 SVG 坐标不必每帧失效。
    const origin = `${(cam.tx + cam.s * breathPivot.x) / cam.cw * 100}% ${(cam.ty + cam.s * breathPivot.y) / cam.ch * 100}%`;
    if (lastBreathOrigin !== origin) {
      stage.style.transformOrigin = origin;
      lastBreathOrigin = origin;
    }
    if (lastBreathScale !== breathScale) {
      stage.style.transform = `scale(${breathScale}) translateZ(0)`;
      lastBreathScale = breathScale;
    }

    const shown = new Set();
    let faceChanged = false;
    for (const item of items) {
      const {group} = item.part;
      const visible = item.visible !== false && (!only || item.id === only);
      if (visible) shown.add(group);
      if (FACE_PARTS.has(item.id)) {
        if (faceItems.get(item.id) !== item) {
          faceItems.set(item.id, item);
          faceChanged = true;
        }
        continue;
      }
      if (!item.mesh) continue;
      let state = deformers.get(group);
      if (state?.item !== item) {
        if (!visible) continue;
        // display:none may prevent getBBox() from measuring the source geometry.
        group.removeAttribute('display');
        if (state?.deformer.destroy) state.deformer.destroy();
        else state?.deformer.update(true);
        state = {item, deformer: bindDeformer(item), static: false};
        deformers.set(group, state);
      }
      if (forceStatic && state.static) continue;
      if (!forceStatic && !visible) continue;
      state.deformer.update(forceStatic, cam.s / cam.dpr, exact, motion);
      state.static = forceStatic;
    }
    if (faceChanged) {
      clearExpression();
      expression = bindExpression(Array.from(faceItems.values()));
    }
    if (expression) {
      expressionArgs = {forceStatic, alpha, squash, mood, P, shown};
      expression.update(expressionArgs);
    }

    for (const group of groups) {
      if (shown.has(group)) {
        if (group.hasAttribute('display')) group.removeAttribute('display');
      } else {
        setAttribute(group, 'display', 'none');
      }
    }
  }

  return {
    render,
    clear,
    // DOM 几何的更新是同步的。bench 读尺寸时刷新待处理布局。
    finish() { stage.getBoundingClientRect(); },
  };
}
