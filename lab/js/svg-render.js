import {bindDeformer} from './svg-deform.js';
import {bindExpression} from './svg-expression.js';

const FACE_PARTS = new Set(['face', 'face-pout', 'eyes-open', 'eyes-closed', 'eyes-pout']);

function setAttribute(element, name, value) {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** 在加载器挂载的场景上更新 SVG 几何、视图与显隐。 */
export function createSVGRenderer(stage) {
  let camera = null;
  let breath = null;
  let groups = [];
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

  function render({items, cam, breathScale, breathPivot, forceStatic = false, alpha, squash, mood, P, quality, only}) {
    if (!camera || camera.parentNode !== stage) {
      clear();
      camera = stage.querySelector(':scope > [data-mera-camera]');
      breath = camera?.querySelector(':scope > [data-mera-breath]');
      groups = breath ? Array.from(breath.children) : [];
    }
    if (!breath) return;
    if (lastQuality !== quality && lastQuality !== undefined) clear();
    lastQuality = quality;

    setAttribute(stage, 'viewBox', `0 0 ${cam.cw} ${cam.ch}`);
    setAttribute(camera, 'transform', `translate(${cam.tx} ${cam.ty}) scale(${cam.s})`);
    setAttribute(breath, 'transform', `translate(${breathPivot.x} ${breathPivot.y}) scale(${breathScale}) translate(${-breathPivot.x} ${-breathPivot.y})`);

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
      state.deformer.update(forceStatic);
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
