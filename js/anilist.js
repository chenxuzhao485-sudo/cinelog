/* AniList 动漫主题、年份与片名检索。 */
import { normalizeItem } from "./tmdb.js";
const ENDPOINT="https://graphql.anilist.co";
const TTL=30*60*1000;
const PER_PAGE=20;

/** 我们的标签 → AniList 标签名 */
export const ANILIST_TAGS = {
  // 题材
  romcom: ["Love Triangle"],
  youth: ["Coming of Age", "School"],
  harem: ["Female Harem", "Male Harem"],
  imouto: ["Incest", "Twins"],
  isekai: ["Isekai", "Reverse Isekai"],
  mecha: ["Real Robot", "Super Robot"],
  sports: ["Basketball", "Football", "Volleyball"],
  healing: ["Iyashikei", "Cute Girls Doing Cute Things"],
  yuri: ["Yuri"],
  idol: ["Idol"],
  battle: ["Martial Arts", "Super Power", "Battle Royale"],
  mystery: ["Detective", "Conspiracy"],
  scifi: ["Space Opera", "Cyberpunk"],
  fantasy: ["Magic", "Mythology", "Dungeon"],
  apocalypse: ["Post-Apocalyptic", "Dystopian"],
  history: ["Historical", "Ancient China"],
  tearjerker: ["Tragedy", "Revenge"],
  gore: ["Gore"],
  timeloop: ["Time Loop", "Time Manipulation"],
  // 受众
  shounen: ["Shounen"],
  seinen: ["Seinen"],
  shoujo: ["Shoujo"],
};

// 按服务端顺序逐页加载，不能依赖有时固定返回 5000 的 total。
const pageCache = new Map();
const requests = new Map();
export class AniListError extends Error {}
const orders={year:"START_DATE_DESC",popularity:"POPULARITY_DESC",score:"SCORE_DESC",search:"SEARCH_MATCH"};

export function sortPool(items,sort="popularity") {
  if(sort==="search")return items.slice();
  const score=sort==="year" ? x=>x.date || x.year*10000 : sort==="score" ? x=>x.vote : x=>x.votes;
  return items.slice().sort((a,b)=>score(b)-score(a)||b.id-a.id);
}

function normalize(m) {
  if(!m?.id)return null;
  const title=m.title?.romaji||m.title?.native||m.title?.english||"未命名";
  const year=Number(m.startDate?.year||m.seasonYear)||0;
  const movie=m.format==="MOVIE";
  return {
    key:"anilist:"+m.id,id:m.id,anilistId:m.id,source:"anilist",type:movie?"movie":"tv",
    title,original:m.title?.native||m.title?.english||"",english:m.title?.english||"",
    format:m.format||"",year,date:year*10000+(m.startDate?.month||0)*100+(m.startDate?.day||0),
    poster:m.coverImage?.large||"",backdrop:"",overview:stripHtml(m.description||""),
    vote:(m.averageScore||0)/10,votes:Number(m.popularity)||0,
    genreIds:[16],genres:(m.genres||[]).map(name=>({name})),mediaLabel:movie?"电影":"动漫"
  };
}

// 每个标签一个独立 Page，通过 GraphQL 别名一次请求，取并集而非标签交集。
async function loadPages(tags,page,{sort,year,country,search}) {
  const today=new Date();
  const end=today.getFullYear()*10000+(today.getMonth()+1)*100+today.getDate()+1;
  const variables={page,limit:PER_PAGE};
  const vars=["$page:Int","$limit:Int"];
  const args=["type:ANIME","isAdult:false","sort:["+orders[sort]+",ID_DESC]"];
  const add=(name,type,value)=>{
    if(!value)return;
    vars.push("$"+name+":"+type);
    variables[name]=value;
    args.push(name+":$"+name);
  };
  // 未启用的过滤条件直接省略。传 null 也可能被服务端解释成筛选。
  add("startDate_greater","FuzzyDateInt",year?(year-1)*10000+1231:0);
  // 部分待播作品的月日为空，次年 0000 也必须排除。
  add("startDate_lesser","FuzzyDateInt",year?(year+1)*10000:sort==="year"?end:0);
  add("countryOfOrigin","CountryCode",country);
  add("search","String",search);
  tags.forEach((tag,i)=>{
    if(!tag)return;
    variables["tag"+i]=tag;
    vars.push("$tag"+i+":String");
  });
  const key=JSON.stringify([sort,variables]);
  const cached=pageCache.get(key);
  if(cached&&Date.now()-cached.at<TTL)return cached.data;
  if(requests.has(key))return requests.get(key);
  const query=`query(${vars.join(",")}) {
    ${tags.map((tag,i)=>`p${i}:Page(page:$page,perPage:$limit) {
      pageInfo { hasNextPage }
      media(${args.join(",")}${tag?",tag:$tag"+i:""}) {
        id title { native romaji english } format startDate {year month day} seasonYear
        popularity averageScore coverImage { large } description(asHtml:false) genres
      }
    }`).join("\n")}
  }`;
  const task=(async()=>{
    let res;
    try {
      res=await fetch(ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json",accept:"application/json"},
        body:JSON.stringify({query,variables}),signal:AbortSignal.timeout(9000)});
    } catch {throw new AniListError("暂时连不上 AniList，请稍后重试");}
    const json=await res.json().catch(()=>null);
    if(!res.ok||json?.errors?.length||!json?.data)throw new AniListError(json?.errors?.[0]?.message||"AniList 暂时不可用");
    const data=tags.map((_,i)=>{
      const row=json.data["p"+i];
      if(!Array.isArray(row?.media))throw new AniListError("AniList 返回不完整，请重试");
      const items=row.media.map(normalize).filter(n=>n && (!year || n.year===year));
      return {items,more:row.media.length>0 && !!row.pageInfo?.hasNextPage};
    });
    if(pageCache.size>=40)pageCache.delete(pageCache.keys().next().value);
    pageCache.set(key,{data,at:Date.now()});
    return data;
  })();
  requests.set(key,task);
  try{return await task;}finally{requests.delete(key);}
}

