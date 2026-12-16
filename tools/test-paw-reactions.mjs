import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SoftMesh} from '../lab/js/physics.js';
import {MESH_CELL, DEFAULTS} from '../lab/js/config.js';
import {PawReaction} from '../lab/js/paw-reactions.js';

const bounds = JSON.parse(readFileSync(new URL('../lab/assets/parts/hit.json', import.meta.url))).limbs.bounds;
const meshFor = quality => new SoftMesh({bounds, cell: MESH_CELL.limbs * quality, pad: 8});
const frame = (paw, mesh, dt, onPaw) => {
  paw.clear(mesh);
  paw.update(dt, {onPaw});
  paw.apply(mesh, dt);
};
const gesture = (paw, side, worldPerCss) => {
  const x = side === 'left' ? 270 : 458;
  const y = 772, cx = 100, cy = 200;
  assert(paw.begin({x, y, cx, cy, side, worldPerCss}));
  return (dx, dy, onPaw = false) => paw.move({x:x+dx*worldPerCss,y:y+dy*worldPerCss,cx:cx+dx,cy:cy+dy,onPaw,worldPerCss});
};
const area = (a,b,c) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const areaRatio = mesh => Math.min(...mesh.triangles.map(({a,b,c,rest}) => area(mesh.parts[a],mesh.parts[b],mesh.parts[c])/(2*rest)));
const maxOffset = mesh => Math.max(...mesh.parts.map(p => Math.hypot(p.x-p.ox,p.y-p.oy)));

test('pet, rapid short rub, radial hold and zoom thresholds', () => {
  for (const scale of [0.7,1,2.4,4]) {
    const mesh = meshFor(1), paw = new PawReaction(), move = gesture(paw,'left',scale);
    assert.equal(paw.begin({side:'right',x:458,y:772}),false);
    for (let f=0;f<120;f++) {
      move(f%2 ? 7 : -7,0,true);
      frame(paw,mesh,1/60,true);
    }
    assert.equal(paw.side,'left');
    assert(paw.enjoy > .85 && paw.shy > .8 && paw.anger === 0);
    assert(maxOffset(mesh) > 4);
    move(29,0);
    for (let f=0;f<18;f++) frame(paw,mesh,1/60,false);
    assert.equal(paw.anger,0);
    move(Math.max(31,37/scale),0);
    frame(paw,mesh,.04,false);
    assert.equal(paw.anger,0);
    frame(paw,mesh,.04,false);
    assert(paw.anger > .64);
    paw.reset();
    assert(maxOffset(mesh)<1e-10);
  }
  const paw = new PawReaction();
  paw.begin({side:'left',x:270,y:772,cx:100,cy:200,worldPerCss:2.4});
  paw.move({x:420,y:820,cx:100,cy:200,worldPerCss:2.4});
  paw.update(.16);
  assert.equal(paw.diagnostics.distanceWorld,0);
  assert.equal(paw.anger,0);
});

test('eight directions preserve signed triangle area and untouched foot on all quality tiers', () => {
  let minRatio = Infinity, maxStretch = 0;
  for (const quality of [.7,1,1.8]) for (const side of ['left','right']) for (let direction=0;direction<8;direction++) {
    const mesh = meshFor(quality), paw = new PawReaction(), move = gesture(paw,side,2.4);
    const dx = Math.cos(direction*Math.PI/4), dy = Math.sin(direction*Math.PI/4);
    const check = () => {
      const signed = areaRatio(mesh);
      minRatio = Math.min(minRatio,signed);
      assert(signed >= .279, `${quality} ${side} ${direction}: signed area ${signed}`);
      for (const p of mesh.parts) {
        if ((p.ox<364) !== (side==='left') || p.oy<=710 || Math.abs(p.ox-364)<1e-8) {
          assert(Math.hypot(p.x-p.ox,p.y-p.oy)<1e-10, 'root or other paw moved');
        }
        assert(Math.abs(p.x-p.px)<1e-10 && Math.abs(p.y-p.py)<1e-10, 'overlay injects velocity');
      }
    };
    for (const travel of [48,450]) {
      move(dx*travel,dy*travel);
      for (let f=0; f<30; f++) {
        frame(paw,mesh,1/60,false);
        check();
      }
      assert(paw.anger>.85 && paw.pull>.5);
      assert(paw.diagnostics.tipSigned>8, `${quality} ${side} ${direction}: ${JSON.stringify(paw.diagnostics)}`);
      assert(paw.diagnostics.maxOffsetWorld<99);
      maxStretch=Math.max(maxStretch,paw.diagnostics.maxOffsetWorld);
    }
    paw.release();
    for (let f=0; f<120; f++) {
      frame(paw,mesh,1/60,false);
      check();
    }
    paw.reset();
    assert(maxOffset(mesh)<1e-10);
  }
  console.log('minimum signed area ratio / maximum offset',minRatio,maxStretch);
});

