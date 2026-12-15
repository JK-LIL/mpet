/** Mera · the pearl coat. Run `node build-mera-hd.mjs` in this revision directory.
 * All geometry, pigment and texture are vector. No runtime assets or web fonts.
 * Master units are 1280 × 900. Native output is 1920 × 1350.
 */
import {writeFileSync} from 'node:fs';
const output = new URL('mera-hd.svg',import.meta.url);
const f = n => Math.round(n*10)/10;
const pt = (x,y) => `${f(x)} ${f(y)}`;
const url = id => `url(#${id})`;
const ink = c => c[0]==='@' ? url(c.slice(1)) : c;
const P = (d,c,o=1,attrs='') => `<path d="${d}" fill="${ink(c)}" opacity="${o}" ${attrs}/>`;
const S = (d,c,w=1,o=1,attrs='') => P(d,'none',o,`stroke="${ink(c)}" stroke-width="${w}" ${attrs}`);
const E = (x,y,a,b,c,o=1,attrs='') => `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f(a)}" ry="${f(b)}" fill="${ink(c)}" opacity="${o}" ${attrs}/>`;
const C = (x,y,a,c,o=1,attrs='') => E(x,y,a,a,c,o,attrs);
const G = (content,attrs='') => `<g ${attrs}>${content}</g>\n`;
const T = (tr,content,attrs='') => G(content,`transform="${tr}"${attrs ? ' '+attrs : ''}`);
const layer = (id,s) => G(s,`id="${id}" inkscape:groupmode="layer" inkscape:label="${id}"`);
const layerHidden = (id,s) => G(s,`id="${id}" inkscape:groupmode="layer" inkscape:label="${id}" style="display:none"`);
const clip = (id,s,attrs='') => G(s,`clip-path="${url(id)}"${attrs ? ' '+attrs : ''}`);
const expr = name => `data-expr="${name}"`;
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
function fur(guides,n=16,alpha=.36,dye='#917db3',width=1){
 let light='',dark='',fine='',large='';
 for (const [x,y,a,b,c,d,u,v,spread=13] of guides){
  let g=[x,y,a,b,c,d,u,v];
  for(let i=0;i<n;i++){
   let start=rnd(-.08,.67), end=Math.min(1.11,start+rnd(.16,.74)), r=rnd(-spread,spread), mid=(start+end)/2;
   const points=[start,mid,end].map(t=>{let [h,k]=cubic(g,t),[l,m]=cubic(g,t+.01),len=Math.hypot(l-h,m-k)||1,off=(r+rnd(-1.75,1.75))*(1.05-.39*t);return [h-(m-k)*off/len,k+(l-h)*off/len]});
   const [[X,Y],[h,k],[U,V]]=points;let w=rnd(.4,1.55)*width;
   const strand=W=>ribbon(X,Y,2*h-(X+U)/2,2*k-(Y+V)/2,U,V,W);
   if(i%11===0)large+=strand(w*4);else if(i%3===0)dark+=strand(w*.8);else if(i%3===1)light+=strand(w);else fine+=strand(w*.54);
  }
 }
 return P(large,dye,f(alpha*.29))+P(dark,dye,alpha*.56)+P(light,'#fff',alpha)+P(fine,'#fff',Math.min(1,alpha*1.48));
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
const tailD=`M431 691 C557 678 671 618 683 498 Q691 445 665 404 Q680 412 689 424 C679 377 638 354 645 307 Q650 326 665 337 C642 287 655 240 689 199 Q682 228 704 247 Q710 222 734 206 Q720 236 747 268 C778 306 819 320 834 380 Q837 362 830 343 C873 392 868 453 866 471 Q880 458 882 438 C892 495 886 569 863 604 L881 591 Q865 651 818 684 Q836 680 848 670 C803 744 739 765 682 772 Q693 777 705 775 C625 807 480 782 431 741Z`;
mask('plumeEdge',tailD);
R('plume','fffef7 fffbf7 f4edf6 ded4ef b8acdb 9788bd',.67,.36,.67);
L('tip','ffceb9 f9acb2 ffd2cc ffe9df fff9f5/0',698,205,724,413,true);
L('tint','dd938f/0 f697a5/.46 ffc5bb/.85',0,1,.2,0);
L('sweep','fef5fa/0 f5f1ff/.87 c5badf/.92',.23,.04,.61,.94);
let tail=P(tailD,'@plume')+S(tailD,'#81709f',1.8,.55);
const flow=[[526,716,659,729,843,613,824,391,45],[633,765,784,735,881,589,866,433,23],[552,699,688,674,711,608,729,519,32],[679,689,793,613,831,465,757,351,34],[747,553,785,422,673,360,683,239,35],[818,487,818,359,729,339,726,247,20],[674,400,725,443,707,560,671,602,10],[843,388,867,496,858,566,807,631,9]];
let plume=E(592,618,172,278,'@ao',.96)+E(751,406,124,192,'@cloud',.85)+P(tailD,'@tip');
plume+=P('M498 746 Q701 801 802 588 Q786 615 768 623 Q834 539 815 448 Q856 525 829 589 Q850 572 859 545 C826 678 687 801 498 746','@sweep',.68);
plume+=P('M575 726 C733 668 787 558 752 438 Q774 467 779 484 Q779 401 709 334 C825 421 807 550 762 609 Q771 577 770 562 Q720 683 575 726','@snow',.73);
plume+=P('M666 307 Q661 248 695 192 Q687 235 722 270 Q722 249 742 235 C732 293 822 330 828 405 Q807 368 777 361 Q790 386 790 412 Q768 372 737 363 Q745 379 747 402 C707 373 691 335 682 309 Q681 322 684 333Z','@tint',.78);
plume+=locks([[633,749,805,627,56,-4],[695,708,844,547,44,6],[811,575,843,410,47,5],[777,512,700,324,54,4],[733,501,680,377,31,-6],[629,681,710,553,54,0],[710,638,776,479,39,6],[793,423,737,292,26,0],[708,382,673,278,34,0]],'frost',.57);
plume+=locks([[574,760,729,715,41],[674,748,827,617,39],[753,668,850,507,26],[746,620,809,458,24],[736,530,690,380,28]],'dusk',.56);
plume+=fur(flow,68,.36,'#8d76ac',1.02)+fur([[719,390,662,292,670,266,693,204,17],[783,345,752,296,712,272,728,216,15],[831,383,814,344,767,321,742,270,12]],44,.46,'#df888d');
plume+=E(752,457,91,144,'@cloud',.45)+E(691,722,166,59,'@aether',.24);
plume+=P('M644 734 Q757 693 806 580 Q801 607 796 614 Q855 545 841 455 Q869 538 829 615 Q834 613 845 602 Q771 718 644 734','@sweep',.58);
plume+=fur([[572,755,652,773,753,743,791,683,21],[740,718,806,681,829,614,841,572,13],[723,561,758,474,706,437,704,412,11],[717,629,806,569,778,506,796,448,17],[829,544,866,465,806,431,807,376,13],[778,433,757,334,682,365,674,289,13],[777,353,747,323,714,318,703,269,12]],32,.49,'#a28bb0',1.05);
plume+=S('M722 763 Q828 713 861 611 M858 580 Q901 443 823 358 M701 259 Q677 226 690 197','#fff',5,.78);
tail+=clip('plumeEdge',plume)+fur([[715,762,796,740,848,676,852,652,7],[852,633,873,599,891,506,883,449,8],[866,485,873,382,824,341,802,330,6],[824,373,794,319,732,282,733,225,6],[642,317,650,342,666,391,680,408,5],[655,292,648,243,681,210,690,194,5],[682,501,702,420,669,409,665,404,5]],22,.75,'#fbeeff',1.17);
tail+=S('M656 296 Q639 255 680 205 M720 249 Q714 230 722 223 M871 414 Q877 373 845 349 M858 639 Q893 600 895 560 M766 744 Q795 735 816 710','#fff',1.6,.87);
// Broad fox ears, with a rolled helix, recessed concha and a broken crown of guard hairs.
const earD=`M147 392 Q110 320 109 252 L103 267 Q102 237 109 220 C108 182 102 134 114 99 Q119 82 135 90 C184 110 265 194 315 272 L321 343Z`;
const concha=`M161 346 C133 278 120 179 130 129 Q132 119 141 123 C190 151 245 229 275 290 L212 356Z`;
R('shell','fffdf4 fffdf9 f3edf4 d2c6e5 b4a0ca',.31,.23,.78);
R('inside','ffe9d9 ffd0be f7b0b3 d9859c 95587d',.29,.27,.87);
L('earVelvet','ffddd3/0 ff968f/.25 ab577a/.58');L('earHair','fff9ec fff5ec f7dfe4 d2b6d5');
mask('earWell',concha);
let ear=P(earD,'@shell')+S(earD,lilac,2.1,.55)+S('M113 222 Q104 116 121 96 Q145 88 220 164','#fff',5,.86);
ear+=blur(S(concha,'#ba7091',7,.62),4)+P(concha,'@inside')+S(concha,'#ab6a88',2.5,.62);
ear+=clip('earWell',P(concha,'@earVelvet')+P('M139 127 Q180 150 239 258 Q223 238 199 222 Q217 244 214 286 Q181 199 139 127','#ffe8da',.65)+P('M134 134 C141 206 155 227 180 285 Q183 230 158 171 Q183 198 195 269 L203 321 L143 334Z','#bc6581',.38)+E(195,304,88,64,'@ao',.65)+fur([[134,131,132,198,163,254,173,305,10],[147,128,197,177,245,263,258,304,12],[142,166,168,212,186,218,192,267,13]],55,.43,'#b25979'));
ear+=S('M125 176 Q121 94 161 135 Q202 170 239 225','#fffefa',4,.89)+S('M128 199 Q134 264 157 311','#fff2e7',2.4,.86);
const fleece='M140 345 Q131 318 147 276 Q155 292 167 296 Q145 267 154 221 Q168 255 196 260 Q183 247 185 211 Q207 250 224 254 Q218 232 226 228 Q230 254 263 273 L285 333Z';
ear+=blur(P(fleece,'#ab6180',.7),7)+P(fleece,'@earHair')+locks([[188,312,162,248,23],[222,290,191,231,22],[259,291,228,238,17]],'frost',.83)+fur([[154,325,188,293,152,270,153,224,9],[206,298,218,278,188,255,185,215,10],[261,291,231,264,222,246,224,227,9],[136,278,108,227,110,121,121,89,9],[154,105,207,149,243,189,289,245,10]],28,.76,'#b68fa5');
ear+=S('M112 138 Q112 92 126 81 M127 91 Q139 83 167 105 M164 270 Q145 246 147 216 M183 262 Q176 252 174 235 M199 238 Q176 219 179 202','#fffafa',1.4,.92);
let ears=G(ear,'id="leftEar"')+use('leftEar','translate(728 0) scale(-1 1) rotate(-3 218 319)');
// The body is one continuous volume, kept round all the way down to the paws.
const bodyD=`M358 241 C252 239 165 296 129 388 Q115 419 110 452 L104 440 Q102 477 108 499 Q96 520 80 527 Q88 535 108 534 Q99 558 78 572 Q91 578 108 574 Q100 593 89 599 Q100 611 119 609 C115 691 184 761 296 768 Q379 787 459 764 C535 762 610 691 610 613 Q633 613 643 602 Q627 592 622 575 Q639 580 650 575 Q630 556 624 533 Q638 535 650 530 Q630 518 619 492 Q626 470 620 445 L614 456 C597 330 493 237 358 241Z`;
mask('pelt',bodyD);
R('bodyLight','fffef7/1/0 fffaf1/1/.39 fffafd/1/.56 f0e8f6/1/.73 d1c5e6/1/.9 b5aad6/1/1',.4,.29,.71);
R('hip','fffcf3 f9f4fa ded5ec b7a8d0',.34,.25,.77);
L('violetBounce','cfc6ef/0 a99ece/.41 e7dcff/.81',.46,.44,.75,1);
let hipD='M124 566 C43 599 53 749 165 760 Q223 774 257 727 L233 604Z';
let hips=mirror('leftHaunch',E(170,753,101,27,'@ao',.51)+P(hipD,'@hip')+S(hipD,lilac,1.9,.48)+E(168,627,79,68,'@ao',.76)+S('M81 659 Q79 691 99 711','#fff',4,.83)+fur([[114,601,59,646,95,723,148,744,10],[114,632,101,693,122,723,177,750,12]],39,.64));
let bed=E(432,679,263,145,'@ao',.43)+E(294,339,198,119,'@dawn',.93)+E(606,555,126,250,'@aether',.65)+P(bodyD,'@violetBounce',.51);
const faceFlows=[[350,255,256,256,153,356,136,466,18],[321,284,227,311,214,362,167,423,23],[313,329,263,356,271,371,211,391,12],[378,255,477,254,562,346,588,426,17],[392,291,452,291,491,360,551,376,20],[406,333,438,383,513,384,553,408,13],[351,310,319,363,375,405,326,455,18],[374,301,357,362,398,385,401,445,15],[155,455,109,523,184,583,238,625,20],[576,426,629,539,566,592,493,627,20],[357,412,342,440,320,483,332,508,10],[232,515,219,552,153,558,135,576,16],[488,514,510,551,566,574,590,572,16]];
bed+=fur(faceFlows,48,.255,'#af99b3',.82)+E(364,429,75,97,'@cloud',.67);
bed+=fur([[314,260,273,321,202,306,176,374,17],[349,261,313,294,337,326,304,358,14],[373,274,433,311,391,344,457,370,16],[490,302,535,330,558,390,592,412,13]],24,.32,'#ae96b3',.84);
bed+=S('M122 439 Q181 232 354 249 M572 350 Q601 396 612 480 M602 621 Q594 702 516 727','#fff',6,.59);
let body=P(bodyD,'@bodyLight')+S(bodyD,'#81719f',2,.52)+clip('pelt',bed);
body+=fur([[129,381,181,272,300,246,365,242,6],[377,244,488,247,572,329,597,394,7],[113,428,107,472,123,511,80,527,6],[611,434,619,499,623,518,650,530,6]],47,.83,'#eee3f9');
// Cheek fans and reflected light. A broken outline keeps the tuft roots soft.
L('cheek','fffbf6/0 fff9f4/.84 f7ecf2/.97 d4c3de/.93',.55,.12,.25,.98);
const cheekD='M115 424 Q110 509 74 516 Q82 526 113 526 Q98 550 64 562 Q75 581 112 577 Q96 598 83 603 Q110 622 155 609 Q141 623 131 625 Q165 642 204 623 Q182 646 170 645 Q210 666 268 633 L298 550 L233 469Z';
let cheek=blur(P('M99 569 Q117 638 217 656 L284 607 L183 546Z','#816c9f',.53),12)+P(cheekD,'@cheek');
cheek+=S('M115 441 Q110 509 74 516 Q82 526 113 526 Q98 550 64 562 Q75 581 112 577 Q96 598 83 603 Q110 622 155 609 Q141 623 131 625 Q165 642 204 623',lilac,1.8,.51);
cheek+=locks([[210,467,79,514,38],[226,500,70,564,44],[236,530,94,602,39],[238,567,141,623,31],[255,590,181,642,25]],'frost',.91);
cheek+=fur([[174,444,144,498,115,517,71,516,8],[210,479,173,537,105,555,66,561,10],[210,522,194,559,123,601,78,601,8],[231,564,196,608,177,625,128,626,9],[280,583,252,635,198,639,172,644,10]],36,.65,'#ae8fac');
cheek+=S('M140 548 Q83 583 56 561 M140 603 Q96 625 70 598 M172 620 Q157 637 122 632','#fff',1.6,.88);
body+=mirror('leftCheek',cheek);
// Layered bib. Each tier is a freehand shape with an irregular, forked hem.
L('bib','fffaf4/0 fffaf2/.99 f9f3fb e5d6ec c0b0dc',.44,0,.5,1);
L('ruffTuft','fffcf3/.12 fffaf5/.87 fffefa');
const bibD='M145 579 C124 608 129 641 104 660 Q126 664 150 650 Q136 678 121 682 Q146 692 180 680 Q171 698 158 704 Q188 720 215 699 Q212 720 200 734 Q243 740 267 712 Q265 732 251 748 Q285 755 306 731 Q312 756 339 767 Q332 755 340 742 Q355 766 379 770 Q373 759 379 746 Q406 758 432 742 Q418 735 418 723 Q449 748 472 737 Q459 725 462 710 Q493 726 517 715 Q508 711 501 693 Q543 714 564 693 Q550 693 547 678 Q574 689 599 674 Q577 660 577 644 Q606 651 623 640 Q597 626 589 583 L364 562Z';
let bib=blur(T('translate(0 13)',P(bibD,'#65538e',.52)),7)+P(bibD,'@bib');
const tier='M162 570 Q181 607 223 620 Q218 635 196 647 Q222 648 249 638 Q241 662 225 669 Q250 679 286 660 Q282 685 272 689 Q305 696 319 681 Q313 701 331 719 Q339 708 351 701 Q357 723 378 734 Q375 718 386 702 Q411 712 434 693 Q422 688 423 679 Q448 694 475 681 L463 662 Q485 676 515 665 L502 649 Q532 659 553 643 Q528 632 522 618 L566 577Z';
bib+=blur(P(tier,'@shade',.66),4)+P(tier,'@ruffTuft',.95);
const waves=[[191,605,165,648,139,652,106,659,8],[237,613,197,657,193,682,121,680,10],[265,633,250,663,211,711,162,703,9],[302,625,281,660,278,713,204,732,13],[315,660,320,707,281,743,249,748,8],[338,647,312,672,317,727,338,765,8],[352,638,383,688,332,708,378,768,9],[397,653,401,690,391,735,432,741,10],[446,630,447,683,450,725,476,737,9],[467,636,504,671,496,701,520,715,12],[491,623,512,653,533,699,569,692,11],[538,600,562,643,571,665,599,674,10]];
bib+=locks([[214,610,125,676,27],[272,641,188,702,36],[287,662,213,728,39],[329,681,255,744,31],[318,656,340,753,35],[384,690,376,764,35],[402,660,429,740,34],[443,659,469,728,30],[483,656,515,712,25],[525,626,559,690,41],[553,621,594,671,21]],'frost',.72)+fur(waves,26,.53,'#9f87b5');
bib+=blur(P('M184 588 Q240 635 281 632 Q325 665 365 651 Q435 672 542 588 Q404 615 365 604 Q261 607 184 588','@shade',.76),7)+E(365,603,161,39,'@ao',.47);
const upperBib=[[173,567,196,610,212,621,254,634,13],[217,579,233,606,254,626,281,629,10],[263,583,278,626,312,627,321,649,10],[310,583,333,622,368,625,350,667,14],[415,587,392,614,383,638,399,657,11],[454,580,447,600,437,625,412,643,11],[492,575,483,606,464,616,450,630,11],[557,561,517,612,497,608,472,627,12]];
bib+=locks([[156,555,247,629,49],[211,562,274,635,43],[256,576,319,652,43],[311,582,352,664,49],[406,582,398,659,43],[454,570,412,645,40],[494,574,450,634,44],[556,553,482,621,46]],'frost',.9)+fur(upperBib,31,.63,'#9982a7',1.12);
bib+=fur([[175,621,167,650,135,656,97,664,4],[257,662,221,694,180,718,143,700,6],[395,666,372,683,372,714,382,736,6],[561,634,562,659,589,675,608,677,7],[434,689,428,705,451,739,467,740,7]],15,.74,'#f8f2fb',1.35);
const throat='M302 582 Q349 620 402 589 L435 589 Q415 600 409 617 Q396 653 406 661 Q389 655 385 644 Q380 664 391 675 Q356 669 350 646 Q342 651 347 664 Q315 646 313 623Z';
bib+=blur(T('translate(0 6)',P(throat,'@shade',.53)),4)+P(throat,'@ruffTuft',.94)+fur([[323,599,320,622,351,637,346,664,7],[350,608,375,625,359,655,392,675,10],[392,596,419,626,385,645,402,660,7]],31,.44,'#876fa1');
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
 return s;
}
let feet=mirror('pawLeft',T('translate(274 759) rotate(-5)',foot()));
// Double catchlight, caustic crescent, limbal ring and tear duct.
L('iris','211434 301c5d 6232ab 9354e0 b98dfc f8c6fe');
L('sclera','af8ea9 ffe2db fffdf4 ffeaf1');L('lashes','482940 241535 5a3456',0,0,1,0);
R('glass','b196ff/.65 8975e5/.2 b1b4ff/0');R('abyss','180e2f 200d42 3c1e74');
L('lashShade','080a27/.81 251938/0',0,-49,0,2,true);
R('glint','fffde1 dae2ff/.71 cfa8ff/0');R('violetFire','ffd0ff da92fa/.64 b75def/0');
const lens='M-56 0 C-50 -30 -31 -52 -2 -52 C31 -52 50 -27 55 8 Q57 18 62 23 Q54 23 46 30 C16 67 -43 58 -56 0Z';
mask('aperture',lens);
function eyeIris(sign){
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
 return inner;
}
function eye(inner){
 let e=E(-1,1,85,78,'@ao',.33)+blur(S(lens,'#b26889',8,.35),4)+P(lens,'@sclera',1,expr('aperture'));
 e+=clip('aperture',inner,expr('iris'))+P('M42 33 Q49 19 52 8 Q55 21 62 23 Q52 23 42 33','#d07f8b',.84)+C(53,21,2,'#fff1e9');
 e+=S('M-56 0 C-46 52 13 72 46 30 Q54 23 62 23','#784b72',2,.9)+S('M-31 46 Q-9 62 22 52','#fff8fa',2.6,.98);
 e+=P('M-56 12 Q-58 2 -63 -2 Q-57 -1 -54 -7 Q-64 -9 -69 -18 Q-59 -13 -51 -20 Q-58 -23 -59 -31 Q-54 -25 -46 -29 C-28 -64 10 -67 36 -43 Q53 -24 56 10 C44 -27 29 -47 -3 -47 C-33 -47 -51 -17 -56 12Z','@lashes',1,expr('lashes'));
 e+=S('M-42 -43 Q-17 -75 20 -59','#b991a8',1.8,.83)+S('M-36 -52 Q-21 -67 2 -66','#fffef5',2.1,.89)+P('M-47 -62 Q-28 -87 2 -77 Q-25 -78 -47 -62','#9c7c9e',.72,expr('brow'));
 return e;
}
let face=mirror('blushedFur',E(204,539,80,46,'@rose',.75)+E(202,544,59,29,'@rose',.5)+S('M175 545 l7 -10 M188 548 l8 -12 M203 549 l6 -9','#da808e',2.5,.61)+C(161,532,3.1,'#fff7ea',.83)+C(171,527,1.9,'#fff7ea',.95));
const irisLeft=eyeIris(1),irisRight=eyeIris(-1);
face+=G(G(eye(irisLeft),'id="irisStudy"'),`id="eyeLeft" transform="translate(253 459)" ${expr('eye-left')}`)
 +G(eye(irisRight),`id="eyeRight" transform="translate(475 459) scale(-1 1)" ${expr('eye-right')}`);
