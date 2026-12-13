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
};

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

    const bump = (kind, label, weight) => {
      if (!label) return null;
      const id = `${kind}:${label}`;
      let node = nodes.get(id);
      if (!node) {
        node = { id, kind, label, weight: 0, count: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
        nodes.set(id, node);
      }
      node.weight += weight;
      node.count += 1;
      return id;
    };

    for (const entry of this.store.tastingEntries()) {
      const f = entry.features;
      if (!f) continue;
      const w = entry.status === "watched" ? (entry.rating > 0 ? 0.5 + entry.rating / 10 : 1) : 0.5;

      const ids = [];
      for (const gid of f.genres || []) {
        const name = this.genreName[gid] ?? this.genreName[String(gid)];
        if (name) ids.push(bump("genre", name, w));
      }
      for (const country of f.countries || []) ids.push(bump("country", country, w));
      if (f.decade) ids.push(bump("decade", f.decade, w));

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

    const list = [...nodes.values()]
      .filter((n) => n.count > 0)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 60); // 太多会糊成一团

    const keep = new Set(list.map((n) => n.id));
    this.edges = [...edges.values()].filter((e) => keep.has(e.source) && keep.has(e.target));

    // 球面撒点，避免初始重叠
    list.forEach((node, i) => {
      const phi = Math.acos(1 - (2 * (i + 0.5)) / list.length);
      const theta = Math.PI * (1 + Math.sqrt(5)) * i;
      const r = 150 + Math.random() * 70;
      node.x = Math.cos(theta) * Math.sin(phi) * r;
      node.y = Math.cos(phi) * r;
      node.z = Math.sin(theta) * Math.sin(phi) * r;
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

      // 向心力 + 阻尼
      for (const node of nodes) {
        node.vx += -node.x * 0.0016 * alpha;
        node.vy += -node.y * 0.0016 * alpha;
        node.vz += -node.z * 0.0016 * alpha;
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
    this.bgPool = posters.filter(Boolean);
    if (!this.bgPool.length) return;

    const layers = [...root.querySelectorAll("b")];
    if (!layers.length) return;
    this.bgLayers = layers;
    this.bgIndex = 0;

    // 先铺一张，立刻可见
    layers[0].style.backgroundImage = `url("${this.pickPoster()}")`;
    layers[0].classList.add("on");

    clearInterval(this.bgTimer);
    this.bgTimer = setInterval(() => this.nextBackground(), 5200);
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
    return 10 + Math.sqrt(node.weight / this.maxWeight) * 30;
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.width, this.height);

    if (!this.nodes.length) {
      ctx.fillStyle = "rgba(147,160,182,0.8)";
      ctx.font = '14px "Segoe UI", "PingFang SC", system-ui, sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("还没有足够的数据：标记几部「看过」就会长出来", this.width / 2, this.height / 2);
      return;
    }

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

    // 连线
    for (const edge of this.edges) {
      const a = projected.get(edge.source);
      const b = projected.get(edge.target);
      if (!a || !b) continue;
      const dim = focus && edge.source !== focus && edge.target !== focus;
      const touched = focus && (edge.source === focus || edge.target === focus);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      const alpha = dim ? 0.04 : Math.min(0.5, 0.08 + edge.weight * 0.05);
      ctx.strokeStyle = touched ? "rgba(240,180,41,0.55)" : `rgba(150,170,210,${alpha})`;
      ctx.lineWidth = Math.max(0.6, Math.min(3, edge.weight));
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
      const r = this.radiusOf(node) * p.scale;
      const alpha = dim ? 0.18 : Math.max(0.35, Math.min(1, p.scale));

      // 外发光：一圈柔光，让球"浮"起来
      const halo = ctx.createRadialGradient(p.x, p.y, r * 0.6, p.x, p.y, r * 2.1);
      halo.addColorStop(0, `rgba(${color.glow},${alpha * 0.22})`);
      halo.addColorStop(1, `rgba(${color.glow},0)`);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.1, 0, TAU);
      ctx.fillStyle = halo;
      ctx.fill();

      // 球体：左上高光 → 本色 → 边缘压暗，做出立体感
      const grad = ctx.createRadialGradient(p.x - r * 0.38, p.y - r * 0.42, r * 0.06, p.x, p.y, r * 1.02);
      grad.addColorStop(0, `rgba(255,255,255,${alpha * 0.92})`);
      grad.addColorStop(0.22, `rgba(${color.glow},${alpha})`);
      grad.addColorStop(0.72, `rgba(${color.base === undefined ? color.glow : color.glow},${alpha * 0.75})`);
      grad.addColorStop(1, `rgba(${color.glow},${alpha * 0.28})`);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.fillStyle = grad;
      ctx.fill();

      // 边缘高光，模拟球面反光
      ctx.beginPath();
      ctx.arc(p.x, p.y, r - 0.5, 0, TAU);
      ctx.strokeStyle = `rgba(255,255,255,${alpha * 0.16})`;
      ctx.lineWidth = 1;
      ctx.stroke();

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

      const showLabel = node.id === focus || neighbors.has(node.id) || r > 8;
      if (showLabel) {
        const size = Math.max(11, Math.min(16, r * 0.82));
        ctx.font = `600 ${size}px "Segoe UI", "PingFang SC", system-ui, sans-serif`;
        const width = ctx.measureText(node.label).width;
        const ly = p.y + r + size * 0.9;
        const rect = { x: p.x - width / 2, y: ly - size, w: width, h: size * 1.4 };
        const important = node.id === focus || neighbors.has(node.id);
        if (important || !overlapsAny(rect, placed)) {
          placed.push(rect);
          ctx.shadowColor = "rgba(6,8,12,0.9)";
          ctx.shadowBlur = 6;
          ctx.fillStyle = dim ? "rgba(233,237,246,0.28)" : "rgba(240,244,252,0.96)";
          ctx.fillText(node.label, p.x, ly);
          ctx.shadowBlur = 0;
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

  destroy() {
    this.stop();
    clearInterval(this.bgTimer);
    this._resizeObserver.disconnect();
  }
}
