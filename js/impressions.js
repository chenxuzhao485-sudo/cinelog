/* 「刷到过但没操作」的片子：记一笔，重复出现时降权，刷太多次就不再推。
 *
 * 为什么需要：很多人刷过去是因为"现在不想看"，不是"不想看"。但如果同一部片
 * 每次都排在最前面，就等于把整批推荐堵住了。
 */

let KEY = "cinelog.seen.v2";
const MAX_ENTRIES = 600;
const TTL = 14 * 24 * 3600 * 1000; // 14 天后忘记

let map = {};
export function useViewer(user) {
  const key = "cinelog.seen.v2:" + user;
  if (key === KEY) return;
  clearTimeout(timer);
  KEY = key;
  try { map = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; }
  catch { map = {}; }
}

let timer = 0;
function persist() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try {
      const now = Date.now();
      const rows = Object.entries(map)
        .filter(([, v]) => v && now - v.t < TTL)
        .sort((a, b) => b[1].t - a[1].t)
        .slice(0, MAX_ENTRIES);
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(rows)));
    } catch {
      /* 配额满了就算了 */
    }
  }, 2000);
}

/** 卡片真的发到用户眼前了，记一次 */
export function noteSeen(key) {
  if (!key) return;
  const now = Date.now();
  map[key] = { c: seenCount(key) + 1, t: now };
  persist();
}

/** 最近 14 天里被刷到过几次 */
export function seenCount(key) {
  const rec = key ? map[key] : null;
  if (!rec) return 0;
  if (Date.now() - rec.t > TTL) return 0;
  return rec.c || 0;
}

export function resetSeen() {
  map = {};
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
