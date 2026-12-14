/* 隐私声明弹窗
 *
 * 内容与仓库根目录的 SECURITY.md 保持一致，但这里只放用户真需要知道的：
 * 存了什么、存在哪、谁能看、有什么风险、怎么删。
 */

import { openModal, closeModal } from "./ui.js";

export function privacyHtml() {
  return `
<div class="settings">
  <div>
    <h2>关于影迹 · v${window.__CINELOG_VERSION__ || "dev"}</h2>
    <p class="note">
      刷片时标记看过、想看或跳过，影迹会据此调整推荐。点齿轮可以重选口味、管理片库和同步数据。
      游客想看列表与推荐偏好仅保存在当前浏览器。
    </p>
  </div>

  <h3>我们存了什么</h3>
  <p class="hint">刷片时，实际进入视野的推荐会在本机记录展示次数，连续展示后分别间隔 3、7、30 天，45 天无新展示则重置。最近打开的 12 部未标记作品仅在本次页面会话中用于微调推荐，刷新后清除。</p>
  <div class="hint">
    · <b>账号</b>：用户名和口令（在服务器上）<br />
    · <b>片库</b>：标记过的电影、评分、追剧进度、你写的备注<br />
    · <b>推荐特征</b>：每部片的类型 / 演员 / 导演 / 关键词 / 年代 / 国家<br />
    · <b>登录状态</b>：一个 30 天有效的 token（存在你浏览器里）
  </div>
  <p class="hint" style="margin-top:8px">
    不收手机号、邮箱、真实姓名、位置、通讯录。没有埋点、没有广告、没有第三方统计。
  </p>

  <div class="divider"></div>

  <h3>存在哪</h3>
  <p class="hint" style="margin-bottom:8px">
    所有用户共用同一台服务器和同一个 TMDB Key，但<b>片库按账号隔离</b>，彼此看不到。
  </p>
  <div class="hint">
    · 页面和接口：腾讯云开发（上海）<br />
    · 片库数据：一个私有的 GitHub Gist<br />
    · 电影信息：来自 TMDB（只发影片编号，不发你的身份）<br />
    全程 HTTPS。TMDB 的 Key 和 GitHub 的写入凭证只存在服务端，网页里没有。
  </div>

  <div class="divider"></div>

  <h3>谁能看到</h3>
  <div class="hint">
    · <b>你自己</b>：你的片库、评分、备注<br />
    · <b>其他用户</b>：看不到。接口按登录身份隔离，只返回你那一条<br />
    · <b>站长</b>：<b>能看到全部</b>，因为数据在云端，站长有数据库权限
  </div>
  <p class="hint" style="margin-top:8px">
    请按这个前提使用：这是「朋友的共享服务器」，不是端到端加密的保险箱。
    别在备注里写住址、密码、身份证这类真正的隐私。
  </p>

  <div class="divider"></div>

  <h3>风险提示</h3>
  <div class="hint">
    · 口令是明文存在服务器配置里的，没有哈希，<b>别用你常用的密码</b><br />
    · 没有二次验证、没有找回密码，忘了只能找站长重置<br />
    · 登录 token 存在浏览器本地，设备被别人用就有风险<br />
    · 多人几乎同时操作时，极小概率互相覆盖（详见仓库 Bug 审计）
  </div>

  <div class="divider"></div>

  <h3>你能做什么</h3>
  <div class="hint">
    · <b>导出</b>：设置 → 导出 JSON，随时把自己的片库拿走<br />
    · <b>退出</b>：设置 → 退出登录。本机仍保留片库缓存和口味偏好<br />
    · <b>删除</b>：找站长删除；删除后云端不保留内容（只留一个不含影片信息的时间戳）
  </div>

  <div class="divider"></div>

  <h3>版权说明</h3>
  <p class="hint" style="margin:0 0 8px">
    本站提供片单管理与推荐，不提供、不存储、不传播任何影片或剧集本体（视频文件、磁力、播放源）。
    所有影片的海报、简介、评分等元数据来自 TMDB 与 AniList 的公开接口，
    <b>版权归各作品的权利人所有</b>，本站仅作展示与检索之用。
  </p>
  <p class="hint" style="margin:0 0 8px">
    你标记的看片记录、评分、备注由你本人创建，版权归你；本站不以任何形式对外发行或售卖。
    请勿将本站用于商业用途。若要观看正片，请通过正规渠道获取授权。
  </p>
  <p class="hint" style="margin:0">
    本作品采用「署名-非商业性使用」方式提供：可自由使用与修改，但需保留出处，且不得商用。
  </p>

  <div class="divider"></div>

  <h3>数据来源与声明</h3>
  <p class="hint" style="margin:0">
    本产品使用 TMDB API，但未获得 TMDB 的认可或认证。<br />
    This product uses the TMDB API but is not endorsed or certified by TMDB.
  </p>

  <div class="row" style="margin-top:16px">
    <button class="btn btn--primary" id="btnPrivacyClose" type="button">知道了</button>
  </div>
</div>`;
}

export function openPrivacy() {
  openModal(privacyHtml());
  const box = document.querySelector(".modal__box");
  box?.querySelector("#btnPrivacyClose")?.addEventListener("click", () => closeModal());
}
