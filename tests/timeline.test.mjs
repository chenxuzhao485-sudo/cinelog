import test from "node:test";
import assert from "node:assert/strict";
import {Store, viewingDay} from "../js/store.js";
import {groupFilms} from "../js/timeline.js";

const key = "movie:123";
const entry = {key,id:123,title:"A",type:"movie",status:"watched",addedAt:new Date(2021,11,31,23,59).getTime(),
  watchedAt:new Date(2024,2,1).getTime(),updatedAt:1,note:"keep",watchOnly:true};
function library(overrides) {
  const s = new Store();
  s.importState({items:{[key]:{...entry,...overrides}}},{mode:"replace"});
  return s;
}

test("观影日默认入库日，手动补记不改观看时间、备注或兴趣",()=>{
  const s = library();
  assert.equal(viewingDay(s.get(key)),"2021-12-31");
  const original = {...s.get(key)};
  assert.equal(s.setViewingDay(key,"2020-02-29"),true);
  const {updatedAt,viewedOn,...rest} = s.get(key);
  assert.equal(viewedOn,"2020-02-29");
  assert.deepEqual({...rest,updatedAt:original.updatedAt},original);
  assert.equal(s.all({feedbackOnly:true}).length,0);
  s.update(key,{note:"new"});
  assert.equal(viewingDay(s.get(key)),viewedOn);
});

test("跨端读回、覆盖和恢复默认日期，拒绝无效输入",()=>{
  const s = library(), other = library();
  for (const value of ["2023-02-29","2031-13-40","9999-01-01","0000-01-01","",undefined]) {
    assert.equal(s.setViewingDay(key,value),false);
  }
  assert.equal(library({status:"wish"}).setViewingDay(key,"2020-01-01"),false);
  s.setViewingDay(key,"2018-03-03");
  other.merge(s.exportState());
  assert.equal(viewingDay(other.get(key)),"2018-03-03");
  other.setViewingDay(key,null);
  const next=other.exportState();
  next.items[key].updatedAt++;
  s.merge(next);
  assert.equal(viewingDay(s.get(key)),"2021-12-31");
  assert.equal(viewingDay(library({viewedOn:"2024-02-30"}).get(key)),"2021-12-31");
});

test("切换周、月、年时不丢片，闰日间隔准确，同日和跨年分组可追溯",()=>{
  const rows = ["2023-12-31","2024-01-01","2024-02-28","2024-02-29","2024-02-29","2024-03-01"]
    .map((day,i)=>({day,film:{key:String(i),poster:"p",rating:i,favorite:i===3}}));
  const week=groupFilms(rows,"week",1);
  assert.equal(week[4].at-week[2].at,2);
  assert.equal(week[3].rows.length,2);
  assert.equal(week[3].cover.key,"3");
  const year=groupFilms(rows,"year",30);
  assert.deepEqual(year.map(g=>g.rows.length),[1,1,3,1]);
  for (const groups of [week,year,groupFilms(rows,"month",3)]) assert.deepEqual(groups.flatMap(g=>g.rows),rows);
});
