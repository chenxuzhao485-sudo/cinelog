// Stage 4 实验。纯计算，不写入片库、同步队列或词典。
import {BLEND,entryWeight,nicheOf} from "./reco.js";
import {featuresOf} from "./store.js";
import {semanticCache} from "./semantic-cache.js";
import {tagById,genreTag,matchKeyword} from "./semantic-dictionary.js";
import {galaxyOf} from "./kind.js";

export const initialWeights=Object.freeze({genre:.20,theme:.20,narrative:.15,plot:.15,experience:.25,aux:.05});
const subWeights={director:.4,actor:.2,keyword:.35,decade:.05};
const labels={genre:"类型",theme:"主题",narrative:"叙事",plot:"情节",experience:"观感"};
const noise=new Set([107,1197,2217,2669,3694,14527,18171,156507,226302,238467]);
const raw=new Set([378,1326,1284,351,703,10326,9016,4480,769,1563,8440,274297,12565]);
const lowValue=/\b(rain|rainstorm|weather|storm|thunderstorm|snow|sandstorm|hotel|city|island|california|desert|london|paris)\b|, |天气|大雨|暴风|城市/i;
// 未映射词仅在审核过的非敏感类别中进行原 ID 匹配，绝不由词名生成语义标签。
const background=/^(spacecraft|space travel|astronaut|mission|escape|isolation|satire|race against time|dreams?|jazz|musician|bravery|obsession|dystopia|fantasy world|manipulation|military|domestic worker|heartbreak|journey|dark comedy|undercover|buddy|sequel|mentor protégé relationship)$/i;

export function keywordWeight(k,idf) {
  const {status}=matchKeyword(k);
  if (status==="mapped" || status==="conflict") return 0;
  const weak=noise.has(k.id) || lowValue.test(k.name || "");
  if (weak) return .06;
  const base=raw.has(k.id) ? .65 : background.test(k.name || "") ? .32 : 0;
  return Math.min(.8,base*Math.min(3,Math.max(1,idf?.get(k.id)||1)));
}

// 只接受独立训练集，按片计数。没有合格语料时调用方不传入 IDF。
export function fitIdf(training) {
  const docs=new Map(training.map(d=>[d.key,new Set(d.keywords.map(k=>k.id))]));
  const df=new Map();
  for (const ids of docs.values()) for (const id of ids) df.set(id,(df.get(id)||0)+1);
  return new Map([...df].map(([id,n])=>[id,Math.min(3,1+Math.log((docs.size+1)/(n+1)))]));
}

const concepts=new Map([
  ["plot.sacrifice","theme.sacrifice"],["narrative.growth","theme.growth"],
  ["narrative.twist_ending","narrative.twist"],["narrative.multiple_twists","narrative.twist"],
]);
const concept=id=>concepts.get(id)||id;
const numberKeys=xs=>[...new Set((xs||[]).filter(id=>Number.isSafeInteger(id)&&id>0))];
function put(map,id,dim,q,source,scale=1) {
  if (!q || (map.get(id)?.q||0)>=q) return;
  map.set(id,{id,dim,q,source,scale});
}

