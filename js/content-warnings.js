// 预警只接受独立的审核记录。关键词只能产生待核线索，简介不参与判定。
export function warningFacts(tags, hints, decisions, unknown) {
  const warnings = {};
  for (const tag of tags) {
    const key = tag.tagId;
    const refs = hints.get(key);
    warnings[key] = decisions.get(key) || (refs?.size
      ? { ...unknown[key], source:"tmdb_keyword", verificationStatus:"pending", evidenceRefs:[...refs] }
      : unknown[key]);
  }
  return warnings;
}
