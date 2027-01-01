// Calendar arithmetic in UTC keeps adjacent local dates one tick apart across DST.
const DAY = 86400000;
const dayNumber = day => Date.parse(day + "T00:00:00Z") / DAY;
const short = day => +day.slice(5,7) + "月" + +day.slice(8) + "日";
const full = day => day.slice(0,4) + "年" + short(day);
const score = e => (e.favorite ? 12 : 0) + (e.rating || 0);

export function groupFilms(rows, scale, spacing) {
  const groups = [];
  for (const row of rows) {
    const {day, film} = row;
    const month = day.slice(0,7);
    const at = dayNumber(scale === "year" ? month + "-15" : day);
    if (!Number.isFinite(at)) continue;
    let g = groups.at(-1);
    if (!g || (scale === "year" ? g.month !== month : at - g.at >= spacing)) {
      g = {at, month, start:day, cover:film, rows:[]};
      groups.push(g);
    }
    g.end = day;
    g.rows.push(row);
    if (Boolean(film.poster) === Boolean(g.cover.poster) ? score(film) > score(g.cover) : film.poster) g.cover = film;
  }
  return groups;
}

function caption(g, scale) {
  if (scale === "year") return g.month.slice(0,4) + "年" + +g.month.slice(5) + "月";
  return full(g.start) + (g.end === g.start ? "" : " – " +
    (g.end.slice(0,4) === g.start.slice(0,4) ? short(g.end) : full(g.end)));
}

function element(parent, tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  parent.append(node);
  return node;
}

