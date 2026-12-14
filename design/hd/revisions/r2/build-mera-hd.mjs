/** Mera · the pearl coat. Run `node design/hd/build-mera-hd.mjs` from any directory.
 * All geometry, pigment and texture are vector. No runtime assets or web fonts.
 * Master units are 1280 × 900. Native output is 1920 × 1350.
 */
import {writeFileSync} from 'node:fs';
const output = new URL('mera-hd.svg', import.meta.url);
const f = n => Math.round(n*10)/10;
const pt = (x,y) => `${f(x)} ${f(y)}`;
const url = id => `url(#${id})`;
const ink = c => c[0]==='@' ? url(c.slice(1)) : c;
const P = (d,c,o=1,attrs='') => `<path d="${d}" fill="${ink(c)}" opacity="${o}" ${attrs}/>`;
const S = (d,c,w=1,o=1,attrs='') => P(d,'none',o,`stroke="${ink(c)}" stroke-width="${w}" ${attrs}`);
const E = (x,y,a,b,c,o=1,attrs='') => `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f(a)}" ry="${f(b)}" fill="${ink(c)}" opacity="${o}" ${attrs}/>`;
const C = (x,y,a,c,o=1,attrs='') => E(x,y,a,a,c,o,attrs);
const G = (content,attrs='') => `<g ${attrs}>${content}</g>\n`;
const T = (tr,content) => G(content,`transform="${tr}"`);
const layer = (id,s) => G(s,`id="${id}" inkscape:groupmode="layer" inkscape:label="${id}"`);
const clip = (id,s) => G(s,`clip-path="${url(id)}"`);
const blur = (s,n=4) => G(s,`filter="${url('b'+n)}"`);
const use = (id,tr='') => `<use href="#${id}" transform="${tr}"/>`;
const mirror = (id,s,axis=364) => G(s,`id="${id}"`)+use(id,`translate(${axis*2} 0) scale(-1 1)`);
let seed=61935;
const rnd = (a=0,b=1) => a+(b-a)*((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const times=(n,op)=> Array.from({length:n},(_,i)=>op(i)).join('');
let defs='';
function gradient(kind,id,attributes,stops){
 const colors = stops.split(' ');
 defs+=`<${kind}Gradient id="${id}" ${attributes}>`+colors.map((stop,i)=>{
  const [hex,o=1,pos=i/(colors.length-1)]=stop.split('/');
  return `<stop offset="${pos}" stop-color="#${hex}" stop-opacity="${o}"/>`;
 }).join('')+`</${kind}Gradient>\n`;
}
function L(id,stops,x=0,y=0,u=0,v=1,abs=false){gradient('linear',id,`x1="${x}" y1="${y}" x2="${u}" y2="${v}" ${abs?'gradientUnits="userSpaceOnUse"':''}`,stops)}
function R(id,stops,x=.5,y=.5,r=.5,attr=''){gradient('radial',id,`cx="${x}" cy="${y}" r="${r}" ${attr}`,stops)}
function mask(id,d){defs+=`<clipPath id="${id}">${P(d,'#fff')}</clipPath>\n`}
for(const r of [1,2,4,7,12,20]) defs+=`<filter id="b${r}" x="-60%" y="-80%" width="220%" height="260%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${r}"/></filter>\n`;
const white='#fffefa', lilac='#786599', deep='#513667';
R('cloud','fffefa/1 fffefa/.79 fffefa/0');R('ao','493064/.75 69487d/.44 725486/0');
R('rose','ff859d/.79 ff9ba9/.45 ffafbd/0');R('shine','fff4f0 ffe5e8/.54 f9e1ff/0');
L('silver','fffefa eeeafc c2b7dd fff8f6',.2,0,.85,.85);
L('frost','fffefa/0 ffffff/.87 ffffff/.96',0,0,1,0);
L('dusk','9884b6/0 a491c5/.25 dfdaf9/.9',0,0,1,0);
L('pearl','fffdf6 fffefa f3eefa d4c7e7 b5acd4',.15,.1,.57,1);
L('snow','fffaf7/0 fffdf7/.69 fffefa/.98');L('shade','9d88be/0 9b84b6/.39 725e9f/.66');
const star=(x,y,r,c=white,o=1,stretch=1.25)=>T(`translate(${pt(x,y)}) scale(${f(r)} ${f(r*stretch)})`,P('M0 -1 C.105 -.23 .22 -.11 1 0 C.22 .11 .105 .23 0 1 C-.105 .23 -.22 .11 -1 0 C-.22 -.11 -.105 -.23 0 -1Z',c,o));
// Directional brushwork. Each cubic describes a guide hair; bands share its curvature.
function cubic(a,t){let u=1-t;return [0,1].map(i=>u*u*u*a[i]+3*u*u*t*a[i+2]+3*u*t*t*a[i+4]+t*t*t*a[i+6])}
function ribbon(x,y,h,k,u,v,w){let dx=u-x,dy=v-y,q=w/Math.max(1,Math.hypot(dx,dy));return `M${pt(x,y)}Q${pt(h-dy*q,k+dx*q)} ${pt(u,v)}Q${pt(h+dy*q,k-dx*q)} ${pt(x,y)}Z`}
// Direction controls the grain, independently of the guide's length.
function slip(x,y,angle,length,w,fork){
 const c=Math.cos(angle),d=Math.sin(angle),k=length*rnd(-.15,.15);
 const local=(u,v)=>pt(x+u*c-v*d,y+u*d+v*c);
 let path=`M${local(0,0)}Q${local(length*.42,k-w)} ${local(length,0)}`;
 if(fork)path+=`L${local(length*.48,k*.43+w*.15)} ${local(length*.84,w*.99)}`;
 return path+`Q${local(length*.42,k+w)} ${local(0,0)}Z`;
}
function fur(guides,n=16,alpha=.36,dye='#917db3',width=1){
 let piles=['','','',''];
 for(const guide of guides){
  const radius=guide[8]??13, count=n*rnd(1.9,3.6);
  for(let i=0;i<count;i++){
   const t=rnd(0,1),[x,y]=cubic(guide,t),[u,v]=cubic(guide,t+.02);
   const a=Math.atan2(v-y,u-x),off=rnd(-radius,radius),xx=x-Math.sin(a)*off,yy=y+Math.cos(a)*off;
   const len=rnd(3.1,11.2)*Math.min(2,width),theta=a+rnd(-.27,.27);
   piles[i%4]+=slip(xx,yy,theta,len,rnd(.65,1.8)*width,i%4===1);
   if(i%8===0)piles[3]+=slip(xx,yy,theta+.29,len*.79,1.21*width,true);
  }
 }
 return P(piles[0],dye,alpha*.33)+P(piles[1],dye,alpha*.19)+P(piles[2],'#fff',alpha*.74)+P(piles[3],'#fff',Math.min(1,alpha*.91));
}
// Stipple and tiny loops of pile. Two noncommensurate pattern sizes reduce repetition.
for(const [name,sz,rotation] of [['micro',109,-16],['flock',87,26]]){
 let mark='',fleck='',pin='';
 for(let i=0;i<sz*sz*.14;i++){
  let x=rnd(0,sz),y=rnd(0,sz),r=rnd(.2,.9);
  if(i%3===0)pin+=`M${pt(x,y)}l${f(r)} ${f(r*.7)}`;
  else if(i%3===1)mark+=slip(x,y,rnd(.3,2.6),rnd(1.4,4.3),rnd(.7,1.38),false);
  else fleck+=slip(x,y,rnd(.5,2.3),rnd(1.1,3.8),rnd(.63,1.3),false);
 }
 defs+=`<pattern id="${name}" x="0" y="0" width="${sz}" height="${sz}" patternUnits="userSpaceOnUse" patternTransform="rotate(${rotation})">${S(pin,'#8d759f',.88,.23)+P(mark,'#725688',.21)+P(fleck,'#fff',.87)}</pattern>`;
}
const velvet=(d,amt=1)=>P(d,'@micro',amt*.66)+P(d,'@flock',amt*.41);
// Sample an absolute SVG outline to break the silhouette with tiny groups of guard hairs.
function fringe(d,reverse=1,density=1,scale=1){
 let x=0,y=0,light='',cool='',roots='',phase=rnd(0,7);
 const groups=d.matchAll(/([MLQC])([^A-Z]+)/g);
 for(const [,op,coordinates] of groups){
  const p=coordinates.trim().split(/[ ,]+/).map(Number),u=p.at(-2),v=p.at(-1);
  if(op!=='M'){
   const g=op==='C'?[x,y,...p]:op==='Q'?[x,y,(x+2*p[0])/3,(y+2*p[1])/3,(u+2*p[0])/3,(v+2*p[1])/3,u,v]:[x,y,x,y,u,v,u,v];
   const count=Math.hypot(u-x,v-y)*density*.51;
   for(let j=0;j<count;j++){
    let t=(j+rnd(.14,.9))/count;if(t>1)continue;
    let [X,Y]=cubic(g,t),[U,V]=cubic(g,t+.01),a=Math.atan2(V-Y,U-X)-reverse*Math.PI/2;
    phase+=rnd(.3,.91);const puff=.66+.3*Math.sin(phase)+.12*Math.sin(phase*2.7);
    let angle=a+rnd(-.32,.32)+.49*Math.cos(a),length=scale*rnd(4.5,11.7)*puff;
    X-=2*Math.cos(a);Y-=2*Math.sin(a);
    if(j%4===0)cool+=slip(X,Y,angle,length*1.15,1.12,false);
    else light+=slip(X,Y,angle,length,rnd(1.1,2.6),j%3===0);
    if(j%5===1)roots+=slip(X,Y,angle-.24,length*.87,3.8,true);
   }
  }
  x=u;y=v;
 }
 return P(cool,'#967aa2',.49)+P(roots,'#fff8f7',.48)+P(light,'#fffdfa',.73);
}
// Lifted tufts. The base vanishes into the parent mass, with two split tapered ends.
function tuft(x,y,u,v,w,bend,hue='frost',strength=.84){
 const a=Math.atan2(v-y,u-x),l=Math.hypot(u-x,v-y);
 return T(`translate(${pt(x,y)}) rotate(${f(a*180/Math.PI)}) scale(${l/100} ${w/40}) skewY(${bend})`,P('M0 -19 C28 -20 65 10 100 0 Q79 17 55 14 L68 18 C31 22 16 6 0 13Z','@'+hue,strength));
}
const locks=(data,hue='frost',o=.8)=>data.map(([x,y,u,v,w,b=0])=>tuft(x,y,u,v,w,b,hue,o)).join('');
// Atmospheric field and the silver orbit.
L('lilacSky','c2bde6 d5cef1 eadcf1 fae1e8',.05,0,.64,1);
R('dawn','fff9ed/1 fff3ee/.66 ffe8f0/0');R('aether','aba5df/.85 bdb9ec/.62 d6c8ed/0');
L('page','fffaf8/.64 fffefe/.42 fffaf8/.68',0,0,1,1);
let bg=`<rect width="1280" height="900" fill="url(#lilacSky)"/>`+E(152,337,620,508,'@dawn',.8)+E(695,530,640,579,'@aether',.89)+E(386,870,648,175,'@dawn',.68);
bg+=C(444,451,363,'#fff9ef',.18)+C(444,451,380,'none',.42,'stroke="#fffdfb" stroke-width="1.1" stroke-dasharray="1 6"')+S('M65 498 A383 383 0 0 1 775 258 M800 590 A380 380 0 0 1 722 713','#fff',1,.62);
bg+=times(175,i=>C(rnd(25,885),rnd(63,807),rnd(.4,1.9),i%6?'#fff':'#9b86bc',f(rnd(.22,.87))));
for(const [x,y,r] of [[74,302,10],[101,277,4],[658,112,16],[690,137,6],[820,257,8],[760,188,3],[53,666,7],[851,700,11],[870,678,4],[298,136,5],[550,95,4]])bg+=E(x,y,r*2.6,r*2.6,'@cloud',.39)+star(x,y,r,'@silver')+star(x,y,r*.6);
bg+=`<rect x="905" y="30" width="345" height="840" rx="168" fill="url(#page)" stroke="#fffaf9" stroke-width="1.4"/>`;
let ground=E(461,777,439,64,'@ao',.43)+E(659,769,226,45,'@ao',.43)+E(363,774,302,36,'@ao',.63)+S('M92 787 Q340 816 782 797','#fff',1,.6);
// The plume is a single sculpted silhouette, with an S-shaped inner sweep.
const tailD=`M431 691 C557 678 671 618 683 498 Q689 459 670 419 L676 424 Q669 380 656 361 L662 363 Q638 330 644 297 Q650 309 655 311 C646 272 656 232 688 206 Q684 223 702 234 Q709 221 727 215 Q722 230 735 243 L737 235 C747 277 797 296 823 356 L824 343 Q861 388 865 447 L871 431 C882 473 882 541 861 596 L874 584 Q861 629 836 654 L841 653 C810 706 766 734 731 746 Q743 745 749 741 C709 777 611 797 565 784 Q495 772 431 741Z`;
mask('plumeEdge',tailD);
R('plume','fffef7 fffbf7 f4edf6 ded4ef c2b7df a293c4',.67,.36,.68);
L('tip','ffceb9 f9acb2 ffd2cc ffe9df fff9f5/0',698,205,724,413,true);
L('tint','dd938f/0 f697a5/.46 ffc5bb/.85',0,1,.2,0);
L('sweep','fef5fa/0 f5f1ff/.87 c5badf/.92',.23,.04,.61,.94);
let tail=P(tailD,'@plume')+S(tailD,'#81709f',1.8,.55);
const flow=[[526,716,659,729,843,613,824,391,45],[633,765,784,735,881,589,866,433,23],[552,699,688,674,711,608,729,519,32],[679,689,793,613,831,465,757,351,34],[747,553,785,422,673,360,683,239,35],[818,487,818,359,729,339,726,247,20],[674,400,725,443,707,560,671,602,10],[843,388,867,496,858,566,807,631,9]];
let plume=E(592,618,172,278,'@ao',.96)+E(751,406,124,192,'@cloud',.85)+P(tailD,'@tip');
plume+=P('M498 746 Q701 801 802 588 Q786 615 768 623 Q834 539 815 448 Q856 525 829 589 Q850 572 859 545 C826 678 687 801 498 746','@sweep',.25);
plume+=P('M575 726 C733 668 787 558 752 438 Q774 467 779 484 Q779 401 709 334 C825 421 807 550 762 609 Q771 577 770 562 Q720 683 575 726','@snow',.27);
plume+=P('M666 307 Q661 248 695 192 Q687 235 722 270 Q722 249 742 235 C732 293 822 330 828 405 Q807 368 777 361 Q790 386 790 412 Q768 372 737 363 Q745 379 747 402 C707 373 691 335 682 309 Q681 322 684 333Z','@tint',.52);
plume+=locks([[633,749,805,627,56,-4],[695,708,844,547,44,6],[811,575,843,410,47,5],[777,512,700,324,54,4],[733,501,680,377,31,-6],[629,681,710,553,54,0],[710,638,776,479,39,6],[793,423,737,292,26,0],[708,382,673,278,34,0]],'frost',.31);
plume+=locks([[574,760,729,715,41],[674,748,827,617,39],[753,668,850,507,26],[746,620,809,458,24],[736,530,690,380,28]],'dusk',.35);
plume+=fur(flow,68,.36,'#8d76ac',1.02)+fur([[719,390,662,292,670,266,693,204,17],[783,345,752,296,712,272,728,216,15],[831,383,814,344,767,321,742,270,12]],44,.46,'#df888d');
plume+=E(752,457,91,144,'@cloud',.45)+E(691,722,166,59,'@aether',.24);
plume+=P('M644 734 Q757 693 806 580 Q801 607 796 614 Q855 545 841 455 Q869 538 829 615 Q834 613 845 602 Q771 718 644 734','@sweep',.32);
plume+=fur([[572,755,652,773,753,743,791,683,21],[740,718,806,681,829,614,841,572,13],[723,561,758,474,706,437,704,412,11],[717,629,806,569,778,506,796,448,17],[829,544,866,465,806,431,807,376,13],[778,433,757,334,682,365,674,289,13],[777,353,747,323,714,318,703,269,12]],32,.49,'#a28bb0',1.05);
plume+=E(712,642,125,91,'@aether',.3)+velvet(tailD,.82);
plume+=S('M722 763 Q828 713 861 611 M858 580 Q901 443 823 358 M701 259 Q677 226 690 197','#fff',4,.34);
tail+=clip('plumeEdge',plume)+fur([[715,762,796,740,848,676,852,652,7],[852,633,873,599,891,506,883,449,8],[866,485,873,382,824,341,802,330,6],[824,373,794,319,732,282,733,225,6],[642,317,650,342,666,391,680,408,5],[655,292,648,243,681,210,690,194,5],[682,501,702,420,669,409,665,404,5]],22,.75,'#fbeeff',1.17);
tail+=S('M661 246 Q665 225 681 207 M862 395 Q862 377 845 358 M862 637 Q880 611 884 596','#fff',1.4,.6);
tail+=fringe(tailD,1,.93,.85);
// Broad fox ears, with a rolled helix, recessed concha and a broken crown of guard hairs.
const earD=`M147 392 Q110 320 109 252 L103 267 Q102 237 109 220 C108 182 102 134 114 99 Q119 82 135 90 C184 110 265 194 315 272 L321 343Z`;
const concha=`M161 346 C133 278 120 179 130 129 Q132 119 141 123 C190 151 245 229 275 290 L212 356Z`;
R('shell','fffdf4 fffdf9 f3edf4 d2c6e5 b4a0ca',.31,.23,.78);
R('inside','ffe9d9 ffd0be f7b0b3 d9859c 95587d',.29,.27,.87);
L('earVelvet','ffddd3/0 ff968f/.25 ab577a/.58');L('earHair','fff9ec fff5ec f7dfe4 d2b6d5');
mask('earWell',concha);
function drawEar(right){
let ear=P(earD,'@shell')+S(earD,lilac,2.1,.55)+S('M113 222 Q104 116 121 96 Q145 88 220 164','#fff',5,.86);
ear+=blur(S(concha,'#ba7091',7,.62),4)+P(concha,'@inside')+S(concha,'#ab6a88',2.5,.62);
ear+=clip('earWell',P(concha,'@earVelvet')+P('M139 127 Q180 150 239 258 Q223 238 199 222 Q217 244 214 286 Q181 199 139 127','#ffe8da',.65)+P('M134 134 C141 206 155 227 180 285 Q183 230 158 171 Q183 198 195 269 L203 321 L143 334Z','#bc6581',.38)+E(195,304,88,64,'@ao',.65)+fur([[134,131,132,198,163,254,173,305,10],[147,128,197,177,245,263,258,304,12],[142,166,168,212,186,218,192,267,13]],55,.43,'#b25979'));
ear+=S('M125 176 Q121 94 161 135 Q202 170 239 225','#fffefa',4,.89)+S('M128 199 Q134 264 157 311','#fff2e7',2.4,.86);
const fleece=right?'M136 341 Q133 301 147 282 L157 292 Q150 269 162 250 Q173 270 187 269 Q184 254 196 234 Q198 253 219 257 L222 245 Q239 262 251 287 L277 315Z':'M135 331 Q132 290 141 268 Q149 282 160 282 Q151 257 158 240 Q161 252 180 258 Q172 240 183 225 Q192 251 208 255 L212 242 Q237 256 246 282 L271 308Z';
ear+=blur(P(fleece,'#ab6180',.72),7)+P(fleece,'@earHair')+velvet(fleece)+fringe(fleece,1,1.6,1.13)+fur([[149,301,160,292,159,271,154,245,13],[198,297,222,273,187,263,183,234,17],[240,311,230,270,210,268,215,249,9],[138,275,111,238,112,126,121,96,10],[151,105,211,149,242,197,279,234,9]],right?42:53,.63,'#b68fa5');
return ear+velvet(earD,.51)+fringe(earD,1,right?1.3:1,.86);
}
let ears=G(drawEar(false),'id="leftEar"')+T('translate(728 0) scale(-1 1) rotate(-6 218 319) translate(0 21) scale(1 .94)',G(drawEar(true),'id="rightEar"'));
// The body is one continuous volume, kept round all the way down to the paws.
const bodyD=`M358 241 C220 241 116 344 102 473 Q92 526 107 590 C130 716 224 767 348 770 C484 773 596 722 621 577 Q631 522 618 453 C596 326 490 239 358 241Z`;
mask('pelt',bodyD);
R('bodyLight','fffef7/1/0 fffaf1/1/.39 fffafd/1/.56 f0e8f6/1/.73 d1c5e6/1/.9 b5aad6/1/1',.4,.29,.71);
R('hip','fffcf3 f9f4fa ded5ec b7a8d0',.34,.25,.77);
L('violetBounce','cfc6ef/0 a99ece/.41 e7dcff/.81',.46,.44,.75,1);
let hipD='M139 564 C106 637 144 716 207 737 Q235 745 257 727 L233 604Z';
let hips=mirror('leftHaunch',E(194,751,81,19,'@ao',.41)+P(hipD,'@hip')+velvet(hipD)+S(hipD,lilac,1.3,.46)+E(181,630,65,65,'@ao',.56)+fringe(hipD));
let bed=E(432,679,263,145,'@ao',.43)+E(294,339,198,119,'@dawn',.93)+E(606,555,126,250,'@aether',.65)+P(bodyD,'@violetBounce',.51);
const faceFlows=[[350,255,256,256,153,356,136,466,18],[321,284,227,311,214,362,167,423,23],[313,329,263,356,271,371,211,391,12],[378,255,477,254,562,346,588,426,17],[392,291,452,291,491,360,551,376,20],[406,333,438,383,513,384,553,408,13],[351,310,319,363,375,405,326,455,18],[374,301,357,362,398,385,401,445,15],[155,455,109,523,184,583,238,625,20],[576,426,629,539,566,592,493,627,20],[357,412,342,440,320,483,332,508,10],[232,515,219,552,153,558,135,576,16],[488,514,510,551,566,574,590,572,16]];
bed+=fur(faceFlows,48,.255,'#af99b3',.82)+E(364,429,75,97,'@cloud',.67);
bed+=fur([[314,260,273,321,202,306,176,374,17],[349,261,313,294,337,326,304,358,14],[373,274,433,311,391,344,457,370,16],[490,302,535,330,558,390,592,412,13]],24,.32,'#ae96b3',.84);
bed+=S('M122 439 Q181 232 354 249 M572 350 Q601 396 612 480 M602 621 Q594 702 516 727','#fff',6,.59);
let body=P(bodyD,'@bodyLight')+S(bodyD,'#81719f',2,.52)+clip('pelt',bed)+velvet(bodyD,.62)+fringe(bodyD,1,.91,.85);
body+=fur([[129,381,181,272,300,246,365,242,6],[377,244,488,247,572,329,597,394,7],[113,428,107,472,123,511,80,527,6],[611,434,619,499,623,518,650,530,6]],47,.83,'#eee3f9');
// Cheek fans and reflected light. A broken outline keeps the tuft roots soft.
L('cheek','fffbf6/0 fff9f4/.84 f7ecf2/.97 d4c3de/.93',.55,.12,.25,.98);
function cheek(right){
 const edge=right?'M113 453 Q109 474 94 487 L101 493 Q96 507 79 519 Q84 526 94 527 Q86 542 66 546 Q74 558 98 560 Q95 569 85 574 Q99 588 118 586 Q138 609 157 604':'M114 445 Q108 482 89 495 L94 499 Q87 509 83 511 Q88 520 96 519 Q90 538 72 544 Q77 553 89 553 L84 560 Q92 566 100 565 Q97 577 87 581 Q98 594 120 593 Q124 611 142 616';
 const d=edge+' Q225 638 263 552 L180 475Z';
 let patch=blur(P('M113 516 Q100 572 127 598 Q186 664 259 602 L195 524Z','#7f6296',.42),12)+P(d,'@cheek')+S(edge,lilac,1.45,.62)+fringe(edge,-1,1.48,1.07);
 patch+=velvet(d,.54)+fur([[162,467,149,500,107,507,87,513,12],[196,486,153,532,114,545,82,544,16],[208,534,183,560,124,571,88,579,17],[211,570,176,604,160,591,126,608,18]],right?35:42,.59,'#a184a8');
 return patch;
}
body+=G(cheek(false),'id="leftCheek"')+T('translate(728 0) scale(-1 1)',G(cheek(true),'id="rightCheek"'));
// A low, continuous ruff follows the lower arc of the body.
L('bib','fffaf4/0 fffaf2/.99 f9f3fb e5d6ec c0b0dc',.44,0,.5,1);
L('ruffTuft','fffcf3/.08 fffdf6/.88 fffafa f5edf7');
const bibEdge='M127 568 Q117 593 116 616 L123 614 Q122 636 131 652 L136 648 Q141 681 163 700 L166 694 Q178 719 206 724 L205 719 Q239 740 269 735 Q277 750 317 749 L314 754 Q338 760 359 755 Q379 763 408 754 L404 749 Q456 750 477 735 Q520 727 538 704 L539 711 Q569 691 575 669 L579 672 Q601 643 601 618 L606 622 Q613 594 601 562';
const bibD=bibEdge+' Q376 621 127 568Z';
let bib=blur(T('translate(0 8)',P(bibD,'#65538e',.45)),7)+P(bibD,'@bib')+fringe(bibEdge,-1,1.27,1.1);
const collar='M138 565 Q164 607 181 608 L176 614 Q192 633 218 635 L215 641 Q233 656 267 657 Q285 671 308 669 L305 673 Q331 686 353 679 Q379 693 406 679 L404 675 Q444 675 462 655 Q492 658 513 639 L508 636 Q538 634 551 615 L547 613 Q574 599 583 560';
const bibTop=collar+' Q362 592 138 565Z';
bib+=blur(T('translate(0 6)',P(bibTop,'@shade',1)),7)+P(bibTop,'@ruffTuft',.91)+S(collar,'#a08ab9',1.45,.29)+fringe(collar,-1,1.68,1.21)+velvet(bibD,.96);
bib+=E(365,593,147,43,'@ao',.4)+E(387,627,86,32,'@cloud',.85);
const waves=[[168,578,150,598,147,627,156,648,17],[216,596,209,628,208,641,182,651,18],[264,590,250,623,250,637,232,654,20],[311,598,299,644,287,649,283,671,19],[354,601,330,641,352,655,337,682,17],[382,611,398,638,375,647,393,685,16],[431,591,420,630,447,650,455,666,17],[474,604,475,623,491,632,505,652,18],[544,592,551,628,567,625,577,654,21],[282,666,311,684,290,721,308,740,17],[362,689,377,710,361,713,369,756,20],[436,660,406,701,455,729,443,742,17]];
bib+=fur(waves,37,.58,'#9f87b5')+fur([[190,638,190,660,182,690,192,709,10],[229,653,224,668,220,694,211,708,12],[536,642,540,655,534,691,550,698,18],[493,659,511,674,498,708,507,716,12]],22,.63);
// Weight-bearing feet and the underside study share pigments.
R('toe','fffef7 fffdf9 f5ecf5 d8cde9 a798bf',.38,.29,.78);
R('pad','ffe4cf ffc2b4 f19397 c36b80',.34,.24,.82);
const pawD='M-55 -16 Q-60 -59 -23 -72 Q13 -88 41 -60 Q56 -49 54 -25 C78 -7 61 28 28 24 Q10 40 -15 29 C-46 37 -77 13 -55 -16Z';
function foot(){
 let s=E(0,27,83,17,'@ao',.86)+blur(E(0,25,58,6,'#604576',.4),4)+P(pawD,'@toe')+S(pawD,'#8c759e',1.9,.65);
 s+=E(0,-24,65,36,'@ao',.55);
 for(const [x,y,r,t] of [[-37,2,24,-17],[38,0,25,12],[0,5,27,-2]]){
  s+=T(`translate(${x} ${y}) rotate(${t})`,E(0,1,r+2,26,'@toe')+E(0,18,14,6,'@rose',.72)+E(0,19,10,4,'@pad',.65)+S('M-16 -11 Q-8 -22 4 -19','#fff',3,.85));
 }
 s+=P('M-20 26 Q-28 8 -18 -7 Q-25 8 -20 26 M21 25 Q28 7 15 -10 Q24 7 21 25','#816895',.88);
 const cuff='M-53 -20 Q-53 -45 -44 -59 Q-26 -82 7 -76 Q47 -72 53 -46 L61 -24 Q53 -24 46 -30 Q46 -20 53 -16 Q36 -15 29 -25 Q28 -17 35 -11 Q17 -9 8 -21 Q6 -12 9 -8 Q-8 -8 -19 -21 Q-19 -15 -25 -13 Q-38 -14 -41 -26 Q-45 -21 -53 -20';
 s+=blur(P(cuff,'#836b99',.48),4)+P(cuff,'@bib')+fur([[-38,-54,-40,-32,-29,-32,-25,-13,6],[-17,-63,-12,-34,6,-25,9,-8,10],[14,-63,6,-30,33,-27,35,-11,7],[39,-54,38,-36,47,-22,54,-16,7]],17,.63);
 return s+velvet(pawD,.79)+fringe(cuff,1,1.32,.72);
}
let feet=G(T('translate(277 756) rotate(-10) skewX(6)',foot()),'id="pawLeft"')+G(T('translate(447 761) rotate(3) skewX(18) scale(.91 .89)',foot()),'id="pawRight"');
// Double catchlight, caustic crescent, limbal ring and tear duct.
L('iris','211434 301c5d 6232ab 9354e0 b98dfc f8c6fe');
L('sclera','af8ea9 ffe2db fffdf4 ffeaf1');L('lashes','482940 241535 5a3456',0,0,1,0);
R('glass','b196ff/.65 8975e5/.2 b1b4ff/0');R('abyss','180e2f 200d42 3c1e74');
L('lashShade','080a27/.81 251938/0',0,-49,0,2,true);
R('glint','fffde1 dae2ff/.71 cfa8ff/0');R('violetFire','ffd0ff da92fa/.64 b75def/0');
const lens='M-52 0 C-51 -30 -31 -52 0 -52 C32 -52 51 -27 51 7 Q53 17 56 21 Q51 22 45 28 C21 67 -47 60 -52 0Z';
mask('aperture',lens);
function eye(sign){
 let e=E(-1,1,85,78,'@ao',.33)+blur(S(lens,'#b26889',8,.35),4)+P(lens,'@sclera');
 let inner=E(0,-1,51,56,'#35194e')+E(0,-1,48,53,'@iris')+E(-2,37,44,19,'@violetFire',.91);
 let rays=['','',''];
 for(let i=0;i<168;i++){
  let a=(i+rnd(-.3,.3))*Math.PI/84,b=rnd(.42,.71),c=rnd(.7,.95),x=Math.cos(a),y=Math.sin(a);
  rays[i%3]+=ribbon(2+44*x*b,53*y*b,47*Math.cos(a+.035)*(b+c)/2,52*Math.sin(a+.035)*(b+c)/2,47*x*c,51*y*c,rnd(.38,1.38));
 }
 inner+=P(rays[0],'#fff1e7',.56)+P(rays[1],'#301755',.49)+P(rays[2],'#fdb4f9',.38);
 inner+=E(1,-1,27.2,35.3,'#9a5ada',.82)+E(1,-3,25.9,35,'@abyss')+E(2,-7,22,31,'#190d35',.76)+P(lens,'@lashShade');
 inner+=P('M-45 9 C-36 39 3 55 31 27 Q41 18 44 9 Q36 50 1 49 Q-33 48 -45 9','#ffddf5',.46)+E(-9,40,31,11,'@glint',.74);
 inner+=T(`scale(${sign} 1)`,E(-12,-31,60,42,'@glass',.82)+P('M-48 -11 Q-10 -35 49 -12 L38 -40 L-15 -58Z','#c3c0ff',.1)+E(-19,-22,26,27,'@glint',.94)+T('rotate(28 -19 -22)',E(-19,-22,13.7,16.4,'#fff'))+C(1,-33,4.2,'#fff',.96)+C(-35,-4,3.3,'#fffbfe',.9)+E(24,21,15,18,'@glint',.85)+star(24,21,7.7,'#fff',1,1.18)+C(13,30,2.5,'#fff',.93)+C(-23,28,2.2,'#fff',.84)+S('M-41 12 Q-38 27 -22 36','#fff5ea',2.4,.82));
 e+=clip('aperture',inner)+P('M43 32 Q49 21 50 9 Q51 16 56 21 Q49 23 43 32','#ce8995',.8)+C(51,20,1.6,'#fff1e9');
 e+=S('M-52 0 C-47 60 21 67 45 28 Q51 22 56 21','#784b72',1.85,.9)+S('M-27 46 Q-8 59 20 51','#fff8fa',2.6,.98);
 e+=P('M-52 6 Q-53 -9 -58 -13 Q-54 -11 -51 -15 Q-54 -17 -55 -21 Q-50 -18 -46 -25 C-26 -64 16 -62 37 -39 Q50 -25 52 9 C46 -28 27 -50 0 -50 C-32 -50 -48 -28 -52 6Z','@lashes');
 e+=S('M-35 -44 Q-21 -60 -2 -59','#aa859c',1.5,.61)+P('M-37 -63 Q-25 -76 -10 -69 Q-25 -70 -37 -63','#9b809e',.57);
 return e;
}
let face=mirror('blushedFur',E(204,539,80,46,'@rose',.75)+E(202,544,59,29,'@rose',.5)+S('M175 545 l7 -10 M188 548 l8 -12 M203 549 l6 -9','#da808e',2.5,.61)+C(161,532,3.1,'#fff7ea',.83)+C(171,527,1.9,'#fff7ea',.95));
face+=T('translate(253 459) scale(.965 .98)',G(eye(1),'id="irisStudy"'))+T('translate(475 459) scale(-.965 .98)',eye(-1));
R('muzzle','fffef9 fffdf8/.98 fff8f4/.7 fff7f4/0',.5,.42,.55);
R('truffle','ffcac1 eb8e93 b95872 783e61',.43,.16,.89);
let muzzle=E(364,577,92,34,'@ao',.43)+E(364,581,49,29,'@muzzle')+E(364,588,25,9,'@rose',.64);
muzzle+=mirror('whiskerPuff',E(331,546,58,47,'@muzzle')+S('M301 566 Q311 578 329 577','#deb5bf',1.5,.53)+C(323,544,1.9,'#b47f8e',.78)+C(310,550,1.7,'#b47f8e',.58)+C(324,556,1.4,'#b47f8e',.64)+S('M304 545 Q254 522 193 529 M294 556 Q235 556 196 578','#fffef9',1.4,.84));
muzzle+=P('M346 568 Q362 568 364 561 Q370 567 383 568 Q378 592 364 591 Q351 590 346 568','#74405a')+P('M350 577 Q364 569 378 577 Q363 601 350 577','#f38e9c')+S('M355 578 Q360 575 365 576','#ffcebf',2,.99);
muzzle+=S('M364 544 L364 559 C359 572 342 572 335 562 M364 559 C370 572 387 572 393 562','#62384e',3.4,.98)+S('M349 594 Q364 599 377 594','#fffef7',2.6,.95);
const nose='M346 531 C349 523 377 523 382 530 Q385 537 371 547 Q364 553 357 547 Q343 538 346 531Z';
muzzle+=blur(T('translate(0 4)',P(nose,'#9a5972',.53)),2)+P(nose,'@truffle')+S(nose,'#94506c',1.35,.84)+P('M348 535 Q355 532 358 543 Q355 539 352 540Z M380 535 Q373 532 370 543 Q374 539 376 540Z','#8d425e',.87)+E(358,530,6,2.4,'#fff2e8',.89)+C(368,530,1.6,'#fff3ea',.8);
face+=G(muzzle,'id="muzzleAndSmile"');
// Crown curl. Its base merges into the crown rather than ending in a seam.
L('curlLight','fffef8 fffffb f6eef9 ddd2eb/0',0,.35,0,1);
const curlD='M311 270 Q323 238 295 198 Q327 209 337 240 C340 149 421 108 467 185 C425 163 391 196 391 239 Q414 213 435 220 Q407 235 410 279 Q383 272 361 307 Q359 281 346 274 L321 295Z';
let crown=blur(E(367,266,84,29,'@ao',.43),7)+P(curlD,'@curlLight')+S('M318 241 Q313 216 295 198 Q327 209 337 240 C340 149 421 108 467 185 C425 163 391 196 391 239 Q414 213 435 220 Q420 225 410 249','#9683af',1.8,.72);
crown+=P('M350 272 Q349 162 434 162 Q383 175 377 253 L359 299Z','@snow',.84)+S('M349 210 Q364 130 433 159 M393 224 Q406 183 431 183','#fff',2.7,.87)+fur([[349,256,353,155,430,138,466,183,7],[377,241,378,207,401,160,462,180,8],[322,261,332,240,306,206,294,197,5],[409,241,381,279,376,283,361,307,10]],24,.65);
crown+=velvet(curlD,.42)+fringe('M318 241 Q313 216 295 198 Q327 209 337 240 C340 149 421 108 467 185 C425 163 391 196 391 239',1,.89,.62);
// Reference plate. The smaller vignette reuses the character's editable masses.
const text=(x,y,copy,size=12,color=deep,spacing=0,attr='')=>`<text x="${x}" y="${y}" text-anchor="middle" font-family="'DejaVu Sans',sans-serif" font-size="${size}" letter-spacing="${spacing}" fill="${color}" ${attr}>${copy}</text>`;
const label=(x,y,v,n=11,space=2)=>text(x,y,v,n,'#725a8b',space,'font-weight="bold"');
const serif=(x,y,v,n=20)=>`<text x="${x}" y="${y}" text-anchor="middle" font-family="'Liberation Serif',serif" font-size="${n}" font-style="italic" fill="#55386f">${v}</text>`;
const axis=1077;
let sheet=star(46,48,8,deep)+label(168,52,'MPET   /   CHARACTER ART',10,1.9)+S('M291 48 H742','#89769d',1,.52)+label(817,52,'PLATE   01',11,2.6);
sheet+=S('M43 842 H318 M593 842 H868','#9275a1',1,.58)+star(334,842,5,lilac)+star(577,842,5,lilac)+label(456,847,'FRONT VIEW   /   SEATED',11,2.15);
sheet+=star(axis,66,9,'@silver')+serif(axis,158,'Mera',91)+label(axis,191,'B L O B   F O R M',12,2.1)+serif(axis,222,'Pearl-white coat study',19);
sheet+=S('M952 247 H1059 M1095 247 H1202 M952 493 H1202 M967 727 H1187','#a28bb6',1,.58)+star(axis,247,6,'#b29aca');
sheet+=label(axis,279,'FEATURE DETAILS',11,2.45);
for(const x of [1005,1151])sheet+=C(x,368,66,'#fffaf9',.71,'stroke="#c7b7d7" stroke-width="1.25"')+C(x,368,61,'none',.64,'stroke="#decfe9" stroke-width="1" stroke-dasharray="1 4"');
sheet+=use('irisStudy','translate(1005 373) scale(.78)');
let sole=P('M-35 0 C-51 -22 -38 -39 -24 -36 C-18 -53 10 -57 18 -41 C37 -49 47 -22 40 -6 C55 35 29 54 -3 50 Q-47 49 -35 0Z','@toe')+S('M-35 0 C-51 -22 -38 -39 -24 -36 C-18 -53 10 -57 18 -41 C37 -49 47 -22 40 -6 C55 35 29 54 -3 50 Q-47 49 -35 0Z',lilac,1.3,.64);
for(const [x,y,t] of [[-25,-14,-22],[-3,-26,0],[23,-18,22]])sole+=T(`translate(${x} ${y}) rotate(${t})`,E(0,2,14,18,'@ao',.49)+E(0,0,10,13,'@pad')+E(-3,-6,3,2,'#fff3eb',.92));
sole+=E(0,23,30,23,'@ao',.62)+P('M-24 20 C-20 10 -14 12 -11 6 Q0 -7 11 5 C18 14 25 10 26 24 Q26 39 6 34 Q0 31 -6 34 Q-29 40 -24 20Z','@pad')+E(-8,10,5,2,'#fff4f1',.8);
sheet+=T('translate(1151 368) rotate(12)',sole)+serif(1005,463,'Violet iris',19)+serif(1151,463,'Paw pads',19);
sheet+=label(axis,524,'RESTING POSE',11,2.4);
let nap=use('ears')+use('body')+use('chest-ruff')+use('ahoge')+use('blushedFur')+use('muzzleAndSmile')+S('M199 464 Q244 524 299 474 M429 474 Q484 524 529 464',deep,13,.97)+S('M202 471 L185 474 M526 471 L543 474',deep,8);
const napTail='M565 496 C669 309 861 346 904 493 L907 471 C982 676 857 807 577 808 Q475 825 355 793 L389 812 Q280 824 211 772 Q157 736 122 745 Q147 710 187 710 Q163 693 116 698 Q185 644 253 661 Q232 648 204 649 Q273 613 394 643 C585 704 757 585 565 496Z';
mask('napTailEdge',napTail);
L('sleepCoat','f9a9ac ffd4c7 fff3ec fffdfa e9ddf0 c7b3de',.07,.54,.77,.24);
L('sleepShade','a182c0/0 997fb9/0 735d9c/.58');
nap+=blur(T('translate(0 -10)',P(napTail,'#735887',.41)),12)+P(napTail,'@sleepCoat')+P(napTail,'@sleepShade')+S(napTail,lilac,6,.65)+clip('napTailEdge',fur([[884,483,927,689,735,783,382,748,52],[763,399,904,614,724,707,512,712,66],[662,726,319,775,308,637,99,710,53],[696,412,776,410,805,586,595,665,36]],49,.69,'#aa89b6',3));
sheet+=E(1077,690,141,15,'@ao',.52)+T('translate(950 529) scale(.259 .211)',nap)+serif(1165,603,'z',19)+serif(1180,586,'z',24)+star(1195,563,6,'#fff');
sheet+=label(axis,758,'COAT PALETTE',11,2.15);
const paints=['#fffdf6','#d4c7e7','#9c8abd','#7547ba','#f7b0b3'];
paints.forEach((c,i)=>{let x=axis+(i-2)*43; sheet+=C(x,790,17,c,1,'stroke="#b7a3ca" stroke-width="1"')+S(`M${x-11} 785 q3 -7 10 -7`,'#fff',1.65,.75)});
sheet+=serif(axis,834,'Pearl, lilac &amp; peach',17);
// A small pile-direction study sits in the negative space over the plume.
const sample='M-44 0 A44 44 0 1 0 44 0 A44 44 0 1 0 -44 0Z';
mask('pileSample',sample);
let tuftStudy=P(sample,'@hip',.96)+clip('pileSample',velvet(sample)+fur([[-49,4,-24,10,-10,-16,-12,-44,8],[-40,22,5,29,7,-9,2,-38,9],[-28,39,18,44,41,8,26,-37,11]],59,.65,'#9481ac',1.25));
tuftStudy+=S(sample,'#fff',1.5,.95)+S('M-31 12 Q-7 11 -12 -25 M-18 28 Q14 26 11 -21 M8 34 Q36 18 29 -5','#80659f',1.65,.87)+P('M-11 -30 L-17 -19 L-10 -22 L-6 -20Z M10 -25 L5 -14 L11 -17 L16 -15Z M28 -11 L24 0 L29 -3 L34 -1Z','#785e98',.92);
sheet+=T('translate(800 137)',tuftStudy)+label(800,205,'FUR DIRECTION',9.5,1.6);
const svg=`<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="1920" height="1350" viewBox="0 0 1280 900" stroke-linecap="round" stroke-linejoin="round">
<title>Mera | Pearl-white blob form</title>
<desc>Front-facing seated creature with fox ears, violet irises, a feathered chest ruff and a plumed tail. Iris, paw and resting pose studies.</desc>
<defs>${defs}</defs>
${layer('background',bg)}${layer('ground-shadow',ground)}${layer('tail',tail)}${layer('haunches',hips)}${layer('ears',ears)}${layer('body',body)}${layer('chest-ruff',bib)}${layer('limbs',feet)}${layer('face',face)}${layer('ahoge',crown)}${layer('layout',sheet)}</svg>\n`;
writeFileSync(output,svg);
console.log('Mera SVG:', Buffer.byteLength(svg), 'bytes');