test('downward jelly rebounds repeatedly, holds anger briefly, then returns at 30/60/120 Hz', () => {
  const measurements=[];
  for (const hz of [30,60,120]) {
    const mesh=meshFor(1),paw=new PawReaction(),move=gesture(paw,'right',2.4);
    move(0,68);
    for(let i=0;i<hz/2;i++) frame(paw,mesh,1/hz,false);
    const initial=paw.diagnostics.tipSigned;
    assert(initial>45, `initial stretch ${initial}`);
    paw.release();
    const turning=[];
    const sequence=[initial];
    for(let i=1;i<=3*hz;i++) {
      frame(paw,mesh,1/hz,false);
      sequence.push(paw.diagnostics.tipSigned);
      if(i===Math.round(hz*.3)) assert(paw.anger>.8);
    }
    // Keep the largest excursion of each signed lobe. The area limiter can flatten
    // a peak with tiny ripples; those are not additional visible bounces.
    for(const value of sequence.slice(1)) {
      if (Math.abs(value) <= 2) continue;
      if (Math.sign(value) !== Math.sign(turning.at(-1) ?? 0)) turning.push(value);
      else if (Math.abs(value) > Math.abs(turning.at(-1))) turning[turning.length-1] = value;
    }
    turning.shift();
    assert(turning.length >= 4, `turns at ${hz}Hz: ${turning}`);
    assert(turning[0]<-8 && turning[1]>6, `initial and turns at ${hz}Hz: ${initial}; ${turning}`);
    for(let i=1;i<turning.length;i++) assert(Math.sign(turning[i])!==Math.sign(turning[i-1]) && Math.abs(turning[i])<Math.abs(turning[i-1]));
    assert.equal(paw.phase,'idle');
    assert.equal(paw.side,null);
    assert(maxOffset(mesh)<1e-10);
    measurements.push({hz,initial,turns:turning.slice(0,4)});
  }
  assert(Math.max(...measurements.map(m=>m.initial))-Math.min(...measurements.map(m=>m.initial))<.05);
  console.log('rebound peaks',measurements);
});

test('same-paw regrab preserves the current toe pose and uses a new drag origin', () => {
  const mesh=meshFor(1), paw=new PawReaction(), move=gesture(paw,'left',2.4);
  move(0,68);
  for(let i=0;i<30;i++) frame(paw,mesh,1/60,false);
  paw.release();
  for(let i=0;i<2;i++) frame(paw,mesh,1/60,false);
  const previous=mesh.parts.map(p=>[p.x,p.y]);
  const before=paw.diagnostics;
  const moveAgain=gesture(paw,'left',2.4);
  assert.deepEqual(mesh.parts.map(p=>[p.x,p.y]),previous);
  assert.equal(paw.diagnostics.stretchY,before.stretchY);
  moveAgain(0,0,true);
  assert.equal(paw.diagnostics.distanceWorld,0);
  frame(paw,mesh,1/120,true);
  assert(Math.abs(paw.diagnostics.stretchY-before.stretchY)<25);
  assert(maxOffset(mesh)>15 && areaRatio(mesh)>=.279);
});

test('overlay clear survives actual PBD, cancellation, regrab and mesh replacement', () => {
  const a=meshFor(1), control=meshFor(1), paw=new PawReaction(), move=gesture(paw,'left',2.4);
  move(-70,20);
  for(let i=0;i<35;i++) {
    paw.clear(a);
    a.step(1/120,DEFAULTS);
    control.step(1/120,DEFAULTS);
    paw.update(1/60);
    paw.apply(a,1/60);
  }
  paw.release();
  gesture(paw,'right',2.4);
  for(let i=0;i<a.parts.length;i++) {
    const p=a.parts[i], q=control.parts[i];
    assert(Math.hypot(p.x-q.x,p.y-q.y,p.px-q.px,p.py-q.py)<1e-8);
  }
  const b=meshFor(.7);
  paw.move({x:610,y:872,cx:163,cy:242,worldPerCss:2.4});
  for(let i=0;i<10;i++) frame(paw,b,1/60,false);
  assert(maxOffset(b)>20);
  paw.reset();
  assert.equal(paw.phase,'idle');
  assert(maxOffset(b)<1e-10);
});
