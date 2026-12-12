/**
 * 影迹 · TMDB 转发代理（Cloudflare Worker，免费额度每天 10 万次请求，不需要绑卡）
 *
 * 为什么需要它：
 *   api.themoviedb.org 在中国大陆通常无法直连（DNS 被污染），
 *   但 image.tmdb.org（海报）一般可以直连，所以只需要代理接口。
 *
 * 部署方式（二选一，见 README）：
 *   A. Cloudflare 控制台 → Workers & Pages → 创建 Worker → 粘贴本文件 → 部署
 *   B. 本机装 wrangler：cd worker && npx wrangler deploy
 *
 * 部署完得到形如 https://xxx.yyy.workers.dev 的地址，
 * 在应用「设置 → 接口地址」里填 https://xxx.yyy.workers.dev/3
 *
 * 可选加固：在 Worker 的 Settings → Variables 里加 SECRET=<一串随机字符>，
 * 然后在应用设置的「代理密钥」里填同样的值，别人就不能白用你的额度。
 */

const UPSTREAM = "https://api.themoviedb.org";
const ALLOWED_PREFIXES = ["/3/", "/t/p/"];

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-proxy-secret",
  "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
  "access-control-expose-headers": "content-type",
};

function withCors(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  // 让 Cloudflare 边缘缓存帮我们挡住重复请求（TMDB 数据基本不变）
  if (!headers.has("cache-control")) headers.set("cache-control", "public, max-age=300");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (!ALLOWED_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
      return withCors(new Response("影迹代理：只转发 /3/* 与 /t/p/*", { status: 404 }));
    }

    if (env.SECRET) {
      const provided = request.headers.get("x-proxy-secret") || url.searchParams.get("proxy_secret");
      if (provided !== env.SECRET) {
        return withCors(new Response("forbidden", { status: 403 }));
      }
    }

    const target = UPSTREAM + url.pathname + url.search;
    const headers = new Headers();
    headers.set("accept", "application/json");
    const auth = request.headers.get("authorization");
    if (auth) headers.set("authorization", auth);

    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
        redirect: "follow",
      });
    } catch (err) {
      return withCors(new Response(`上游请求失败：${err.message}`, { status: 502 }));
    }

    return withCors(upstream);
  },
};
