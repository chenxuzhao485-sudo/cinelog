/* 口味星系图：把「口味画像」画成一张可以转的 3D 网络
 *
 * 节点 = 标签（类型 / 国家 / 年代），大小 = 你刷过的权重
 * 连线 = 两个标签在同一部片里同时出现过，越粗越常一起出现
 *
 * 实现：纯 Canvas 2D，自己算 3D 投影，不引任何库。
 *   - 力导向布局：所有节点互相排斥，有连线的互相吸引，整体被拉向球心
 *   - 透视：screenX = x * f / (f + z)，越远越小越暗
 *   - 按 z 排序后再画，近的盖住远的
 */

const TAU = Math.PI * 2;

/** 两个矩形是否相交（标签避让用） */
function overlapsAny(rect, list) {
  for (const r of list) {
    if (
      rect.x < r.x + r.w + 4 &&
      rect.x + rect.w + 4 > r.x &&
      rect.y < r.y + r.h + 2 &&
      rect.y + rect.h + 2 > r.y
    ) {
      return true;
    }
  }
  return false;
}

const KIND_COLOR = {
  genre: { base: "#f0b429", glow: "240,180,41" },
  country: { base: "#5b9dff", glow: "91,157,255" },
  decade: { base: "#35d07f", glow: "53,208,127" },
  tag: { base: "#c084fc", glow: "192,132,252" },
  brand: { base: "#ffd60a", glow: "255,214,10" },
};

/* 番剧标签：只收常见 keyword，中英对照（TMDB 的 keyword 只有英文） */
const ANIME_TAGS = {
  harem: "后宫",
  "school life": "校园",
  isekai: "异世界",
  mecha: "机甲",
  "magical girl": "魔法少女",
  "slice of life": "日常",
  romance: "恋爱",
  ecchi: "擦边",
  sister: "妹妹",
  "older sister": "姐姐",
  "childhood friend": "青梅竹马",
  tsundere: "傲娇",
  yandere: "病娇",
  "love triangle": "三角恋",
  "coming of age": "成长",
  tragedy: "悲剧",
  "based on manga": "漫改",
  "based on novel": "轻改",
  "based on video game": "游改",
  supernatural: "超自然",
  "time travel": "时间旅行",
  "high school": "高中",
  friendship: "友情",
  revenge: "复仇",
  military: "军事",
  space: "太空",
  robot: "机器人",
  demon: "妖魔",
  ninja: "忍者",
  samurai: "武士",
  idol: "偶像",
  music: "音乐",
  sports: "运动",
};

/** 一部片算不算「动漫」：动画分类 16 就归动漫（规则在 kind.js，刷片 / 搜索共用） */
import { isAnimeEntry, galaxyOf } from "./kind.js";

export { isAnimeEntry, galaxyOf };

/** 影谱的星系范围：全部 / 电影 / 剧集 / 动漫（和片库、刷片共用同一套分类） */
function matchTasteFilter(entry, kind, brand) {
  if (brand && !(entry?.features?.brands || []).includes(brand)) return false;
  if (!kind || kind === "all") return true;
  if (kind === "anime") return isAnimeEntry(entry);
  // 剧集必须排除动漫，否则两个星系的成员会完全一样
  if (kind === "tv") return entry?.type === "tv" && !isAnimeEntry(entry);
  return entry?.type === kind;
}

/** 三个星系；攒够 MIN_GALAXY 部才会独立成团 */
const GALAXIES = [
  { key: "movie", label: "电影" },
  { key: "tv", label: "剧集" },
  { key: "anime", label: "动漫" },
];
const MIN_GALAXY = 10;

/* 球体配色：从本色推出一组由亮到暗的色阶，做出体积感 */
const SPHERE_TONES = new Map();

