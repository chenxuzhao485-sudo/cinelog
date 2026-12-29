"use strict";

/**
 * 影迹 CineLog · 后端（腾讯云开发云函数）
 *
 * 干四件事：
 *   1. 账号登录：用户名 + 口令，签发 30 天 HMAC token（token 里带用户身份）
 *   2. 个人片库：每人一份数据，互相看不见；同一人多次推送按 updatedAt 合并
 *   3. TMDB 转发：TMDB Key 只在服务端，前端永远拿不到
 *   4. 账号表：由环境变量 ACCOUNTS 维护，站长加人只需改这里
 *
 * 调用方式（HTTP 网关把 /api 路由到这个函数，请求体直接作为 event）：
 *   POST { action: "login",  user, password }
 *   POST { action: "pull",   token }
 *   POST { action: "push",   token, state }
 *   POST { action: "tmdb",   token, path, query }
 */

const crypto = require("node:crypto");
const https = require("node:https");

const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || "";
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

/* 角色：admin 管理员 / member 正式用户（邀请码）/ guest 普通用户（数量受限） */
const ADMIN_USERS = String(process.env.ADMIN_USERS || "zhao")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const GUEST_LIMIT = Number(process.env.GUEST_LIMIT || 200);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization, x-cinelog-token",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-max-age": "86400",
};

/* ============================ 响应工具 ============================ */

function send(statusCode, payload, extraHeaders = {}) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
    body: JSON.stringify(payload),
  };
}

function fail(statusCode, message) {
  return send(statusCode, { ok: false, error: message });
}

/* ============================ 账号表 ============================ */

/** 环境变量 ACCOUNTS 支持两种写法：
 *   JSON: {"alice":"pass1","bob":"pass2"}
 *   冒号: alice:pass1,bob:pass2
 */
function loadAccounts() {
  const raw = String(process.env.ACCOUNTS || "").trim();
  if (!raw) return {};
  const out = {};
  try {
    const json = JSON.parse(raw);
    for (const [name, pass] of Object.entries(json)) {
      if (name && typeof pass === "string") out[normalizeUser(name)] = pass;
    }
    return out;
  } catch {
    /* 不是 JSON，按 k:v 解析 */
  }
  for (const pair of raw.split(",")) {
    const idx = pair.indexOf(":");
    if (idx <= 0) continue;
    const name = normalizeUser(pair.slice(0, idx));
    const pass = pair.slice(idx + 1);
    if (name && pass) out[name] = pass;
  }
  return out;
}

function normalizeUser(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 24);
}

/** 定长比较，避免时序侧信道 */
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* ============================ Token ============================ */

function b64url(input) {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(input) {
  const pad = input.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(pad, "base64").toString("utf8");
}

function signToken(user, exp) {
  const secret = process.env.SESSION_SECRET || "";
  const mac = crypto.createHmac("sha256", secret).update(`cinelog|${user}|${exp}`).digest();
  return `${b64url(user)}.${exp}.${b64url(mac)}`;
}

/** 返回 { ok, user } */
function verifyToken(token) {
  const raw = String(token || "").trim();
  if (!raw) return { ok: false };
  const parts = raw.split(".");
  if (parts.length !== 3) return { ok: false };
  const [userRaw, expRaw, sig] = parts;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now()) return { ok: false };

  let user = "";
  try {
    user = normalizeUser(unb64url(userRaw));
  } catch {
    return { ok: false };
  }
  if (!user) return { ok: false };

  const expected = signToken(user, exp).split(".")[2];
  if (!sig || sig.length !== expected.length) return { ok: false };
  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return { ok: false };
  } catch {
    return { ok: false };
  }
  return { ok: true, user };
}

function tokenFrom(event, body) {
  const headers = event.headers || {};
  const header = headers["x-cinelog-token"] || headers["X-CineLog-Token"];
  const auth = headers.authorization || headers.Authorization || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : "";
  return body?.token || header || bearer || "";
}

/* ============================ 存储（GitHub Gist） ============================
 * 免费体验版环境不给云函数注入腾讯云凭据，用不了云存储/数据库；
 * 云函数出网正常，所以把整份数据放到一个 secret Gist 里，只有函数持有 token。
 * 结构：{ version: 3, users: { alice: {items, removed, updatedAt}, bob: {...} } }
 */

