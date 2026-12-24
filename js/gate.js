/* 登录页：环形电影海报背景
 *
 * 做法：把海报放在一个 3D 圆柱面上（rotateY + translateZ），
 * 容器整体缓慢旋转，看起来就是海报绕着中心流动。
 * 两圈反向旋转，层次更厚。
 */

import { spotlight } from "./api.js";
import { img } from "./tmdb.js";

let spotlightItems = new Map();
const RING_SIZE = 10; // 每圈海报数（32 张太吃性能）
const RADIUS = 620; // 圆环半径（px）

function buildRing(list, { count, radius }) {
  const posters = list.slice(0, count);
  if (!posters.length) return "";

  const cards = posters
    .map((item, i) => {
      const angle = (360 / posters.length) * i;
      const src = img.poster(item.poster, "w185");
      return `<figure class="ring__card" data-key="${item.key || ""}" data-title="${String(item.title || "").replace(/"/g, "&quot;")}" style="transform: rotateY(${angle}deg) translateZ(${radius}px)">
        <img src="${src}" alt="" loading="eager" decoding="async" draggable="false" />
      </figure>`;
    })
    .join("");

  return `<div class="ring">${cards}</div>`;
}

/** 让海报表盘可以被拖动：惯性 + 松手继续自转 */
function enableDrag(host, rings) {
  let spinA = 0;
  let spinB = 0;
  let offset = 0;
  let velocity = 0;
  let dragging = false;
  let lastX = 0;
  let lastT = 0;
  let last = performance.now();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const speedA = 360 / 110; // 度/秒
  const speedB = -360 / 150;

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!dragging && !reduced.matches) {
      spinA += speedA * dt;
      spinB += speedB * dt;
      offset += velocity * dt;
      velocity *= Math.exp(-1.6 * dt);
    }
    if (rings[0]) rings[0].style.transform = `rotateY(${spinA + offset}deg)`;
    if (rings[1]) rings[1].style.transform = `rotateY(${spinB + offset}deg)`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // 浏览器默认会把 <img> 当成可拖拽对象，抢走手势；统一拦掉
  host.addEventListener("dragstart", (event) => event.preventDefault());

  host.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    dragging = true;
    velocity = 0;
    lastX = event.clientX;
    lastT = performance.now();
    // 记下按在哪张海报上：capture 之后 dblclick 的 target 就只剩 host 了
    host.__pressedCard = event.target.closest?.(".ring__card") || null;
    host.classList.add("is-dragging");
    host.setPointerCapture?.(event.pointerId);
  });

  host.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    const now = performance.now();
    const dt = Math.max(1, now - lastT) / 1000;
    lastX = event.clientX;
    lastT = now;
    offset += dx * 0.32;
    velocity = (dx * 0.32) / dt;
  });

  function end(event) {
    if (!dragging) return;
    dragging = false;
    host.classList.remove("is-dragging");
    host.releasePointerCapture?.(event.pointerId);
  }
  host.addEventListener("pointerup", end);
  host.addEventListener("pointercancel", end);
}

/** 渲染环形背景；没有海报时静默降级为纯色背景 */
export async function mountPosterRing(host) {
  if (!host || host.dataset.ready === "1") return;
  host.dataset.ready = "1";

  const list = await spotlight();
  if (!list.length) {
    host.classList.add("ring--empty");
    return;
  }

  // 交叉取两张，让两圈内容不完全一样
  spotlightItems = new Map(list.map((x) => [x.key, x]));
  const shuffled = list.slice().sort(() => Math.random() - 0.5);
  const ringA = shuffled.slice(0, RING_SIZE);
  const ringB = shuffled.slice(RING_SIZE).concat(shuffled.slice(0, RING_SIZE)).slice(0, RING_SIZE);

  host.innerHTML =
    buildRing(ringA, { count: RING_SIZE, radius: RADIUS }) +
    buildRing(ringB, { count: RING_SIZE, radius: RADIUS * 0.86 });

  enableDrag(host, Array.from(host.querySelectorAll(".ring")));
  wireExplore(host);
}

