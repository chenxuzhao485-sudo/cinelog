"use strict";
const {createHash}=require("node:crypto");
const tags=new Set(require("./preference-tags.json"));
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const work=/^(movie|tv|anilist):[1-9]\d{0,12}$/;
const signals={want:1,interested:.35,undecided:0,dislike:-.25,reject:0};
const directions={like:1,interest:.35,neutral:0,less:-.25,exclude:0,excludeKnown:0,warn:0};
const priority=r=>({reject:2,exclude:2,excludeKnown:1})[r?.direction]||0;
const prefix=user=>"preferences-v1-"+createHash("sha256").update(user).digest("hex")+"-";

function check(ok) {
  if (!ok) throw Object.assign(Error("偏好变更无效"),{status:400});
}
function clean(r) {
  check(r && typeof r.key==="string" && typeof r.opId==="string" && uuid.test(r.opId)
    && typeof r.baseOpId==="string" && Number.isSafeInteger(r.baseRevision)
    && r.baseRevision>=0 && (r.baseRevision ? uuid.test(r.baseOpId) : r.baseOpId===""));
  const {key,direction,baseRevision,baseOpId,opId}=r;
  const movie=work.test(key), deleted=direction===null;
  check(movie || tags.has(key));
  const options=movie?signals:directions;
  check(deleted || (typeof direction==="string" && Object.hasOwn(options,direction)));
  if (!movie && !deleted) check(key.startsWith("warning.") ? !["like","interest"].includes(direction) : direction!=="warn");
  const row={key,direction,baseRevision,baseOpId,opId,source:"explicit",deleted,
    strength:deleted?0:options[direction],updatedAt:Date.now()};
  if (!movie) row.tagId=key;
  else if (!deleted) {
    check(typeof r.title==="string" && r.title.length<=160 && Number.isInteger(r.year) && r.year>=0 && r.year<=9999);
    check(typeof r.poster==="string" && r.poster.length<=180 && (!r.poster || /^\/[\w.-]+$/.test(r.poster)));
    check(Array.isArray(r.evidence) && r.evidence.length<=32 && r.evidence.every(id=>tags.has(id)&&!id.startsWith("warning.")));
    Object.assign(row,{title:r.title,year:r.year,poster:r.poster,evidence:[...new Set(r.evidence)]});
  }
  return row;
}

// 不同设备 PATCH 独立文件。相同版本优先保留较严格的操作，再用操作 ID 确定顺序。
function wins(a,b) {
  if (!b || a.revision!==b.revision) return !b || a.revision>b.revision;
  return priority(a)!==priority(b) ? priority(a)>priority(b) : a.opId>b.opId;
}
async function content(file) {
  if (!file.truncated) return file.content;
  const url=new URL(file.raw_url);
  if (url.origin!=="https://gist.githubusercontent.com") throw Error("偏好文件地址无效");
  const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(12000)});
  if (!res.ok) throw Error("偏好文件读取失败");
  return res.text();
}

function createPreferenceService({read,patch,readContent=content}) {
  let queue=Promise.resolve();
  function serialized(fn) {
    const next=queue.then(fn);
    queue=next.catch(()=>{});
    return next;
  }
  async function snapshot(user,device,updated) {
    const gist=updated || await read(user);
    if (!gist?.files || gist.truncated) throw Error("无法完整核对偏好");
    const records={}, names=Object.keys(gist.files).filter(n=>n.startsWith(prefix(user)));
    let mine={};
    for (const name of names) {
      const data=JSON.parse(await readContent(gist.files[name]));
      if (data.version!==1 || !data.records || typeof data.records!=="object" || Array.isArray(data.records)) throw Error("偏好版本不支持");
      if (name===prefix(user)+device+".json") mine=data.records;
      for (const [key,r] of Object.entries(data.records)) {
        if (key!==r.key || !Number.isSafeInteger(r.revision) || r.revision<=0 ||
            clean(r).deleted!==r.deleted) throw Error("偏好记录损坏");
        if (wins(r,records[key])) records[key]=r;
      }
    }
    return {records,mine,names};
  }
  async function push(user,device,changes) {
    check(typeof device==="string" && uuid.test(device) && Array.isArray(changes) && changes.length>0 && changes.length<=50);
    const rows=changes.map(clean);
    check(new Set(rows.map(r=>r.key)).size===rows.length);
    const {records,mine}=await snapshot(user,device);
    const write=[];
    for (const r of rows) {
      const current=records[r.key];
      if (mine[r.key]?.opId===r.opId || current?.opId===r.opId) continue;
      const stale=r.baseRevision!==(current?.revision||0) || r.baseOpId!==(current?.opId||"");
      if (stale && priority(r)<=priority(current)) continue;
      mine[r.key]={...r,revision:(current?.revision||0)+1};
      write.push(r);
    }
    if (!write.length) return {records};
    const name=prefix(user)+device+".json";
    const updated=await patch({[name]:{content:JSON.stringify({version:1,records:mine})}});
    // 直接核对 GitHub 返回的完整服务端快照。缺少回执时才单独回读。
    const after=await snapshot(user,device,updated?.files?.[name] && !updated.truncated ? updated : null);
    if (write.some(r=>after.mine[r.key]?.opId!==r.opId)) throw Error("写入尚未核实，请重试");
    return {records:after.records};
  }
  return {
    pull:async (user,gist)=>({records:(await snapshot(user,undefined,gist)).records}),
    push:(...args)=>serialized(()=>push(...args)),
    clear:user=>serialized(async()=>{
      const {names}=await snapshot(user);
      if (names.length) await patch(Object.fromEntries(names.map(name=>[name,null])));
    }),
  };
}
module.exports={createPreferenceService};