const GH_API = "https://api.github.com";
const GIST_FILE = "cinelog-state.json";

let cachedGistId = process.env.GIST_ID || "";
const preferenceService = require("./preferences.js").createPreferenceService({
  read: async user => {
    if (!cachedGistId) throw Error("片库尚未初始化");
    const gist = await ghFetch("/gists/" + cachedGistId);
    // 用同一份最新快照校验账号并读取偏好，避免额外下载整个 Gist。
    if (!loadAccounts()[user] && !(await readDb(gist)).accounts[user])
      throw Object.assign(Error("账号已注销"), {accountRemoved:true});
    return gist;
  },
  patch: files => ghFetch("/gists/" + cachedGistId, {method:"PATCH",body:JSON.stringify({files})}),
});
/** 内存里的 db 缓存：减少对 GitHub 的往返（写操作会清掉） */
let dbCache = { value: null, at: 0 };

function ghHeaders() {
  return {
    authorization: `Bearer ${process.env.GH_TOKEN || ""}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "content-type": "application/json",
    "user-agent": "cinelog-api",
  };
}

// 启动读取每次向 GitHub 核实版本，只有 304 才能复用同一 Gist 的原始快照。
let startupCache;
async function ghFetch(path, init = {}, { statusOnly = false, revalidate = false } = {}) {
  const previous = revalidate && startupCache?.path === path ? startupCache : null;
  const headers = ghHeaders();
  if (previous) headers["If-None-Match"] = previous.etag;
  const res = await fetch(`${GH_API}${path}`, { ...init, headers, signal: AbortSignal.timeout(12000) });
  if (res.status === 304 && previous) return previous.json;
  // 片库 PATCH 收到 200 即已写入，无需再下载所有用户的文件。偏好写入仍需完整回执。
  if (statusOnly && res.status === 200) {
    await res.body?.cancel().catch(() => {});
    return;
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const err = new Error(json?.message || `GitHub ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (revalidate && json?.files && !json.truncated) {
    const etag = res.headers.get("etag");
    startupCache = etag ? {path,etag,json} : null;
  }
  return json;
}

function emptyDb() {
  return { version: 4, users: {}, accounts: {}, updatedAt: 0 };
}

function normalizeDb(raw) {
  const db = emptyDb();
  if (!raw || typeof raw !== "object") return db;
  db.updatedAt = Number(raw.updatedAt) || 0;
  const accounts = raw.accounts && typeof raw.accounts === "object" ? raw.accounts : {};
  for (const [name, rec] of Object.entries(accounts)) {
    const uid = normalizeUser(name);
    if (!uid || !rec || !rec.hash || !rec.salt) continue;
    db.accounts[uid] = {
      salt: String(rec.salt),
      hash: String(rec.hash),
      c: Number(rec.c) || 0,
      role: rec.role === "member" ? "member" : rec.role === "admin" ? "admin" : "guest",
    };
  }
  const users = raw.users && typeof raw.users === "object" ? raw.users : {};
  for (const [name, slice] of Object.entries(users)) {
    const uid = normalizeUser(name);
    if (!uid) continue;
    db.users[uid] = normalizeSlice(slice);
  }
  return db;
}

function emptySlice() {
  return { items: {}, removed: {}, updatedAt: 0 };
}

function normalizeSlice(raw) {
  const slice = emptySlice();
  if (!raw || typeof raw !== "object") return slice;
  slice.updatedAt = Number(raw.updatedAt) || 0;
  slice.items = raw.items && typeof raw.items === "object" ? raw.items : {};
  slice.removed = raw.removed && typeof raw.removed === "object" ? raw.removed : {};
  return slice;
}

async function readDb(snapshot) {
  if (!process.env.GH_TOKEN) throw new Error("服务端还没配置 GH_TOKEN");
  if (!cachedGistId) return emptyDb();

  // 同一个实例里 60 秒内的重复读取直接走内存：
  // 启动时 pull + push 常常连着来，每次都去 GitHub 拉一遍太慢
  const now = Date.now();
  if (!snapshot && dbCache.value && now - dbCache.at < 60000) return dbCache.value;

  try {
    const gist = snapshot || await ghFetch(`/gists/${cachedGistId}`);
    const file = gist?.files?.[GIST_FILE];
    if (!file) return emptyDb();
    let content = file.content || "";
    if (file.truncated && file.raw_url) {
      const raw = await fetch(file.raw_url, { signal: AbortSignal.timeout(12000) });
      content = await raw.text();
    }
    if (!content.trim()) return emptyDb();
    const db = normalizeDb(JSON.parse(content));
    if (!snapshot) dbCache = { value: db, at: now };
    return db;
  } catch (err) {
    if (err.status === 404) return emptyDb();
    throw err;
  }
}

async function writeDb(db) {
  if (!process.env.GH_TOKEN) throw new Error("服务端还没配置 GH_TOKEN");
  const payload = { [GIST_FILE]: { content: JSON.stringify(db) } };
  dbCache = { value: null, at: 0 }; // 写完之后缓存作废，下一次读会重新拉

  if (!cachedGistId) {
    const created = await ghFetch("/gists", {
      method: "POST",
      body: JSON.stringify({
        description: "影迹 CineLog · 云端数据（由云函数写入，请勿手改）",
        public: false,
        files: payload,
      }),
    });
    cachedGistId = created.id;
  } else {
    await ghFetch(`/gists/${cachedGistId}`, { method: "PATCH", body: JSON.stringify({ files: payload }) }, { statusOnly: true });
  }
  return cachedGistId;
}

/** 单人数据合并：谁新用谁；删除时间戳比条目新则删掉 */
function mergeSlice(server, incoming) {
  const merged = normalizeSlice(server);
  const client = normalizeSlice(incoming);

  for (const [key, entry] of Object.entries(client.items)) {
    if (!entry || !entry.key) continue;
    const mine = merged.items[key];
    if (!mine || (Number(entry.updatedAt) || 0) > (Number(mine.updatedAt) || 0)) merged.items[key] = entry;
  }

  for (const [key, ts] of Object.entries(client.removed)) {
    if ((Number(ts) || 0) > (Number(merged.removed[key]) || 0)) merged.removed[key] = ts;
  }

  for (const [key, ts] of Object.entries(merged.removed)) {
    const entry = merged.items[key];
    if (entry && (Number(entry.updatedAt) || 0) <= (Number(ts) || 0)) delete merged.items[key];
  }

  merged.updatedAt = Math.max(Number(merged.updatedAt) || 0, Number(client.updatedAt) || 0, Date.now());
  return merged;
}

/* ============================ TMDB 转发 ============================ */

/* 响应缓存：同一实例内命中直接返回，省一次上游往返 */
const TMDB_CACHE_TTL = 10 * 60 * 1000;
const TMDB_CACHE_MAX = 300;
const tmdbCache = new Map();

function cacheGet(key) {
  const hit = tmdbCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.t > TMDB_CACHE_TTL) {
    tmdbCache.delete(key);
    return null;
  }
  return hit;
}