export async function queryTag(tagId,page=1,{sort="popularity",year="",country="",search=""}={}) {
  const tags=tagId?ANILIST_TAGS[tagId]:[null];
  if(!tags?.length)throw new AniListError("尚未配置该主题");
  const params={sort:search?"search":sort,year:Number(year)||0,country,search};
  if(tags.length===1) {
    const [chunk]=await loadPages(tags,page,params);
    return {items:uniqueAnime(chunk.items),page,totalPages:page+Number(chunk.more),more:chunk.more};
  }
  const seen=new Set();
  const merged=[];
  let pending=[];
  let more=true;
  // 固定已经显示的页，只排序还没展示的候选，避免数据源顺序变化把旧作品挤到下一页。
  for(let p=1;p<=page&&more;p++) {
    const chunks=await loadPages(tags,p,params);
    for(const chunk of chunks)for(const item of chunk.items) {
      if(seen.has(item.key))continue;
      seen.add(item.key);
      pending.push(item);
    }
    pending=sortPool(pending,params.sort);
    merged.push(...pending.splice(0,PER_PAGE));
    more=chunks.some(c=>c.more);
  }
  merged.push(...pending);
  const totalPages=Math.max(1,Math.ceil(merged.length/PER_PAGE),more?page+1:0);
  return {items:merged.slice((page-1)*PER_PAGE,page*PER_PAGE),page,totalPages,total:merged.length,more};
}

function stripHtml(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#039;/g, "'")
    .trim();
}

// 保留汉字、假名和季数。不同作品不能仅凭年份接近或两个空字符串相等来合并。
const nameKey=s=>String(s||"").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
function names(item) {
  return new Set([item.original,item.title,item.english].map(nameKey).filter(Boolean));
}
export function matchAnime(item,candidates) {
  if(!item?.year)return null;
  const titles=names(item), hits=new Map();
  for(const x of candidates) {
    if(!x||!x.id||x.type!==item.type||+x.year!==+item.year||!x.genreIds?.includes(16))continue;
    if(![...names(x)].some(s=>titles.has(s)))continue;
    // 两边都有原文且均为日文时，原文冲突不能由译名覆盖。
    if(/[ぁ-ヿ]/u.test(item.original)&&/[ぁ-ヿ]/u.test(x.original)&&nameKey(item.original)!==nameKey(x.original))continue;
    hits.set(x.key,x);
  }
  return hits.size===1?[...hits.values()][0]:null;
}
function mapped(item,hit) {
  return {...item,key:hit.key,id:hit.id,type:hit.type,tmdbKey:hit.key,anilistKey:item.key,
    title:hit.title||item.title,original:hit.original||item.original,genreIds:hit.genreIds,
    poster:hit.poster||item.poster,mediaLabel:hit.mediaLabel};
}
export function uniqueAnime(items) {
  const seen=new Map();
  for(const item of items)if(!seen.has(item.key))seen.set(item.key,item);
  return [...seen.values()];
}

// 跨源旧记录只在展示时合并。按类型和年份缩小候选范围，不覆盖原始笔记、进度或评分。
export function distinctEntries(entries) {
  if(!entries.some(e=>e.key.startsWith("anilist:")))return entries;
  const buckets=new Map();
  const group=e=>e.type+"-"+e.year;
  for(const e of entries) {
    if(e.key.startsWith("anilist:")||!e.features?.genres?.includes(16))continue;
    const k=group(e);
    if(!buckets.has(k))buckets.set(k,[]);
    buckets.get(k).push({...e,genreIds:e.features.genres});
  }
  return entries.filter(e=>!e.key.startsWith("anilist:")||!matchAnime(e,buckets.get(group(e))||[]));
}

// 命中时必须一起切换 key、id、type。未命中仍是独立的 AniList 作品。
export async function enrichWithTmdb(items,batch,known=[]) {
  if(!items?.length)return [];
  const hits=items.map(item=>matchAnime(item,known));
  const requests=[],owners=[];
  items.forEach((item,i)=>{
    if(hits[i] || !item.year)return;
    const query=item.original||item.title;
    requests.push({path:"/3/search/"+item.type,query:{query,page:1,language:"zh-CN",include_adult:false}});
    owners.push(i);
  });
  if(requests.length) {
    const rows=await batch(requests).catch(()=>[]);
    owners.forEach((idx,i)=>{
      const item=items[idx];
      const candidates=(rows?.[i]?.data?.results||[]).filter(r=>!r.adult&&(!r.media_type||r.media_type===item.type))
        .map(r=>normalizeItem(r,item.type));
      hits[idx]=matchAnime(item,candidates);
    });
  }
  return uniqueAnime(items.map((item,i)=>hits[i]?mapped(item,hits[i]):item));
}

export async function resolveToTmdb(item,search) {
  for(const term of new Set([item.original,item.title,item.english].filter(Boolean))) {
    try {
      const result=await search(term);
      const hit=matchAnime(item,result?.items||[]);
      if(hit)return hit;
    } catch {break;}
  }
  return null;
}
