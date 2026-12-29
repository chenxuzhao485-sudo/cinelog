/* 共享后端客户端：口令登录 / 拉取共享片库 / 推送 / TMDB 转发
 *
 * 所有请求都是 POST + JSON，body 形如 { action, ... }。
 * 云函数地址见 config.js；口令只存在服务端，前端拿不到 TMDB Key。
 */

import { API_BASE, TOKEN_KEY, USER_KEY } from "./config.js";

export class ApiError extends Error {
  constructor(message, { status = 0, auth = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.auth = auth;
  }
}

export function getUser() {
  try {
    return localStorage.getItem(USER_KEY) || "";
  } catch {
    return "";
  }
}

export function setUser(user) {
  try {
    localStorage.setItem(USER_KEY, user);
  } catch {
    /* ignore */
  }
}

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem("cinelog.me.v1");
  } catch {
    /* ignore */
  }
}


/** 带重试的 POST：CloudBase 边缘节点偶发证书/网络抖动，重试一次基本能过 */
async function postJson(payload, { retries = 2, timeout = 15000 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
      });
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw new ApiError(`连不上服务器：${lastErr?.message || "网络错误"}`, { status: 0 });
}

async function call(payload, { retryAuth = true } = {}) {
  let res;
  try {
    res = await fetch(API_BASE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new ApiError(`连不上服务器：${err.message}`, { status: 0 });
  }

  let json = null;
  const text = await res.text();
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError("服务器返回了无法解析的内容", { status: res.status });
  }

  if (!res.ok || json?.ok === false) {
    const auth = res.status === 401;
    if (auth && (!payload.token || payload.token === getToken())) clearToken();
    const err = new ApiError(json?.error || `服务器返回 HTTP ${res.status}`, { status: res.status, auth });
    if (auth && retryAuth) err.needsLogin = true;
    throw err;
  }
  return json;
}

/** 用户名 + 口令登录，成功后 token 自动保存 */
const ME_KEY = "cinelog.me.v1";
const DEFAULT_ME = { role: "guest", quota: { count: 0, limit: 200 } };

function readMeCache() {
  try {
    const raw = localStorage.getItem(ME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.role) return null;
    return parsed;
  } catch {
    return null;
  }
}

// 先用手上次记下的角色渲染，pull 回来再校正——避免刷新瞬间从「管理员」闪成「普通用户」
let me = readMeCache() || { ...DEFAULT_ME, quota: { ...DEFAULT_ME.quota } };

export function getRole() {
  return me.role;
}

export function getQuota() {
  return me.quota;
}

export function setMe(next) {
  if (next && next.role) me.role = next.role;
  if (next && next.quota) me.quota = next.quota;
  try {
    localStorage.setItem(ME_KEY, JSON.stringify(me));
  } catch {
    /* 存不下就算了 */
  }
}

export function clearMe() {
  me = { ...DEFAULT_ME, quota: { ...DEFAULT_ME.quota } };
  try {
    localStorage.removeItem(ME_KEY);
  } catch {
    /* ignore */
  }
}

/** 管理员：看有哪些人注册了 */
export async function listUsers() {
  const res = await call({ action: "users" });
  return res.users || [];
}

export async function login(user, password) {
  const json = await call({ action: "login", user, password });
  if (json?.token) {
    setToken(json.token);
    setUser(json.user || user);
    setMe(json);
  }
  return json;
}

/** 自注册账号，成功后自动登录 */
export async function register(user, password, invite = "") {
  const json = await call({ action: "register", user, password, invite });
  if (json?.token) {
    setToken(json.token);
    setUser(json.user || user);
    setMe(json);
  }
  return json;
}

// 页面解析期间就开始读取，片库和偏好共用这一份按账号核实的快照。
let startup, started = false;
export function warmStartup() {
  const token = getToken(), user = getUser();
  if (started || !token || !user) return;
  started = true;
  const task = call({action:"pull",token,includePreferences:true});
  task.catch(()=>{}); // 主模块尚未加载，稍后由 takeStartup 处理失败。
  startup = {token,user,task};
}

