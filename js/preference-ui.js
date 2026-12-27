import {choices,directions,allowed,isHard} from "./preferences.js";
import {tags,tagById} from "./semantic-dictionary.js";
import {openModal,closeModal,toast} from "./ui.js";
import {escapeHtml as esc} from "./util.js";

const dimensions={genre:"基础类型",theme:"主题题材",narrative:"叙事结构",plot:"剧情元素",experience:"观影体验",warning:"内容预警"};
const label=id=>tagById(id)?.zh[0] || id;
const option=(id,name)=>`<option value="${esc(id)}">${esc(name)}</option>`;
const action=(id,text)=>`<button type="button" class="btn btn--small" id="${id}">${text}</button>`;
const select=(id,name)=>`<select aria-label="${name}" id="${id}"></select>`;

export function openIntent(item,current,save,back) {
  const notes=["加入想看片单","记下兴趣","暂不决定","暂时少见这部","不再推荐这部"];
  openModal(`<div class="settings prefs intent-panel">
    <div class="pref-line"><h2>观影意图</h2>${action("finishIntent","返回")}</div>
    <p class="hint">${esc(item.title || item.key)}</p>
    <section>${Object.entries(choices).map(([id,[name]],i)=>`
      <button type="button" data-choice="${id}" aria-pressed="${id===current}" class="pref-line">
        <strong>${name}</strong><small>${notes[i]}</small></button>`).join("")}</section>
    ${current?action("removeIntent","清除本片意图"):""}</div>`);
  const root=document.querySelector(".intent-panel");
  root.querySelector("#finishIntent").onclick=back || closeModal;
  root.onclick=e=>{
    const button=e.target.closest("[data-choice],#removeIntent");
    if (!button) return;
    closeModal();
    save(button.dataset.choice || null);
    back?.();
  };
}

