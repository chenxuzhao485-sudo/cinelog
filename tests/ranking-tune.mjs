// 固定候选配置，仅使用四个开发查询。输出顺序由预先指定的开发目标决定。
import {initial,replay} from "./ranking-eval.mjs";
const sets={
  initial:initial.weights,
  sparse:{genre:.27,theme:.18,narrative:.15,plot:.15,experience:.15,aux:.10},
  balanced:{genre:.22,theme:.19,narrative:.13,plot:.16,experience:.18,aux:.12},
};
const results=[];
for(const [name,weights] of Object.entries(sets)) {
  for(const diversity of [.025,.055,.1]) for(const shrink of [.35,.55]){
    const {summary}=replay("preferences",{weights,shrink,diversity},"development");
    const {ndcg,precision,recall,crossRecall,diversity:ild}=summary[5];
    const objective=.5*ndcg+.15*precision+.15*recall+.1*crossRecall+.1*ild;
    results.push({name,diversity,shrink,objective,ndcg,precision,recall,crossRecall,ild});
  }
}
console.table(results.sort((a,b)=>b.objective-a.objective).map(row=>
  Object.fromEntries(Object.entries(row).map(([k,v])=>[k,typeof v==="number"?+v.toFixed(4):v]))));
