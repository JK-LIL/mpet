import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the real main input path, hit assets and PBD without starting a browser.
// Only the DOM event surface and the renderer are stubs. Call render() to submit a pose.
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const main = read('../lab/js/main.js');
const imports = {};
for (const [, symbols, path] of main.matchAll(/^import \{([^}]+)} from '(.*)';$/gm)) {
  const mod = await import(new URL(`../lab/js/${path.slice(2)}`, import.meta.url));
  for (const name of symbols.split(',').map(s => s.trim())) imports[name] = mod[name];
}
const manifest = JSON.parse(read('../lab/assets/parts/parts.json'));
const hitAssets = JSON.parse(read('../lab/assets/parts/hit.json'));
const parts = manifest.parts.map(({id}) => {
  const {bounds, hit: {w, h, data}} = hitAssets[id];
  const packed = Buffer.from(data, 'base64');
  const alpha = new Uint8Array(w * h);
  for (let i = 0, y = 0; y < h; y++) {
    const runs = packed[i++];
    for (let n = 0; n < runs; n++) {
      const x = packed[i++], length = packed[i++], value = packed[i++];
      alpha.fill(value, y * w + x, y * w + x + length);
    }
  }
  return {id, bounds, hit: {w, h, data: alpha}};
});
const source = main.replace(/^import .*$/gm, '').replace(/\nboot\(\)\.catch\([\s\S]*$/, '');

function harness({withoutCurrentLayerGuard = false} = {}) {
  const captured = new Set();
  const rect = {left: 0, top: 0, width: 1280, height: 900};
  let time = 100;
  const element = () => ({hidden: true, textContent: '', style: {},
    classList: {add() {}, toggle() {}, contains() { return false; }},
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
    focus() {}, contains() { return false; }, getBoundingClientRect: () => rect,
    setPointerCapture(id) { captured.add(id); }, releasePointerCapture(id) { captured.delete(id); },
  });
  const surface = element();
  const nodes = {stage: {...element(), parentElement: surface}};
  const ctx = vm.createContext({...imports, URLSearchParams, location: {search: '?renderer=svg'},
    createSVGRenderer: () => ({render() {}}), window: element(), parts, rect, surface,
    document: {...element(), getElementById: id => nodes[id] ??= element()},
    performance: {now: () => time},
  });
  const run = script => vm.runInContext(script, ctx);
  const mainForTest = withoutCurrentLayerGuard ? source.replace('if (hitTestAt(x, y)) return null;', '') : source;
  run(`${mainForTest}\nscene = buildScene(parts, P); bindInteractionItems(); stageRect = rect;
    function posePoint(x, y) {
      const {parts, triangles} = pawItem.mesh;
      for (const {a, b, c} of triangles) {
        const p = parts[a], q = parts[b], r = parts[c];
        const ux = q.ox - p.ox, uy = q.oy - p.oy, vx = r.ox - p.ox, vy = r.oy - p.oy;
        const det = ux * vy - uy * vx;
        const s = ((x - p.ox) * vy - (y - p.oy) * vx) / det;
        const t = (ux * (y - p.oy) - uy * (x - p.ox)) / det;
        if (s < -1e-6 || t < -1e-6 || s + t > 1.000001) continue;
        const pivot = breathPivot();
        return {
          x: pivot.x + breathScale * (p.x + s * (q.x - p.x) + t * (r.x - p.x) - pivot.x),
          y: pivot.y + breathScale * (p.y + s * (q.y - p.y) + t * (r.y - p.y) - pivot.y),
        };
      }
    }
  `);
  const point = (x, y) => run(`posePoint(${x}, ${y})`);
  const strict = ({x, y}) => run(`{const w = toWorld({clientX:${x}, clientY:${y}}); pawSideAt(w.x, w.y);}`);
  const down = ({x, y}) => run(`onDown({target:surface, pointerId:5, button:0, clientX:${x}, clientY:${y}, timeStamp:performance.now()})`);
  const move = ({x, y}) => run(`onMove({target:surface, pointerId:5, clientX:${x}, clientY:${y}, timeStamp:performance.now()})`);
  const up = () => run('onUp({pointerId:5})');
  const step = (ms, draw = true) => {
    time += ms;
    run(`simulate(${ms / 1000});${draw ? 'render();' : ''}`);
  };
  const state = () => run('pawSnapshot()');
  const pull = (side = 'left', startY = 750) => {
    const x = side === 'left' ? 269 : 459, dx = side === 'left' ? -56 : 56;
    down({x, y: startY});
    move({x: x + dx, y: startY + 155});
    for (let i = 0; i < 40; i++) step(1000 / 60);
    assert.equal(state().capturedSide, side);
    assert.equal(state().phase, 'pull');
    up();
    assert.equal(state().phase, 'rebound');
    assert(!captured.has(5));
  };
  return {run, point, strict, down, move, up, step, state, pull, captured, age: ms => { time += ms; }};
}

// Find an actual visible sample of the palm lost after a fast pose update.
// Before this fix a dense scan missed 809 / 14904 prior-pose samples at 60 Hz,
// with zero misses for the same samples projected onto the current pose.
function priorPoint(h, side, drawOld = true) {
  const from = side === 'left' ? 195 : 382, to = side === 'left' ? 345 : 534;
  for (let frame = 0; frame < 20; frame++) {
    if (drawOld) h.run('render()');
    const previous = [];
    for (let x = from; x < to; x += 5) {
      for (let y = 731; y <= 791; y += 4) {
        const p = h.point(x, y);
        if (h.strict(p) === side) previous.push(p);
      }
    }
    h.step(1000 / 60, drawOld);
    const miss = previous.find(p => h.strict(p) === null && h.run(`!hitTestAt(${p.x}, ${p.y})`));
    if (miss) return miss;
  }
  assert.fail('Expected a visible previous-frame toe sample missed by strict current hit');
}

for (const side of ['left', 'right']) {
  test(`${side}: pointerdown regrabs a previously drawn toe and tracks the next move`, () => {
    const h = harness();
    h.pull(side);
    const previous = priorPoint(h, side);
    assert.equal(h.strict(previous), null);
    h.down(previous);
    assert(h.captured.has(5));
    assert.equal(h.state().capturedSide, side);
    assert.equal(h.state().startSource, 'recent-frame');
    assert.equal(h.state().inContact, false, 'historical start is not a real current pet hit');
    h.move({x: previous.x, y: previous.y + 42});
    h.step(1000 / 60);
    assert.equal(h.state().capturedSide, side);
    assert(h.state().distanceCss >= 40);
  });
}

for (const side of ['left', 'right']) {
  test(`${side}: the fluffy upper paw responds and can interrupt every rebound lobe`, () => {
    const x = side === 'left' ? 269 : 459, sign = side === 'left' ? -1 : 1;
    const y = 702;
    const initial = harness();
    for (const sampleY of [688, 702, 716, 768]) assert.equal(initial.strict(initial.point(x, sampleY)), side);
    initial.pull(side, y);
    assert(initial.point(x, y).y > y + 3, 'the visible upper paw—not just the toe—must move');

    for (const desiredLobe of [0, 1, 2]) {
      const h = harness();
      h.pull(side, y);
      let lobe = 0, priorSign = Math.sign(h.state().tipSigned);
      for (let frame = 0; frame < 60; frame++) {
        h.step(1000 / 60);
        const tip = h.state().tipSigned;
        if (Math.sign(tip) !== priorSign) { lobe++; priorSign = Math.sign(tip); }
        if (lobe === desiredLobe && Math.abs(tip) > 5) break;
      }
      assert.equal(lobe, desiredLobe);
      assert.equal(h.state().phase, 'rebound');
      assert(Math.abs(h.state().tipSigned) > 5);
      const drawn = h.point(x, y);
      h.run('clearPawDrawFrames()'); // Must be a current-pose hit, not the old-toe fallback.
      assert.equal(h.strict(drawn), side);
      h.down(drawn);
      assert(h.captured.has(5));
      assert.equal(h.state().capturedSide, side);
      assert.equal(h.state().startSource, 'current');
      assert.notEqual(h.state().phase, 'rebound');
      const before = h.point(x, y);
      h.move({x: drawn.x + sign * 11, y: drawn.y});
      h.step(1000 / 60);
      assert.equal(h.state().capturedSide, side);
      assert(h.state().distanceCss >= 10);
      assert(sign * (h.point(x, y).x - before.x) > 0.02, 'the first update must follow the new input');
    }
  });
}

test('current other paw wins; chest, outer haunches, gap and shadow are not paws', () => {
  for (const p of [{x: 364, y: 735}, {x: 269, y: 665}, {x: 160, y: 740}, {x: 568, y: 740}, {x: 269, y: 797}, {x: 610, y: 860}]) {
    const h = harness();
    h.pull();
    for (let i = 0; i < 12; i++) h.step(1000 / 60);
    h.down(p);
    assert.equal(h.state().capturedSide, null, JSON.stringify(p));
  }
  const h = harness();
  h.pull();
  h.down(h.point(459, 750));
  assert.equal(h.state().capturedSide, 'right');
  assert.equal(h.state().startSource, 'current');
});

test('current body artwork under a previously drawn toe wins over the regrab fallback', () => {
  for (const withoutCurrentLayerGuard of [true, false]) {
    const h = harness({withoutCurrentLayerGuard});
    h.pull();
    const previous = priorPoint(h, 'left');
    // Put a 4×4 opaque body patch underneath the stale toe coordinate only.
    h.run(`const body = scene.body;
      body.dynamic = false;
      body.part = {...body.part, bounds: {x:${previous.x - 2},y:${previous.y - 2},w:4,h:4},
        hit: {w: 1, h: 1, data: [32]}};`);
    assert.equal(h.strict(previous), null);
    assert.equal(h.run(`hitTestAt(${previous.x}, ${previous.y}).id`), 'body');
    h.down(previous);
    assert.equal(h.state().startSource, withoutCurrentLayerGuard ? 'recent-frame' : null);
  }
});

test('the strong pull probe still reaches anger at a narrow viewport scale', () => {
  const h = harness();
  h.run('cam.s = 0.3; runProbe("paw-pull", 90);');
  assert.equal(h.state().phase, 'pull');
  assert(h.state().anger > 0.75);
  assert(h.state().distanceCss >= h.state().thresholds.css);
});

test('expired or invalidated draw snapshots do not recover an old toe', () => {
  for (const invalidate of [h => h.age(101), h => h.run('clearPawDrawFrames()')]) {
    const h = harness();
    h.pull();
    const previous = priorPoint(h, 'left');
    invalidate(h);
    h.down(previous);
    assert.notEqual(h.state().startSource, 'recent-frame');
  }
});
