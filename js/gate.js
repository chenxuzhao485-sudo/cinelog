/* 登录页：环形电影海报背景
 *
 * 做法：把海报放在一个 3D 圆柱面上（rotateY + translateZ），
 * 容器整体缓慢旋转，看起来就是海报绕着中心流动。
 * 两圈反向旋转，层次更厚。
 */

import { spotlight } from "./api.js";
import { img } from "./tmdb.js";

const RING_SIZE = 14; // 每圈海报数
const RADIUS = 460; // 圆环半径（px）

function buildRing(list, { count, radius, duration, reverse = false }) {
  const posters = list.slice(0, count);
  if (!posters.length) return "";

  const cards = posters
    .map((item, i) => {
      const angle = (360 / posters.length) * i;
      const src = img.poster(item.poster, "w342");
      return `<figure class="ring__card" style="transform: rotateY(${angle}deg) translateZ(${radius}px)">
        <img src="${src}" alt="" loading="eager" decoding="async" />
      </figure>`;
    })
    .join("");

  return `<div class="ring" style="animation-duration:${duration}s;${reverse ? "animation-direction:reverse;" : ""}">${cards}</div>`;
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
    buildRing(ringA, { count: RING_SIZE, radius: RADIUS, duration: 72 }) +
    buildRing(ringB, { count: RING_SIZE, radius: RADIUS * 0.72, duration: 96, reverse: true });
}
