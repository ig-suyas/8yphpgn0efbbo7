// Breaking glass for the landing intro. Loaded with a dynamic import after hydration, so none of this
// is in the landing's first-load JavaScript. Pure DOM and the Web Animations API, transform and opacity
// only, no filters. Timeline from the trigger:
//   0-150 ms   thin crack lines spread out from the impact point (each line fades in by distance)
//   150 ms     the picture is swapped for shards cut from the same picture (Voronoi cells around the
//              impact, denser near it); each shard is a box with a clip-path polygon, its own slice of
//              the picture as background and a 1px light edge drawn with an SVG stroke
//   150 ms ->  shards burst away from the impact (nearer = sooner and faster), turn in 3D, fall with
//              gravity and fade; `onClear` fires ~280 ms in (the hero starts to rise), `onDone` at the end

export interface ShatterOptions {
  /** Impact point in viewport pixels. */
  x: number;
  y: number;
  /** Number of shards (about 48 on desktop, 28 on phones). */
  count: number;
  onClear: () => void;
  onDone: () => void;
}

export const CRACK_MS = 150;
const CLEAR_AFTER_MS = 280;

type Pt = [number, number];

/** Sutherland-Hodgman: keep the part of `poly` where (p - m) . n <= 0. */
function clip(poly: Pt[], m: Pt, n: Pt): Pt[] {
  const side = (p: Pt) => (p[0] - m[0]) * n[0] + (p[1] - m[1]) * n[1];
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const sa = side(a);
    const sb = side(b);
    if (sa <= 0) out.push(a);
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const t = sa / (sa - sb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** Voronoi cells of `sites` inside the w x h rectangle (half-plane clipping; fine for < 100 sites). */
export function voronoi(sites: Pt[], w: number, h: number): Pt[][] {
  const rect: Pt[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
  return sites.map((s, i) => {
    let poly = rect;
    for (let j = 0; j < sites.length && poly.length > 2; j++) {
      if (i === j) continue;
      const o = sites[j];
      poly = clip(poly, [(s[0] + o[0]) / 2, (s[1] + o[1]) / 2], [o[0] - s[0], o[1] - s[1]]);
    }
    return poly;
  });
}

/** Sites around the impact: most of them close in (small shards), the rest spread over the screen. */
export function glassSites(count: number, w: number, h: number, x: number, y: number, rand = Math.random): Pt[] {
  const sites: Pt[] = [];
  const reach = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
  const near = Math.round(count * 0.62);
  let guard = 0;
  while (sites.length < near && guard++ < count * 40) {
    const r = reach * Math.pow(rand(), 1.7) * 0.9 + 6;
    const a = rand() * Math.PI * 2;
    const p: Pt = [x + Math.cos(a) * r, y + Math.sin(a) * r];
    if (p[0] > 1 && p[0] < w - 1 && p[1] > 1 && p[1] < h - 1) sites.push(p);
  }
  // A jittered grid for the rest, so far corners break too instead of staying one huge piece.
  const rest = count - sites.length;
  const cols = Math.max(1, Math.round(Math.sqrt((rest * w) / h)));
  const rows = Math.max(1, Math.ceil(rest / cols));
  for (let r = 0; r < rows && sites.length < count; r++) {
    for (let c = 0; c < cols && sites.length < count; c++) {
      sites.push([((c + 0.2 + rand() * 0.6) / cols) * w, ((r + 0.2 + rand() * 0.6) / rows) * h]);
    }
  }
  return sites;
}

const SVG = "http://www.w3.org/2000/svg";
const ease = "cubic-bezier(0.22, 1, 0.36, 1)";

function svgEl<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Where `object-fit: cover` (centred) puts the picture inside a w x h box. */
function coverBox(nw: number, nh: number, w: number, h: number) {
  const scale = Math.max(w / nw, h / nh);
  const bw = nw * scale;
  const bh = nh * scale;
  return { bw, bh, ox: (w - bw) / 2, oy: (h - bh) / 2 };
}

/**
 * Break `img` (filling `root`) at (x, y). Returns a function that stops everything early.
 * The caller removes `root` from the page in `onDone`.
 */
export function shatter(root: HTMLElement, img: HTMLImageElement, opts: ShatterOptions): () => void {
  const w = root.clientWidth;
  const h = root.clientHeight;
  const { x, y } = opts;
  const timers: number[] = [];
  const animations: Animation[] = [];
  const later = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
  const stop = () => {
    timers.forEach((t) => clearTimeout(t));
    animations.forEach((a) => a.cancel());
  };

  // Without a decoded picture there is nothing to cut: fade instead.
  if (!img.naturalWidth) {
    animations.push(root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: ease, fill: "forwards" }));
    later(80, opts.onClear);
    later(320, opts.onDone);
    return stop;
  }

  const src = img.currentSrc || img.src;
  const cover = coverBox(img.naturalWidth, img.naturalHeight, w, h);
  const cells = voronoi(glassSites(opts.count, w, h, x, y), w, h).filter((c) => c.length > 2);
  const reach = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));

  // 1. Crack lines: every inner cell edge, lit in order of distance from the impact.
  const crack = svgEl("svg", { width: w, height: h, viewBox: `0 0 ${w} ${h}`, "aria-hidden": "true" });
  crack.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:visible";
  const seen = new Set<string>();
  const key = (p: Pt) => `${Math.round(p[0])},${Math.round(p[1])}`;
  const onBorder = (a: Pt, b: Pt) =>
    (a[0] < 1 && b[0] < 1) || (a[1] < 1 && b[1] < 1) || (a[0] > w - 1 && b[0] > w - 1) || (a[1] > h - 1 && b[1] > h - 1);
  for (const cell of cells) {
    for (let i = 0; i < cell.length; i++) {
      const a = cell[i];
      const b = cell[(i + 1) % cell.length];
      if (onBorder(a, b)) continue;
      const k = [key(a), key(b)].sort().join("|");
      if (seen.has(k)) continue;
      seen.add(k);
      const d = Math.hypot((a[0] + b[0]) / 2 - x, (a[1] + b[1]) / 2 - y) / reach;
      const g = svgEl("g", { opacity: 0 });
      g.append(
        svgEl("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: "rgb(22 22 20 / 0.55)", "stroke-width": 1.6, "stroke-linecap": "round" }),
        svgEl("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: "rgb(255 255 255 / 0.95)", "stroke-width": 0.8, "stroke-linecap": "round" }),
      );
      crack.append(g);
      animations.push(g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 40, delay: Math.min(1, d * 1.15) * (CRACK_MS - 40), fill: "forwards" }));
    }
  }
  // The point of impact: a small bright star.
  crack.append(svgEl("circle", { cx: x, cy: y, r: 3, fill: "rgb(255 255 255 / 0.95)", stroke: "rgb(22 22 20 / 0.5)", "stroke-width": 1 }));
  root.append(crack);

  // 2. Shards: built now (hidden), swapped in for the picture when the crack is complete.
  const layer = document.createElement("div");
  layer.style.cssText = "position:absolute;inset:0;perspective:1100px;pointer-events:none;opacity:0";
  const shards: { el: HTMLDivElement; cx: number; cy: number }[] = [];
  for (const cell of cells) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let cx = 0;
    let cy = 0;
    for (const [px, py] of cell) {
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
      cx += px;
      cy += py;
    }
    cx /= cell.length;
    cy /= cell.length;
    // Half a pixel of overlap hides the seams between neighbours.
    const bx = Math.floor(minX) - 1;
    const by = Math.floor(minY) - 1;
    const bw = Math.ceil(maxX) - bx + 1;
    const bh = Math.ceil(maxY) - by + 1;
    const local = cell.map(([px, py]) => [px - bx, py - by] as Pt);
    const poly = local.map(([px, py]) => `${px.toFixed(1)}px ${py.toFixed(1)}px`).join(",");

    const el = document.createElement("div");
    el.style.cssText = [
      "position:absolute",
      `left:${bx}px`,
      `top:${by}px`,
      `width:${bw}px`,
      `height:${bh}px`,
      `background-image:url("${src}")`,
      "background-repeat:no-repeat",
      `background-size:${cover.bw}px ${cover.bh}px`,
      `background-position:${cover.ox - bx}px ${cover.oy - by}px`,
      `clip-path:polygon(${poly})`,
      `transform-origin:${cx - bx}px ${cy - by}px`,
      "backface-visibility:hidden",
      "will-change:transform,opacity",
    ].join(";");
    const edge = svgEl("svg", { width: bw, height: bh, viewBox: `0 0 ${bw} ${bh}`, "aria-hidden": "true" });
    edge.style.cssText = "position:absolute;inset:0;overflow:visible";
    const points = local.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(" ");
    edge.append(
      svgEl("polygon", { points, fill: "none", stroke: "rgb(22 22 20 / 0.35)", "stroke-width": 2 }),
      svgEl("polygon", { points, fill: "none", stroke: "rgb(255 255 255 / 0.9)", "stroke-width": 1 }),
    );
    el.append(edge);
    layer.append(el);
    shards.push({ el, cx, cy });
  }
  root.append(layer);

  // 3. The break.
  let longest = 0;
  later(CRACK_MS, () => {
    layer.style.opacity = "1";
    img.style.opacity = "0";
    animations.push(crack.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }));

    const gravity = 2800; // px/s²
    for (const s of shards) {
      let dx = s.cx - x;
      let dy = s.cy - y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) {
        const a = Math.random() * Math.PI * 2;
        dx = Math.cos(a);
        dy = Math.sin(a);
      } else {
        dx /= dist;
        dy /= dist;
      }
      const near = 1 - Math.min(1, dist / reach);
      const speed = (380 + 900 * near) * (0.8 + Math.random() * 0.4); // px/s
      const vx = dx * speed;
      const vy = dy * speed - 220 * (0.5 + Math.random());
      const rx = (Math.random() - 0.5) * 150;
      const ry = (Math.random() - 0.5) * 150;
      const rz = (Math.random() - 0.5) * 90;
      const tz = 80 + Math.random() * 260 * near;
      const duration = 900 + Math.random() * 220;
      const delay = (1 - near) * 240;
      longest = Math.max(longest, delay + duration);

      const frames: Keyframe[] = [];
      const steps = 8;
      for (let k = 0; k <= steps; k++) {
        const f = k / steps;
        const t = (f * duration) / 1000;
        const px = vx * t;
        const py = vy * t + 0.5 * gravity * t * t;
        frames.push({
          offset: f,
          transform: `translate3d(${px.toFixed(1)}px,${py.toFixed(1)}px,${(tz * f).toFixed(1)}px) rotateX(${(rx * f).toFixed(1)}deg) rotateY(${(ry * f).toFixed(1)}deg) rotateZ(${(rz * f).toFixed(1)}deg)`,
          opacity: f < 0.55 ? 1 : Math.max(0, 1 - (f - 0.55) / 0.45),
        });
      }
      animations.push(s.el.animate(frames, { duration, delay, easing: "linear", fill: "forwards" }));
    }
    later(CLEAR_AFTER_MS, opts.onClear);
    later(longest + 30, opts.onDone);
  });

  return stop;
}
