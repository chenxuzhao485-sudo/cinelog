import { genreTag, matchKeyword, tags, tagById, taxonomyVersion } from "./semantic-dictionary.js";
import { warningFacts } from "./content-warnings.js";

export const rulesVersion = "1.0.0";
const active = tags.filter(t => !t.template);
const warningTags = active.filter(t => t.dimension === "warning");
const regular = active.filter(t => t.dimension !== "warning");
// 只取分类实际依赖的公开字段。稳定序列用于精确比较，短标识仅用于报告追踪。
export function inputSignature(d) {
  return JSON.stringify([
    d.key, d.type, d.id, [...new Set(d.genreIds || [])].sort((a,b)=>a-b),
    [...new Set((d.keywords || []).map(k => JSON.stringify([k.id, k.name ?? null])))].sort(),
    d.keywordState, d.overview, d.runtime, d.creditsComplete,
    (d.cast || []).map(p => p.id), (d.creators || []).map(p => p.id),
  ]);
}

function inputHash(details) {
  const s = inputSignature(details);
  let h = 2166136261;
  for (let i=0; i<s.length; i++) h = Math.imul(h ^ s.charCodeAt(i),16777619);
  return (h >>> 0).toString(16).padStart(8,"0");
}
const unknown = Object.fromEntries(active.map(({tagId, dimension}) => [tagId, Object.freeze({
  tagId, dimension, state:"unknown", source:null, confidence:null,
  verificationStatus:"unknown", evidenceRefs:Object.freeze([]),
})]));

// 信任边界是调用方提供的独立审核清单，不读取电影对象中的“人工”字段或用户笔记。
function manualDecisions(reviews, key, scope) {
  const result = new Map();
  for (const r of reviews) {
    const tag = tagById(r.tagId);
    if (!tag || tag.template || r.workKey !== key || r.scope !== scope ||
        !["present","absent","not_applicable"].includes(r.state) ||
        !r.evidenceRef?.trim() || !r.reason?.trim() || !Number.isFinite(Date.parse(r.reviewedAt))) continue;
    const prior = result.get(tag.tagId);
    const refs = [...new Set([...(prior?.evidenceRefs || []), r.evidenceRef])];
    result.set(tag.tagId, prior && prior.state !== r.state
      ? { ...unknown[tag.tagId], verificationStatus:"conflict", evidenceRefs:refs }
      : { tagId:tag.tagId, dimension:tag.dimension, state:r.state, source:"manual_verified",
          confidence:1, verificationStatus:"verified", evidenceRefs:refs, reviewedAt:r.reviewedAt, reason:r.reason });
  }
  return result;
}

// 明确语境与 ID 证据分开。单句只供待核，同义词重复不构成独立佐证。
const contexts = [
  ["theme.love", /相爱|坠入爱河|爱上了|\bfalls? in love\b/i],
  ["theme.sacrifice", /为了.{1,16}牺牲自己|舍弃自己.{0,6}生命|\bsacrifices? (?:his|her|their) (?:life|lives) (?:for|to)\b/i],
  ["theme.family", /亲情|父女之间|母子之间|父子之间|母女之间|\bfamily bonds?\b/i],
  ["theme.friendship", /结下.{0,6}友谊|成为.{0,4}挚友|\bform(?:s|ed)? a friendship\b/i],
  ["theme.survival", /为了生存|为生存而战|艰难求生|\bstruggl\w+ to survive\b/i],
  ["plot.investigation", /调查.{0,10}(?:凶案|案件|真相)|追查.{0,8}凶手|\binvestigat\w+ (?:the |a )?(?:murder|case)\b/i],
  ["plot.rescue", /营救.{1,10}|救出.{1,10}|\brescue (?:the |a |his |her |their )\w+/i],
  ["plot.kidnapping", /被.{0,10}绑架|\b(?:is|was) kidnapped\b/i],
  ["plot.disappearance", /突然失踪|下落不明|\bgoes missing\b/i],
  ["narrative.locked_room", /(?:从内反锁|无人进出).{0,20}(?:谜案|凶案|谋杀)|(?:凶案|谋杀).{0,20}(?:从内反锁|无人进出)/],
  ["narrative.unreliable", /叙述者.{0,10}(?:说谎|编造)|\bnarrator fabricates\b/i],
  ["narrative.whodunit", /寻找.{0,6}真凶|查明.{0,6}凶手身份|\bunmask the killer\b/i],
  ["narrative.journey", /踏上.{0,12}(?:旅程|征途).{0,25}(?:考验|试炼)|\bquest .{0,50}\btrials\b/i],
  ["experience.emotion.tense", /令人屏息|让观众紧张|\bedge of (?:your|their) seat\b/i],
  ["experience.emotion.bleak", /令人压抑|压抑的氛围|\boppressive atmosphere\b/i],
  ["experience.emotion.healing", /治愈人心|令人治愈|\bsoothing experience\b/i],
  ["experience.story.humor", /令人捧腹|让人忍俊不禁|\blaugh.out.loud\b/i],
];
const uncertain = /不|未|无须|并非|否认|没有|从未|假如|如果|传闻|据说|可能|是否|[?？“”"]|\b(?:not|never|no|without|if|could|might|allegedly|rumor|rumour)\b/i;

function add(map, key, ref) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(ref);
}

