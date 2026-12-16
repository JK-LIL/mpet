import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolvePawExpression} from '../lab/js/paw-expression.js';
import {createGPUExpression} from '../lab/js/gpu-expression.js';
import {bindExpression} from '../lab/js/svg-expression.js';

const neutral = Object.freeze({eyes: 0, poutFace: 0, poutEyes: false, poutBlink: 0, tail: 0});
const rub = Object.freeze({enjoy: 0.92, shy: 0.85, anger: 0});
const pull = Object.freeze({...rub, anger: 0.86});

test('zero paws keep the original mood; active paws only affect a render copy', () => {
  const mood = Object.freeze({...neutral, eyes: 0.9, poutFace: 0.48, poutBlink: 1.2});
  for (const paw of [null, undefined, {}, {enjoy: -1, shy: 0, anger: NaN}]) {
    assert.equal(resolvePawExpression(mood, paw), mood);
  }
  assert.notEqual(resolvePawExpression(mood, rub), mood);
  assert.equal(mood.eyes, 0.9);
  assert.equal(mood.poutFace, 0.48);
  assert.equal(mood.poutBlink, 1.2);
});

test('enjoyment closes eyes without pouting; strong anger opens eyes and deepens blush', () => {
  const shy = resolvePawExpression(neutral, rub);
  assert.equal(shy.poutFace, 0);
  assert.equal(shy.poutEyes, false);
  assert.equal(shy.eyes, 1);
  assert.equal(shy.pawClosure, 1);
  assert(shy.pawBlush > 0.70);
  assert.equal(shy.pawShyMarks, 1);
  // Quiet holding still looks shy; mechanical stretch alone must not make it angry.
  const holding = resolvePawExpression(neutral, {enjoy: 0.58, shy: 0.55, pull: 0.9, phase: 'pull'});
  assert(holding.pawBlush > 0.43 && holding.pawShyMarks === 1);
  assert.equal(holding.poutFace, 0);
  const angry = resolvePawExpression({...neutral, eyes: 0.95}, pull);
  assert.equal(angry.poutFace, 1);
  assert.equal(angry.poutEyes, true);
  assert.equal(angry.eyes, 0);
  assert.equal(angry.pawClosure, 0);
  assert(angry.pawBlush > shy.pawBlush + 0.18);
  assert.equal(angry.pawShyMarks, 0);
  let previous = shy;
  for (let i = 1; i <= 100; i++) {
    const next = resolvePawExpression(neutral, {...rub, anger: i / 100});
    assert(next.eyes <= previous.eyes);
    assert(next.poutFace >= previous.poutFace);
    assert(next.pawBlush >= previous.pawBlush);
    assert(next.pawShyMarks <= previous.pawShyMarks);
    assert(Math.abs(next.eyes - previous.eyes) <= 0.03);
    previous = next;
  }
});

test('simultaneous tail expression/blink and actual head contact are preserved', () => {
  const tail = {...neutral, eyes: 0.92, poutFace: 0.58, poutBlink: 1.5, poutEyes: true};
  const shy = resolvePawExpression(tail, rub);
  assert.equal(shy.poutFace, tail.poutFace);
  assert.equal(shy.poutBlink, tail.poutBlink);
  assert.equal(shy.poutEyes, true);
  const angry = resolvePawExpression(tail, pull, {headContact: true});
  assert.equal(angry.poutBlink, tail.poutBlink);
  assert.equal(angry.eyes, tail.eyes);
  assert.equal(angry.poutFace, 1);
});

