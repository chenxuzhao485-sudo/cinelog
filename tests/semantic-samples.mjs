import { readFileSync } from "node:fs";
const rows = JSON.parse(readFileSync(new URL("./fixtures/semantic-movies.json",import.meta.url)));
export const movies = rows.map(({ id, genreIds, overview, runtime, castIds, creatorIds, keywords }) => ({
  id, key:"movie:" + id, type:"movie", genreIds, overview, runtime,
  keywords:keywords.map(([id,name])=>({ id,name })), keywordState:"complete",
  cast:castIds.map(id=>({id})), creators:creatorIds.map(id=>({id})), creditsComplete:true,
}));
