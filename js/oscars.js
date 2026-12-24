import {layout,skyline} from "./oscar-map.js";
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
          <button type="button" class="os-mark" ${done?'data-open="'+item.key+'"':'data-mark="'+item.key+'"'}
            aria-label="${esc(item.title)}，${done?"已通关，查看详情":"标记看过"}">${done?"✓ 已通关":"标记看过"}</button>
        </article>`;
      }).join("")}</div>`;
}

const trophy = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v5c0 4-2 7-6 7s-6-3-6-7V3Zm0 2H2c0 5 1 7 6 7m10-7h4c0 5-1 7-6 7m-4 3v5m-5 1h10"/></svg>';
const star = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 1 3.3 7 7.7 1-5.6 5.4 1.4 7.6-6.8-3.7L5.2 22l1.4-7.6L1 9l7.7-1Z"/></svg>';

let night;
function gameBoard(edition,seen,selected,small) {
  const {points,links,width,height} = layout(edition.films.length,small);
  const path = links.map((d,i)=>{
    const gold = seen.has(edition.films[i].item.key) && seen.has(edition.films[i+1].item.key);
    return `<path d="${d}" class="${gold?"lit":""}"/>`;
  }).join("");
  const nodes = edition.films.map(({level,item},i)=>{
    const {x,y}=points[i];
    const done=seen.has(item.key);
    const focus=selected.item.key===item.key;
    return `<button type="button" class="os-node ${done?"os-done":""}" data-level="${item.key}"
      aria-pressed="${focus}" aria-label="第${level}关，${esc(item.title)}，${done?"已通关":"未完成"}"
      style="left:${100*x/width}%;top:${100*y/height}%">
      <span class="os-coin">${done?star:String(level).padStart(2,"0")}</span>
      <span class="os-label">${esc(item.title)}</span>
    </button>`;
  }).join("");
  const {item,level,winner} = selected;
  const done=seen.has(item.key);
  night ??= skyline();
  return `<div class="os-game">
    <div class="os-map" style="--map-height:${height}px" role="group" aria-label="选择关卡">
      ${night}
      <svg class="os-route" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${path}</svg>
      ${nodes}
    </div>
    <article class="os-mission">
      <button type="button" class="os-cover" data-open="${item.key}" aria-label="查看${esc(item.title)}详情">
        <img src="${img.poster(item.poster)}" alt="">
      </button>
      <div class="os-copy">
        <small>第 ${level} 关　·　${winner?"最佳影片":"最佳影片提名"}</small>
        <h2>${esc(item.title)}</h2>
        <p>${esc(item.original)} · ${item.year}</p>
        <div class="os-actions">
          <button type="button" class="os-mark" ${done?'data-open="'+item.key+'"':'data-mark="'+item.key+'"'}>${done?"✓ 已通关":"看过，通关"}</button>
          <button type="button" data-open="${item.key}">详情</button>
        </div>
      </div>
    </article>
  </div>`;
}

