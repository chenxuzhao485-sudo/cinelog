import {buildAudience,describe,scoreFilm,initialWeights} from "./multidimensional.js";
import {recallKeyword,tagById,matchKeyword} from "./semantic-dictionary.js";
import {featuresOf} from "./store.js";
import {diverseSelect} from "./reco.js";

// 实验开关仅作用于当前标签页和当前账户，不进入 Gist。
export function experimentEnabled(user) {
  try {return sessionStorage.getItem("cinelog.stage4:"+user)==="on";}
  catch {return false;}
}

export const trial=Object.freeze({weights:initialWeights,shrink:.55,diversity:.1});

export function chooseCards(cards,limit,config=trial) {
  const seen=new Set();
  const unique=cards.filter(c=>{
    const key=c.item.key;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!config.diversity) return diverseSelect(unique,{limit,penalty:.2});
  const counts=new Map(),picked=[];
  const pool=unique.map(c=>{
    const f=c.features;
    const groups=[[f.genres,"g",.55],[c.themes,"t",.25],[f.director,c.item.type+"d",.35],[f.people,"a",.12]];
    const terms=[];
    for (const [ids,prefix,w] of groups) {
      const keys=new Set(ids||[]);
      for (const id of keys) terms.push([prefix+id,w/keys.size]);
    }
    return {c,terms};
  });
  while (pool.length && picked.length<limit) {
    let best=0,value=-Infinity;
    for (const [i,{c,terms}] of pool.entries()) {
      const repeated=terms.reduce((s,[k,w])=>s+w*Math.min(2,counts.get(k)||0),0);
      const adjusted=c.score-config.diversity*repeated;
      if (adjusted>value) {best=i;value=adjusted;}
    }
    const [{c,terms}]=pool.splice(best,1);
    picked.push(c);
    for (const [k] of terms) counts.set(k,(counts.get(k)||0)+1);
  }
  return picked;
}

export function scoredCard(item,details,audience,config=trial,adjustment=0) {
  const source=details || item;
  const result=scoreFilm(source,audience,config);
  return {...result,item:{...item,...details},details,features:featuresOf(source),adjustment,score:result.score+adjustment};
}

// 同一个 Stage 1 特征对象未被替换时复用其稀疏向量。未命中的大库分时预热。
export class ExperimentalRanker {
  constructor(engine,config=trial) {
    this.engine=engine;
    this.config=config;
    this.cache=new WeakMap();
  }

  choose(list,limit) {
    return chooseCards(list,limit,this.config);
  }

  prepare(entries) {
    const pending=entries.filter(e=>e.features && !this.cache.has(e.features));
    const step=()=>{
      if (this.engine.ranker!==this) return;
      const start=performance.now();
      while (pending.length) {
        const e=pending.pop();
        if (e.features && !this.cache.has(e.features)) this.cache.set(e.features,describe(e));
        if (performance.now()-start>4) break;
      }
      if (pending.length) setTimeout(step,8);
    };
    if (pending.length) setTimeout(step,0);
  }

  audience() {
    const engine=this.engine;
    const book=engine.policy?.book;
    return buildAudience(engine.store.all({feedbackOnly:true}),{book,kind:engine.kind,picks:engine.preferences,
      lookup:key=>engine.details.peek(key),
      project:(item,options)=>{
        if (!item.features || options.evidence?.length) return describe(item,options);
        const hit=this.cache.get(item.features);
        if (hit) return hit;
        // 冷启动先使用列表和已缓存证据，避免一次同步计算整部片库。
        return describe({...item,features:{genres:item.features.genres,decade:item.features.decade}});
      }});
  }

  recall(taste) {
    const book=this.engine.policy?.book;
    const selected=(book?.filters||[]).filter(r=>r.strength>0).sort((a,b)=>b.strength-a.strength);
    const ids=selected.map(r=>recallKeyword(r.key)).filter(Boolean);
    for (const r of selected) {
      const genre=tagById(r.key)?.genreId;
      if (!genre) continue;
      if (!taste.genres.size) taste.coldGenre ??= genre;
      else taste.genres.set(String(genre),Math.max(taste.genres.get(String(genre))||0,r.strength*3));
    }
    for (const r of book?.suggestions()||[]) {
      if (r.source==="inferred" && r.strength>0) ids.push(recallKeyword(r.tagId));
    }
    if (!ids.some(Boolean)) {
      for (const [id] of [...taste.keywords].sort((a,b)=>b[1]-a[1])) {
        const {rules}=matchKeyword({id:+id});
        if (rules.some(r=>!r.needsReview && r.tag.dimension!=="warning")) ids.push(+id);
        if (ids.length>=24) break;
      }
    }
    return [...new Set(ids.filter(Boolean))];
  }

  score(item,audience,adjustment=0,details=this.engine.details.peek(item.key)) {
    return scoredCard(item,details,audience,this.config,adjustment);
  }

  // 仅在预取批次尚未渲染时调用。已曝光卡片的顺序和理由不变。
  pending(cards) {
    const audience=this.audience();
    const next=cards.map(c=>({...c,...this.score(c.item,audience,c.adjustment,c.details || this.engine.details.peek(c.item.key))}));
    const main=next.filter(c=>!c.explore);
    const selected=this.choose(main,main.length);
    let i=0;
    return next.map(c=>c.explore?c:selected[i++]);
  }
}
