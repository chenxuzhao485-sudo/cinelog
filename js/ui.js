/* 渲染层：刷片卡片、海报墙卡片、详情弹窗、演员页、统计、Toast */

import { escapeHtml, fmtNum } from "./util.js";
import { img } from "./tmdb.js";
import { kindLabel } from "./kind.js";
import { inProgress, watchState } from "./store.js";
import { brandsOf, platformsOf } from "./brands.js";



/* TMDB 的 status / job 字段永远返回英文，这里统一转成中文 */
const STATUS_ZH = {
  Released: "已上映",
  "In Production": "拍摄中",
  "Post Production": "后期制作",
  Planned: "已立项",
  "In Development": "开发中",
  Canceled: "已取消",
  Rumored: "传闻",
  Pilot: "试播集",
  "Returning Series": "连载中",
  Ended: "已完结",
};

const JOB_ZH = {
  Director: "导演",
  Writer: "编剧",
  Screenplay: "编剧",
  Story: "故事",
  Novel: "原著",
  Characters: "角色",
  Producer: "制片人",
  "Executive Producer": "执行制片",
  "Co-Producer": "联合制片",
  "Casting": "选角",
  "Director of Photography": "摄影指导",
  Camera: "摄影",
  "Original Music Composer": "配乐",
  "Music": "音乐",
  Editor: "剪辑",
  "Production Design": "美术指导",
  "Art": "美术",
  "Costume Design": "服装设计",
  "Makeup": "化妆",
  Sound: "音效",
  "Visual Effects": "视觉特效",
  "Stunts": "特技",
  Actor: "演员",
};

const zh = (map, value) => (value ? map[value] || value : "");

/** 评分档位：高分绿、中段金、低分灰 */
const scoreTier = (vote) => (vote >= 8 ? "high" : vote >= 6.5 ? "mid" : "low");

/** 刷片背景图：给手机上换成 w780，别一上来就下 1280 */
const backdropSrcset = (path) =>
  path && !String(path).startsWith("http")
    ? ` srcset="${escapeHtml(img.backdrop(path, "w780"))} 780w, ${escapeHtml(img.backdrop(path, "w1280"))} 1280w" sizes="100vw"`
    : "";

const metaJoin = (parts) =>
  parts.filter(Boolean).join('<span class="dot">·</span>');

function runtimeLabel(item) {
  if (item.type === "tv") {
    const seasons = item.seasons ? `${item.seasons} 季` : "";
    const episodes = item.episodes ? `${item.episodes} 集` : "";
    return [seasons, episodes].filter(Boolean).join(" ");
  }
  if (!item.runtime) return "";
  return `${item.runtime} 分钟`;
}

function genreNamesOf(item, genreName) {
  const ids = item.genreIds || (item.genres || []).map((g) => g.id);
  return ids.map((id) => genreName?.[id] || (item.genres || []).find((g) => g.id === id)?.name).filter(Boolean);
}

/* ---------------- 刷片卡片 ---------------- */

// undefined 表示忽略操作，null 沿用原有的撤销想看流程。
export function feedDecision(book, item, action) {
  if (!["want", "dislike", "undecided"].includes(action)) return;
  for (const key of [item.key, item.anilistKey]) {
    if (key && (book.intent(key)?.direction === "reject" || book.confirmed[key]?.direction === "reject")) return;
  }
  return action === "want" && book.intent(item.key)?.direction === "want" ? null : action;
}

