import {allowed,isWork} from "./preferences.js";

// 只有服务端回读的版本可以作为下一次编辑的基准，离线旧操作不自动变成新撤销。
function accept(book,response,sent=[]) {
  const {user,records}=response;
  if (user!==book.user || !records || Array.isArray(records) || typeof records!=="object") throw Error("偏好账号或格式不匹配");
  for (const [key,r] of Object.entries(records)) {
    if (key!==r.key || !r.opId || !Number.isSafeInteger(r.revision) ||
      !allowed(key,r.deleted?(isWork(key)?"want":"neutral"):r.direction)) throw Error("请升级客户端后同步");
  }
  for (const [key,r] of Object.entries(book.confirmed)) {
    if (!records[key] || records[key].revision<r.revision) throw Error("云端版本尚未对齐");
  }
  book.confirmed=records;
  book._tags=null;
  for (const op of sent) {
    const current=records[op.key], pending=book.pending[op.key];
    if (!current) throw Error("写入未确认");
    if (current.opId!==op.opId) book.conflicts.add(op.key);
    if (pending?.opId===op.opId) delete book.pending[op.key];
    else if (pending && current.opId===op.opId) {
      // 写入过程中又点了其他状态。仅跟进自己的成功写入。
      pending.baseRevision=current.revision;
      pending.baseOpId=current.opId;
    }
  }
  book.persist();
}

async function run(book,transport) {
  book.status="正在同步";
  book.conflicts=new Set();
  try {
    if (!book.ready || !Object.keys(book.pending).length) accept(book,await transport.pull());
    while (Object.keys(book.pending).length) {
      const batch=Object.values(book.pending).slice(0,50);
      accept(book,await transport.push(book.device,batch),batch);
    }
    book.ready=true;
    book.status=book.conflicts.size ? "多端修改冲突，已采用云端结果，请核对后再编辑" : "已同步";
    if (!book.saved) book.status+=" · 本机存储不可用";
    return true;
  } catch {
    book.ready=false;
    book.status=book.saved ? "云端未核实，变更保留在本机" : "云端未核实，本机存储失败，请先导出";
    return false;
  }
}

export function syncPreferences(book,transport) {
  if (!book.syncing) {
    const fn=()=>run(book,transport);
    const locks=globalThis.navigator?.locks;
    const task=locks ? locks.request(book.localKey,fn) : fn();
    book.syncing=task.finally(()=>{ book.syncing=null; });
  }
  return book.syncing;
}
