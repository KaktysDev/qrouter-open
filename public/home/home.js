(function(){
"use strict";
const $=(s,r)=>(r||document).querySelector(s), $$=(s,r)=>[...(r||document).querySelectorAll(s)];
const still=matchMedia('(prefers-reduced-motion:reduce)').matches, root=document.documentElement;
root.classList.add('js');
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x)), lerp=(a,b,t)=>a+(b-a)*t, ez=(x,a,b)=>clamp((x-a)/(b-a),0,1);
const smooth=t=>{t=clamp(t,0,1);return t*t*t*(t*(t*6-15)+10)};
const num=(n,d)=>n.toLocaleString('en-US',{minimumFractionDigits:d||0,maximumFractionDigits:d||0});
const NS='http://www.w3.org/2000/svg';
const el=(tag,attrs,parent)=>{const n=document.createElementNS(NS,tag);for(const k in attrs)n.setAttribute(k,attrs[k]);if(parent)parent.appendChild(n);return n};
/* The price view reads /api/qci. The values below are those of 23 Dec 2026 and show only until it answers. */
const MAKER={IonQ:['ionq.svg',2],IBM:['ibm.svg',1],Rigetti:['rigetti.svg',4],AQT:['aqt.svg',2],IQM:['iqm.png',1],QuEra:['quera.svg',3]};
const row=(p,d,v)=>[p==='IBM'?'IBM '+d.replace(/^ibm_/,'').replace(/^./,c=>c.toUpperCase()):p+' '+d,v,MAKER[p][0],MAKER[p][1],p+':'+d];
/* live figures per machine, keyed like the rows above; a figure nobody reported stays a dash */
const MACHINES={};
const waitText=s=>s<60?'<1 min':s<3600?Math.round(s/60)+' min':s<172800?Math.round(s/3600)+' h':Math.round(s/86400)+' days';
const queueText=m=>{if(!m)return'\u2014';if(m.state==='offline')return'Offline';const q=m.queue;if(!q)return m.state==='paused'?'Paused':'\u2014';if(typeof q.seconds==='number')return waitText(q.seconds);return q.jobs===0?'No queue':q.jobs.toLocaleString('en-US')+(q.atLeast?'+':'')+(q.jobs===1?' job':' jobs')};
const RATES=[row('IonQ','Forte-Enterprise-1',7000),row('IonQ','Forte-1',7000),row('IBM','ibm_fez',5760),row('IBM','ibm_kingston',5760),row('IBM','ibm_marrakesh',5760),row('AQT','IBEX-Q1',4800),row('IQM','Emerald',4000),row('IQM','Garnet',3000),row('QuEra','Aquila',2500)];
const LIVE={price:5317,level:null,real:false};  /* real: the prices have come from the feed */
const logo=f=>'/home/img/logos/'+f;

/* Everything the 3D stage and the page need to know about each other */
const X={view:'',cur:0,target:0,mx:.62,my:.4,vel:0,W:innerWidth,H:innerHeight,mode:0,win:0,scan:9,shot:-1,flash:0,port:null,sel:0,qp:0,ap:0,covered:false,gl:null};
const WIN=[0,2,3], NAMES=['the simulator','computer A','computer B','computer C','computer D'];

/* ── One clock for the whole page ── */
const mods=[], boxes=[];
const io=new IntersectionObserver(es=>es.forEach(e=>{const m=mods.find(q=>q.node===e.target);if(m){m.on=e.isIntersecting;kick()}}),{rootMargin:'8% 0px'});
function every(node,fn){const m={node,fn,on:false};mods.push(m);io.observe(node);return m}
function box(node){const b={node,top:0,h:1};boxes.push(b);return b}
const hooks=[];
function measure(){
  X.W=root.clientWidth;X.H=innerHeight;const y0=scrollY;
  boxes.forEach(b=>{const r=b.node.getBoundingClientRect();b.top=r.top+y0;b.h=r.height});
  const cards=document.querySelector('.doors').getBoundingClientRect();if(cards.height)X.cards=cards.top+y0;
  hooks.forEach(f=>f());kick();
}
let raf=0,last=0,y=scrollY,py=scrollY;
function frame(now){
  raf=0;if(document.hidden)return;
  const t=now/1000,dt=still?0:Math.min(.05,last?t-last:.016);last=t;
  y=scrollY;const v=dt?(y-py)/dt:0;py=y;X.vel+=(clamp(v,-6000,6000)-X.vel)*(still?1:1-Math.exp(-dt*9));
  story(dt);
  for(const m of mods)if(m.on)m.fn(t,dt);
  if(X.gl&&!X.covered)X.gl.render(t,dt);
  if(!still)kick();
}
function kick(){if(!raf)raf=requestAnimationFrame(frame)}
addEventListener('scroll',kick,{passive:true});
document.addEventListener('visibilitychange',()=>{last=0;kick()});
addEventListener('pointermove',e=>{X.mx=e.clientX/X.W;X.my=e.clientY/X.H},{passive:true});

/* ── Views ── */
const views=(window.QR_SITE||{}).views||['router','qci','agency'], mark=$('.tabs .mark');
function place(){const a=$('.tabs a[aria-current]');if(a){mark.style.width=(a.offsetWidth-28)+'px';mark.style.transform=`translateX(${a.offsetLeft+14}px)`}}
const stages={router:box($('#descent')),qci:box($('#qstage')),agency:box($('#astage'))};
function show(name){
  X.view=name;root.dataset.view=name;$$('.view').forEach(m=>{m.hidden=m.id!=='view-'+name});
  $$('.tabs a').forEach(a=>a.getAttribute('href')==='#'+name?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));
  place();measure();if(X.gl)X.gl.enter(name);kick();
}
function go(name){
  if(!views.includes(name))name=views[0];
  if(name===X.view){scrollTo({top:0,behavior:still?'auto':'smooth'});return}
  const first=!X.view;scrollTo(0,0);show(name);
  if(!first&&!still){const m=$('#view-'+name),g=$('#gl');[m,g].forEach(n=>n.animate&&n.animate([{opacity:0},{opacity:1}],{duration:700,easing:'ease'}))}
}
document.addEventListener('click',e=>{
  const a=e.target.closest('a[href^="#"]');if(!a||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button)return;
  e.preventDefault();
  const heading=()=>$('#view-'+X.view+' h1');
  if(a.classList.contains('skip')){heading().focus();return}
  const name=a.getAttribute('href').slice(1),was=X.view;go(name);
  try{history[X.view===was?'replaceState':'pushState'](null,'','#'+name)}catch(_){}
  if(X.view!==was&&a.closest('.view'))heading().focus({preventScroll:true});
});
addEventListener('hashchange',()=>go(location.hash.slice(1)));

/* ── Things rise into place as they arrive ── */
const seen=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){const n=e.target,sib=$$(':scope > [data-reveal]',n.parentNode);n.style.transitionDelay=Math.max(0,sib.indexOf(n))*90+'ms';n.classList.add('shown');seen.unobserve(n);setTimeout(()=>n.style.transitionDelay='',1400)}}),{threshold:.12});
$$('[data-reveal]').forEach(n=>seen.observe(n));

/* ── Copy ── */
$$('[data-copy]').forEach(b=>b.addEventListener('click',async()=>{
  const out=b.lastElementChild,text=b.dataset.copy;let ok=true;
  try{await navigator.clipboard.writeText(text)}catch(_){ok=false}
  out.textContent=ok?'Copied':'Select';setTimeout(()=>out.textContent='Copy',1600);
}));
function press(rootEl,fn){const bs=$$('button[aria-pressed]',rootEl);bs.forEach((b,i)=>b.addEventListener('click',()=>{bs.forEach(x=>x.setAttribute('aria-pressed',x===b));fn(i)}))}

/* ── The footer wordmark follows the cursor, as before ── */
$$('.word').forEach(n=>{const b=box(n);let lx=.3,ly=.3;every(n,(t,dt)=>{const x=X.mx*X.W+Math.sin(t*.7)*60,yy=X.my*X.H+Math.cos(t*.9)*40;lx+=(x-lx)*(1-Math.exp(-dt*5));ly+=(yy-ly)*(1-Math.exp(-dt*5));if(still)return;
  n.style.setProperty('--mx',(lx-n.offsetLeft).toFixed(0)+'px');n.style.setProperty('--my',(ly-(b.top-y)).toFixed(0)+'px')})});

/* ═════════ Router story ═════════ */
const stepB=['s1','s2','s3','s4'].map(i=>box($('#'+i)));
const prog=b=>clamp((y-b.top)/Math.max(1,b.h-X.H),0,1);
function depth(){
  if(y<=0||!stepB[0].h)return 0;let end=0;
  for(let i=0;i<4;i++){const b=stepB[i];if(y<b.top)return i+smooth(((y-end)/(b.top-end)-.06)/.9);end=b.top+b.h-X.H;if(y<=end)return i+1}
  return 4;
}
const qxB=box($('#qx')), asB=$$('#asteps .step').map(box);
let stepNow=-2,clip='';
function story(dt){
  const s=stages[X.view];X.covered=!s||y>=s.top+s.h-2;
  /* the 3D scene and its labels end where their story ends */
  const vis=s&&s.h>1?clamp(s.top+s.h-y,0,X.H):X.H,inn=X.view==='qci'&&s?ez((y+X.H-s.top)/X.H,.15,.85):1,o=Math.min(vis>=X.H?1:ez(vis/X.H,.75,1),inn),cl=o>=1?'':o.toFixed(3);
  if(cl!==clip){clip=cl;$('#gl').style.opacity=cl;$$('.over').forEach(o=>o.style.opacity=cl)}
  if(X.view==='router'){
    X.target=depth();X.cur+=(X.target-X.cur)*(still||!dt?1:1-Math.exp(-dt*6));
    if(X.gl&&!still&&X.W>860){
      const top=$('#top .wrap'),o=1-ez(y/X.H,.08,.4);top.style.opacity=o;top.style.visibility=o?'':'hidden';
      $('#s3 .in').style.opacity=ez(1-Math.abs(X.cur-3),.55,.9)}
    const now=X.target<.4?-1:Math.round(clamp(X.target,1,4))-1;
    if(now!==stepNow){
      if(now===1)scan();if(now===2)countPrice();
      if(now===3){X.shot=still?3:0;if(!flipped){flipped=true;setTimeout(flip,still?0:350)}}else if(now<3)X.shot=-1;
      stepNow=now}
    X.scan+=dt;if(still)X.scan=9;
    if(X.shot>=0)X.shot+=dt;X.flash*=Math.exp(-dt*2.2);
  }
  if(X.view==='qci')X.qp=clamp((y-qxB.top+X.H)/X.H,0,1);
  if(X.view==='agency'){let a=0;asB.forEach(b=>{a+=smooth((y-b.top+X.H*.8)/(X.H*.7))});X.ap=a}
}

