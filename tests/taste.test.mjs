import test from "node:test";
import assert from "node:assert/strict";
import { buildAtlas, layoutAtlas } from "../js/taste-model.js";

const entries=Array.from({length:30},(_,i)=>{
  const type=i<10?"movie":"tv";
  return {type,id:i+1,key:type+":"+(i+1),title:"作品"+i,rating:8,status:i%2?"wish":"watched",
    features:{genres:i<20?[i%2?28:35,18,18]:[16],countries:["日本"],decade:"2020s",
      brands:i===2?["系列"]:[],keywordNames:i>=20?["school life"]:[]}};
});
const genreName={16:"动画",18:"剧情",28:"动作",35:"喜剧"};

test("只按真实成员建边，同一作品的重复标签只计一次",()=>{
  const a=buildAtlas(entries,genreName);
  assert.equal(a.works.length,30);
  const drama=a.index.get("movie|genre:18");
  const action=a.index.get("movie|genre:28");
  assert.equal(drama.count,10);
  assert.equal(drama.links.get(action).count,5);
  assert.equal(action.links.has(a.index.get("movie|genre:35")),false);
  assert.equal(a.index.get("anime|tag:school life").count,10);
  assert.equal(a.index.get("movie|brand:系列").count,1);
  const edges=a.edges;
  for(const {a,b,count} of edges) {
    assert.equal(a.cluster,b.cluster);
    assert.notEqual(a,b);
    if(!a.entry&&!b.entry){
      const both=[...a.links.keys()].filter(n=>n.entry&&b.links.has(n));
      assert.equal(count,both.length);
    }
  }
});

test("星系解锁门槛、三类统计与筛选相互独立",()=>{
  const a=buildAtlas(entries.slice(1),genreName,"movie");
  assert.equal(a.nodes.length,0);
  assert.equal(a.locked[0].count,9);
  assert.deepEqual(a.counts.map(g=>g.count),[9,10,10]);
  assert.ok(buildAtlas(entries,genreName,"tv").works.every(n=>n.cluster==="tv"));
  assert.equal(buildAtlas(entries,genreName,"anime").works.length,10);
});

test("各尺寸布局稳定、节点边界和大小有依据，展示的边来自模型",()=>{
  const a=buildAtlas(entries,genreName);
  for(const [w,h] of [[320,540],[390,610],[900,660],[1366,680],[2100,550]]) {
    layoutAtlas(a,w,h);
    const pos=a.nodes.map(n=>[n.x,n.y]);
    layoutAtlas(a,w,h);
    assert.deepEqual(a.nodes.map(n=>[n.x,n.y]),pos);
    assert.ok(a.lines.every(e=>a.edges.includes(e)));
    for(const n of a.nodes) {
      assert.ok(n.x>=0 && n.x<=w && n.y>=0 && n.y<=h && n.r>0);
      if(n.entry)assert.ok(n.links.has(n.anchor));
    }
    assert.ok(a.index.get("movie|genre:18").r>a.index.get("movie|genre:28").r);
    assert.ok(a.index.get("movie|work:movie:1").r>a.index.get("movie|work:movie:2").r);
  }
});
