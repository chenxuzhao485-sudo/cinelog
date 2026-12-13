/* 刷片手势：左滑 = 跳过，右滑 = 想看，长按 = 详情
 *
 * 为什么不是「上滑 = 详情」：上滑就是翻下一张卡片的手势，两者会打架。
 * 所以详情留给长按（420ms），和滚动完全不冲突。
 */

const THRESHOLD = 88; // 超过这个像素才算一次滑动
const LONG_PRESS = 420;

export function initSwipe(root, { onSkip, onWish, onDetail }) {
  if (!root) return;

  let card = null;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dy = 0;
  let axis = "";
  let timer = 0;
  let suppressClick = false;

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
  };

  const paint = (value) => {
    if (!card) return;
    card.dataset.swipe = value > 0 ? "wish" : value < 0 ? "skip" : "";
    card.style.setProperty("--swipe", String(Math.min(Math.abs(value) / THRESHOLD, 1)));
  };

  const cleanup = () => {
    if (card) {
      card.classList.remove("is-swiping");
      card.style.transform = "";
      card.style.opacity = "";
      card.dataset.swipe = "";
      card.style.removeProperty("--swipe");
    }
    card = null;
    dx = 0;
    dy = 0;
    axis = "";
  };

  const springBack = () => {
    if (!card) return;
    card.style.transition = "transform .24s cubic-bezier(.32,.72,0,1)";
    card.style.transform = "";
    card.dataset.swipe = "";
    setTimeout(cleanup, 240);
  };

  const flyOut = (dir) => {
    const el = card;
    if (!el) return;
    el.style.transition = "transform .24s cubic-bezier(.32,.72,0,1), opacity .24s";
    el.style.transform = `translateX(${dir === "wish" ? "118%" : "-118%"}) rotate(${dir === "wish" ? 8 : -8}deg)`;
    el.style.opacity = "0";
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 400);
    setTimeout(() => {
      if (dir === "wish") onWish(el);
      else onSkip(el);
      cleanup();
    }, 220);
  };

  root.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType === "mouse" || event.button !== 0) return;
      if (event.target.closest("button, a, input, textarea, select, [role='button']")) return;
      const el = event.target.closest(".feed-card");
      if (!el) return;
      card = el;
      startX = event.clientX;
      startY = event.clientY;
      dx = 0;
      dy = 0;
      axis = "";
      clearTimer();
      timer = setTimeout(() => {
        timer = 0;
        if (card && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
          suppressClick = true;
          setTimeout(() => {
            suppressClick = false;
          }, 400);
          onDetail(card);
        }
      }, LONG_PRESS);
    },
    { passive: true },
  );

  root.addEventListener(
    "pointermove",
    (event) => {
      if (!card) return;
      dx = event.clientX - startX;
      dy = event.clientY - startY;

      if (!axis) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          axis = "x";
        } else if (Math.abs(dy) > 10) {
          // 竖向 = 翻卡片，交还给原生滚动
          clearTimer();
          card = null;
          return;
        }
      }
      if (axis !== "x") return;

      clearTimer();
      event.preventDefault();
      card.classList.add("is-swiping");
      card.style.transform = `translateX(${dx}px) rotate(${dx * 0.02}deg)`;
      paint(dx);
    },
    { passive: false },
  );

  const end = () => {
    clearTimer();
    if (!card) return;
    if (axis === "x" && Math.abs(dx) > THRESHOLD) {
      flyOut(dx > 0 ? "wish" : "skip");
      return;
    }
    if (axis === "x") {
      springBack();
      return;
    }
    cleanup();
  };

  root.addEventListener("pointerup", end, { passive: true });
  root.addEventListener("pointercancel", end, { passive: true });

  // 滑动结束后紧接着的一次 click 要吃掉，否则会误开详情
  document.addEventListener(
    "click",
    (event) => {
      if (!suppressClick) return;
      event.stopPropagation();
      event.preventDefault();
    },
    true,
  );
}