// 缺少详情时只投影列表上真实存在的类型、年代及已保存的标签证据。
export function describe(item,{profile,evidence=[],idf}={}) {
  const f=item.features || featuresOf(item);
  const vec=new Map(), warning=new Set(), refs=new Set();
  const valid=["movie","tv"].includes(item.type) && item.key===item.type+":"+item.id && Number.isSafeInteger(item.id) && item.id>0;
  if (valid && !profile && (item.keywords?.length || f.keywords?.length)) {
    const d=item.keywords ? item : {...item,genreIds:f.genres,keywordState:f.keywordState,
      keywords:f.keywords.map((id,i)=>({id,name:f.keywordNames?.[i]}))};
    profile=semanticCache.get(d);
  }
  if (profile && profile.workKey!==item.key) throw Error("画像与作品不对应");
  const claims=Object.values(profile?.claims||{}).filter(c=>c.state==="present" && labels[c.dimension]);
  // 单一来源、上下位及跨维同义证据只保留一次，保留原始标签供过滤。
  claims.sort((a,b)=>b.confidence-a.confidence || b.tagId.length-a.tagId.length);
  const used=new Set();
  for (const c of claims) {
    if (used.has(concept(c.tagId)) || c.evidenceRefs?.some(ref=>refs.has(ref))) continue;
    if (c.tagId==="plot.murder" && claims.some(x=>x.tagId==="plot.murder_mystery")) continue;
    put(vec,c.tagId,c.dimension,c.confidence,c.source);
    used.add(concept(c.tagId));
    for(const ref of c.evidenceRefs||[]) refs.add(ref);
  }
  for (const w of Object.values(profile?.warnings||{})) if (w.state==="present") warning.add(w.tagId);
  for (const id of evidence) {
    const tag=tagById(id);
    if (!tag || !labels[tag.dimension] || used.has(concept(id)) || profile?.claims[id]?.state==="absent") continue;
    put(vec,id,tag.dimension,.65,"intent_evidence");
    used.add(concept(id));
  }
  if (valid) for (const g of numberKeys(f.genres)) {
    const tag=genreTag(item.type,g);
    if (tag && (!profile || profile.claims[tag.tagId]?.state==="present")) put(vec,tag.tagId,"genre",1,"tmdb_genre");
  }
  for (const [i,id] of (f.keywords||[]).entries()) {
    if (!Number.isSafeInteger(id) || refs.has("tmdb:keyword:"+id)) continue;
    const q=keywordWeight({id,name:f.keywordNames?.[i]},idf);
    put(vec,"k:"+id,"keyword",q,"tmdb_keyword",Math.sqrt(q));
  }
  for (const id of numberKeys(f.director)) put(vec,item.type+":d:"+id,"director",1,"credits");
  for (const id of numberKeys(f.people).slice(0,10)) put(vec,"a:"+id,"actor",1,"credits");
  if (f.decade) put(vec,"y:"+f.decade,"decade",1,"year");
  return {vec,warning,complete:item.keywordState==="complete" || f.keywordState==="complete"};
}

function feedback(entry,intent) {
  if (intent?.direction==="reject") return 0;
  if (entry?.status==="watched" && entry.rating>0) return entryWeight(entry);
  if (intent) return intent.strength;
  if (entry?.status==="wish") return 1;
  if (entry?.status==="skipped") return -.25;
  return entryWeight(entry);
}

function totals(vec) {
  const sums={};
  for (const f of vec.values()) sums[f.dim]=(sums[f.dim]||0)+f.scale**2;
  return sums;
}