export function feedCardHtml(card, { genreName = {}, first = false } = {}) {
  const item = card.item;
  const genres = genreNamesOf(item, genreName);
  const kicker = [kindLabel(item), item.year || "", runtimeLabel(item)]
    .filter(Boolean)
    .join(" · ");

  const meta = metaJoin([
    item.vote ? `<span class="score-pill score-pill--${scoreTier(item.vote)}">★ ${item.vote.toFixed(1)}</span>` : "",

    ...genres.slice(0, 3).map((g) => `<span class="chip chip--static">${escapeHtml(g)}</span>`),
  ]);

  const reasons = (card.reasons || []).slice(0,1)
    .map((r) => `<span class="reason">${escapeHtml(r)}</span>`)
    .join("");

  return `
<article class="feed-card" data-key="${escapeHtml(item.key)}" data-act="detail">
  <div class="feed-card__bg">
    ${item.backdrop ? `<img ${first?'fetchpriority="high"':'loading="lazy"'} src="${escapeHtml(img.backdrop(item.backdrop, "w1280"))}"${backdropSrcset(item.backdrop)} alt="" decoding="async" onerror="this.closest('.feed-card').querySelector('.feed-card__poster').hidden=false" />` : ""}
  </div>
  <div class="feed-card__inner">
    <div class="feed-card__poster" ${item.backdrop ? "hidden" : ""}>
      ${item.poster ? `<img src="${escapeHtml(img.poster(item.poster, "w342"))}" alt="${escapeHtml(item.title)} 海报" loading="lazy" decoding="async" onerror="this.style.opacity=0" />` : ""}
    </div>
    <div class="feed-card__info">
      <div class="feed-card__kicker">${escapeHtml(kicker)}</div>
      <small class="intent-notice" data-notice>${escapeHtml(card.notice || "")}</small>
      <h2 class="feed-card__title">${escapeHtml(item.title)}</h2>
      ${item.original && item.original !== item.title ? `<div class="feed-card__orig">${escapeHtml(item.original)}</div>` : ""}
      <div class="feed-card__meta">${meta}</div>
      ${reasons ? `<div class="feed-card__reasons">${reasons}</div>` : ""}
      ${item.overview ? `<p class="feed-card__overview">${escapeHtml(item.overview)}</p>` : ""}
    </div>
  </div>
  <div class="feed-card__rail">
    <button class="rail-btn rail-btn--wish" data-act="want" type="button" aria-label="想看">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.3s-7.3-4.6-7.3-9.8A4.4 4.4 0 0 1 12 7.3a4.4 4.4 0 0 1 7.3 3.2c0 5.2-7.3 9.8-7.3 9.8Z"/></svg>
      <span>想看</span>
    </button>
    <button class="rail-btn" data-act="dislike" type="button" aria-label="不想看">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      <span>不想看</span>
    </button>
    <button class="rail-btn" data-act="watched" type="button" aria-label="看过">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 13 4.6 4.6L19 7"/></svg>
      <span>看过</span>
    </button>
    <button class="rail-btn" data-act="undecided" type="button" aria-label="不知道">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8 12h8"/></svg>
      <span>不知道</span>
    </button>
  </div>
</article>`.trim();
}

/* ---------------- 海报墙卡片 ---------------- */

export function gridCardHtml(item, { entry = null, genreName = {}, library = false } = {}) {
  const badges = [];
  const active = inProgress(entry), paused = watchState(entry) === "paused";
  if (active) {
    const p = entry.progress;
    const position = entry.type === "tv" ? (p.episode ? " S"+p.season+"E"+p.episode : "") : (p.minutes ? " "+p.minutes+" 分" : "");
    badges.push(`<span class="badge badge--progress">${paused?"已暂停":"在看"}${escapeHtml(position)}</span>`);
  } else if (entry?.status === "watched") badges.push('<span class="badge badge--watched">已看</span>');
  else if (entry?.status === "wish") badges.push('<span class="badge badge--wish">想看</span>');
  const quick = active ? (paused ? "恢复观看" : "暂停观看") : entry?.status === "wish" ? "开始观看" : "";
  if (entry?.rating > 0) badges.push(`<span class="badge badge--score">${entry.rating} 分</span>`);

  // AniList 条目的 genre id 与 TMDB 不通用，直接标「动漫」
  const fromAniList = String(entry?.key || item.key || "").startsWith("anilist:");
  const genres = fromAniList ? ["动漫"] : genreNamesOf(item, genreName);
  const meta = metaJoin([    item.year ? String(item.year) : "",
    escapeHtml(kindLabel(item)),
    item.vote ? `<span class="score-pill score-pill--${scoreTier(item.vote)}">★ ${item.vote.toFixed(1)}</span>` : "",
    genres[0] ? escapeHtml(genres[0]) : "",
  ]);

  return `
<article class="card" data-act="open" data-key="${escapeHtml(item.key)}" tabindex="0"
         role="button" aria-label="${escapeHtml(item.title)} 详情">
  <div class="card__poster">
    <div class="card__noposter">暂无海报</div>
    ${item.poster ? `<img src="${escapeHtml(img.poster(item.poster, "w342"))}" alt="${escapeHtml(item.title)} 海报" loading="lazy" onerror="this.classList.add('broken')" />` : ""}
    <div class="card__badges">${badges.join("")}</div>
    <div class="card__actions">
      <button class="mini-btn" data-act="watched" data-on="${entry?.status === "watched" ? 1 : 0}" type="button">${entry?.status === "watched" ? "取消看过" : "看过"}</button>
      <button class="mini-btn" data-act="wish" data-on="${entry?.status === "wish" ? 1 : 0}" type="button">想看</button>
    </div>
  </div>
  <div class="card__body">
    <div class="card__title">${escapeHtml(item.title)}</div>
    <div class="card__meta">${meta}</div>
    ${library && quick ? `<button class="mini-btn watch-quick" type="button" data-act="progress">${quick}</button>` : ""}
  </div>
</article>`.trim();
}

