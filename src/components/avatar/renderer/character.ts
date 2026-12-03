// Builds the coded interviewer from primitive geometry (no downloaded model) and applies a pose to it.
// Look: soft toon shading, a 3-step gradient, no shadows, no textures beyond the 3-pixel gradient.
// Units: head radius = 1. The character faces +z; the camera sits on +z.
import {
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshToonMaterial,
  NearestFilter,
  Quaternion,
  RGBAFormat,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  type Material,
  type Object3D,
} from "three";
import type { AvatarConfig } from "../config";
import type { ArmPose, Pose } from "../logic/types";

// ---------------------------------------------------------------------------------------------
// Materials

export interface Palette {
  toon(hex: string | Color, side?: "double"): MeshToonMaterial;
  /** Skin: the same toon look with a much softer gradient (no hard band across the face). */
  skin(hex: string | Color, side?: "double"): MeshToonMaterial;
  flat(hex: string | Color, opacity?: number): MeshBasicMaterial;
  gradient: DataTexture;
  softGradient: DataTexture;
}

function gradientTexture(steps: number[]): DataTexture {
  const data = new Uint8Array(steps.length * 4);
  steps.forEach((v, i) => data.set([v, v, v, 255], i * 4));
  const t = new DataTexture(data, steps.length, 1, RGBAFormat);
  t.minFilter = NearestFilter;
  t.magFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** One material per color (shared), all toon-shaded through the same 3-step gradient. */
export function createPalette(): Palette {
  const gradient = gradientTexture([150, 212, 255]);
  const softGradient = gradientTexture([196, 222, 240, 255]);
  const toons = new Map<string, MeshToonMaterial>();
  const flats = new Map<string, MeshBasicMaterial>();
  const key = (c: string | Color) => (typeof c === "string" ? c : `#${c.getHexString()}`);
  const make = (hex: string | Color, side: "double" | undefined, map: DataTexture, tag: string) => {
    const k = `${tag}|${key(hex)}|${side ?? ""}`;
    let m = toons.get(k);
    if (!m) {
      m = new MeshToonMaterial({ color: hex, gradientMap: map, side: side === "double" ? DoubleSide : undefined });
      toons.set(k, m);
    }
    return m;
  };
  return {
    gradient,
    softGradient,
    toon: (hex, side) => make(hex, side, gradient, "t"),
    skin: (hex, side) => make(hex, side, softGradient, "s"),
    flat(hex, opacity = 1) {
      const k = `${key(hex)}|${opacity}`;
      let m = flats.get(k);
      if (!m) {
        m = new MeshBasicMaterial({ color: hex, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 });
        flats.set(k, m);
      }
      return m;
    },
  };
}

/** Same hue, scaled lightness (linear space). */
export function shade(hex: string, k: number): Color {
  return new Color(hex).multiplyScalar(k);
}
export function mix(a: string, b: string, t: number): Color {
  return new Color(a).lerp(new Color(b), t);
}

// ---------------------------------------------------------------------------------------------
// Geometry helpers

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Head shape: a sphere, a little taller on top, the jaw tapered toward a soft chin. */
const HEAD_TOP = 1.05;
const HEAD_DEPTH = 0.94;
const jawTaper = (y: number) => (y < 0 ? 1 - 0.2 * y * y - 0.06 * smoothstep(-0.2, -1, y) : 1);

function headGeometry(): BufferGeometry {
  const g = new SphereGeometry(1, 48, 36);
  const p = g.attributes.position as BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const f = jawTaper(y);
    p.setXYZ(i, x * f, y * (y > 0 ? HEAD_TOP : 1), z * f * HEAD_DEPTH);
  }
  g.computeVertexNormals();
  return g;
}

/** z of the front of the head at (x, y), in head space. */
function faceZ(x: number, y: number): number {
  const yy = y > 0 ? y / HEAD_TOP : y;
  const f = jawTaper(yy);
  const x0 = x / f;
  return Math.sqrt(Math.max(0, 1 - x0 * x0 - yy * yy)) * f * HEAD_DEPTH;
}

