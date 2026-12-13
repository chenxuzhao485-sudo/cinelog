/* 把原生 <select> 换成玻璃下拉：原生菜单在深色页里又方又亮，和整体风格打架。
 *
 * 做法：隐藏原生 select 但保留它（表单值、change 事件都不变），
 * 在它旁边插入一个按钮 + 浮层菜单，选中后回写 value 并派发 change。
 */

const HTML_NS = "http://www.w3.org/1999/xhtml";
void HTML_NS;

export function enhanceSelect(select) {
  if (!select || select.dataset.enhanced === "1") return null;
  select.dataset.enhanced = "1";
  select.classList.add("xselect-native");

  const wrap = document.createElement("div");
  wrap.className = "xselect-wrap";
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "xselect";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");

  const text = document.createElement("span");
  text.className = "xselect__label";
  const caret = document.createElement("span");
  caret.className = "xselect__caret";
  caret.setAttribute("aria-hidden", "true");
  btn.append(text, caret);

  const menu = document.createElement("div");
  menu.className = "xselect-menu";
  menu.setAttribute("role", "listbox");
  menu.hidden = true;

  wrap.append(btn, menu);

  const current = () => {
    const opt = select.options[select.selectedIndex];
    return opt ? opt.textContent.trim() : "";
  };

  const paint = () => {
    text.textContent = current();
  };

  const build = () => {
    menu.textContent = "";
    for (const opt of select.options) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "xselect-opt";
      item.setAttribute("role", "option");
      item.dataset.value = opt.value;
      item.textContent = opt.textContent;
      if (opt.value === select.value) item.setAttribute("aria-selected", "true");
      menu.append(item);
    }
  };

  const onDocPointer = (event) => {
    if (!wrap.contains(event.target)) close();
  };

  const onKey = (event) => {
    if (event.key === "Escape") close();
  };

  function open() {
    build();
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onDocPointer, true);
    document.addEventListener("keydown", onKey);
    menu.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }

  function close() {
    menu.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onDocPointer, true);
    document.removeEventListener("keydown", onKey);
  }

  btn.addEventListener("click", (event) => {
    event.preventDefault();
    if (menu.hidden) open();
    else close();
  });

  menu.addEventListener("click", (event) => {
    const hit = event.target.closest(".xselect-opt");
    if (!hit) return;
    select.value = hit.dataset.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    paint();
    close();
  });

  // 选项被外部重建（比如分类列表异步填充）时，重新取一次显示文字
  select.addEventListener("change", paint);
  new MutationObserver(paint).observe(select, { childList: true });

  paint();
  return { refresh: paint, close };
}

/** 批量增强 */
export function enhanceSelects(selector) {
  return [...document.querySelectorAll(selector)].map(enhanceSelect).filter(Boolean);
}

// 避免 lint 抱怨未使用
void HTML_NS;
