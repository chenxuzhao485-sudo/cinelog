import { storage, escapeHtml as esc } from "./util.js";
import { spotlight } from "./api.js";
import { img } from "./tmdb.js";

const genres = [[878,"科幻"],[9648,"悬疑"],[35,"喜剧"],[28,"动作"],[10749,"爱情"],[16,"动画"],
  [80,"犯罪"],[18,"剧情"],[27,"恐怖"],[14,"奇幻"],[99,"纪录片"],[10751,"家庭"]];
const prefKey = user => "cinelog.picks.v1:" + user;
export const preferenceNames = user => genres.filter(([id]) => preferences(user)?.includes(id)).map(([,name]) => name).join(" · ");
const visitor = "@local";
const savedKey = "cinelog.preview.wish";
export function preferences(user) {
  const ids = storage.get(prefKey(user));
  return Array.isArray(ids) ? genres.filter(([id]) => ids.includes(id)).map(([id]) => id) : null;
}

function panel(title) {
  const d = document.createElement("dialog");
  d.className = "pick";
  d.setAttribute("aria-label", title);
  document.body.append(d);
  d.addEventListener("close", () => d.remove(), {once:true});
  return d;
}

export function choose(user) {
  const picked = new Set(preferences(user) || []);
  const d = panel("选择口味");
  d.innerHTML = `<small>影迹　/　推荐偏好</small><h2>你喜欢哪类片？</h2>
    <p>选 1–4 类，优先推荐给你。也可以直接看热门。</p>
    <div class="pick-grid">${genres.map(([id,label]) =>
      `<button data-genre="${id}" aria-pressed="${picked.has(id)}">${label}</button>`).join("")}</div>
    <p role="status"></p>
    <div class="pick-actions"><button data-cancel>${preferences(user) ? "取消" : "先跳过"}</button>
    <button class="pick-primary" data-save></button></div>`;
  const save = d.querySelector("[data-save]");
  function paint() {
    save.textContent = picked.size ? `开始选片 · ${picked.size}/4` : "看热门";
    d.querySelector("[role=status]").textContent = picked.size === 4 ? "已选满，取消一项即可更换" : "偏好保存在当前浏览器";
    for (const b of d.querySelectorAll("[data-genre]")) {
      const on = picked.has(+b.dataset.genre);
      b.setAttribute("aria-pressed", String(on));
      b.disabled = !on && picked.size >= 4;
    }
  }
  d.querySelector(".pick-grid").onclick = e => {
    const id = +e.target.dataset.genre;
    if (!id) return;
    if (!picked.delete(id)) picked.add(id);
    paint();
  };
  paint();
  return new Promise(resolve => {
    save.onclick = () => d.close("save");
    d.querySelector("[data-cancel]").onclick = () => d.close();
    d.onclose = () => {
      if (d.returnValue === "save") {
        storage.set(prefKey(user), [...picked]);
        resolve([...picked]);
      } else {
        if (!preferences(user)) storage.set(prefKey(user), []);
        resolve(null);
      }
    };
    d.showModal();
  });
}

export async function preview() {
  let ids = await choose(visitor);
  ids ??= preferences(visitor) || [];
  const d = panel("热门试刷");
  d.innerHTML = "<p>正在整理本周热门…</p>";
  d.showModal();
  const items = await spotlight();
  if (!d.open) return;
  const saved = storage.get(savedKey, []);
  let index = 0, library = false;
  const matches = (item,id) => item.genreIds?.includes(id) ||
    (item.type === "tv" && item.genreIds?.includes(({878:10765,14:10765,28:10759})[id]));
  const score = item => ids.filter(id => matches(item,id)).length;
  function draw() {
    const list = library ? saved : [...items].sort((a,b) => score(b)-score(a));
    const item = list[index];
    const found = saved.findIndex(x => x.key === item?.key);
    d.innerHTML = `<div class="pick-actions"><small>${library ? "本机想看" : "本周热门"} · ${list.length ? index+1 : 0}/${list.length}</small>
      <button data-closepick>关闭</button></div>
      ${item ? `<img src="${esc(img.poster(item.poster))}" alt="">
      <h2>${esc(item.title)}</h2><small>${item.year || ""}　${genres.filter(([id])=>item.genreIds?.includes(id)).map(([,name])=>name).join(" · ")}</small>
      <p class="pick-summary">${esc(item.overview || "暂无简介")}</p>
      <div class="pick-actions"><button data-next>换一部</button><button class="pick-primary" data-wish>${found < 0 ? "＋ 想看" : "移出想看"}</button></div>`
       : `<p>${library ? "点「＋ 想看」收藏喜欢的作品。" : "暂时没有热门影片，请稍后重试。"}</p>`}
      <p role="status">仅存本机，清除浏览器数据后会丢失。</p>
      <div class="pick-actions"><button data-list>${library ? "返回热门" : "我的想看 · "+saved.length}</button>
      <button data-again>重选类别</button></div>`;
    d.querySelector("[data-closepick]").onclick = () => d.close();
    d.querySelector("[data-list]").onclick = () => { library = !library; index = 0; draw(); };
    d.querySelector("[data-again]").onclick = () => { d.close(); preview(); };
    if (!item) return;
    d.querySelector("[data-next]").onclick = () => { index = (index+1)%list.length; draw(); };
    d.querySelector("[data-wish]").onclick = () => {
      if (found < 0) saved.unshift(item);
      else saved.splice(found,1);
      if (library && index >= saved.length) index = 0;
      const ok = storage.set(savedKey, saved);
      draw();
      if (!ok) d.querySelector("[role=status]").textContent = "本机保存失败，本次关闭后更改将丢失。";
    };
  }
  draw();
}
