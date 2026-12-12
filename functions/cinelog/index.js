"use strict";

/**
 * 影迹 CineLog · 共享后端（腾讯云开发云函数）
 *
 * 一个函数干三件事：
 *   1. 口令登录：校验共享口令，签发 30 天的 HMAC token
 *   2. 共享片库：所有人共用一份数据，按每条的 updatedAt 合并
 *   3. TMDB 转发：TMDB Key 只存在服务端环境变量里，前端永远拿不到
 *
 * 调用方式（HTTP 网关把 /api 路由到这个函数）：
 *   POST /api                     { action: "login", password }
 *   POST /api                     { action: "pull", token }
 *   POST /api                     { action: "push", token, state }
 *   GET  /api/tmdb/3/movie/603    （原样转发到 api.themoviedb.org）
 */

const crypto = require("node:crypto");
const https = require("node:https");

const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || "";

const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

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

function textSend(statusCode, text) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: text,
  };
}

/* ============================ Token ============================ */

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function signExp(exp) {
  const secret = process.env.SESSION_SECRET || "";
  const mac = crypto.createHmac("sha256", secret).update(`cinelog|${exp}`).digest();
  return `${exp}.${b64url(mac)}`;
}

function verifyToken(token) {
  const raw = String(token || "").trim();
  if (!raw) return false;
  const [expRaw, sig] = raw.split(".");
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expected = signExp(exp).split(".")[1];
  if (!sig || sig.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

function tokenFrom(event, body) {
  const header = (event.headers || {})["x-cinelog-token"] || (event.headers || {})["X-CineLog-Token"];
  const auth = (event.headers || {}).authorization || (event.headers || {}).Authorization || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : "";
  return body?.token || header || bearer || "";
}

/* ============================ 共享状态存取（GitHub Gist） ============================
 * 免费体验版环境不会给云函数注入腾讯云 API 凭据，用不了云存储/数据库。
 * 云端跑在腾讯云的机器上，出网正常，所以把共享数据放在一个 secret Gist 里：
 *   - 写操作只有持有 GH_TOKEN 的本函数能做，浏览器拿不到 token
 *   - 每次 pull/push 各一个请求，5 人以内远远够用（限额 5000 次/小时）
 * ================================================================================= */

const GH_API = "https://api.github.com";
const GIST_FILE = "cinelog-state.json";

let cachedGistId = process.env.GIST_ID || "";

function ghHeaders() {
  return {
    authorization: `Bearer ${process.env.GH_TOKEN || ""}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "content-type": "application/json",
    "user-agent": "cinelog-api",
  };
}

function emptyState() {
  return { version: 2, items: {}, removed: {}, rev: 0, updatedAt: 0 };
}

async function ghFetch(path, init = {}) {
  const res = await fetch(`${GH_API}${path}`, { ...init, headers: ghHeaders() });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const msg = json?.message || `GitHub ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function readState() {
  if (!process.env.GH_TOKEN) throw new Error("服务端还没配置 GH_TOKEN");
  if (!cachedGistId) return emptyState();

  try {
    const gist = await ghFetch(`/gists/${cachedGistId}`);
    const file = gist?.files?.[GIST_FILE];
    if (!file) return emptyState();
    let content = file.content || "";
    if (file.truncated && file.raw_url) {
      const raw = await fetch(file.raw_url);
      content = await raw.text();
    }
    if (!content.trim()) return emptyState();
    return normalizeRemote(JSON.parse(content));
  } catch (err) {
    if (err.status === 404) return emptyState();
    throw err;
  }
}

async function writeState(state) {
  if (!process.env.GH_TOKEN) throw new Error("服务端还没配置 GH_TOKEN");

  const payload = { [GIST_FILE]: { content: JSON.stringify(state) } };

  if (!cachedGistId) {
    const created = await ghFetch("/gists", {
      method: "POST",
      body: JSON.stringify({
        description: "影迹 CineLog · 共享片库数据（由云函数写入，请勿手改）",
        public: false,
        files: payload,
      }),
    });
    cachedGistId = created.id;
    return cachedGistId;
  }

  const updated = await ghFetch(`/gists/${cachedGistId}`, {
    method: "PATCH",
    body: JSON.stringify({ files: payload }),
  });
  return updated?.id || cachedGistId;
}

function normalizeRemote(raw) {
  const out = emptyState();
  if (!raw || typeof raw !== "object") return out;
  out.rev = Number(raw.rev) || 0;
  out.updatedAt = Number(raw.updatedAt) || 0;
  out.items = raw.items && typeof raw.items === "object" ? raw.items : {};
  out.removed = raw.removed && typeof raw.removed === "object" ? raw.removed : {};
  return out;
}

/** 服务端合并：谁新就用谁；删除记录比条目新则删掉 */
function mergeStates(server, incoming) {
  const merged = normalizeRemote(server);
  const client = normalizeRemote(incoming);

  for (const [key, entry] of Object.entries(client.items)) {
    if (!entry || !entry.key) continue;
    const mine = merged.items[key];
    if (!mine || (Number(entry.updatedAt) || 0) > (Number(mine.updatedAt) || 0)) {
      merged.items[key] = entry;
    }
  }

  for (const [key, ts] of Object.entries(client.removed || {})) {
    const t = Number(ts) || 0;
    if (t > (Number(merged.removed[key]) || 0)) merged.removed[key] = t;
  }

  for (const [key, ts] of Object.entries(merged.removed)) {
    const entry = merged.items[key];
    if (entry && (Number(entry.updatedAt) || 0) <= (Number(ts) || 0)) delete merged.items[key];
  }

  merged.updatedAt = Math.max(
    Number(merged.updatedAt) || 0,
    Number(client.updatedAt) || 0,
    Date.now(),
  );
  merged.rev = (Number(merged.rev) || 0) + 1;
  return merged;
}

/* ============================ TMDB 转发 ============================ */

async function proxyTmdb(restPath, query, method) {
  const key = String(process.env.TMDB_KEY || "").trim();
  if (!key) return fail(500, "服务端还没配置 TMDB Key（环境变量 TMDB_KEY）");

  if (!/^\/3\/[A-Za-z0-9._\-/]*$/.test(restPath)) return fail(400, "非法的接口路径");

  const params = new URLSearchParams(query || {});
  let url = `https://api.tmdb.org${restPath}`;
  const headers = { accept: "application/json" };

  if (key.startsWith("eyJ")) {
    headers.authorization = `Bearer ${key}`;
  } else {
    params.delete("api_key");
    params.set("api_key", key);
  }

  const qs = params.toString();
  if (qs) url += `?${qs}`;

  // api.themoviedb.org 的 DNS 在大陆被污染，直连会超时。
  // 先用 DoH 拿真实 IP，再按 IP 连接（SNI/证书仍用真实域名）。
  let upstream = null;
  let text = "";
  try {
    upstream = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(9000) });
    text = await upstream.text();
  } catch {
    try {
      const ip = await resolveTmdbIp();
      const res = await httpsGet(ip, "api.themoviedb.org", `${restPath}?${qs}`, {
        accept: "application/json",
        ...(headers.authorization ? { authorization: headers.authorization } : {}),
      });
      upstream = { status: res.status, headers: new Headers(res.headers) };
      text = res.body;
    } catch (err) {
      return fail(502, `转发失败：${err.message}`);
    }
  }

  return {
    statusCode: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "cache-control": "public, max-age=120",
    },
    body: text,
  };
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
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("请求超时")));
    req.on("error", reject);
    req.end();
  });
}

