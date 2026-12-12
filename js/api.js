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
  } catch {
    /* ignore */
  }
}

async function call(payload, { retryAuth = true } = {}) {
  let res;
  try {
    res = await fetch(API_BASE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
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
    if (auth) clearToken();
    const err = new ApiError(json?.error || `服务器返回 HTTP ${res.status}`, { status: res.status, auth });
    if (auth && retryAuth) err.needsLogin = true;
    throw err;
  }
  return json;
}

/** 用户名 + 口令登录，成功后 token 自动保存 */
export async function login(user, password) {
  const json = await call({ action: "login", user, password });
  if (json?.token) {
    setToken(json.token);
    setUser(json.user || user);
  }
  return json;
}

/** 拉取共享片库 */
export async function pull() {
  const token = getToken();
  if (!token) throw new ApiError("还没登录", { auth: true });
  const json = await call({ action: "pull", token });
  return json.state || null;
}

/** 推送本地片库，返回合并后的服务端状态 */
export async function push(state) {
  const token = getToken();
  if (!token) throw new ApiError("还没登录", { auth: true });
  const json = await call({ action: "push", token, state });
  return json.state || null;
}

/** TMDB 转发（path 形如 /movie/603）—— 返回 TMDB 原始 JSON */
export async function tmdb(path, params = {}) {
  const token = getToken();
  const query = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    query[k] = Array.isArray(v) ? v.join(",") : v;
  }

  let res;
  try {
    res = await fetch(API_BASE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "tmdb", token, path: `/3${path}`, query }),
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
  return data;
}
