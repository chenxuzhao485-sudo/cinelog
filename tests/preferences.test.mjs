import test from "node:test";
import assert from "node:assert/strict";
import {Preferences, FeedPolicy, eligibility, choices} from "../js/preferences.js";
import {Store,inProgress,watchState} from "../js/store.js";
import {FeedEngine} from "../js/feed.js";
import {progress,editions} from "../js/oscars.js";
import {feedCardHtml,feedDecision,gridCardHtml} from "../js/ui.js";

const film={key:"movie:111083",id:111083,type:"movie",title:"尸体",genreIds:[80,9648]};
const book=()=>Object.assign(new Preferences("test"),{ready:true});
test("刷片四个操作，观看事实与五态意图分开",()=>{
  const html=feedCardHtml({item:film});
  const actions=[...html.matchAll(/<button [^>]*data-act="([^"]+)"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)];
  assert.equal((html.match(/<button /g)||[]).length,4);
  assert.deepEqual(actions.map(m=>m.slice(1)),[["want","想看"],["dislike","不想看"],["watched","看过"],["undecided","不知道"]]);
  const b=book();
  for(const [i,[,action]] of actions.filter(m=>m[1]!=="watched").entries()){
    b.decide(film,feedDecision(b,film,action));
    assert.equal(b.intents.length,1);
    assert.equal(b.intent(film.key).direction,action);
    assert.equal(b.intent(film.key).strength,[1,-.25,0][i]);
  }
  assert.deepEqual(b.suggestions(),[]);
  assert.equal(eligibility(b,film),"allow");
});
test("新看过不增加喜好信号，保留原记录解释和后续评分",()=>{
  const s=new Store(),b=book();
  const entry=s.markWatched(film);
  assert.equal(entry.favorite,false);
  assert.equal(entry.rating,0);
  assert.equal(s.markWatched(film),entry);
  assert.equal(s.watched().length,1);
  assert.equal(b.intent(film.key),null);
  const replica=new Store();
  replica.applyServer(s.exportState());
  assert.equal(replica.all({feedbackOnly:true}).length,0);
  assert.equal(replica.tastingEntries({feedbackOnly:true}).length,0);
  replica.saveLog(film,{rating:8});
  assert.equal(replica.all({feedbackOnly:true}).length,1);
  const legacy=s.exportState();
  delete legacy.items[film.key].watchOnly;
  s.importState(legacy,{mode:"replace"});
  assert.equal(s.all({feedbackOnly:true}).length,1);
});
test("想看直接开始、暂停、恢复和完成，电影和剧集均可零进度开始",()=>{
  for (const item of [film,{...film,key:"tv:8",id:8,type:"tv"},{...film,key:"anilist:9",type:"tv",id:9}]){
    const s=new Store(),b=book();
    b.decide(item,"want");
    const wish=b.library([])[0];
    assert.match(gridCardHtml(item,{entry:wish,library:true}),/开始观看/);
    const entry=s.setProgress(item,"watching");
    assert.equal(entry.watchedAt,0);
    assert.equal(s.counts().inProgress,1);
    assert.equal(s.counts().watched,0);
    assert.equal(s.all({feedbackOnly:true}).length,0);
    const pos=item.type==="tv"?{season:2,episode:7}:{minutes:37};
    s.setProgress(item,"paused",pos);
    s.saveLog(item,{note:"留着",favorite:true,rating:8});
    const replica=new Store();
    const data=s.exportState();
    assert.equal(data.items[item.key].type,undefined);
    replica.applyServer(data);
    const r=replica.get(item.key);
    assert.equal(watchState(r),"paused");
    assert.match(gridCardHtml(item,{entry:r,library:true}),/恢复观看/);
    replica.setProgress(item,"watching");
    assert.deepEqual(r.progress,{...pos,state:"watching"});
    replica.markWatched(item);
    assert.equal(r.status,"watched");
    assert.equal(inProgress(r),false);
    assert.equal(replica.counts().inProgress,0);
    replica.unmarkWatched(item.key);
    replica.unmarkWatched(item.key);
    assert.deepEqual(r.progress,{...pos,state:"paused"});
    assert.equal(r.watchedAt,0);
    assert.equal(replica.watched().length,0);
    assert.deepEqual([r.note,r.favorite,r.rating],["留着",true,8]);
    assert.equal(b.intent(item.key).direction,"want");
  }
});
test("取消看过可同步，重复取消不影响后来设置的想看",()=>{
  const s=new Store(),peer=new Store();
  const watched=s.markWatched(film);
  assert.match(gridCardHtml(film,{entry:watched,library:true}),/取消看过/);
  peer.applyServer(s.exportState());
  s.unmarkWatched(film.key);
  assert.ok(s.exportState().removed[film.key]);
  peer.applyServer(s.exportState());
  assert.equal(peer.watched().length,0);
  s.toggle(film,"wish");
  s.unmarkWatched(film.key);
  assert.equal(s.get(film.key).status,"wish");
});
test("旧版季集进度可以继续，单独记笔记、收藏、评分不自动标为已看",()=>{
  const s=new Store(),tv={...film,key:"tv:4",type:"tv",id:4};
  s.importState({items:{[tv.key]:{...tv,status:"watched",progress:{season:1,episode:5}}}});
  assert.equal(inProgress(s.get(tv.key)),true);
  s.setProgress(tv,"paused");
  assert.equal(s.get(tv.key).progress.episode,5);
  s.markWatched(tv);
  assert.equal(inProgress(s.get(tv.key)),false);
  s.saveLog(film,{note:"笔记",favorite:true,rating:8});
  assert.equal(s.get(film.key).watchedAt,0);
  assert.equal(s.watched().length,1);
});
test("旧意图不随渲染改变，拒绝含关联标识及待同步撤销均不可被快捷操作冲掉",()=>{
  const b=book(), item={...film,anilistKey:"anilist:1"};
  b.set(film.key,"interested");
  b.set(item.anilistKey,"reject");
  const before=b.exportData();
  feedCardHtml({item});
  for(const action of ["want","dislike","undecided","watched","intent"])
    assert.equal(feedDecision(b,item,action),undefined);
  assert.deepEqual(b.exportData(),before);
  b.set(film.key,"reject");
  assert.equal(feedDecision(b,film,"undecided"),undefined);
  b.confirmed[film.key]={...b.pending[film.key],revision:2};
  b.set(film.key,null);
  assert.equal(feedDecision(b,film,"undecided"),undefined);
  assert.equal(eligibility(b,film),"work");
});
test("再次点想看沿用意图撤销规则，保留旧版已看记录",()=>{
  const b=book(), entries=[{...film,status:"watched",rating:9,note:"保留"}];
  const before=structuredClone(entries);
  b.decide(film,feedDecision(b,film,"want"));
  assert.deepEqual(b.library(entries),before);
  const undo=feedDecision(b,film,"want");
  assert.equal(undo,null);
  b.decide(film,undo);
  assert.equal(b.pending[film.key].deleted,true);
  assert.deepEqual(b.library(entries),before);
});