export function buildAudience(entries,{book,kind="all",picks=[],now=Date.now(),lookup=()=>null,idf,project=describe}={}) {
  const positives=new Map(), negatives=new Map(), explicit=new Map(), avoid=new Set();
  const history=new Map(entries.map(e=>[e.key,e]));
  const intents=new Map((book?.intents||[]).map(i=>[i.key,i]));
  const samples=new Set();
  for (const key of new Set([...history.keys(),...intents.keys()])) {
    const e=history.get(key), i=intents.get(key);
    const w=feedback(e,i);
    if (!w || !/^(movie|tv):/.test(key)) continue;
    const [type,id]=key.split(":");
    const data=lookup(key) || e || {key,type,id:+id,year:i.year};
    if (kind!=="all" && galaxyOf(data)!==kind) continue;
    const {vec}=project(data,{evidence:i?.evidence,idf});
    const norms=totals(vec);
    const at=e?.watchedAt || i?.updatedAt || e?.addedAt || 0;
    const decay=.6+.4*2**(-Math.max(0,now-at)/(30*86400000));
    const bucket=w>0?positives:negatives;
    samples.add(key);
    for (const f of vec.values()) {
      if (w<0 && (!labels[f.dim] || f.dim==="genre")) continue;
      const r=bucket.get(f.id) || {...f,scale:0,n:0,mass:0,source:"work"};
      const mass=Math.abs(w)*decay*f.q;
      r.n++;
      r.mass+=mass;
      r.scale+=mass*f.scale/Math.sqrt(norms[f.dim]);
      r.q=Math.min(.9,(r.n>=3 ? .82 : .62)*Math.min(1.35,r.mass));
      if (r.n>=3) r.source="inferred";
      bucket.set(f.id,r);
    }
  }
  for (const [id,r] of negatives) {
    if (r.n<3 || positives.has(id)) negatives.delete(id);
  }
  for (const id of picks) {
    const t=genreTag("movie",+id)||genreTag("tv",+id);
    if (t && !positives.has(t.tagId)) put(positives,t.tagId,"genre",.55,"onboarding");
  }
  for (const r of book?.filters||[]) {
    const t=tagById(r.key);
    if (!t) continue;
    if (t.dimension==="warning") {
      if (r.direction==="less") avoid.add(r.key);
      continue;
    }
    // 同一标签由显式表达接管，不再累加历史与新手加分。
    positives.delete(r.key);
    negatives.delete(r.key);
    const source=book.sessionFilters?.[r.key]===r?"session":"explicit";
    if (r.strength>0) put(positives,r.key,t.dimension,r.strength,source,1.5*r.strength);
    if (r.direction==="less") explicit.set(r.key,r);
  }
  return {positives,negatives,explicit,avoid,samples,norms:totals(positives)};
}

function explain(hit) {
  const tag=tagById(hit.id);
  if (tag) {
    const prefix=hit.source==="session"?"本次偏好":hit.source==="explicit"?"偏好":hit.source==="onboarding"?"所选类型":labels[tag.dimension]+"相似";
    return prefix+" · "+tag.zh[0];
  }
  return hit.dim==="director"?(hit.id.startsWith("movie:")?"导演相同":"主创相同"):
    hit.dim==="actor"?"演员重合":null;
}

export function scoreFilm(item,audience,{weights=initialWeights,shrink=.55,...options}={}) {
  const doc=describe(item,options);
  const norms=totals(doc.vec), channels={}, hits=[];
  let weighted=0,coverage=0,negative=0,less=0;
  for (const [dim,norm] of Object.entries(norms)) {
    if (!audience.norms[dim]) continue;
    const weight=weights[dim] ?? weights.aux*subWeights[dim];
    if (!weight) continue;
    channels[dim]={weight,similarity:0,contribution:0};
    coverage+=weight;
  }
  for (const f of doc.vec.values()) {
    const a=audience.positives.get(f.id);
    const c=channels[f.dim];
    if (a && c) {
      const cosine=a.scale*f.scale/Math.sqrt(audience.norms[f.dim]*norms[f.dim]);
      const value=c.weight*cosine*a.q*f.q;
      c.similarity+=cosine;
      c.contribution+=value;
      weighted+=value;
      hits.push({id:f.id,dim:f.dim,value,source:a.source,evidence:f.source});
    }
    const neg=audience.negatives.get(f.id);
    if (neg) negative+=neg.q*f.q*.18;
    if (audience.explicit.has(f.id)) less+=.065*f.q;
  }
  const warningPenalty=[...audience.avoid].some(id=>doc.warning.has(id)) ? .08 : 0;
  const similarity=coverage?Math.min(1,weighted/(shrink+(1-shrink)*coverage)):0;
  const quality=Math.max(0,Math.min(1,(item.vote||0)/10));
  const score=BLEND.similarity*similarity+BLEND.quality*quality+BLEND.niche*nicheOf(item)
    -BLEND.dislike*Math.min(.5,negative)-Math.min(.1,less)-warningPenalty;
  hits.sort((a,b)=>b.value-a.value);
  const reasons=[...new Set(hits.filter(x=>x.value>0).map(explain).filter(Boolean))].slice(0,2);
  return {score,similarity,coverage,channels,hits,reasons,complete:doc.complete,
    themes:[...doc.vec.values()].filter(f=>f.dim==="theme").map(f=>f.id)};
}
