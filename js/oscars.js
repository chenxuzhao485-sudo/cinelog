import data from "./oscars-data.js";
import { escapeHtml as esc } from "./util.js";
import { img } from "./tmdb.js";

// 关号从最新一届开始，进度始终用稳定的 TMDB 键计算。
let level = 0;
export const editions = data.map(([number, year, rows]) => ({
  number, year,
  films: rows.map(([id, title, original, poster, release], index) => ({
    number, level: ++level, winner:index === 0,
    item:{key:"movie:"+id, type:"movie", id, title, original, poster, year:release}
  }))
}));
const films = editions.flatMap(e => e.films);
const byKey = new Map(films.map(f => [f.item.key, f]));
export function progress(entries) {
  const seen = new Set(entries.filter(e => e.status === "watched" && byKey.has(e.key)).map(e => e.key));
  const next = films.find(f => !seen.has(f.item.key));
  const counts = editions.map(e => e.films.filter(f => seen.has(f.item.key)).length);
  return {seen, next, counts, complete:counts.filter((n,i) => n === editions[i].films.length).length};
}

function filmList(edition,seen) {
  return `<div class="os-grid">${edition.films.map(({item,level,winner}) => {
        const done = seen.has(item.key);
        return `<article class="os-film">
          <button type="button" class="os-open" data-open="${item.key}" aria-label="查看${esc(item.title)}详情">
            <span class="os-art"><i>${String(level).padStart(3,"0")}</i>
              <img src="${img.poster(item.poster)}" alt="" loading="lazy" decoding="async">
              <span class="os-badge ${winner?"os-gold":""}">${winner?"最佳影片":"提名"}</span>
            </span>
            <strong>${esc(item.title)}</strong>
            <small>第 ${level} 关 · ${item.year}</small>
          </button>
          <button type="button" class="os-mark" ${done?'data-unmark="'+item.key+'"':'data-mark="'+item.key+'"'}
            aria-label="${esc(item.title)}，${done?"取消看过":"标记看过"}">${done?"取消看过":"标记看过"}</button>
        </article>`;
      }).join("")}</div>`;
}

const statue = new URL("./statuette.webp",import.meta.url).href;
const arrow = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
const ticket = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4Z M15 5v2m0 4v2m0 4v2"/></svg>';
const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4 10-10"/></svg>';
const listIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h6v6H3zm12 0h6v6h-6zM3 15h6v5H3zm12 0h6v5h-6z"/></svg>';

function strip(edition,seen,active) {
  return `<div class="os-strip" role="group" aria-label="本届作品">
    ${edition.films.map(({item,level})=>{
      const done=seen.has(item.key);
      return `<button type="button" class="os-node${done?" os-done":""}" data-level="${item.key}"
        title="${esc(item.title)}" aria-pressed="${item.key===active}"
        aria-label="第 ${level} 关，${esc(item.title)}，${done?"已看":"未看"}">
        <span>${esc(item.title)}</span>
        <img alt="" loading="lazy" decoding="async" src="${esc(img.poster(item.poster,"w154"))}">
        ${done?check:""}
      </button>`;
    }).join("")}
  </div>`;
}

function ticketPrint(film,done,tear,next,finished) {
  const {item,level,winner}=film;
  const title=item.title.replace(/（[a-zA-Z].*）$/, "");
  const serial=String(level).padStart(3,"0");
  const action = !done ? `<button type="button" class="os-primary" data-mark="${item.key}">${ticket}标记看过</button>`
    : finished ? `<button type="button" class="os-primary" data-cabinet>查看金像</button>`
    : `<button type="button" class="os-primary" data-level="${next.item.key}">下一部 ${arrow}</button>`;
  return `<article class="os-stage${done?' is-torn':''}${tear?' is-tearing':''}" aria-label="第 ${level} 关">
    <img class="os-glow" src="${esc(img.poster(item.poster))}" alt="">
    <div class="os-ticket">
      <div class="os-main">
        <button type="button" class="os-cover" data-open="${item.key}" aria-label="查看${esc(item.title)}详情">
          <span>№ ${serial}</span><img src="${esc(img.poster(item.poster))}" alt="" decoding="async">
        </button>
        <div class="os-copy">
          <div class="os-meta"><span>${winner?"最佳影片":"最佳影片提名"}</span><span>${item.year}</span></div>
          <div class="os-caption" aria-live="polite">
            <h2 class="${title.length>8?"long":title.length>5?"medium":""}">${esc(title)}</h2>
            <p class="os-original">${esc(item.original)}</p>
          </div>
          <div class="os-number"><span>NO. ${serial}</span>${done?`<span class="os-watched" role="status">${check} 票根已收藏</span>`:""}</div>
          <div class="os-actions">${action}<button type="button" data-open="${item.key}">详情</button>
            ${done?`<button type="button" data-unmark="${item.key}">取消看过</button>`:""}
          </div>
        </div>
      </div>
      ${!done||tear?`<div class="os-stub" aria-hidden="true"><span>ADMIT ONE</span><i></i></div>`:""}
    </div>
  </article>`;
}