/* 1. The program flies into the top of the refrigerator */
(function(){
  const card=$('#card'),slot=$('.slot'),pin=$('#s1 .pin');let cx=0,cy=0,sent=false;
  hooks.push(()=>{const a=slot.getBoundingClientRect(),b=pin.getBoundingClientRect();cx=a.left-b.left+a.width/2;cy=a.top-b.top+a.height/2});
  every(slot,(t)=>{
    const p=still?0:prog(stepB[0]),f=smooth((p-.16)/.6),P=X.port||[X.W*.72,X.H*.2];
    const x=lerp(0,P[0]-cx,f),yy=lerp(0,P[1]-cy,f*f)-Math.sin(f*Math.PI)*X.H*.12,tilt=still?0:(1-f);
    const rx=((X.my-.5)*-14)*tilt+f*64,ry=((X.mx-.5)*18)*tilt+f*200;
    card.style.transform=`translate3d(${x}px,${yy+Math.sin(t*1.3)*6*tilt}px,0) scale(${lerp(1,.05,f)}) rotateX(${rx}deg) rotateY(${ry}deg) rotate(${-3+f*20}deg)`;
    card.style.visibility=f>.985?'hidden':'';
    if(f>.97&&!sent){sent=true;X.flash=1}if(f<.5)sent=false;
  });
})();

/* 2. Choose what matters, watch the winner change */
const tags=$$('.tag').map(n=>({n,i:+n.dataset.m}));
let said='';
function scan(){X.scan=still?9:0;X.win=WIN[X.mode];said='';if(still)say();kick()}
function say(){const w=X.scan>1.35,s=w?`${['Cheapest','Fastest','Best quality'][X.mode]}: ${NAMES[X.win]} wins.`:'Looking at five computers.';if(s!==said)$('#winsay').textContent=said=s}
press($('#modes'),i=>{X.mode=i;scan()});scan();X.scan=9;
every($('#descent'),()=>{say();const w=X.scan>1.35,sh=Math.abs(X.cur-2)<.5;$('.tags').style.visibility=sh?'':'hidden';
  tags.forEach(g=>{const on=w&&g.i===X.win;if(g.on!==on){g.on=on;g.n.classList.toggle('win',on)}const h=!w&&Math.floor(X.scan/.27)===g.i;if(g.h!==h){g.h=h;g.n.classList.toggle('hot',h)}})});

/* 3. The price tag swings in, counts up, stops */
let priceT=9;function countPrice(){priceT=still?9:0}
(function(){
  const rig=$('#tagrig'),out=$('#price');let a=.12,v=0,shown='';
  every(rig,(t,dt)=>{
    if(!still){v+=(-7*Math.sin(a)-.9*v+clamp(X.vel,-3000,3000)*.0009+(X.mx-.5)*.3+Math.sin(t*.8)*.07)*dt;a=clamp(a+v*dt,-.35,.35);rig.style.transform=`rotate(${a*57.3}deg)`}
    const was=priceT;priceT+=dt;const k=clamp(priceT/1.7,0,1),n=.015*(1-Math.pow(1-k,3)),s='$'+(k<1?n.toFixed(3):'0.015');if(s!==shown)out.textContent=shown=s;
    if(was<1.7&&priceT>=1.7)v+=.7;
  });
})();

/* 4. Two coins that always agree */
let flipped=false,flip;
(function(){
  const host=$('#coins');
  const coins=[0,1].map(()=>{const c=document.createElement('div'),f=document.createElement('div');c.className='coin';f.className='flip';c.append(f);
    for(let i=0;i<9;i++){const l=document.createElement('i');l.style.transform=`translateZ(${(i-4)*1.5}px)`;f.append(l)}
    ['0','1'].forEach((q,k)=>{const l=document.createElement('b');l.textContent=q;l.style.transform=`rotateX(${k*180}deg) translateZ(7.4px)`;f.append(l)});host.append(c);return{c,f,r:0}});
  flip=()=>{
    const face=Math.random()<.5?0:180;
    coins.forEach(o=>{const from=o.r,to=Math.ceil(from/360)*360+1440+face;o.r=to;o.f.style.transform=`rotateX(${to}deg)`;
      if(!still)o.f.animate([{transform:`translateY(0) rotateX(${from}deg)`,easing:'cubic-bezier(.2,.7,.5,1)'},{transform:`translateY(-34%) rotateX(${lerp(from,to,.62)}deg)`,offset:.45,easing:'cubic-bezier(.4,0,.6,1)'},{transform:`translateY(0) rotateX(${to}deg)`}],{duration:1500})});
  };
  $('#flip').addEventListener('click',()=>flip());
  every(host,(t)=>{coins.forEach((o,i)=>{o.c.style.transform=still?'rotateY(-18deg) rotateX(8deg)':`rotateY(${-18+(X.mx-.5)*46}deg) rotateX(${8-(X.my-.5)*28}deg) translateY(${Math.sin(t*1.2+i)*4}px)`})});
})();

/* ── Photos drift inside their frames ── */
$$('#twin, [data-ph]').forEach(h=>{const im=$$('img',h),b=box(h);every(h,()=>{if(still)return;const k=clamp((y+X.H-b.top)/(X.H+b.h),0,1)-.5;
  im.forEach((m,i)=>m.style.transform=`translate3d(${(X.mx-.5)*(i%2?-10:10)}px,${k*-6}%,0) scale(1.12)`)})});

/* ═════════ QCI ═════════ */
const qtags=[];
(function(){
  const list=$('#qls'),host=$('#qtags');let bs=[],hold=null;
  const make=(cls,inner)=>{const d=document.createElement('div');d.className=cls;d.innerHTML=inner;return d};
  function pick(i){X.sel=i;bs.forEach((b,k)=>b.setAttribute('aria-pressed',k===i));qtags.forEach((q,k)=>k<RATES.length&&q.classList.toggle('sel',k===i));kick()}
  function build(){
    list.textContent='';host.textContent='';qtags.length=0;list.append(head());
    /* names come from the feed, so they go in as text, never as markup */
    bs=RATES.map(([n,v,f],i)=>{const b=document.createElement('button');b.type='button';
      b.innerHTML=`<span class="plate"><img src="${logo(f)}" alt=""></span><span class="nm"></span><span class="mx"><span class="qb"></span><span class="ac"></span><span class="qu"></span></span><span class="pr"></span>`;b.querySelector('.nm').textContent=n;b.querySelector('.pr').textContent=LIVE.real?'$'+num(v):'\u2014';
      list.append(b);b.addEventListener('click',()=>{hold=y;pick(i)});return b});
    fill();
    RATES.forEach(([n,v,f])=>{const d=make('qtag',`<div><span class="plate"><img src="${logo(f)}" alt=""></span><b></b></div>`);d.querySelector('img').alt=n;d.querySelector('b').textContent=LIVE.real?'$'+num(v):'';host.append(d);qtags.push(d)});
    const avg=make('qtag ix','<div><b></b></div>');avg.querySelector('b').textContent=LIVE.real?'Average $'+num(LIVE.price):'';host.append(avg);qtags.push(avg);
    pick(0);
  }
  function head(){const h=make('qhead','<span></span><span>Machine</span><span class="mx"><span>Qubits</span><span>Accuracy</span><span>Queue</span></span><span class="pr">Per hour</span>');h.setAttribute('aria-hidden','true');return h}
  function fill(){bs.forEach((b,i)=>{const [n,v,,,key]=RATES[i],m=MACHINES[key]||null,set=(sel,text)=>{const e=b.querySelector(sel);e.textContent=text;e.classList.toggle('na',text==='\u2014')};
    const qb=m&&m.qubits?String(m.qubits):'\u2014',ac=m&&m.accuracy?(m.accuracy*100).toFixed(1)+'%':'\u2014',qu=queueText(m);
    set('.qb',qb);set('.ac',ac);set('.qu',qu);
    /* a paused machine still takes jobs, so its queue stays and the name says it is paused */
    const nm=b.querySelector('.nm'),paused=!!m&&m.state==='paused',tag=nm.querySelector('i');if(paused&&!tag){const t=document.createElement('i');t.textContent='paused';nm.append(t)}else if(!paused&&tag)tag.remove();b.querySelector('.qu').classList.toggle('off',qu==='Offline'||qu==='Paused'||qu==='No queue');
    b.setAttribute('aria-label',[n,qb!=='\u2014'&&qb+' qubits',ac!=='\u2014'&&ac+' accuracy',qu!=='\u2014'&&'queue '+qu,paused&&qu!=='Paused'&&'paused',LIVE.real&&'$'+num(v)+' per hour'].filter(Boolean).join(', '))})}
  X.fill=fill;
  X.pick=i=>{hold=y;pick(i)};
  X.relist=build;
  every($('#qx .pin'),()=>{
    const n=RATES.length,p=prog(qxB);if(hold!==null&&Math.abs(y-hold)>X.H*.25)hold=null;
    if(hold===null&&!still){const i=clamp(Math.floor(p*(n+.2)),0,n-1);if(i!==X.sel)pick(i)}});
  build();
})();

