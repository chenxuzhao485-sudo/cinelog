import { tagById } from "./semantic-dictionary.js";
import { semanticCache } from "./semantic-cache.js";
import { storage } from "./util.js";

export const choices = {
  want:["想看",1], interested:["有兴趣",0.35], undecided:["观望",0],
  dislike:["不感兴趣",-0.25], reject:["拒绝",0],
};
export const directions = {
  like:["喜欢",1], interest:["有兴趣",0.35], neutral:["中性",0], less:["少推荐",-0.25], warn:["显示提醒",0],
  exclude:["排除 · 未知也暂缓",0], excludeKnown:["仅排除已确认含有",0], require:["必须包含",1],
};
const uuid = () => crypto.randomUUID();
export const isWork = key => /^(movie|tv|anilist):[1-9]\d{0,12}$/.test(key);
export const isHard = v => ["exclude","excludeKnown","reject"].includes(v);
const active = rows => Object.values(rows).filter(r => !r.deleted);
export const allowed = (key, value, session=false) => {
  if (isWork(key)) return !session && Object.hasOwn(choices,value);
  const t = tagById(key);
  if (!t || t.template || !Object.hasOwn(directions,value)) return false;
  if (session && value==="require") return t.dimension !== "warning";
  return value !== "require" && (t.dimension==="warning" ? ["warn","neutral","less","exclude","excludeKnown"].includes(value) : value!=="warn");
};

function record(key,value,extra={}) {
  const work = isWork(key);
  const r = { key, direction:value, source:"explicit", updatedAt:Date.now(), deleted:value===null,
    strength:value ? (work ? choices : directions)[value][1] : 0 };
  if (!work) r.tagId=key;
  if (work && value) {
    r.title=String(extra.title || key).slice(0,160);
    r.year=Number.isInteger(extra.year) && extra.year>=0 && extra.year<=9999 ? extra.year : 0;
    r.poster=typeof extra.poster==="string" && /^\/[\w.-]{1,179}$/.test(extra.poster) ? extra.poster : "";
    r.evidence=[...new Set((extra.evidence || []).filter(id=>{
      const t=tagById(id);
      return t && !t.template && t.dimension!=="warning";
    }))].slice(0,32);
  }
  return r;
}

export class Preferences {
  constructor(user, disk=storage) {
    this.user=user;
    this.disk=disk;
    this.localKey="cinelog.intent.v1:"+user;
    const data=disk.get(this.localKey,null);
    this.device=data?.device || uuid();
    this.confirmed=data?.confirmed || {};
    this.pending=data?.pending || {};
    this.sessionFilters={};
    this.ready=false;
    this.status="正在核对偏好";
    this.persist();
  }

  persist() {
    // 另一个标签页在网络请求期间产生的不同项也要保留；已确认的操作不能重新排队。
    const other=this.disk.get(this.localKey,null);
    if (other?.device===this.device) {
      for (const [key,r] of Object.entries(other.pending || {})) {
        if (r.opId===this.lastSaved?.[key] || r.opId===this.confirmed[key]?.opId || this.pending[key]) continue;
        this.pending[key]=r;
        this._tags=null;
      }
    }
    const {device,confirmed,pending}=this;
    this.saved=this.disk.set(this.localKey,{device,confirmed,pending});
    this.lastSaved=Object.fromEntries(Object.values(pending).map(r=>[r.key,r.opId]));
  }

  get rows() { return {...this.confirmed,...this.pending}; }
  get persistentPreferences() {
    if (!this._tags) this._tags=active(this.rows).filter(r=>r.tagId);
    return this._tags;
  }
  get intents() { return active(this.rows).filter(r=>isWork(r.key)); }
  get filters() {
    // 离线撤回不能立即放宽已同步的排除，等待服务端确认。
    const protectedRows=Object.keys(this.pending).map(k=>this.confirmed[k])
      .filter(r=>r?.tagId && isHard(r.direction));
    return [...protectedRows,...this.persistentPreferences.filter(r=>isHard(r.direction)||!this.sessionFilters[r.key]),
      ...Object.values(this.sessionFilters)];
  }
  intent(key) {
    const r=this.pending[key] || this.confirmed[key];
    return r && !r.deleted ? r : null;
  }

  set(key,value,extra={},save=true) {
    if (typeof key!=="string" || value===undefined || !allowed(key,value ?? (isWork(key) ? "undecided" : "neutral"))) throw Error("无效的偏好");
    this._tags=null;
    const prior=this.confirmed[key];
    const r=record(key,value,extra);
    this.pending[key]={...r, opId:uuid(),baseRevision:prior?.revision || 0,baseOpId:prior?.opId || ""};
    this.status="有变更待同步";
    if (save) this.persist();
    if (save) this.onEdit?.();
  }

  decide(item,value,profile) {
    const evidence=profile && Object.values(profile.claims).filter(c=>c.state==="present").map(c=>c.tagId);
    this.set(item.key,value,{...item,evidence:evidence || this.intent(item.key)?.evidence});
  }

  temporary(key,value) {
    if (value===null) { delete this.sessionFilters[key]; return; }
    if (!allowed(key,value,true)) throw Error("无效的临时条件");
    this.sessionFilters[key]=record(key,value);
  }