test("快速模式、详情失败回退及空池均不回填拒绝或硬排除的作品",async()=>{
  const b=book();
  const engine=new FeedEngine({tmdb:{genres:async()=>({movie:[],tv:[]})},store:new Store()});
  engine.policy=new FeedPolicy(b);
  engine.collect=async()=>[1,2,3].map(id=>({...film,key:"movie:"+id,id,genreIds:[id===2?28:35],vote:8,votes:300}));
  engine.details.load=async items=>{
    assert.deepEqual(items.map(i=>i.id),[3]);
    return [null];
  };
  b.set("movie:1","reject");
  b.set("genre.action","excludeKnown");
  for (const quick of [true,false]) {
    const cards=await engine.fill(3,{quick});
    assert.deepEqual(cards.map(c=>c.item.key),["movie:3"]);
    engine.reset();
  }
  b.set("movie:3","reject");
  assert.deepEqual(await engine.fill(3,{quick:true}),[]);
});
test("旧客户端只读原 items，导入独立备份不新增已看或改变奥斯卡进度",()=>{
  const store=new Store(), b=book();
  const films=editions[0].films;
  store.toggle(films[0].item,"watched");
  store.toggle(films[1].item,"wish");
  const before=store.exportState();
  for (const [i,value] of Object.keys(choices).entries()) b.decide(films[i].item,value);
  const legacy=new Store();
  legacy.importState(before);
  legacy.importState(b.exportData());
  assert.equal(legacy.all().length,2);
  assert.equal(legacy.get(films[1].item.key).status,"wish");
  assert.equal(progress(legacy.all()).seen.size,1);
  assert.equal(progress(b.library(store.all())).seen.size,1);
  assert.deepEqual(store.exportState(),before);
});
test("主路、重放、后到证据和未知预警使用同一准入策略",async()=>{
  const b=book(),policy=new FeedPolicy(b);
  const details={peek:()=>null,load:()=>assert.fail("无需额外详情")};
  assert.deepEqual(await policy.select([film],details,8),[film]);
  b.set("genre.action","excludeKnown");
  const card={item:film};
  assert.equal(policy.allows(film,null,card),true);
  assert.ok(card.notice);
  assert.equal(policy.allows(film,{...film,genreIds:[28]},card),false);
  b.decide(film,"reject");
  assert.deepEqual(await policy.select([film],details,8),[]);
  assert.equal(policy.allows(film,null,card),false);
  b.decide(film,null);
  b.set("warning.gore","exclude");
  assert.deepEqual(await policy.select([film],details,8),[]);
  assert.match(policy.summary(),/未核实 1 部/);
});
test("跨维度必须包含的语义只补待核候选，拒绝项不补全",async()=>{
  const b=book(),policy=new FeedPolicy(b);
  b.temporary("theme.family","require");
  b.set("movie:2","reject");
  const details={peek:()=>null,load:async items=>{
    assert.deepEqual(items,[film]);
    return [{...film,keywords:[{id:10235,name:"family relationships"}]}];
  }};
  const result=await policy.select([film,{...film,id:2,key:"movie:2"}],details,1);
  assert.deepEqual(result,[film]);
});
test("全部 25 种转换每片只留一个意图，观望无负反馈，拒绝仅作用于本片",()=>{
  const b=book();
  for(const from of Object.keys(choices)) for(const to of Object.keys(choices)) {
    b.decide(film,from);
    b.decide(film,to);
    assert.deepEqual(b.intents.map(r=>r.direction),[to]);
    assert.equal(b.intent(film.key).strength,choices[to][1]);
    assert.equal(eligibility(b,{...film,key:"movie:2",id:2}),"allow");
    assert.equal(eligibility(b,film),({reject:"work",want:"work",dislike:"cooldown"})[to]||"allow");
    assert.deepEqual(b.persistentPreferences,[]);
  }
  b.decide(film,null);
  assert.equal(b.intent(film.key),null);
  assert.equal(choices.undecided[1],0);
});
test("长期六维与本次条件独立，导入不接受旧状态、不静默取消拒绝",()=>{
  const b=book();
  for(const id of ["genre.action","theme.family","narrative.parallel","plot.rescue","experience.pace.tight","warning.gore"]) b.set(id,"less");
  b.temporary("genre.action","require");
  assert.equal(eligibility(b,film),"missing");
  b.temporary("genre.mystery","require");
  assert.equal(eligibility(b,film),"allow");
  b.temporary("theme.family","require");
  assert.equal(eligibility(b,film),"missing");
  const c=book();
  b.decide(film,"want");
  c.decide(film,"reject");
  c.importData(JSON.parse(JSON.stringify(b.exportData())));
  assert.deepEqual(c.sessionFilters,{});
  assert.equal(c.persistentPreferences.length,6);
  assert.equal(c.intent(film.key).direction,"reject");
  assert.throws(()=>c.importData({version:1,records:[{key:"movie:1",direction:"watched"}]}));
  assert.throws(()=>b.set("warning.gore","like"));
});
test("硬排除优先于软偏好，未知需明确放行，未就绪不推荐",()=>{
  const b=book();
  b.set("genre.crime","less");
  assert.equal(eligibility(b,film),"allow");
  b.set("genre.crime","excludeKnown");
  assert.equal(eligibility(b,film),"excluded");
  b.set("genre.crime",null);
  b.set("warning.nudity","exclude");
  assert.equal(eligibility(b,film),"unknown");
  b.set("warning.nudity","excludeKnown");
  assert.equal(eligibility(b,film),"unverified");
  b.ready=false;
  assert.equal(eligibility(b,film),"sync");
});
test("独立意图与虚拟想看不修改旧库及已看评分、收藏、笔记、进度",()=>{
  const b=book();
  const old=[{...film,status:"watched",rating:9,favorite:true,note:"x",progress:1}];
  const copy=structuredClone(old);
  for(const s of Object.keys(choices)) {
    b.decide(film,s);
    assert.deepEqual(b.library(old),copy);
    assert.deepEqual(old,copy);
  }
  b.decide(film,"want");
  assert.equal(b.library([])[0].status,"wish");
  assert.equal(b.exportData().records[0].status,undefined);
});
test("单次行为尚未确认，三部作品只形成建议，切换后不残留且不推断敏感偏好",()=>{
  const b=book();
  const claims=["theme.family","warning.gore","genre.action"].map(tagId=>({tagId,state:"present"}));
  const decide=(i,v)=>b.decide({key:"movie:"+i},v,{claims});
  decide(1,"want");
  assert.equal(b.suggestions()[0].source,"unconfirmed");
  decide(1,"dislike");
  assert.deepEqual(b.suggestions(),[]);
  decide(2,"dislike"); decide(3,"dislike");
  assert.deepEqual(b.suggestions().map(r=>[r.tagId,r.source]),[["theme.family","inferred"]]);
  decide(2,"undecided");
  assert.deepEqual(b.suggestions(),[]);
  assert.deepEqual(b.persistentPreferences,[]);
});
