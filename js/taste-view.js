import { qs, escapeHtml as esc } from "./util.js";
import { img } from "./tmdb.js";
import { kinds } from "./taste-model.js";
import { colors } from "./starlight.js";
import { TasteGraph } from "./taste-graph.js";

function meta(n) {
  const e=n.entry;
  return e ? [n.group.label,e.year,e.status==="watched"?"看过":"想看",e.rating && "我的评分 "+e.rating].filter(Boolean).join(" · ")
    : kinds[n.kind]+" · "+n.count+" 部作品";
}
function row(n,sub) {
  const poster=n.entry?.poster;
  return `<button type="button" class="tp-link" data-taste-id="${esc(n.id)}">
    ${poster?`<img src="${esc(img.poster(poster,"w185"))}" alt="" loading="lazy">`:""}
    <span>${esc(n.label)}</span><small>${esc(sub)}</small></button>`;
}

function panel(g) {
  const node=g.index.get(g.selected);
  const box=qs("#tastePanel");
  box.hidden=!node;
  if(!node)return;
  box.scrollTop=0;
  box.style.setProperty("--ink",colors[node.cluster]);
  const peers=[...node.links.keys()];
  const facets=peers.filter(n=>n.kind!=="group"&&!n.entry)
    .sort((a,b)=>node.links.get(b).weight-node.links.get(a).weight);
  const root=node.group.root;
  let html=`<div class="tp-eyebrow">${root.label} · ${kinds[node.kind]}</div>
    <h2>${esc(node.label)}</h2><p>${esc(meta(node))}</p>`;
  if(node.entry) {
    if(node.entry.poster)html=`<img class="tp-poster" src="${esc(img.poster(node.entry.poster,"w185"))}" alt="">`+html;
    html+=`<button class="tp-detail" type="button" data-open="${esc(node.entry.key)}">查看作品详情 →</button>
      <h3>作品归属</h3>` + [root,...facets].map(n=>row(n,kinds[n.kind])).join("");
    if(g.related.length) html+="<h3>关联作品</h3>"+g.related.map(([n,via])=>row(n,"同属"+via[0].label)).join("");
  } else {
    const films=peers.filter(n=>n.entry).sort((a,b)=>b.entry.rating-a.entry.rating || b.entry.updatedAt-a.entry.updatedAt);
    if(node!==root) {
      const share=Math.round(node.weight/g.facetsWeight*1000)/10;
      html+="<p>标签权重占比 "+share+"%</p>";
    }
    if(films.length) html+="<h3>片库作品</h3>"+films.slice(0,5).map(n=>row(n,n.entry.year||"定位")).join("");
    if(facets.length) html+="<h3>"+(node===root?"主要标签":"常一起出现")+"</h3>"+
      facets.slice(0,8).map(n=>row(n,(node===root?"":"共同 ")+node.links.get(n).count+" 部")).join("");
  }
  qs("#tastePanelBody").innerHTML=html;
}

export function createAtlas(store) {
  const canvas=qs("#tasteCanvas"),input=qs("#tasteQuery"),results=qs("#tasteResults");
  const filter=qs("#tasteFilter"),tip=qs("#tasteTip"),empty=qs("#tasteEmpty");
  const g=new TasteGraph(canvas,{store});
  const close=()=>{results.hidden=true;};
  const find=()=>{
    const q=input.value.trim().normalize("NFKC").toLowerCase();
    if(!q)return close();
    const matches=g.works.filter(n=>n.search.includes(q)).sort((a,b)=>a.search.indexOf(q)-b.search.indexOf(q)).slice(0,10);
    results.innerHTML=matches.map(n=>row(n,[n.group.label,n.entry.year].filter(Boolean).join(" · "))).join("")||
      "<p>当前范围内没有匹配的作品</p>";
    results.hidden=false;
  };
  const reset=()=>{
    input.value="";close();g.reset();
  };
  const refresh=()=>{
    g.rebuild();
    g.facetsWeight=g.galaxies.reduce((sum,group)=>sum+group.facets.reduce((s,n)=>s+n.weight,0),0)||1;
    const total=g.counts.reduce((sum,a)=>sum+a.count,0);
    filter.innerHTML=[{key:"all",label:"全部",count:total},...g.counts].map(({key,label,count,need})=>
      `<button type="button" data-taste-kind="${key}" aria-pressed="${key===g.filter}" title="${count<need?"还差 "+(need-count)+" 部点亮"+label:label}">
        ${key==="all"?"":`<i style="--ink:${colors[key]}"></i>`}${label}<b>${count}</b></button>`).join("");
    const show=!!g.nodes.length;
    qs(".atlas-foot").hidden=!show;
    input.disabled=!show;
    empty.hidden=show;
    if(!show) {
      const goal=[...g.locked].sort((a,b)=>b.count-a.count)[0];
      const bar=qs("#tasteProgress");
      bar.max=goal.need;bar.value=goal.count;
      qs("#tasteGoal").textContent=!goal.count&&g.filter==="all"?"同一类别集齐 10 部，点亮影谱":
        "再加 "+(goal.need-goal.count)+" 部，点亮"+goal.label+"星系";
      g.stop();
    } else g.start();
    qs("#tasteDetail").textContent="拖动旋转 · 滚轮缩放 · 点击查看关联";
    panel(g);
    if(!results.hidden)find();
  };
  g.refresh=refresh;
  g.onSelect=()=>panel(g);
  g.onHover=n=>{
    tip.hidden=!n;
    if(!n)return;
    tip.innerHTML="<strong>"+esc(n.label)+"</strong>"+esc(meta(n));
    const left=n.sx+18+tip.offsetWidth>g.width?n.sx-tip.offsetWidth-18:n.sx+18;
    tip.style.left=Math.max(0,left)+"px";
    tip.style.top=Math.max(0,Math.min(g.height-tip.offsetHeight,n.sy-tip.offsetHeight-12))+"px";
  };
  filter.onclick=e=>{
    const b=e.target.closest("[data-taste-kind]");
    if(!b||g.filter===b.dataset.tasteKind)return;
    g.filter=b.dataset.tasteKind;
    reset();
    g.move(0,0,1,false);
    refresh();
  };
  qs("#tastePanelClose").onclick=()=>g.select(null);
  qs("#view-taste").addEventListener("click",e=>{
    const id=e.target.closest("[data-taste-id]")?.dataset.tasteId;
    if(!id)return;
    close();
    input.value="";
    input.blur();
    g.select(id,true);
  });
  input.oninput=find;
  input.onfocus=find;
  input.onkeydown=e=>{
    if(e.isComposing || results.hidden)return;
    if(e.key==="Enter"){e.preventDefault();results.querySelector("button")?.click();}
    if(e.key==="ArrowDown"){e.preventDefault();results.querySelector("button")?.focus();}
  };
  document.addEventListener("pointerdown",e=>{
    if(!results.hidden&&!e.target.closest(".atlas-search"))close();
  });
  document.addEventListener("keydown",e=>{
    if(qs("#view-taste").hidden||!qs("#modal").hidden||document.querySelector("dialog[open]"))return;
    if(e.key==="Escape") {
      if(!results.hidden)close();else g.select(null);
    }
    if(e.key==="/"&&e.target!==input&&!e.ctrlKey&&!e.metaKey){e.preventDefault();input.focus();}
  });
  qs("#tasteReset").onclick=reset;
  for(const b of document.querySelectorAll(".atlas-zoom [data-scale]"))b.onclick=()=>g.scale(+b.dataset.scale);
  return g;
}
