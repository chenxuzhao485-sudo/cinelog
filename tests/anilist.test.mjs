import test from "node:test";
import assert from "node:assert/strict";
import { queryTag, enrichWithTmdb, matchAnime, resolveToTmdb, uniqueAnime, distinctEntries } from "../js/anilist.js";

const source={key:"anilist:123",type:"tv",title:"Sora",original:"空の旅",year:2026,id:123,genreIds:[16]};
const hit={key:"tv:42",type:"tv",id:42,title:"天空之旅",original:"空の旅",year:2026,genreIds:[16]};
const page=(media,hasNextPage=false)=>({media,pageInfo:{hasNextPage,total:5000}});

test("旧片库仅隐藏可确认的跨源重复，不删除笔记或混淆同名电影",()=>{
  const entries=[{...source,note:"保留"}, {...hit,features:{genres:[16]}},
    {...source,key:"anilist:901",type:"movie"}];
  assert.deepEqual(distinctEntries(entries).map(e=>e.key),["tv:42","anilist:901"]);
  assert.equal(entries[0].note,"保留");
  assert.equal(entries.length,3);
});

test("拒绝同年不同名、非动画、电影与番剧错配、歧义和跨季误配",async()=>{
  for(const patch of [{original:"別の旅"},{year:2025},{type:"movie"},{genreIds:[35]},{original:"空の旅 第2期"}]) {
    const bad={...hit,...patch};
    assert.equal(matchAnime(source,[bad]),null);
    assert.equal(await resolveToTmdb(source,async()=>({items:[bad]})),null);
  }
  assert.equal(matchAnime(source,[hit,{...hit,key:"tv:43",id:43}]),null);
  assert.equal(matchAnime({...source,original:"",title:"春"},[{...hit,title:"秋",original:""}]),null);
  assert.equal(matchAnime(source,[hit]),hit);
});

test("批量匹配检查所有候选，同时切换 key、id 与类型并去重",async()=>{
  const items=await enrichWithTmdb([source,{...source,id:124,key:"anilist:124"}],async reqs=>{
    assert.equal(reqs[0].path,"/3/search/tv");
    assert.equal(reqs[0].query.query,"空の旅");
    const raw={name:hit.title,original_name:hit.original,id:42,genre_ids:[16],first_air_date:"2026-07-04"};
    return reqs.map(()=>({data:{results:[{...raw,id:100,original_name:"别的作品"},raw]}}));
  });
  assert.equal(items.length,1);
  assert.equal(items[0].key,"tv:42");
  assert.equal(items[0].id,42);
  assert.equal(items[0].anilistKey,"anilist:123");
  assert.equal(uniqueAnime([hit,...items]).length,1);
  const unmapped=await enrichWithTmdb([source],async()=>{throw Error("offline");});
  assert.deepEqual(unmapped,[source]);
});

test("使用首播年筛选、多标签并集、稳定翻页和按排序隔离的缓存",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const {query,variables:v}=JSON.parse(opts.body);
    calls.push(v);
    assert.equal(v.startDate_lesser,20270000);
    assert.equal(v.startDate_greater,20251231);
    assert.equal(v.countryOfOrigin,"JP");
    assert.match(query,/tag:\$tag0/);
    assert.match(query,/tag:\$tag1/);
    assert.match(query,calls.length===3?/SCORE_DESC/:/START_DATE_DESC/);
    const list=Array.from({length:20},(_,i)=>({id:100-i-(v.page-1)*20,format:i?"TV":"MOVIE",
      title:{native:"新作"+i},seasonYear:2025,startDate:{year:2026,month:6,day:22-i}}));
    const data={p0:page(list,v.page===1),p1:page([list[0],{id:9000,startDate:{year:2027}}])};
    return Response.json({data});
  });
  const opts={sort:"year",year:"2026",country:"JP"};
  const a=await queryTag("isekai",1,opts);
  const b=await queryTag("isekai",2,opts);
  assert.equal(a.items[0].type,"movie");
  assert.equal(a.items[0].year,2026);
  assert.equal(a.items.length,20);
  assert.equal(b.items.length,20);
  assert.ok(!a.items.some(x=>b.items.some(y=>x.key===y.key)));
  await queryTag("isekai",1,{...opts,sort:"score"});
  assert.equal(calls.length,3);
});

test("失败响应不缓存为空页，单标签最新不从第 1、3、5 页抽样",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    calls++;
    const {variables,query}=JSON.parse(opts.body);
    assert.equal(variables.page,2);
    assert.ok(!Object.values(variables).includes(null));
    assert.match(query,/START_DATE_DESC/);
    if(calls===1)return Response.json({errors:[{message:"限流"}]},{status:429});
    return Response.json({data:{p0:page([{id:42,seasonYear:2026}])}});
  });
  await assert.rejects(queryTag("idol",2,{sort:"year"}),/限流/);
  const data=await queryTag("idol",2,{sort:"year"});
  assert.equal(data.items[0].year,2026);
  assert.equal(calls,2);
});
