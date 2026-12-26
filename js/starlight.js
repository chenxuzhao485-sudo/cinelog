// 远景独立于动画层。只在尺寸变化时生成一次，不在拖动时反复合成全屏贴图。
export const colors = { movie:"#83bcff", tv:"#c1a1ff", anime:"#66e0d1" };
export function sky(canvas,w,h) {
  const ctx=canvas.getContext("2d");
  canvas.width=w;
  canvas.height=h;
  let seed=2741;
  const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
  const count=Math.floor(w*h*.0016);
  for(let i=0;i<count;i++) {
    const s=rand()**6;
    ctx.fillStyle="rgba(194,218,255,"+(.09+s*.48)+")";
    const x=rand()*w,y=rand()*h;
    ctx.beginPath();ctx.arc(x,y,.38+s*.65,0,2*Math.PI);ctx.fill();
  }
}

const tau=Math.PI*2;
const sprites=new Map();
// 预绘三个层级的局部材质；颜色只编码内容类别，外圈区分标签与作品。
export function symbol(ctx,n,x,y,r,focus) {
  const key=n.cluster+(n.kind==="group"?"root":n.entry?"work":"facet");
  const color=colors[n.cluster];
  const root=n.kind==="group";
  if (!sprites.has(key)) {
    const canvas=document.createElement("canvas");
    const size=canvas.height=canvas.width=root?400:n.entry?48:112;
    const c=canvas.getContext("2d"),u=size/4;
    c.translate(size/2,size/2);
    c.scale(u,u);
    function circle(rad,fill) {
      c.beginPath();c.arc(0,0,rad,0,tau);c.fillStyle=fill;c.fill();
    }
    const halo=c.createRadialGradient(0,0,.7,0,0,2);
    halo.addColorStop(0,color+(root?"36":"55"));
    halo.addColorStop(1,color+"00");
    circle(2,halo);
    if(n.entry) circle(1,color);
    else {
      const fill=c.createRadialGradient(-.36,-.52,0,.05,.08,1.65);
      fill.addColorStop(0,root?"#2b415e":"#d8edff");
      fill.addColorStop(.46,root?"#14253d":color);
      fill.addColorStop(.79,root?"#091425":color+"bd");
      fill.addColorStop(1,color+"b0");
      circle(1,fill);
      c.strokeStyle=color;
      c.lineWidth=root ? .022:.07;c.stroke();
      if (root) {
        c.lineWidth=.014;
        c.strokeStyle=color+"73";
        c.beginPath();c.arc(0,0,1.145,0,tau);c.stroke();
        for (let i=0;i<48;i++) {
          c.rotate(tau/48);
          c.beginPath();c.moveTo(0,1.23);c.lineTo(0,i%12?1.26:1.34);c.stroke();
        }
      }
    }
    sprites.set(key,canvas);
  }
  ctx.drawImage(sprites.get(key),x-r*2,y-r*2,4*r,4*r);
  if(focus) {
    ctx.strokeStyle=color;ctx.lineWidth=1.3;
    ctx.beginPath();ctx.arc(x,y,r+(root?12:5),0,tau);ctx.stroke();
  }
}