export function openPreferences(book,{apply,sync,summary,back,ranking=false}) {
  let session=false, dim="genre", page=1;
  const draw=()=>{
    const rows=session?Object.values(book.sessionFilters):book.persistentPreferences;
    const history=book.intents.sort((a,b)=>b.updatedAt-a.updatedAt);
    const suggestions=book.suggestions().filter(r=>r.source==="inferred").slice(0,8);
    openModal(`<div class="settings prefs intent-panel">
      <div class="pref-line"><h2>观影偏好</h2>${action("backPrefs","返回设置")}</div>
      <div class="row">${action("longPrefs","长期偏好")}${action("shortPrefs","仅本次")}</div>
      <section>
        <strong>${session?"本次筛选":"长期偏好与排除"}</strong>
        <p class="hint">${session?"刷新后清空。必须包含的同维度标签满足任一即可，不同维度同时满足。":ranking?"跨设备同步。本页已启用多维推荐实验。":"跨设备同步。喜欢和少推荐先记录，本阶段不改变排序。"}</p>
        <div class="row">${select("prefDim","维度")}${select("prefTag","标签")}</div>
        <div class="row">${select("prefDirection","偏好方向与强度")}${action("savePref","应用")}</div>
        <small>严格排除会暂缓资料未知的作品。预警资料较少时，可能没有可推荐的作品。</small>
        ${rows.map(r=>`<div class="pref-line"><span>${esc(label(r.key))}<small>${dimensions[tagById(r.key).dimension]} · ${directions[r.direction][0]}</small></span>
          <button class="btn btn--small" data-drop="${r.key}">移除</button></div>`).join("")}
        <small id="coverage">${esc(summary())}</small>
      </section>
      ${!session && suggestions.length?`<section><strong>根据多部作品推测 · 待确认</strong>
        ${suggestions.map(r=>`<div class="pref-line">${esc(label(r.tagId))} · ${r.count} 部
          <button class="btn btn--small" data-confirm="${r.tagId}">确认${directions[r.direction][0]}</button></div>`).join("")}</section>`:""}
      <section><strong>单片意图 · ${history.length}</strong>
        ${history.slice(0,page*15).map(r=>`<div class="pref-line"><span>${esc(r.title)} ${r.year||""}</span>
          <button class="btn btn--small" data-edit="${r.key}">${choices[r.direction][0]} ›</button></div>`).join("")}
        ${history.length>page*15?action("morePrefs","显示更多"):""}
      </section>
      <section><div class="pref-line"><span role="status" id="intentSync">${esc(book.status)}</span>${action("syncPrefs","同步")}</div>
        <div class="row">${action("exportPrefs","导出偏好")}${action("importPrefs","导入偏好")}
        <input hidden type="file" accept=".json" id="prefFile">${action("clearPrefs","清空长期偏好与意图")}</div>
        <small>备份包含单片意图与长期偏好，不含本次条件。导入合并同项，保留当前排除。</small>
      </section></div>`);
    const root=document.querySelector(".intent-panel");
    const get=id=>root.querySelector("#"+id);
    get(session?"shortPrefs":"longPrefs").classList.add("btn--primary");
    get("longPrefs").onclick=()=>{session=false;draw();};
    get("shortPrefs").onclick=()=>{session=true;draw();};
    get("backPrefs").onclick=back;
    get("prefDim").innerHTML=Object.entries(dimensions).map(([k,v])=>option(k,v)).join("");
    get("prefDim").value=dim;
    const load=()=>{
      dim=get("prefDim").value;
      get("prefTag").innerHTML=tags.filter(t=>!t.template && t.dimension===dim).map(t=>option(t.tagId,label(t.tagId))).join("");
      get("prefDirection").innerHTML=Object.entries(directions)
        .filter(([id])=>allowed(get("prefTag").value,id,session))
        .map(([id,[name]])=>option(id,name)).join("");
      if (session) get("prefDirection").value=dim==="warning"?"exclude":"require";
      else if (dim==="warning") get("prefDirection").value="warn";
    };
    get("prefDim").onchange=load;
    load();
    const commit=(key,value)=>{
      const old=(session?book.sessionFilters[key]:book.intent(key))?.direction;
      if (session) book.temporary(key,value);
      else book.set(key,value);
      if (ranking || [old,value].some(v=>isHard(v) || v==="require" || v==="warn")) apply();
      draw();
    };
    get("savePref").onclick=()=>{
      const key=get("prefTag").value,value=get("prefDirection").value;
      const other=session ? book.intent(key) : book.sessionFilters[key];
      if ((value==="require" && isHard(other?.direction)) || (isHard(value) && other?.direction==="require")) {
        return toast("与另一组条件冲突，请先移除冲突条件","err");
      }
      commit(key,value);
    };
    root.onclick=e=>{
      const {drop,edit,confirm}=e.target.dataset;
      if (drop) commit(drop,null);
      if (confirm) commit(confirm,suggestions.find(r=>r.tagId===confirm).direction);
      if (edit) {
        const r=book.intent(edit);
        if (r) openIntent(r,r.direction,v=>{book.set(edit,v,r);apply();},draw);
      }
    };
    if (get("morePrefs")) get("morePrefs").onclick=()=>{page++;draw();};
    get("syncPrefs").onclick=async()=>{
      get("syncPrefs").disabled=true;
      await sync();
      if (root.isConnected) draw();
    };
    get("clearPrefs").onclick=()=>{
      if (!window.confirm("清空所有长期偏好、内容排除和单片意图？片库、评分和本次筛选会保留。")) return;
      for (const r of [...book.persistentPreferences,...book.intents]) book.set(r.key,null,{},false);
      book.persist(); book.onEdit?.(); apply(); draw();
    };
    get("exportPrefs").onclick=()=>{
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([JSON.stringify(book.exportData())],{type:"application/json"}));
      a.download="cinelog-preferences.json"; a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    };
    get("importPrefs").onclick=()=>get("prefFile").click();
    get("prefFile").onchange=async()=>{
      const file=get("prefFile").files[0];
      if (!file) return;
      try {
        book.importData(JSON.parse(await file.text()));
        apply(); draw();
      } catch { toast("偏好文件无效，未导入","err"); }
    };
  };
  draw();
}