R('muzzle','fffef9 fffdf8/.98 fff8f4/.7 fff7f4/0',.5,.42,.55);
R('truffle','ffcac1 eb8e93 b95872 783e61',.43,.16,.89);
let muzzle=E(364,577,92,34,'@ao',.43)+E(364,581,49,29,'@muzzle')+E(364,588,25,9,'@rose',.64);
muzzle+=mirror('whiskerPuff',E(331,546,58,47,'@muzzle')+S('M301 566 Q311 578 329 577','#deb5bf',1.5,.53)+C(323,544,1.9,'#b47f8e',.78)+C(310,550,1.7,'#b47f8e',.58)+C(324,556,1.4,'#b47f8e',.64)+S('M304 545 Q254 522 193 529 M294 556 Q235 556 196 578','#fffef9',1.4,.84));
muzzle+=P('M346 568 Q362 568 364 561 Q370 567 383 568 Q378 592 364 591 Q351 590 346 568','#74405a',1,expr('mouth-main'))
 +P('M350 577 Q364 569 378 577 Q363 601 350 577','#f38e9c',1,expr('mouth-tongue'))
 +S('M355 578 Q360 575 365 576','#ffcebf',2,.99,expr('mouth-glint'));
muzzle+=S('M364 544 L364 559 C359 572 342 572 335 562 M364 559 C370 572 387 572 393 562','#62384e',3.4,.98,expr('mouth-smile'))
 +S('M349 594 Q364 599 377 594','#fffef7',2.6,.95,expr('mouth-shine'));