function cacheSet(key, entry) {
  if (tmdbCache.size >= TMDB_CACHE_MAX) {
    const oldest = tmdbCache.keys().next().value;
    if (oldest !== undefined) tmdbCache.delete(oldest);
  }
  tmdbCache.set(key, { ...entry, t: Date.now() });
}

let tmdbIp = "";

async function resolveTmdbIp() {
  if (tmdbIp) return tmdbIp;
  const res = await fetch("https://doh.pub/dns-query?name=api.themoviedb.org&type=A", {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(6000),
  });
  const json = await res.json();
  const ip = (json.Answer || []).filter((a) => a.type === 1).map((a) => a.data).find(Boolean);
  if (!ip) throw new Error("解析 api.themoviedb.org 失败");
  tmdbIp = ip;
  return ip;
}

function httpsGet(ip, hostname, pathWithQuery, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: ip,
        port: 443,
        path: pathWithQuery,
        method: "GET",
        servername: hostname,
        headers: { host: hostname, "user-agent": "cinelog-api", ...headers },
        timeout: 12000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", reject);
    req.end();
  });
}

/** 真正请求 TMDB：先走备用域名，失败再走「DoH 解析 + 按 IP 连接」 */
// 仅限制当前热实例的上游未命中请求。实例重启会重置，不是账单硬上限。
let trafficDay = "", trafficCount = 0;
const pendingMovies = new Map();
async function fetchTmdb(restPath, query) {
  const key = JSON.stringify([restPath, query]);
  if (pendingMovies.has(key)) return pendingMovies.get(key);
  const task = loadMovie(restPath, query).finally(() => pendingMovies.delete(key));
  pendingMovies.set(key, task);
  return task;
}

