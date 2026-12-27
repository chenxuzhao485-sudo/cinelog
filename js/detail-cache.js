// 只缓存由 TMDB 适配器返回的公共详情，永不写入卡片、片库或用户字段。
const TTL = 60 * 60 * 1000;
const MEMORY_LIMIT = 120;
const DISK_LIMIT = 500;
let opening;

function openDb() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  if (!opening) opening = new Promise((resolve, reject) => {
    const req = indexedDB.open("cinelog.details.v1", 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore("details", { keyPath: "key" });
      store.createIndex("time", "t");
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
    req.onerror = req.onblocked = () => reject(new Error("详情缓存不可用"));
  }).catch(() => null);
  return opening;
}

const disk = {
  async read(keys) {
    const db = await openDb();
    if (!db) return [];
    const store = db.transaction("details").objectStore("details");
    return Promise.all(keys.map(key => new Promise((resolve, reject) => {
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    })));
  },
  async write(rows) {
    const db = await openDb();
    if (!db) return;
    const store = db.transaction("details", "readwrite").objectStore("details");
    for (const row of rows) store.put(row);
    const count = store.count();
    count.onsuccess = () => {
      let extra = count.result - DISK_LIMIT;
      if (extra <= 0) return;
      const cursor = store.index("time").openKeyCursor();
      cursor.onsuccess = () => {
        if (!cursor.result || extra-- <= 0) return;
        store.delete(cursor.result.primaryKey);
        cursor.result.continue();
      };
    };
  },
};

const valid = (row, key) => row?.key === key && row.t <= Date.now() && Date.now() - row.t < TTL;
const usable = d => Array.isArray(d.keywords) && (!d.keywordState || d.keywordState === "complete")
  && d.creditsComplete !== false;

export class DetailCache {
  constructor(tmdb, storage = disk) {
    this.tmdb = tmdb;
    this.storage = storage;
    this.memory = new Map();
    this.pending = new Map();
  }

  key(work) {
    return (this.tmdb.lang || "zh-CN") + "/" + work;
  }

  peek(work) {
    const key = this.key(work);
    const row = this.memory.get(key);
    if (valid(row, key)) return row.details;
    this.memory.delete(key);
    return null;
  }

  remember(row) {
    this.memory.set(row.key, row);
    if (this.memory.size > MEMORY_LIMIT) this.memory.delete(this.memory.keys().next().value);
  }

  // 先登记整批，再异步访问磁盘。单片弹窗、标记和重叠批次共用同一份进行中请求。
  load(list, single = false, retryJoined = true) {
    const jobs = new Map();
    const keys = list.map(({ type, id }) => {
      if (!["movie", "tv"].includes(type) || !Number.isSafeInteger(+id) || +id <= 0) return null;
      const work = type + ":" + id;
      const key = this.key(work);
      const hit = this.peek(work);
      const joined = this.pending.has(key);
      if (!hit && !joined) jobs.set(key, { key, work, type, id });
      return { key, hit, joined };
    });
    if (jobs.size) {
      const requests = [...jobs.values()];
      // 先把执行权还给出卡逻辑，IndexedDB 打开与读盘不进入首帧的同步路径。
      const start = single ? Promise.resolve() : new Promise(resolve => setTimeout(resolve, 0));
      const group = start.then(() => this.fetch(requests, single));
      for (const job of requests) {
        const promise = group.then(() => job.details || null).finally(() => this.pending.delete(job.key));
        this.pending.set(job.key, promise);
      }
    }
    const result = Promise.all(keys.map(entry => {
      if (!entry || entry.hit) return entry?.hit || null;
      const task = this.pending.get(entry.key);
      if (!single) return task.catch(() => null);
      // 弹窗复用预取时若该项批量失败，仍允许原单片接口尝试一次。
      if (entry.joined && retryJoined) return task.then(d => d || this.load(list, true, false).then(rows => rows[0]));
      return task;
    }));
    // 动态加载独立于详情请求。分类或缓存失败都不能影响原始结果。
    if (typeof window !== "undefined" && list.length) {
      const locale = this.tmdb.lang || "zh-CN";
      result.then(rows => {
        if (rows.some(d => d?.keywordState === "complete" && d.creditsComplete)) {
          return import("./semantic-cache.js").then(m => m.enqueueProfiles(rows,locale));
        }
      }).catch(() => {});
    }
    return result;
  }

  async fetch(jobs, single) {
    let rows = [], timer;
    try {
      rows = await Promise.race([
        this.storage.read(jobs.map(job => job.key)),
        new Promise(resolve => { timer = setTimeout(() => resolve([]), 100); }),
      ]);
    } catch { /* 隐私模式或存储不可用时只使用内存 */ }
    finally { clearTimeout(timer); }

    const missing = jobs.filter((job, i) => {
      const row = rows[i];
      if (!valid(row, job.key) || row.details?.key !== job.work || !usable(row.details)) return true;
      this.remember(row);
      job.details = row.details;
      return false;
    });
    for (let start = 0; start < missing.length; start += 40) {
      const batch = missing.slice(start, start + 40);
      const saved = [];
      let result;
      if (single) {
        result = [await this.tmdb.details(batch[0].type, batch[0].id)];
      } else {
        try {
          result = await this.tmdb.detailsBatch(batch.map(({ type, id }) => ({ type, id })));
        } catch {
          continue; // 不缓存失败，也不影响已经命中的位置。
        }
      }
      batch.forEach((job, i) => {
        const d = result?.[i];
        if (!d || d.key !== job.work || d.type !== job.type || +d.id !== +job.id) return;
        const t = Date.now();
        job.details = { ...d, keywordsAt: t };
        // 部分成功的数据可以展示，但不能使下次补全误判命中。
        if (!usable(d)) return;
        const row = { key: job.key, t, details: job.details };
        this.remember(row);
        saved.push(row);
      });
      if (saved.length) Promise.resolve().then(() => this.storage.write(saved)).catch(() => {});
    }
  }
}
