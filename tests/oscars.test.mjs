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
  button.dataset={unmark:item.key};
  handlers.click({target:{closest:()=>button}});
  assert.equal(store.get(item.key).note,"keep");
  assert.equal(store.watched().length,0);
  assert.doesNotMatch(root.innerHTML,/os-node os-done/);
  delete globalThis.localStorage;
});

function challengeFixture(entries=[]) {
  const data=new Map(entries.map(e=>[e.key,e]));
  const handlers={},preview={};
  const dialog={dataset:{},showModal(){},querySelector:()=>null};
  const slot={querySelector:()=>dialog};
  const root={
    querySelector(s){
      if(s===".os-cabinet")return slot;
      if(s===".os-stage")return preview;
      return {focus(){},scrollIntoView(){}};
    },
    querySelectorAll:()=>[],
    addEventListener:(k,v)=>handlers[k]=v,
    scrollIntoView(){}
  };
  const fake={ns:"first",all:()=>[...data.values()],get:k=>data.get(k),unmarkWatched:k=>data.delete(k),markWatched:item=>data.set(item.key,{key:item.key,status:"watched"})};
  const render=mountChallenge(root,fake,()=>{});
  const click=dataset=>handlers.click({target:{closest:()=>({dataset,closest:()=>null,hasAttribute:key=>key==="data-mode" && !!dataset.mode})}});
  render();
  return {root,data,preview,click,slot,fake,render};
}

test("本届只展示一张主票，切换影片时保留片带，标记看过后收藏票根",()=>{
  const {root,click,preview,render}=challengeFixture();
  assert.equal(root.innerHTML.match(/class="os-ticket"/g).length,1);
  assert.equal(root.innerHTML.match(/class="os-node/g).length,10);
  assert.doesNotMatch(root.innerHTML,/CINELOG|盖章|os-seal/);
  assert.match(root.innerHTML,/class="os-stub"/);
  assert.match(root.innerHTML,/标记看过/);
  assert.match(root.innerHTML,/class="os-original">One Battle After Another/);
  assert.match(root.innerHTML,/progress max="10" value="0"/);
  const board=root.innerHTML;
  click({level:all[3].item.key});
  assert.equal(root.innerHTML,board);
  assert.match(preview.outerHTML,/class="os-original">Frankenstein/);
  assert(preview.outerHTML.includes('data-mark="'+all[3].item.key+'"'));
  click({mark:all[3].item.key});
  assert.match(root.innerHTML,/is-torn is-tearing/);
  assert.match(root.innerHTML,/票根已收藏/);
  assert.match(root.innerHTML,/progress max="10" value="1"/);
  render();
  click({mode:true});
  assert.match(root.innerHTML,/os-grid/);
  assert.ok(root.innerHTML.includes('data-unmark="'+all[3].item.key+'"'));
  click({unmark:all[3].item.key});
  assert.match(root.innerHTML,/progress max="10" value="0"/);
  click({mark:all[3].item.key});
  click({mode:true});
  assert.match(root.innerHTML,/os-stage is-torn/);
  assert.doesNotMatch(root.innerHTML,/os-stub|is-tearing/);
});

test("按届解锁金像、撤销和跨届继续",()=>{
  const {root,data,click,slot,render}=challengeFixture();
  click({cabinet:""});
  assert.match(slot.innerHTML,/金像预览/);
  assert.match(slot.innerHTML,/还差 10 部/);
  for(const f of editions[0].films) click({mark:f.item.key});
  assert.match(root.innerHTML,/第 98 届已集齐/);
  assert.match(root.innerHTML,/progress max="10" value="10"/);
  click({cabinet:""});
  assert.match(slot.innerHTML,/已收藏/);
  assert.match(slot.innerHTML,/最佳影片《一战再战》/);
  assert.match(root.innerHTML,/奖杯柜 · 1/);
  click({go:"1"});
  click({cabinet:""});
  assert.match(slot.innerHTML,/最佳影片《一战再战》/);
  assert.match(slot.innerHTML,/第 97 届，2025 年，未解锁/);
  click({go:"0"});
  assert.match(root.innerHTML,/取消看过/);
  click({unmark:all[0].item.key});
  assert.match(root.innerHTML,/progress max="10" value="9"/);
  assert.match(root.innerHTML,/os-stub/);
  assert.doesNotMatch(root.innerHTML,/class="os-win/);
  assert.match(root.innerHTML,/奖杯柜 · 0/);
  assert.match(root.innerHTML,/还差 1 部/);
  click({go:"1"});
  assert.match(root.innerHTML,/第 11 关/);
});

test("从详情补齐最后一部仍展示本届，切换账号后清空收藏",()=>{
  const {root,data,fake,render}=challengeFixture(all.slice(0,9).map(done));
  data.set(all[9].item.key,done(all[9]));
  render();
  assert.match(root.innerHTML,/第 98 届已集齐/);
  fake.ns="other";
  data.clear();
  render();
  assert.match(root.innerHTML,/奖杯柜 · 0/);
  assert.doesNotMatch(root.innerHTML,/已集齐|is-torn/);
});
