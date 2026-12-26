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

import { sky, spark, hues } from "./starlight.js";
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

export class TasteGraph {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ store: any, genreName: Record<string, string> }} options
   */
  constructor(canvas, { store, genreName = {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.store = store;
    this.genreName = genreName;
    this.filter = "all"; // all | movie | tv | anime
    this.brand = ""; // 系列筛选：MCU / DCU …

    this.nodes = [];
    this.edges = [];
    this.selected = null;
    this.colors = hues;
    this.hovered = null;
    this.onSelect = null; // (id|null) => void

    this.yaw = 0.4;
    this.pitch = -0.25;
    this.zoom = 1;
    this.vYaw = 0; // 松手后的角速度
    this.vPitch = 0;
    this.dragging = false;
    this.autoRotate = true;
    this.reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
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

    // 每个标签保留最强的三条关联，点选时再展开全部。
    this.visibleEdges = new Set();
    const degree = new Map();
    const ranked = this.edges.slice().sort((a,b)=>b.weight-a.weight);
    this.peakEdge = ranked[0]?.weight || 1;
    for (const edge of ranked) {
      for (const id of [edge.source,edge.target]) {
        if ((degree.get(id)||0) < 3) this.visibleEdges.add(edge);
        degree.set(id,(degree.get(id)||0)+1);
      }
    }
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
    const next = Math.min(this.height*.37/maxY,this.width*.43/maxX);
    this.zoom = Math.max(.28,Math.min(5,next));
    this.maxXAtFit = maxX;
    this.fitZoom = this.zoom;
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

    let last = -Infinity;
    const tick = (now) => {
      if (!this.running) return;
      if (!this.dragging && now-last < 30) {
        this.raf=requestAnimationFrame(tick);
        return;
      }
      last=now;
      this.frame += 1;
      // 惯性：松手后继续转，慢慢停下来
      if (!this.dragging && (Math.abs(this.vYaw) > 1e-4 || Math.abs(this.vPitch) > 1e-4)) {
        this.yaw += this.vYaw;
        this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch + this.vPitch));
        this.vYaw *= 0.955;
        this.vPitch *= 0.955;
        if (Math.abs(this.vYaw) < 1e-4) this.vYaw = 0;
        if (Math.abs(this.vPitch) < 1e-4) this.vPitch = 0;
      } else if (this.autoRotate && !this.reduced && !this.selected && !this.dragging && Date.now() - this.lastTouch > 3000) {
        this.yaw += 0.0012;
      }
      this.draw();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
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
    return 4.5 + Math.sqrt(node.weight / this.maxWeight) * 15;
  }

  screenRadius(node,p) {
    return (this.width < 640 ? .78 : 1) * (6 + this.radiusOf(node)*1.25) * Math.max(.8, Math.min(1.55,p.scale));
  }

  draw() {
    this.labelHits = [];
    const ctx = this.ctx;
    if (!ctx) return;
    sky(this);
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

    const fogOf = depth => Math.max(.32,Math.min(1,.76-depth/1350));
    const time = this.reduced ? 0 : performance.now()*.001;
    ctx.save();
    ctx.globalCompositeOperation="lighter";
    let index=0;
    for (const edge of this.edges) {
      const a=projected.get(edge.source), b=projected.get(edge.target);
      const lit=focus && (edge.source===focus || edge.target===focus);
      if (!lit && !this.visibleEdges.has(edge)) continue;
      const strength=Math.min(1,Math.sqrt(edge.weight/this.peakEdge));
      const alpha=(lit ? .72 : focus ? .033 : .065+strength*.29)*fogOf((a.depth+b.depth)/2);
      ctx.beginPath();
      ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y);
      ctx.strokeStyle="rgba(97,171,255,"+alpha*.24+")";
      ctx.lineWidth=lit?6:3; ctx.stroke();
      ctx.strokeStyle="rgba(161,215,255,"+alpha+")";
      ctx.lineWidth=lit?1.45:.48+strength*.74; ctx.stroke();
      const phase=++index*.61803;
      if(lit || strength>.32) {
        const t=(phase+time*(.07+.07*strength))%1;
        spark(ctx,"country",a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,lit?3:1.5,alpha);
      }
    }
    ctx.restore();

    // 节点：远的先画
    const order = [...this.nodes].sort((p, q) => (projected.get(q.id).depth || 0) - (projected.get(p.id).depth || 0));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const placed = [];

    for (const node of order) {
      const p = projected.get(node.id);
      const dim = focus && node.id !== focus && !neighbors.has(node.id);
      const fog=fogOf(p.depth);
      const r=this.screenRadius(node,p);
      ctx.save();
      ctx.globalCompositeOperation="source-over";
      spark(ctx,node.kind,p.x,p.y,r,dim ? .19 : fog);
      ctx.restore();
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

    }

    const mobile = this.width < 640;
    const top = this.width < 1000 ? 114 : 70;
    const bottom = this.height - 42;
    const groups = [];
    const badge = (text,x,y,node=null) => {
      const size = (mobile ? 14 : 16) + (node ? 0 : 3);
      ctx.font = "bold "+size+"px Microsoft YaHei, sans-serif";
      const w = Math.ceil(ctx.measureText(text).width)+28, h = size+(node ? 10 : 16);
      const rect = {x:x-w/2,y:y-h/2,w,h};
      if (rect.x<4 || rect.x+w>this.width-4 || rect.y<top || rect.y+h>bottom || overlapsAny(rect,placed)) return false;
      placed.push(rect);
      ctx.beginPath();
      ctx.roundRect(rect.x,rect.y,w,h,h/2);
      ctx.fillStyle = node ? "rgba(4,10,24,.8)" : "#122239ee";
      ctx.fill();
      ctx.strokeStyle = node ? "#ffffff32" : "#bddaffaa";
      ctx.lineWidth = 1;
      ctx.stroke();
      if (node) {
        this.labelHits.push({...rect,node});
        ctx.fillStyle = "rgb("+hues[node.kind]+")";
        ctx.beginPath();
        ctx.arc(rect.x+10,y,3.5,0,TAU);
        ctx.fill();
      }
      ctx.fillStyle = "#fff";
      ctx.fillText(text,x+(node?4:0),y);
      return true;
    };
    for (const g of this.galaxies || []) {
      const nodes = this.nodes.filter(n => {
        const p=projected.get(n.id);
        return n.cluster===g.key && p.x>=0 && p.x<this.width && p.y>=0 && p.y<this.height;
      });
      if (!nodes.length) continue;
      const points=nodes.map(n=>projected.get(n.id));
      const x=Math.max(78,Math.min(this.width-78,points.reduce((a,p)=>a+p.x,0)/points.length));
      const y=Math.min(bottom-20,Math.max(top+20,Math.min(...points.map(p=>p.y))-52));
      for (const dy of [0,42,-42,84,-84]) {
        if (badge(g.label+" · "+g.count+" 部",x,y+dy)) break;
      }
      const score=n=>Number(n.id===this.selected)*10+Number(n.kind==="genre")*.45+n.weight/this.maxWeight;
      groups.push(nodes.sort((a,b)=>score(b)-score(a)));
    }
    const detail = Math.min(2, Math.max(1, this.zoom / (this.fitZoom || 1)));
    const limit = Math.round((mobile ? 10 : 21) * detail);
    for (let i=0; i<Math.max(0,...groups.map(g=>g.length)) && this.labelHits.length<limit; i++) {
      for (const group of groups) {
        const node=group[i];
        if (!node) continue;
        const p=projected.get(node.id);
        const d=this.screenRadius(node,p)*.65+15;
        for (const dy of [d,-d]) {
          if (badge(node.label,p.x,p.y+dy,node)) break;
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
        this.zoom = Math.max(0.28, Math.min(7, this.zoom * (event.deltaY > 0 ? 0.9 : 1.12)));
      },
      { passive: false },
    );

    canvas.addEventListener("dblclick", () => {
      this.selected = null;
      this.onSelect?.(null);
      this.hovered = null;
      this.yaw = 0.4;
      this.pitch = -0.25;
      this.fit();
    });

    // 双指缩放
    let pinch = 0;
    canvas.addEventListener("touchmove", (event) => {
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (pinch) {
        this.zoom = Math.max(0.28, Math.min(7, this.zoom * (distance / pinch)));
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
    const label = this.labelHits?.find(b => x>=b.x && x<=b.x+b.w && y>=b.y && y<=b.y+b.h);
    if (label) return label.node;
    let best = null;
    let bestDist = Infinity;
    for (const node of this.nodes) {
      const p = this.project(node);
      const r = Math.max(15,this.screenRadius(node,p)*.7);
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
    this._resizeObserver.disconnect();
  }
}
