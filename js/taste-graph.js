import { buildAtlas, layoutAtlas } from "./taste-model.js";
import { distinctEntries } from "./anilist.js";
import { sky, colors, symbol } from "./starlight.js";
export { galaxyOf, isAnimeEntry } from "./kind.js";

const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const font='system-ui, "Microsoft YaHei", sans-serif';

export class TasteGraph {
  constructor(canvas,{store,genreName={}}) {
    this.canvas=canvas;
    this.ctx=canvas.getContext("2d");
    this.store=store;
    this.genreName=genreName;
    this.filter="all";
    this.brand="";
    this.nodes=[];
    this.zoom=1;
    this.panX=this.panY=this.turn=0;
    this.selected=this.hovered=null;
    this.running=false;
    this.reduced=matchMedia("(prefers-reduced-motion: reduce)");
    this.pointer=new Map();
    this.events=new AbortController();
    this.observer=new ResizeObserver(()=>this.resize());
    this.observer.observe(canvas.parentElement);
    document.addEventListener("visibilitychange",()=>this.invalidate(),{signal:this.events.signal});
    this.reduced.addEventListener("change",()=>this.invalidate(),{signal:this.events.signal});
    this.bindPointer();
    this.resize();
  }

  rebuild() {
    const data=buildAtlas(distinctEntries(this.store.tastingEntries()),this.genreName,this.filter,this.brand);
    Object.assign(this,data);
    this.hover(null);
    if(!this.index.has(this.selected)) this.selected=null;
    this.arrange();
    this.focus(this.selected);
    if(this.selected) this.center(this.index.get(this.selected),false);
    this.invalidate();
    return data;
  }
  arrange() {
    if(!this.nodes.length){
      this.major=this.labels=this.lines=[];
      this.ctx.clearRect(0,0,this.width,this.height);
      return;
    }
    layoutAtlas(this,this.width,this.height);
    this.major=this.galaxies.flatMap(g=>[g.root,...g.facets]);
    this.labels=this.galaxies.flatMap(g=>g.facets.slice(0,this.width<650?3:5));
  }
  resize() {
    const w=this.canvas.clientWidth,h=this.canvas.clientHeight;
    const dpr=Math.min(1.75,devicePixelRatio||1);
    if(!w||!h||(this.width===w && this.height===h && this.dpr===dpr))return;
    this.width=w;this.height=h;this.dpr=dpr;
    this.canvas.width=Math.round(w*dpr);
    this.canvas.height=Math.round(h*dpr);
    this.ctx.setTransform(dpr,0,0,dpr,0,0);
    sky(document.getElementById("tasteSky"),w,h);
    this.arrange();
    this.panX=this.panY=0;
    if(this.selected)this.center(this.index.get(this.selected),false);
    this.invalidate();
  }
  set autoRotate(value) {
    this.rotate=value;
    this.last=0;
    this.invalidate();
  }
  get autoRotate() {return this.rotate;}
  start() { this.running=true;this.invalidate(); }
  stop() {
    this.running=false;
    this.hover(null);
    this.pointer.clear();
    this.drag=this.motion=null;
    this.last=0;
    cancelAnimationFrame(this.raf);this.raf=0;
  }
  invalidate() {
    if(!this.running||this.raf||document.hidden)return;
    this.raf=requestAnimationFrame(t=>{
      this.raf=0;
      const spin=this.rotate&&!this.reduced.matches&&!this.selected&&!this.hovered&&!this.pointer.size&&!this.motion;
      if(spin) {
        const dt=t-this.last;
        if(this.last && dt<40){this.invalidate();return;}
        this.turn+=Math.min(70,dt)*.000036;
        this.last=t;
        this.invalidate();
      } else this.last=0;
      if(this.motion){
        const {time,x,y,z,dx,dy,dz}=this.motion;
        const k=clamp((t-time)/330,0,1);
        const f=1-(1-k)**3;
        this.panX=x+dx*f;this.panY=y+dy*f;this.zoom=z+dz*f;
        if(k<1)this.invalidate();
        else this.motion=null;
      }
      this.draw();
    });
  }
  move(x,y,z,animate=true) {
    if(animate&&!this.reduced.matches) {
      this.motion={time:performance.now(),x:this.panX,y:this.panY,z:this.zoom,dx:x-this.panX,dy:y-this.panY,dz:z-this.zoom};
    } else {
      this.motion=null;this.panX=x;this.panY=y;this.zoom=z;
    }
    this.invalidate();
  }
  // 旋转各自的局部坐标，不让一个星系挡住另一个星系。
  project(n) {
    const g=n.group;
    const c=this.cos,s=this.sin;
    n.wx=g.x+g.rx*(n.u*c-n.v*s);
    n.wy=g.y+g.ry*(n.u*s+n.v*c);
    n.sx=(n.wx-this.width/2)*this.zoom+this.width/2+this.panX;
    n.sy=(n.wy-this.height/2)*this.zoom+this.height/2+this.panY;
    n.sr=n.r*clamp(Math.sqrt(this.zoom),.78,n.entry?2.5:1.4);
    n.visible=n.sx>=-n.sr && n.sy>=-n.sr && n.sx<=this.width+n.sr && n.sy<=this.height+n.sr;
  }
  center(n,animate=true) {
    this.cos=Math.cos(this.turn); this.sin=Math.sin(this.turn);
    this.project(n);
    const side=this.width>=760;
    const z=n.entry?Math.max(1.65,this.zoom):Math.max(1,this.zoom);
    const shift=side?Math.min(185,this.width*.21):0;
    this.move((this.width/2-n.wx)*z-shift,(this.height/2-n.wy)*z-(side?0:this.height*.19),z,animate);
  }
  scale(k,x=this.width/2,y=this.height/2) {
    const z=clamp(this.zoom*k,.55,7);
    const f=1-z/this.zoom;
    this.hover(null);
    this.move(this.panX+(x-this.width/2-this.panX)*f,this.panY+(y-this.height/2-this.panY)*f,z,false);
  }
  reset() {
    this.turn=0;
    this.selected=null;
    this.hover(null);
    this.focus(null);
    if(this.displaced){this.arrange();this.displaced=false;}
    this.move(0,0,1);
    this.onSelect?.(null);
  }
  select(id,locate=false) {
    this.selected=this.index.has(id)?id:null;
    this.hover(null);
    this.focus(this.selected);
    this.onSelect?.(this.selected);
    const n=this.index.get(this.selected);
    if(n && (locate || (this.width<760 ? n.sy>this.height*.39 : n.sx>this.width-405))) this.center(n);
    this.invalidate();
  }
  hover(n) {
    const id=n?.id||null;
    if(this.hovered===id)return;
    this.hovered=id;
    this.canvas.style.cursor=n?"pointer":"grab";
    this.onHover?.(n);
    if(!this.selected)this.focus(id);
    this.invalidate();
  }
  focus(id) {
    const n=this.index?.get(id);
    this.active=n;
    this.lit=new Set();
    this.rays=[];
    this.related=[];
    if(!n)return;
    this.lit.add(n);
    for(const other of n.links.keys())this.lit.add(other);
    // 选中作品时，通过共有类型或标签找近邻。每段线都经过实际共有的标签。
    if(n.entry) {
      const hits=new Map();
      for(const a of n.facets) {
        if(!["genre","tag","brand"].includes(a.kind))continue;
        for(const b of a.links.keys()) if(b.entry && b!==n) {
          if(!hits.has(b))hits.set(b,[]);
          hits.get(b).push(a);
        }
      }
      this.related=[...hits].sort((a,b)=>b[1].length-a[1].length||b[0].weight-a[0].weight).slice(0,4);
      for(const [b,via] of this.related) {
        this.lit.add(b);
        this.rays.push(b.links.get(via[0]));
      }
    }
    const links=[...n.links.values()].sort((a,b)=>b.weight-a.weight);
    for(const e of links) {
      if(this.rays.length>=20)break;
      this.rays.push(e);
    }
  }

