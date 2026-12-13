/* 分类判定：一部片算「电影 / 剧集 / 动漫」中的哪一个。
 *
 * 刷片、搜索、影谱三处共用同一套规则，别再各写一份。
 */

/** 动画分类 id（TMDB genre 16） */
export const ANIME_GENRE = 16;
/** TMDB 的「anime」关键词，用来兜底判定 */
export const ANIME_KEYWORD = 210024;

export function isAnimeEntry(entry) {
  if (!entry) return false;
  // 只要是电影就归电影：动画电影（千与千寻、小黄人）一律不进动漫
  if (entry.type === "movie") return false;

  const f = entry.features || {};
  const genres = (f.genres || entry.genreIds || []).map(Number);
  if (!genres.includes(ANIME_GENRE)) return false;

  // 动画剧集里，日语原声或日本出品才算番剧
  if ((entry.lang || f.originalLanguage || "") === "ja") return true;

  // 片库里的国家是中文（"日本"），接口返回的是 "JP" —— 两种都要认
  const countries = f.countries || entry.countries || [];
  if (countries.includes("JP") || countries.includes("日本")) return true;

  // 兜底：打了 TMDB 的 anime 关键词 210024
  if ((f.keywords || []).map(Number).includes(ANIME_KEYWORD)) return true;

  // 老数据没有国籍信息：动画剧集就按动漫算，宁可归错也不能让番剧掉进「剧集」
  // （进影谱时会自动补国家，补到了以后按真实国籍判定）
  const hasGeo = countries.length > 0 || Boolean(entry.lang || f.originalLanguage);
  return !hasGeo;
}

export function galaxyOf(entry) {
  if (isAnimeEntry(entry)) return "anime";
  return entry?.type === "tv" ? "tv" : "movie";
}
