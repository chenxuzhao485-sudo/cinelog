import test from "node:test";
import assert from "node:assert/strict";
import {Preferences,eligibility} from "../js/preferences.js";
import {syncPreferences} from "../js/preference-sync.js";
import {Store} from "../js/store.js";
import {tags} from "../js/semantic-dictionary.js";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {createPreferenceService}=require("../functions/cinelog/preferences.js");

function fixture(){
  const files={"cinelog-state.json":{content:"{}"}};
  const io={read:async()=>structuredClone({files}),patch:async updates=>{
    for (const [name,file] of Object.entries(updates)) {
      if (file) files[name]=file;
      else delete files[name];
    }
  }};
  const service=createPreferenceService(io);
  const adapter=(s=service,user="test")=>({
    pull:async()=>({user,...await s.pull(user)}),
    push:async(...args)=>({user,...await s.push(user,...args)}),
  });
  const a=new Preferences("test"),b=new Preferences("test");
  return {a,b,files,io,service,adapter,sync:book=>syncPreferences(book,adapter())};
}
test("云端标签与 Stage 2 一致，非法字段、路径、跨账号访问与未验证快照",async()=>{
  assert.deepEqual(require("../functions/cinelog/preference-tags.json"),tags.filter(t=>!t.template).map(t=>t.tagId));
  const {a,service,sync,adapter}=fixture();
  a.set("genre.action","like");
  const op=a.pending["genre.action"];
  Object.assign(op,{settings:{token:"secret"},strength:100});
  await assert.rejects(service.push("test","../abc",[op]));
  await assert.rejects(service.push("test",a.device,[{...op,key:"genre.fake"}]));
  assert.ok(await sync(a));
  assert.equal(a.intent("genre.action").strength,1);
  assert.equal(a.intent("genre.action").settings,undefined);
  assert.deepEqual((await service.pull("other")).records,{});
  assert.equal(await syncPreferences(a,adapter(service,"other")),false);
  assert.equal(a.ready,false);
});
test("两个服务实例并发不同项、旧设备混写、同项严格优先与主动撤销",async()=>{
  const {a,b,sync,io,files,adapter,service}=fixture();
  const other=adapter(createPreferenceService(io));
  await Promise.all([sync(a),sync(b)]);
  a.set("movie:1","reject"); b.set("genre.action","less");
  assert.deepEqual(await Promise.all([sync(a),syncPreferences(b,other)]),[true,true]);
  files["cinelog-state.json"]={content:"legacy"};
  await Promise.all([sync(a),sync(b)]);
  assert.deepEqual(a.rows,b.rows);
  assert.equal(a.intents.length,1);
  assert.equal(a.persistentPreferences.length,1);
  a.set("movie:2","want"); b.set("movie:2","reject");
  await Promise.all([sync(a),syncPreferences(b,other)]);
  await sync(a);
  assert.equal(a.intent("movie:2").direction,"reject");
  a.set("movie:2",null);
  await sync(a); await sync(b);
  assert.equal(b.intent("movie:2"),null);
  assert.ok(b.confirmed["movie:2"].deleted);
  await service.clear("test");
  assert.deepEqual(files,{"cinelog-state.json":{content:"legacy"}});
});
test("旧解除不能移除新排除，冲突可见，已确认版本可撤销",async()=>{
  const {a,b,sync}=fixture();
  a.set("warning.gore","excludeKnown");
  await sync(a);await sync(b);
  b.set("warning.gore",null);
  assert.equal(eligibility(b,{key:"movie:1"}),"unverified");
  a.set("warning.gore","exclude");
  await sync(a);await sync(b);
  assert.equal(b.intent("warning.gore").direction,"exclude");
  assert.ok(b.conflicts.has("warning.gore"));
  b.set("warning.gore",null);await sync(b);await sync(a);
  assert.equal(a.intent("warning.gore"),null);
});

test("本机待同步的撤销不会提前解除拒绝，跨标签页不同离线操作也保留",async()=>{
  const {sync}=fixture();
  const disk={set(k,v){this[k]=structuredClone(v);return true;},get(k){return this[k];}};
  const a=new Preferences("test",disk),b=new Preferences("test",disk);
  a.set("movie:1","reject");
  b.set("movie:2","undecided");
  const c=new Preferences("test",disk);
  assert.ok(await sync(c));
  assert.equal(c.intents.length,2);
  c.set("movie:1",null);
  assert.equal(eligibility(c,{key:"movie:1"}),"work");
  assert.ok(await sync(c));
  assert.equal(eligibility(c,{key:"movie:1"}),"allow");
});