async function loadMovie(restPath, query) {
  const key = String(process.env.TMDB_KEY || "").trim();
  if (!key) throw new Error("服务端还没配置 TMDB Key（环境变量 TMDB_KEY）");
  if (!/^\/3\/[A-Za-z0-9._\-/]*$/.test(restPath)) throw new Error("非法的接口路径");

  const params = new URLSearchParams(query || {});
  const headers = { accept: "application/json" };
  if (key.startsWith("eyJ")) {
    headers.authorization = `Bearer ${key}`;
  } else {
    params.delete("api_key");
    params.set("api_key", key);
  }
  const qs = params.toString();
  const cacheKey = `${restPath}?${qs}`;

  const cached = cacheGet(cacheKey);
  if (cached) return { status: cached.status, body: cached.body };
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (day !== trafficDay) { trafficDay = day; trafficCount = 0; }
  const limit = Number(process.env.TMDB_DAILY_PER_INSTANCE || 3000);
  if (limit > 0 && trafficCount >= limit) {
    return { status: 429, body: JSON.stringify({status_message:"今日新片查询已达上限，请稍后再试"}) };
  }
  trafficCount++;

  let status = 0;
  let text = "";
  try {
    const res = await fetch(`https://api.tmdb.org${restPath}${qs ? `?${qs}` : ""}`, {
      headers,
      signal: AbortSignal.timeout(9000),
    });
    status = res.status;
    text = await res.text();
  } catch {
    const ip = await resolveTmdbIp();
    const res = await httpsGet(ip, "api.themoviedb.org", `${restPath}?${qs}`, {
      accept: "application/json",
      ...(headers.authorization ? { authorization: headers.authorization } : {}),
    });
    status = res.status;
    text = res.body;
  }

  if (status === 200 && text.length < 400000) cacheSet(cacheKey, { status, body: text });
  return { status, body: text };
}

/** 单个转发（给仍需直接访问的场景） */
/* 登录页背景用：只返回本周热门的海报路径，不需要登录。
 * 只读、字段极少、服务端缓存 30 分钟，避免把 Key 暴露出去。 */
let spotlightCache = { t: 0, items: [] };

async function handleSpotlight() {
  const now = Date.now();
  if (spotlightCache.items.length && now - spotlightCache.t < 30 * 60 * 1000) {
    return send(200, { ok: true, items: spotlightCache.items });
  }
  try {
    const { status, body } = await fetchTmdb("/3/trending/all/week", { language: "zh-CN" });
    if (status !== 200) return fail(502, "取热门海报失败");
    const data = JSON.parse(body || "{}");
    const items = (data.results || [])
      .filter((r) => r && r.poster_path)
      .slice(0, 30)
      .map((r) => ({
        key: `${r.media_type === "tv" ? "tv" : "movie"}:${r.id}`,
        type: r.media_type === "tv" ? "tv" : "movie",
        title: r.title || r.name || "",
        poster: r.poster_path,
        year: Number(String(r.release_date || r.first_air_date || "").slice(0, 4)) || 0,
        vote: Math.round((Number(r.vote_average) || 0) * 10) / 10,
        overview: r.overview || "",
        genreIds: Array.isArray(r.genre_ids) ? r.genre_ids.slice(0, 4) : [],
      }));
    spotlightCache = { t: now, items };
    return send(200, { ok: true, items });
  } catch (err) {
    return fail(502, `取热门海报失败：${err.message}`);
  }
}
async function proxyTmdb(restPath, query) {
  try {
    const { status, body } = await fetchTmdb(restPath, query);
    return {
      statusCode: status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=120" },
      body,
    };
  } catch (err) {
    return fail(502, `转发失败：${err.message}`);
  }
}