export function createTimeline(host, viewingDay, posterURL, openDetail) {
  host.innerHTML = `
    <div class="tl-head">
      <div><small>观影时间线</small><h2></h2></div>
      <div role="group" class="segmented" aria-label="时间尺度">
        <button class="seg" data-scale="week">周</button>
        <button class="seg" data-scale="month">月</button>
        <button class="seg" data-scale="year">年</button>
      </div>
    </div>
    <div class="tl-track" tabindex="0" aria-label="左右滑动浏览海报，方向键切换，回车打开">
      <div class="tl-strip"><div class="tl-ticks" aria-hidden="true"></div></div>
    </div>
    <div class="tl-foot">
      <button class="tl-info"><strong></strong><small></small></button>
      <button class="tl-latest">最近</button>
      <button class="tl-prev" aria-label="上一组">‹</button>
      <button class="tl-next" aria-label="下一组">›</button>
    </div>
    <div class="tl-stack" hidden>
      <div><strong></strong><button class="tl-close">收起</button></div>
      <div class="tl-items"></div>
    </div>`;
  const $ = sel => host.querySelector(sel);
  const track = $(".tl-track"), strip = $(".tl-strip"), stack = $(".tl-stack");
  const scales = host.querySelectorAll("[data-scale]");
  let rows = [], groups = [], scale = "month", width, unit, origin, active = -1, frame;
  let selected, tickCenter, pointer, dragged = false;
  const visible = new Map();
  const offset = i => (groups[i].at - origin) * unit;
  const x = day => (day - origin) * unit + width/2 + "px";
  function nearest(center) {
    let l = 0, r = groups.length - 1;
    while (l < r) {
      const mid = (l+r) >> 1;
      if (offset(mid) + offset(mid+1) < center * 2) l = mid+1;
      else r = mid;
    }
    return l;
  }
  function cover(button, film) {
    element(button, "span", "tl-fallback", film.title);
    if (!film.poster) return;
    const image = element(button, "img", "");
    image.alt = "";
    image.draggable = false;
    image.onerror = () => image.remove();
    image.src = posterURL(film.poster);
  }
  function drawTicks(center) {
    if (Math.abs(center - tickCenter) < width/2) return;
    tickCenter = center;
    const ticks = $(".tl-ticks");
    ticks.replaceChildren();
    const from = origin + Math.floor((center-width*1.2)/unit);
    const to = origin + Math.ceil((center+width*1.2)/unit);
    for (let n=from; n<=to; n++) {
      const date = new Date(n * DAY);
      const d = date.getUTCDate(), m = date.getUTCMonth()+1;
      if (scale === "year" && d !== 1) continue;
      const label = d === 1 ? (m === 1 ? date.getUTCFullYear()+"年" : m+"月") :
        scale === "week" || (d % 5 === 0 && d <= 25) ? d : "";
      const tick = element(ticks, "span", label ? "major" : "", label);
      tick.style.left = x(n);
    }
  }
  function render() {
    frame = 0;
    if (!width || !groups.length || !track.clientWidth) return;
    const center = track.scrollLeft;
    drawTicks(center);
    const first = nearest(center-width), last = nearest(center+width);
    for (const [i, node] of visible) {
      if (i < first || i > last) { node.remove(); visible.delete(i); }
    }
    for (let i=first; i<=last; i++) {
      if (visible.has(i)) continue;
      const g = groups[i], count = g.rows.length;
      const node = element(strip, "button", "tl-film " + (i%2 ? "lower" : "upper"));
      node.style.left = x(g.at);
      node.tabIndex = -1; // the track provides keyboard navigation, including off-screen dates
      node.setAttribute("aria-label", caption(g,scale)+" · "+g.cover.title+(count>1 ? " 等 "+count+" 部" : ""));
      cover(node, g.cover);
      if (count>1) element(node, "b", "tl-count", count+" 部");
      element(node, "i", "tl-pin");
      node.onclick = () => { go(i, false); openGroup(); };
      visible.set(i,node);
    }
    const i = nearest(center);
    const date = new Date(Math.round(origin + center/unit) * DAY);
    const title = date.getUTCFullYear() + " 年" + (scale === "year" ? "" : " " + (date.getUTCMonth()+1) + " 月");
    if ($("h2").textContent !== title) $("h2").textContent = title;
    if (active === i) return;
    visible.get(active)?.removeAttribute("aria-current");
    active = i;
    visible.get(i)?.setAttribute("aria-current","true");
    const g = groups[i], film = g.cover, many = g.rows.length > 1;
    if (!g.rows.some(r=>r.film.key === selected)) selected = film.key;
    $(".tl-info strong").textContent = film.title + (many ? " 等 " + g.rows.length + " 部" : "") + "  ›";
    $(".tl-info small").textContent = caption(g,scale) + (!many && film.rating ? " · ★ "+film.rating : "");
    $(".tl-prev").disabled = !i;
    $(".tl-next").disabled = i === groups.length-1;
    $(".tl-latest").hidden = $(".tl-next").disabled;
  }
  function go(i, smooth = true) {
    if (!groups[i]) return;
    const left = offset(i);
    const animate = smooth && Math.abs(left-track.scrollLeft) < width*2 && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    track.scrollTo({left, behavior:animate ? "smooth" : "instant"});
    if (!animate) render();
  }
  function layout() {
    width = track.clientWidth;
    if (!width || !rows.length) return;
    const week = scale === "week", year = scale === "year";
    const size = Math.round(Math.min(week ? 114 : year ? 80 : 96, Math.max(week ? 90 : 66, width/8.3)));
    unit = Math.max(week ? 60 : year ? 1.65 : 14, width / (week ? 8 : year ? 365 : 32));
    const span = dayNumber(rows.at(-1).day) - dayNumber(rows[0].day);
    if (span > 0) unit = Math.min(unit, 15000000/span);
    groups = groupFilms(rows, scale, Math.max(1,Math.ceil((size+20)/(2*unit))));
    if (!groups.length) return;
    origin = groups[0].at;
    active = -1;
    tickCenter = NaN;
    for (const node of visible.values()) node.remove();
    visible.clear();
    host.style.setProperty("--cover",size+"px");
    strip.style.width = Math.ceil(width + offset(groups.length-1)) + "px";
    for (const b of scales) b.setAttribute("aria-pressed",String(scale === b.dataset.scale));
    const index = groups.findIndex(g=>g.rows.some(r=>r.film.key === selected));
    go(index < 0 ? groups.length-1 : index,false);
  }
  function openGroup() {
    const g = groups[active];
    if (!g) return;
    if (g.rows.length === 1) {
      openDetail(g.cover.key);
      return;
    }
    $(".tl-stack strong").textContent = caption(g,scale) + " · " + g.rows.length + " 部";
    const items = $(".tl-items");
    items.replaceChildren();
    for (const {day,film} of g.rows) {
      const button = element(items,"button","tl-row");
      button.dataset.open = film.key;
      const art = element(button,"span","tl-mini");
      cover(art,film);
      element(button,"span","",film.title);
      element(button,"small","",short(day));
      button.onclick = () => { selected = film.key; stack.hidden = true; track.focus({preventScroll:true}); };
    }
    stack.hidden = false;
    items.scrollTop = 0;
    $(".tl-close").focus({preventScroll:true});
  }
  $(".tl-close").onclick = () => { stack.hidden = true; track.focus({preventScroll:true}); };
  $(".tl-info").onclick = openGroup;
  $(".tl-prev").onclick = () => go(active-1);
  $(".tl-next").onclick = () => go(active+1);
  $(".tl-latest").onclick = () => go(groups.length-1);
  for (const b of scales) b.onclick = () => { scale = b.dataset.scale; layout(); };
  host.onkeydown = e => {
    if (!stack.hidden && e.key === "Escape") return $(".tl-close").click();
    if (e.target !== track) return;
    const target = {ArrowLeft:active-1, ArrowRight:active+1, Home:0, End:groups.length-1}[e.key];
    if (target !== undefined) { e.preventDefault(); go(target); }
    if (e.key === "Enter") openGroup();
  };
  track.onscroll = () => { if (!frame) frame = requestAnimationFrame(render); };
  track.onpointerdown = e => {
    dragged = false;
    if (e.pointerType === "mouse" && e.button === 0) pointer = {x:e.clientX, left:track.scrollLeft};
  };
  track.onpointermove = e => {
    if (!pointer || !(e.buttons & 1)) return;
    const delta = e.clientX - pointer.x;
    if (!dragged && Math.abs(delta) < 5) return;
    if (!dragged) track.setPointerCapture(e.pointerId);
    dragged = true;
    track.scrollLeft = pointer.left - delta;
  };
  track.onpointerup = track.onpointercancel = () => { pointer = null; };
  track.onpointerleave = () => { if (!dragged) pointer = null; };
  track.addEventListener("click", e => { if (dragged && e.detail) e.stopPropagation(); },true);
  new ResizeObserver(() => { if (track.clientWidth && width !== track.clientWidth) layout(); }).observe(track);
  return {
    update(entries, focusFilm) {
      if (focusFilm) selected = focusFilm;
      rows = entries.map(film=>({film, day:viewingDay(film)}))
        .sort((a,b)=>a.day.localeCompare(b.day) || a.film.key.localeCompare(b.film.key));
      stack.hidden = true;
      layout();
    }
  };
}