const nose='M346 531 C349 523 377 523 382 530 Q385 537 371 547 Q364 553 357 547 Q343 538 346 531Z';
const noseArt=blur(T('translate(0 4)',P(nose,'#9a5972',.53)),2)+P(nose,'@truffle')+S(nose,'#94506c',1.35,.84)+P('M348 535 Q355 532 358 543 Q355 539 352 540Z M380 535 Q373 532 370 543 Q374 539 376 540Z','#8d425e',.87)+E(358,530,6,2.4,'#fff2e8',.89)+C(368,530,1.6,'#fff3ea',.8);
muzzle+=noseArt;
face+=G(muzzle,'id="muzzleAndSmile"');
// Closed-eye state, kept as its own vector layer so the runtime can swap it in
// for quick petting (and later blinks) without repainting the face.
// It lives hidden in the master plate; the exporter emits it as its own part.
function closedEye(){
 let e=E(-1,8,74,55,'@ao',.16);
 // Soft socket contour where the round open eye used to sit.
 e+=blur(S('M-52 11 C-42 -14 -20 -29 5 -29 C28 -28 47 -12 59 12','#c4869b',9,.2),4);
 // The closed lid: a relaxed upward arc with a heavier outer lash root.
 e+=S('M-56 9 C-45 -18 -20 -33 5 -32 C29 -31 48 -14 61 10','@lashes',7.4,.98,expr('lid'));
 // Lid crease and the same brow as the open eye.
 e+=S('M-34 -43 C-13 -58 17 -59 38 -42','#c58ca2',2,.32);
 e+=P('M-47 -62 Q-28 -87 2 -77 Q-25 -78 -47 -62','#9c7c9e',.72,expr('brow'));
 // A soft highlight along the upper lid keeps the line from looking inked flat.
 e+=S('M-37 -22 C-21 -37 6 -41 30 -29','#fbe8f1',1.6,.5);
 // Outer lash fan, tapering into the corner.
 e+=P('M-50 1 Q-63 -3 -71 -15 Q-61 -10 -53 -8 Q-48 -6 -45 -2 Z','@lashes');
 e+=P('M-44 -8 Q-55 -20 -57 -34 Q-48 -22 -38 -14 Z','@lashes');
 e+=P('M-34 -19 Q-40 -33 -37 -45 Q-31 -32 -25 -25 Z','@lashes');
 e+=P('M55 4 Q63 9 68 17 Q59 13 50 10 Z','@lashes',.9);
 // Whisper of a lower lid so the closed eye still has weight.
 e+=S('M-31 25 C-9 34 18 33 39 22','#b97f95',1.7,.28);
 return e;
}
const closedEyesArt=T('translate(253 459)',closedEye(),expr('eye-left'))
 +T('translate(475 459) scale(-1 1)',closedEye(),expr('eye-right'));
