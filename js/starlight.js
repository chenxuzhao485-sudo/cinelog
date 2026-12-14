// 缓存三层星云和星核贴图。旋转时只移动图层，避免每帧重画上万颗尘埃。
const tau = Math.PI * 2;
export const hues = {genre:"255,119,85",country:"106,199,255",decade:"255,220,102",brand:"177,156,255",tag:"104,238,230"};
function rng(seed) {
  return () => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0) / 4294967296);
}
function sheet(w,h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c.getContext("2d");
}
function glow(c,x,y,r,color,opacity) {
  const g = c.createRadialGradient(x,y,0,x,y,r);
  for (const [p,k] of [[0,1],[.18,.63],[.5,.2],[1,0]]) g.addColorStop(p,"rgba("+color+","+opacity*k+")");
  c.fillStyle = g;
  c.fillRect(x-r,y-r,2*r,2*r);
}
function field(w,h,layer) {
  const c = sheet(w,h), rand = rng(817+layer);
  const hot = "255,79,49", cold = "52,151,255";
  c.globalCompositeOperation = "lighter";
  if (!layer) {
    c.fillStyle = "#030611"; c.fillRect(0,0,w,h);
    for (let i=0;i<150;i++) {
      const x=rand(), y=.53-.2*Math.sin(5.3*x-2.8)+.23*(rand()-.5);
      glow(c,w*x,h*y,h*(.06+rand()*.32), x<.49?hot:cold,.022+rand()*.045);
    }
  }
  // 同一条尘带里的粒子共享旋流，横穿两片星云。
  if(layer===1) {
    for(let arm=0;arm<11;arm++) {
      const phase=rand()*tau;
      for(let i=0;i<w*.74;i++) {
        const x=rand(), u=5.3*x-2.8;
        const spread=.012+.046*(1+Math.sin(13*x+phase));
        const y=.53-.2*Math.sin(u)+.081*Math.sin(u*1.43+phase)
          +.018*Math.cos(29*x+phase)+(rand()+rand()+rand()-1.5)*spread;
        const rgb=x+.13*(rand()-.5)<.5?"255,109,80":"108,183,255";
        const r=.64+rand()**6*2.8;
        if(r>1.3) glow(c,x*w,y*h,4*r,rgb,.26);
        c.fillStyle="rgba("+rgb+","+(rand()*.46)+")";
        c.fillRect(x*w,y*h,r,r);
      }
    }
  }
  const n = Math.floor(w*h*[.008,.0011,.000085][layer]);
  for (let i=0;i<n;i++) {
    const x=rand(), noise=rand()+rand()+rand()-1.5;
    const y=rand()<.35?rand():.53-.2*Math.sin(5.3*x-2.8)+noise*.245;
    const color = x+.28*(rand()-.5)<.49 ? "255,144,108":"134,206,255";
    const r=.36+rand()**5*[1.42,3.1,12][layer];
    const a=(.1+rand()**2*.67)*(layer===2?.26:1);
    if(r>1.1) glow(c,x*w,y*h,r*4,color,a*.65);
    c.fillStyle="rgba("+color+","+a+")";
    c.beginPath(); c.arc(x*w,y*h,r,0,tau); c.fill();
  }
  return c.canvas;
}
function star(color) {
  const c=sheet(256,256), rand=rng(52);
  c.translate(128,128);
  c.globalCompositeOperation="lighter";
  glow(c,0,0,127,color,.36);
  glow(c,0,0,60,color,.76);
  for(let i=0;i<750;i++) {
    const a=rand()*tau,r=6+rand()**2*30+rand()**9*42;
    c.fillStyle="rgba("+color+","+(rand()*.77)+")";
    const s=.45+rand()*1.8;
    c.fillRect(Math.cos(a)*r,Math.sin(a)*r,s,s);
  }
  c.save(); c.scale(1,.032); glow(c,0,0,123,color,.92); c.restore();
  glow(c,0,0,29,"255,245,236",1);
  glow(c,0,0,16,"255,255,255",1);
  return c.canvas;
}
const sprites = new Map();
export function spark(c,kind,x,y,r,alpha) {
  const color = hues[kind] || hues.country;
  if(!sprites.has(color)) sprites.set(color,star(color));
  c.globalAlpha=Math.min(1,alpha);
  c.drawImage(sprites.get(color),x-4*r,y-4*r,8*r,8*r);
  c.globalAlpha=1;
}
export function sky(graph) {
  const {ctx:c,width:w,height:h,yaw,pitch}=graph;
  const scale=Math.min(1.35,1800/w,1500/h);
  const sw=Math.ceil(w*scale*1.16),sh=Math.ceil(h*scale*1.16);
  if(graph.layers?.[0].width!==sw || graph.layers[0].height!==sh)
    graph.layers=[0,1,2].map(i=>field(sw,sh,i));
  graph.layers.forEach((layer,i)=>{
    const dx=.018*(i+1)*Math.sin(yaw+i),dy=.021*(i+1)*Math.sin(pitch-i);
    c.drawImage(layer,w*(dx-.08),h*(dy-.08),w*1.16,h*1.16);
  });
}

