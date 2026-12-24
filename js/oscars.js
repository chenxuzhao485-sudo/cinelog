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

const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>';
export function mountChallenge(root, store, toast) {
  let selected = null;
  let viewer;
  let last = "";
  const choose = i => {
    selected = Math.max(0, Math.min(editions.length - 1, i));
    render();
    root.querySelector(".os-controls").scrollIntoView({block:"nearest"});
  };
  function render() {
    if (viewer !== store.ns) { viewer = store.ns; selected = null; last = ""; }
    const {seen,next,counts,complete} = progress(store.all());
    const current = next ? editions.findIndex(e => e.number === next.number) : 0;
    const index = selected ?? current;
    const signature = index+":"+[...seen].sort().join(",");
    if (last === signature) return;
    const edition = editions[index];
    const finished = counts[index] === edition.films.length;
    const options = editions.map((e,i) =>
      `<option value="${i}" ${i===index?"selected":""}>第 ${e.number} 届 · ${e.year}　${counts[i]}/${e.films.length}</option>`
    ).join("");
    root.innerHTML = `
      <header class="os-hero">
        <div class="os-intro">
          <div class="os-kicker">观影挑战　 /　${editions.length} 届</div>
          <h1>奥斯卡最佳影片</h1>
          <p>从新到旧，获奖与提名都算。每看完一部，过一关。</p>
          <div class="os-meter"><strong>${seen.size} <small>/ ${films.length} 关</small></strong><span>已集齐 ${complete} 届</span></div>
          <progress max="${films.length}" value="${seen.size}" aria-label="总闯关进度"></progress>
        </div>
        ${next ? `<button type="button" class="os-next" data-next>
          <img alt="" src="${img.poster(next.item.poster,"w185")}">
          <span><small>下一关　·　第 ${next.number} 届</small>
          <strong>${esc(next.item.title)}</strong>
          <span>${index===current?"查看详情":"回到当前关"}　→</span></span>
        </button>` : '<strong class="os-finale">全部通关 · 观影大满贯</strong>'}
      </header>
      <div class="os-controls">
        <button type="button" aria-label="更新一届" data-go="${index-1}" ${index===0?"disabled":""}>${chevron}</button>
        <select aria-label="选择颁奖届次">${options}</select>
        <button type="button" aria-label="更早一届" data-go="${index+1}" ${index===editions.length-1?"disabled":""}>${chevron}</button>
        <span>${finished?"本届已集齐":"本届还差 "+(edition.films.length-counts[index])+" 部"}</span>
      </div>
      <div class="os-grid">${edition.films.map(({item,level,winner}) => {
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
      }).join("")}</div>
      <div class="os-end">
        <span>进度与片库同步，可在影片详情中修改标记。</span>
        ${index < editions.length-1 ? `<button type="button" data-go="${index+1}">前往第 ${edition.number-1} 届　→</button>` : ""}
      </div>`;
    last = signature;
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
    if (button.hasAttribute("data-next")) {
      const {next} = progress(store.all());
      if (!next) return;
      const current = editions.findIndex(ed => ed.number === next.number);
      if (selected !== null && selected !== current) choose(current);
      else root.querySelector('[data-open="'+next.item.key+'"]').click();
    } else if (button.dataset.go !== undefined) {
      choose(Number(button.dataset.go));
    } else if (button.dataset.mark) {
      const film = byKey.get(button.dataset.mark);
      if (!film || store.get(film.item.key)?.status === "watched") return;
      const edition = editions.find(ed => ed.number === film.number);
      const finished = edition.films.every(f => f===film || store.get(f.item.key)?.status === "watched");
      if (finished) selected = null;
      store.toggle(film.item,"watched");
      render();
      const {next} = progress(store.all());
      toast(!next ? "全部通关！" : finished ? "第 "+film.number+" 届已集齐" : "第 "+film.level+" 关完成","ok");
      if (finished) root.scrollIntoView({block:"start"});
    }
  });
  return render;
}