// 金像归属只取决于已看记录，切换账号和撤销标记时自动同步。
function cabinet(index,counts,complete,origin) {
  const collected=editions.map((e,i)=>i).filter(i=>counts[i]===editions[i].films.length);
  const unlocked=collected.includes(index);
  const lineup=collected.includes(origin)?collected:[origin,...collected];
  const e=editions[index];
  return `<dialog id="os-awards" aria-label="金像收藏">
    <div class="os-room">
      <header><h2>奖杯柜 <small>${complete} / ${editions.length}</small></h2>
        <button type="button" data-exit aria-label="关闭奖杯柜" autofocus>×</button></header>
      <div class="os-display">
        <div class="os-sculpture" data-year="${e.year}">
          <img src="${statue}" alt="立在黑色底座上的金色电影奖像">
        </div>
        <span class="os-turn" hidden>左右拖动旋转</span>
      </div>
      <div class="os-inscription">
        <div>${unlocked?"已收藏":"金像预览"}　/　${e.year}</div>
        <h3>第 ${e.number} 届奥斯卡</h3>
        <p>最佳影片《${esc(e.films[0].item.title)}》</p>
        <button type="button" data-go="${index}">${unlocked?`回看本届 ${counts[index]} 部作品`:`还差 ${e.films.length-counts[index]} 部，继续收集`} ${arrow}</button>
      </div>
      ${lineup.length>1?`<div class="os-shelf" role="group" aria-label="切换收藏">
        ${lineup.map(i=>`<button type="button" data-statue="${i}" aria-pressed="${index===i}" aria-label="第 ${editions[i].number} 届，${editions[i].year} 年${collected.includes(i)?"，已收藏":"，未解锁"}" ${collected.includes(i)?"":"class=\"os-locked\""}>
          <img src="${statue}" alt="">${editions[i].year}
        </button>`).join("")}
      </div>`:""}
    </div>
  </dialog>`;
}

async function illuminate(dialog) {
  const holder=dialog.querySelector(".os-sculpture");
  try {
    const {showStatue}=await import("./statuette.js");
    if (dialog.open && dialog.isConnected && showStatue(holder,holder.dataset.year)) {
      dialog.querySelector(".os-turn").hidden=false;
    }
  } catch { /* 低性能设备保留同一模型的静态渲染。 */ }
}

