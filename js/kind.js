/* 分类判定：一部片算「电影 / 剧集 / 动漫」中的哪一个。
 *
 * 刷片、搜索、影谱三处共用同一套规则，别再各写一份。
 */

/** 动画分类 id（TMDB genre 16） */
export const ANIME_GENRE = 16;

export function isAnimeEntry(entry) {
  const genres = (entry?.features?.genres || entry?.genreIds || []).map(Number);
  return genres.includes(ANIME_GENRE);
}

export function galaxyOf(entry) {
  if (isAnimeEntry(entry)) return "anime";
  return entry?.type === "tv" ? "tv" : "movie";
}