export function skeletonCards(count = 10) {
  return Array.from({ length: count }, () => '<div class="skeleton skeleton--card"></div>').join("");
}

/* ---------------- 详情弹窗 ---------------- */

export function detailHtml(details, entry, { genreName = {} } = {}) {
  const genres = (details.genres || []).map((g) => g.name).filter(Boolean);
  const meta = metaJoin([
    details.year ? String(details.year) : "",
    runtimeLabel(details) ? escapeHtml(runtimeLabel(details)) : "",
    details.vote ? `<span class="score-pill score-pill--${scoreTier(details.vote)}">★ ${details.vote.toFixed(1)}</span>` : "",
    details.votes ? `${fmtNum(details.votes)} 人评` : "",
    details.status ? escapeHtml(zh(STATUS_ZH, details.status)) : "",
  ]);

  const status = entry?.status || "";
  const rating = entry?.rating || 0;
  const progress = entry?.progress || { season: 1, episode: 0 };

  const links = [
    details.imdb
      ? `<a class="btn btn--small btn--ghost" href="https://www.imdb.com/title/${escapeHtml(details.imdb)}" target="_blank" rel="noopener">IMDb</a>`
      : "",
    details.key?.startsWith("anilist:")
      ? `<a class="btn btn--small btn--ghost" href="https://anilist.co/anime/${Number(details.id)}" target="_blank" rel="noopener">AniList</a>`
      : `<a class="btn btn--small btn--ghost" href="https://www.themoviedb.org/${details.type}/${details.id}" target="_blank" rel="noopener">TMDB</a>`,
  ]
    .filter(Boolean)
    .join("");

  return `
<div class="detail">
  <div class="detail__hero">
    <div class="detail__backdrop">
      ${details.backdrop ? `<img src="${escapeHtml(img.backdrop(details.backdrop, "w1280"))}" alt="" />` : ""}
    </div>
    <div class="detail__head">
      <div class="detail__poster">
        ${details.poster ? `<img src="${escapeHtml(img.poster(details.poster, "w342"))}" alt="${escapeHtml(details.title)} 海报" />` : ""}
      </div>
      <div class="detail__titles">
        <h2>${escapeHtml(details.title)}</h2>
        ${details.original && details.original !== details.title ? `<div class="detail__orig">${escapeHtml(details.original)}</div>` : ""}
        <div class="detail__metaline">${meta}</div>
        <div class="row" style="margin-top:4px">${genres
          .slice(0, 5)
          .map((g) => `<span class="chip chip--static">${escapeHtml(g)}</span>`)
          .join("")}</div>
        ${
          platformsOf(details).length || brandsOf(details).length
            ? `<div class="row detail__brands" style="margin-top:6px">${[
                ...platformsOf(details).map(
                  (p) =>
                    `<button class="chip chip--platform" type="button" data-net-id="${escapeHtml(String(p.networkId))}" data-net-label="${escapeHtml(p.label)}">${escapeHtml(p.label)}</button>`,
                ),
                ...brandsOf(details).map((b) =>
                  b.keywordId
                    ? `<button class="chip chip--brand" type="button" data-kw-id="${escapeHtml(String(b.keywordId))}" data-kw-label="${escapeHtml(b.label)}">${escapeHtml(b.label)}</button>`
                    : `<span class="chip chip--brand" title="该出品方暂无筛选索引">${escapeHtml(b.label)}</span>`,
                ),
              ].join("")}</div>`
            : ""
        }
        <div class="row" style="margin-top:8px">${links}</div>
      </div>
    </div>
  </div>

  <div class="detail__body">
    <div class="mylog" data-log="${escapeHtml(details.key)}">
      <div class="mylog__row">
        <span class="mylog__label">标记</span>
        <button class="mini-btn" data-status="watched" data-on="${status === "watched" ? 1 : 0}" type="button">看过</button>
        <button class="mini-btn" data-status="wish" data-on="${status === "wish" ? 1 : 0}" type="button">想看</button>
        <button class="mini-btn" data-status="skipped" data-on="${status === "skipped" ? 1 : 0}" type="button">没兴趣</button>
        <button class="mini-btn" data-favorite type="button">收藏</button>
        <button class="mini-btn" data-status="clear" type="button">清除</button>
      </div>

      <div class="mylog__row viewing-day" hidden>
        <label>观影日期 <input type="date" data-viewed-on min="0001-01-01" /></label>
        <span data-added-on></span>
        <button type="button" class="mini-btn" data-reset-day>恢复入库日</button>
      </div>
      <details class="rating-fold"><summary>我的评分 · <span class="rating-num" data-rating-num>${rating > 0 ? `${rating} 分` : "未评"}</span></summary>
      <div class="mylog__row">
        <input aria-label="我的评分" class="rating-range" type="range" min="0" max="10" step="1" value="${rating}" data-rating />
      </div></details>

      <div class="mylog__row">
        <span class="mylog__label" data-watch-label>进度</span>
        <button class="mini-btn" type="button" data-watch>开始观看</button>
        <button class="mini-btn" type="button" data-complete hidden>标记完成</button>
      </div>
      <div class="mylog__row" data-position hidden>
        ${details.type === "tv" ? `
          <label>第 <input class="input" type="number" min="1" value="${progress.season || 1}" data-season /> 季</label>
          <label>第 <input class="input" type="number" min="0" value="${progress.episode || 0}" data-episode /> 集</label>`
          : `<label>看到第 <input class="input" type="number" min="0" value="${progress.minutes || 0}" data-minutes /> 分钟</label>`}
        <button class="mini-btn" type="button" data-save-position>保存进度</button>
      </div>


    </div>

    ${details.tagline ? `<p class="detail__orig" style="margin:0">“${escapeHtml(details.tagline)}”</p>` : ""}
    ${details.overview ? `<p class="overview">${escapeHtml(details.overview)}</p>` : '<p class="overview" style="color:var(--muted-2)">暂无简介。</p>'}

    ${castHtml(details.cast)}
    ${crewHtml(details.creators, details.crewDir)}
    ${miniListHtml(details.recommendations, "看过这部的人还看了")}
    ${miniListHtml(details.similar, "相似作品")}
    <div class="mylog">      <details>
        <summary style="font-size:12.5px;color:var(--muted-2);cursor:pointer">私人笔记</summary>
        <textarea data-note placeholder="写点什么，比如为什么想看 / 在哪看的…">${escapeHtml(entry?.note || "")}</textarea>
      </details></div>
  </div>
</div>`;
}