/* ---------------- 双击海报：海报落到左边，右侧出登录 ---------------- */

function exitExplore() {
  const gate = document.getElementById("gate");
  if (!gate?.classList.contains("is-explore")) return;
  gate.classList.remove("is-explore");
  const form = document.getElementById("gateForm");
  const hero = document.getElementById("gateHero");
  if (form) form.hidden = true;
  if (hero) hero.hidden = false;
  const ring = document.getElementById("gateRing");
  if (ring) ring.classList.remove("is-picking");
  ring?.querySelectorAll(".is-picked").forEach((el) => el.classList.remove("is-picked"));
}

function wireExplore(host) {
  const gate = document.getElementById("gate");
  if (!gate) return;

  host.addEventListener("dblclick", (event) => {
    // 拖动时 host 抓了 pointer capture，事件的 target 会变成 host，
    // 所以除了 closest，还要按坐标做一次命中测试
    const hit =
      event.target.closest?.(".ring__card") ||
      host.__pressedCard ||
      document
        .elementsFromPoint(event.clientX, event.clientY)
        .map((el) => el.closest?.(".ring__card"))
        .find(Boolean);
    if (hit) enterExplore(gate, hit);
  });

  // 右上角关闭
  document.getElementById("gateClose")?.addEventListener("click", () => exitExplore());

  // 点空白处或按 Esc 退出
  gate.addEventListener("click", (event) => {
    if (!gate.classList.contains("is-explore")) return;
    if (event.target.closest(".gate__card, .gate__feature, .gate__nav, .gate__close")) return;
    exitExplore();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") exitExplore();
  });
}

function enterExplore(gate, card) {
  const img = card.querySelector("img");
  const featureImg = document.getElementById("gateFeatureImg");
  const featureTitle = document.getElementById("gateFeatureTitle");
  if (!img || !featureImg || gate.classList.contains("is-explore")) return;

  featureImg.src = img.src;
  // 记下选中的片：登录成功后主界面会直接打开它的详情
  try {
    if (card.dataset.key) sessionStorage.setItem("cinelog.pendingDetail", card.dataset.key);
  } catch {
    /* 隐私模式下存不了就算了 */
  }
  if (featureTitle) featureTitle.textContent = card.dataset.title || "";

  // 选中这部片的简介 / 年份 / 评分
  const info = spotlightItems.get(card.dataset.key) || {};
  const metaEl = document.getElementById("gateFeatureMeta");
  const overviewEl = document.getElementById("gateFeatureOverview");
  if (metaEl) {
    const bits = [
      info.year ? String(info.year) : "",
      info.type === "tv" ? "剧集" : "电影",
      info.vote ? `★ ${Number(info.vote).toFixed(1)}` : "",
    ].filter(Boolean);
    metaEl.textContent = bits.join(" · ");
  }
  if (overviewEl) {
    overviewEl.textContent = info.overview || "";
    overviewEl.hidden = !info.overview;
  }

  // 只留选中的这张：其它海报立刻消失
  const host = card.closest(".gate__ring");
  if (host) {
    host.classList.add("is-picking");
    card.classList.add("is-picked");
  }

  // 先放一张飞行副本，再让左侧栏目出现
  const from = img.getBoundingClientRect();
  const fly = document.createElement("img");
  fly.src = img.src;
  fly.className = "gate__fly";
  fly.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px`;
  document.body.appendChild(fly);

  gate.classList.add("is-explore");
  document.getElementById("gateLoginBtn")?.click(); // 展开登录表单

  requestAnimationFrame(() => {
    const to = featureImg.getBoundingClientRect();
    if (!to.width) {
      fly.remove();
      return;
    }
    fly.style.left = `${to.left}px`;
    fly.style.top = `${to.top}px`;
    fly.style.width = `${to.width}px`;
    fly.style.height = `${to.height}px`;
    setTimeout(() => fly.remove(), 460);
  });
}