function tonesOf(kind, color) {
  if (SPHERE_TONES.has(kind)) return SPHERE_TONES.get(kind);
  const n = parseInt(String(color.base).replace("#", ""), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const mix = (t, target) =>
    `rgba(${Math.round(r + (target - r) * t)},${Math.round(g + (target - g) * t)},${Math.round(
      b + (target - b) * t,
    )},`;
  const out = {
    hot: mix(0.82, 255),
    light: mix(0.45, 255),
    base: `rgba(${r},${g},${b},`,
    dark: mix(0.5, 0),
    deep: mix(0.8, 0),
  };
  SPHERE_TONES.set(kind, out);
  return out;
}

export class TasteGraph {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ store: any, genreName: Record<string, string> }} options
   */
  constructor(canvas, { store, genreName = {}, bgRoot = null } = {}) {
    this.canvas = canvas;
    this.bgRoot = bgRoot;
    this.bgTimer = 0;
    this.bgPool = [];
    this.ctx = canvas.getContext("2d");
    this.store = store;
    this.genreName = genreName;
    this.filter = "all"; // all | movie | tv | anime
    this.brand = ""; // 系列筛选：MCU / DCU …

    this.nodes = [];
    this.edges = [];
    this.selected = null;
    this.hovered = null;
    this.onSelect = null; // (id|null) => void

    this.yaw = 0.4;
    this.pitch = -0.25;
    this.zoom = 1;
    this.vYaw = 0; // 松手后的角速度
    this.vPitch = 0;
    this.dragging = false;
    this.autoRotate = true;
    this.lastTouch = 0;

    this.running = false;
    this.frame = 0;
    this.raf = 0;

    this._onResize = this.resize.bind(this);
    this._resizeObserver = new ResizeObserver(this._onResize);
    this._resizeObserver.observe(canvas.parentElement || canvas);

    this._bindPointer();
    this.resize();
  }

  /* ---------------- 数据 ---------------- */

  /** 从 store 重建节点和连线；返回 { nodes, edges } 便于外部展示统计 */
  rebuild() {
    const nodes = new Map();
    const edges = new Map();

    // 1) 先给每部片分星系：动画优先，其余按 type
    const entries = this.store
      .tastingEntries()
      .filter((e) => e.features && matchTasteFilter(e, this.filter, this.brand));
    const buckets = { movie: [], tv: [], anime: [] };
    for (const entry of entries) {
      buckets[galaxyOf(entry)].push(entry);
    }

    // 2) 攒够数量才解锁成独立星系
    const active = GALAXIES.filter((g) => buckets[g.key].length >= MIN_GALAXY);
    const visible = new Set(active.map((g) => g.key));
    this.galaxies = active.map((g) => ({ ...g, count: buckets[g.key].length }));
    this.locked = GALAXIES.filter((g) =>
      (this.filter === "all" || this.filter === g.key) && !visible.has(g.key)
    ).map((g) => ({
      key: g.key,
      label: g.label,
      have: buckets[g.key].length,
      need: MIN_GALAXY,
    }));

    // 3) 星系中心在环上排开
    const centers = {};
    const radius = 340;
    active.forEach((g, i) => {
      const angle = (Math.PI * 2 * i) / Math.max(1, active.length) - Math.PI / 2;
      centers[g.key] = {
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius * 0.32,
        z: Math.sin(angle) * radius,
      };
    });
    this.centers = centers;

    // 番剧标签：只保留出现 ≥2 次的高频 keyword，最多 12 个
    const tagCount = new Map();
    for (const entry of buckets.anime) {
      for (const kw of entry.features.keywordNames || []) {
        const en = String(kw).toLowerCase();
        if (!ANIME_TAGS[en]) continue;
        tagCount.set(en, (tagCount.get(en) || 0) + 1);
      }
    }
    const activeTags = new Set(
      [...tagCount.entries()]
        .filter(([, n]) => n >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([en]) => en),
    );

    const bump = (cluster, kind, label, weight, key) => {
      if (!label) return null;
      const id = `${cluster}|${kind}:${key || label}`;
      let node = nodes.get(id);
      if (!node) {
        node = {
          id, cluster, kind, label, key: key || label,
          weight: 0, count: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        };
        nodes.set(id, node);
      }
      node.weight += weight;
      node.count += 1;
      return id;
    };

    for (const g of active) {
      for (const entry of buckets[g.key]) {
        const f = entry.features;
        const w = entry.status === "watched" ? (entry.rating > 0 ? 0.5 + entry.rating / 10 : 1) : 0.5;

        const ids = [];
        for (const gid of f.genres || []) {
          const name = this.genreName[gid] ?? this.genreName[String(gid)];
          if (name) ids.push(bump(g.key, "genre", name, w));
        }
        for (const country of f.countries || []) ids.push(bump(g.key, "country", country, w));
        if (f.decade) ids.push(bump(g.key, "decade", f.decade, w));

        // 系列（MCU / DCU …）：每个星系单独成球
        for (const brand of f.brands || []) {
          ids.push(bump(g.key, "brand", brand, w * 1.4));
        }

        // 只有动漫星系加番剧标签
        if (g.key === "anime") {
          for (const kw of f.keywordNames || []) {
            const en = String(kw).toLowerCase();
            if (activeTags.has(en)) ids.push(bump("anime", "tag", ANIME_TAGS[en], w, en));
          }
        }

        const clean = ids.filter(Boolean);
        for (let i = 0; i < clean.length; i += 1) {
          for (let j = i + 1; j < clean.length; j += 1) {
            const key = clean[i] < clean[j] ? `${clean[i]}|${clean[j]}` : `${clean[j]}|${clean[i]}`;
            const edge = edges.get(key) || { source: clean[i], target: clean[j], weight: 0 };
            edge.weight += w;
            edges.set(key, edge);
          }
        }
      }
    }

    const list = [...nodes.values()]
      .filter((n) => n.count > 0)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 90);

    const keep = new Set(list.map((n) => n.id));
    this.edges = [...edges.values()].filter((e) => keep.has(e.source) && keep.has(e.target));

    // 4) 初始位置落在各自星系中心附近
    list.forEach((node) => {
      const c = centers[node.cluster] || { x: 0, y: 0, z: 0 };
      node.x = c.x + (Math.random() - 0.5) * 130;
      node.y = c.y + (Math.random() - 0.5) * 130;
      node.z = c.z + (Math.random() - 0.5) * 130;
    });

    this.nodes = list;
    this.maxWeight = Math.max(1, ...list.map((n) => n.weight));
    this.layout(260);
    this.fit();
    return { nodes: this.nodes, edges: this.edges };
  }

  /** 按当前画布大小自动缩放，别让图缩在中间一小坨 */
  fit() {
    if (!this.nodes.length) return;
    const saved = this.zoom;
    this.zoom = 1;
    let maxX = 1;
    let maxY = 1;
    for (const node of this.nodes) {
      const p = this.project(node);
      maxX = Math.max(maxX, Math.abs(p.x - this.width / 2));
      maxY = Math.max(maxY, Math.abs(p.y - this.height / 2));
    }
    // 按高度适配：横向已经被 aspect 拉开了，再按宽度算会把图缩小一倍
    const target = this.height * 0.44;
    const next = target / maxY;
    this.zoom = Math.max(0.7, Math.min(6, next));
    this.maxXAtFit = maxX;
    if (!Number.isFinite(this.zoom)) this.zoom = saved;
  }

  /** 力导向布局：迭代若干轮，让结构稳定下来 */
  layout(iterations = 200) {
    const nodes = this.nodes;
    if (!nodes.length) return;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const alphaStart = 1;

    for (let step = 0; step < iterations; step += 1) {
      const alpha = alphaStart * (1 - step / iterations);
      // 排斥
      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let dz = a.z - b.z;
          let d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < 1e-3) {
            dx = Math.random() - 0.5;
            dy = Math.random() - 0.5;
            dz = Math.random() - 0.5;
            d2 = 1;
          }
          const d = Math.sqrt(d2);
          const force = (13000 / d2) * alpha;
          const fx = (dx / d) * force;
          const fy = (dy / d) * force;
          const fz = (dz / d) * force;
          a.vx += fx;
          a.vy += fy;
          a.vz += fz;
          b.vx -= fx;
          b.vy -= fy;
          b.vz -= fz;
        }
      }

      // 连线吸引
      for (const edge of this.edges) {
        const a = byId.get(edge.source);
        const b = byId.get(edge.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
        const force = (d - 150) * 0.009 * alpha * Math.min(3, edge.weight);
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        const fz = (dz / d) * force;
        a.vx += fx;
        a.vy += fy;
        a.vz += fz;
        b.vx -= fx;
        b.vy -= fy;
        b.vz -= fz;
      }

      // 各自星系的向心力 + 阻尼
      for (const node of nodes) {
        const c = this.centers && this.centers[node.cluster];
        const cx = c ? c.x : 0;
        const cy = c ? c.y : 0;
        const cz = c ? c.z : 0;
        node.vx += (cx - node.x) * 0.0022 * alpha;
        node.vy += (cy - node.y) * 0.0022 * alpha;
        node.vz += (cz - node.z) * 0.0022 * alpha;
        node.x += node.vx * 0.5;
        node.y += node.vy * 0.5;
        node.z += node.vz * 0.5;
        node.vx *= 0.72;
        node.vy *= 0.72;
        node.vz *= 0.72;
      }
    }

    this.relaxCollisions();
    this.center();
  }

  /** 把图形的重心移到原点，缩放时才是绕着正中放大 */
  center() {
    if (!this.nodes.length) return;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const node of this.nodes) {
      cx += node.x;
      cy += node.y;
      cz += node.z;
    }
    cx /= this.nodes.length;
    cy /= this.nodes.length;
    cz /= this.nodes.length;
    for (const node of this.nodes) {
      node.x -= cx;
      node.y -= cy;
      node.z -= cz;
    }
  }

  /** 把挨得太近的球推开，标签才不会糊成一坨 */
  relaxCollisions() {
    const nodes = this.nodes;
    for (let round = 0; round < 24; round += 1) {
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i];
          const b = nodes[j];
          const minDist = this.radiusOf(a) + this.radiusOf(b) + 30;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dz = b.z - a.z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.001;
          if (d >= minDist) continue;
          const push = (minDist - d) / d / 2;
          a.x -= dx * push;
          a.y -= dy * push;
          a.z -= dz * push;
          b.x += dx * push;
          b.y += dy * push;
          b.z += dz * push;
        }
      }
    }
  }

  /* ---------------- 海报背景 ---------------- */

  /** 用看过的片的海报做整屏磨砂背景，两层交替，每几秒换一张 */
  setBackground(posters = []) {
    const root = this.bgRoot;
    if (!root) return;
    clearInterval(this.bgTimer);
    for (const layer of root.querySelectorAll("b")) layer.classList.remove("on");
    this.bgPool = posters.filter(Boolean);
    if (!this.bgPool.length) return;

    const layers = [...root.querySelectorAll("b")];
    if (!layers.length) return;
    this.bgLayers = layers;
    this.bgIndex = 0;

    // 先铺一张，立刻可见
    layers[0].style.backgroundImage = `url("${this.pickPoster()}")`;
    layers[0].classList.add("on");

    this.bgTimer = 0;
    if (this.running && this.bgPool.length > 1) {
      this.bgTimer = setInterval(() => this.nextBackground(), 5200);
    }
  }

  pickPoster() {
    if (!this.bgPool.length) return "";
    return this.bgPool[Math.floor(Math.random() * this.bgPool.length)];
  }

  nextBackground() {
    const layers = this.bgLayers;
    if (!layers?.length || this.bgPool.length < 2) return;
    const current = layers.find((el) => el.classList.contains("on")) || layers[0];
    const next = layers.find((el) => el !== current) || layers[0];

    next.style.backgroundImage = `url("${this.pickPoster()}")`;
    // 强制回流，保证过渡从 0 开始
    void next.offsetWidth;
    next.classList.add("on");
    current.classList.remove("on");
  }
  /* ---------------- 渲染 ---------------- */

  resize() {
    const parent = this.canvas.parentElement || this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(280, parent.clientWidth);
    const h = Math.max(280, parent.clientHeight || 420);
    this.width = w;
    this.height = h;
    this.aspect = Math.max(1, Math.min(1.9, w / h));
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  start() {
    if (this.running) return;
    this.running = true;
    if (this.bgPool.length > 1 && !this.bgTimer) {
      this.bgTimer = setInterval(() => this.nextBackground(), 5200);
    }
    const tick = () => {
      if (!this.running) return;
      this.frame += 1;
      // 惯性：松手后继续转，慢慢停下来
      if (!this.dragging && (Math.abs(this.vYaw) > 1e-4 || Math.abs(this.vPitch) > 1e-4)) {
        this.yaw += this.vYaw;
        this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch + this.vPitch));
        this.vYaw *= 0.955;
        this.vPitch *= 0.955;
        if (Math.abs(this.vYaw) < 1e-4) this.vYaw = 0;
        if (Math.abs(this.vPitch) < 1e-4) this.vPitch = 0;
      } else if (this.autoRotate && !this.dragging && Date.now() - this.lastTouch > 3000) {
        this.yaw += 0.0012;
      }
      this.draw();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    clearInterval(this.bgTimer);
    this.bgTimer = 0;
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  project(node) {
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);

    // 先绕 Y 转，再绕 X 转
    const x1 = node.x * cosY - node.z * sinY;
    const z1 = node.x * sinY + node.z * cosY;
    const y1 = node.y * cosP - z1 * sinP;
    const z2 = node.y * sinP + z1 * cosP;

    // 透视只做远近衰减；缩放单独乘，保证「放大 N 倍」就是 N 倍
    const f = 900;
    const persp = f / (f + z2 + 500);
    const zoom = this.zoom;
    const aspect = this.aspect || 1;
    return {
      x: this.width / 2 + x1 * persp * zoom * aspect,
      y: this.height / 2 + y1 * persp * zoom,
      scale: persp * Math.min(2.2, Math.max(0.45, zoom)),
      depth: z2,
    };
  }

  radiusOf(node) {
    return 9 + Math.sqrt(node.weight / this.maxWeight) * 22;
  }

  /** 星尘：固定种子生成一次，之后每帧只做视差位移 */
  starsOnce() {
    if (this.stars) return this.stars;
    let seed = 20260113;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    this.stars = Array.from({ length: 180 }, () => ({
      x: rnd(),
      y: rnd(),
      r: 0.3 + rnd() * 0.9,
      a: 0.04 + rnd() * 0.2,
      z: rnd(),
    }));
    return this.stars;
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.width, this.height);

    // 深空星尘：随视角做轻微视差，给画面一个底
    const px = Math.sin(this.yaw) * 26;
    const py = Math.sin(this.pitch) * 16;
    for (const s of this.starsOnce()) {
      ctx.beginPath();
      ctx.arc(s.x * this.width + px * s.z, s.y * this.height + py * s.z, s.r, 0, TAU);
      ctx.fillStyle = `rgba(226,232,244,${s.a})`;
      ctx.fill();
    }

    if (!this.nodes.length) return;

    const projected = new Map();
    for (const node of this.nodes) projected.set(node.id, this.project(node));

    const focus = this.selected || this.hovered;
    const neighbors = new Set();
    if (focus) {
      for (const edge of this.edges) {
        if (edge.source === focus) neighbors.add(edge.target);
        if (edge.target === focus) neighbors.add(edge.source);
      }
    }

    // 连线：越远越淡，像天上的星桥
    const fogOf = (depth) => Math.max(0.15, Math.min(1, 1 - (depth + 380) / 2600));
    for (const edge of this.edges) {
      const a = projected.get(edge.source);
      const b = projected.get(edge.target);
      if (!a || !b) continue;
      const fog = fogOf((a.depth + b.depth) / 2);
      const dim = focus && edge.source !== focus && edge.target !== focus;
      const touched = focus && (edge.source === focus || edge.target === focus);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      const alpha = (0.02 + Math.min(0.14, edge.weight * 0.02)) * fog * (dim ? 0.3 : 1);
      ctx.strokeStyle = touched ? `rgba(120,170,255,${0.34 * fog})` : `rgba(150,170,210,${alpha})`;
      ctx.lineWidth = Math.max(0.4, Math.min(1.2, edge.weight * 0.45)) * (touched ? 1.5 : 1);
      ctx.stroke();
    }

    // 节点：远的先画
    const order = [...this.nodes].sort((p, q) => (projected.get(q.id).depth || 0) - (projected.get(p.id).depth || 0));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const placed = [];

    for (const node of order) {
      const p = projected.get(node.id);
      const dim = focus && node.id !== focus && !neighbors.has(node.id);
      const color = KIND_COLOR[node.kind] || KIND_COLOR.genre;
      const fog = fogOf(p.depth);
      const r = this.radiusOf(node) * p.scale * (0.85 + 0.15 * fog);
      const alpha = (dim ? 0.2 : 1) * fog;
      const tone = tonesOf(node.kind, color);

      // 外层辉光
      const halo = ctx.createRadialGradient(p.x, p.y, r * 0.9, p.x, p.y, r * 2.4);
      halo.addColorStop(0, `rgba(${color.glow},${alpha * 0.24})`);
      halo.addColorStop(1, `rgba(${color.glow},0)`);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.4, 0, TAU);
      ctx.fillStyle = halo;
      ctx.fill();

      // 球体：左上高光 → 本色 → 右下压暗，边缘再收一道暗边
      const sphere = ctx.createRadialGradient(
        p.x - r * 0.34,
        p.y - r * 0.38,
        r * 0.04,
        p.x,
        p.y,
        r * 1.06,
      );
      sphere.addColorStop(0, `rgba(255,255,255,${alpha * 0.95})`);
      sphere.addColorStop(0.16, `${tone.hot}${alpha * 0.98})`);
      sphere.addColorStop(0.42, `${tone.light}${alpha})`);
      sphere.addColorStop(0.74, `${tone.base}${alpha * 0.98})`);
      sphere.addColorStop(0.92, `${tone.dark}${alpha * 0.95})`);
      sphere.addColorStop(1, `${tone.deep}${alpha * 0.9})`);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.fillStyle = sphere;
      ctx.fill();

      // 右下边缘反光，球面才有转折
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.97, -0.55, 0.85);
      ctx.strokeStyle = `rgba(255,255,255,${alpha * 0.22})`;
      ctx.lineWidth = Math.max(0.8, r * 0.06);
      ctx.stroke();

      // 高光点
      ctx.beginPath();
      ctx.arc(p.x - r * 0.3, p.y - r * 0.34, r * 0.2, 0, TAU);
      ctx.fillStyle = `rgba(255,255,255,${alpha * 0.75})`;
      ctx.fill();

      if (node.id === focus) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 5, 0, TAU);
        ctx.strokeStyle = "rgba(233,237,246,0.9)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 11, 0, TAU);
        ctx.strokeStyle = "rgba(233,237,246,0.18)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // 标签只给"重要的"：焦点、邻居、以及权重靠前的大节点，其余留白
      const important = node.id === focus || neighbors.has(node.id);
      const big = r > 7 && node.weight >= this.maxWeight * 0.45;
      if (important || (big && placed.length < 18)) {
        const size = Math.max(10, Math.min(13, r * 1.15));
        ctx.font = `500 ${size}px "Segoe UI", "PingFang SC", system-ui, sans-serif`;
        const width = ctx.measureText(node.label).width;
        const ly = p.y + r + size * 1.15;
        const rect = { x: p.x - width / 2, y: ly - size, w: width, h: size * 1.4 };
        if (important || !overlapsAny(rect, placed)) {
          placed.push(rect);
          ctx.lineWidth = 3;
          ctx.strokeStyle = "rgba(6,8,12,0.75)";
          ctx.strokeText(node.label, p.x, ly);
          ctx.fillStyle = dim ? "rgba(233,237,246,0.3)" : "rgba(240,244,252,0.95)";
          ctx.fillText(node.label, p.x, ly);
        }
      }
    }
  }

  /* ---------------- 交互 ---------------- */

  _bindPointer() {
    const canvas = this.canvas;
    let dragging = false;
    let moved = 0;
    let lastX = 0;
    let lastY = 0;

    const down = (event) => {
      dragging = true;
      this.dragging = true;
      this.vYaw = 0;
      this.vPitch = 0;
      moved = 0;
      lastX = event.clientX;
      lastY = event.clientY;
      this.lastTouch = Date.now();
      canvas.setPointerCapture?.(event.pointerId);
    };

    const move = (event) => {
      this.lastTouch = Date.now();
      if (dragging) {
        const dx = event.clientX - lastX;
        const dy = event.clientY - lastY;
        lastX = event.clientX;
        lastY = event.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
        this.yaw += dx * 0.006;
        this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch + dy * 0.005));
        // 记录瞬时角速度，松手后按这个继续转
        this.vYaw = this.vYaw * 0.6 + dx * 0.006 * 0.4;
        this.vPitch = this.vPitch * 0.6 + dy * 0.005 * 0.4;
      } else {
        const hit = this.pick(event);
        this.hovered = hit?.id || null;
        canvas.style.cursor = hit ? "pointer" : "grab";
      }
    };

    const up = (event) => {
      if (dragging && moved < 6) {
        // 单击不算拖拽：清掉惯性，别让点一下之后球还在转
        this.vYaw = 0;
        this.vPitch = 0;
        const hit = this.pick(event);
        this.selected = hit && hit.id !== this.selected ? hit.id : null;
        this.onSelect?.(this.selected);
      }
      dragging = false;
      this.dragging = false;
      this.lastTouch = Date.now();
      // 拖得越多，松手后滑得越久（但有个上限）
      this.vYaw = Math.max(-0.12, Math.min(0.12, this.vYaw * 1.6));
      this.vPitch = Math.max(-0.1, Math.min(0.1, this.vPitch * 1.6));
    };

    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("pointerleave", () => {
      this.hovered = null;
    });

    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.lastTouch = Date.now();
        this.zoom = Math.max(0.5, Math.min(7, this.zoom * (event.deltaY > 0 ? 0.9 : 1.12)));
      },
      { passive: false },
    );

    canvas.addEventListener("dblclick", () => {
      this.selected = null;
      this.onSelect?.(null);
      this.hovered = null;
      this.yaw = 0.4;
      this.pitch = -0.25;
      this.zoom = 1;
    });

    // 双指缩放
    let pinch = 0;
    canvas.addEventListener("touchmove", (event) => {
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) {
        this.zoom = Math.max(0.5, Math.min(7, this.zoom * (distance / pinch)));
      }
      pinch = distance;
    });
    canvas.addEventListener("touchend", () => {
      pinch = 0;
    });
  }

  /** 命中测试：把点击位置换算回节点 */
  pick(event) {
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let best = null;
    let bestDist = Infinity;
    for (const node of this.nodes) {
      const p = this.project(node);
      const r = this.radiusOf(node) * p.scale + 6;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= r && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    return best;
  }

  /** 选中节点时给外部一句话描述 */
  describe(id) {
    const node = this.nodes.find((n) => n.id === id);
    if (!node) return "";
    const total = this.nodes.reduce((s, n) => s + n.weight, 0) || 1;
    const pct = Math.round((node.weight / total) * 100);
    const kindLabel = { genre: "类型", country: "国家/地区", decade: "年代" }[node.kind] || "";
    return `${kindLabel} · ${node.label} · 出现 ${node.count} 部 · 权重占比 ${pct}%`;
  }

  /** 与某个节点相连、按权重排序的邻居（侧栏用） */
  neighborsOf(id, limit = 6) {
    const out = [];
    for (const edge of this.edges) {
      if (edge.source !== id && edge.target !== id) continue;
      const otherId = edge.source === id ? edge.target : edge.source;
      const node = this.nodes.find((n) => n.id === otherId);
      if (!node) continue;
      out.push({ id: otherId, label: node.label, kind: node.kind, weight: edge.weight });
    }
    return out.sort((a, b) => b.weight - a.weight).slice(0, limit);
  }

  destroy() {
    this.stop();
    clearInterval(this.bgTimer);
    this._resizeObserver.disconnect();
  }
}
