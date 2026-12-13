/* 分类判定：一部片算「电影 / 剧集 / 动漫」中的哪一个。
 *
 * 规则（和 VidHub 的四库分法一致：一个条目只属于一个库）
 *   - 电影（不论是否动画）→ 电影
 *   - 剧集 + 动画分类 16   → 动漫
 *   - 其它剧集            → 剧集
 *
 * 不再依赖「国家 / 日语」：那两项目前大量缺失，判不出来就会把番剧错丢进剧集。
 * 国籍只作为展示信息保留，不参与分库。
 */

/** 动画分类 id（TMDB genre 16） */
export const ANIME_GENRE = 16;

export function isAnimeEntry(entry) {
  if (!entry) return false;
  if (entry.type === "movie") return false; // 动画电影也归电影

  // 来自 AniList 的条目本身就是番剧库的数据，哪怕 features 是空的也按动漫算
  if (String(entry.key || "").startsWith("anilist:")) return true;

  const f = entry.features || {};
  // 空数组也是"有值"，这里要显式判长度，否则拿不到 genreIds 兜底
  const source = f.genres && f.genres.length ? f.genres : entry.genreIds || [];
  return source.map(Number).includes(ANIME_GENRE);
}

export function galaxyOf(entry) {
  if (isAnimeEntry(entry)) return "anime";
  return entry?.type === "tv" ? "tv" : "movie";
}

/**
 * 界面上显示的类型名：电影 / 剧集 / 动漫
 * 全站只用这一个函数，别再各处写 `type === "tv" ? "剧集" : "电影"`——
 * 那正是番剧被标成"剧集"的原因。
 */
export function kindLabel(entry) {
  if (!entry) return "";
  if (isAnimeEntry(entry)) return "动漫";
  return entry.type === "tv" ? "剧集" : "电影";
}