const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
export function mountChallenge(root, store, toast) {
  let selected = null;
  let viewer, focus;
  let previous;
  let list = false;
  const media = globalThis.matchMedia?.("(max-width: 600px)") || {matches:false};
  media.addEventListener?.("change", () => { if (!root.hidden) render(); });
  let last = "";
  const choose = i => {
    focus = null;
    selected = Math.max(0, Math.min(editions.length - 1, i));
    render();
    root.querySelector(".os-controls").scrollIntoView({block:"nearest"});
  };
  function render() {
    if (viewer !== store.ns) { viewer = store.ns; selected = null; focus = null; previous = null; list = false; last = ""; }
    const {seen,next,counts,complete} = progress(store.all());
    // 从影片详情里标记看过，也要推进地图并展示本届奖杯。
    const earned = previous && seen.size === previous.size+1
      ? [...seen].find(key=>!previous.has(key)) : null;
    previous = seen;
    if (earned && earned === focus) focus = null;
    const current = next ? editions.findIndex(e => e.number === next.number) : 0;
    const index = selected ?? current;
    const signature = [index,focus,list,media.matches].join(":")+":"+[...seen].sort().join(",");
    if (last === signature) return;
    const edition = editions[index];
    const finished = counts[index] === edition.films.length;
    const film = edition.films.find(f=>f.item.key===focus) ||
      edition.films.find(f=>!seen.has(f.item.key)) || edition.films[0];
    const options = editions.map((e,i) =>
      `<option value="${i}" ${i===index?"selected":""}>${counts[i]===e.films.length?"★ ":""}第 ${e.number} 届 · ${e.year}　${counts[i]}/${e.films.length}</option>`
    ).join("");
    root.innerHTML = `
      <header class="os-head">
        <div>
          <div class="os-kicker">奥斯卡最佳影片　 /　${editions.length} 届</div>
          <h1>星光之路</h1>
        </div>
        <div class="os-score">
          <div class="os-meter"><strong>${star} ${seen.size} <small>/ ${films.length}</small></strong><span>${trophy} ${complete} 届集齐</span></div>
          <progress max="${films.length}" value="${seen.size}" aria-label="总闯关进度"></progress>
        </div>
      </header>
      <div class="os-controls">
        <button type="button" aria-label="更新一届" data-go="${index-1}" ${index===0?"disabled":""}>${chevron}</button>
        <select aria-label="选择颁奖届次">${options}</select>
        <button type="button" aria-label="更早一届" data-go="${index+1}" ${index===editions.length-1?"disabled":""}>${chevron}</button>
        <button type="button" data-mode>${list?"关卡地图":"切换片单"}</button>
      </div>
      ${finished ? `<div class="os-win" role="status">${trophy}<strong>${next?"第 "+edition.number+" 届已集齐":"全部通关 · 观影大满贯"}</strong>
        ${next?`<button type="button" data-go="${current}">继续第 ${next.level} 关 →</button>`:""}</div>` : ""}
      ${list ? filmList(edition,seen) : gameBoard(edition,seen,film,media.matches)}
      <div class="os-end">
        <span>看过一部点亮一颗星，集齐本届赢得奖杯。片库自动同步。</span>
        ${index < editions.length-1 ? `<button type="button" data-go="${index+1}">前往第 ${edition.number-1} 届　→</button>` : ""}
      </div>`;
    last = signature;
    if (earned) root.querySelector('[data-level="'+earned+'"]')?.classList.add("os-earned");
    for (const image of root.querySelectorAll("img")) {
      image.onerror = () => { image.style.visibility = "hidden"; };
    }
  }
  root.addEventListener("change", e => {
    if (e.target.matches("select")) {
      choose(Number(e.target.value));
      root.querySelector("select").focus({preventScroll:true});
    }
  });
  root.addEventListener("click", e => {
    const button = e.target.closest("button");
    if (!button || button.disabled) return;
    if (button.dataset.mark && e.detail > 1) return;
    if (button.hasAttribute("data-mode")) {
      list = !list;
      render();
      root.querySelector("[data-mode]").focus({preventScroll:true});
    } else if (button.dataset.level) {
      selected = editions.findIndex(ed => ed.number === byKey.get(button.dataset.level).number);
      focus = button.dataset.level;
      render();
      root.querySelector(".os-node[aria-pressed=true]").focus({preventScroll:true});
      if (media.matches) root.querySelector(".os-mission").scrollIntoView({block:"nearest"});
    } else if (button.dataset.go !== undefined) {
      choose(Number(button.dataset.go));
    } else if (button.dataset.mark) {
      const film = byKey.get(button.dataset.mark);
      if (!film || store.get(film.item.key)?.status === "watched") return;
      const edition = editions.find(ed => ed.number === film.number);
      const finished = edition.films.every(f => f===film || store.get(f.item.key)?.status === "watched");
      selected = editions.indexOf(edition);
      focus = null;
      store.toggle(film.item,"watched");
      render();
      const {next} = progress(store.all());
      toast(!next ? "全部通关！" : finished ? "第 "+film.number+" 届已集齐" : "第 "+film.level+" 关完成","ok");
      if (finished) root.scrollIntoView({block:"start"});
      else if (!list) root.querySelector(".os-node[aria-pressed=true]")?.focus({preventScroll:true});
    }
  });
  return render;
}
