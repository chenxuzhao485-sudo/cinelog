// Frozen pool replay. No API, no production preferences and no training on holdout.
import {readFileSync,writeFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {movies} from "./semantic-samples.mjs";
import {featuresOf,legacyFeatures} from "../js/store.js";
import {buildTaste,fullScore,diverseSelect} from "../js/reco.js";
import {Preferences} from "../js/preferences.js";
import {buildAudience,initialWeights} from "../js/multidimensional.js";
import {chooseCards,scoredCard,trial} from "../js/ranking.js";
const data=JSON.parse(readFileSync(new URL("fixtures/ranking-queries.json",import.meta.url)));
const pool=movies.map(m=>({...m,year:data.movies.find(x=>x.id===m.id).year}));
const now=Date.UTC(2026,0,1);
const mean=xs=>xs.length?xs.reduce((n,x)=>n+x,0)/xs.length:null;
const rand=seed=>()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/2**32);
const dcg=grades=>grades.reduce((v,g,i)=>v+(2**g-1)/Math.log2(i+2),0);
const shared=(a,b)=>a.genreIds.filter(g=>b.genreIds.includes(g)).length;

export function metrics(top,q,seed,k) {
  const grade=m=>q.grades[m.id]||0;
  const relevant=pool.filter(m=>m.id!==seed.id && grade(m)>=2);
  const hits=top.filter(m=>grade(m)>=2);
  const cross=relevant.filter(m=>!shared(m,seed));
  const ideal=dcg(pool.filter(m=>m.id!==seed.id).map(grade).sort((a,b)=>b-a).slice(0,k));
  const pairs=[],mass={};
  for(const [i,a] of top.entries()){
    for (const g of a.genreIds) mass[g]=(mass[g]||0)+1/(a.genreIds.length*top.length);
    for(const b of top.slice(i+1)){
      const n=shared(a,b);
      pairs.push(1-n/(a.genreIds.length+b.genreIds.length-n));
    }
  }
  return {precision:hits.length/k,recall:relevant.length?hits.length/relevant.length:null,
    ndcg:ideal?dcg(top.map(grade))/ideal:null, diversity:mean(pairs),
    concentration:Object.values(mass).reduce((n,p)=>n+p*p,0),
    crossRecall:cross.length?hits.filter(m=>!shared(m,seed)).length/cross.length:null,
    fill:top.length/k};
}
function average(rows){
  return Object.fromEntries(Object.keys(rows[0]).map(k=>[k,mean(rows.map(r=>r[k]).filter(Number.isFinite))]));
}

export const initial={weights:initialWeights,shrink:.55,diversity:0};
export function replay(mode,config=initial,split="development") {
  const queries=data.queries.filter(q=>split==="all" || q.split===split);
  const sets=data.k.map(()=>data.seeds.map(()=>new Set()));
  const results=queries.map(q=>{
    const seed=pool.find(m=>m.id===q.seed);
    const candidates=pool.filter(m=>m!==seed);
    const entry={...seed,features:featuresOf(seed),status:"watched",rating:9,watchedAt:now};
    let cards;
    const classic=mode==="original" || mode==="keywords";
    if (classic) {
      const f=m=>mode==="original"?legacyFeatures(featuresOf(m)):featuresOf(m);
      const taste=buildTaste([{...entry,features:f(seed)}],{now});
      cards=candidates.map(item=>({item,features:f(item),...fullScore(f(item),item,taste)}));
    } else {
      const book=new Preferences("synthetic",{get:()=>null,set:()=>true});
      if (mode==="preferences") for (const tag of q.preferences) book.set(tag,"like");
      const audience=buildAudience([entry],{book,now});
      cards=candidates.map(m=>scoredCard(m,m,audience,config));
    }
    const runs=data.seeds.map((s,j)=>{
      const rng=rand(s);
      const scored=cards.map(c=>({...c,score:c.score*(.97+.06*rng())}));
      const list=(classic?diverseSelect(scored,{limit:10,penalty:.2}):chooseCards(scored,10,config)).map(c=>c.item);
      return data.k.map((k,i)=>{
        const top=list.slice(0,k);
        for (const m of top) sets[i][j].add(m.id);
        return {scores:metrics(top,q,seed,k),ids:top.map(m=>m.id)};
      });
    });
    return {seed:q.seed,split:q.split,example:runs[0][0].ids,
      ...Object.fromEntries(data.k.map((k,i)=>[k,average(runs.map(r=>r[i].scores))]))};
  });
  const summary=Object.fromEntries(data.k.map((k,i)=>[k,{...average(results.map(r=>r[k])),
    crossQueries:results.filter(r=>r[k].crossRecall!==null).length,
    coverage:mean(sets[i].map(s=>s.size/pool.length))}]));
  return {mode,split,summary,results};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--report")) {
    const report={note:data.note,initial,trial,results:{}};
    for (const split of ["development","holdout","all"]) {
      const rows=report.results[split]={};
      for (const mode of ["original","keywords","semantic","preferences","trial"]) {
        const result=mode==="trial"?replay("preferences",trial,split):replay(mode,initial,split);
        rows[mode]={summary:result.summary,...(split==="all"?{queries:result.results}:{})};
      }
    }
    writeFileSync(new URL("../docs/stage4-results.json",import.meta.url),
      JSON.stringify(report,(_,v)=>typeof v==="number"?+v.toFixed(6):v,2)+"\n");
    process.exit(0);
  }
  const split=process.argv.includes("--all")?"all":"development";
  const modes=["original","keywords","semantic","preferences"];
  const report=modes.map(m=>replay(m,initial,split));
  if (process.argv.includes("--trial")) report.push(replay("preferences",trial,split));
  console.log(JSON.stringify(report,(_,v)=>typeof v==="number"?+v.toFixed(5):v,2));
}