/* The index since it started: every recorded day, nothing drawn that was not recorded */
(function(){
  const s=$('#flatsvg'),b=box(s);let pts=[],len=1,line=null,dot=null,end=null,W=0,t0=performance.now();
  X.countQ=()=>{t0=performance.now();W=0;draw()};
  const month=(t,opt)=>new Date(t*1000).toLocaleDateString('en-US',{month:opt||'short',timeZone:'UTC'});
  function draw(){
    const w=s.clientWidth,h=s.clientHeight;if(!w||w===W||pts.length<2)return;W=w;s.textContent='';s.setAttribute('viewBox',`0 0 ${w} ${h}`);
    const t0=pts[0].time,t1=pts[pts.length-1].time,vs=pts.map(p=>p.level),lo=Math.min(...vs,1000),hi=Math.max(...vs,1000),pad=(hi-lo||1)*.14;
    const L=8,R=w-78,top=12,base=h-34,px=t=>L+(R-L)*(t-t0)/(t1-t0||1),py=v=>base-(base-top)*(v-lo+pad)/(hi-lo+2*pad);
    el('path',{d:`M${L} ${base}H${R}`,stroke:'rgba(255,255,255,.14)'},s);
    el('path',{d:`M${L} ${py(1000)}H${R}`,stroke:'rgba(255,255,255,.22)','stroke-dasharray':'2 8'},s);
    el('text',{x:w-4,y:py(1000)+5,'text-anchor':'end'},s).textContent='1,000';
    const d=new Date(t0*1000),m=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,1));
    for(;m/1000<=t1;m.setUTCMonth(m.getUTCMonth()+1))el('text',{x:px(m/1000),y:base+26,'text-anchor':'middle'},s).textContent=month(m/1000);
    line=el('path',{d:pts.map((p,i)=>(i?'L':'M')+px(p.time).toFixed(1)+' '+py(p.level).toFixed(1)).join(''),fill:'none',stroke:'#42e59e','stroke-width':3,'stroke-linejoin':'round','stroke-linecap':'round'},s);
    len=line.getTotalLength();line.setAttribute('stroke-dasharray',len);line.setAttribute('stroke-dashoffset',still?0:len);
    const last=pts[pts.length-1];
    dot=el('circle',{r:7,cx:px(last.time),cy:py(last.level),fill:'#f5f5f7'},s);
    end=el('text',{x:w-4,y:py(last.level)+(Math.abs(py(last.level)-py(1000))<22?24:5),'text-anchor':'end',class:'now'},s);end.textContent=num(last.level,1);
  }
  X.chart=series=>{
    pts=series.filter(p=>typeof p.level==='number'&&isFinite(p.level));s.style.display=pts.length<2?'none':'';if(pts.length<2)return;
    $('#flathead').textContent='The index since '+month(pts[0].time,'long')+'.';
    s.setAttribute('aria-label',`The index level from ${num(pts[0].level)} when it started to ${num(pts[pts.length-1].level,1)} now.`);
    t0=performance.now();W=0;measure();
  };
  hooks.push(()=>{W=0;draw()});
  every(s,()=>{if(!line)return;const k=still?1:Math.min(smooth((y+X.H-b.top)/(X.H*.45)),1-Math.pow(1-clamp((performance.now()-t0)/1600,0,1),3));line.setAttribute('stroke-dashoffset',len*(1-k));
    const p=line.getPointAtLength(len*k);dot.setAttribute('cx',p.x);dot.setAttribute('cy',p.y);end.style.opacity=k>.98?1:0});
})();

/* ── Today's numbers, from the public feed ── */
(function(){
  const apply=d=>{
    if(!d||!d.hasData||!d.latest)return;
    const price=Number(d.latest.usdPerQpuHour),before=JSON.stringify([LIVE.price,RATES,LIVE.real]);
    const rows=(Array.isArray(d.basket)?d.basket:[]).filter(m=>MAKER[m.provider]&&Number(m.usdPerHour)>0&&typeof m.device==='string').slice(0,14).map(m=>row(m.provider,m.device,Number(m.usdPerHour)));
    if(price>0)LIVE.price=price;
    if(rows.length){RATES.splice(0,RATES.length,...rows);LIVE.real=true}
    if(JSON.stringify([LIVE.price,RATES,LIVE.real])!==before){X.relist();if(X.rebuild)X.rebuild()}
    const day=new Date(d.latest.ts).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
    const stamp=(d.latest.status==='final'?'':'Provisional \u00b7 ')+day;
    const series=Array.isArray(d.series)?d.series:[];
    const level=Number(d.latest.level);
    if(level>0)LIVE.level=level;
    $('#flatnote').textContent=stamp;
    X.chart(series);
  };
  const failed=()=>{
    if(LIVE.level!==null)return;
    $('#flathead').textContent='The index.';$('#flatsvg').style.display='none';
    $('#flatnote').textContent='The latest figures could not be loaded.';
  };
  fetch('/api/qci').then(r=>r.ok?r.json():null).then(d=>{apply(d);failed()}).catch(failed);
  /* qubits, accuracy and queues: asked for separately so a slow maker never holds up the page */
  fetch('/api/qci/machines').then(r=>r.ok?r.json():null).then(d=>{
    (d&&Array.isArray(d.machines)?d.machines:[]).forEach(m=>{MACHINES[m.provider+':'+m.device]=m});X.fill()}).catch(()=>{});
})();

/* ── Contact the team ── */
(function(){
  const d=$('#contact'),f=$('#form'),out=$('#formmsg'),send=$('.btn',f);
  $$('[data-contact]').forEach(b=>b.addEventListener('click',()=>{out.textContent='';if(d.showModal)d.showModal();else d.setAttribute('open','')}));
  const shut=()=>d.close?d.close():d.removeAttribute('open');
  $('#close').addEventListener('click',shut);
  let onBack=false;d.addEventListener('pointerdown',e=>{onBack=e.target===d});d.addEventListener('click',e=>{if(onBack&&e.target===d)shut()});
  f.addEventListener('submit',async e=>{
    e.preventDefault();const v=n=>f.elements[n].value.trim();
    const message=['Agency pilot request',v('company')&&'Company: '+v('company'),v('fn')||'(no details given)'].filter(Boolean).join('\n').slice(0,2000);
    send.disabled=true;out.textContent='Sending';
    try{const r=await fetch('/api/contact',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:v('name'),email:v('email'),phone:v('phone'),message})});
      const res=await r.json().catch(()=>({}));if(r.ok){f.reset();out.textContent='Sent. We will be in touch.'}else out.textContent=res.error||'That did not send. Please try again.'}
    catch(_){out.textContent='That did not send. Check your connection and try again.'}
    send.disabled=false;
  });
})();
(function(){const hd=$('header'),on=()=>hd.classList.toggle('on',scrollY>8);addEventListener('scroll',on,{passive:true});on()})();