/** 批量转发：一次请求里并发打多个 TMDB 接口，把十几次往返压成一次 */
/* ============================ 机器翻译 ============================ */
/* 优先用腾讯云 TMT（每月 500 万字符免费额度），没配密钥或调用失败时退回 MyMemory */

const TMT_HOST = "tmt.tencentcloudapi.com";
const TMT_SERVICE = "tmt";
const TMT_VERSION = "2018-03-21";
const TMT_REGION = process.env.TMT_REGION || "ap-shanghai";

const sha256Hex = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
const hmacBuf = (key, data) => crypto.createHmac("sha256", key).update(data, "utf8").digest();

const translateCache = new Map();
const TRANSLATE_CACHE_MAX = 500;

function transCacheGet(k) {
  const hit = translateCache.get(k);
  if (!hit) return null;
  if (Date.now() - hit.t > 6 * 3600 * 1000) {
    translateCache.delete(k);
    return null;
  }
  return hit.v;
}

function transCacheSet(k, v) {
  if (translateCache.size >= TRANSLATE_CACHE_MAX) translateCache.delete(translateCache.keys().next().value);
  translateCache.set(k, { v, t: Date.now() });
}

/** 腾讯云 TC3-HMAC-SHA256 签名，直接调 TMT REST 接口（不引 SDK） */
async function tmtTranslate(texts) {
  const secretId = String(process.env.TMT_SECRET_ID || "").trim();
  const secretKey = String(process.env.TMT_SECRET_KEY || "").trim();
  if (!secretId || !secretKey) return null;

  const payload = JSON.stringify({
    Source: "en",
    Target: "zh",
    ProjectId: 0,
    SourceTextList: texts,
  });

  const timestamp = Math.floor(Date.now() / 1000);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const canonicalHeaders = `content-type:application/json; charset=utf-8\nhost:${TMT_HOST}\n`;
  const signedHeaders = "content-type;host";
  const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaders, sha256Hex(payload)].join("\n");
  const scope = `${date}/${TMT_SERVICE}/tc3_request`;
  const stringToSign = ["TC3-HMAC-SHA256", timestamp, scope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmacBuf(`TC3${secretKey}`, date);
  const kService = hmacBuf(kDate, TMT_SERVICE);
  const kSigning = hmacBuf(kService, "tc3_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const res = await fetch(`https://${TMT_HOST}/`, {
    method: "POST",
    headers: {
      Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      "Content-Type": "application/json; charset=utf-8",
      Host: TMT_HOST,
      "X-TC-Action": "TextTranslateBatch",
      "X-TC-Timestamp": String(timestamp),
      "X-TC-Version": TMT_VERSION,
      "X-TC-Region": TMT_REGION,
    },
    body: payload,
    signal: AbortSignal.timeout(12000),
  }).catch(() => null);
  if (!res) return null;

  const json = await res.json().catch(() => null);
  const out = json?.Response;
  if (!out || out.Error) return null;
  return Array.isArray(out.TargetTextList) ? out.TargetTextList : null;
}

/** 兜底：MyMemory（免费、无需密钥），放在服务端调还能绕开浏览器限流 */
async function myMemoryTranslate(texts) {
  const out = [];
  for (const text of texts) {
    try {
      const res = await fetch(
        `https://api.mymemory.translated.net/get?langpair=en%7Czh-CN&q=${encodeURIComponent(text)}`,
        { signal: AbortSignal.timeout(9000) },
      );
      const json = await res.json();
      out.push(String(json?.responseData?.translatedText || "").trim() || text);
    } catch {
      out.push(text);
    }
  }
  return out;
}

