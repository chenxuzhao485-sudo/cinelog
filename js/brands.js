/* 品牌 / 系列识别：MCU、DCU、星战这类「系列」不是 TMDB 的字段，
 * 只能用关键词（keywords）和出品公司（production_companies）来推断。
 *
 * 判断顺序：先看关键词（社区标注，最贴近"这属于哪个宇宙"），再看出品公司（硬数据）。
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
  { re: /warner bros/i, label: "华纳" },
  { re: /universal (pictures|studios)/i, label: "环球" },
  { re: /disney/i, label: "迪士尼" },
  { re: /netflix/i, label: "Netflix 出品" },
  { re: /amazon (studios|mgm)/i, label: "Amazon 出品" },
  { re: /hbo/i, label: "HBO 出品" },
];

/** 流媒体 / 电视台：直接用 TMDB 的 networks，不再猜 */
export function platformsOf(details) {
  const list = details?.networks || [];
  return [...new Set(list.map((n) => String(n || "").trim()).filter(Boolean))].slice(0, 2);
}

export function brandsOf(details) {
  const out = [];
  const keywords = (details?.keywords || []).map((k) => String(k?.name || k || ""));
  const companies = (details?.companies || []).map(String);

  for (const { re, label } of KEYWORD_BRANDS) {
    if (keywords.some((k) => re.test(k))) out.push(label);
  }
  // 同时命中 DCU / DCEU 时只留 DCU（新称呼），别叠两个
  if (out.includes("DCU")) {
    const i = out.indexOf("DCEU");
    if (i >= 0) out.splice(i, 1);
  }
  // 已经识别出系列（比如 MCU）就不再堆出品方，避免「MCU · 漫威影业」重复
  if (out.length) return [...new Set(out)].slice(0, 2);

  for (const { re, label } of COMPANY_BRANDS) {
    if (companies.some((c) => re.test(c))) out.push(label);
  }
  return [...new Set(out)].slice(0, 2);
}