export async function takeStartup() {
  warmStartup();
  const token = getToken(), user = getUser();
  const pending = startup;
  startup = null;
  if (!token || !user) throw new ApiError("还没登录", {auth:true});
  const json = await (pending?.token === token && pending.user === user
    ? pending.task : call({action:"pull",token,includePreferences:true}));
  if (user!==getUser() || token!==getToken() || (json.user && json.user!==user)) throw new ApiError("账号已切换");
  setMe(json);
  return json;
}

export async function pull() {
  const token = getToken();
  if (!token) throw new ApiError("还没登录", { auth: true });
  const json = await call({ action: "pull", token });
  setMe(json); // 刷新页面后靠这次调用恢复角色
  return json.state || null;
}

/** 推送本地片库，返回合并后的服务端状态 */
export async function push(state) {
  const token = getToken();
  if (!token) throw new ApiError("还没登录", { auth: true });
  const json = await call({ action: "push", token, state });
  return json.state || null;
}

export function preferenceTransport(user, initial) {
  const send = (action, data={}) => {
    const token=getToken();
    if (!token || getUser()!==user) throw new ApiError("账号已切换");
    return call({action,token,...data});
  };
  return {
    async pull() {
      const snapshot = await initial;
      // 兼容尚未支持合并读取的云函数。空值或损坏的数据仍需通过原校验。
      if (snapshot && "preferences" in snapshot) return {user:snapshot.user,records:snapshot.preferences?.records};
      return send("pullPreferences");
    },
    push:(device,changes)=>send("pushPreferences",{device,changes}),
  };
}

/** 机器翻译（服务端优先走腾讯云 TMT，没配密钥时退回 MyMemory） */
export async function translate(texts) {
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t || "")).filter((t) => t.trim());
  if (!list.length) return [];
  const token = getToken();
  if (!token) throw new ApiError("还没登录", { auth: true });
  const json = await call({ action: "translate", token, texts: list });
  return Array.isArray(json?.texts) ? json.texts : [];
}

/* ---------------------------- TMDB 本地缓存 ----------------------------
 * 海报墙这种场景，同一个接口短时间内会被反复请求（换一批、来回切页）。
 * 这里做两层：内存 LRU（本页有效）+ localStorage（跨刷新，6 小时）。
 * -------------------------------------------------------------------- */

const TMDB_TTL = 6 * 60 * 60 * 1000;
const TMDB_MAX = 180;
const TMDB_LS = "cinelog.tmdb.v1";

const memCache = new Map();
const inflight = new Map();