const closedEyesLayer=layerHidden('closed-eyes',closedEyesArt);

// Pout is a complete face replacement, aligned with the open and closed layers.
// Reuse the two painted irises without advancing the coat's brushwork seed.
L('poutSclera','c2a1b9 fff3ef fffbf5');
R('poutBlush','ef899e/.76 f6a0ab/.51 ffb9b9/0',.43,.42,.57);
R('poutCheekLight','fffefa/.95 fff9f0/.74 fff7f0/0',.45,.39,.55);
const poutAperture='M-56 -4 C-44 -29 -22 -38 2 -34 C28 -30 42 -10 57 12 C49 14 46 20 41 25 C11 48 -35 43 -51 11 Q-54 4 -56 -4Z';
mask('poutAperture',poutAperture);
function poutEye(iris,look){
 const upperLid='M-58 0 C-48 -28 -23 -39 3 -34 C28 -30 42 -11 57 12';
 let art=E(-1,5,77,59,'@ao',.24);
 art+=blur(S(upperLid,'#bc7591',9,.32),4)+P(poutAperture,'@poutSclera',1,expr('aperture'));
 art+=clip('poutAperture',T(`translate(${look} 0) scale(.94 .75)`,iris),expr('iris'));
 art+=S('M-54 0 C-43 42 9 55 41 25 Q50 15 57 12','#8d577c',2.25,.89);
 art+=S('M-30 33 Q-10 44 15 37','#fff6f5',2.4,.86);
 art+=P('M-56 3 Q-60 0 -66 -5 Q-58 -5 -55 -12 Q-65 -14 -70 -24 Q-60 -18 -51 -23 Q-58 -25 -60 -34 Q-53 -28 -46 -29 C-29 -47 -10 -47 7 -42 C28 -36 46 -14 58 12 C44 -7 25 -23 3 -28 C-26 -36 -46 -23 -56 3Z','@lashes',1,expr('lashes'));
 art+=P('M40 27 Q50 14 53 8 L58 12 Q52 15 40 27Z','#c88b9c',.89)+C(50,16,1.8,'#fff4ee',.88);
 art+=S('M-42 -38 Q-21 -52 1 -48','#bb859f',2.1,.72);
 // Inner brow settles towards the nose. Its rounded end keeps the frown gentle.
 art+=P('M-42 -65 C-25 -76 1 -72 23 -60 Q29 -56 25 -54 C5 -57 -15 -68 -42 -63 Q-44 -63 -42 -65Z','#886387',.88,expr('brow'));
 return art;
}
function poutCheek(){
 let art=E(217,546,89,57,'@rose',.48)+E(229,542,71,52,'@poutBlush');
 art+=E(246,574,66,27,'@ao',.15)+E(236,536,55,36,'@poutCheekLight',.76);
 art+=E(228,542,46,28,'@poutBlush',.74);
 art+=S('M206 550 l6 -10 M221 554 l7 -12 M237 553 l6 -9','#c8748b',2.9,.52);
 art+=E(198,528,5,2.7,'#fff4ed',.84)+C(210,524,2,'#fff8ef',.84);
 return art;
}
let poutMuzzle=E(364,580,84,31,'@ao',.3)+E(364,573,58,34,'@muzzle',.92);
const poutWhiskerPad=E(326,548,56,42,'@poutCheekLight',.93)
 +S('M304 570 Q313 577 326 576','#d9aaba',1.9,.65)
 +C(319,546,1.9,'#b47f8e',.75)+C(308,552,1.65,'#b47f8e',.63)+C(322,555,1.45,'#b47f8e',.72)
 +S('M306 548 Q267 526 204 528 M300 558 Q253 553 209 570','#fffdf6',1.45,.82);
