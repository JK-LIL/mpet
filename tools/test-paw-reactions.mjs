import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SoftMesh} from '../lab/js/physics.js';
import {MESH_CELL, DEFAULTS} from '../lab/js/config.js';
import {PawReaction, PAW_PULL_LIMITS} from '../lab/js/paw-reactions.js';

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

// Sample the same rest-space triangle field that the GPU uses to warp the texture.
function offsetAt(mesh,x,y) {
  const gx = (x-mesh.bx)/mesh.dx, gy = (y-mesh.by)/mesh.dy;
  const ix = Math.floor(gx), iy = Math.floor(gy), u = gx-ix, v = gy-iy;
  const stride = mesh.cols+1, p = iy*stride+ix;
  const triangle = u+v<=1 ? [[p,1-u-v],[p+1,u],[p+stride,v]] :
    [[p+stride+1,u+v-1],[p+1,1-v],[p+stride,1-u]];
  let dx=0, dy=0;
  for (const [i,w] of triangle) {
    const n=mesh.parts[i];
    dx+=w*(n.x-n.ox); dy+=w*(n.y-n.oy);
  }
  return [dx,dy];
}

test('pet, rapid short rub, radial hold and zoom thresholds', () => {
  for (const scale of [0.7,1,2.4,4]) {
    const mesh = meshFor(1), paw = new PawReaction(), move = gesture(paw,'left',scale);
    assert.equal(paw.begin({side:'right',x:458,y:772}),false);
    let petPeak = 0;
    const rub = scale === 2.4 ? 10 : 7;
    for (let f=0;f<120;f++) {
      move(f%2 ? rub : -rub,0,true);
      frame(paw,mesh,1/60,true);
      petPeak = Math.max(petPeak, maxOffset(mesh));
    }
    assert.equal(paw.side,'left');
    assert(paw.enjoy > .85 && paw.shy > .8 && paw.anger === 0);
    assert(petPeak > 4);
    move(0,50);
    for (let f=0;f<30;f++) frame(paw,mesh,1/60,false);
    assert.equal(paw.anger,0);
    assert(paw.diagnostics.tipSigned > 20 && paw.pull > .25);
    const over = Math.max(PAW_PULL_LIMITS.css+1,(PAW_PULL_LIMITS.world+1)/scale);
    if (65 * scale < PAW_PULL_LIMITS.world) {
      move(0,65);
      frame(paw,mesh,.22,false);
      assert.equal(paw.anger,0,'CSS distance alone must not trigger anger');
    }
    move(over*2,0);
    assert.equal(paw.anger,0);
    frame(paw,mesh,.10,false);
    move(0,0,true);
    frame(paw,mesh,.13,true);
    assert.equal(paw.anger,0);
    move(over,0);
    frame(paw,mesh,.17,false);
    assert.equal(paw.anger,0);
    frame(paw,mesh,.02,false);
    assert(paw.anger > 0 && paw.anger < .3);
    frame(paw,mesh,.16,false);
    assert(paw.anger > .8);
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

test('stationary moderate tug ignores contact flicker at the paw edge', () => {
  const sample = (distance, contact) => {
    const mesh = meshFor(1), paw = new PawReaction(), move = gesture(paw,'right',2.4);
    move(0,distance);
    const trace = [];
    for (let f=0;f<120;f++) {
      frame(paw,mesh,1/60,contact(f));
      const {stretchY,pull,tipSigned,anger} = paw.diagnostics;
      assert.equal(anger,0);
      trace.push({stretchY,pull,tipSigned});
    }
    return trace;
  };
  const alternating = f => f % 2 === 0;
  const spread = values => Math.max(...values) - Math.min(...values);
  const flicker = sample(30,alternating);
  const inside = sample(30,() => true), outside = sample(30,() => false);
  flicker.forEach((pose,f) => {
    assert.deepEqual(pose,inside[f],`stationary stretch changed with contact at frame ${f}`);
    assert.deepEqual(pose,outside[f],`stationary stretch changed outside the paw at frame ${f}`);
  });
  const settled = flicker.slice(-30).map(({stretchY})=>stretchY);
  assert(settled[0]>55 && spread(settled)<1e-8);

  // At a smaller displacement the pet curl may still vary, but must not move the spring.
  const gentle = sample(10,alternating), noContact = sample(10,() => false);
  gentle.forEach(({stretchY,pull},f) => {
    assert.equal(stretchY,noContact[f].stretchY);
    assert.equal(pull,noContact[f].pull);
  });
  assert(spread(gentle.slice(-30).map(({tipSigned})=>tipSigned))<2);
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
        if ((p.ox<364) !== (side==='left') || p.oy<=680 || Math.abs(p.ox-364)<1e-8) {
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
      assert((travel < PAW_PULL_LIMITS.css ? paw.anger === 0 : paw.anger > .85) && paw.pull > .5);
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

test('the upper paw ball follows a tug with a continuous anchored transition to the pad', () => {
  const upper = [];
  for (const quality of [.7,1,1.8]) for (const side of ['left','right']) {
    const mesh=meshFor(quality), paw=new PawReaction(), move=gesture(paw,side,2.4);
    move(0,30);
    for(let i=0;i<40;i++) frame(paw,mesh,1/60,false);
    const x=side==='left'?265:463, other=728-x;
    const [root,ball,cuff,pad] = [670,704,730,780].map(y=>offsetAt(mesh,x,y)[1]);
    upper.push(ball);
    assert(Math.abs(root) < 7 && ball > 9 && ball < cuff && cuff < pad && pad > 35,
      `${quality} ${side}: ${[root,ball,cuff,pad]}`);
    assert.deepEqual(offsetAt(mesh,other,704),[0,0]);
    assert.equal(paw.anger,0);
    paw.release();
    for(let i=0;i<180;i++) frame(paw,mesh,1/60,false);
    assert(maxOffset(mesh)<1e-10);
  }
  console.log('upper paw ball (world y=704) displacement range',Math.min(...upper),Math.max(...upper));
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

test('regrabbing a fully stretched or compressed paw can immediately drag again', () => {
  for (const [delay,dx,dy] of [[0,0,8],[0,0,-8],[0,8,0],[9,0,8],[9,-8,0]]) {
    const mesh=meshFor(1), paw=new PawReaction(), move=gesture(paw,'right',2.4);
    move(0,100);
    for(let i=0;i<45;i++) frame(paw,mesh,1/60,false);
    paw.release();
    for(let i=0;i<delay;i++) frame(paw,mesh,1/60,false);
    const toe=mesh.parts.reduce((a,b)=>Math.hypot(a.ox-458,a.oy-785)<Math.hypot(b.ox-458,b.oy-785)?a:b);
    assert(delay ? toe.y-toe.oy < -15 : toe.y-toe.oy > 65);
    const before=mesh.parts.map(p=>[p.x,p.y]);
    const drag=gesture(paw,'right',2.4);
    frame(paw,mesh,1/60,true);
    mesh.parts.forEach((p,i) => assert(Math.hypot(p.x-before[i][0],p.y-before[i][1])<1e-8,'regrab changed the pose without movement'));
    const x=toe.x, y=toe.y;
    const ball=offsetAt(mesh,463,704);
    drag(dx,dy);
    frame(paw,mesh,1/60,false);
    const response=((toe.x-x)*dx+(toe.y-y)*dy)/Math.hypot(dx,dy);
    const [bx,by]=offsetAt(mesh,463,704);
    const ballResponse=((bx-ball[0])*dx+(by-ball[1])*dy)/Math.hypot(dx,dy);
    assert(response > .35 && ballResponse > .08,
      `delay=${delay}, drag=${dx},${dy}, first-frame toe/ball response=${response}/${ballResponse}`);
    for(let i=0;i<45;i++) {
      frame(paw,mesh,1/60,false);
      assert(areaRatio(mesh)>=.279 && paw.diagnostics.maxOffsetWorld<105);
    }
    if (delay && dy > 0) assert(toe.y-y>9);
  }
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