export function mountChallenge(root,store,toast) {
  let viewer, previous, selected=null, focus=null, list=false, last="", lastKey="";
  let ceremonyTimer;
  const choose=i=>{
    selected=Math.max(0,Math.min(editions.length-1,i));
    focus=null;
    render();
    root.querySelector("select").focus({preventScroll:true});
    root.scrollIntoView({block:"nearest"});
  };
  function showCabinet(index,origin=index,preferCollected=false) {
    const {counts,complete}=progress(store.all());
    if(preferCollected && complete && counts[index]!==editions[index].films.length){
      index=editions.findIndex((e,i)=>counts[i]===e.films.length);
    }
    const slot=root.querySelector(".os-cabinet");
    slot.innerHTML=cabinet(index,counts,complete,origin);
    const dialog=slot.querySelector("dialog");
    dialog.dataset.origin=origin;
    dialog.showModal();
    dialog.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest",inline:"center"});
    illuminate(dialog);
  }
  function render(){
    if(viewer!==store.ns){
      clearTimeout(ceremonyTimer);
      viewer=store.ns;selected=null;focus=null;previous=null;list=false;last="";lastKey="";
    }
    const {seen,next,counts,complete}=progress(store.all());
    const earned=previous && seen.size===previous.size+1?[...seen].find(k=>!previous.has(k)):null;
    previous=seen;
    const current=next?editions.findIndex(e=>e.number===next.number):0;
    if(earned && lastKey===earned && !list){
      selected=editions.findIndex(e=>e.number===byKey.get(earned).number);
      focus=earned;
    }
    const index=selected??current;
    const edition=editions[index];
    const total=edition.films.length;
    const finished=counts[index]===total;
    const pending=edition.films.find(f=>!seen.has(f.item.key));
    const film=edition.films.find(f=>f.item.key===focus)||pending||edition.films[0];
    const key=film.item.key;
    const signature=[index,list,...seen].join(":");
    const done=seen.has(key);
    if(last===signature){
      if(list||lastKey===key)return;
      for(const node of root.querySelectorAll(".os-node")){
        node.setAttribute("aria-pressed",String(node.dataset.level===key));
      }
      root.querySelector(".os-stage").outerHTML=ticketPrint(film,done,false,pending,finished);
      lastKey=key;
      return;
    }
    clearTimeout(ceremonyTimer);
    const tearing=earned===key && lastKey===key && !list;
    const scroll=root.querySelector(".os-strip")?.scrollLeft||0;
    const options=editions.map((e,i)=>`<option value="${i}" ${i===index?"selected":""}>${i===index?"":counts[i]===e.films.length?"✓ ":""}第 ${e.number} 届 · ${e.year}${i===index?"":"　"+counts[i]+"/"+e.films.length}</option>`).join("");
    root.innerHTML=`<header class="os-head">
      <div class="os-heading"><h1>光影票根</h1><span>奥斯卡最佳影片</span></div>
      <div class="os-controls">
        <button type="button" aria-label="更新一届" data-go="${index-1}" ${index===0?"disabled":""}>${arrow}</button>
        <select aria-label="选择颁奖届次">${options}</select>
        <button type="button" aria-label="更早一届" data-go="${index+1}" ${index===editions.length-1?"disabled":""}>${arrow}</button>
      </div>
      <button type="button" data-cabinet class="os-prize" aria-haspopup="dialog">
        <img src="${statue}" alt="">奖杯柜 · ${complete}
      </button>
    </header>
    <div class="os-cabinet"></div>
    ${list?"":ticketPrint(film,done,tearing,pending,finished)}
    <div class="os-line">
      <div class="os-meter">
        <strong>本届 ${counts[index]} / ${total}</strong>
        <progress max="${total}" value="${counts[index]}" aria-label="第 ${edition.number} 届观影进度"></progress>
        <span>${finished?"已集齐":"还差 "+(total-counts[index])+" 部"}</span>
      </div>
      <button type="button" data-mode>${list?"返回票根":listIcon+"片单"}</button>
    </div>
    ${finished?`<div class="os-win" role="status">
      <button type="button" data-cabinet><img src="${statue}" alt="">第 ${edition.number} 届已集齐 · ${next?"查看金像":"观影大满贯"}</button>
      ${next?`<button type="button" data-go="${current}">继续第 ${next.level} 关 →</button>`:""}
    </div>`:""}
    ${list?filmList(edition,seen):strip(edition,seen,key)}
    <div class="os-end"><span>历届已看 ${seen.size} / ${films.length} 部</span>
      ${index<editions.length-1?`<button type="button" data-go="${index+1}">前往第 ${editions[index+1].number} 届 →</button>`:""}
    </div>`;
    last=signature;
    lastKey=key;
    const bar=root.querySelector(".os-strip");
    if(bar)bar.scrollLeft=scroll;
    if(!list && !tearing)reveal();
  }
  function reveal(){
    const node=root.querySelector(".os-node[aria-pressed=true]");
    const bar=node?.parentElement;
    if(!bar)return;
    const x=node.offsetLeft;
    if(x<bar.scrollLeft||x+node.offsetWidth>bar.scrollLeft+bar.clientWidth)
      bar.scrollLeft=x-(bar.clientWidth-node.offsetWidth)/2;
  }
  root.addEventListener("error",e=>{
    if(e.target.tagName==="IMG")e.target.style.visibility="hidden";
  },true);
  root.addEventListener("change",e=>{
    if(e.target.matches("select"))choose(Number(e.target.value));
  });
  root.addEventListener("click",e=>{
    clearTimeout(ceremonyTimer);
    const button=e.target.closest("button");
    if(e.target.tagName==="DIALOG"){e.target.close();return;}
    if(!button||button.disabled)return;
    const d=button.dataset;
    if(d.exit!==undefined){
      button.closest("dialog").close();
    }else if(d.statue!==undefined){
      const dialog=button.closest("dialog");
      const origin=Number(dialog.dataset.origin);
      dialog.close();
      showCabinet(Number(d.statue),origin);
    }else if(d.cabinet!==undefined){
      const index=editions.findIndex(e=>e.number===byKey.get(lastKey).number);
      showCabinet(index,index,true);
    }else if(button.hasAttribute("data-mode")){
      list=!list;render();
      root.querySelector("[data-mode]").focus({preventScroll:true});
    }else if(d.level){
      selected=editions.findIndex(e=>e.number===byKey.get(d.level).number);
      focus=d.level;
      render();
      reveal();
      root.querySelector(".os-node[aria-pressed=true]").focus({preventScroll:true});
    }else if(d.go!==undefined){
      button.closest("dialog")?.close();
      choose(Number(d.go));
    }else if(d.mark || d.unmark){
      const film=byKey.get(d.mark || d.unmark);
      if(!film||e.detail>1||Boolean(d.unmark)!==(store.get(film.item.key)?.status==="watched"))return;
      const index=editions.findIndex(e=>e.number===film.number);
      selected=index;
      focus=film.item.key;
      if(d.unmark){
        store.unmarkWatched(film.item.key);
        render();
        root.querySelector(`[data-mark="${film.item.key}"]`)?.focus({preventScroll:true});
        return;
      }
      store.markWatched(film.item);
      render();
      const completed=editions[index].films.every(f=>store.get(f.item.key)?.status==="watched");
      if(completed && root.ownerDocument){
        ceremonyTimer=setTimeout(()=>{
          if(!root.hidden && !root.ownerDocument.querySelector("dialog[open],.modal:not([hidden])"))showCabinet(index);
        },list?0:850);
      }else if(list)toast("票根已收藏","ok");
      if(!list)root.querySelector(".os-primary")?.focus({preventScroll:true});
    }
  });
  return render;
}