  draw() {
    const ctx=this.ctx;
    const w=this.width,h=this.height;
    ctx.clearRect(0,0,w,h);
    this.labelHits=[];
    if(!this.nodes.length)return;
    this.cos=Math.cos(this.turn);this.sin=Math.sin(this.turn);
    for(const n of this.nodes) {
      this.project(n);
      if(n.entry && n.minZoom>this.zoom && !(this.active?.entry && this.lit.has(n)) && n.id!==this.hovered) n.visible=false;
    }
    const active=this.active;
    const stroke=({a,b},lit=false)=>{
      ctx.strokeStyle=colors[a.cluster];
      ctx.lineWidth=lit?1:.75;
      ctx.globalAlpha=lit ? .68:active ? .055:(a.entry||b.entry) ? .21:.34;
      ctx.beginPath();ctx.moveTo(a.sx,a.sy);ctx.lineTo(b.sx,b.sy);ctx.stroke();
    };
    const mobile=w<650;
    ctx.textAlign="center";ctx.textBaseline="middle";
    const paint=n=>{
      if(!n.visible)return;
      const focus=n===active||n.id===this.hovered;
      ctx.globalAlpha=active&&!this.lit.has(n)&&!focus ? .19:n.entry&&!active ? .68:1;
      symbol(ctx,n,n.sx,n.sy,n.sr,focus);
      if(n.kind==="group") {
        ctx.font="600 "+clamp(n.sr*.53,13,22)+"px "+font;
        ctx.fillStyle="#f2f8ff";
        ctx.fillText(n.label,n.sx,n.sy);
      }
    };
    const blocks=[];
    for(const n of this.major) {
      if(!n.visible)continue;
      const r=n.sr*(n.kind==="group"?1.32:1);
      blocks.push({x:n.sx-r,y:n.sy-r,w:2*r,h:2*r});
    }
    const label=n=>{
      if(!n.visible||n.kind==="group")return;
      const current=n===active;
      const size=mobile?12:current||n.entry?16:15;
      ctx.font=(current?"600 ":"500 ")+size+"px "+font;
      const text=n.label.length>16?n.label.slice(0,15)+"…":n.label;
      const width=ctx.measureText(text).width+6,height=size+6;
      const distance=n.sr+height/2+4;
      const side=n.sr+width/2+4;
      const options=[[0,distance],[0,-distance],[side,0],[-side,0]];
      for (const sign of [1,-1]) for(const d of [distance,-distance]) options.push([sign*width*.42,d],[sign*side,d*.65],[sign*width*.25,1.45*d]);
      for(const [dx,dy] of options) {
        const x=n.sx+dx-width/2,y=n.sy+dy-height/2;
        if(x<3||x+width>w-3||y<1||y+height>h-1)continue;
        if(blocks.some(b=>x<b.x+b.w+2&&x+width+2>b.x&&y<b.y+b.h+2&&y+height+2>b.y))continue;
        const rect={x,y,w:width,h:height,node:n,text,font:ctx.font};
        blocks.push(rect);this.labelHits.push(rect);
        break;
      }
    };
    if(active) {
      label(active);
      const neighbors=[...active.links.keys()].filter(n=>!n.entry).sort((a,b)=>b.weight-a.weight);
      for(const n of neighbors.slice(0,mobile?5:10))label(n);
    } else {
      for(const n of this.labels)label(n);
    }
    // 先给分类文字留白。被遮住的小节点在放大或定位后重新出现。
    for(const n of this.works) {
      if(n.visible && !this.lit.has(n) && this.labelHits.some(b=>
        Math.abs(n.sx-b.x-b.w/2)<b.w/2+n.sr && Math.abs(n.sy-b.y-b.h/2)<b.h/2+n.sr))n.visible=false;
    }
    for(const edge of this.lines) {
      if((edge.a.entry&&!edge.a.visible)||(edge.b.entry&&!edge.b.visible))continue;
      stroke(edge);
    }
    for(const edge of this.rays)stroke(edge,true);
    for(const n of this.works)paint(n);
    for(const n of this.major)paint(n);
    ctx.globalAlpha=1;
    ctx.lineJoin="round";ctx.lineWidth=4;ctx.strokeStyle="#060f1df0";
    for(const b of this.labelHits) {
      ctx.font=b.font;
      ctx.strokeText(b.text,b.x+b.w/2,b.y+b.h/2);
      ctx.fillStyle=b.node===active?"#fff":colors[b.node.cluster];
      ctx.fillText(b.text,b.x+b.w/2,b.y+b.h/2);
    }
  }
  pick(x,y) {
    const label=this.labelHits?.find(b=>x>=b.x&&x<=b.x+b.w&&y>=b.y&&y<=b.y+b.h);
    if(label)return label.node;
    let best=null,dist=Infinity;
    for(const n of this.nodes) {
      if(!n.visible)continue;
      const d=(n.sx-x)**2+(n.sy-y)**2;
      if(d<=n.sr**2)return n;
      if(d<dist && d<(this.width<650?14:9)**2){best=n;dist=d;}
    }
    return best;
  }
  bindPointer() {
    const canvas=this.canvas;
    const on=(name,fn)=>canvas.addEventListener(name,fn,{signal:this.events.signal,passive:false});
    const gap=()=>{
      const [a,b]=this.pointer.values();
      return Math.hypot(a.x-b.x,a.y-b.y);
    };
    on("pointerdown",e=>{
      if(e.button!==0)return;
      this.motion=null;
      const x=e.offsetX,y=e.offsetY;
      this.pointer.set(e.pointerId,{x,y});
      canvas.setPointerCapture(e.pointerId);
      this.hover(null);
      this.drag={n:this.pick(x,y),distance:0};
      if(this.pointer.size>1){this.drag=null;this.pinch=gap();}
    });
    on("pointermove",e=>{
      const x=e.offsetX,y=e.offsetY;
      const p=this.pointer.get(e.pointerId);
      if(!p) {
        if(!this.pointer.size && e.pointerType!=="touch")this.hover(this.pick(x,y));
        return;
      }
      this.pointer.set(e.pointerId,{x,y});
      if(this.pointer.size===2){
        const next=gap();
        const [a,b]=this.pointer.values();
        if(this.pinch>0)this.scale(next/this.pinch,(a.x+b.x)/2,(a.y+b.y)/2);
        this.pinch=next;
        return;
      }
      if(!this.drag)return;
      const dx=x-p.x,dy=y-p.y;
      this.drag.distance+=Math.abs(dx)+Math.abs(dy);
      if(this.drag.distance<=4)return;
      const n=this.drag.n;
      if(n) {
        const g=n.group;
        if(n===g.root) {g.x+=dx/this.zoom;g.y+=dy/this.zoom;}
        else {
          n.u+=(dx*this.cos/g.rx+dy*this.sin/g.ry)/this.zoom;
          n.v+=(dy*this.cos/g.ry-dx*this.sin/g.rx)/this.zoom;
        }
        this.displaced=true;
      } else if(e.shiftKey||this.zoom!==1||this.selected) {
        this.panX+=dx;this.panY+=dy;
      } else this.turn+=dx*.004+dy*.002;
      this.invalidate();
    });
    const end=e=>{
      if(!this.pointer.delete(e.pointerId))return;
      if(this.drag && e.type==="pointerup" && this.drag.distance<=4) {
        const id=this.drag.n?.id;
        this.select(this.selected===id?null:id);
      }
      this.drag=null;
      this.invalidate();
    };
    for(const type of ["pointerup","pointercancel","lostpointercapture"])on(type,end);
    on("pointerleave",()=>this.hover(null));
    on("wheel",e=>{
      e.preventDefault();
      this.scale(Math.exp(-clamp(e.deltaY,-150,150)*.0017),e.offsetX,e.offsetY);
    });
    on("dblclick",()=>this.reset());
  }
  destroy(){this.stop();this.observer.disconnect();this.events.abort();}
}