async function handleTranslate(body, token) {
  const auth = verifyToken(token);
  if (!auth.ok) return fail(401, "登录已过期，请重新登录");

  const texts = (Array.isArray(body.texts) ? body.texts : [])
    .map((t) => String(t || "").slice(0, 1800))
    .filter((t) => t.trim());
  if (!texts.length) return fail(400, "texts 不能为空");
  if (texts.length > 20) return fail(400, "一次最多 20 段");

  const results = new Array(texts.length).fill("");
  const pending = [];
  texts.forEach((text, i) => {
    const hit = transCacheGet(text);
    if (hit) results[i] = hit;
    else pending.push({ text, i });
  });

  if (pending.length) {
    let translated = null;
    try {
      translated = await tmtTranslate(pending.map((p) => p.text));
    } catch {
      translated = null;
    }
    if (!translated || translated.length !== pending.length) {
      translated = await myMemoryTranslate(pending.map((p) => p.text));
    }
    pending.forEach((p, k) => {
      const value = String(translated[k] || "").trim() || p.text;
      results[p.i] = value;
      transCacheSet(p.text, value);
    });
  }

  return send(200, {
    ok: true,
    texts: results,
    engine: process.env.TMT_SECRET_ID ? "tmt" : "mymemory",
  });
}

async function proxyTmdbBatch(list) {
  if (!Array.isArray(list) || !list.length) return fail(400, "requests 不能为空");
  if (list.length > 40) return fail(400, "一次最多 40 个请求");

  const results = await Promise.all(
    list.map(async (req) => {
      try {
        const { status, body } = await fetchTmdb(String(req.path || ""), req.query || {});
        let data = null;
        try {
          data = body ? JSON.parse(body) : null;
        } catch {
          return { ok: false, status, error: "TMDB 返回了无法解析的内容" };
        }
        return { ok: status === 200, status, data };
      } catch (err) {
        return { ok: false, status: 0, error: String(err?.message || err) };
      }
    }),
  );

  return send(200, { ok: true, results });
}
/* ============================ 业务动作 ============================ */

/* ---------- 口令哈希（自注册账号用；环境变量里的老账号仍是明文） ---------- */

const SCRYPT_LEN = 32;

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), String(salt), SCRYPT_LEN).toString("hex");
}

function checkHashed(password, rec) {
  try {
    return safeEqual(hashPassword(password, rec.salt), rec.hash);
  } catch {
    return false;
  }
}

/** 角色：admin / member / guest（环境变量里的固定账号默认是正式用户） */
function roleOfUser(uid, db) {
  if (ADMIN_USERS.includes(uid)) return "admin";
  const rec = db?.accounts?.[uid];
  if (rec?.role === "admin" || rec?.role === "member") return rec.role;
  if (loadAccounts()[uid]) return "member";
  return "guest";
}

/** 当前收藏数量 + 配额（limit 为 0 表示不限） */
function quotaOf(uid, db, role) {
  const count = Object.keys(db?.users?.[uid]?.items || {}).length;
  return { count, limit: role === "guest" ? GUEST_LIMIT : 0 };
}

/** 管理员：看有哪些人注册了、各自收了多少部 */
/** 管理员：删掉某个账号（连同他的片库） */
async function handleDeleteUser(body, token) {
  const auth = verifyToken(token);
  if (!auth.ok) return fail(401, "登录已过期，请重新登录");

  const db = await readDb();
  if (roleOfUser(auth.user, db) !== "admin") return fail(403, "只有管理员能删号");

  const uid = normalizeUser(body.user);
  if (!uid) return fail(400, "要删谁？");
  if (uid === auth.user) return fail(400, "不能删自己");
  if (ADMIN_USERS.includes(uid)) return fail(400, "不能删管理员");
  if (!db.accounts[uid]) return fail(404, "没有这个账号");

  await preferenceService.clear(uid);
  delete db.accounts[uid];
  delete db.users[uid];
  db.updatedAt = Date.now();
  await writeDb(db);
  return send(200, { ok: true, deleted: uid });
}

async function handleUsers(token) {
  const auth = verifyToken(token);
  if (!auth.ok) return fail(401, "登录已过期，请重新登录");

  const db = await readDb();
  if (roleOfUser(auth.user, db) !== "admin") return fail(403, "只有管理员能看");

  const users = Object.entries(db.accounts)
    .map(([uid, rec]) => ({
      user: uid,
      role: roleOfUser(uid, db),
      created: Number(rec.c) || 0,
      count: Object.keys(db.users?.[uid]?.items || {}).length,
    }))
    .sort((a, b) => b.created - a.created);

  return send(200, { ok: true, users, limit: GUEST_LIMIT });
}

