/* 搜索细分标签：把「恋爱喜剧 / 青春 / 后宫 / 妹妹…」这类词
 * 换算成 TMDB 的关键词 id，用作 discover 的 with_keywords 过滤。
 *
 * 为什么要动态解析：TMDB 的关键词 id 没有稳定文档，硬编码容易失效。
 * 这里在首次使用时用 /search/keyword 查一次，结果缓存在本地。
 */

const LS_KEY = "cinelog.tagKeywords.v3"; // v2：一个标签可能对应多个关键词

/** 每个标签：label + 用来查 TMDB 关键词的英文候选 */
export const TAGS = [
  // ---------------- 动漫 ----------------
  { id: "romcom", label: "恋爱喜剧", queries: ["love triangle"], search: ["恋爱"], when: ["anime"] },
  { id: "youth", label: "青春校园", queries: ["coming of age", "high school"], search: ["青春", "校园"], when: ["anime"] },
  { id: "harem", label: "后宫", queries: ["harem"], search: ["后宫"], when: ["anime"] },
  { id: "imouto", label: "妹妹", queries: ["imouto", "sister"], search: ["妹妹", "姐姐"], when: ["anime"] },
  { id: "isekai", label: "异世界", queries: ["isekai"], search: ["异世界"], when: ["anime"] },
  { id: "mecha", label: "机战", queries: ["mecha", "robot"], search: ["机甲"], when: ["anime"] },
  { id: "battle", label: "热血战斗", queries: ["martial arts", "battle"], search: ["热血"], when: ["anime"] },
  { id: "fantasy", label: "奇幻冒险", queries: ["magic", "fantasy"], search: ["奇幻"], when: ["anime"] },
  { id: "scifi", label: "科幻", queries: ["space opera", "cyberpunk"], search: ["科幻"], when: ["anime"] },
  { id: "mystery", label: "悬疑推理", queries: ["detective", "conspiracy"], search: ["推理", "悬疑"], when: ["anime"] },
  { id: "healing", label: "治愈日常", queries: ["slice of life", "iyashikei"], search: ["治愈"], when: ["anime"] },
  { id: "sports", label: "运动", queries: ["basketball", "football"], search: ["运动"], when: ["anime"] },
  { id: "yuri", label: "百合", queries: ["yuri", "girls love"], search: ["百合"], when: ["anime"] },
  { id: "idol", label: "偶像", queries: ["idol", "band"], search: ["偶像"], when: ["anime"] },
  { id: "apocalypse", label: "末世废土", queries: ["post-apocalyptic", "dystopian"], search: ["末世"], when: ["anime"] },
  { id: "history", label: "历史架空", queries: ["historical", "ancient china"], search: ["历史"], when: ["anime"] },
  { id: "tearjerker", label: "催泪虐心", queries: ["tragedy", "revenge"], search: ["催泪"], when: ["anime"] },
  { id: "timeloop", label: "时间循环", queries: ["time loop", "time travel"], search: ["轮回"], when: ["anime"] },
  { id: "gore", label: "猎奇", queries: ["gore"], search: ["猎奇"], when: ["anime"] },
  { id: "shounen", label: "少年向", queries: ["shounen"], search: ["少年"], when: ["anime"] },
  { id: "seinen", label: "青年向", queries: ["seinen"], search: ["青年"], when: ["anime"] },
  { id: "shoujo", label: "少女向", queries: ["shoujo"], search: ["少女"], when: ["anime"] },

  // ---------------- 电影 ----------------
  { id: "m_mystery", label: "悬疑", queries: ["mystery", "plot twist"], search: ["悬疑"], when: ["movie"] },
  { id: "m_crime", label: "犯罪", queries: ["crime", "mafia"], search: ["犯罪"], when: ["movie"] },
  { id: "m_scifi", label: "科幻", queries: ["space", "artificial intelligence"], search: ["科幻"], when: ["movie"] },
  { id: "m_war", label: "战争", queries: ["world war", "war"], search: ["战争"], when: ["movie"] },
  { id: "m_biography", label: "传记", queries: ["biography", "based on true story"], search: ["传记"], when: ["movie"] },

  // ---------------- 剧集 ----------------
  { id: "t_workplace", label: "职场", queries: ["office", "workplace"], search: ["职场"], when: ["tv"] },
  { id: "t_family", label: "家庭", queries: ["family", "parenthood"], search: ["家庭"], when: ["tv"] },
  { id: "t_medical", label: "医疗", queries: ["hospital", "doctor"], search: ["医疗"], when: ["tv"] },
  { id: "t_legal", label: "法律", queries: ["lawyer", "courtroom"], search: ["法律"], when: ["tv"] },
  { id: "t_history", label: "历史", queries: ["history", "period drama"], search: ["历史"], when: ["tv"] },
];

/** 当前搜索范围可用的标签 */
export function tagsForScope(scope) {
  if (scope === "multi") {
    // 「全部」走 TMDB 关键词路线，只放电影/剧集的标签
    return TAGS.filter((t) => t.when.includes("movie") || t.when.includes("tv"));
  }
  // 动漫 / 电影 / 剧集各用各的，绝不混
  return TAGS.filter((t) => t.when.includes(scope));
}

function readCache() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(data) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  } catch {
    /* ignore */
  }
}

/**
 * 把标签解析成 TMDB 关键词 id。
 * @param {string[]} tagIds
 * @param {(path: string, params: object) => Promise<any>} rawGet 走共享后端的转发
 * @returns {Promise<number[]>}
 */
export async function resolveTagKeywords(tagIds, rawGet) {
  if (!tagIds?.length) return [];
  const cache = readCache();
  const ids = [];
  let dirty = false;

  for (const tagId of tagIds) {
    const tag = TAGS.find((t) => t.id === tagId);
    if (!tag) continue;

    // 缓存里既可能是旧的单个 id，也可能是数组，统一成数组
    const cached = cache[tagId];
    if (cached) {
      for (const id of Array.isArray(cached) ? cached : [cached]) ids.push(id);
      continue;
    }

    // 依次尝试候选词，最多收 3 个不同的关键词 id（TMDB 的关键词很碎，多收几个结果才够）
    const found = [];
    for (const q of tag.queries) {
      if (found.length >= 5) break;
      try {
        const data = await rawGet("/search/keyword", { query: q, page: 1 });
        for (const hit of (data?.results || []).slice(0, 2)) {
          if (hit?.id && !found.includes(hit.id) && found.length < 5) found.push(hit.id);
        }
      } catch {
        /* 换下一个候选词 */
      }
    }
    if (found.length) {
      cache[tagId] = found;
      dirty = true;
      ids.push(...found);
    }
  }

  if (dirty) writeCache(cache);
  return ids;
}
