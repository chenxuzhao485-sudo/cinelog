/* 搜索细分标签：把「恋爱喜剧 / 青春 / 后宫 / 妹妹…」这类词
 * 换算成 TMDB 的关键词 id，用作 discover 的 with_keywords 过滤。
 *
 * 为什么要动态解析：TMDB 的关键词 id 没有稳定文档，硬编码容易失效。
 * 这里在首次使用时用 /search/keyword 查一次，结果缓存在本地。
 */

const LS_KEY = "cinelog.tagKeywords.v1";

/** 每个标签：label + 用来查 TMDB 关键词的英文候选 */
export const TAGS = [
  { id: "romcom", label: "恋爱喜剧", queries: ["romantic comedy", "romance"], when: ["anime", "tv", "movie"] },
  { id: "youth", label: "青春", queries: ["coming of age", "high school"], when: ["anime", "movie", "tv"] },
  { id: "harem", label: "后宫", queries: ["harem"], when: ["anime"] },
  { id: "imouto", label: "妹妹", queries: ["sister", "siblings"], when: ["anime"] },
  { id: "isekai", label: "异世界", queries: ["isekai", "another world"], when: ["anime"] },
  { id: "mecha", label: "机战", queries: ["mecha", "giant robot"], when: ["anime"] },
  { id: "sports", label: "运动", queries: ["sports", "basketball"], when: ["anime", "movie"] },
  { id: "healing", label: "治愈日常", queries: ["slice of life", "iyashikei"], when: ["anime"] },
  { id: "yuri", label: "百合", queries: ["yuri", "girls love"], when: ["anime"] },
  { id: "idol", label: "偶像", queries: ["idol", "music band"], when: ["anime"] },
  { id: "mystery", label: "悬疑", queries: ["mystery", "plot twist"], when: ["movie", "tv"] },
  { id: "crime", label: "犯罪", queries: ["crime", "mafia"], when: ["movie", "tv"] },
  { id: "scifi", label: "科幻", queries: ["space", "artificial intelligence"], when: ["movie", "tv"] },
  { id: "war", label: "战争", queries: ["world war", "war"], when: ["movie", "tv"] },
  { id: "biography", label: "传记", queries: ["biography", "based on true story"], when: ["movie"] },
  { id: "workplace", label: "职场", queries: ["office", "workplace"], when: ["tv"] },
  { id: "medical", label: "医疗", queries: ["hospital", "doctor"], when: ["tv"] },
  { id: "legal", label: "法律", queries: ["lawyer", "courtroom"], when: ["tv"] },
  { id: "history", label: "历史", queries: ["history", "period drama"], when: ["tv", "movie"] },
];

/** 当前搜索范围可用的标签 */
export function tagsForScope(scope) {
  if (scope === "multi") {
    // 「全部」时给最常用的几个，不要一屏几十个
    const picks = ["romcom", "youth", "mystery", "crime", "scifi", "history"];
    return TAGS.filter((t) => picks.includes(t.id));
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

    if (cache[tagId]) {
      ids.push(cache[tagId]);
      continue;
    }

    // 依次尝试候选词，第一个查到的就用
    let found = 0;
    for (const q of tag.queries) {
      try {
        const data = await rawGet("/search/keyword", { query: q, page: 1 });
        const hit = (data?.results || [])[0];
        if (hit?.id) {
          found = hit.id;
          break;
        }
      } catch {
        /* 换下一个候选词 */
      }
    }
    if (found) {
      cache[tagId] = found;
      dirty = true;
      ids.push(found);
    }
  }

  if (dirty) writeCache(cache);
  return ids;
}