async function handleLogin(body) {
  const uid = normalizeUser(body.user);
  const password = String(body.password || "");
  if (!uid) return fail(400, "请输入用户名");
  if (!password) return fail(400, "请输入口令");

  const envAccounts = loadAccounts();
  const seeded = envAccounts[uid];
  let passOk = false;
  let accountDb = null;

  if (seeded) {
    passOk = safeEqual(password, seeded);
  } else {
    try {
      accountDb = await readDb();
      const rec = accountDb.accounts[uid];
      if (rec) passOk = checkHashed(password, rec);
    } catch {
      return fail(503, "账号服务暂时不可用，请稍后再试");
    }
  }

  if (!passOk) return fail(401, "用户名或口令不对");

  const exp = Date.now() + TOKEN_TTL_MS;
  // 预设账号无需等待片库；客户端进入后由 pull 刷新角色与收藏数。
  const role = roleOfUser(uid, accountDb);
  const quota = quotaOf(uid, accountDb, role);
  return send(200, { ok: true, token: signToken(uid, exp), exp, user: uid, role, quota });
}

/** 自注册：邀请码可选（设了环境变量 INVITE_CODE 就必须带对） */
async function handleRegister(body) {
  const uid = normalizeUser(body.user);
  const password = String(body.password || "");
  if (!/^[a-z0-9_]{3,20}$/.test(uid)) return fail(400, "用户名用 3-20 位小写字母、数字或下划线");
  if (password.length < 6) return fail(400, "口令至少 6 位");

  // 邀请码改成「可选」：不填也能注册，只是受 200 部限制；填对则成为正式用户
  const invite = String(process.env.INVITE_CODE || "").trim();
  const givenInvite = String(body.invite || "").trim();
  if (givenInvite && invite && givenInvite !== invite) return fail(403, "邀请码不对");
  const role = invite && givenInvite === invite ? "member" : "guest";

  if (loadAccounts()[uid]) return fail(409, "这个用户名已经有人用了");

  let db;
  try {
    db = await readDb();
  } catch {
    return fail(500, "云端存储暂时不可用，稍后再试");
  }

  if (db.accounts[uid]) return fail(409, "这个用户名已经有人用了");
  if (Object.keys(db.accounts).length >= 100) return fail(403, "人数已满，找站长开号");

  const salt = crypto.randomBytes(16).toString("hex");
  db.accounts[uid] = {
    salt,
    hash: hashPassword(password, salt),
    c: Date.now(),
    role: ADMIN_USERS.includes(uid) ? "admin" : role,
  };
  db.updatedAt = Date.now();
  try {
    await writeDb(db);
  } catch {
    return fail(500, "云端存储暂时不可用，稍后再试");
  }

  const exp = Date.now() + TOKEN_TTL_MS;
  // 写入已成功，直接返回本次提交的角色和配额，避免注册响应再等一次完整 Gist 下载。
  const regRole = roleOfUser(uid, db);
  const regQuota = quotaOf(uid, db, regRole);
  return send(200, { ok: true, token: signToken(uid, exp), exp, user: uid, created: true, role: regRole, quota: regQuota });
}

async function handlePull(token, includePreferences = false) {
  const auth = verifyToken(token);
  if (!auth.ok) return fail(401, "登录已过期，请重新登录");
  let db, preferences;
  if (includePreferences) {
    try {
      if (!cachedGistId) throw Error("未初始化");
      const gist = await ghFetch("/gists/" + cachedGistId, {}, {revalidate:true});
      if (!gist?.files || gist.truncated) throw Error("快照不完整");
      db = await readDb(gist);
      if (!loadAccounts()[auth.user] && !db.accounts[auth.user]) return fail(403,"账号已注销");
      preferences = await preferenceService.pull(auth.user, gist);
    } catch {
      return fail(503,"片库与偏好同步未完成，请稍后重试");
    }
  } else db = await readDb();
  // 带上角色和配额：刷新页面后前端只有 token，不重新登录也得知道自己是管理员
  const role = roleOfUser(auth.user, db);
  return send(200, {
    ok: true,
    user: auth.user,
    role,
    quota: quotaOf(auth.user, db, role),
    ...(preferences ? {preferences} : {}),
    state: db.users[auth.user] || emptySlice(),
  });
}

