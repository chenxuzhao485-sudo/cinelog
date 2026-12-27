const { chromium } = require("playwright-core");
// 可选的本地浏览器计时。路由只放行工作区资源，所有业务请求使用模拟数据。
const fs=require('fs'), assert=require('node:assert/strict');
process.chdir(require("node:path").join(__dirname,".."));
const after=new Map();
for(const file of ['index.html','styles.css',...fs.readdirSync('js').filter(x=>x.endsWith('.js')).map(x=>'js/'+x)]) {
  after.set(file,fs.readFileSync(file));

}
const keywords=JSON.parse(fs.readFileSync('tests/fixtures/keywords.json'))[2].keywords;
(async()=>{
const browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
try{
const contexts={};
for(const [version,src] of [['off',after],['on',after]]){
 const ctx=await browser.newContext({viewport:{width:1170,height:800}});
 await ctx.route('**/*',async route=>{
   const url=new URL(route.request().url()), file=url.pathname.slice(1)||'index.html';
   if(url.hostname!=='localhost'||!src.has(file))return route.abort();
   return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('css')?'text/css':'text/html',body:src.get(file)});
 });
 await ctx.addInitScript(({keywords,version})=>{
   localStorage.clear();sessionStorage.setItem('cinelog.stage4:test',version);let seed=17;Math.random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32);localStorage.setItem('cinelog.user.v1','test');
   localStorage.setItem('cinelog.token.v1','local-only');
   localStorage.setItem('cinelog.picks.v1:test','[]');
   localStorage.setItem('cinelog.option:test:saveData','true');
   const movies=Array.from({length:30},(_,i)=>({id:100+i,title:'样片 '+i,overview:'列表',genre_ids:[53],vote_average:7.6,vote_count:400,release_date:'2012-01-01'}));
   window.rows={}; window.stats={tmdb:0,calls:[],sub:[],first:0,done:0};
   new MutationObserver(()=>{if(!stats.first&&document.querySelector('.feed-card[data-key]'))stats.first=performance.now()}).observe(document,{childList:true,subtree:true});
   window.fetch=async(url,opts)=>{
     const b=JSON.parse(opts?.body||'{}');
     const json=data=>new Response(JSON.stringify(data));
     const data=({path})=>{
       if(path.includes('/genre/'))return {genres:[{id:53,name:'惊悚'}]};
       const id=Number(path.split('/').at(-1));
       if(id)return {id,title:'样片',genres:[{id:53,name:'惊悚'}],overview:'完整简介',keywords:{keywords},credits:{cast:[{id:3,name:'角色'}],crew:[{id:20,name:'主创',job:'Director'}]}};
       return {results:path.includes('/tv')?[]:movies};
     };
     if (b.action==='pushPreferences'||b.action==='pullPreferences'){
       for (const op of b.changes||[]) rows[op.key]={...op,revision:op.baseRevision+1};
       return json({ok:true,user:"test",records:rows});
     }
     if(b.action==='pull')return json({ok:true,state:{items:{},removed:{}}});
     if(b.action==='push')return json({ok:true,state:b.state});
     const list=b.requests||[b];if (["tmdb","batch"].includes(b.action)) stats.tmdb+=list.length;
     if(list.some(r=>r.query?.append_to_response)){
       stats.calls.push(b.action);stats.sub.push(list.length);
       await new Promise(r=>setTimeout(r,100));
       stats.done=performance.now();
     }
     if(b.action==='batch')return json({ok:true,results:list.map(r=>({ok:true,data:data(r)}))});
     return b.action==='tmdb'?json(data(b)):json({});
   };
 },{keywords,version});
 contexts[version]=ctx;
}
const results={};
for(let i=0;i<22;i++){
 for(const version of i%2?["off","on"]:["on","off"]){
  const page=await contexts[version].newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror",err=>console.error(err.message));
  for (const state of ["cold","warm"]){
   await page.goto("http://localhost:"+(18900+i)+"/?cache="+state+"#/feed");
   await page.waitForFunction(()=>stats.first>0 && __CINELOG_DEBUG__.app.feed.cards.filter(c=>c.details).length===8);
   const sample=await page.evaluate(()=>({...stats,enabled:!!__CINELOG_DEBUG__.engine.ranker}));
   assert.equal(sample.enabled,version==="on");
   if (state==="cold") assert.ok(sample.first<sample.done);
   const id=version+"-"+state;
   if(i>=2)(results[id]??=[]).push(sample);
  }
  await page.close();
 }
}
for(const [id,rows] of Object.entries(results)){
 const t=rows.map(x=>x.first).sort((a,b)=>a-b);
 console.log(id,rows.length,"median",(t[9]+t[10])/2,"P95",t[18],"all TMDB",[...new Set(rows.map(x=>x.tmdb))],"detail requests",[...new Set(rows.map(x=>x.sub.join(",")))]);
}
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
