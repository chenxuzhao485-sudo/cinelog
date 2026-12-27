import { taxonomyVersion } from "./semantic-dictionary.js";
import { buildProfile, inputSignature, rulesVersion } from "./semantic-profile.js";

// 公共、可重算的派生结果。只在内存保留最近的作品，原始详情沿用 Stage 1 IndexedDB。
// 指纹使用无损的字段投影，排除时间戳、用户字段和对象属性顺序。
function signature(d, reviews) {
  return inputSignature(d) + JSON.stringify(
    reviews.map(r => [r.tagId,r.workKey,r.scope,r.state,r.evidenceRef,r.reviewedAt,r.reason]));
}

function freezeProfile(p) {
  for (const bucket of [p.claims, p.warnings]) {
    for (const claim of Object.values(bucket)) {
      if (!Object.isFrozen(claim)) {
        Object.freeze(claim.evidenceRefs);
        Object.freeze(claim);
      }
    }
    Object.freeze(bucket);
  }
  p.unmappedKeywords.forEach(Object.freeze);
  Object.freeze(p.unmappedKeywords);
  Object.freeze(p.metadata.castIds);
  Object.freeze(p.metadata.creatorIds);
  Object.freeze(p.metadata);
  return Object.freeze(p);
}

export class SemanticCache {
  constructor({ limit = 120, version = taxonomyVersion } = {}) {
    this.limit = limit;
    this.taxonomyVersion = version;
    this.rows = new Map();
  }

  // 按作品、片源范围和语言增量替换。升级词典不阻塞启动，不重扫整库。
  get(details, { locale = "zh-CN", scope = "default", reviews = [], reviewVersion = "0" } = {}) {
    const key = JSON.stringify([details.key, locale, scope, reviews.length > 0]);
    const fingerprint = signature(details, reviews);
    const prev = this.rows.get(key);
    if (prev && prev.fingerprint === fingerprint &&
        prev.profile.taxonomyVersion === this.taxonomyVersion &&
        prev.profile.rulesVersion === rulesVersion && prev.profile.reviewVersion === reviewVersion) {
      this.rows.delete(key);
      this.rows.set(key,prev);
      return prev.profile;
    }
    const profile = freezeProfile(buildProfile(details, {
      locale, scope, reviews, reviewVersion, taxonomyVersion:this.taxonomyVersion,
    }));
    this.rows.delete(key);
    this.rows.set(key, { fingerprint, profile });
    if (this.rows.size > this.limit) this.rows.delete(this.rows.keys().next().value);
    return profile;
  }
}

export const semanticCache = new SemanticCache();

const queue = new Map();
let scheduled = false;

function schedule() {
  if (scheduled || !queue.size) return;
  scheduled = true;
  if (typeof globalThis.requestIdleCallback === "function") {
    globalThis.requestIdleCallback(drain, {timeout:1000});
  } else {
    setTimeout(drain,16);
  }
}

function drain(deadline) {
  scheduled = false;
  for (let i=0; i<4 && queue.size; i++) {
    if (i && deadline && deadline.timeRemaining() < 2) break;
    const [key, job] = queue.entries().next().value;
    queue.delete(key);
    try {
      semanticCache.get(job.details, {locale:job.locale});
    } catch (err) {
      console.warn("[semantic] 无法处理该条详情",err.message);
    }
  }
  schedule();
}

// 只预热已拿到的元数据。未处理的相同作品合并为一次，绝不访问 TMDB 或个人片库。
export function enqueueProfiles(rows, locale) {
  for (const details of rows) {
    if (!details || details.keywordState !== "complete" || !details.creditsComplete) continue;
    const key = locale + "/" + details.key;
    queue.set(key,{details,locale});
    if (queue.size > semanticCache.limit) queue.delete(queue.keys().next().value);
  }
  schedule();
}