/* ═════════════ The stage: one renderer, three sets ═════════════ */
(function(){
  const T=window.THREE,canvas=$('#gl');let R;
  const plain=()=>{root.classList.add('nogl')};
  if(!T)return plain();
    try{R=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'high-performance'})}catch(_){return plain()}
  R.outputEncoding=T.sRGBEncoding;R.toneMapping=T.ACESFilmicToneMapping;R.toneMappingExposure=.7;R.setClearColor(0x000000,0);
  const col=h=>new T.Color(h).convertSRGBToLinear(),V=(x,y,z)=>new T.Vector3(x,y,z),PI=Math.PI;
  const scene=new T.Scene();scene.fog=new T.Fog(0x000000,10,30);
  const cam=new T.PerspectiveCamera(30,1,.1,140);
  const gR=new T.Group(),gQ=new T.Group(),gA=new T.Group();gQ.position.x=60;gA.position.x=-60;scene.add(gR,gQ,gA);

  /* A dark studio with softboxes for the metal to reflect */
  (function(){
    const e=new T.Scene();e.add(new T.Mesh(new T.BoxGeometry(40,40,40),new T.MeshBasicMaterial({color:new T.Color(.016,.026,.044),side:T.BackSide})));
    const b=(x,y,z,w,h,r,g,bl,i)=>{const m=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({color:new T.Color(r*i,g*i,bl*i),side:T.DoubleSide}));m.position.set(x,y,z);m.lookAt(0,0,0);e.add(m)};
    b(-14,3,9,5,22,1,.86,.68,9);b(15,2,5,2.4,24,.62,.84,1,13);b(4,5,-16,9,8,.6,.84,1,5);b(-15,1,-9,1.4,22,.6,.85,1,11);
    b(0,17,0,14,14,.75,.86,1,2.4);b(0,-17,3,12,12,1,.6,.38,1.1);b(14,2,-12,2,16,1,.88,.7,8);b(2,0,17,1.2,20,1,.95,.88,4.5);b(-6,-4,16,.7,9,1,.8,.5,6);
    const p=new T.PMREMGenerator(R);scene.environment=p.fromScene(e,.022).texture;p.dispose();
  })();
  const key=new T.DirectionalLight(0xffe6c4,.62);key.position.set(-6,8,9);const rim=new T.DirectionalLight(0xdbe6e0,.8);rim.position.set(7,2,-9);scene.add(key,rim);
  const torch=new T.PointLight(0xffd79a,.34,13,2),pulseL=new T.PointLight(0xffc870,0,6,2);scene.add(torch,pulseL);

  /* Materials */
  const metal=(c,r,x)=>new T.MeshStandardMaterial(Object.assign({color:col(c),metalness:1,roughness:r,envMapIntensity:.74},x));
  let sd=7;const rnd=()=>(sd=(sd*16807)%2147483647)/2147483647;
  function capTex(seed){
    const S=1024,mk=()=>{const c=document.createElement('canvas');c.width=c.height=S;return c},a=mk(),b=mk(),A=a.getContext('2d'),B=b.getContext('2d');sd=seed;
    A.fillStyle='#fff';A.fillRect(0,0,S,S);B.fillStyle='#ddd';B.fillRect(0,0,S,S);
    for(let r=2;r<S/2;r+=1.5){const v=Math.floor(190+rnd()*60),w=Math.floor(222+rnd()*33);B.strokeStyle=`rgb(${v},${v},${v})`;A.strokeStyle=`rgb(${w},${w},${w})`;[A,B].forEach(x=>{x.lineWidth=1.6;x.beginPath();x.arc(S/2,S/2,r,0,7);x.stroke()})}
    const hole=(r,an,q)=>{const x=S/2+Math.cos(an)*r,y=S/2+Math.sin(an)*r;A.fillStyle='#fff8e8';A.beginPath();A.arc(x,y,q+2.4,0,7);A.fill();A.fillStyle='#07090d';A.beginPath();A.arc(x,y,q,0,7);A.fill()};
    [[440,40,7],[410,72,3],[340,36,5],[300,60,3],[235,24,8],[150,16,5]].forEach(([r,n,q])=>{for(let i=0;i<n;i++)hole(r,i/n*PI*2+seed*.01,q)});
    const m=new T.CanvasTexture(a),n=new T.CanvasTexture(b);m.encoding=T.sRGBEncoding;[m,n].forEach(t=>t.anisotropy=8);return[m,n];
  }
  const gold='#e6b05a',copper='#d67c52',steel='#8f9aa6';
  const M={gold:metal(gold,.23),copper:metal(copper,.27),steel:metal(steel,.27),dark:metal('#33414f',.4),coax:metal('#cbbfa6',.32),black:metal('#0d141f',.2),
    blue:new T.MeshStandardMaterial({color:col('#1d4f8f'),metalness:.25,roughness:.38}),braid:metal('#e09468',.42)};

  /* Merge by hand so thousands of parts cost a handful of draw calls */
  const bins={};
  const put=(mat,geo,x,y,z,ry)=>{if(ry)geo.rotateY(ry);if(x||y||z)geo.translate(x||0,y||0,z||0);(bins[mat]=bins[mat]||[]).push(geo)};
  function flush(into){for(const k in bins){
    let nv=0,ni=0;bins[k].forEach(g=>{nv+=g.attributes.position.count;ni+=g.index.count});
    const p=new Float32Array(nv*3),n=new Float32Array(nv*3),ix=new Uint32Array(ni);let a=0,b=0;
    bins[k].forEach(g=>{p.set(g.attributes.position.array,a*3);n.set(g.attributes.normal.array,a*3);const q=g.index.array;for(let i=0;i<q.length;i++)ix[b+i]=q[i]+a;a+=g.attributes.position.count;b+=q.length;g.dispose()});
    const G=new T.BufferGeometry();G.setAttribute('position',new T.BufferAttribute(p,3));G.setAttribute('normal',new T.BufferAttribute(n,3));G.setIndex(new T.BufferAttribute(ix,1));
    into.add(new T.Mesh(G,M[k]));delete bins[k]}}
  const cyl=(r,h,s)=>new T.CylinderGeometry(r,r,h,s||24,1),torus=(r,t,s)=>new T.TorusGeometry(r,t,8,s||96).rotateX(PI/2);
  const curve=pts=>new T.CatmullRomCurve3(pts,false,'centripetal'),tube=(pts,r,n,s)=>new T.TubeGeometry(curve(pts),n,r,s||5,false);
  const lathe=(p,s)=>new T.LatheGeometry(p.map(q=>new T.Vector2(q[0],q[1])),s||48);
  const polar=(r,a,y)=>V(Math.cos(a)*r,y,Math.sin(a)*r);
  const bolts=[],bolt=(x,y,z,s)=>bolts.push([x,y,z,s||1]);
  /* six strands wound round a sagging line */
  function braid(a,b,sag,r){const n=26;for(let s=0;s<6;s++){const pts=[];for(let i=0;i<=n;i++){const t=i/n,q=s/6*PI*2+t*18,m=Math.sin(t*PI)*sag,e=.55+.45*Math.sin(t*PI);pts.push(V(lerp(a.x,b.x,t)+(a.x+b.x)*.5*m+Math.cos(q)*r*e,lerp(a.y,b.y,t),lerp(a.z,b.z,t)+(a.z+b.z)*.5*m+Math.sin(q)*r*e))}put('braid',tube(pts,r*.42,52,4))}
    [a,b].forEach((p,i)=>put('copper',new T.BoxGeometry(.2,.13,.2),p.x,p.y+(i?.03:-.03),p.z))}
  function can(x,y,z,r,h,mat){const p=[[0,-h/2],[r*.7,-h/2],[r*.94,-h/2+r*.14],[r,-h/2+r*.4]];for(let i=0;i<7;i++){const q=-h/2+r*.5+i/7*(h-r);p.push([r,q],[r*1.05,q+.012],[r*1.05,q+.05],[r,q+.062])}p.push([r,h/2-r*.4],[r*.94,h/2-r*.14],[r*.7,h/2],[0,h/2]);put(mat,lathe(p,40),x,y,z);put('gold',cyl(r*.2,.14,16),x,y+h/2+.05,z)}

  /* Plates */
  const PL=[{y:0,r:3,t:'300 K',m:steel},{y:-2.35,r:2.75,t:'50 K',m:gold},{y:-4.6,r:2.45,t:'4 K',m:gold},{y:-6.6,r:2.15,t:'0.8 K',m:gold},{y:-8.45,r:1.9,t:'0.1 K',m:gold},{y:-10.2,r:1.7,t:'0.01 K',m:copper}];
  const TH=.2,edges=[],caps=[capTex(7),capTex(31)],rings=[];
  PL.forEach((p,i)=>{
    const tx=caps[i%2],cap=metal(p.m,.95,{map:tx[0],roughnessMap:tx[1]}),side=metal(p.m,.28);edges.push([side,p.t]);
    const m=new T.Mesh(new T.CylinderGeometry(p.r,p.r,TH,128,1),[side,cap,cap]);m.position.y=p.y;m.rotation.y=i*.4;gR.add(m);
    if(i)for(const s of[1,-1])put(i===5?'copper':'gold',torus(p.r-.012,.022,128),0,p.y+s*TH/2,0);
    const nb=i?30:44;for(let b=0;b<nb;b++){const q=polar(p.r-.12,b/nb*PI*2,p.y+TH/2);bolt(q.x,q.y,q.z);bolt(q.x,p.y-TH/2-.05,q.z,.8)}
    if(i)for(let b=0;b<16;b++){const q=polar(p.r*.46,b/16*PI*2,p.y+TH/2);bolt(q.x,q.y,q.z,.8)}
  });
  /* Top works: flange, motor heads, hoses, the glowing port the program enters */
  put('steel',cyl(3.3,.5,96),0,.36,0);put('steel',torus(3.3,.05,128),0,.6,0);for(let i=0;i<36;i++){const q=polar(3.05,i/36*PI*2,.61);bolt(q.x,q.y,q.z,1.7)}
  [[-1.25,-.7,.44,1.5],[.5,-1.45,.34,1.1]].forEach(([x,z,r,h])=>{put('steel',cyl(r*1.35,.14,48),x,.68,z);put('dark',cyl(r,h,48),x,.7+h/2,z);for(let i=0;i<9;i++)put('copper',cyl(r*1.16,.035,48),x,.9+i*h*.085,z);put('steel',cyl(r*.7,.3,32),x,.85+h,z);
    for(let i=0;i<8;i++){const a=i/8*PI*2;bolt(x+Math.cos(a)*r*1.2,.75,z+Math.sin(a)*r*1.2,1)}
    const hp=[V(x,1+h,z),V(x+.1,1.6+h,z),V(x-.5,2.4+h,z-.5),V(x-1.6,3.2+h,z-.9),V(x-2,6+h,z-1)];put('steel',tube(hp,.13,60,12));const hc=curve(hp);for(let i=0;i<46;i++){const p=hc.getPointAt(i/60);put('dark',new T.TorusGeometry(.142,.02,5,14).rotateX(PI/2),p.x,p.y,p.z)}});
  for(let i=0;i<3;i++){const q=polar(2.62,i/3*PI*2+2.7,0);put('steel',cyl(.1,9,20),q.x,5,q.z);put('gold',cyl(.2,.24,20),q.x,.74,q.z)}
  for(let i=0;i<5;i++){const q=polar(1.9,i*.42+3.6,0);put('gold',cyl(.17,.12,24),q.x,.68,q.z);put('steel',cyl(.12,.3,20),q.x,.8,q.z)}
  for(let i=0;i<14;i++){const a=i*.115+1.7,q=polar(2.3,a,.66),b=polar(2.7+i%3*.2,a+.1,1.9),c=polar(4.4,a+.35,3.4+i%4*.2),e=polar(6,a+.4,8);put(i%3?'blue':'coax',tube([q,V(q.x,1.15,q.z),b,c,e],.026,46,6));put('gold',cyl(.05,.24,8),q.x,.7,q.z)}
  const PORT=V(1.12,1.02,1.12);put('gold',cyl(.62,.12,64),PORT.x,.68,PORT.z);put('steel',lathe([[.36,.7],[.44,.7],[.44,.92],[.56,.95],[.56,1.03],[.36,1.03],[.36,.7]],64),PORT.x,0,PORT.z);for(let i=0;i<12;i++){const a=i/12*PI*2;bolt(PORT.x+Math.cos(a)*.52,.74,PORT.z+Math.sin(a)*.52,1)}
  const portM=new T.MeshBasicMaterial({color:0,toneMapped:false});{const g=new T.Mesh(torus(.37,.028,64),portM);g.position.set(PORT.x,1.04,PORT.z);gR.add(g);const d=new T.Mesh(new T.CircleGeometry(.35,40).rotateX(-PI/2),portM);d.position.set(PORT.x,.8,PORT.z);gR.add(d)}

  /* Rods, coax looms, connector blocks, copper braids, gas lines, ribbon cable */
  for(let g=0;g<5;g++){
    const a=PL[g],b=PL[g+1],y0=a.y-TH/2,y1=b.y+TH/2,h=y0-y1,rr=b.r*.9;
    for(let i=0;i<6;i++){const q=polar(rr,i/6*PI*2+.26,0);put(g<2?'steel':'gold',cyl(.052,h,14),q.x,(y0+y1)/2,q.z);[y0-.09,y1+.09].forEach(y=>{put('gold',cyl(.095,.18,14),q.x,y,q.z);put('steel',cyl(.11,.05,6),q.x,y+(y>(y0+y1)/2?-.11:.11),q.z)});
      if(i%3===0){const pts=[];for(let k=0;k<=70;k++){const t=k/70;pts.push(V(q.x+Math.cos(t*PI*18)*.12,lerp(y0-.35,y1+.35,t),q.z+Math.sin(t*PI*18)*.12))}put('copper',tube(pts,.012,220,4))}}
    const looms=6,per=7;
    for(let l=0;l<looms;l++)for(let j=0;j<per;j++){
      const an=l/looms*PI*2+g*.55+j*.07,r0=b.r*(.66+.02*(j%2)),tw=(l%2?1:-1)*(.34+g*.03),bow=.2+.05*j,P=(f,r,t)=>polar(r,an+tw*t,lerp(y0,y1,f));
      put(l===4?'blue':'coax',tube([P(0,r0,0),P(.16,r0,0),P(.36,r0+bow*.5,.2),P(.52,r0+bow,.62),P(.66,r0+bow*.5,1),P(.84,r0,1),P(1,r0,1)],.018,32));
      [P(.05,r0,0),P(.95,r0,1)].forEach(q=>put('gold',cyl(.042,.15,6),q.x,q.y,q.z));
      const q=P(.86,r0,1);if(j%2===0)put('copper',cyl(.05,.2,10),q.x,q.y,q.z);
      const k=polar(r0,an+tw,b.y-TH/2-.12);put(j%2?'gold':'copper',new T.BoxGeometry(.1,.24,.14),k.x,k.y,k.z);
    }
    for(let i=0;i<4;i++){const an=i/4*PI*2+.75+g*.3;braid(polar(b.r*.8,an,y0-.05),polar(b.r*.8,an+.22,y1+.06),.22,.05)}
    for(let i=0;i<3;i++){const an=i*2.1+g+.4,r=b.r*.5;put('steel',tube([polar(r,an,y0),polar(r,an,lerp(y0,y1,.3)),polar(r+.22,an+.16,lerp(y0,y1,.45)),polar(r+.22,an+.16,lerp(y0,y1,.6)),polar(r,an,lerp(y0,y1,.74)),polar(r,an,y1)],.04,40,8))}
    {const an=g*1.35+.1;for(let w=0;w<12;w++){const o=(w-5.5)*.024,r=b.r*.93;put(w%2?'coax':'blue',tube([polar(r,an+o,y0),polar(r+.1,an+o+.05,lerp(y0,y1,.3)),polar(r-.05,an+o+.14,lerp(y0,y1,.6)),polar(r,an+o+.16,y1)],.012,24,4))}}
  }
  /* Core plumbing */
  [[.78,.3,-1.17,2.1],[-.7,.22,-1.17,2.1],[.62,.2,-3.47,2]].forEach(([x,r,y,h])=>{put('steel',cyl(r,h,32),x,y,-.2);for(let i=0;i<9;i++)put('copper',cyl(r+.05,.04,32),x,y-h/2+.1+i*.065,-.2);for(let i=0;i<8;i++)put('steel',cyl(r+.035,.02,32),x,y+h/2-.1-i*.05,-.2)});
  can(-.55,-3.5,.35,.3,1.35,'copper');can(-.2,-3.5,-.75,.2,1.1,'gold');can(.15,-3.45,.85,.17,.9,'steel');
  put('copper',cyl(.62,.95,56),0,-6,0);[-5.55,-6.46].forEach(y=>put('gold',cyl(.7,.09,56),0,y,0));for(let i=0;i<14;i++){const q=polar(.66,i/14*PI*2,-5.5);bolt(q.x,q.y,q.z,.9)}for(let i=0;i<9;i++)put('copper',cyl(.645,.03,56),0,-5.68-i*.075,0);
  {const pts=[];for(let i=0;i<=220;i++){const t=i/220;pts.push(polar(.52-.1*t,t*PI*2*10,-6.8-t*1.5))}put('copper',tube(pts,.042,620,7));const q=[];for(let i=0;i<=160;i++){const t=i/160;q.push(polar(.26,-t*PI*2*9,-6.8-t*1.5))}put('steel',tube(q,.03,420,6))}
  put('copper',cyl(.6,1.25,56),0,-9.25,0);for(let i=0;i<9;i++)put('gold',cyl(.635,.03,56),0,-8.72-i*.13,0);
  can(.98,-9.3,.3,.2,1.1,'gold');can(-.95,-9.3,-.35,.2,1.1,'steel');can(.1,-9.32,-1.02,.16,.95,'copper');

  /* Chip package */
  const CY=-12.1;
  [[0,1.02,2.3,.28],[0,-1.02,2.3,.28],[1.01,0,.28,1.76],[-1.01,0,.28,1.76]].forEach(([x,z,w,d])=>put('gold',new T.BoxGeometry(w,.24,d),x,CY,z));
  put('copper',new T.BoxGeometry(2.05,.08,2.05),0,CY-.12,0);put('gold',torus(1.72,.03,96),0,CY-.05,0);put('gold',torus(1.72,.03,96),0,-10.9,0);
  for(let i=0;i<8;i++){const q=polar(1.72,i/8*PI*2+.2,0);put('gold',cyl(.03,1.3,10),q.x,-11.52,q.z)}
  for(const x of[-1.02,1.02])for(const z of[-1.02,1.02]){put('gold',cyl(.05,1.8,12),x,CY+.95,z);bolt(x,CY+.12,z,2.2);put('gold',tube([V(x,CY,z),V(x*1.2,CY,z*1.2)],.05,2,8))}
  for(let s=0;s<4;s++){for(let i=0;i<22;i++){const o=(i-10.5)*.047;put('gold',tube([V(o,CY-.02,.54),V(o,CY+.09,.62),V(o*1.12,CY+.08,.74),V(o*1.2,CY-.06,.86)],.0052,8,3),0,0,0,s*PI/2)}
    for(let i=0;i<5;i++){const o=(i-2)*.38;put('gold',cyl(.065,.2,12).rotateX(PI/2).translate(o,CY,1.24),0,0,0,s*PI/2);put('steel',cyl(.085,.07,6).rotateX(PI/2).translate(o,CY,1.2),0,0,0,s*PI/2);put('coax',tube([V(o,CY,1.3),V(o,CY+.02,1.5),V(o*1.05,CY+.35,1.66),V(o,-10.95,1.62)],.024,24,6),0,0,0,s*PI/2)}}
  (function(){
    const c=document.createElement('canvas');c.width=c.height=1024;const x=c.getContext('2d');x.fillStyle='#0a1322';x.fillRect(0,0,1024,1024);x.strokeStyle='#c79f5c';
    for(let i=0;i<5;i++)for(let j=0;j<5;j++){const a=152+i*180,b=152+j*180;x.lineWidth=3;x.strokeRect(a-44,b-44,88,88);x.beginPath();x.arc(a,b,30,0,7);x.stroke();
      if(i<4){x.lineWidth=2.5;x.beginPath();for(let k=0;k<=40;k++){const u=a+44+k*2.3,v=b+Math.sin(k*.78)*11;if(k)x.lineTo(u,v);else x.moveTo(u,v)}x.stroke()}
      if(j<4){x.beginPath();for(let k=0;k<=40;k++){const u=b+44+k*2.3,v=a+Math.sin(k*.78)*11;if(k)x.lineTo(v,u);else x.moveTo(v,u)}x.stroke()}}
    x.lineWidth=2;for(let i=0;i<44;i++){const p=30+i*22.4;x.strokeRect(p,8,12,20);x.strokeRect(p,996,12,20);x.strokeRect(8,p,20,12);x.strokeRect(996,p,20,12)}x.lineWidth=5;x.strokeRect(44,44,936,936);
    const t=new T.CanvasTexture(c);t.encoding=T.sRGBEncoding;t.anisotropy=8;
    const m=new T.Mesh(new T.BoxGeometry(1.06,.05,1.06),new T.MeshStandardMaterial({map:t,emissiveMap:t,emissive:new T.Color(.55,.5,.42),metalness:.6,roughness:.24}));m.position.y=CY-.05;gR.add(m);
  })();
  const QN=5,qub=new T.InstancedMesh(new T.CylinderGeometry(.028,.034,.03,18),new T.MeshBasicMaterial({color:0xffffff,toneMapped:false}),QN*QN),m4=new T.Matrix4(),cc=new T.Color();
  for(let i=0;i<QN*QN;i++){m4.setPosition((i%QN-2)*.186,CY-.005,(Math.floor(i/QN)-2)*.186);qub.setMatrixAt(i,m4);qub.setColorAt(i,cc.setRGB(.3,.25,.15))}gR.add(qub);

  /* No glow: these stand-ins keep the animation code unchanged */
  const glow=()=>({opacity:0});
  const chipGlow=glow(),portGlow=glow();

  /* The router: nested rings where one path becomes five */
  const HY=-13.55,gyro=[.5,.4,.3].map((r,i)=>{const m=new T.Mesh(new T.TorusGeometry(r,.028,10,72),M[i===1?'copper':'gold']);m.position.y=HY;gR.add(m);return m});
  const coreM=new T.MeshBasicMaterial({color:0xffffff,toneMapped:false}),core=new T.Mesh(new T.SphereGeometry(.09,20,16),coreM);core.position.y=HY;gR.add(core);const coreGlow=glow(gR,0,HY,0,2.2);
  put('copper',tube([V(0,CY-.15,0),V(0,HY+.5,0)],.045,8,10));put('gold',cyl(.09,.16,16),0,HY+.55,0);

  /* One computer of kind k, standing at (x, BY, z) */
  function machine(k,x,z,BY,lampM,into){
    const p={x,z};
    const geos=[];
    if(k===0){for(let i=0;i<7;i++){put('dark',new T.BoxGeometry(1.12,.11,.8),p.x,BY+.02+i*.165,p.z);for(let j=0;j<9;j++)geos.push(new T.BoxGeometry(.06,.028,.02).translate(p.x-.44+j*.11,BY+.02+i*.165,p.z+.41))}
      for(const x of[-.6,.6])put('gold',new T.BoxGeometry(.05,1.2,.84),p.x+x,BY+.5,p.z);put('gold',new T.BoxGeometry(1.25,.05,.84),p.x,BY+1.12,p.z)}
    if(k===1){put('gold',cyl(.72,.05,64),p.x,BY+1.42,p.z);for(let i=0;i<3;i++){const q=polar(.66,i/3*PI*2+.5,0);put('steel',cyl(.03,1.5,12),p.x+q.x,BY+.68,p.z+q.z)}
      [[.52,1.12],[.43,.84],[.34,.58]].forEach(([r,y])=>{put('gold',cyl(r,.045,48),p.x,BY+y,p.z)});for(let i=0;i<14;i++){const a=i/14*PI*2,q=polar(.3+.1*(i%2),a,0);put('coax',tube([V(p.x+q.x,BY+1.4,p.z+q.z),V(p.x+q.x*1.25,BY+1,p.z+q.z*1.25),V(p.x+q.x*.7,BY+.6,p.z+q.z*.7)],.012,14,4))}
      put('copper',cyl(.18,.3,32),p.x,BY+.4,p.z);geos.push(new T.BoxGeometry(.3,.08,.3).translate(p.x,BY+.2,p.z));for(let i=0;i<8;i++){const q=polar(.44,i/8*PI*2,0);geos.push(new T.SphereGeometry(.024,8,6).translate(p.x+q.x,BY+.9,p.z+q.z))}}
    if(k===2){for(const y of[-.22,.22])for(const z of[-.22,.22])put('gold',cyl(.055,1.5,16).rotateZ(PI/2),p.x,BY+.56+y,p.z+z);
      for(const x of[-.7,.7]){put('copper',new T.BoxGeometry(.13,1.12,.8),p.x+x,BY+.5,p.z);put('steel',cyl(.12,.2,20).rotateZ(PI/2),p.x+x*1.17,BY+.56,p.z)}
      for(let i=0;i<9;i++)geos.push(new T.SphereGeometry(.042,14,10).translate(p.x+Math.sign(i-4)*Math.pow(Math.abs(i-4)/4,1.12)*.5,BY+.56,p.z))}
    if(k===3){for(const y of[.06,1.16])put('copper',new T.BoxGeometry(1.05,.09,1.05),p.x,BY+y,p.z);for(const x of[-.47,.47])for(const z of[-.47,.47])put('gold',cyl(.035,1.1,12),p.x+x,BY+.6,p.z+z);
      for(let i=0;i<4;i++)for(let j=0;j<4;j++)for(let q=0;q<4;q++)geos.push(new T.SphereGeometry(.03,8,6).translate(p.x-.27+i*.18,BY+.34+j*.18,p.z-.27+q*.18))}
    if(k===4){const add=(mat,g)=>put(mat,g.rotateX(.62),p.x,BY+.52,p.z);add('gold',new T.BoxGeometry(1.3,.09,1.3));add('black',new T.BoxGeometry(1.1,.13,1.1));put('steel',cyl(.06,.6,12),p.x,BY+.2,p.z-.1);
      for(let i=0;i<5;i++)for(let j=0;j<5;j++){geos.push(new T.CylinderGeometry(.045,.045,.05,14).translate(-.4+i*.2,.09,-.4+j*.2).rotateX(.62).translate(p.x,BY+.52,p.z));if(i<4&&(i+j)%3!==2)add('gold',new T.BoxGeometry(.11,.012,.014).translate(-.3+i*.2,.072,-.4+j*.2));if(j<4&&(i+j)%3)add('gold',new T.BoxGeometry(.014,.012,.11).translate(-.4+i*.2,.072,-.3+j*.2))}}
    let nv=0,ni=0;geos.forEach(g=>{nv+=g.attributes.position.count;ni+=g.index.count});const P=new Float32Array(nv*3),I=new Uint16Array(ni);let a=0,b=0;
    geos.forEach(g=>{P.set(g.attributes.position.array,a*3);const q=g.index.array;for(let i=0;i<q.length;i++)I[b+i]=q[i]+a;a+=g.attributes.position.count;b+=q.length});const G=new T.BufferGeometry();G.setAttribute('position',new T.BufferAttribute(P,3));G.setIndex(new T.BufferAttribute(I,1));into.add(new T.Mesh(G,lampM));flush(into);
  }

  /* Five computers on pedestals */
  const BY=-16.1,MP=[0,1,2,3,4].map(i=>V((i-2)*2.45,BY,1.5-Math.pow(i-2,2)*.3)),lamps=[];
  MP.forEach((p,k)=>{
    put('dark',cyl(1.04,.12,80),p.x,BY-.16,p.z);put('dark',cyl(.8,.5,64),p.x,BY-.46,p.z);put('gold',torus(1.04,.024,96),p.x,BY-.1,p.z);put('gold',torus(.8,.018,80),p.x,BY-.6,p.z);
    const lamp=new T.MeshBasicMaterial({color:0xffffff,toneMapped:false}),rl=new T.MeshBasicMaterial({color:0,toneMapped:false});lamps.push({m:lamp,r:rl,g:glow(gR,p.x,BY+.45,p.z+.3,3.6),v:.1});
    {const g=new T.Mesh(torus(.95,.018,96),rl);g.position.set(p.x,BY-.085,p.z);gR.add(g)}
    machine(k,p.x,p.z,BY,lamp,gR);
  });
  const beamM={uniforms:{g:{value:0}}},beam=new T.Object3D();

  /* Light that travels along a cable */
  const waves=[],SAMP=200;
  function wave(c,seg,o){
    c.arcLengthDivisions=900;const L=c.getLength(),tab=new Float32Array((SAMP+1)*3),q=V(0,0,0);for(let i=0;i<=SAMP;i++){c.getPointAt(i/SAMP,q);tab[i*3]=q.x;tab[i*3+1]=q.y;tab[i*3+2]=q.z}
    const m=new T.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{h:{value:0},P:{value:1/3},L:{value:L},W:{value:o.W},gain:{value:1},B:{value:0},dir:{value:1},c0:{value:new T.Color(...o.c0)},c1:{value:new T.Color(...o.c1)}},
      vertexShader:'uniform float h,P,L,W,dir;varying float e,tr,u;void main(){u=uv.x;float s=(mod(u-h+.5*P,P)-.5*P)*L;e=exp(-s*s/(W*W));float b=-s*dir;tr=step(0.,b)*exp(-b*1.1);float n=smoothstep(0.,.02,u)*smoothstep(1.,.98,u);e*=n;tr*=n;vec4 p=modelViewMatrix*vec4(position,1.);p.z+=.035;gl_Position=projectionMatrix*p;}',
      fragmentShader:'uniform float gain,B;uniform vec3 c0,c1;varying float e,tr,u;void main(){float a=clamp((e*1.5+tr*.35)*gain+B,0.,1.);gl_FragColor=vec4(mix(c0,c1,u),a);}'});
    const mesh=new T.Mesh(new T.TubeGeometry(c,seg,o.r,5,false),m);mesh.renderOrder=5;gR.add(mesh);const w={u:m.uniforms,tab};waves.push(w);return w;
  }
  const N=8,lines=[],routes=[];
  for(let i=0;i<N;i++){
    const a=i/N*PI*2+.2,sg=i%2?1:-1,pts=[polar(1.75,a,.1)];
    PL.forEach((p,k)=>{const r=p.r*.5+.06;pts.push(polar(r,a,p.y+.28),polar(r,a,p.y-.32));if(k<5){const q=PL[k+1];pts.push(polar(lerp(r,q.r*.5,.5)+.24,a+sg*.2,(p.y+q.y)/2))}});
    const s=Math.floor(i/2),e=V((i%2?.2:-.2)+(s%2?.06:-.06),CY+.02,(s<2?1:-1)*.5);pts.push(V(e.x*1.6,CY+.85,e.z*1.3),V(e.x,CY+.3,e.z*1.05),e);
    put('coax',new T.TubeGeometry(curve(pts),380,.028,7,false));lines.push(wave(curve(pts),620,{r:.034,W:.3,c0:[.26,.9,.62],c1:[.26,.9,.62]}));
  }
  MP.forEach((p,k)=>{const top=[BY+1.15,BY+1.45,BY+1.06,BY+1.2,BY+.75][k],pts=[V(0,HY,0),V(p.x*.12,HY-.35,p.z*.3),V(p.x*.62,HY-.62,p.z*.85),V(p.x*.97,HY-.85,p.z),V(p.x,top,p.z)];
    put('copper',new T.TubeGeometry(curve(pts),90,.034,8,false));routes.push(wave(curve(pts),260,{r:.045,W:.34,c0:[.26,.9,.62],c1:[.26,.9,.62]}));routes[k].u.P.value=1.6});
  flush(gR);
  const im=new T.InstancedMesh(new T.CylinderGeometry(.034,.036,.055,6),M.steel,bolts.length);bolts.forEach((b,i)=>{m4.makeScale(b[3],b[3],b[3]);m4.setPosition(b[0],b[1]+.027*b[3],b[2]);im.setMatrixAt(i,m4)});gR.add(im);

  /* Pulse heads as one point cloud */
  const HN=N*3+2,hp=new Float32Array(HN*3),hs=new Float32Array(HN),hg=new T.BufferGeometry();hg.setAttribute('position',new T.BufferAttribute(hp,3));hg.setAttribute('s',new T.BufferAttribute(hs,1));
  const PV='attribute float s;varying float a;uniform float k;void main(){vec4 p=modelViewMatrix*vec4(position,1.);p.z+=.12;a=s;gl_PointSize=min(k*.42/-p.z,22.);gl_Position=projectionMatrix*p;}',PF='varying float a;uniform vec3 c;void main(){float r=length(gl_PointCoord-.5)*2.;if(r>.6||a<.01)discard;gl_FragColor=vec4(c,1.);}';
  const hm=new T.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{k:{value:1},c:{value:new T.Color(.26,.9,.62)}},vertexShader:PV,fragmentShader:PF}),heads=new T.Points(hg,hm);heads.frustumCulled=false;heads.renderOrder=6;gR.add(heads);
  function head(i,w,u,a){if(u<=0||u>=1)a=0;hs[i]=a;if(!a)return 0;const f=u*SAMP,j=Math.min(Math.floor(f),SAMP-1),q=f-j,t=w.tab;for(let c=0;c<3;c++)hp[i*3+c]=t[j*3+c]+(t[j*3+3+c]-t[j*3+c])*q;return hp[i*3+1]}

  /* Cold air: mist and frost dust, shared by all three sets */
  const air=new T.Group();scene.add(air);
  const dg=new T.BufferGeometry(),DN=620,dp=new Float32Array(DN*3),ds=new Float32Array(DN);sd=99;for(let i=0;i<DN;i++){const a=rnd()*PI*2,r=1+Math.sqrt(rnd())*9;dp[i*3]=Math.cos(a)*r;dp[i*3+1]=rnd()*24;dp[i*3+2]=Math.sin(a)*r;ds[i]=.3+rnd()}
  dg.setAttribute('position',new T.BufferAttribute(dp,3));dg.setAttribute('s',new T.BufferAttribute(ds,1));
  const dm=new T.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{k:{value:1},t:{value:0},y:{value:0},c:{value:new T.Color(.45,.72,.6)}},
    vertexShader:'attribute float s;varying float a;uniform float k,t,y;void main(){vec3 q=position;q.y=mod(q.y-t*(.1+s*.16)-y,24.)-12.+y;q.x+=sin(t*.3+s*40.)*.3;q.z+=cos(t*.24+s*60.)*.3;vec4 p=modelViewMatrix*vec4(q,1.);a=(.25+.75*pow(.5+.5*sin(t*1.4*s+s*90.),3.))*.6*smoothstep(1.,3.,-p.z);gl_PointSize=clamp(k*.03*s/-p.z,1.,7.);gl_Position=projectionMatrix*p;}',
    fragmentShader:'varying float a;uniform vec3 c;void main(){if(length(gl_PointCoord-.5)>.45)discard;gl_FragColor=vec4(c,a*.6);}'});
  const dust=new T.Points(dg,dm);dust.frustumCulled=false;

  /* ── QCI set: each machine stands on a column as tall as its hourly price ── */
  const SX=i=>(i-(RATES.length-1)/2)*1.32,SZ=i=>.7-Math.pow(i-(RATES.length-1)/2,2)*.06;
  const colM=new T.MeshStandardMaterial({color:col('#4a4a50'),metalness:.6,roughness:.5,envMapIntensity:.55}),
    selM=new T.MeshStandardMaterial({color:col('#42e59e'),metalness:.1,roughness:.6,envMapIntensity:.35}),
    deckM=new T.MeshStandardMaterial({color:col('#1c1c1f'),metalness:.5,roughness:.6,envMapIntensity:.4}),
    avgM=new T.MeshBasicMaterial({color:col('#f1f4ee'),toneMapped:false}),lampQ=new T.MeshBasicMaterial({color:col('#42e59e'),toneMapped:false});
  const gC=new T.Group();gQ.add(gC);let cols=[],picks=[],IY=0;
  function buildQ(){
    gC.children.slice().forEach(o=>{gC.remove(o);o.traverse(m=>m.geometry&&m.geometry.dispose())});cols=[];
    const n=RATES.length,max=Math.max(...RATES.map(r=>r[1])),HT=v=>v/max*2.2;
    RATES.forEach(([,v,,kind],i)=>{
      const g=new T.Group();g.position.set(SX(i),0,SZ(i));
      const b=new T.Mesh(new T.BoxGeometry(1.02,1,.8),colM);g.add(b);
      const top=new T.Group();machine(kind,0,0,0,lampQ,top);g.add(top);
      gC.add(g);cols.push({b,top,h:HT(v),y:0,v:0,my:5,mv:0,sq:0});
    });
    const deck=new T.Mesh(new T.BoxGeometry(n*1.32+.84,.22,2.6),deckM);deck.position.set(0,-.12,.25);gC.add(deck);
    IY=HT(LIVE.price);const avg=new T.Mesh(new T.BoxGeometry(n*1.32+1.04,.018,.018),avgM);avg.position.set(.1,IY,-.6);gC.add(avg);
    picks=RATES.map(([,v],i)=>{const h=HT(v)+.9,m=new T.Mesh(new T.BoxGeometry(1.2,h,1),new T.MeshBasicMaterial());m.position.set(60+SX(i),h/2,SZ(i));m.updateMatrixWorld();return m});
  }
  buildQ();
  let dropT=9,qz=0,wasSel=0;
  const resetQ=()=>{cols.forEach(c=>{c.y=0;c.v=0;c.my=5;c.mv=0;c.sq=0});wasSel=X.sel};
  X.rebuild=()=>{buildQ();resetQ();dropT=still?9:0};
  function drawQ(dt){
    dropT+=dt;
    if(X.sel!==wasSel){wasSel=X.sel;if(!still&&cols[X.sel].my<.02)cols[X.sel].mv=3.4}
    cols.forEach((c,i)=>{
      const on=i===X.sel,up=still||dropT>.15+i*.07,fall=still||dropT>.45+i*.07;
      if(still){c.y=c.h;c.my=0;c.sq=0}
      else for(let k=0;k<2;k++){const q=dt/2;
        c.v+=(((up?c.h:0)-c.y)*62-c.v*7.5)*q;c.y+=c.v*q;
        if(fall){c.mv-=15*q;c.my+=c.mv*q;if(c.my<0){c.my=0;if(c.mv<-.7){c.sq=Math.min(.32,-c.mv*.05);c.mv*=-.36}else c.mv=0}}
        c.sq*=Math.exp(-q*9)}
      const h=Math.max(.001,c.y),size=on?.54+.14*qz:.54;
      c.b.scale.y=h;c.b.position.y=h/2;c.b.material=on?selM:colM;
      c.top.visible=fall;c.top.position.y=h+c.my;c.top.scale.set(size*(1+c.sq*.5),size*(1-c.sq),size*(1+c.sq*.5));
      c.top.rotation.y=on&&!still?Math.sin(clock*.8)*.45:0});
  }

  /* ── Agency set: a balance ── */
  const beamG=new T.Group();beamG.position.y=3.1;const panA=new T.Group(),panB=new T.Group();
  put('steel',lathe([[0,-2.95],[.05,-2.95],[.07,-2.7],[.045,-2.6],[.075,-1.4],[.13,-.3],[.2,0],[.13,.3],[.075,1.4],[.045,2.6],[.07,2.7],[.05,2.95],[0,2.95]],28).rotateZ(PI/2));put('steel',cyl(.24,.34,40).rotateX(PI/2));put('steel',new T.TorusGeometry(.3,.035,12,56),0,0,0);put('steel',tube([V(0,-.2,.1),V(0,-1.5,.1)],.014,2,6));flush(beamG);
  put('steel',cyl(.05,10,16),0,8.4,0);put('steel',lathe([[0,0],[.1,0],[.16,.1],[.08,.24],[.05,.5],[0,.5]],28),0,3.25,0);for(let i=-12;i<=12;i++){const a=i*.05;put('steel',new T.BoxGeometry(.012,i%4?.08:.16,.02).rotateZ(a),Math.sin(a)*1.62,3.1-Math.cos(a)*1.62,.05)}flush(gA);
  function pan(g){put('steel',lathe([[0,-.14],[.7,-.1],[1.08,.06],[1.12,.1],[1.06,.1],[.68,-.05],[0,-.09]],72),0,-2.5,0);put('steel',torus(1.1,.026,80),0,-2.41,0);put('steel',cyl(.05,.16,16),0,0,0);
    for(let i=0;i<3;i++){const e=polar(1.08,i/3*PI*2+.5,-2.42);for(let k=0;k<24;k++){const t=(k+.5)/24,q=new T.TorusGeometry(.055,.014,5,10);q.rotateY(k%2?PI/2:0);put('steel',q,e.x*t,-.06+(e.y+.06)*t,e.z*t)}}flush(g)}
  pan(panA);pan(panB);gA.add(beamG,panA,panB);
  const wA=new T.Group(),wB=new T.Group(),exA=new T.Group(),exB=new T.Group();[wA,wB,exA,exB].forEach(g=>g.position.y=-2.58);
  put('dark',lathe([[0,0],[.42,0],[.45,.04],[.45,.62],[.4,.68],[.14,.74],[.1,.86],[.17,.94],[.17,1.02],[.1,1.08],[0,1.08]],56));for(let i=0;i<4;i++)put('steel',cyl(.456,.025,56),0,.14+i*.13,0);flush(wA);
  for(const x of[-.42,.42])for(const z of[-.42,.42])put('steel',cyl(.026,.95,10),x,.48,z);for(const y of[.03,.94]){for(const s of[-.42,.42]){put('steel',new T.BoxGeometry(.89,.05,.05),0,y,s);put('steel',new T.BoxGeometry(.05,.05,.89),s,y,0)}}flush(wB);
  const qb=new T.InstancedMesh(new T.SphereGeometry(.052,14,10),new T.MeshBasicMaterial({color:0xffffff,toneMapped:false}),27);for(let i=0;i<27;i++){m4.makeTranslation((i%3-1)*.26,.49+(Math.floor(i/3)%3-1)*.26,(Math.floor(i/9)-1)*.26);qb.setMatrixAt(i,m4);qb.setColorAt(i,cc.setRGB(1,1,1))}wB.add(qb);const qbG=glow(wB,0,.5,0,3,0x9fd4ff);
  for(let i=0;i<5;i++){const a=i/5*PI*2,q=polar(.76,a,0);put('dark',cyl(.13,.2,24),q.x,.2,q.z);put('steel',cyl(.04,.08,12),q.x,.33,q.z)}flush(exA);
  for(let i=0;i<5;i++){const q=polar(.76,i/5*PI*2,0);put('steel',new T.BoxGeometry(.2,.2,.2),q.x,.2,q.z)}flush(exB);
  panA.add(wA,exA);panB.add(wB,exB);
  let ang=.05,av=0,sB=1,sX=0;
  function drawA(t,dt){
    const a=X.ap,goal=Math.sin(t*.7)*.11;
    av+=((goal-ang)*11-2.1*av)*dt;ang+=av*dt;if(still)ang=goal;const e=still?1:1-Math.exp(-dt*5);sB+=((a>.5&&a<1.5?.001:1)-sB)*e;sX+=((a>2.5&&a<3.5?1:.001)-sX)*e;
    beamG.rotation.z=ang;const L=2.9;panA.position.set(-L*Math.cos(ang),3.1-L*Math.sin(ang),0);panB.position.set(L*Math.cos(ang),3.1+L*Math.sin(ang),0);panA.rotation.z=-av*.35;panB.rotation.z=-av*.35;panA.rotation.y=t*.09;panB.rotation.y=-t*.13;
    wB.scale.setScalar(sB);exA.scale.setScalar(sX);exB.scale.setScalar(sX);
    for(let i=0;i<27;i++){const b=.35+2.6*Math.pow(.5+.5*Math.sin(t*2.2+i*1.9),4);const w=clamp(b/2.4,.12,1);qb.setColorAt(i,cc.setRGB(.054*w,.784*w,.342*w))}qb.instanceColor.needsUpdate=true;qbG.opacity=.42*sB;
  }

  let W=0,H=0,dpr=Math.min(devicePixelRatio||1,innerWidth>1700?1.5:2);
  function size(){W=innerWidth;H=innerHeight;if(!W||!H)return;R.setPixelRatio(dpr);R.setSize(W,H,false);cam.aspect=W/H;hm.uniforms.k.value=dm.uniforms.k.value=H*dpr*1.87}
  const draw=()=>R.render(scene,cam);

  /* Camera keys: height, distance, elevation, azimuth, shift x, shift y, half-width it must hold */
  const tan=Math.tan(PI/12),TAU=PI*2,fitH=h=>h/tan;
  const KD=[[-6.3,fitH(12.7),.07,-.25,.23,-.13],[.35,12.5,.3,.78,.21,.05],[-15.35,0,.15,TAU,0,.14],[-7.4,9,.12,TAU+1.35,.19,.02],[-12,7.6,.62,TAU+.85,.34,.0]];
  const KM=[[-6.3,fitH(12),.07,-.25,.14,-.12],[.35,16.5,.3,.78,.1,.1],[-15.35,0,.17,TAU,0,-.015],[-7.4,12,.12,TAU+1.35,.1,.03],[-12,9.5,.62,TAU+.85,.05,-.12]];
  let clock=0,ph=still?.42:0,started=0,lx=0,ly=0,tx=0;const tmp=V(0,0,0),PERIOD=3.1,S=[0,0,0,0,0,0];
  const aim=(cx,x,yy,d,e,a,sx,sy)=>{cam.position.set(cx+x+Math.sin(a)*Math.cos(e)*d,yy+Math.sin(e)*d,Math.cos(a)*Math.cos(e)*d);cam.lookAt(cx+x,yy,0);cam.setViewOffset(W,H,-sx*W,-sy*H,W,H);cam.updateMatrixWorld();
    scene.fog.near=d+4;scene.fog.far=d+28;
    torch.position.set(cam.position.x*.0+cx+x+(X.mx-.5-sx)*d*tan*2*W/H*Math.cos(a)+Math.sin(a)*3.4,yy-(X.my-.5-sy)*d*tan*2,-(X.mx-.5-sx)*d*tan*2*W/H*Math.sin(a)+Math.cos(a)*3.4);air.position.x=cx;dm.uniforms.y.value=yy;dm.uniforms.t.value=clock;
  };
  const project=(node,x,yy,z,on)=>{tmp.set(x,yy,z).project(cam);const px=(tmp.x*.5+.5)*W;on=on&&px>14&&px<W-14;node.style.visibility=on?'visible':'hidden';if(on)node.style.transform=`translate(${px.toFixed(1)}px,${((-tmp.y*.5+.5)*H).toFixed(1)}px)`};

  function router(t,dt,nar){
    const c=X.cur,i=Math.min(Math.floor(c),3),f=c-i,K=nar?KM:KD,A=K[i],B=K[i+1],asp=W/H;
    const wide=(nar?3.1:7.3)/(tan*asp),low=!nar&&H<780,D=k=>k[1]||Math.max(wide,13)*(low?1.12:1),st=Math.round(c),pr=st?prog(stepB[st-1])-.5:0,near=1-Math.abs(c-st)*2,intro=still?0:Math.pow(1-clamp(started/2.8,0,1),4);
    for(let k=2;k<6;k++)S[k]=lerp(A[k],B[k],f);let d=Math.exp(lerp(Math.log(D(A)),Math.log(D(B)),f))*(1-intro*.42)*(1-near*pr*(st===2?0:.1)),yy=lerp(A[0],B[0],f)+intro*3;
    const win=MP[X.win].x*(nar?.92:.05)*clamp(1-Math.abs(c-2)*1.6,0,1);tx+=(win-tx)*(still?1:1-Math.exp(-dt*4));
    if(!nar&&H<860)S[5]+=Math.min(.05,(860-H)/3600)*clamp(1-Math.abs(c-2)*1.6,0,1);
    /* first screen: the whole model sits between the header and the cards */
    const hero=nar||!X.cards?0:clamp(1-c*1.6,0,1);
    if(hero){const T=66/H,E=(X.cards-14)/H,k=clamp((E-T)/.715,.6,1);d/=lerp(1,k,hero);S[5]=lerp(S[5],(T+E)/2-.5-.065*k,hero)}
    aim(0,tx,yy,d,S[2]+ly*.06+intro*.3,S[3]+lx*.24+(still?0:Math.sin(clock*.2)*(c<.6?.3:.05))+(st===2?0:near*pr*.3)+intro*1.7,S[4],S[5]);

    /* cycles */
    const z4=Math.abs(c-4)<.5&&X.shot>=0&&X.shot<3.4,z2=Math.abs(c-2)<.5,up=Math.abs(c-4)<.5&&!z4,turn=Math.floor(ph),fr=ph-turn,sm=.35*fr+.65*smooth(fr),dir=up?-1:1;
    const shot=X.shot<0?-1:X.shot,sh=clamp(shot/2.4,0,1.02),sr=clamp((shot-2.35)/.8,0,1),done=shot>3.05?Math.exp(-(shot-3.05)*.7):0;
    hm.uniforms.k.value=H*dpr*1.87*(z4?2.3:1);for(let k=0;k<6;k++)S_[k]=0;
    lines.forEach((w,k)=>{const u=w.u;u.dir.value=dir;
      if(z4){u.P.value=1.6;const h=shot<0?-.2:sh*1.05-.02-(k%4)*.012;u.h.value=h;u.gain.value=shot<0?0:3.4;for(let j=0;j<3;j++){const q=j?0:head(k*3,w,h,shot<0?0:2.4);if(j)hs[k*3+j]=0;else if(q)hit(q,2.2)}}
      else{u.P.value=1/3;const h=dir*(turn+sm-(k%4)*.06)/3,a=.62*clamp(24/d,.8,1.3);u.h.value=h;u.gain.value=a;for(let j=0;j<3;j++){const p=((h+j/3)%1+1)%1,q=head(k*3+j,w,p,a*.8*Math.min(1,p*20,(1-p)*20));if(q)hit(q,a*.8)}}});
    function hit(q,a){for(let k=0;k<6;k++){const e=q-PL[k].y;S_[k]=Math.max(S_[k],Math.exp(-e*e*7)*a)}}
    rings.forEach((m,k)=>{const g=clamp(.06+S_[k]*(z4?1:.4),.06,.85);m.color.setRGB(.054*g,.784*g,.342*g)});
    pulseL.intensity=0;
    const scanning=z2&&X.scan<1.35,cand=scanning?Math.floor(X.scan/.27):-1,tg=c<.6?[0,1,3,2,4][turn%5]:X.win,go=clamp((fr-.15)/.6,0,1),rh=up?1.1-1.2*smooth(go):-.1+1.2*smooth(go);
    routes.forEach((w,k)=>{const on=k===tg&&!scanning&&!(z4&&shot<0),u=w.u;u.dir.value=dir;const h=z4?-.1+1.2*sr:rh;u.h.value=on?h:-.6;u.gain.value=on?1.3:0;u.B.value=z2?(on?.5:.04):z4&&on&&shot>=0?.3+done*1.6:0;if(k===tg)head(N*3,w,on?h:-1,1.3)});
    lamps.forEach((l,k)=>{const on=scanning?k===cand:k===tg&&!(z4&&shot<0);l.v+=((on?1:0)-l.v)*(still?1:1-Math.exp(-dt*12));l.m.color.setRGB(lerp(.1,.054,l.v),lerp(.15,.784,l.v),lerp(.12,.342,l.v));l.r.color.setRGB(lerp(.03,.054,l.v),lerp(.08,.784,l.v),lerp(.06,.342,l.v))});
    beam.position.set(MP[X.win].x,BY+2,MP[X.win].z);beam.visible=z2;beamM.uniforms.g.value=z2&&!scanning?.95*Math.min(1,(X.scan-1.35)*3):0;
    /* chip */
    const amp=up?1:z4?clamp(done*1.4+.12,0,1.4):.55;for(let k=0;k<QN*QN;k++){const a=k%QN-2,b=Math.floor(k/QN)-2,r=Math.sqrt(a*a+b*b),v=.18+amp*3.4*(Math.pow(.5+.5*Math.sin(t*3.1-r*1.7),5)*.8+.3*Math.pow(.5+.5*Math.sin(t*1.7+k*2.4),8));const u=clamp(v/1.8,0,1);qub.setColorAt(k,cc.setRGB(lerp(.02,.054,u),lerp(.07,.784,u),lerp(.05,.342,u)))}qub.instanceColor.needsUpdate=true;
    chipGlow.opacity=.1+amp*.16;const pf=X.flash*4+(c<1.5?1.1+Math.sin(t*2.4)*.35:.4);portM.color.setRGB(.054,.45+Math.min(.33,pf*.09),.24);portGlow.opacity=clamp(pf*.16,0,1);
    gyro.forEach((g,k)=>g.rotation.set(t*(.5+k*.24)+k,t*(.32+k*.3),0));coreM.color.setRGB(.054,.784,.342);coreGlow.opacity=.35;
    hg.attributes.position.needsUpdate=true;hg.attributes.s.needsUpdate=true;
    tags.forEach((g,k)=>project(g.n,MP[k].x,BY-.66,MP[k].z,Math.abs(c-2)<.3&&y<stepB[2].top-H*.85));
    tmp.copy(PORT).project(cam);X.port=X.port||[0,0];X.port[0]=(tmp.x*.5+.5)*W;X.port[1]=(-tmp.y*.5+.5)*H;
  }
  const S_=[0,0,0,0,0,0];
  function qci(t,dt,nar){
    const p=smooth(X.qp),asp=W/H,intro=still?0:Math.pow(1-clamp(started/2.6,0,1),4);qz=p;drawQ(dt);pulseL.intensity=0;
    const d0=Math.max((nar?6.9:6.4)/(tan*asp),nar?0:21.5);
    const left=nar?0:$('#qls').getBoundingClientRect().right+36,span=Math.max(240,Math.min(W-30,(W+1440)/2-60)-left);
    const d1=nar?27:(RATES.length*1.32+1.34)*W/span/2/(tan*asp),sx=nar?0:(left+span/2-W/2)/W;
    const d=lerp(d0,d1,p)*(1+intro*.35);
    aim(60,nar?SX(X.sel)*p:0,lerp(1.3,1.45,p),d,lerp(.18,.2,p)+ly*.05+intro*.3,(still?0:Math.sin(t*.2)*.08*(1-.6*p))+lx*(nar?.18:lerp(.18,.06,p))-intro*.8,lerp(0,sx,p),lerp(nar?.2:.25,nar?(H<760?-.085:-.12):.03,p));
    cols.forEach((c,i)=>project(qtags[i],60+SX(i),Math.max(.1,c.y)+c.my+(i===X.sel?1.22:1),SZ(i),(still||dropT>1.1+i*.07)&&(nar?p>.6&&i===X.sel:p<.5||i===X.sel)));
    project(qtags[RATES.length],60-(RATES.length*.66+1.22),IY,-.6,!nar&&p<.4);$('#qtags').classList.toggle('lite',p>.5);
  }
  function agency(t,dt,nar){
    drawA(still?1.4:t,dt);pulseL.intensity=0;const a=X.ap,k=clamp(a,0,1),intro=still?0:Math.pow(1-clamp(started/2.8,0,1),4);
    aim(-60,0,lerp(1.5,1.5,k),(nar?Math.max(3.9/(tan*W/H),17):lerp(18.5,16.5,k))*(1+intro*.4),.13+ly*.06+intro*.25,-.34+a*.2+lx*.26+(still?0:Math.sin(t*.17)*.07)+intro*1.3,nar?0:.235,nar?-.17:.05);const away=smooth(ez(a,.12,.85));gA.position.y=away*16;gA.visible=away<.999;
  }
  const ray=new T.Raycaster(),m2=new T.Vector2();
  function hover(e){if(X.view!=='qci'||X.covered||e.target.closest('button,a,input'))return-1;m2.set(e.clientX/W*2-1,1-e.clientY/H*2);ray.setFromCamera(m2,cam);const h=ray.intersectObjects(picks)[0];return h?picks.indexOf(h.object):-1}
  $('#qstage').addEventListener('pointermove',e=>{$('#qstage').style.cursor=hover(e)>=0?'pointer':''});
  $('#qstage').addEventListener('click',e=>{const i=hover(e);if(i>=0)X.pick(i)});

  let slow=0,frames=0;
  X.gl={
    enter(n){gR.visible=n==='router';gQ.visible=n==='qci';gA.visible=n==='agency';started=0;dropT=still?9:0;resetQ();scene.fog.color.setHex(0x000000);if(n==='qci')X.countQ();if(n==='router')X.cur=depth()},
    render(t,dt){
      if(!W)return;clock+=dt;ph+=dt/PERIOD;started+=dt;const k=still?1:1-Math.exp(-dt*3);lx+=((still?0:X.mx-.5)-lx)*k;ly+=((still?0:X.my-.5)-ly)*k;
      const nar=W<=860;(X.view==='qci'?qci:X.view==='agency'?agency:router)(still?1.2:clock,dt,nar);draw();
      /* step the resolution down if this machine cannot hold the frame rate */
      if(dt&&started>1.5){frames++;if(dt>.024)slow++;if(frames>90){if(slow>50&&dpr>1){dpr=Math.max(1,dpr-.35);size()}frames=slow=0}}
    }
  };
  size();addEventListener('resize',()=>{size();kick()});root.classList.add('gl');
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();root.classList.remove('gl');root.classList.add('nogl');X.gl=null});
})();


go(location.hash.slice(1)||views[0]);
new ResizeObserver(measure).observe(document.body);addEventListener('resize',()=>{place();measure()});addEventListener('load',measure);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>{place();measure()});
})();