/* ============================ 业务动作 ============================ */

async function handleLogin(body) {
  const expected = String(process.env.APP_PASSWORD || "").trim();
  if (!expected) return fail(500, "服务端还没配置口令（环境变量 APP_PASSWORD）");

  const given = String(body.password || "").trim();
  if (!given) return fail(400, "请输入口令");

  const ok = given.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) return fail(401, "口令不对");

  const exp = Date.now() + TOKEN_TTL_MS;
  return send(200, { ok: true, token: signExp(exp), exp });
}

async function handlePull(token) {
  if (!verifyToken(token)) return fail(401, "登录已过期，请重新登录");
  const state = await readState();
  return send(200, { ok: true, state, gistId: cachedGistId });
}

async function handlePush(body, token) {
  if (!verifyToken(token)) return fail(401, "登录已过期，请重新登录");
  const server = await readState();
  const merged = mergeStates(server, body.state);
  try {
    await writeState(merged);
  } catch (err) {
    return fail(500, `写入失败：${err.message}`);
  }
  return send(200, { ok: true, state: merged, gistId: cachedGistId });
}

/* ============================ 入口 ============================ */

function health() {
  return send(200, {
    ok: true,
    service: "cinelog-api",
    env: ENV_ID,
    hasKey: Boolean(process.env.TMDB_KEY),
    hasPassword: Boolean(process.env.APP_PASSWORD),
    hasGist: Boolean(cachedGistId),
  });
}

/**
 * 说明：HTTP 网关会把请求体直接当作 event 传进函数（不是标准的
 * httpMethod/path/body 结构），所以所有动作都走 POST + JSON body：
 *   { action: "login" | "pull" | "push" | "tmdb" | "ping", ... }
 * 同时兼容标准 HTTP 事件结构，方便以后换成别的网关。
 */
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
    body = evt; // 网关把 body 直接当 event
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
      case "pull":
        return await handlePull(token);
      case "push":
        return await handlePush(body, token);
      case "tmdb":
        if (!verifyToken(token)) return fail(401, "登录已过期，请重新登录");
        return await proxyTmdb(String(body.path || "/3/configuration"), body.query || {}, "GET");
      default:
        return fail(400, "未知的 action");
    }
  } catch (err) {
    return fail(500, err?.message || "服务端异常");
  }
};
