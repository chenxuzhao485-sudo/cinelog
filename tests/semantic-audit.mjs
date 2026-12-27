// 离线回放冻结的 TMDB 样本。输出画像覆盖率，不把覆盖率当成人工标注准确率。
import { performance } from "node:perf_hooks";
import { movies } from "./semantic-samples.mjs";
import { dimensions, tags, taxonomyVersion, matchKeyword } from "../js/semantic-dictionary.js";
import { SemanticCache } from "../js/semantic-cache.js";
import { buildProfile, rulesVersion } from "../js/semantic-profile.js";

const profiles = movies.map(d => buildProfile(d));
const claims = p => [...Object.values(p.claims), ...Object.values(p.warnings)];
const stats = {};
for (const dim of [...dimensions,"all"]) {
  const groups = profiles.map(p => claims(p).filter(c=>dim==="all" || c.dimension===dim));
  const rows = groups.flat();
  stats[dim] = {
    films: groups.filter(group => group.some(c=>c.state==="present")).length,
    total: rows.length, present:rows.filter(c=>c.state==="present").length,
    unknown:rows.filter(c=>c.state==="unknown").length,
    pending:rows.filter(c=>c.verificationStatus==="pending").length,
  };
}
const hasExtra = p => Object.values(p.claims).some(c=>c.dimension!=="genre" && c.state==="present");
const keywords=movies.flatMap(d=>d.keywords);
const summary={
  taxonomyVersion, rulesVersion, films:movies.length, tags:tags.length,
  filmsBeyondGenre:profiles.filter(hasExtra).length, stats,
  keywordCount:keywords.length, keywordsWithRules:keywords.filter(k=>matchKeyword(k).rules.length).length,
  keywordsUnmapped:profiles.reduce((n,p)=>n+p.unmappedKeywords.length,0),
  results:profiles.map(p=>({
    key:p.workKey,
    present:claims(p).filter(c=>c.state==="present").map(c=>c.tagId),
    pending:claims(p).filter(c=>c.verificationStatus==="pending").map(c=>c.tagId),
  })),
};
function benchmark() {
  const cache=new SemanticCache();
  const run=()=>{
    const start=performance.now();
    for(const d of movies) cache.get(d);
    return performance.now()-start;
  };
  const cold=[],hot=[];
  for(let i=0;i<110;i++){
    cache.rows.clear();
    const c=run(),h=run();
    if(i>=10){cold.push(c);hot.push(h);}
  }
  const timing=a=>{
    a.sort((x,y)=>x-y);
    return {p50:a[49],p95:a[94]};
  };
  return {cold:timing(cold),hot:timing(hot)};
}
if (process.argv.includes("--profiles")) console.log(JSON.stringify(profiles,null,2));
else console.log(JSON.stringify({...summary,batchMilliseconds:benchmark()},null,2));
