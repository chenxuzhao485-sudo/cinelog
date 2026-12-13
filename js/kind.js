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
  const f = entry.features || {};
  const genres = (f.genres || entry.genreIds || []).map(Number);
  return genres.includes(ANIME_GENRE);
}

export function galaxyOf(entry) {
  if (isAnimeEntry(entry)) return "anime";
  return entry?.type === "tv" ? "tv" : "movie";
}