test('GPU reuses the original axes, draws one shared blush texture, and honors preview/isolation', t => {
  let canvasCount = 0;
  let paintCount = 0;
  const lines = [];
  const ctx = {
    setTransform() {}, save() {}, restore() {}, translate() {}, scale() {},
    createRadialGradient: () => ({addColorStop() {}}),
    fillRect: () => paintCount++,
    beginPath() {}, stroke() {}, moveTo(x, y) { lines.push(['M', x, y]); },
    lineTo(x, y) { lines.push(['L', x, y]); },
  };
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const doc = {createElement: tag => {
    assert.equal(tag, 'canvas');
    canvasCount++;
    return {getContext: () => ctx};
  }};
  Object.defineProperty(globalThis, 'document', {value: doc, configurable: true});
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  const manifest = JSON.parse(readFileSync(new URL('../lab/assets/expression/atlas.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(manifest.axes), ['face', 'closure', 'drop']);
  const images = manifest.pages.map(({width, height}) => ({width, height}));
  const gpu = createGPUExpression(manifest, images);
  assert.deepEqual(gpu.atlasTextures.map(tex => tex.image), images);
  assert.equal(gpu.textures.length, images.length + 1);
  const blush = gpu.textures.at(-1);
  assert.equal(blush.image.width, 342);
  assert.equal(blush.image.height, 114);
  assert.deepEqual(blush.hot.rect, [0, 0, 342, 57]);
  assert.deepEqual(blush.warm.rect, [0, 57, 342, 57]);
  assert.equal(blush.hot.image, blush.warm.image);
  assert.equal(createGPUExpression(manifest, images).textures.at(-1), blush);
  assert.equal(canvasCount, 1);
  assert.equal(paintCount, 4);
  assert.deepEqual(lines, [
    ['M', 175, 545], ['L', 182, 535], ['M', 188, 548], ['L', 196, 536], ['M', 203, 549], ['L', 209, 540],
    ['M', 553, 545], ['L', 546, 535], ['M', 540, 548], ['L', 532, 536], ['M', 525, 549], ['L', 519, 540],
  ]);

  const items = ['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed'].map(id => ({id}));
  const [face, overlay, eyes] = items;
  const args = {items, forceStatic: true};
  const shy = resolvePawExpression(neutral, rub);
  const angry = resolvePawExpression(neutral, pull);
  assert.equal(gpu(overlay, {...args, mood: neutral}).frames.length, 0);
  assert.deepEqual(gpu(face, {...args, mood: shy}), gpu(face, {...args, mood: neutral}));
  assert.deepEqual(gpu(eyes, {...args, mood: shy}), gpu(eyes, {...args, P: {eyePreview: 1}}));
  assert.deepEqual(gpu(face, {...args, mood: angry}), gpu(face, {...args, P: {expressionPreview: 1}}));
  assert.deepEqual(gpu(eyes, {...args, mood: angry}), gpu(eyes, {...args, P: {expressionPreview: 1}}));
  assert.deepEqual(gpu(overlay, {...args, mood: shy}), {
    frames: [{gpu: blush.warm, alpha: shy.pawBlush}], affine: [1, 0, 0, 1, 0, 0],
  });
  assert.deepEqual(gpu(overlay, {...args, mood: angry}).frames, [{gpu: blush.hot, alpha: angry.pawBlush}]);
  const mid = resolvePawExpression(neutral, {...rub, anger: 0.28});
  const frames = gpu(overlay, {...args, mood: mid}).frames;
  assert.equal(frames.length, 2);
  assert.equal(frames[0].alpha + frames[1].alpha, mid.pawBlush);
  assert.equal(frames[1].alpha, mid.pawBlush * mid.pawShyMarks);
  assert.equal(gpu(overlay, {...args, mood: angry, only: 'face-pout'}), undefined);
  face.visible = false;
  assert.equal(gpu(overlay, {...args, mood: angry}), undefined);
});

test('SVG mounts blush lazily above the face, hides in isolation and removes it on destroy', () => {
  const document = {createElementNS: (_ns, name) => {
    const attrs = new Map();
    return {
      name, ownerDocument: document, children: [],
      getAttribute: attr => attrs.get(attr) ?? null,
      setAttribute: (attr, value) => attrs.set(attr, String(value)),
      hasAttribute: attr => attrs.has(attr),
      removeAttribute: attr => attrs.delete(attr),
      appendChild(child) { this.children.push(child); },
      querySelector: () => null,
      querySelectorAll: () => [],
      after(node) { this.next = node; node.remove = () => { delete this.next; }; },
    };
  }};
  const face = document.createElementNS('', 'g');
  const pout = document.createElementNS('', 'g');
  const items = [{id: 'face', part: {group: face}}, {id: 'face-pout', part: {group: pout}}];
  const binding = bindExpression(items);
  binding.update({mood: neutral});
  assert.equal(pout.next, undefined);
  const shy = resolvePawExpression(neutral, rub);
  binding.update({mood: shy, forceStatic: true});
  const overlay = pout.next;
  assert.equal(overlay.getAttribute('data-expr-runtime'), 'paw-blush');
  assert.equal(overlay.getAttribute('transform'), '');
  assert.equal(Number(overlay.getAttribute('opacity')), Math.round(shy.pawBlush * 1000) / 1000);
  assert.deepEqual(overlay.children.map(node => node.name), ['defs', 'g', 'g']);
  const [, hot, warm] = overlay.children;
  assert.equal(hot.getAttribute('data-paw-blush-style'), 'hot');
  assert.equal(warm.getAttribute('data-paw-blush-style'), 'warm');
  assert.deepEqual(hot.children.map(node => node.name), ['ellipse', 'ellipse']);
  assert.deepEqual(warm.children.map(node => node.name), ['ellipse', 'path', 'ellipse', 'path']);
  assert.equal(warm.children[1].getAttribute('d'), 'M175 545 L182 535 M188 548 L196 536 M203 549 L209 540');
  assert.equal(warm.children[3].getAttribute('d'), 'M553 545 L546 535 M540 548 L532 536 M525 549 L519 540');
  assert.equal(warm.getAttribute('opacity'), '1');
  assert.equal(hot.getAttribute('opacity'), '0');
  binding.update({mood: resolvePawExpression(neutral, pull), forceStatic: true});
  assert.equal(warm.getAttribute('opacity'), '0');
  assert.equal(hot.getAttribute('opacity'), '1');
  binding.update({mood: resolvePawExpression(neutral, {...rub, anger: 0.28}), forceStatic: true});
  assert.equal(warm.getAttribute('opacity'), '0.5');
  assert.equal(hot.getAttribute('opacity'), '0.5');
  binding.update({mood: shy, shown: new Set([pout])});
  assert.equal(overlay.getAttribute('opacity'), '0');
  binding.update({mood: shy, only: 'face-pout'});
  assert.equal(overlay.getAttribute('opacity'), '0');
  binding.update({mood: neutral});
  assert.equal(overlay.getAttribute('opacity'), '0');
  binding.destroy();
  assert.equal(pout.next, undefined);
});
