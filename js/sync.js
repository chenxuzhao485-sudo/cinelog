/* GitHub Gist 同步：把整份片库存进一个私有 Gist，多设备共用
 * 只需要一个带 gist 权限的 token，不依赖任何后端服务。
 */

const API = "https://api.github.com";
export const GIST_FILE = "cinelog.json";

export class SyncError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "SyncError";
    this.status = status;
  }
}

const HINT = {
  401: "Token 无效或已过期，请重新生成（需要 gist 权限）。",
  403: "Token 权限不足，或触发了 GitHub 限流。请确认 token 勾选了 gist。",
  404: "找不到这个 Gist：可能已被删除，或 token 没有访问它的权限。",
  422: "GitHub 拒绝了写入（可能是内容过大或格式问题）。",
};

export class GistSync {
  constructor({ token = "", gistId = "" } = {}) {
    this.token = String(token || "").trim();
    this.gistId = String(gistId || "").trim();
  }

  get configured() {
    return Boolean(this.token);
  }

  setToken(token) {
    this.token = String(token || "").trim();
  }

  setGistId(id) {
    this.gistId = String(id || "").trim();
  }

  async request(path, { method = "GET", body, raw = false } = {}) {
    let res;
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new SyncError(`连不上 GitHub：${err.message}`, 0);
    }

    if (!res.ok) {
      let detail = "";
      try {
        const json = await res.json();
        detail = json?.message || "";
      } catch {
        /* ignore */
      }
      const hint = HINT[res.status] || `GitHub 返回 HTTP ${res.status}。`;
      throw new SyncError(detail ? `${hint}（${detail}）` : hint, res.status);
    }

    if (raw) return res.text();
    return res.json();
  }

  /** 校验 token，返回登录名 */
  async whoami() {
    const me = await this.request("/user");
    return { login: me.login, avatar: me.avatar_url, name: me.name || me.login };
  }

  /** 在账号里找已有的 cinelog.json Gist（换设备时不用手填 ID） */
  async findGist() {
    const list = await this.request("/gists?per_page=100");
    for (const gist of list || []) {
      const files = gist.files || {};
      if (files[GIST_FILE]) return gist;
      if (Object.keys(files).some((name) => name.endsWith("cinelog.json"))) return gist;
    }
    return null;
  }

  /** 没有 gistId 时：先找、再建 */
  async ensure(payload) {
    if (this.gistId) return { id: this.gistId, created: false };
    const existing = await this.findGist();
    if (existing) {
      this.gistId = existing.id;
      return { id: existing.id, created: false };
    }
    const created = await this.request("/gists", {
      method: "POST",
      body: {
        description: "影迹 CineLog · 个人片库数据（请勿删除）",
        public: false,
        files: { [GIST_FILE]: { content: JSON.stringify(payload, null, 2) } },
      },
    });
    this.gistId = created.id;
    return { id: created.id, created: true, htmlUrl: created.html_url };
  }

  /** 拉取云端数据（返回 null 表示云端还没有数据） */
  async pull() {
    if (!this.gistId) {
      const found = await this.findGist();
      if (!found) return null;
      this.gistId = found.id;
    }
    const gist = await this.request(`/gists/${this.gistId}`);
    const file = gist.files?.[GIST_FILE];
    if (!file) return { state: null, updatedAt: gist.updated_at };
    let content = file.content || "";
    if (file.truncated && file.raw_url) {
      content = await this.request(new URL(file.raw_url).pathname.replace(/^\/repos/, ""), { raw: true });
      // raw_url 形如 https://gist.githubusercontent.com/...，直接 fetch 更简单：
      content = await (await fetch(file.raw_url)).text();
    }
    if (!content.trim()) return { state: null, updatedAt: gist.updated_at };
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new SyncError("云端数据不是合法 JSON，可能是别的文件被改名了。");
    }
    return { state: parsed.state || parsed, updatedAt: gist.updated_at };
  }

  /** 覆盖写入云端 */
  async push(state) {
    if (!this.gistId) {
      await this.ensure({ app: "cinelog", version: 1, state });
    }
    const body = {
      files: {
        [GIST_FILE]: {
          content: JSON.stringify(
            { app: "cinelog", version: 1, updatedAt: new Date().toISOString(), state },
            null,
            2,
          ),
        },
      },
    };
    const res = await this.request(`/gists/${this.gistId}`, { method: "PATCH", body });
    return { updatedAt: res.updated_at, htmlUrl: res.html_url };
  }

  async destroy() {
    if (!this.gistId) return false;
    await this.request(`/gists/${this.gistId}`, { method: "DELETE" });
    this.gistId = "";
    return true;
  }
}