test("真实云函数路由要求登录，操作对象只取自已登录账号",async t=>{
  const files={"cinelog-state.json":{content:"{}"}};
  const oldEnv=process.env;
  process.env={...oldEnv,GIST_ID:"test",GH_TOKEN:"test",SESSION_SECRET:crypto.randomUUID(),ACCOUNTS:"alice:local,bobby:local"};
  t.after(()=>{process.env=oldEnv;});
  const requests=[];
  let cancelled=0,failWrite=false,etag="",unavailable=false;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    requests.push(init.method || "GET");
    assert.equal(url,"https://api.github.com/gists/test");
    if(unavailable)return Response.json({},{status:503});
    if(etag && init.headers["If-None-Match"]===etag)return new Response(null,{status:304});
    if(init.method==="PATCH"){
      if(failWrite)return Response.json({message:"write refused"},{status:403});
      const patch=JSON.parse(init.body).files;
      Object.assign(files,patch);
      if(patch["cinelog-state.json"]){
        const response=Response.json({files});
        response.text=async()=>{throw Error("large response timed out");};
        response.body.cancel=async()=>{cancelled++;};
        return response;
      }
    }
    return Response.json({files},{headers:{etag}});
  });
  const {main}=require("../functions/cinelog/index.js");
  const request=async body=>JSON.parse((await main(body)).body);
  assert.equal((await main({action:"pullPreferences"})).statusCode,401);
  assert.equal((await main({action:"pull",includePreferences:true})).statusCode,401);
  const login=user=>request({action:"login",user,password:"local"});
  const alice=await login("alice"),bob=await login("bobby");
  const a=new Preferences("alice");
  a.set("movie:1","reject");
  const result=await request({action:"pushPreferences",token:alice.token,user:"bobby",device:a.device,changes:Object.values(a.pending)});
  assert.equal(result.user,"alice");
  assert.equal(result.records["movie:1"].direction,"reject");
  assert.deepEqual((await request({action:"pullPreferences",token:bob.token})).records,{});
  assert.equal(files["cinelog-state.json"].content,"{}");
  await t.test("首次加载合并为一次读取，304 按本人隔离，核验失败不复用旧排除",async()=>{
    const first={action:"pull",includePreferences:true,token:alice.token,user:"bobby"};
    requests.length=0;
    etag='"one"';
    assert.equal((await request(first)).preferences.records["movie:1"].direction,"reject");
    assert.deepEqual(requests,["GET"]);
    assert.deepEqual((await request({...first,token:bob.token})).preferences.records,{});
    assert.deepEqual(requests,["GET","GET"]);
    unavailable=true;
    assert.equal((await main(first)).statusCode,503);
    unavailable=false;
    etag="";
  });
  requests.length=0;
  const created=await request({action:"register",user:"regtest",password:crypto.randomUUID()});
  assert.equal(created.created,true);
  assert.equal(created.role,"guest");
  assert.equal(created.quota.count,0);
  assert.ok(created.token);
  assert.deepEqual(requests,["GET","PATCH"],"注册写入成功后不应再下载整份 Gist");
    assert.equal(cancelled,1);
  requests.length=0;
  await request({action:"pullPreferences",token:created.token});
  assert.deepEqual(requests,["GET"]);
  requests.length=0;
  const pushed=await request({action:"pushPreferences",token:created.token,device:a.device,changes:Object.values(a.pending)});
  assert.equal(pushed.records["movie:1"].direction,"reject");
  assert.deepEqual(requests,["GET","PATCH"]);
    assert.equal(cancelled,1,"偏好写入必须检查完整回执");
    const local=new Store(),other=new Store();
    local.setProgress({key:"tv:42",type:"tv",id:42},"paused",{season:2,episode:3});
    local.markWatched({key:"movie:7",type:"movie",id:7});
    const sync={action:"push",token:created.token,state:local.exportState()};
    delete sync.state.settings;
    assert.equal((await request(sync)).ok,true);
    assert.equal(cancelled,2);
    other.applyServer((await request({action:"pull",token:created.token})).state);
    assert.deepEqual(other.get("tv:42").progress,{season:2,episode:3,state:"paused"});
    assert.equal(other.get("movie:7").status,"watched");
    assert.equal(other.all({feedbackOnly:true}).length,0);
    assert.equal((await request({action:"pullPreferences",token:created.token})).records["movie:1"].direction,"reject");
    failWrite=true;
    assert.match((await request(sync)).error,/write refused/);
    failWrite=false;
  files["cinelog-state.json"].content="{}";
  assert.equal((await main({action:"pull",includePreferences:true,token:created.token})).statusCode,403);
  assert.equal((await main({action:"pullPreferences",token:created.token})).statusCode,403);
});
test("偏好提交不能把缺少本次操作的服务端快照当作成功回执",async()=>{
  const {a,io}=fixture();
  a.set("theme.family","like");
  const service=createPreferenceService({...io,patch:async files=>({
    files:{[Object.keys(files)[0]]:{content:JSON.stringify({version:1,records:{}})}}
  })});
  await assert.rejects(service.push("test",a.device,Object.values(a.pending)),/未核实/);
});
test("写成功但回包丢失，离线恢复幂等重放，本次条件不持久化",async()=>{
  const {adapter,sync}=fixture();
  const disk={set(k,v){this[k]=structuredClone(v);return true;},get(k){return this[k];}};
  const a=new Preferences("test",disk);
  a.temporary("genre.action","require");
  a.set("movie:1","interested");
  const api=adapter();
  assert.equal(await syncPreferences(a,{...api,push:async(...args)=>{await api.push(...args);throw Error();}}),false);
  const next=new Preferences("test",disk);
  assert.deepEqual(next.sessionFilters,{});
  assert.equal(next.device,a.device);
  assert.ok(await sync(next));
  assert.equal(next.intent("movie:1").revision,1);
  assert.deepEqual(next.pending,{});
});
test("写入中再次撤销、批量导入分批、截断文件不能被当作空偏好",async()=>{
  const {a,adapter,io,files,sync}=fixture();
  const api=adapter();
  for(let i=1;i<=52;i++) a.set("movie:"+i,"reject");
  let n=0;
  assert.ok(await syncPreferences(a,{...api,push:async(...args)=>{
    if (!n++) a.set("movie:1",null);
    return api.push(...args);
  }}));
  assert.equal(a.intents.length,51);
  assert.equal(a.confirmed["movie:1"].revision,2);
  const file=Object.values(files)[1];
  file.truncated=true;
  assert.equal(await sync(a),false);
  const s=createPreferenceService({...io,readContent:f=>f.content});
  assert.equal(await syncPreferences(a,adapter(s)),true);
  assert.equal(a.intents.length,51);
});