  // 行为推断是可重建的候选，不写入显式偏好或用于硬排除。
  suggestions() {
    const sums=new Map();
    for (const r of this.intents) {
      if (!r.strength) continue;
      for (const key of r.evidence || []) {
        if (this.intent(key) || tagById(key)?.dimension==="warning") continue;
        const row=sums.get(key)||{tagId:key,n:0,sum:0,updatedAt:0};
        row.n++;
        row.sum+=r.strength;
        row.updatedAt=Math.max(row.updatedAt,r.updatedAt);
        sums.set(key,row);
      }
    }
    return [...sums.values()].filter(r=>r.sum>0 || (r.sum<0 && r.n>=3 && !r.tagId.startsWith("genre."))).map(r=>({
      tagId:r.tagId, updatedAt:r.updatedAt, strength:r.sum/r.n,
      direction:r.sum>0?"interest":"less", source:r.n>=3?"inferred":"unconfirmed", count:r.n,
    }));
  }

  // 虚拟想看片单不写入旧版 items，也不改变已看或闯关状态。
  library(entries) {
    const known=new Set(entries.map(e=>e.key));
    const out=entries.filter(e=>e.status!=="wish" || !this.intent(e.key) || this.intent(e.key).direction==="want");
    for (const r of this.intents) {
      if (r.direction!=="want" || known.has(r.key)) continue;
      const [type,id]=r.key.split(":");
      out.push({key:r.key,type:type==="anilist"?"tv":type,id:+id,status:"wish",title:r.title,
        year:r.year,poster:r.poster,updatedAt:r.updatedAt,addedAt:r.updatedAt,virtual:true});
    }
    return out;
  }

  exportData() {
    return {version:1,records:active(this.rows)};
  }

  importData(data) {
    if (data?.version!==1 || !Array.isArray(data.records) || data.records.length>5000 ||
        data.records.some(r=>!r || typeof r.key!=="string" || !allowed(r.key,r.direction) ||
          (r.evidence && !Array.isArray(r.evidence)))) throw Error("偏好文件无效");
    for (const r of data.records) {
      const old=this.intent(r.key);
      if (old && isHard(old.direction) && old.direction!==r.direction) continue;
      this.set(r.key,r.direction,r,false);
    }
    this.persist();
    this.onEdit?.();
  }
}

// 必须先核实拒绝。临时同维度为任一，跨维度同时满足。未知绝不等同 absent。
export function eligibility(book, item, details=null) {
  if (!book.ready) return "sync";
  for (const key of [item.key,item.anilistKey]) {
    const r=key && book.intent(key);
    if (r?.direction==="reject" || r?.direction==="want" || book.confirmed[key]?.direction==="reject") return "work";
    if (r?.direction==="dislike" && Date.now()-r.updatedAt<30*86400000) return "cooldown";
  }
  const filters=book.filters
    .filter(r=>isHard(r.direction)||r.direction==="require"||r.direction==="warn");
  if (!filters.length) return "allow";
  const source=details || item;
  const profile=["movie","tv"].includes(source.type) && source.key===source.type+":"+source.id && Number.isSafeInteger(source.id) && source.id>0
    ? semanticCache.get(source) : null;
  const groups=new Map();
  let uncertain=false, warning=false;
  for (const r of filters) {
    const state=(profile?.claims[r.tagId] || profile?.warnings[r.tagId])?.state || "unknown";
    if (r.direction==="require") {
      const dim=tagById(r.tagId).dimension;
      groups.set(dim,groups.get(dim)||state==="present");
    } else if (r.direction==="warn") {
      if (state==="present") warning=true;
      if (state==="unknown") uncertain=true;
    } else {
      if (state==="present") return "excluded";
      if (state==="unknown" && r.direction==="exclude") return "unknown";
      if (state==="unknown") uncertain=true;
    }
  }
  if ([...groups.values()].some(ok=>!ok)) return "missing";
  return warning ? (uncertain?"warningUnknown":"warning") : uncertain ? "unverified" : "allow";
}

export const notices={
  unverified:"部分内容尚未核实", warning:"含你关注的内容", warningUnknown:"含关注内容 · 部分内容未核实",
};

export class FeedPolicy {
  constructor(book) {
    this.book=book;
    this.results=new Map();
  }
  allows(item,details,card) {
    const result=eligibility(this.book,item,details);
    if (card) card.notice=notices[result] || "";
    this.results.set(item.key,result);
    return result==="allow" || Boolean(notices[result]);
  }
  async select(items,details,limit) {
    const waiting=[];
    const accepted=new Set();
    const needsEvidence=this.book.filters.some(r=>r.direction==="require" &&
      !["genre","warning"].includes(tagById(r.tagId).dimension));
    for (const item of items) {
      const known=details.peek(item.key);
      if (this.allows(item,known)) accepted.add(item.key);
      else if (!known && needsEvidence && this.results.get(item.key)==="missing" && waiting.length<limit) waiting.push(item);
    }
    // 仅本次必须包含的语义条件可能需要关键词。已满足一批时不另发请求。
    if (accepted.size<limit && waiting.length) {
      const full=await details.load(waiting);
      waiting.forEach((item,i)=>{if (full[i] && this.allows(item,full[i])) accepted.add(item.key);});
    }
    return items.filter(item=>accepted.has(item.key));
  }
  summary() {
    const rows=[...this.results.values()];
    const count=(...states)=>rows.filter(x=>states.includes(x)).length;
    const total=rows.length-count("work","cooldown","sync");
    const unknown=count("unknown","unverified","warningUnknown");
    return total ? "候选 "+total+" 部 · 排除 "+count("excluded")+" 部 · 未核实 "+unknown+" 部 · 未满足 "+count("missing")+" 部" : "";
  }
}
