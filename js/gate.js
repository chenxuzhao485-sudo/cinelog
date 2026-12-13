/* 登录页：环形电影海报背景
 *
 * 做法：把海报放在一个 3D 圆柱面上（rotateY + translateZ），
 * 容器整体缓慢旋转，看起来就是海报绕着中心流动。
 * 两圈反向旋转，层次更厚。
 */

import { spotlight } from "./api.js";
import { img } from "./tmdb.js";

const RING_SIZE = 16; // 每圈海报数
const RADIUS = 620; // 圆环半径（px）

function buildRing(list, { count, radius }) {
  const posters = list.slice(0, count);
  if (!posters.length) return "";

  const cards = posters
    .map((item, i) => {
      const angle = (360 / posters.length) * i;
      const src = img.poster(item.poster, "w342");
      return `<figure class="ring__card" style="transform: rotateY(${angle}deg) translateZ(${radius}px)">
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
  const speedA = 360 / 72; // 度/秒
  const speedB = -360 / 96;

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!dragging) {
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
  const shuffled = list.slice().sort(() => Math.random() - 0.5);
  const ringA = shuffled.slice(0, RING_SIZE);
  const ringB = shuffled.slice(RING_SIZE).concat(shuffled.slice(0, RING_SIZE)).slice(0, RING_SIZE);

  host.innerHTML =
    buildRing(ringA, { count: RING_SIZE, radius: RADIUS }) +
    buildRing(ringB, { count: RING_SIZE, radius: RADIUS * 0.72 });

  enableDrag(host, Array.from(host.querySelectorAll(".ring")));
}