export function castHtml(list) {
  if (!list?.length) return "";
  return `
  <div class="detail__section">
    <h3>主演</h3>
    <div class="cast">
      ${list
        .slice(0, 16)
        .map(
          (p) => `
        <div class="cast__item" data-person="${p.id}" role="button" tabindex="0">
          ${
            p.profile
              ? `<img class="cast__photo" src="${escapeHtml(img.profile(p.profile, "w185"))}" alt="${escapeHtml(p.name)}" loading="lazy" onerror="this.style.visibility='hidden'" />`
              : '<div class="cast__photo"></div>'
          }
          <div class="cast__name">${escapeHtml(p.name)}</div>
          <div class="cast__role">${escapeHtml(p.character || "")}</div>
        </div>`,
        )
        .join("")}
    </div>
  </div>`;
}

export function crewHtml(creators, crew) {
  const people = [...(creators || []), ...(crew || [])].filter(
    (p, i, arr) => p.id && arr.findIndex((x) => x.id === p.id) === i,
  );
  if (!people.length) return "";
  return `
  <div class="detail__section">
    <h3>主创</h3>
    <div class="row">
      ${people
        .slice(0, 8)
        .map(
          (p) =>
            `<button class="chip" data-person="${p.id}" type="button">${escapeHtml(p.name)}${
              p.job ? ` <span style="opacity:.55">· ${escapeHtml(zh(JOB_ZH, p.job))}</span>` : ""
            }</button>`,
        )
        .join("")}
    </div>
  </div>`;
}

export function miniListHtml(items, title) {
  if (!items?.length) return "";
  return `
  <div class="detail__section">
    <h3>${escapeHtml(title)}</h3>
    <div class="similar">
      ${items
        .slice(0, 12)
        .map(
          (it) => `
        <div class="mini-poster" data-open="${escapeHtml(it.key)}" role="button" tabindex="0">
          ${
            it.poster
              ? `<img src="${escapeHtml(img.poster(it.poster, "w185"))}" alt="${escapeHtml(it.title)}" loading="lazy" />`
              : '<div class="mini-ph"></div>'
          }
          <span>${escapeHtml(it.title)}</span>
        </div>`,
        )
        .join("")}
    </div>
  </div>`;
}

