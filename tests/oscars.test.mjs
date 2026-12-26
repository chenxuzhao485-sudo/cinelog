import {test} from "node:test";
import assert from "node:assert/strict";
import {editions,progress,mountChallenge} from "../js/oscars.js";
import {store} from "../js/store.js";

const all = editions.flatMap(e=>e.films);
const done = f => ({key:f.item.key,status:"watched"});

test("98 届最佳影片从新到旧，621 个唯一关卡，每届获奖片排第一",()=>{
  assert.equal(editions.length,98);
  assert.equal(all.length,621);
  assert.equal(new Set(all.map(f=>f.item.key)).size,621);
  for (const [i,e] of editions.entries()) {
    assert.equal(e.number,98-i);
    assert.equal(e.films.filter(f=>f.winner).length,1);
    assert(e.films[0].winner);
    if (i) assert(e.year<=editions[i-1].year);
  }
  for (const [i,f] of all.entries()) {
    assert.equal(f.level,i+1);
    assert.match(f.item.key,/^movie:[1-9]\d*$/);
    assert(f.item.title && f.item.poster && f.item.year);
  }
  assert.equal(all[0].item.original,"One Battle After Another");
  assert.equal(editions.at(-1).films[0].item.original,"Wings");
});

test("获奖及提名各算一次，想看、跳过、剧集均不计入",()=>{
  const p=progress([done(all[0]),done(all[1]),done(all[1]),{...done(all[2]),status:"wish"},
    {...done(all[3]),status:"skipped"},{key:"tv:"+all[2].item.id,status:"watched"}]);
  assert.equal(p.seen.size,2);
  assert.equal(p.next.level,3);
  assert.equal(p.complete,0);
});

test("跨届推进、补片、取消与全部通关",()=>{
  const watched=all.map(done);
  assert.equal(progress(watched.slice(0,10)).next.number,97);
  assert.equal(progress(watched).next,undefined);
  assert.equal(progress(watched).complete,98);
  watched.splice(11,1);
  assert.equal(progress(watched).next.level,12);
  assert.equal(progress(watched).complete,97);
});

test("复用片库并隔离账号，防止再次标记时删除记录",()=>{
  const saved=new Map();
  globalThis.localStorage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
  const handlers={};
  const root={querySelector:()=>({focus(){},scrollIntoView(){},classList:{add(){}}}),querySelectorAll:()=>[],addEventListener:(k,v)=>handlers[k]=v,scrollIntoView(){}};
  store.load("a");
  const item=all[0].item;
  store.toggle(item,"wish");
  store.update(item.key,{note:"keep"});
  const render=mountChallenge(root,store,()=>{});
  render();
  const button={dataset:{mark:item.key},hasAttribute:()=>false};
  for(let i=0;i<2;i++) handlers.click({target:{closest:()=>button}});
  assert.equal(store.get(item.key).note,"keep");
  assert.equal(store.get(item.key).status,"watched");
  assert.match(root.innerHTML,/os-node os-done/);
  store.load("b");render();
  assert.doesNotMatch(root.innerHTML,/os-node os-done/);
  store.load("a");render();
  assert.match(root.innerHTML,/os-node os-done/);
  store.remove(item.key);render();
  assert.doesNotMatch(root.innerHTML,/os-node os-done/);
  delete globalThis.localStorage;
});

test("地图按关数折返，切换片单与地图、选择任意关卡、完成一届",async()=>{
  const {layout}=await import("../js/oscar-map.js");
  for (const e of editions) for (const mobile of [true,false]) {
    const {points,links,width,height}=layout(e.films.length,mobile);
    assert.equal(points.length,e.films.length);
    assert.equal(links.length,e.films.length-1);
    for (const {x,y} of points) assert(x>25 && x<width-25 && y>26 && y<height-40);
  }
  const handlers={};
  const preview={};
  const root={querySelector:s=>s===".os-mission"?preview:({focus(){},scrollIntoView(){},classList:{add(){}}}),querySelectorAll:()=>[],addEventListener:(k,v)=>handlers[k]=v,scrollIntoView(){}};
  const data=new Map();
  const fake={ns:"x",all:()=>[...data.values()],get:k=>data.get(k),toggle:(item,status)=>data.set(item.key,{key:item.key,status})};
  const render=mountChallenge(root,fake,()=>{});
  const click=dataset=>handlers.click({target:{closest:()=>({dataset,hasAttribute:key=>key==="data-mode" && !!dataset.mode})}});
  render();
  assert(root.innerHTML.includes('os-map'));
  assert.equal(root.innerHTML.match(/data-level=/g).length,10);
  assert.equal(root.innerHTML.match(/class="os-ticket"/g).length,11); // 地图十张 + 选中大票
  assert.equal(root.innerHTML.match(/class="os-seal"/g),null);
  assert.match(root.innerHTML,/class="os-original">One Battle After Another/);
  assert.match(root.innerHTML,/progress max="10" value="0"/);
  click({cabinet:""});
  assert.match(root.innerHTML,/即可获得这一届的奖杯/);
  click({cabinet:""});
  const board=root.innerHTML;
  click({level:all[3].item.key});
  assert.equal(root.innerHTML,board);
  assert.match(preview.outerHTML,/class="os-original">Frankenstein/);
  assert(preview.outerHTML.includes('data-mark="'+all[3].item.key+'"'));
  click({mode:true});
  assert(root.innerHTML.includes('os-grid'));
  click({mode:true});
  for (const f of editions[0].films) click({mark:f.item.key});
  assert.equal(root.innerHTML.match(/class="os-seal"/g).length,11);
  assert(root.innerHTML.includes('第 98 届已集齐'));
  assert.match(root.innerHTML,/progress max="10" value="10"/);
  click({cabinet:""});
  assert.match(root.innerHTML,/回看第 98 届，2026 年/);
  assert.match(root.innerHTML,/奖杯柜 · 1/);
  click({go:"0"});
  assert.match(root.innerHTML,/aria-expanded="false" aria-controls="os-awards"/);
  data.delete(all[0].item.key);
  render();
  assert.doesNotMatch(root.innerHTML,/class="os-win/);
  assert.match(root.innerHTML,/奖杯柜 · 0/);
  assert.match(root.innerHTML,/本届还差 1 张/);
  click({go:"1"});
  assert(root.innerHTML.includes('第 11 关'));
});

test("从详情补齐最后一部仍展示本届，切换账号后隐藏奖杯柜",()=>{
  const handlers={};
  const root={querySelector:()=>({focus(){},classList:{add(){}}}),querySelectorAll:()=>[],addEventListener:(k,v)=>handlers[k]=v};
  const entries=all.slice(0,9).map(done);
  const fake={ns:"first",all:()=>entries};
  const render=mountChallenge(root,fake,()=>{});
  render();
  entries.push(done(all[9]));
  render();
  assert.match(root.innerHTML,/第 98 届已集齐/);
  handlers.click({target:{closest:()=>({dataset:{cabinet:""}})}});
  assert.match(root.innerHTML,/回看第 98 届/);
  fake.ns="other";
  entries.length=0;
  render();
  assert.match(root.innerHTML,/奖杯柜 · 0/);
  assert.doesNotMatch(root.innerHTML,/回看第 98 届/);
});
