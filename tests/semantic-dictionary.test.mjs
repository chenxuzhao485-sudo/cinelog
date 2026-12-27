import test from "node:test";
import assert from "node:assert/strict";
import { tags, dimensions, genreTag, resolveAlias, matchKeyword } from "../js/semantic-dictionary.js";

test("六维词典与审批口径一致，类型按电影和剧集分域", () => {
  assert.deepEqual(dimensions.map(d => tags.filter(t => t.dimension === d).length), [28,23,18,25,18,11]);
  assert.equal(new Set(tags.map(t => t.tagId)).size,123);
  assert.ok(tags.every(t => t.zh.length && t.en.length && t.definition && t.confidenceFloor));
  assert.equal(genreTag("movie",878).tagId, "genre.scifi");
  assert.equal(genreTag("tv",878), undefined);
  assert.equal(genreTag("tv",10765).tagId, "genre.scifi_fantasy");
  assert.equal(genreTag("movie",36).tagId,"genre.history");
  assert.equal(genreTag("movie",10765), undefined);
});

test("中英文别名限定维度，ID 优先，多对一和一对多", () => {
  assert.equal(resolveAlias("爱情").length,2);
  assert.equal(resolveAlias("爱情","theme")[0].tagId,"theme.love");
  assert.equal(resolveAlias("  Time   TRAVEL ")[0].tagId,"plot.time_travel");
  for (const id of [9758,324238]) {
    assert.equal(matchKeyword({ id, name:"欺骗" }).rules[0].tag.tagId,"plot.deception");
  }
  const effects = matchKeyword({ id:1430, name:"self sacrifice" }).rules;
  assert.deepEqual(effects.map(r=>[r.tag.tagId,r.needsReview]),[["plot.sacrifice",false],["theme.sacrifice",true]]);
});

test("歧义、重音、未收录和名称冲突不会被误映射", () => {
  for (const [id,name,status] of [[9758,"déception","conflict"],[389811,"déception","raw_only"],
    [703,"detective","raw_only"],[999000,"revenge","unmapped"],[236429,"locked room","conflict"]]) {
    assert.deepEqual(matchKeyword({id,name}),{status,rules:[]});
  }
  assert.ok(matchKeyword({id:236429,name:"密室谜案"}).rules[0].needsReview);
});
