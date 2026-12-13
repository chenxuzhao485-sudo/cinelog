/* 分类判定：一部片算「电影 / 剧集 / 动漫」中的哪一个。
 *
 * 刷片、搜索、影谱三处共用同一套规则，别再各写一份。
 */

/** 动画分类 id（TMDB genre 16） */
export const ANIME_GENRE = 16;

export function isAnimeEntry(entry) {
  if (!entry) return false;
  // 只要是电影就归电影：动画电影（千与千寻、小黄人）一律不进动漫
  if (entry.type === "movie") return false;

  const f = entry.features || {};
  const genres = (f.genres || entry.genreIds || []).map(Number);
  if (!genres.includes(ANIME_GENRE)) return false;

  // 动画剧集里，日语原声或日本出品才算番剧
  if ((entry.lang || f.originalLanguage || "") === "ja") return true;
  const countries = f.countries || entry.countries || [];
  return countries.includes("JP");
}

export function galaxyOf(entry) {
  if (isAnimeEntry(entry)) return "anime";
  return entry?.type === "tv" ? "tv" : "movie";
}