async function handlePush(body, token) {
  const auth = verifyToken(token);
  if (!auth.ok) return fail(401, "登录已过期，请重新登录");

  const db = await readDb();
  const merged = mergeSlice(db.users[auth.user] || emptySlice(), body.state);

  // 普通用户限制收藏数量；正式用户 / 管理员不限
  const role = roleOfUser(auth.user, db);
  const count = Object.keys(merged.items || {}).length;
  if (role === "guest" && count > GUEST_LIMIT) {
    const existing = Object.keys(db.users[auth.user]?.items || {}).length;
    return fail(
      403,
      `普通用户最多收藏 ${GUEST_LIMIT} 部（现在 ${existing} 部）。填邀请码升级成正式用户后不限。`,
    );
  }

  db.users[auth.user] = merged;
  db.updatedAt = Date.now();
  try {
    await writeDb(db);
  } catch (err) {
    return fail(500, `写入失败：${err.message}`);
  }
  return send(200, { ok: true, user: auth.user, state: merged });
}

function health() {
  return send(200, {
    ok: true,
    service: "cinelog-api",
    env: ENV_ID,
    accounts: Object.keys(loadAccounts()).length,
    hasKey: Boolean(process.env.TMDB_KEY),
    hasGist: Boolean(cachedGistId),
  });
}

/* ============================ 入口 ============================ */

exports.main = async (event) => {
  const evt = event && typeof event === "object" ? event : {};
  const httpMethod = String(evt.httpMethod || "").toUpperCase();
  if (httpMethod === "OPTIONS") return { statusCode: 204, headers: CORS, body: "" };

  let body = {};
  if (typeof evt.body === "string" && evt.body) {
    try {
      body = JSON.parse(evt.isBase64Encoded ? Buffer.from(evt.body, "base64").toString("utf8") : evt.body);
    } catch {
      return fail(400, "请求体不是合法 JSON");
    }
  } else if (evt.body && typeof evt.body === "object") {
    body = evt.body;
  } else if (!evt.httpMethod) {
    body = evt; // 网关把请求体直接当 event
  }
  if (!body || typeof body !== "object") body = {};

  try {
    if (!body.action) return health();
    const token = tokenFrom(evt, body);

    switch (body.action) {
      case "ping":
        return health();
      case "login":
        return await handleLogin(body);
      case "register":
        return await handleRegister(body);
      case "pull":
        return await handlePull(token,body.includePreferences === true);
      case "pullPreferences":
      case "pushPreferences": {
        const auth=verifyToken(token);
        if (!auth.ok) return fail(401,"登录已过期，请重新登录");
        try {
          const data=body.action==="pullPreferences" ? await preferenceService.pull(auth.user)
            : await preferenceService.push(auth.user,body.device,body.changes);
          return send(200,{ok:true,user:auth.user,...data});
        } catch (err) {
          if (err.accountRemoved) return fail(403,"账号已注销");
          return err.status===400 ? fail(400,"偏好变更无效") : fail(503,"偏好同步未完成，请稍后重试");
        }
      }
      case "push":
        return await handlePush(body, token);
      case "translate":
        return await handleTranslate(body, token);
      case "deluser":
        return await handleDeleteUser(body, token);
      case "users":
        return await handleUsers(token);
      case "spotlight":
        return await handleSpotlight();
      case "tmdb": {
        const auth = verifyToken(token);
        if (!auth.ok) return fail(401, "登录已过期，请重新登录");
        return await proxyTmdb(String(body.path || "/3/configuration"), body.query || {});
      }
      case "batch": {
        const auth = verifyToken(token);
        if (!auth.ok) return fail(401, "登录已过期，请重新登录");
        return await proxyTmdbBatch(body.requests);
      }
      default:
        return fail(400, "未知的 action");
    }
  } catch (err) {
    return fail(500, err?.message || "服务端异常");
  }
};