function faceNormal(x: number, y: number): Vector3 {
  const e = 0.01;
  const zx = (faceZ(x + e, y) - faceZ(x - e, y)) / (2 * e);
  const zy = (faceZ(x, y + e) - faceZ(x, y - e)) / (2 * e);
  return new Vector3(-zx, -zy, 1).normalize();
}

const Z = new Vector3(0, 0, 1);
/** Place an object on the face surface at (x, y), facing out along a softened normal. */
function onFace(obj: Object3D, x: number, y: number, lift: number, soften = 0.35) {
  const n = faceNormal(x, y).lerp(Z, soften).normalize();
  obj.position.set(x, y, faceZ(x, y)).addScaledVector(n, lift);
  obj.quaternion.copy(new Quaternion().setFromUnitVectors(Z, n));
}

/** A patch of a sphere with a top/bottom edge that can vary across the patch (hair caps, fringe). */
function spherePatch(r: number, phi0: number, phiLen: number, thetaTop: (u: number) => number, thetaBottom: (u: number) => number, segU = 48, segV = 12): BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segU; i++) {
    const u = i / segU;
    const phi = phi0 + phiLen * u;
    const tt = thetaTop(u);
    const tb = thetaBottom(u);
    for (let j = 0; j <= segV; j++) {
      const th = tt + (tb - tt) * (j / segV);
      pos.push(-r * Math.cos(phi) * Math.sin(th), r * Math.cos(th), r * Math.sin(phi) * Math.sin(th));
    }
  }
  for (let i = 0; i < segU; i++) {
    for (let j = 0; j < segV; j++) {
      const a = i * (segV + 1) + j;
      const b = (i + 1) * (segV + 1) + j;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function mesh(geometry: BufferGeometry, material: Material, name?: string): Mesh {
  const m = new Mesh(geometry, material);
  if (name) m.name = name;
  return m;
}

// ---------------------------------------------------------------------------------------------
// Torso profile (radius by height), shared by the lathe and by the lapels that sit on it.

const TORSO_PROFILE: [number, number][] = [
  [0.3, 0.42],
  [0.62, 0.32],
  [0.98, 0.17],
  [1.18, 0.0],
  [1.26, -0.3],
  [1.21, -0.8],
  [1.1, -1.5],
  [1.03, -2.3],
  [1.05, -3.4],
];
const TORSO_DEPTH = 0.62;

function torsoRadius(y: number): number {
  const p = TORSO_PROFILE;
  if (y >= p[0][1]) return p[0][0];
  for (let i = 0; i < p.length - 1; i++) {
    const [r0, y0] = p[i];
    const [r1, y1] = p[i + 1];
    if (y <= y0 && y >= y1) return r0 + ((r1 - r0) * (y0 - y)) / (y0 - y1);
  }
  return p[p.length - 1][0];
}

/** Bend a flat shape (in the xy plane) onto the front of the torso. */
function conformToTorso(g: BufferGeometry, lift: number) {
  const p = g.attributes.position as BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const r = torsoRadius(y);
    p.setZ(i, TORSO_DEPTH * Math.sqrt(Math.max(0, r * r - x * x)) + lift);
  }
  g.computeVertexNormals();
}

function shapeFrom(points: [number, number][]): Shape {
  return new Shape(points.map(([x, y]) => new Vector2(x, y)));
}

// ---------------------------------------------------------------------------------------------
// Mouth: one strip mesh updated in place (no per-frame allocation).

const MOUTH_COLS = 18;

class MouthStrip {
  readonly geometry = new BufferGeometry();
  private readonly pos = new Float32Array((MOUTH_COLS + 1) * 2 * 3);
  constructor(private readonly curve: number) {
    const idx: number[] = [];
    for (let i = 0; i < MOUTH_COLS; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
    this.geometry.setAttribute("position", new BufferAttribute(this.pos, 3));
    this.geometry.setIndex(idx);
  }
  /** top/bottom give y for t in [-1, 1]; x = t * halfWidth. Vertices bend back with the face. */
  set(halfWidth: number, top: (t: number) => number, bottom: (t: number) => number, z = 0) {
    for (let i = 0; i <= MOUTH_COLS; i++) {
      const t = -1 + (2 * i) / MOUTH_COLS;
      const x = t * halfWidth;
      const back = -x * x * this.curve + z;
      this.pos.set([x, top(t), back, x, bottom(t), back], i * 6);
    }
    (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    this.geometry.computeBoundingSphere();
  }
}

// ---------------------------------------------------------------------------------------------
// The rig

export interface EyeRig {
  side: 1 | -1;
  iris: Group;
  upperLid: Group;
  lowerLid: Group;
  baseYaw: number;
}

export interface ArmRig {
  side: 1 | -1;
  shoulder: Group;
  elbow: Group;
  wrist: Group;
  baseY: number;
}

export interface Rig {
  root: Group;
  spine: Group;
  chest: Group;
  headPivot: Group;
  headBaseY: number;
  eyes: EyeRig[];
  brows: { mesh: Mesh; side: 1 | -1; base: Vector3; baseQ: Quaternion }[];
  mouth: { group: Group; lips: MouthStrip; tongue: MouthStrip; tongueMesh: Mesh; last: { open: number; smile: number } };
  arms: { R: ArmRig; L: ArmRig };
}

const LID_OPEN = -0.72;
const LOWER_OPEN = 1.02;
const LOWER_SQUINT = 0.5;

function buildEye(side: 1 | -1, cfg: AvatarConfig, pal: Palette): { group: Group; rig: EyeRig } {
  const group = new Group();
  const scale = new Group();
  scale.scale.set(0.19, 0.228, 0.1);
  group.add(scale);

  scale.add(mesh(new SphereGeometry(1, 24, 16), pal.flat("#f8f2ea"), "sclera"));

  const iris = new Group();
  const baseYaw = -side * 0.14; // converge a little so she looks at the camera, not past it
  iris.rotation.y = baseYaw;
  const irisMesh = mesh(new SphereGeometry(1, 24, 16), pal.toon(cfg.eyes));
  irisMesh.scale.set(0.68, 0.74, 0.35);
  irisMesh.position.z = 0.69;
  const pupil = mesh(new SphereGeometry(1, 16, 12), pal.flat(shade(cfg.eyes, 0.25)));
  pupil.scale.set(0.36, 0.4, 0.2);
  pupil.position.z = 0.86;
  const glint = mesh(new SphereGeometry(1, 12, 8), pal.flat("#ffffff"));
  glint.scale.set(0.16, 0.16, 0.06);
  glint.position.set(-0.22, 0.26, 0.97);
  const glint2 = mesh(new SphereGeometry(1, 10, 6), pal.flat("#ffffff"));
  glint2.scale.set(0.08, 0.08, 0.04);
  glint2.position.set(0.22, -0.24, 0.97);
  iris.add(irisMesh, pupil, glint, glint2);
  scale.add(iris);

  // Upper lid: a skin dome that rotates down over the eye; its rim carries the lash line.
  const upperLid = new Group();
  upperLid.rotation.x = LID_OPEN;
  const skin = pal.skin(cfg.skin, "double");
  upperLid.add(mesh(new SphereGeometry(1.18, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2), skin, "upperLid"));
  const lash = mesh(new TorusGeometry(1.18, 0.11, 6, 28, Math.PI), pal.flat("#2b1d18"), "lash");
  lash.rotation.x = Math.PI / 2;
  upperLid.add(lash);
  // A small flick at the outer corner.
  const flick = mesh(new SphereGeometry(1, 10, 6), pal.flat("#2b1d18"));
  flick.scale.set(0.2, 0.09, 0.09);
  flick.position.set(side * 1.12, 0, 0.18);
  flick.rotation.z = side * 0.5;
  upperLid.add(flick);
  scale.add(upperLid);

  const lowerLid = new Group();
  lowerLid.rotation.x = LOWER_OPEN;
  lowerLid.add(mesh(new SphereGeometry(1.12, 28, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), skin, "lowerLid"));
  scale.add(lowerLid);

  return { group, rig: { side, iris, upperLid, lowerLid, baseYaw } };
}

/** A hair curtain around the head: a profile (radius, height) swept over phi, longer at the front. */
function curtainGeometry(profile: [number, number][], phi0: number, phiLen: number, lengthAt: (u: number) => number, segU = 56): BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = profile.length;
  for (let i = 0; i <= segU; i++) {
    const u = i / segU;
    const phi = phi0 + phiLen * u;
    const k = lengthAt(u);
    for (let j = 0; j < n; j++) {
      const [r, y] = profile[j];
      const yy = y < 0 ? y * k : y;
      pos.push(Math.sin(phi) * r, yy, Math.cos(phi) * r);
    }
  }
  for (let i = 0; i < segU; i++) {
    for (let j = 0; j < n - 1; j++) {
      const a = i * n + j;
      const b = (i + 1) * n + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function buildHair(cfg: AvatarConfig, pal: Palette): Group {
  const hair = new Group();
  const mat = pal.toon(cfg.hair, "double");
  const PI = Math.PI;

  // Cap: a little volume on top; hairline high at the front, down to the nape at the back.
  const cap = mesh(
    spherePatch(1.09, 0, PI * 2, () => 0, (u) => PI * (0.5 - 0.2 * Math.sin(u * PI * 2)), 64, 14),
    mat,
    "hairCap",
  );
  cap.scale.set(1.03, 1.09, 1.02);
  hair.add(cap);

  // Side-swept fringe, parted on the viewer's right (u ~ 0.74): the left side sweeps low over the
  // temple, the part shows a little forehead, the short side falls back toward the ear.
  const PART = 0.74;
  const fringe = mesh(
    spherePatch(
      1.13,
      PI / 2 - 1.12,
      2.24,
      () => 0.04 * PI,
      (u) => {
        let th: number;
        if (u < PART) th = PI * (0.47 - 0.19 * smoothstep(0, 1, u / PART) ** 0.8);
        else th = PI * (0.25 + 0.17 * smoothstep(PART, 1, u));
        // The part itself: a narrow lift of the edge.
        th -= 0.035 * PI * Math.exp(-(((u - PART) / 0.06) ** 2));
        // Soft clumps on the long side.
        if (u < PART) th += 0.022 * PI * Math.max(0, Math.cos(u * PI * 2 * 3.4)) ** 2;
        return th;
      },
      64,
      14,
    ),
    mat,
    "fringe",
  );
  fringe.scale.set(1.02, 1.08, 1.0);
  hair.add(fringe);

  // A soft shine across the crown: one lighter arc, the illustrated-hair cue.
  const shine = mesh(spherePatch(1.15, PI / 2 - 0.55, 0.9, (u) => PI * (0.16 + 0.04 * Math.sin(u * PI)), (u) => PI * (0.16 + 0.065 * Math.sin(u * PI)), 24, 2), pal.flat(mix(cfg.hair, "#ffd9b8", 0.3), 0.32), "shine");
  shine.scale.set(1.02, 1.08, 1.0);
  shine.rotation.z = -0.12;
  hair.add(shine);

  if (cfg.hairStyle === "bob") {
    // A-line bob: longer toward the face, curling in at the ends.
    const curtain = mesh(
      curtainGeometry(
        [
          [1.07, 0.34],
          [1.14, 0.08],
          [1.17, -0.22],
          [1.15, -0.5],
          [1.09, -0.72],
          [1.0, -0.84],
          [0.9, -0.87],
        ],
        1.0,
        PI * 2 - 2.0,
        (u) => 0.86 + 0.2 * Math.abs(Math.cos(u * PI)),
      ),
      mat,
      "bob",
    );
    curtain.position.z = -0.04;
    hair.add(curtain);
  } else {
    // Tidy back: a short nape piece so the head is not bald from below.
    const nape = mesh(spherePatch(1.08, PI, PI, () => 0.4 * PI, () => 0.78 * PI, 24, 6), mat);
    hair.add(nape);
    if (cfg.hairStyle === "bun") {
      // High enough to show above the crown from the front.
      const bun = mesh(new SphereGeometry(0.4, 24, 16), mat, "bun");
      bun.position.set(0, 1.0, -0.62);
      hair.add(bun);
    } else {
      // A low side ponytail, gathered behind the ear and resting forward over the shoulder.
      const tie = mesh(new SphereGeometry(0.3, 20, 14), mat);
      tie.position.set(-0.7, -0.45, -0.45);
      const tail = mesh(new CapsuleGeometry(0.24, 0.9, 6, 14), mat, "ponytail");
      tail.position.set(-0.86, -1.15, 0.05);
      tail.rotation.set(0.45, 0, 0.18);
      hair.add(tie, tail);
    }
  }
  return hair;
}

function buildArm(side: 1 | -1, cfg: AvatarConfig, pal: Palette): ArmRig {
  const sleeve = pal.toon(shade(mix(cfg.outfit.blazer, cfg.outfit.lapel, 0.2).getStyle(), 0.9));
  const skin = pal.skin(mix(cfg.skin, "#e3a98a", 0.12));
  const shoulder = new Group();
  const baseY = -0.28;
  shoulder.position.set(side * 1.12, baseY, 0);
  shoulder.rotation.order = "YXZ";

  const cap = mesh(new SphereGeometry(0.33, 24, 16), sleeve);
  cap.scale.set(0.95, 0.85, 0.9);
  cap.position.y = -0.04;
  shoulder.add(cap);
  const upper = mesh(new CapsuleGeometry(0.31, 1.05, 8, 18), sleeve);
  upper.position.y = -0.66;
  shoulder.add(upper);

  const elbow = new Group();
  elbow.position.y = -1.3;
  shoulder.add(elbow);
  const fore = mesh(new CapsuleGeometry(0.27, 0.95, 8, 18), sleeve);
  fore.position.y = -0.55;
  elbow.add(fore);
  const cuff = mesh(new CylinderGeometry(0.2, 0.2, 0.12, 18, 1, true), pal.toon(cfg.outfit.blouse, "double"));
  cuff.position.y = -1.1;
  elbow.add(cuff);

  const wrist = new Group();
  wrist.position.y = -1.18;
  wrist.rotation.order = "YXZ";
  elbow.add(wrist);
  // A soft mitten hand: palm, joined fingers and a thumb. Palm faces the body at rest.
  const palm = mesh(new SphereGeometry(1, 20, 14), skin);
  palm.scale.set(0.11, 0.18, 0.17);
  palm.position.y = -0.16;
  const fingers = mesh(new SphereGeometry(1, 20, 14), skin);
  fingers.scale.set(0.09, 0.18, 0.155);
  fingers.position.set(0, -0.33, 0.0);
  const thumb = mesh(new CapsuleGeometry(0.06, 0.16, 4, 10), skin);
  thumb.position.set(-side * 0.02, -0.2, 0.2);
  thumb.rotation.x = 0.8;
  wrist.add(palm, fingers, thumb);

  return { side, shoulder, elbow, wrist, baseY };
}

export function buildCharacter(cfg: AvatarConfig, pal: Palette): Rig {
  const root = new Group();
  // The spine pivots near the waist so a lean moves the shoulders, not the hips.
  const spine = new Group();
  spine.position.y = -2.6;
  root.add(spine);
  const chest = new Group();
  chest.position.y = 2.6;
  spine.add(chest);

  // Torso: blazer.
  const torso = mesh(new LatheGeometry(TORSO_PROFILE.map(([r, y]) => new Vector2(r, y)), 48), pal.toon(mix(cfg.outfit.blazer, cfg.outfit.lapel, 0.28)), "torso");
  torso.scale.z = TORSO_DEPTH;
  chest.add(torso);

  // Blouse in the V, lapels over it, the coral pocket square, one button.
  const blouse = new ShapeGeometry(shapeFrom([[-0.36, 0.36], [0.36, 0.36], [0.02, -1.28], [-0.02, -1.28]]), 1);
  conformToTorso(blouse, 0.012);
  chest.add(mesh(blouse, pal.toon(cfg.outfit.blouse), "blouse"));
  for (const s of [-1, 1] as const) {
    const pts: [number, number][] = [
      [0.38, 0.34],
      [0.7, 0.26],
      [0.76, -0.38],
      [0.56, -0.44],
      [0.32, -0.98],
      [0.04, -1.32],
    ];
    const g = new ShapeGeometry(shapeFrom(pts.map(([x, y]) => [s * x, y])), 1);
    conformToTorso(g, 0.045);
    chest.add(mesh(g, pal.toon(cfg.outfit.lapel), "lapel"));
  }
  const welt = new ShapeGeometry(shapeFrom([[0.46, -0.86], [0.86, -0.82], [0.86, -0.87], [0.46, -0.91]]), 1);
  conformToTorso(welt, 0.03);
  chest.add(mesh(welt, pal.toon(shade(cfg.outfit.blazer, 0.6))));
  const square = new ShapeGeometry(shapeFrom([[0.5, -0.86], [0.56, -0.7], [0.64, -0.8], [0.72, -0.66], [0.8, -0.84]]), 1);
  conformToTorso(square, 0.04);
  chest.add(mesh(square, pal.toon(cfg.outfit.accent), "accent"));
  const button = mesh(new SphereGeometry(0.06, 12, 8), pal.toon(shade(cfg.outfit.blazer, 0.5)));
  button.position.set(0, -1.52, TORSO_DEPTH * torsoRadius(-1.52) + 0.02);
  chest.add(button);

  // Neck: a touch darker than the face, which reads as the soft shadow under the chin.
  const neck = mesh(new CylinderGeometry(0.31, 0.35, 0.8, 24, 1, true), pal.skin(shade(cfg.skin, 0.86)), "neck");
  neck.position.set(0, 0.44, 0.02);
  chest.add(neck);

  // Head.
  const headPivot = new Group();
  const headBaseY = 0.64;
  headPivot.position.set(0, headBaseY, 0.05);
  headPivot.rotation.order = "YXZ";
  chest.add(headPivot);
  const head = new Group();
  head.position.set(0, 0.88, 0.04);
  headPivot.add(head);

  head.add(mesh(headGeometry(), pal.skin(cfg.skin), "head"));
  for (const s of [-1, 1] as const) {
    const ear = mesh(new SphereGeometry(1, 16, 12), pal.skin(cfg.skin));
    ear.scale.set(0.09, 0.19, 0.13);
    ear.position.set(s * 0.95, -0.12, -0.05);
    head.add(ear);
  }
  head.add(buildHair(cfg, pal));

  // Nose: a small soft bump.
  const nose = mesh(new SphereGeometry(1, 16, 12), pal.skin(shade(cfg.skin, 0.95)));
  nose.scale.set(0.055, 0.05, 0.05);
  onFace(nose, 0, -0.31, -0.012, 1);
  head.add(nose);
  const noseShade = mesh(new CircleGeometry(1, 16, 0, Math.PI), pal.flat(shade(cfg.skin, 0.7), 0.45));
  noseShade.scale.set(0.05, 0.02, 1);
  noseShade.rotation.z = Math.PI;
  onFace(noseShade, 0.012, -0.345, 0.012, 0.6);
  head.add(noseShade);

  // Cheeks: a faint coral blush.
  for (const s of [-1, 1] as const) {
    const blush = mesh(new CircleGeometry(1, 24), pal.flat(cfg.outfit.accent, 0.2));
    blush.scale.set(0.14, 0.08, 1);
    onFace(blush, s * 0.54, -0.36, 0.012, 0);
    head.add(blush);
  }

  const eyes: EyeRig[] = [];
  for (const s of [-1, 1] as const) {
    const { group, rig } = buildEye(s, cfg, pal);
    onFace(group, s * 0.355, -0.09, -0.035, 0.55);
    head.add(group);
    eyes.push(rig);
  }

  const brows: Rig["brows"] = [];
  for (const s of [-1, 1] as const) {
    const g = new CapsuleGeometry(0.026, 0.2, 4, 8);
    g.rotateZ(Math.PI / 2);
    const p = g.attributes.position as BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) - 1.4 * p.getX(i) ** 2); // soft arch
    g.computeVertexNormals();
    const brow = mesh(g, pal.flat(shade(cfg.hair, 0.85)), "brow");
    brow.scale.z = 0.4;
    onFace(brow, s * 0.36, 0.24, 0.01, 0.3);
    brow.rotateZ(-s * 0.08); // outer end slightly lower: a friendly arch, never the worried slant
    head.add(brow);
    brows.push({ mesh: brow, side: s, base: brow.position.clone(), baseQ: brow.quaternion.clone() });
  }

  // Mouth.
  const mouthGroup = new Group();
  onFace(mouthGroup, 0, -0.52, 0.016, 0.6);
  const lips = new MouthStrip(0.5);
  const tongue = new MouthStrip(0.5);
  const mouthColor = shade(cfg.lips, 0.42);
  const lipsMesh = mesh(lips.geometry, pal.flat(mouthColor), "mouth");
  const tongueMesh = mesh(tongue.geometry, pal.flat(mix(cfg.lips, "#f2a69a", 0.45)), "tongue");
  tongueMesh.renderOrder = 1;
  mouthGroup.add(lipsMesh, tongueMesh);
  head.add(mouthGroup);

  const R = buildArm(1, cfg, pal);
  const L = buildArm(-1, cfg, pal);
  chest.add(R.shoulder, L.shoulder);

  const rig: Rig = {
    root,
    spine,
    chest,
    headPivot,
    headBaseY,
    eyes,
    brows,
    mouth: { group: mouthGroup, lips, tongue, tongueMesh, last: { open: -1, smile: -1 } },
    arms: { R, L },
  };
  setMouth(rig, 0, 0.35);
  return rig;
}

// ---------------------------------------------------------------------------------------------
// Applying a pose

export function setMouth(rig: Rig, open: number, smile: number) {
  const o = Math.min(1, Math.max(0, open));
  const s = Math.min(1, Math.max(0, smile));
  const last = rig.mouth.last;
  if (Math.abs(last.open - o) < 0.003 && Math.abs(last.smile - s) < 0.006) return;
  last.open = o;
  last.smile = s;
  const w = 0.145 + 0.04 * s - 0.04 * o;
  const curve = (t: number) => s * (0.075 - 0.035 * o) * t * t; // corners up with the smile
  // Closed: a soft line that keeps its weight almost to the corners. Open: a rounded "ah".
  const up = (t: number) => curve(t) + 0.006 * Math.pow(Math.max(0, 1 - t * t), 0.3) + o * 0.03 * Math.pow(Math.max(0, 1 - t * t), 0.9);
  const depth = o * 0.13;
  const down = (t: number) => curve(t) - 0.008 * Math.pow(Math.max(0, 1 - t * t), 0.3) - depth * Math.pow(Math.max(0, 1 - t * t), 0.55);
  rig.mouth.lips.set(w, up, down);
  const show = o > 0.18;
  rig.mouth.tongueMesh.visible = show;
  if (show) {
    const k = 0.72;
    rig.mouth.tongue.set(
      w * k,
      (t) => down(t * k) + depth * 0.42 * Math.sqrt(Math.max(0, 1 - t * t)),
      (t) => down(t * k) + 0.002,
      0.001,
    );
  }
}

function applyArm(arm: ArmRig, p: ArmPose, breathLift: number) {
  const s = arm.side;
  arm.shoulder.position.y = arm.baseY + breathLift;
  arm.shoulder.rotation.set(p.pitch, -s * p.yaw, s * p.roll);
  arm.elbow.rotation.set(-p.elbow, 0, 0);
  arm.wrist.rotation.set(-p.wristPitch, s * p.wristRoll, 0);
}

export interface FrameExtras {
  /** 0..1 eyelid closure from the blink scheduler */
  blink: number;
  /** 0..1 mouth openness */
  mouth: number;
  /** breathing phase in radians */
  breathPhase: number;
  /** small gaze offset from saccades */
  saccade: { x: number; y: number };
}

export function applyPose(rig: Rig, pose: Pose, x: FrameExtras) {
  const breath = Math.sin(x.breathPhase) * pose.breathDepth;
  rig.spine.rotation.x = pose.lean;
  rig.chest.scale.set(1 + 0.004 * breath, 1 + 0.006 * breath, 1 + 0.008 * breath);
  rig.headPivot.position.y = rig.headBaseY + 0.012 * breath;
  rig.headPivot.rotation.set(pose.headPitch, pose.headYaw, pose.headRoll);

  const gx = Math.max(-1, Math.min(1, pose.gazeX + x.saccade.x));
  const gy = Math.max(-1, Math.min(1, pose.gazeY + x.saccade.y));
  const squint = Math.min(0.4, Math.max(0, pose.eyeSquint));
  const lower = LOWER_OPEN + (LOWER_SQUINT - LOWER_OPEN) * (squint / 0.4);
  // Looking up lifts the upper lid a touch; looking down lowers it (keeps the eyes alive).
  const open = LID_OPEN - gy * 0.12;
  const closed = lower + 0.06;
  for (const eye of rig.eyes) {
    eye.iris.rotation.set(-gy * 0.32, eye.baseYaw + gx * 0.42, 0);
    eye.upperLid.rotation.x = open + (closed - open) * Math.min(1, Math.max(0, x.blink));
    eye.lowerLid.rotation.x = lower;
  }

  const raise = Math.min(1, Math.max(0, pose.browRaise));
  const asym = Math.min(1, Math.max(0, pose.browAsym));
  for (const b of rig.brows) {
    const extra = b.side === 1 ? asym * 0.075 : 0;
    b.mesh.position.copy(b.base);
    b.mesh.position.y += raise * 0.11 + extra;
    // The lifted brow tips up at its outer end (interested), never at the inner end (worried).
    b.mesh.quaternion.copy(b.baseQ);
    if (b.side === 1) b.mesh.rotateZ(asym * 0.18);
  }

  setMouth(rig, x.mouth, pose.smile);
  const lift = 0.02 * breath;
  applyArm(rig.arms.R, pose.armR, lift);
  applyArm(rig.arms.L, pose.armL, lift);
}

/** Dispose every geometry and material under `root`. */
export function disposeTree(root: Object3D) {
  const mats = new Set<Material>();
  root.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh) {
      m.geometry?.dispose();
      const mm = m.material;
      (Array.isArray(mm) ? mm : [mm]).forEach((x) => x && mats.add(x));
    }
  });
  mats.forEach((m) => m.dispose());
}
