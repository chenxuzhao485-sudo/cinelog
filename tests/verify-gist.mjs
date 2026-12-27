// 显式运行才创建一次性非公开 Gist。只接受本次创建的 ID，不读取项目配置或现有片库。
import {execFile} from "node:child_process";
import assert from "node:assert/strict";
import {Preferences} from "../js/preferences.js";
import {syncPreferences} from "../js/preference-sync.js";
import {createPreferenceService} from "../functions/cinelog/preferences.js";
if (process.argv[2]!=="--temporary-gist") throw Error("需要 --temporary-gist");
const marker="Cinelog isolated sync test "+crypto.randomUUID();
function gh(method,path,body) {
  return new Promise((resolve,reject)=>{
    const args=["api",path,"--method",method,...(body?["--input","-"]:[])];
    const child=execFile("gh",args,{timeout:40000,maxBuffer:8*1024*1024,windowsHide:true},(err,out,stderr)=>{
      if(err) return reject(Error(method+" failed "+(stderr.match(/HTTP \d+|TLS handshake timeout|connection reset|i\/o timeout/)?.[0]||err.code)));
      resolve(out?JSON.parse(out):null);
    });
    child.stdin.end(body?JSON.stringify(body):"");
  });
}
const main="cinelog-state.json";
const created=await gh("POST","/gists",{description:marker,public:false,files:{[main]:{content:"{}"}}});
assert.ok(/^[a-f0-9]+$/.test(created.id) && created.description===marker && !created.public);
const path="/gists/"+created.id;
async function retry(method) {
  for(let n=0;;n++) {
    try { return await gh(method,path); }
    catch(err) {
      if (method==="DELETE" && /HTTP 404/.test(err.message)) return;
      if (n>=2 || /HTTP 4/.test(err.message)) throw err;
    }
  }
}
const read=()=>retry("GET");
const patch=files=>gh("PATCH",path,{files});
const user="synthetic";
function device() {
  const s=createPreferenceService({read,patch});
  const book=new Preferences(user);
  const transport={pull:async()=>({user,...await s.pull(user)}),
    push:async(...args)=>({user,...await s.push(user,...args)})};
  return {book,sync:()=>syncPreferences(book,transport)};
}
try {
  const a=device(), b=device();
  const both=async()=>assert.deepEqual(await Promise.all([a.sync(),b.sync()]),[true,true]);
  await both();
  a.book.set("movie:1","interested");b.book.set("warning.gore","excludeKnown");
  await both();await both();
  assert.deepEqual(a.book.rows,b.book.rows);
  assert.equal(a.book.intents.length,1);
  assert.equal(a.book.persistentPreferences.length,1);
  console.log("PASS concurrent writes from two clients");
  b.book.set("warning.gore",null);
  a.book.set("warning.gore","exclude");assert.ok(await a.sync());
  assert.ok(await b.sync());
  assert.equal(b.book.intent("warning.gore").direction,"exclude");
  assert.ok(b.book.conflicts.size);
  a.book.set("movie:1","reject"); b.book.set("movie:1","want");
  await both();await both();
  assert.equal(a.book.intent("movie:1").direction,"reject");
  assert.deepEqual(a.book.rows,b.book.rows);
  console.log("PASS stale release and concurrent conflict");
  await patch({[main]:{content:JSON.stringify({version:4,users:{}})}});
  b.book.set("movie:1",null);assert.ok(await b.sync());assert.ok(await a.sync());
  assert.ok(a.book.confirmed["movie:1"].deleted);
  const gist=await read();
  assert.equal(Object.keys(gist.files).length,3);
  assert.equal(JSON.parse(gist.files[main].content).version,4);
  console.log("PASS legacy PATCH and explicit removal");
  const name=Object.keys(gist.files).find(n=>n.endsWith(a.book.device+".json"));
  // 合法 JSON 后追加空白，触发 GitHub 截断而不引入任何额外用户信息。
  await patch({[name]:{content:gist.files[name].content+" ".repeat(1100000)}});
  const large=await read();
  assert.equal(large.files[name].truncated,true);
  const full=await createPreferenceService({read,patch}).pull(user);
  assert.deepEqual(full.records,a.book.rows);
  console.log("PASS truncated file and raw readback");
} finally {
  await retry("DELETE");
  await assert.rejects(read(),/HTTP 404/);
  console.log("PASS temporary Gist deleted, confirmed HTTP 404");
}
