import { galaxyOf } from "./kind.js";

/* 番剧标签：只收常见 keyword，中英对照（TMDB 的 keyword 只有英文） */
const ANIME_TAGS = {
  harem: "后宫",
  "school life": "校园",
  isekai: "异世界",
  mecha: "机甲",
  "magical girl": "魔法少女",
  "slice of life": "日常",
  romance: "恋爱",
  ecchi: "擦边",
  sister: "妹妹",
  "older sister": "姐姐",
  "childhood friend": "青梅竹马",
  tsundere: "傲娇",
  yandere: "病娇",
  "love triangle": "三角恋",
  "coming of age": "成长",
  tragedy: "悲剧",
  "based on manga": "漫改",
  "based on novel": "轻改",
  "based on video game": "游改",
  supernatural: "超自然",
  "time travel": "时间旅行",
  "high school": "高中",
  friendship: "友情",
  revenge: "复仇",
  military: "军事",
  space: "太空",
  robot: "机器人",
  demon: "妖魔",
  ninja: "忍者",
  samurai: "武士",
  idol: "偶像",
  music: "音乐",
  sports: "运动",
};


export const kinds = { group:"内容类别", genre:"类型", country:"国家 / 地区", decade:"年代", brand:"系列", tag:"番剧标签", work:"作品" };
const groups = { movie:"电影", tv:"剧集", anime:"动漫" };
const threshold = 10;
const unique = list => [...new Set((list || []).filter(Boolean))];
const words = f => unique(f.keywordNames?.map(k => String(k).toLowerCase())).filter(k => Object.hasOwn(ANIME_TAGS,k));
const byWeight = (a,b) => b.weight-a.weight || a.id.localeCompare(b.id);
export function buildAtlas(entries, genreName, filter = "all", brand = "") {
  const buckets = {movie:[], tv:[], anime:[]};
  for (const e of entries) {
    if (!e.features || (brand && !e.features.brands?.includes(brand))) continue;
    buckets[galaxyOf(e)].push(e);
  }
  const counts = Object.keys(groups).map(key => ({
    key, label:groups[key], count:buckets[key].length, need:threshold,
  }));
  const scope = counts.filter(g => filter === "all" || g.key === filter);
  const locked = scope.filter(g => g.count < threshold);
  const galaxies = scope.filter(g => g.count >= threshold);
  const nodes = [], edges = [], index = new Map(), works = [];
  function node(g,kind,key,label,entry) {
    const id = g.key + "|" + kind + ":" + key;
    if (index.has(id)) return index.get(id);
    const n = {id,cluster:g.key,kind,key,label,entry,weight:0,count:0,links:new Map()};
    index.set(id,n);
    nodes.push(n);
    return n;
  }
  // 所有边都由片库条目生成。保存原始成员，不以屏幕距离判断关联。
  function link(a,b,relation,w) {
    let edge = a.links.get(b);
    if (!edge) {
      edge = {a,b,relation,weight:0,count:0};
      a.links.set(b,edge);
      b.links.set(a,edge);
      edges.push(edge);
    }
    edge.weight += w;
    edge.count++;
    return edge;
  }
  for (const g of galaxies) {
    const bucket = buckets[g.key];
    const freq = new Map();
    if (g.key === "anime") for (const e of bucket) {
      for (const k of words(e.features)) freq.set(k,(freq.get(k)||0)+1);
    }
    const popular = new Set([...freq].filter(([,v])=>v>=2).sort((a,b)=>b[1]-a[1]).slice(0,12).map(([k])=>k));
    const root = g.root = node(g,"group",g.key,g.label);
    const facets = new Set();
    g.works = [];
    for (const e of bucket) {
      const f = e.features;
      const w = e.status === "watched" ? (e.rating>0 ? .5+e.rating/10 : 1) : .5;
      const film = node(g,"work",e.key,e.title || e.key,e);
      film.weight = w;
      film.count = 1;
      root.count++;
      root.weight += w;
      works.push(film);
      g.works.push(film);
      link(root,film,"归属",w);
      const members = new Set();
      for (const id of f.genres || []) {
        const label = genreName[id];
        if (label) members.add(node(g,"genre",id,label));
      }
      for (const c of unique(f.countries)) members.add(node(g,"country",c,c));
      if (f.decade) members.add(node(g,"decade",f.decade,f.decade));
      for (const b of unique(f.brands)) members.add(node(g,"brand",b,b));
      if (popular.size) for (const k of words(f)) if (popular.has(k)) members.add(node(g,"tag",k,ANIME_TAGS[k]));
      film.facets = [...members];
      film.search = (film.label+" "+(e.original||"")).normalize("NFKC").toLowerCase();
      film.facets.forEach((a,i) => {
        a.count++;
        a.weight += w*(a.kind === "brand" ? 1.4 : 1);
        facets.add(a);
        link(root,a,"包含",w);
        link(a,film,kinds[a.kind],w);
        for (let j=0;j<i;j++) link(a,film.facets[j],"共同出现",w);
      });
    }
    g.facets = [...facets].sort(byWeight);
    // 代表标签优先考虑类型和高频番剧特征；“动画”在动漫库往往覆盖全部作品。
    const rank = n => n.weight * (n.kind==="genre" ? (g.key==="anime" && +n.key===16 ? .22 : 2) : n.kind==="tag" ? 1.6 : .52);
    g.facets.sort((a,b)=>rank(b)-rank(a));
    g.works.sort((a,b)=>a.id.localeCompare(b.id));
    for (const a of g.facets) a.children = [];
    for (const film of g.works) {
      const types = film.facets.filter(a=>a.kind==="genre" && !(g.key==="anime" && +a.key===16));
      // 优先归到具体的类型，多类型作品取负载较低的真实归属，其余关系留给选中态。
      const pool = types.length ? types : film.facets;
      const load = n => (n.children.length+1)/Math.sqrt(n.count);
      film.anchor = pool.reduce((best,n)=>!best || load(n)<load(best) ? n : best,null) || root;
      if (film.anchor !== root) film.anchor.children.push(film);
    }
  }
  return {nodes,edges,index,works,galaxies,locked,counts};
}