export function personHeadHtml(person, count = 0) {
  const sub = [
    person.dept ? ({ Acting: "演员", Directing: "导演", Writing: "编剧", Production: "制片" }[person.dept] || person.dept) : "",
    person.birthday ? `${person.birthday} 生` : "",
    person.place || "",
    count ? `${count} 部作品` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return `
  <div class="person-head__photo-wrap">
    ${
      person.profile
        ? `<img class="person-head__photo" src="${escapeHtml(img.profile(person.profile, "w185"))}" alt="${escapeHtml(person.name)}" />`
        : '<div class="person-head__photo"></div>'
    }
  </div>
  <div class="person-head__meta">
    <div class="person-head__name">${escapeHtml(person.name)}</div>
    <div class="person-head__sub">${escapeHtml(sub)}</div>
  </div>`;
}

export function statsHtml(counts, genreName = {}) {
  const watched = counts.watched || 0;
  const { movie = 0, tv = 0, anime = 0 } = counts.byKind || {};
  const sum = Math.max(1, movie + tv + anime);
  const share = (n) => (n > 0 ? Math.max(3, Math.round((n / sum) * 100)) : 0);

  const top = (counts.genres || [])
    .slice(0, 5)
    .map(([id, n]) => ({ name: genreName[id] || `#${id}`, n }));
  const maxTop = Math.max(1, ...top.map((t) => t.n));

  const tasteRows = top.length
    ? top
        .map(
          (t) => `<div class="taste-row">
            <span>${escapeHtml(t.name)}</span>
            <i><b style="width:${Math.round((t.n / maxTop) * 100)}%"></b></i>
            <em>${t.n}</em>
          </div>`,
        )
        .join("")
    : '<div class="stat__hint">还没标记过，先去刷片</div>';

  return `
<div class="stat stat--hero">
  <div class="stat__kicker">看过</div>
  <div class="stat__xl">${watched}</div>
  <div class="stat-bar" role="img" aria-label="看过构成：电影 ${movie}，剧集 ${tv}，动漫 ${anime}">
    <i class="is-movie" style="width:${share(movie)}%"></i>
    <i class="is-tv" style="width:${share(tv)}%"></i>
    <i class="is-anime" style="width:${share(anime)}%"></i>
  </div>
  <div class="stat__legend">
    <span><b class="dot-movie"></b>电影 ${movie}</span>
    <span><b class="dot-tv"></b>剧集 ${tv}</span>
    <span><b class="dot-anime"></b>动漫 ${anime}</span>
  </div>
</div>
<div class="stat stat--taste">
  <div class="stat__kicker">偏好类型</div>
  <div class="taste-rows">${tasteRows}</div>
</div>`;
}

/* ---------------- 通用 ---------------- */

const TOAST_TTL = 1600;

function scheduleToast(node) {
  clearTimeout(node._hide);
  node.style.opacity = "1";
  node._hide = window.setTimeout(() => {
    node.style.transition = "opacity .2s";
    node.style.opacity = "0";
    window.setTimeout(() => node.remove(), 220);
  }, TOAST_TTL);
}

export function toast(message, tone = "info") {
  const box = document.getElementById("toasts");
  if (!box) return;

  // 同一句话重复触发时不叠加，只刷新它自己的倒计时
  for (const node of box.children) {
    if (node.dataset.msg === message && node.dataset.tone === tone) {
      scheduleToast(node);
      return;
    }
  }

  const el = document.createElement("div");
  el.className = "toast";
  el.dataset.tone = tone;
  el.dataset.msg = message;
  el.textContent = message;
  box.appendChild(el);
  while (box.children.length > 2) box.firstElementChild.remove();
  scheduleToast(el);
}

export function openModal(html) {
  const modal = document.getElementById("modal");
  const box = modal?.querySelector(".modal__box");
  if (!modal || !box) return;
  box.innerHTML = html;
  modal.hidden = false;
  document.body.style.overflow = "hidden";
  box.scrollTop = 0;
  box.querySelector("button, input, select, textarea, a[href]")?.focus({ preventScroll: true });
}

export function closeModal() {
  const modal = document.getElementById("modal");
  if (!modal) return;
  modal.hidden = true;
  document.body.style.overflow = "";
  const box = modal.querySelector(".modal__box");
  if (box) box.innerHTML = "";
}

export function isModalOpen() {
  const modal = document.getElementById("modal");
  return Boolean(modal && !modal.hidden);
}

export { escapeHtml, fmtNum };
