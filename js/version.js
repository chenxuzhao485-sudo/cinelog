/* 版本检查：站点用「固定地址 + 版本化资源」发布，这里是配套的更新提示
 *
 * 为什么需要它：
 *   用户可能一直开着一个旧标签页，旧版本的资源仍然可用（不会被覆盖），
 *   但用户看不到新功能。这里定期比对 version.json，发现新版就提示刷新；
 *   如果标签页切到后台再回来，直接自动刷新（不会打断正在进行的操作）。
 *
 * 样式全部内联，避免和样式表的改版互相干扰。
 */

const CHECK_INTERVAL = 5 * 60 * 1000; // 5 分钟查一次
const FIRST_CHECK_DELAY = 6000; // 首屏稳定后再查，不和首屏抢带宽

let pending = "";

export function initVersionWatch() {
  const current = window.__CINELOG_VERSION__ || "";
  if (!current) return; // 本地开发没有版本号，跳过

  const check = async () => {
    try {
      const res = await fetch(`./version.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) return;
      const info = await res.json();
      if (info?.version && info.version !== current) {
        pending = info.version;
        showBar(current, info.version);
      }
    } catch {
      /* 网络抖动忽略 */
    }
  };

  setTimeout(check, FIRST_CHECK_DELAY);
  setInterval(check, CHECK_INTERVAL);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      check();
    } else if (pending) {
      // 切走时静默加载新版，回来就是新的
      location.reload();
    }
  });
}

function showBar(current, next) {
  if (document.getElementById("cinelog-update-bar")) return;

  const bar = document.createElement("div");
  bar.id = "cinelog-update-bar";
  bar.style.cssText = [
    "position:fixed",
    "left:50%",
    "bottom:18px",
    "transform:translateX(-50%)",
    "z-index:9999",
    "display:flex",
    "align-items:center",
    "gap:12px",
    "padding:10px 14px",
    "border-radius:12px",
    "background:#1a1f2b",
    "border:1px solid #2b3344",
    "box-shadow:0 12px 30px rgba(0,0,0,.45)",
    "color:#e9edf6",
    "font-size:14px",
    "font-family:inherit",
    "max-width:calc(100vw - 32px)",
  ].join(";");

  const text = document.createElement("span");
  text.textContent = `有新版本 ${next}（当前 ${current}）`;

  const refresh = document.createElement("button");
  refresh.textContent = "刷新";
  refresh.style.cssText = [
    "border:0",
    "border-radius:8px",
    "padding:6px 12px",
    "background:#f0b429",
    "color:#10131b",
    "font-weight:600",
    "font-size:13px",
    "cursor:pointer",
  ].join(";");
  refresh.onclick = () => location.reload();

  const close = document.createElement("button");
  close.textContent = "×";
  close.setAttribute("aria-label", "关闭");
  close.style.cssText = [
    "border:0",
    "background:transparent",
    "color:#93a0b6",
    "font-size:18px",
    "line-height:1",
    "cursor:pointer",
    "padding:0 2px",
  ].join(";");
  close.onclick = () => bar.remove();

  bar.append(text, refresh, close);
  document.body.appendChild(bar);
}
