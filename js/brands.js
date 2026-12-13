/* 品牌 / 系列识别：MCU、DCU、星战这类「系列」不是 TMDB 的字段，
 * 只能用关键词（keywords）和出品公司（production_companies）来推断。
 *
 * 返回的都带上 id，方便点一下直接跳到搜索：
 *   - 关键词命中的系列 → { label, keywordId }
 *   - 出品公司兜底      → { label, company }（无关键词 id）
 */

/** 关键词 → 系列名。正则放宽一点，TMDB 的关键词写法常有 (mcu)、(dcu) 这类后缀 */
const KEYWORD_BRANDS = [
  { re: /marvel cinematic universe|\bmcu\b/i, label: "MCU" },
  { re: /\bdc ?universe \(dcu\)|\bdcu\b/i, label: "DCU" },
  { re: /dc extended universe|\bdceu\b/i, label: "DCEU" },
  { re: /star wars/i, label: "星球大战" },
  { re: /star trek/i, label: "星际迷航" },
  { re: /wizarding world|harry potter/i, label: "魔法世界" },
  { re: /monster ?verse|godzilla/i, label: "怪兽宇宙" },
  { re: /spider-?verse/i, label: "蜘蛛宇宙" },
  { re: /spy universe|kingsman/i, label: "王牌特工" },
  { re: /expendables/i, label: "敢死队" },
  { re: /fast (and|&) furious|fast saga/i, label: "速度与激情" },
];

/** 出品公司 → 品牌（没有系列关键词时的兜底） */
const COMPANY_BRANDS = [
  { re: /marvel studios/i, label: "漫威影业" },
  { re: /dc studios|^dc$/i, label: "DC 影业" },
  { re: /lucasfilm/i, label: "卢卡斯影业" },
  { re: /pixar/i, label: "皮克斯" },
  { re: /studio ghibli|ghibli/i, label: "吉卜力" },
  { re: /dreamworks/i, label: "梦工厂" },
];

/** 流媒体 / 电视台：直接用 TMDB 的 networks，不再猜 */
export function platformsOf(details) {
  const names = details?.networks || [];
  const ids = details?.networkIds || [];
  const seen = new Set();
  const out = [];
  names.forEach((name, i) => {
    const label = String(name || "").trim();
    if (!label || seen.has(label)) return;
    seen.add(label);
    out.push({ label, networkId: ids[i] || "" });
  });
  return out.slice(0, 2);
}

export function brandsOf(details) {
  const out = [];
  const keywords = details?.keywords || [];
  const companies = (details?.companies || []).map(String);

  for (const { re, label } of KEYWORD_BRANDS) {
    const hit = keywords.find((k) => re.test(String(k?.name || "")));
    if (hit) out.push({ label, keywordId: hit.id });
  }
  // 同时命中 DCU / DCEU 时只留 DCU（新称呼）
  if (out.some((b) => b.label === "DCU")) {
    const i = out.findIndex((b) => b.label === "DCEU");
    if (i >= 0) out.splice(i, 1);
  }
  if (out.length) return out.slice(0, 2);

  for (const { re, label } of COMPANY_BRANDS) {
    const hit = companies.find((c) => re.test(c));
    if (hit) out.push({ label, company: hit });
  }
  return out.slice(0, 2);
}
