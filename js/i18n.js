/* 轻量翻译层：TMDB 里没有中文的数据（简介、关键词）用免费接口转成中文
 *
 * - 引擎：优先服务端（腾讯云 TMT，500 万字符/月免费），失败退回 MyMemory
 * - 带 localStorage 缓存，同一段文字只翻一次
 * - 任何一步失败都保持原文，不阻塞渲染
 */

import { translate } from "./api.js";

const CACHE_KEY = "cinelog.zh.cache.v1";const MAX_CHUNK = 460; // MyMemory 单次请求 q 上限 500 字节
const MAX_PARALLEL = 2;

const hasCJK = (s) => /[\u3400-\u9fff]/.test(s);
const looksEnglish = (s) => /[A-Za-z]{3}/.test(s) && !hasCJK(s);

let cache = {};
try {
  cache = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") || {};
} catch {
  cache = {};
}
let dirty = false;
let saveTimer = 0;

function persist() {
  dirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    if (!dirty) return;
    dirty = false;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {
      /* 配额满了就算了 */
    }
  }, 3000);
}

function chunks(text) {
  if (text.length <= MAX_CHUNK) return [text];
  const parts = [];
  let buf = "";
  for (const sentence of text.split(/(?<=[.!?。！？])\s+/)) {
    if ((buf + " " + sentence).trim().length > MAX_CHUNK) {
      if (buf) parts.push(buf.trim());
      buf = sentence;
    } else {
      buf = `${buf} ${sentence}`;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

let active = 0;
const waiters = [];
const slot = () =>
  active < MAX_PARALLEL
    ? Promise.resolve()
    : new Promise((resolve) => waiters.push(resolve));

async function request(text) {
  // 1) 优先走自家后端（腾讯云 TMT，额度大、质量稳）
  try {
    const out = await translate([text]);
    const hit = String(out?.[0] || "").trim();
    if (hit && hasCJK(hit)) return hit;
  } catch {
    /* 后端不可用时继续走兜底 */
  }

  // 2) 兜底：MyMemory
  await slot();
  active += 1;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const url = `https://api.mymemory.translated.net/get?langpair=en%7Czh-CN&q=${encodeURIComponent(text)}`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return text;
    const json = await res.json();
    const out = String(json?.responseData?.translatedText || "").trim();
    return out && hasCJK(out) ? out : text;
  } catch {
    return text;
  } finally {
    clearTimeout(timer);
    active -= 1;
    const next = waiters.shift();
    if (next) next();
  }
}

/** 英译中；非英文或失败时原样返回 */
export async function zh(text) {
  const src = String(text || "").trim();
  if (!src || !looksEnglish(src)) return src;

  const key = src.slice(0, 240);
  if (cache[key]) return cache[key];

  const out = [];
  for (const part of chunks(src)) out.push(await request(part));
  const merged = out.join(" ").trim();
  if (merged && merged !== src) {
    cache[key] = merged;
    persist();
  }
  return merged || src;
}

/** 详情弹窗：简介为空或是英文时，拉一次英文原文再翻 */
export async function localizeOverview(box, getEnglish) {
  const el = box?.querySelector(".overview");
  if (!el || el.dataset.zh) return;

  let text = el.textContent.trim();
  if (!looksEnglish(text)) {
    try {
      text = String((await getEnglish()) || "").trim();
    } catch {
      return;
    }
  }
  if (!looksEnglish(text)) return;

  const out = await zh(text);
  el.dataset.zh = "1";
  if (out && out !== text) el.textContent = out;
}

/** 刷片卡：把「关键词 · magic、saving the world」里的英文翻掉 */
export function localizeReasons(root) {
  root?.querySelectorAll?.(".reason").forEach((el) => {
    if (el.dataset.zh) return;
    const m = /^关键词\s*·\s*(.+)$/.exec(el.textContent.trim());
    if (!m) return;
    el.dataset.zh = "1";
    zh(m[1]).then((out) => {
      if (out && out !== m[1]) el.textContent = `关键词 · ${out}`;
    });
  });
}