const TAU = 2*Math.PI;


// 大组优先使用宽边。横屏利用两侧，竖屏改为交错排列，分区之间不加虚构的边。
function regions(width,height,groups) {
  const aspect=width/height;
  if (groups.length===1) return [[.5,.5,.46,.46]];
  if (groups.length===2) return aspect>1
    ? [[.255,.45,.235,.41],[.745,.55,.235,.41]]
    : [[.44,.255,.39,.224],[.56,.745,.39,.224]];
  const ratio=Math.min(1,Math.sqrt(groups[1].count/groups[0].count));
  if (aspect>2.25) return [[.21,.48,.185,.44],[.54,.55,.155,.39],[.84,.43,.14,.38]];
  if (aspect>1.05) {
    const split=.62-.12*ratio;
    return [[split/2,.5,split/2-.022,.453],[split+.43*(1-split),.263,(1-split)*.40,.224],
      [split+.56*(1-split),.735,(1-split)*.385,.212]];
  }
  return [[.465,.225,.413,.192],[.597,.56,.362,.143],[.375,.854,.33,.123]];
}

// 在实际像素空间求解：带锚点的弹簧、按共同作品归一化的吸引、局部碰撞。
// 只在建图或视口变化时求解，平移、动画和选中均复用稳定布局。
export function layoutAtlas(atlas,width,height) {
  const groups=atlas.galaxies.slice().sort((a,b)=>b.count-a.count);
  const boxes=regions(width,height,groups);
  const mobile=width<650;
  const main=groups[0]?.count||1;
  const lines=[];
  groups.forEach((g,i)=>{
    const [x,y,w,h]=boxes[i];
    const root=g.root, rx=w*width, ry=h*height;
    const density=Math.min(1,Math.sqrt(rx*ry*3/(g.count+g.facets.length*3))/(mobile?13:21));
    const unit=(mobile ? .76:1)*Math.max(.56,density);
    const list=[root,...g.facets,...g.works];
    g.x=x*width; g.y=y*height;
    function place(n,dx,dy,r) {
      n.x=n.tx=dx; n.y=n.ty=dy; n.r=r;
      n.group=g;
    }
    place(root,0,0,Math.min(ry*.38,rx*.37,(mobile?22:30)+(mobile?10:16)*Math.sqrt(g.count/main)));
    const major=Math.min(g.facets.length,Math.max(4,Math.min(9,Math.floor((rx+ry)/62))));
    g.facets.forEach((n,j)=>{
      const inner=j<major;
      const ring=inner ? .58:.78+.21*((j*.618)%1);
      const slot=Math.floor(j/2)+(j%2)*Math.ceil(major/2);
      const a=(inner?slot/major:(j-major)*.381966)*TAU + i*1.7-.47;
      place(n,Math.cos(a)*rx*ring,Math.sin(a)*ry*ring,unit*(3.6+8.5*Math.sqrt(n.count/g.count)));
      if (inner) lines.push(root.links.get(n));
      // 每个次级标签仅展示最强的一条真实共现，避免完整笛卡尔积。
      else {
        const match=g.facets.slice(0,major).map(a=>a.links.get(n)).filter(Boolean).sort((a,b)=>b.weight-a.weight)[0];
        if (match) lines.push(match);
      }
    });
    const load=new Map();
    g.works.forEach((n,j)=>{
      const a=n.anchor, k=(load.get(a)||0)+1;
      load.set(a,k);
      n.rank=k;
      const angle=k*2.399963+j*.11+i;
      const falloff=a===root?1:.43;
      const d=falloff*Math.sqrt(k/(a.children?.length||g.count));
      place(n,a.x+d*rx*Math.cos(angle),a.y+d*ry*Math.sin(angle),unit*(1.1+2.1*Math.sqrt(n.weight)));
      if (k<=8) lines.push(a.links.get(n));
    });
    const springs=[];
    for (const a of g.facets) {
      for (const [b,e] of a.links) if (e.relation==="共同出现" && e.a===a)
        springs.push([a,b,.019*e.count/Math.sqrt(a.count*b.count)]);
    }
    // 压力大的小屏只检查相邻网格；根节点固定，单独做避让。
    const cell=32, grid=new Map(), gap=(mobile?5:9)*density;
    function separate(a,b) {
      const dx=b.x-a.x,dy=b.y-a.y;
      const pad=(a===root?10:0)+(a.entry&&b.entry?gap:gap*1.65);
      const dist=a.r+b.r+pad, d2=dx*dx+dy*dy;
      if(d2>=dist*dist)return;
      const d=Math.sqrt(d2)||.01;
      const force=(dist-d)/d;
      const share=a===root?0:!a.entry && b.entry ? .12:.5;
      const fx=(dx||(!dy ? .01 : 0))*force,fy=dy*force;
      a.x-=fx*share; a.y-=fy*share;
      b.x+=fx*(1-share); b.y+=fy*(1-share);
    }
    const passes=list.length>600?9:15;
    for (let step=0;step<passes;step++) {
      grid.clear();
      const cooling=Math.max(0,1-step/(passes-3));
      for (const [a,b,strength] of springs) {
        const fx=(b.x-a.x)*strength*cooling, fy=(b.y-a.y)*strength*cooling;
        a.x+=fx; a.y+=fy; b.x-=fx; b.y-=fy;
      }
      for (let j=1;j<list.length;j++) {
        const n=list[j];
        n.x+=(n.tx-n.x)*.17*cooling;
        n.y+=(n.ty-n.y)*.17*cooling;
        const cx=Math.floor(n.x/cell), cy=Math.floor(n.y/cell);
        for (let a=cx-1;a<=cx+1;a++) for(let b=cy-1;b<=cy+1;b++){
          const near=grid.get(a+b*4096);
          if(near) for(const other of near) separate(other,n);
        }
        separate(root,n);
        const norm=Math.sqrt((n.x/rx)**2+(n.y/ry)**2);
        if(norm>1) {n.x/=norm;n.y/=norm;}
        const key=Math.floor(n.x/cell)+Math.floor(n.y/cell)*4096;
        if(!grid.has(key))grid.set(key,[]);
        grid.get(key).push(n);
      }
    }
    for(const n of list) {
      n.u=n.x/rx; n.v=n.y/ry;
      n.x+=g.x; n.y+=g.y;
    }
    g.rx=rx; g.ry=ry;
    // 先保证各真实子类有代表作品，再逐级展开；不按入库日期截断长尾。
    const capacity=Math.max(14,rx*ry*Math.PI/(mobile?1050:1750));
    const order=g.works.slice().sort((a,b)=>a.rank-b.rank || b.weight-a.weight);
    order.forEach((n,j)=>n.minZoom=Math.sqrt(j/capacity));
  });
  atlas.lines=lines;
}