function readDisk() {
  try {
    const raw = localStorage.getItem(TMDB_LS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

let diskCache = readDisk();
let diskTimer = 0;

function flushDisk() {
  if (diskTimer) return;
  diskTimer = setTimeout(() => {
    diskTimer = 0;
    try {
      localStorage.setItem(TMDB_LS, JSON.stringify(diskCache));
    } catch {
      // 超出配额就丢掉一半最旧的
      const keys = Object.keys(diskCache);
      for (const key of keys.slice(0, Math.ceil(keys.length / 2))) delete diskCache[key];
      try {
        localStorage.setItem(TMDB_LS, JSON.stringify(diskCache));
      } catch {
        /* ignore */
      }
    }
  }, 800);
}

// 附带关键词的详情由公共详情缓存统一管理。不要再从 6 小时的列表缓存
// 读回残缺响应，也不要把每批演职员、视频和相似片同步序列化到 localStorage。
function isDetail(key) {
  return /^\/3\/(movie|tv)\/\d+\?/.test(key) && key.includes("keywords");
}

function cacheGet(key) {
  if (isDetail(key)) return null;
  const now = Date.now();
  const mem = memCache.get(key);
  if (mem && now - mem.t < TMDB_TTL) return mem.v;
  const disk = diskCache[key];
  if (disk && now - disk.t < TMDB_TTL) {
    memCache.set(key, disk);
    return disk.v;
  }
  if (disk) delete diskCache[key];
  return null;
}

function cacheSet(key, value) {
  if (isDetail(key)) return;
  const entry = { t: Date.now(), v: value };
  memCache.set(key, entry);
  if (memCache.size > TMDB_MAX) memCache.delete(memCache.keys().next().value);

  diskCache[key] = entry;
  const keys = Object.keys(diskCache);
  if (keys.length > TMDB_MAX) {
    for (const k of keys.slice(0, keys.length - TMDB_MAX)) delete diskCache[k];
  }
  flushDisk();
}

/** TMDB 转发（path 形如 /movie/603）—— 返回 TMDB 原始 JSON */
/** TMDB 转发（path 形如 /movie/603）—— 返回 TMDB 原始 JSON */
export async function tmdb(path, params = {}) {
  const token = getToken();
  const query = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    query[k] = Array.isArray(v) ? v.join(",") : v;
  }

  const cacheKey = `/3${path}?${JSON.stringify(query)}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);

  const task = (async () => {
    let res;
    try {
      res = await fetch(API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "tmdb", token, path: `/3${path}`, query }),
      signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      throw new ApiError(`连不上服务器：${err.message}`, { status: 0 });
    }

    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new ApiError("接口返回了无法解析的内容（可能被网关拦截成 HTML）。", { status: res.status });
    }

    if (!res.ok) {
      throw new ApiError(data?.status_message || data?.error || `TMDB 返回 HTTP ${res.status}`, { status: res.status });
    }

    cacheSet(cacheKey, data);
    return data;
  })();

  inflight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflight.delete(cacheKey);
  }
}
/** 批量转发：一次往返拿多个 TMDB 结果，顺序与入参一致 */
/** 登录页背景：本周热门海报（免登录），失败就当没有 */
let pendingSpot;
export async function spotlight() {
  const key = "public:spotlight:v1";
  const fallback = diskCache[key];
  const hit = cacheGet(key);
  if (hit) return hit;
  if (!pendingSpot) pendingSpot = fetchSpotlight().then(items => {
    if (items.length) cacheSet(key, items);
    return items.length ? items : (fallback?.v || []);
  }).finally(() => { pendingSpot = null; });
  return pendingSpot;
}

async function fetchSpotlight() {
  try {
    const res = await postJson({ action: "spotlight" }, { timeout: 12000 });
    const json = await res.json().catch(() => null);
    return json?.items || [];
  } catch {
    return [];
  }
}

export async function tmdbBatch(requests) {
  // 批量接口仅缓存公共片目，按原顺序拼回命中项与新增项。
  const keys = requests.map(r => r.path + "?" + JSON.stringify(r.query || {}));
  const missing = new Map();
  const hits = keys.map((key, i) => {
    const data = cacheGet(key);
    if (!data) missing.set(key, requests[i]);
    return data;
  });
  if (!missing.size) return hits.map(data => ({ok:true, data}));
  const fresh = await fetchBatch([...missing.values()]);
  const results = new Map();
  [...missing.keys()].forEach((key, i) => {
    const row = fresh[i];
    results.set(key, row);
    if (row?.ok && row.data && !isDetail(key) && JSON.stringify(row.data).length < 24000) cacheSet(key, row.data);
  });
  return keys.map((key,i) => hits[i] ? {ok:true, data:hits[i]} : results.get(key));
}

async function fetchBatch(requests) {
  const token = getToken();
  let res;
  try {
    res = await fetch(API_BASE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "batch", token, requests }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new ApiError(`连不上服务器：${err.message}`, { status: 0 });
  }

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError("接口返回了无法解析的内容", { status: res.status });
  }
  if (!res.ok || json?.ok === false) {
    throw new ApiError(json?.error || `服务器返回 HTTP ${res.status}`, { status: res.status, auth: res.status === 401 });
  }
  return json.results || [];
}