function collectHints(d) {
  const ids = new Map(), text = new Map(), warnings = new Map(), unmapped = [];
  for (const k of d.keywords || []) {
    const {status, rules} = matchKeyword(k);
    if (!rules.length) unmapped.push({ id:k.id, name:k.name ?? null, status });
    for (const {tag, needsReview} of rules) {
      const ref = "tmdb:keyword:" + k.id;
      if (tag.dimension === "warning") add(warnings, tag.tagId, ref);
      else {
        if (!ids.has(tag.tagId)) ids.set(tag.tagId, new Map());
        ids.get(tag.tagId).set(ref, needsReview);
      }
    }
  }
  for (const sentence of (d.overview || "").matchAll(/[^。！？.!?\n]+[。！？.!?]?/gu)) {
    if (uncertain.test(sentence[0])) continue;
    for (const [tagId, rule] of contexts) {
      const hit = rule.exec(sentence[0]);
      if (hit) add(text,tagId,"overview:" + (sentence.index + hit.index) + ":" + hit[0].length);
    }
  }
  return { ids, text, warnings, unmapped };
}

function classify(tag, hints) {
  const key = tag.tagId;
  const terms = hints.ids.get(key);
  const passages = hints.text.get(key);
  if (!terms && !passages) return unknown[key];
  const evidenceRefs = [...(terms?.keys() || []), ...(passages || [])];
  const direct = terms && [...terms.values()].includes(false);
  const supported = terms && passages;
  // 单句、角色名、片长、演员数量、相似关键词堆叠均不足以确认叙事或观感。
  const confidence = supported ? 0.95 : direct ? 0.85 : null;
  const source = passages ? "rule_inference" : "tmdb_keyword";
  if (confidence === null || confidence < tag.confidenceFloor) {
    return { ...unknown[key], source, evidenceRefs, verificationStatus:"pending" };
  }
  return { tagId:key, dimension:tag.dimension, state:"present", source, confidence,
    verificationStatus:passages ? "inferred" : "mapped", evidenceRefs };
}

export function buildProfile(details, {
  locale = "zh-CN", scope = "default", reviews = [], reviewVersion = "0",
  taxonomyVersion: version = taxonomyVersion,
} = {}) {
  const key = details.key;
  if (!["movie","tv"].includes(details.type) || !Number.isSafeInteger(details.id) || details.id <= 0 ||
      key !== details.type + ":" + details.id) throw new TypeError("需要明确的 TMDB 作品标识");
  const decisions = manualDecisions(reviews,key,scope);
  const hints = collectHints(details);
  const claims = Object.fromEntries(regular.map(t => [t.tagId, decisions.get(t.tagId) || classify(t,hints)]));
  for (const id of details.genreIds || []) {
    const tag = genreTag(details.type,id);
    if (!tag || decisions.has(tag.tagId)) continue;
    claims[tag.tagId] = { tagId:tag.tagId, dimension:"genre", state:"present", source:"tmdb_genre",
      confidence:1, verificationStatus:"mapped", evidenceRefs:["tmdb:genre:" + id] };
  }
  const pace = Object.values(claims).filter(c => c.tagId.startsWith("experience.pace.") && c.state === "present");
  if (pace.length > 1) for (const c of pace) {
    claims[c.tagId] = { ...unknown[c.tagId], verificationStatus:"conflict", evidenceRefs:c.evidenceRefs };
  }
  return {
    workKey:key, scope, locale, inputHash:inputHash(details), taxonomyVersion:version, rulesVersion, reviewVersion,
    claims, warnings:warningFacts(warningTags,hints.warnings,decisions,unknown),
    unmappedKeywords:hints.unmapped,
    // 片长与演职员仅作为资料可用性记录，不能单独证明节奏或群像。
    metadata:{
      runtimeMinutes:details.runtime > 0 ? details.runtime : null,
      credits:details.creditsComplete ? "available" : "unknown",
      castIds:(details.cast || []).map(p => p.id),
      creatorIds:(details.creators || []).map(p => p.id),
      keywords:details.keywordState || "unknown",
    },
  };
}