poutMuzzle+=poutWhiskerPad+T('translate(728 0) scale(-1 1)',poutWhiskerPad);
poutMuzzle+=E(364,578,29,11,'@poutBlush',.59);
poutMuzzle+=S('M364 544 Q365 551 362 557','#8a4f69',2.7,.88,expr('mouth-philtrum'));
poutMuzzle+=P('M343 570 C349 568 353 559 361 560 C367 561 369 565 374 563 Q380 560 386 568 C378 567 376 572 371 572 C366 573 360 567 356 568 Q349 573 343 570Z','#68374f',1,expr('mouth-main'));
poutMuzzle+=S('M355 577 Q362 580 370 578','#fffaf5',2.6,.91,expr('mouth-shine'));
poutMuzzle+=noseArt;
const poutCheekArt=poutCheek();
const poutEyes=G(
 T('translate(253 463) rotate(2)',poutEye(irisLeft,5),expr('eye-left'))
 +T('translate(475 460) scale(-1 1) rotate(-2)',poutEye(irisRight,-5),expr('eye-right')),
 'id="poutEyes"'
);
const poutArt=poutCheekArt+T('translate(728 0) scale(-1 1)',poutCheekArt)+poutEyes+poutMuzzle;
const poutLayer=layerHidden('face-pout',poutArt);
// The off-centre curl grows from the same part as the two swept bangs.
// Keep the guide counts stable so the fringe and resting pose are unchanged.
R('curlLight','fffefa fffdf6 f7f1fb e3d9f0 c4b2dc',.48,.27,.73);
L('curlLip','fffefa/0 e9dff4/.45 a995c1/.64',0,.09,.14,1);
const crest='M312 240 C327 217 302 183 278 194 C296 169 326 181 337 205 C346 159 380 129 421 141 C461 153 455 202 422 199 C411 198 405 188 409 180 C413 197 443 182 426 168 C405 151 371 184 379 229 C389 206 408 203 421 211 Q399 211 397 242';
const curlD=crest+' Q373 257 350 262 Q330 246 312 240Z';
const curlFibres=fur([[338,223,339,163,382,125,428,145,5],[368,223,359,174,401,142,425,165,5],[336,233,333,185,297,176,279,194,4],[383,241,385,219,400,205,420,211,3]],24,.57);
const sheetSeed=seed;
const curlRim='M409 180 C413 197 443 182 426 168 C407 151 374 178 379 229 C365 185 391 149 418 158 C449 168 431 203 409 180Z';
const curlGlow='M342 223 C335 167 400 114 437 154 C386 129 361 178 351 239Z M283 190 Q316 170 334 213 Q314 185 283 190Z';
let crownPlume=P(curlD,'@curlLight')+P(curlRim,'@curlLip',.91)+S(crest,'#9281aa',1.33,.75)+P(curlGlow,'@snow',.92)+curlFibres;
crownPlume+=P('M342 205 C350 159 391 130 424 146 C383 135 354 172 342 205 M409 180 C416 202 453 187 437 156 C456 185 420 208 409 180 M290 186 Q313 178 332 211 Q312 183 290 186','#fff',.96);
crownPlume+=fur([[376,153,415,122,465,162,435,192,3],[372,173,394,137,447,146,436,181,4],[408,181,413,202,451,197,446,168,2],[346,229,343,159,404,127,430,154,5],[425,144,458,161,439,206,410,186,3],[409,183,424,199,445,169,417,162,2]],19,.58,'#9f85ac',.72);
crownPlume+=P('M278 194 Q314 174 327 224 Q302 184 278 194 M421 211 Q400 207 391 234 Q399 210 421 211 M409 180 C418 204 450 185 441 163 C457 189 414 210 409 180','@curlLip',.73);
crownPlume+=P('M331 225 Q313 183 283 192 Q318 177 331 225 M381 225 Q391 205 414 209 Q392 208 381 225','#fff',.93);
let crown=G(crownPlume,'id="springCurls"');
// The fringe parts softly under the curl. The larger sweep rolls over the
// smaller one and both taper back into the cheek fur at different heights.
R('wingL','fffef8 fffbf5 f8f2fa e4daf1 c5b5de b7a8ce',.55,.3,.77);
R('wingR','fffdf6 fffdf7 f7eff8 e6ddf2 cbbde0 b7a8d0',.44,.31,.76);
L('wingRim','fffefa/0 fffefa/.83 fffffb/.98 f9f5ff/.45',0,0,0,1);
L('wingShade','9376a3/0 a094c4/.17 927aa7/.66',0,0,0,1);
L('bangSilk','fffefa/0 fffdfa/.58 fffdf7 f5effa d9c9e7',.32,.22,.48,1);
R('partShade','856799/.83 a48cbe/.47 c8aecf/0');
const lEdge='M349 254 C319 201 279 197 236 224 C172 265 130 342 122 411 C116 475 84 523 37 483';
const lTurn=' C71 559 155 516 176 411 C204 332 310 374 360 286 Q361 264 349 254';
const rEdge='M337 263 C381 216 449 227 493 254 C540 288 580 345 596 422 C608 486 638 535 672 489';
const rTurn=' C636 569 561 514 544 404 C514 330 370 376 337 263';
const left=lEdge+lTurn+'Z',right=rEdge+rTurn+'Z';
mask('westWing',left);mask('eastWing',right);
const inner='M167 435 Q177 386 218 365 C270 339 314 347 347 305 C395 355 465 343 505 366 Q541 388 557 438';
let wings=blur(T('translate(0 9)',P(left+right,'#785782',.26)),12)+blur(T('translate(0 4)',P(left+right,'#856f9c',.35)),4)+blur(S(inner,'#775891',17,.19),12);
const flowL=[[344,251,306,182,221,206,171,300,5],[302,218,225,198,147,331,130,396,8],[320,235,220,205,164,356,137,417,10],[328,244,255,216,185,342,149,406,11],[330,253,260,242,228,326,178,371,13],[320,262,276,265,269,327,200,359,12],[333,277,290,311,272,330,213,359,9],[330,308,284,344,230,341,204,368,6],[181,356,149,418,150,480,101,504,6],[149,352,118,419,122,471,88,494,5],[171,426,151,501,89,551,38,484,4],[138,414,121,486,86,524,38,484,4],[144,455,111,528,62,513,38,485,4]];
const flowR=[[344,258,398,208,473,239,531,296,4],[382,248,477,211,563,329,585,397,7],[369,250,467,206,528,318,575,416,9],[371,257,445,242,500,315,554,388,15],[361,262,434,258,482,341,532,374,10],[358,275,407,311,459,342,515,360,11],[373,305,424,344,461,341,523,374,6],[497,319,574,390,557,466,607,495,8],[554,349,599,411,588,464,627,493,8],[551,424,574,509,641,550,672,490,5],[580,427,603,500,637,531,672,490,4],[592,465,616,521,658,518,672,490,4]];
const bevelL='M351 271 C306 338 252 318 202 351 C146 388 159 553 37 483 C99 584 180 448 227 391 Q357 360 351 271Z';
const bevelR='M343 269 C387 327 476 321 520 359 C578 399 573 570 672 489 C620 588 546 463 495 393 Q384 344 343 269Z';
let west=P(bevelL,'@wingShade',.86)+E(337,261,64,60,'@partShade',.4)+E(246,276,104,60,'@cloud',.67);
let east=P(bevelR,'@wingShade',.8)+E(344,262,67,64,'@partShade',.52)+E(455,276,96,66,'@cloud',.64);
west+=P('M320 237 C231 196 175 338 127 425 C159 388 240 203 320 237Z','@wingRim',.86)+P('M201 264 Q246 210 299 222 Q246 218 201 264 M277 260 C210 260 193 365 143 410 C218 334 225 269 277 260Z','@snow',.74);
east+=P('M375 249 C446 211 518 323 573 408 C566 360 469 196 375 249Z','@wingRim',.84)+P('M406 232 Q507 220 566 344 Q489 215 406 232 M390 260 C497 250 512 353 557 405 C501 351 476 266 390 260Z','@snow',.82);
west+=fur(flowL,24,.56,'#967ca4',.92);east+=fur(flowR,24,.57,'#957bad',.96);
wings+=P(right,'@wingR')+clip('eastWing',east)+S(right,'#89729e',1.42,.63)+P(left,'@wingL')+clip('westWing',west)+S(left,'#89729e',1.42,.66);
wings+=S(lEdge+rEdge,'#fff',.84,.63)+fur([flowL[0],flowL[9],flowR[0],flowR[8]],9,.52,'#9283a5',.64);
function lock(d,edge,guide,strength=.92){
 return blur(T('translate(1 4)',P(d,'@wingShade',.66*strength)),4)+P(d,'@bangSilk',strength)+S(edge,'#8f77a7',1.11,.51*strength)+fur(guide,16,.48*strength,'#a58aaa',.79);
}
wings+=lock('M160 329 C113 407 121 486 64 463 C100 507 150 448 185 339Z','M119 430 Q104 479 64 463 Q99 501 138 427',[[145,356,116,449,118,492,64,463,4]],.87);
wings+=lock('M531 303 C603 376 587 494 665 466 C620 516 589 417 529 346Z','M599 430 Q618 484 665 466 Q622 510 580 416',[[549,335,602,395,599,504,665,466,4]],.83);
// The short locks alternate directions and leave a gentle opening above the nose.
let fringe=lock('M305 244 C258 245 222 337 185 376 C256 346 267 297 312 276Z','M232 314 Q200 364 185 376 Q231 358 269 311',[[281,260,241,274,223,347,185,376,5],[270,298,234,330,210,360,185,376,4]],.89);
fringe+=lock('M394 240 C475 252 492 347 539 377 Q470 359 428 305Z','M491 317 Q510 359 539 377 Q481 359 450 327',[[420,255,482,285,481,330,539,377,5],[449,304,477,338,505,365,539,377,5]],.89);
fringe+=lock('M346 264 C392 247 409 334 460 370 C403 356 364 333 346 264Z','M398 298 Q419 341 460 370 Q405 356 379 329',[[367,267,400,274,405,328,460,370,6],[376,307,388,339,430,356,460,370,5]]);
fringe+=lock('M329 240 C294 243 295 321 236 363 C313 351 343 297 348 262Z','M289 300 Q276 339 236 363 Q305 349 328 306',[[323,255,286,284,306,317,236,363,7],[319,284,315,318,276,354,236,363,5]]);
fringe+=lock('M316 234 C360 248 348 313 284 361 C354 342 378 296 347 254Z','M335 302 Q317 338 284 361 Q353 342 356 293',[[332,243,367,275,320,339,284,361,6],[346,264,375,298,331,338,284,361,4]],.98);
fringe+=fur([[335,241,361,272,362,306,323,333,3],[363,244,346,262,374,292,387,310,5]],10,.42,'#9381ac',.67);
// Airy fringe: curved translucent locks separated by exposed forehead.
L('silkVeil','fffaf9/0 fffef8/.83 fffdf8/.96 fdfaff/.94 e4d6ef/.68',0,.07,0,1);
L('silkRim','8e71a4/0 a48ab6/.29 866aa0/.63',0,.2,0,1);
function wisp(start,a,b,tip,c,d,weight=1){
 const q=v=>v.join(' ');
 const path=`M${q(start)} C${q(a)} ${q(b)} ${q(tip)} C${q(c)} ${q(d)} ${q(start)}Z`;
 const guide=[...start,...a,...b,...tip,2.2];
 return blur(T('translate(1 5)',P(path,'@silkRim',.59*weight)),4)+P(path,'@silkVeil',.92*weight)+S(path,'@silkRim',1.05,.83*weight)+fur([guide],11,.46*weight,'#ac8eb7',.62);
}
let veil=wisp([344,270],[312,303],[324,349],[282,371],[324,361],[328,311],.79);
veil+=wisp([355,269],[393,272],[392,345],[438,366],[397,363],[375,309],.87);
veil+=wisp([348,267],[325,312],[337,367],[309,389],[349,374],[353,306],.97);
veil+=wisp([358,269],[388,308],[381,367],[411,380],[376,375],[373,311],.94);
veil+=wisp([354,270],[365,309],[339,356],[344,377],[361,362],[374,309],.96);
veil+=wisp([358,279],[366,316],[357,359],[375,390],[366,357],[387,303],.79);
veil+=P('M328 307 C311 344 318 360 296 377 C320 359 315 345 328 307 M357 323 Q355 358 331 383 Q357 362 357 323 M380 308 Q392 369 401 385 Q388 368 380 308','#b7a0c4',.61);
fringe+=G(veil,'id="airyFringe"');
crown+=G(wings,'id="sweptWings"')+G(fringe,'id="partedLocks"');
seed=sheetSeed;
// Anchor adjustments at the ear roots, chest centre, and ground plane.
// The smaller vignette reuses the ear and chest groups as well as the hair.
const around=(x,y,sx,sy,art)=>T(`translate(${x} ${y}) scale(${sx} ${sy}) translate(${-x} ${-y})`,art);
ears=around(364,330,.983,.933,ears);
tail=around(890,783,.943,.953,tail);
bib=around(364,592,.941,.932,bib);
feet=around(364,789,1.042,1.048,feet);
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
const draw=hair=>`<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="1920" height="1350" viewBox="0 0 1280 900" stroke-linecap="round" stroke-linejoin="round">
<title>Mera | Pearl-white blob form</title>
<desc>Front-facing seated creature with fox ears, violet irises, a feathered chest ruff and a plumed tail. Iris, paw and resting pose studies.</desc>
<defs>${defs}</defs>
${layer('background',bg)}${layer('ground-shadow',ground)}${layer('tail',tail)}${layer('haunches',hips)}${layer('ears',ears)}${layer('body',body)}${layer('chest-ruff',bib)}${layer('limbs',feet)}${layer('face',face)}${closedEyesLayer}${poutLayer}${layer('ahoge',hair)}${layer('layout',sheet)}</svg>\n`;
const svg=draw(crown);
writeFileSync(output,svg);
console.log('Mera SVG:', Buffer.byteLength(svg),'bytes');
