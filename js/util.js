/* 小工具集合：纯函数，方便在 Node 里直接测试 */

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function debounce(fn, wait = 250) {
  let timer = 0;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function uniqBy(list, pick) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = pick(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 10000) return `${(v / 10000).toFixed(v >= 100000 ? 0 : 1)}万`;
  return String(v);
}

export function fmtDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function yearOf(obj) {
  const raw = obj?.release_date || obj?.first_air_date || obj?.date || "";
  const y = Number(String(raw).slice(0, 4));
  return Number.isFinite(y) && y > 1800 ? y : 0;
}

export function decadeOf(year) {
  const y = Number(year) || 0;
  return y > 1800 ? `${Math.floor(y / 10) * 10}s` : "";
}

/** 安全读写 localStorage（隐私模式 / 配额满时不炸） */
export const storage = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

/** TMDB 的 v4 读令牌形如 JWT，v3 的 API Key 是 32 位十六进制 */
export function looksLikeBearer(key) {
  const k = String(key || "").trim();
  return k.startsWith("ey") && k.split(".").length === 3;
}

export function deburrTitle(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
