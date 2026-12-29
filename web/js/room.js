// The chill room: a cozy room around a record player, built from code on Babylon.js (no model files).
// Coordinates follow a right-handed system (y up, the wall behind at -z), the same numbers as the old three.js room.
import * as B from '../vendor/babylon/babylon.js';

const { Engine, Scene, TargetCamera, Vector3, Quaternion, Matrix, Color3, Color4, DirectionalLight, HemisphericLight, SpotLight, PointLight,
  ShadowGenerator, TransformNode, Mesh, VertexData, SubMesh, PBRMaterial, ShaderMaterial, MultiMaterial, Effect, Texture,
  DynamicTexture, RawCubeTexture, CubeMapToSphericalPolynomialTools, ToHalfFloat, DefaultRenderingPipeline, PostProcess,
  PassPostProcess, ImageProcessingConfiguration, Constants } = B;

const TAU = Math.PI * 2;
const clamp01 = (k) => Math.min(1, Math.max(0, k));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (k) => k * k * (3 - 2 * k);
const sine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(k));
const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const hexStr = (h) => (typeof h === 'string' ? h : '#' + h.toString(16).padStart(6, '0'));
// sRGB colour (hex) → linear Color3, what the PBR shaders expect
const lin = (h) => Color3.FromHexString(hexStr(h).slice(0, 7)).toLinearSpace();
const srgb = (c) => c.toGammaSpace().toHexString();
// gives the main thread back between the build steps, so the page stays responsive while the room is put together
const yieldNow = () => (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((r) => setTimeout(r, 0)));
// canvas text: the app's Inter (registered as "Streyn Inter" in look.css), plain "Inter" where that exists (website)
const SANS = '"Streyn Inter", "Inter", sans-serif';
// rounded rectangle path; CanvasRenderingContext2D.roundRect is missing in older WebViews (WebKitGTK < 2.40, Chrome < 99)
function rrect(g, x, y, w, h, r) {
  if (g.roundRect) return g.roundRect(x, y, w, h, r);
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
// test switches in the address, namespaced so they never collide with the app's own (?q= is the app's search):
// ?room-q=0|1|2 quality tier, ?room-mood=day|evening|night, ?room-tt=<s> fixed time, ?room-shot=<move>, ?room-tr=<n> (&room-trp=, &room-from=) a transition
const roomParam = (k) => new URLSearchParams(location.search).get('room-' + k);

// three.js style Euler angles (default order XYZ) → quaternion, so every rotation reads like before
function E(x = 0, y = 0, z = 0, order = 'XYZ') {
  const c1 = Math.cos(x / 2), c2 = Math.cos(y / 2), c3 = Math.cos(z / 2), s1 = Math.sin(x / 2), s2 = Math.sin(y / 2), s3 = Math.sin(z / 2);
  if (order === 'YXZ') return new Quaternion(s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3);
  return new Quaternion(s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3);
}

// ── geometry: three.js conventions (counter-clockwise front faces, outward normals), as VertexData with material groups
// Babylon draws clockwise triangles as front faces, also in a right-handed scene: the winding is turned here
function vd(pos, nrm, uv, idx, groups, flip = true) {
  if (flip) { idx = idx.slice(); for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } }
  const d = new VertexData(); d.positions = pos; d.normals = nrm; d.uvs = uv; d.indices = idx; d.groups = groups; d.ccw = idx; return d;
}
function withNormals(pos, uv, idx, groups) {
  const n = []; VertexData.ComputeNormals(pos, idx, n, { useRightHandedSystem: true }); return vd(pos, n, uv, idx, groups);
}
// box with rounded edges and corners (radius r, k steps per bevel); faces +x -x +y -y +z -z as groups 0..5
function rbox(w, h, d, k = 3, r = 0) {
  const hx = w / 2, hy = h / 2, hz = d / 2; r = Math.min(r, hx, hy, hz);
  const ticks = (half) => {
    if (r <= 0) return [-half, half];
    const t = []; const n = Math.max(1, k);
    for (let i = 0; i <= n; i++) t.push(-half + r - r * Math.cos((i / n) * Math.PI / 2));
    for (let i = n; i >= 0; i--) t.push(half - r + r * Math.cos((i / n) * Math.PI / 2));
    return t.filter((v, i, a) => i === 0 || Math.abs(v - a[i - 1]) > 1e-6);
  };
  const H = [hx, hy, hz], T = [ticks(hx), ticks(hy), ticks(hz)];
  // [normal axis, sign, u axis, u sign, v axis, v sign]
  const F = [[0, 1, 2, -1, 1, 1], [0, -1, 2, 1, 1, 1], [1, 1, 0, 1, 2, -1], [1, -1, 0, 1, 2, 1], [2, 1, 0, 1, 1, 1], [2, -1, 0, -1, 1, 1]];
  const pos = [], nrm = [], uv = [], idx = [], groups = [];
  const inner = [hx - r, hy - r, hz - r];
  for (const [na, ns, ua, us, va, vs] of F) {
    const start = idx.length, base = pos.length / 3, tu = T[ua], tv = T[va];
    for (let j = 0; j < tv.length; j++) for (let i = 0; i < tu.length; i++) {
      const p = [0, 0, 0]; p[na] = H[na] * ns; p[ua] = tu[i] * us; p[va] = tv[j] * vs;
      const c = p.map((v, a) => Math.max(-inner[a], Math.min(inner[a], v)));
      let nx = p[0] - c[0], ny = p[1] - c[1], nz = p[2] - c[2]; const l = Math.hypot(nx, ny, nz);
      if (r > 0 && l > 1e-9) { nx /= l; ny /= l; nz /= l; pos.push(c[0] + nx * r, c[1] + ny * r, c[2] + nz * r); nrm.push(nx, ny, nz); }
      else { const n = [0, 0, 0]; n[na] = ns; pos.push(...p); nrm.push(...n); }
      uv.push((tu[i] + H[ua]) / (2 * H[ua]), (tv[j] + H[va]) / (2 * H[va]));
    }
    const nu = tu.length;
    for (let j = 0; j < tv.length - 1; j++) for (let i = 0; i < nu - 1; i++) {
      const a = base + j * nu + i, b = a + 1, c = a + nu, e = c + 1;
      idx.push(a, b, e, a, e, c);
    }
    groups.push({ start, count: idx.length - start, mi: groups.length });
  }
  return vd(pos, nrm, uv, idx, groups);
}
const box = (w, h, d) => rbox(w, h, d, 1, 0);
// cylinder / cone along y, groups: side 0, top 1, bottom 2 (three.js order)
function cyl(rt, rb, h, seg = 24, open = false, arc = TAU, a0 = 0) {
  const pos = [], nrm = [], uv = [], idx = [], groups = [], hh = h / 2, slope = (rb - rt) / h;
  for (let y = 0; y <= 1; y++) for (let i = 0; i <= seg; i++) {
    const t = a0 + (i / seg) * arc, s = Math.sin(t), c = Math.cos(t), r = y ? rt : rb;
    pos.push(r * s, y ? hh : -hh, r * c);
    const l = Math.hypot(1, slope); nrm.push(s / l, slope / l, c / l); uv.push(i / seg, y);
  }
  for (let i = 0; i < seg; i++) { const a = i, b = i + 1, c = seg + 1 + i, d = c + 1; idx.push(a, b, d, a, d, c); }
  groups.push({ start: 0, count: idx.length, mi: 0 });
  if (!open) for (const top of [1, 0]) {
    const r = top ? rt : rb; if (r <= 0) continue;
    const start = idx.length, base = pos.length / 3, y = top ? hh : -hh, sg = top ? 1 : -1;
    pos.push(0, y, 0); nrm.push(0, sg, 0); uv.push(0.5, 0.5);
    for (let i = 0; i <= seg; i++) { const t = a0 + (i / seg) * arc, s = Math.sin(t), c = Math.cos(t); pos.push(r * s, y, r * c); nrm.push(0, sg, 0); uv.push(s * 0.5 + 0.5, c * 0.5 * sg + 0.5); }
    for (let i = 0; i < seg; i++) top ? idx.push(base, base + 1 + i, base + 2 + i) : idx.push(base, base + 2 + i, base + 1 + i);
    groups.push({ start, count: idx.length - start, mi: top ? 1 : 2 });
  }
  return vd(pos, nrm, uv, idx, groups);
}
// lathe: profile [radius, y] turned around y
function lathe(pts, seg = 32) {
  const pos = [], uv = [], idx = [], n = pts.length;
  for (let i = 0; i <= seg; i++) {
    const t = (i / seg) * TAU, s = Math.sin(t), c = Math.cos(t);
    for (let j = 0; j < n; j++) { pos.push(pts[j][0] * s, pts[j][1], pts[j][0] * c); uv.push(i / seg, j / (n - 1)); }
  }
  for (let i = 0; i < seg; i++) for (let j = 0; j < n - 1; j++) {
    const a = i * n + j, b = a + n, c = b + 1, d = a + 1; idx.push(a, b, d, c, d, b);
  }
  // the seam shares its normals with the start, so turned parts stay smooth all around
  const d = withNormals(pos, uv, idx);
  for (let j = 0; j < n; j++) { const a = j * 3, b = (seg * n + j) * 3; for (let q = 0; q < 3; q++) { const m = (d.normals[a + q] + d.normals[b + q]) / 2; d.normals[a + q] = d.normals[b + q] = m; } }
  return d;
}
// plane in xy facing +z, with an optional displacement fn(x, y) → [x, y, z]
function plane(w, h, nx = 1, ny = 1, fn = null) {
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = (i / nx - 0.5) * w, y = (j / ny - 0.5) * h; pos.push(...(fn ? fn(x, y) : [x, y, 0])); uv.push(i / nx, j / ny);
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1; idx.push(a, b, d, a, d, c); }
  return fn ? withNormals(pos, uv, idx) : vd(pos, Array.from({ length: pos.length }, (_, i) => (i % 3 === 2 ? 1 : 0)), uv, idx);
}
function circle(r, seg = 32, fn = null) {
  const pos = [0, 0, 0], uv = [0.5, 0.5], idx = [];
  for (let i = 0; i <= seg; i++) { const t = (i / seg) * TAU, x = Math.cos(t) * r, y = Math.sin(t) * r; pos.push(x, y, 0); uv.push(x / r / 2 + 0.5, y / r / 2 + 0.5); }
  for (let i = 1; i <= seg; i++) idx.push(0, i, i + 1);
  if (fn) for (let i = 0; i < pos.length; i += 3) { const p = fn(pos[i], pos[i + 1]); pos[i] = p[0]; pos[i + 1] = p[1]; pos[i + 2] = p[2]; }
  return fn ? withNormals(pos, uv, idx) : vd(pos, Array.from({ length: pos.length }, (_, i) => (i % 3 === 2 ? 1 : 0)), uv, idx);
}
function ring(r0, r1, seg = 32) {
  const pos = [], uv = [], idx = [], nrm = [];
  for (let i = 0; i <= seg; i++) for (const r of [r0, r1]) { const t = (i / seg) * TAU; pos.push(Math.cos(t) * r, Math.sin(t) * r, 0); nrm.push(0, 0, 1); uv.push(i / seg, r === r1 ? 1 : 0); }
  for (let i = 0; i < seg; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, d, a, d, b); }
  return vd(pos, nrm, uv, idx);
}
function sphere(r, ws = 24, hs = 16, t0 = 0, tl = Math.PI, fn = null) {
  const pos = [], uv = [], idx = [], nrm = [];
  for (let j = 0; j <= hs; j++) for (let i = 0; i <= ws; i++) {
    const u = i / ws, v = j / hs, th = t0 + v * tl, ph = u * TAU;
    const x = -Math.cos(ph) * Math.sin(th), y = Math.cos(th), z = Math.sin(ph) * Math.sin(th);
    pos.push(x * r, y * r, z * r); nrm.push(x, y, z); uv.push(u, 1 - v);
  }
  for (let j = 0; j < hs; j++) for (let i = 0; i < ws; i++) { const a = j * (ws + 1) + i, b = a + 1, c = a + ws + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
  if (fn) { for (let i = 0; i < pos.length; i += 3) { const p = fn(pos[i], pos[i + 1], pos[i + 2]); pos[i] = p[0]; pos[i + 1] = p[1]; pos[i + 2] = p[2]; } return withNormals(pos, uv, idx); }
  return vd(pos, nrm, uv, idx);
}
// centripetal Catmull-Rom through points, like THREE.CatmullRomCurve3(…, 'centripetal')
function curve(pts) {
  const n = pts.length;
  const at = (k) => {
    const p = (n - 1) * clamp01(k); let i = Math.floor(p), w = p - i; if (i >= n - 1) { i = n - 2; w = 1; }
    const p0 = i > 0 ? pts[i - 1] : pts[0].scale(2).subtract(pts[1]), p1 = pts[i], p2 = pts[i + 1], p3 = i + 2 < n ? pts[i + 2] : pts[n - 1].scale(2).subtract(pts[n - 2]);
    let d0 = Math.pow(Vector3.DistanceSquared(p0, p1), 0.25), d1 = Math.pow(Vector3.DistanceSquared(p1, p2), 0.25), d2 = Math.pow(Vector3.DistanceSquared(p2, p3), 0.25);
    if (d1 < 1e-4) d1 = 1; if (d0 < 1e-4) d0 = d1; if (d2 < 1e-4) d2 = d1;
    const o = V();
    for (const a of ['x', 'y', 'z']) {
      let t1 = (p1[a] - p0[a]) / d0 - (p2[a] - p0[a]) / (d0 + d1) + (p2[a] - p1[a]) / d1, t2 = (p2[a] - p1[a]) / d1 - (p3[a] - p1[a]) / (d1 + d2) + (p3[a] - p2[a]) / d2;
      t1 *= d1; t2 *= d1;
      const c0 = p1[a], c1 = t1, c2 = -3 * p1[a] + 3 * p2[a] - 2 * t1 - t2, c3 = 2 * p1[a] - 2 * p2[a] + t1 + t2;
      o[a] = c0 + c1 * w + c2 * w * w + c3 * w * w * w;
    }
    return o;
  };
  return { at, pts };
}
// tube along a path of points (parallel transported frames)
function tubeG(path, radius, radial = 8, closed = false) {
  const pos = [], nrm = [], uv = [], idx = [], n = path.length;
  let prevN = null;
  for (let i = 0; i < n; i++) {
    const t = path[Math.min(n - 1, i + 1)].subtract(path[Math.max(0, i - 1)]).normalize();
    let N;
    if (!prevN) { const a = Math.abs(t.y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0); N = Vector3.Cross(t, a).normalize(); }
    else { const b = Vector3.Cross(t, prevN); N = Vector3.Cross(b, t).normalize(); }
    prevN = N; const Bn = Vector3.Cross(t, N).normalize();
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * TAU, c = Math.cos(a), s = Math.sin(a), nx = N.x * c + Bn.x * s, ny = N.y * c + Bn.y * s, nz = N.z * c + Bn.z * s;
      pos.push(path[i].x + nx * radius, path[i].y + ny * radius, path[i].z + nz * radius); nrm.push(nx, ny, nz); uv.push(i / (n - 1), j / radial);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < radial; j++) { const a = i * (radial + 1) + j, b = a + radial + 1, c = b + 1, d = a + 1; idx.push(a, b, d, b, c, d); }
  return vd(pos, nrm, uv, idx);
}
const tubeCurve = (pts, tubular, radius, radial) => { const c = curve(pts); return tubeG(Array.from({ length: tubular + 1 }, (_, i) => c.at(i / tubular)), radius, radial); };
// torus in the xy plane (like THREE.TorusGeometry), an arc from +x counter-clockwise
const torus = (R, r, rs = 12, ts = 32, arc = TAU) => tubeG(Array.from({ length: ts + 1 }, (_, i) => { const a = (i / ts) * arc; return V(Math.cos(a) * R, Math.sin(a) * R, 0); }), r, rs);
const capsule = (r, len, seg = 16) => lathe([...Array.from({ length: 7 }, (_, i) => { const a = -Math.PI / 2 + (i / 6) * Math.PI / 2; return [Math.cos(a) * r + 1e-4, -len / 2 + Math.sin(a) * r]; }), ...Array.from({ length: 7 }, (_, i) => { const a = (i / 6) * Math.PI / 2; return [Math.cos(a) * r + 1e-4, len / 2 + Math.sin(a) * r]; })], seg);
// a 2D outline (moveTo, lineTo, bezierCurveTo, quadraticCurveTo) → points
function shape() {
  const pts = []; let cx = 0, cy = 0; const N = 14;
  const s = {
    moveTo(x, y) { pts.push([x, y]); cx = x; cy = y; return s; },
    lineTo(x, y) { pts.push([x, y]); cx = x; cy = y; return s; },
    quadraticCurveTo(ax, ay, x, y) { for (let i = 1; i <= N; i++) { const t = i / N, u = 1 - t; pts.push([u * u * cx + 2 * u * t * ax + t * t * x, u * u * cy + 2 * u * t * ay + t * t * y]); } cx = x; cy = y; return s; },
    bezierCurveTo(ax, ay, bx, by, x, y) { for (let i = 1; i <= N; i++) { const t = i / N, u = 1 - t; pts.push([u * u * u * cx + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * x, u * u * u * cy + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * y]); } cx = x; cy = y; return s; },
    closePath() { return s; }, pts,
  };
  return s;
}
// ear clipping of a simple polygon
function triangulate(p) {
  const n = p.length; let area = 0; for (let i = 0; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
  const V2 = Array.from({ length: n }, (_, i) => (area > 0 ? i : n - 1 - i)), out = [];
  const inside = (a, b, c, q) => { const s = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]); return s(a, b, q) >= 0 && s(b, c, q) >= 0 && s(c, a, q) >= 0; };
  let guard = 0;
  while (V2.length > 3 && guard++ < 5000) {
    let cut = false;
    for (let i = 0; i < V2.length; i++) {
      const ia = V2[(i + V2.length - 1) % V2.length], ib = V2[i], ic = V2[(i + 1) % V2.length], a = p[ia], b = p[ib], c = p[ic];
      if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 1e-12) continue;
      let ok = true; for (const j of V2) { if (j === ia || j === ib || j === ic) continue; if (inside(a, b, c, p[j])) { ok = false; break; } }
      if (!ok) continue;
      out.push(ia, ib, ic); V2.splice(i, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (V2.length === 3) out.push(...V2);
  return out;
}
// extruded outline from z=0 to z=depth, groups: faces 0, sides 1 (like THREE.ExtrudeGeometry)
function extrude(pts, depth) {
  pts = pts.filter((q, i, a) => i === 0 || Math.hypot(q[0] - a[i - 1][0], q[1] - a[i - 1][1]) > 1e-6);
  if (Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-6) pts.pop();
  const tri = triangulate(pts), n = pts.length, pos = [], nrm = [], uv = [], idx = [];
  for (const [z, sg] of [[depth, 1], [0, -1]]) {
    const base = pos.length / 3; pts.forEach(([x, y]) => { pos.push(x, y, z); nrm.push(0, 0, sg); uv.push(x, y); });
    for (let i = 0; i < tri.length; i += 3) sg > 0 ? idx.push(base + tri[i], base + tri[i + 1], base + tri[i + 2]) : idx.push(base + tri[i], base + tri[i + 2], base + tri[i + 1]);
  }
  const faces = idx.length;
  let ccw = 0; for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; ccw += a[0] * b[1] - b[0] * a[1]; }
  let run = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1;
    const nx = (ccw > 0 ? ey : -ey) / l, ny = (ccw > 0 ? -ex : ex) / l, base = pos.length / 3;
    pos.push(a[0], a[1], 0, b[0], b[1], 0, b[0], b[1], depth, a[0], a[1], depth); for (let k = 0; k < 4; k++) nrm.push(nx, ny, 0);
    uv.push(run, 0, run + l, 0, run + l, depth, run, depth); run += l;
    ccw > 0 ? idx.push(base, base + 1, base + 2, base, base + 2, base + 3) : idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  return vd(pos, nrm, uv, idx, [{ start: 0, count: faces, mi: 0 }, { start: faces, count: idx.length - faces, mi: 1 }]);
}
// displace any VertexData: fn(x, y, z) → [x, y, z], normals worked out again
function warp(d, fn) {
  const p = d.positions.slice(); for (let i = 0; i < p.length; i += 3) { const q = fn(p[i], p[i + 1], p[i + 2]); p[i] = q[0]; p[i + 1] = q[1]; p[i + 2] = q[2]; }
  return withNormals(p, d.uvs, unflip(d.indices), d.groups);
}
const unflip = (idx) => { idx = idx.slice(); for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } return idx; };
const xform = (d, m) => { const p = d.positions.slice(), n = d.normals.slice(), t = V(); for (let i = 0; i < p.length; i += 3) { Vector3.TransformCoordinatesFromFloatsToRef(p[i], p[i + 1], p[i + 2], m, t); p[i] = t.x; p[i + 1] = t.y; p[i + 2] = t.z; Vector3.TransformNormalFromFloatsToRef(n[i], n[i + 1], n[i + 2], m, t); t.normalize(); n[i] = t.x; n[i + 1] = t.y; n[i + 2] = t.z; } return vd(p, n, d.uvs, d.indices, d.groups, false); };
const rotX = (d, a) => xform(d, Matrix.RotationX(a)), rotY = (d, a) => xform(d, Matrix.RotationY(a));
const move = (d, x, y, z) => xform(d, Matrix.Translation(x, y, z));
const scaleG = (d, x, y, z) => { const p = d.positions.slice(); for (let i = 0; i < p.length; i += 3) { p[i] *= x; p[i + 1] *= y; p[i + 2] *= z; } return withNormals(p, d.uvs, unflip(d.indices), d.groups); };

function vinylCanvas(accentHex, fontReady, img, S) {
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), R = S / 2, k = S / 1536;
  g.fillStyle = '#08080a'; g.fillRect(0, 0, S, S); g.translate(R, R);
  for (let r = R * 0.98; r > R * 0.36; r -= 2.2 * k) {
    const gap = [0.9, 0.78, 0.66, 0.53, 0.44].some((x) => Math.abs(r - R * x) < 4 * k);
    g.strokeStyle = gap ? 'rgba(48,48,56,.6)' : (Math.random() < 0.5 ? 'rgba(30,30,34,.9)' : 'rgba(14,14,16,.9)');
    g.lineWidth = (gap ? 3 : 1.2) * k; g.beginPath(); g.arc(0, 0, r, 0, TAU); g.stroke();
  }
  g.strokeStyle = 'rgba(55,55,62,.9)'; g.lineWidth = 10 * k; g.beginPath(); g.arc(0, 0, R * 0.995, 0, TAU); g.stroke();
  const lr = R * 0.33;
  if (img) {
    g.save(); g.beginPath(); g.arc(0, 0, lr, 0, TAU); g.clip(); g.drawImage(img, -lr, -lr, lr * 2, lr * 2);
    const v = g.createRadialGradient(0, 0, lr * 0.55, 0, 0, lr); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.35)');
    g.fillStyle = v; g.fillRect(-lr, -lr, lr * 2, lr * 2); g.restore();
  } else {
    const grad = g.createRadialGradient(-lr * 0.3, -lr * 0.3, lr * 0.1, 0, 0, lr);
    grad.addColorStop(0, shade(accentHex, 0.08)); grad.addColorStop(1, shade(accentHex, -0.08));
    g.fillStyle = grad; g.beginPath(); g.arc(0, 0, lr, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 3 * k; g.beginPath(); g.arc(0, 0, lr * 0.92, 0, TAU); g.stroke();
    g.fillStyle = 'rgba(5,6,12,.92)'; g.textAlign = 'center';
    g.font = `italic 800 ${Math.round(lr * 0.36)}px ${fontReady ? 'Fraunces' : 'Georgia'}, serif`; g.fillText('Streyn', 0, -lr * 0.32);
    g.font = `500 ${Math.round(lr * 0.075)}px "JetBrains Mono", monospace`; g.fillText('LABTOSOSTUDIOS', 0, lr * 0.5); g.fillText('SIDE A  ·  33⅓ RPM', 0, lr * 0.64);
    g.font = `500 ${Math.round(lr * 0.06)}px "JetBrains Mono", monospace`;
    const txt = 'SELF-HOSTED  ·  PROXMOX  ·  ANDROID  ·  WINDOWS  ·  LINUX  ·  ', step = TAU / txt.length;
    for (let i = 0; i < txt.length; i++) { g.save(); g.rotate(i * step); g.fillText(txt[i], 0, -lr * 0.8); g.restore(); }
  }
  g.fillStyle = '#000'; g.beginPath(); g.arc(0, 0, R * 0.018, 0, TAU); g.fill();
  if (img) { g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 3 * k; g.beginPath(); g.arc(0, 0, lr, 0, TAU); g.stroke(); }
  return c;
}
// lighter / darker version of a css colour (lightness offset in HSL)
function shade(hex, dl) {
  const c = Color3.FromHexString(hexStr(hex).slice(0, 7)); const mx = Math.max(c.r, c.g, c.b), mn = Math.min(c.r, c.g, c.b);
  let h = 0, s = 0, l = (mx + mn) / 2; const d = mx - mn;
  if (d) { s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === c.r ? (c.g - c.b) / d + (c.g < c.b ? 6 : 0) : mx === c.g ? (c.b - c.r) / d + 2 : (c.r - c.g) / d + 4; h /= 6; }
  return `hsl(${Math.round(h * 360)},${Math.round(s * 100)}%,${Math.round(clamp01(l + dl) * 100)}%)`;
}

function hslHex(h, s, l) {
  const f = (n) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255); };
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// surface detail from a painted canvas: brightness read as height → normal map canvas, plus a roughness canvas (green channel)
function detailCanvases(src, { strength = 2, rough = null, size = 1 } = {}) {
  const w = Math.max(16, Math.round(src.width * size)), h = Math.max(16, Math.round(src.height * size));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data, hgt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) hgt[i] = (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255;
  const nd = g.createImageData(w, h), n = nd.data, s = strength * size;
  for (let y = 0; y < h; y++) {
    const yu = ((y - 1 + h) % h) * w, yd = ((y + 1) % h) * w, yr = y * w;
    for (let x = 0; x < w; x++) {
      const xl = (x - 1 + w) % w, xr = (x + 1) % w;
      const dx = (hgt[yr + xr] - hgt[yr + xl]) * s, dy = (hgt[yd + x] - hgt[yu + x]) * s, l = 1 / Math.hypot(dx, dy, 1), o = (yr + x) * 4;
      n[o] = (-dx * l * 0.5 + 0.5) * 255; n[o + 1] = (dy * l * 0.5 + 0.5) * 255; n[o + 2] = (l * 0.5 + 0.5) * 255; n[o + 3] = 255;
    }
  }
  const put = (data) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; cv.getContext('2d').putImageData(data, 0, 0); return cv; };
  const out = { normal: put(nd) };
  if (rough) {
    const rd = g.createImageData(w, h), r = rd.data;
    for (let i = 0; i < w * h; i++) { r[i * 4] = 255; r[i * 4 + 1] = (rough[1] + (rough[0] - rough[1]) * hgt[i]) * 255; r[i * 4 + 2] = 0; r[i * 4 + 3] = 255; }
    out.rough = put(rd);
  }
  return out;
}
// direction map for anisotropic highlights: radial (record grooves) or straight (brushed metal). RG direction, B strength.
function anisoCanvas(radial, S = 256) {
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d'), d = g.createImageData(S, S), p = d.data;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let dx = 1, dy = 0;
    if (radial) { dx = x - S / 2 + 0.5; dy = S / 2 - y - 0.5; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; }
    const lab = radial && Math.hypot(x - S / 2, y - S / 2) < S * 0.168;
    const o = (y * S + x) * 4; p[o] = (dx * 0.5 + 0.5) * 255; p[o + 1] = (dy * 0.5 + 0.5) * 255; p[o + 2] = lab ? 0 : 255; p[o + 3] = 255;
  }
  g.putImageData(d, 0, 0); return c;
}

// quality tier: 0 phones, integrated and software GPUs, 1 mid, 2 clearly strong desktop GPUs. Picked pessimistically:
// an unknown GPU is mid at best, a slow tier only loses extras. ?room-q=0|1|2 forces one.
function qualityTier(gpu, touch, webgl2) {
  const forced = roomParam('q');
  if (forced !== null && /^[012]$/.test(forced)) return +forced;
  const g = gpu.toLowerCase(), mem = navigator.deviceMemory || 8, cores = navigator.hardwareConcurrency || 8;
  if (!webgl2 || /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|microsoft basic/.test(g)) return 0;
  // phones and tablets: only a recent Adreno (7xx and up) on a well equipped device gets the middle
  if (touch || /mali|powervr|adreno|apple a\d|videocore|immortalis|xclipse|maleoon/.test(g)) {
    const adreno = +(g.match(/adreno[^\d]*(\d{3})/)?.[1] || 0);
    return adreno >= 700 && mem >= 6 && cores >= 8 ? 1 : 0;
  }
  if (mem <= 4 || cores <= 4) return 0;
  // integrated graphics: Intel HD/UHD/Iris, AMD APUs ("Radeon Graphics", Vega in a Ryzen), Intel Arc in a laptop chip
  if (/intel/.test(g) && !/arc\(tm\) a\d|arc a\d|arc b\d/.test(g)) return 0;
  if (/radeon(\(tm\))? graphics|radeon vega|vega \d+ graphics|radeon \d{3}m\b|amd custom gpu/.test(g)) return 0;
  // discrete desktop GPUs: GeForce GTX/RTX, Radeon RX, Intel Arc A/B, Apple M Pro/Max/Ultra
  if (/geforce (gtx|rtx)|nvidia rtx|quadro rtx|rtx a\d|radeon rx|radeon pro w|arc\(tm\) a\d|arc a\d|arc b\d|apple m\d (pro|max|ultra)/.test(g)) return 2;
  return 1;
}

// light scenes (sRGB colours). lamps: the room's own lamps, fire: the fireplace, fairy: the fairy lights, sun/moon/stars/
// snow/rain/mist: what the window shows, beam: the light falling in through it, grade: colour curves [hue, density,
// saturation, shadows hue, shadows density]
const MOODS = {
  golden: { exposure: 1.0, key: 0xffa45a, keyI: 3.6, keyPos: [-15, 5.5, 7], hemiSky: 0xc9a383, hemiGround: 0x4a2c1a, hemiI: 0.85, env: 0.6, lamps: 0.3, fire: 0.35, fairy: 0.35, fog: 0x24160e, sky0: 0x6a8cc4, sky1: 0xffb46c, sun: 1, moon: 0, stars: 0, snow: 0, rain: 0, mist: 0.3, bloom: 0.14, beam: 0.1, grade: [38, 22, 8, 25, 18] },
  rain: { exposure: 0.95, key: 0xc9d3e2, keyI: 1.25, keyPos: [-8, 12, 8], hemiSky: 0x93a3ba, hemiGround: 0x3a2c22, hemiI: 0.95, env: 0.55, lamps: 0.8, fire: 0.5, fairy: 0.6, fog: 0x1a1a1e, sky0: 0x56626f, sky1: 0x98a3ae, sun: 0, moon: 0, stars: 0, snow: 0, rain: 1, mist: 0.75, bloom: 0.14, beam: 0.035, grade: [200, 8, -6, 30, 14] },
  blue: { exposure: 1.05, key: 0x7d93d8, keyI: 0.95, keyPos: [-6, 10, 6], hemiSky: 0x36426c, hemiGround: 0x24160e, hemiI: 0.6, env: 0.45, lamps: 1, fire: 0.6, fairy: 1, fog: 0x0e0f18, sky0: 0x0f1940, sky1: 0x4c66aa, sun: 0, moon: 0.45, stars: 0.5, snow: 0, rain: 0, mist: 0.35, bloom: 0.2, beam: 0.05, grade: [220, 10, 4, 30, 20] },
  fire: { exposure: 1.2, key: 0x5a6aa0, keyI: 0.3, keyPos: [-5, 10, 6], hemiSky: 0x1f2336, hemiGround: 0x1e120a, hemiI: 0.45, env: 0.35, lamps: 0.6, fire: 1, fairy: 0.8, fog: 0x0b0806, sky0: 0x02030a, sky1: 0x0a0e1e, sun: 0, moon: 0.7, stars: 1, snow: 0, rain: 0, mist: 0.2, bloom: 0.22, beam: 0.02, grade: [30, 26, 6, 20, 22] },
  snow: { exposure: 1.1, key: 0x9fb6ff, keyI: 0.75, keyPos: [-6, 12, 5], hemiSky: 0x2b3558, hemiGround: 0x1e140d, hemiI: 0.45, env: 0.4, lamps: 0.75, fire: 0.9, fairy: 1, fog: 0x0c0c12, sky0: 0x060a18, sky1: 0x2b3a5c, sun: 0, moon: 1, stars: 0.3, snow: 1, rain: 0, mist: 0.35, bloom: 0.22, beam: 0.05, grade: [215, 6, 2, 28, 20] },
};
export const ROOM_SCENES = Object.keys(MOODS);
const MOOD_COLS = ['key', 'hemiSky', 'hemiGround', 'fog', 'sky0', 'sky1'];
// automatic: golden hour by day, blue hour in the late afternoon, then the fireplace; winter nights bring snow
const moodFor = (d) => { const h = d.getHours(), m = d.getMonth(); return h >= 7 && h < 16 ? 'golden' : h >= 16 && h < 19 ? 'blue' : (m === 11 || m <= 1) && (h >= 22 || h < 7) ? 'snow' : 'fire'; };

Effect.ShadersStore.roomWindowVertexShader = `precision highp float; attribute vec3 position; attribute vec2 uv; uniform mat4 worldViewProjection; varying vec2 vUv;
  void main(){ vUv = uv; gl_Position = worldViewProjection * vec4(position, 1.0); }`;
// window: the forest outside in three layers of pines, its sky, a low sun or the moon, stars, falling snow and snow on
// the ground, rain outside and drops on the glass, mist between the trees. All by the light scene's uniforms.
Effect.ShadersStore.roomWindowFragmentShader = `precision highp float; varying vec2 vUv; uniform float time; uniform vec3 sky0; uniform vec3 sky1;
  uniform float sunK; uniform float moonK; uniform float snowK; uniform float rainK; uniform float starK; uniform float mistK; uniform float aspect;
  float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y); }
  // one row of pines: 1 inside a tree, the tree's top in .y (for snow on the branches)
  vec2 pines(vec2 p, float cols, float base, float var, float off){
    float x = p.x * cols + off, id = floor(x), fx = fract(x) - 0.5;
    float ht = base + h(vec2(id, off)) * var, y = p.y;
    if (h(vec2(id, off + 3.0)) < 0.18) return vec2(0.0);
    float k = clamp((ht - y) / max(0.01, ht - 0.12), 0.0, 1.0);
    float w = k * (0.34 + 0.1 * h(vec2(id, off + 7.0))) * (0.8 + 0.2 * fract(k * 5.0 + h(vec2(id, 1.0)))) + n(vec2(y * 60.0, id)) * 0.03 * k;
    float inside = step(abs(fx + (h(vec2(id, 9.0)) - 0.5) * 0.2), w) * step(y, ht);
    return vec2(inside, fract(k * 5.0));
  }
  void main(){
    vec2 uv = vUv; vec2 a = vec2(aspect, 1.0);
    vec2 g = uv * vec2(30.0, 9.0); vec2 id = floor(g); float sp = 0.25 + h(id) * 0.5;
    vec2 f = fract(g) - 0.5; float drop = (1.0 - smoothstep(0.0, 0.09, length(vec2(f.x * 1.6, (fract(uv.y * 9.0 + time * sp * 0.6 + h(id)) - 0.5))))) * rainK;
    vec2 p = uv + vec2(f.x, 0.0) * drop * 0.06;
    vec3 c = mix(sky1, sky0, smoothstep(0.12, 1.0, p.y));
    // stars, a low sun with its haze, the moon
    vec2 sg = floor(p * vec2(220.0 * aspect, 220.0));
    if (starK > 0.001) c += vec3(0.9, 0.92, 1.0) * step(0.996, h(sg)) * starK * smoothstep(0.45, 0.95, p.y) * (0.6 + 0.4 * sin(time * 1.3 + h(sg) * 40.0));
    vec2 sp2 = (p - vec2(0.24, 0.34)) * a; float sd = length(sp2);
    vec3 sunC = mix(sky1, vec3(1.0, 0.86, 0.6), 0.6);
    c += sunC * (exp(-sd * 5.0) * 0.8 + (1.0 - smoothstep(0.055, 0.062, sd)) * 3.5) * sunK;
    vec2 mp = (p - vec2(0.78, 0.8)) * a; float md = length(mp);
    c += (vec3(0.85, 0.88, 1.0) * (1.0 - smoothstep(0.05, 0.056, md)) * 2.0 + vec3(0.25, 0.3, 0.5) * exp(-md * 8.0) * 0.45) * moonK;
    // soft clouds drifting
    float cl = n(p * vec2(4.0, 9.0) + vec2(time * 0.012, 0.0)) * 0.6 + n(p * vec2(9.0, 18.0) - vec2(time * 0.02, 0.0)) * 0.4;
    c = mix(c, mix(sky1, sky0, 0.4) * (1.1 + sunK * 0.3), smoothstep(0.55, 0.85, cl) * smoothstep(0.4, 0.9, p.y) * (0.35 + rainK * 0.5));
    // ground: dark moss or snow
    float gnd = 0.13 + n(vec2(p.x * 6.0, 2.0)) * 0.03;
    vec3 snowC = mix(sky1, vec3(0.9, 0.93, 1.0), 0.55) * (0.5 + moonK * 0.35 + sunK * 0.6);
    vec3 dark = mix(vec3(0.012, 0.016, 0.014), sky1 * 0.25, 0.25);
    // three rows of pines, the far ones paler in the haze, snow on the branches
    for (int L = 0; L < 3; L++) {
      float fl = float(L);
      vec2 t = pines(p + vec2(fl * 0.13, 0.0), 6.0 + fl * 5.0, 0.62 - fl * 0.12, 0.26 - fl * 0.05, 11.0 + fl * 17.0);
      float hz = (2.0 - fl) / 2.0;
      vec3 tc = mix(vec3(0.01, 0.018, 0.014), mix(sky1, sky0, 0.3) * 0.55, hz * (0.55 + mistK * 0.35));
      tc = mix(tc, snowC * (0.55 + 0.2 * hz), snowK * 0.35 * smoothstep(0.82, 0.97, t.y));
      c = mix(c, tc, t.x);
    }
    c = mix(c, mix(dark, snowC, snowK), (1.0 - smoothstep(gnd - 0.006, gnd + 0.006, p.y)));
    // mist low between the trees
    c = mix(c, mix(sky1, vec3(0.7), 0.3) * (0.5 + sunK * 0.5), mistK * smoothstep(0.42, 0.08, p.y) * 0.55);
    // falling snow: two layers, the near one bigger and faster
    if (snowK > 0.001) for (int L = 0; L < 2; L++) {
      float fl = float(L), sc = 18.0 + fl * 16.0;
      vec2 q = uv * vec2(sc * aspect, sc) + vec2(sin(time * 0.4 + fl) * 0.6, time * (1.4 - fl * 0.5));
      vec2 qi = floor(q), qf = fract(q) - 0.5 - (vec2(h(qi), h(qi + 3.1)) - 0.5) * 0.6;
      c += vec3(0.95) * (1.0 - smoothstep(0.03, 0.09 - fl * 0.03, length(qf))) * step(0.55, h(qi + 7.0)) * snowK * (0.9 - fl * 0.3);
    }
    float st = step(0.985, h(vec2(floor(p.x * 140.0), 1.0))) * smoothstep(0.0, 0.3, fract(p.y * 2.0 + time * 1.8 + h(vec2(floor(p.x * 140.0), 2.0))));
    c += vec3(0.25, 0.3, 0.42) * st * 0.1 * rainK;
    c += vec3(0.6, 0.7, 0.9) * drop * 0.12;
    c = mix(c, sky1 * 0.4 + vec3(0.03, 0.035, 0.05), (1.0 - smoothstep(0.0, 0.25, uv.y)) * 0.35);
    gl_FragColor = vec4(c * 1.25, 1.0);
  }`;
// fire: rising noise shaped into tongues, deep red at the edges, yellow-white in the core. k = how big the fire is
Effect.ShadersStore.roomFireVertexShader = Effect.ShadersStore.roomWindowVertexShader;
Effect.ShadersStore.roomFireFragmentShader = `precision highp float; varying vec2 vUv; uniform float time; uniform float k; uniform float seed; uniform float lite;
  float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y); }
  float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * n(p); p = p * 2.07 + 1.3; a *= 0.5; } return s; }
  void main(){
    float x = vUv.x - 0.5, y = vUv.y;
    vec2 q = vec2(x * 3.2 + seed, y * 2.2 - time * 1.7);
    float d = lite > 0.5 ? fbm(q + vec2(n(q * 1.4 + seed) * 0.5, 0.0)) : fbm(q + vec2(fbm(q * 1.4 + vec2(seed, time * 0.4)) * 0.8, 0.0));
    float body = 1.0 - smoothstep(0.0, 0.22 + 0.06 * k, abs(x) * (1.0 + y * 2.6));
    float fl = body * (1.2 - y * (2.5 - 0.6 * k)) + (d - 0.5) * 1.2;
    fl = clamp(fl * (0.55 + 0.6 * k), 0.0, 1.0) * smoothstep(0.0, 0.08, y) * smoothstep(1.0, 0.7, y) * smoothstep(0.5, 0.36, abs(x));
    vec3 col = mix(vec3(0.75, 0.12, 0.02), vec3(1.0, 0.5, 0.12), smoothstep(0.15, 0.55, fl));
    col = mix(col, vec3(1.0, 0.88, 0.62), smoothstep(0.62, 0.95, fl));
    float al = smoothstep(0.08, 0.45, fl);
    gl_FragColor = vec4(col * (1.4 + fl * 1.6), al);
  }`;
// floating dust and fairy light glows: soft round points, moved on the GPU
Effect.ShadersStore.roomPointsVertexShader = `precision highp float; attribute vec3 position; attribute vec4 seed; uniform mat4 worldView; uniform mat4 projection;
  uniform float time; uniform float size; uniform float pxScale; uniform float mode; uniform float energy; varying float vB;
  void main(){
    vec3 p = position; vB = 1.0;
    if (mode < 0.5) { p += vec3(sin(time * 0.07 + seed.w) * 0.8, sin(time * 0.05 + seed.w * 2.0) * 0.6, cos(time * 0.06 + seed.w) * 0.5); }
    else { float s = 0.5 + 0.5 * sin(time * seed.y + seed.x); vB = 0.55 + 0.45 * s * s + energy * 0.25; }
    vec4 mv = worldView * vec4(p, 1.0);
    gl_PointSize = max(1.0, size * pxScale / max(0.1, -mv.z));
    gl_Position = projection * mv;
  }`;
Effect.ShadersStore.roomPointsFragmentShader = `precision highp float; uniform vec3 color; uniform float alpha; uniform float mode; varying float vB;
  void main(){
    float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard;
    float k = mode < 0.5 ? (1.0 - smoothstep(0.0, 1.0, d)) : (exp(-d * d * 7.0) * 0.8 + (1.0 - smoothstep(0.0, 0.35, d)) * 0.6);
    gl_FragColor = vec4(color * vB * k * alpha, 1.0);
  }`;
// shot transitions: the last picture of the old shot (kept by a pass that is taken out of the chain) mixed with the new one
Effect.ShadersStore.roomMixFragmentShader = `precision highp float; varying vec2 vUV; uniform sampler2D textureSampler; uniform sampler2D oldSampler; uniform float p; uniform float mode;
  void main(){
    float q = smoothstep(0.0, 1.0, p); vec2 uv = vUV;
    vec4 b = texture2D(textureSampler, uv), a = texture2D(oldSampler, uv);
    if (mode > 12.5) { vec2 d = uv - 0.5; a = texture2D(oldSampler, clamp(0.5 + d / (1.0 + p * 0.06) + vec2(p * 0.015, 0.0), 0.0, 1.0)); b = texture2D(textureSampler, clamp(0.5 + d / (1.06 - q * 0.06), 0.0, 1.0)); }
    gl_FragColor = mix(a, b, q);
  }`;

// Built in steps that give the main thread back in between (a few hundred ms of work on a fast CPU, seconds on a phone);
// resolves to the room's API, or to null when `signal` was aborted while it was built (nothing is left behind then).
// onLost(restored): the WebGL context was lost; the room has disposed itself, restored says whether it can be built again.
export async function createTurntable(canvas, { accent = '#4c8dff', reduced = false, tracks = [], onTrack = () => {}, center = false, follow = true, manual = false, decor = null, bands = null, beatSync = false, labels = null, signal = null, onLost = null, scene: sceneOpt = '', calm = 0 } = {}) {
  const fontsLoad = Promise.race([document.fonts?.load(`800 62px ${SANS}`).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
  const engine = new Engine(canvas, false, { alpha: false, premultipliedAlpha: false, powerPreference: 'high-performance', stencil: true, preserveDrawingBuffer: false, antialias: false, doNotHandleContextLost: true, audioEngine: false }, false);
  engine.enableOfflineSupport = false;
  const scene = new Scene(engine);
  // set early: image and font callbacks that arrive between the build steps look at them
  let disposed = false, cur = 0, dirty = true;
  // what the parts of the room register to undo on dispose (listeners, frame loop, textures), run before the scene goes
  const offs = [];
  function teardown() {
    if (disposed) return;
    disposed = true;
    for (const f of offs.splice(0)) try { f(); } catch {}
    try { scene.dispose(); } catch {}
    try { engine.dispose(); } catch {}
    // a lost context is left alone: it is gone already, and taking it again would stop the restore
    if (!ctxLost) try { engine._gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
  }
  // lost WebGL context (driver reset, GPU process restart, too many contexts), also while the room is still built:
  // everything is freed at once, while the context is still lost (GL calls are no-ops then; after a restore they would
  // hit objects of the old context). Back within 4 s → onLost(true) lets the caller build it again; otherwise onLost(false).
  // A build cut short this way resolves to null like an aborted one; onLost follows.
  let ctxLost = false, lostT = 0, lostWait = false;
  const unCtx = () => { canvas.removeEventListener('webglcontextlost', onCtxLost); canvas.removeEventListener('webglcontextrestored', onCtxBack); };
  const lostEnd = (restored) => { clearTimeout(lostT); if (!lostWait) return; lostWait = false; unCtx(); onLost?.(restored); };
  const onCtxLost = (e) => { e.preventDefault(); if (disposed || ctxLost) return; ctxLost = true; lostWait = true; teardown(); lostT = setTimeout(() => lostEnd(false), 4000); };
  const onCtxBack = () => lostEnd(true);
  canvas.addEventListener('webglcontextlost', onCtxLost);
  canvas.addEventListener('webglcontextrestored', onCtxBack);
  try {
  const touch = matchMedia('(pointer: coarse)').matches;
  const gpu = (() => { try { return engine.getGlInfo().renderer || ''; } catch { return ''; } })();
  const webgl2 = engine.webGLVersion >= 2;
  const tier = qualityTier(gpu, touch, webgl2);
  // drawn pixels: the tier's pixel ratio and pixel budget, times a render scale that adapts while running (see load):
  // it starts below full, goes up only once frames prove fast and drops when they get slow
  const maxDpr = Math.min(devicePixelRatio || 1, [1.25, 1.25, 1.5][tier]);
  const pixCap = [1.2e6, 1.8e6, 3e6][tier];
  const minK = 0.6;
  let dpr = tier ? 0.85 : 0.8;
  const det = tier ? 1 : 0.5; // resolution of the generated detail maps
  const maxLights = tier ? 8 : 6;

  // between the build steps: a closed room (aborted) or a lost context frees what was built so far and stops
  async function step() {
    await yieldNow();
    if (signal?.aborted && !disposed) teardown();
    return disposed;
  }
  scene.useRightHandedSystem = true;
  scene.skipPointerMovePicking = true;
  scene.skipFrustumClipping = false;
  scene.blockMaterialDirtyMechanism = true;
  // the light scene: a fixed one (setScene, ?room-mood=) or by the clock ('')
  let sceneFix = MOODS[roomParam('mood')] ? roomParam('mood') : MOODS[sceneOpt] ? sceneOpt : '';
  const moodName = () => sceneFix || moodFor(new Date());
  let moodKey = moodName();
  // live mood values (colours linear), eased towards the target mood when the hour changes
  const mood = {}; const moodTo = MOODS[moodKey];
  for (const k in moodTo) mood[k] = MOOD_COLS.includes(k) ? lin(moodTo[k]) : Array.isArray(moodTo[k]) ? moodTo[k].slice() : moodTo[k];
  scene.fogMode = Scene.FOGMODE_EXP2; scene.fogDensity = 0.0065; scene.fogColor = mood.fog.clone();
  scene.clearColor = Color4.FromColor3(mood.fog, 1);
  scene.ambientColor = Color3.Black();

  // ── texture helpers
  let texN = 0;
  function canvasTex(w, h, draw, repeat, { linear = false, mips = true } = {}) {
    const c = typeof w === 'object' ? w : (() => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; draw(cv.getContext('2d'), w, h); return cv; })();
    const t = new DynamicTexture('t' + texN++, c, scene, mips, mips ? Texture.TRILINEAR_SAMPLINGMODE : Texture.BILINEAR_SAMPLINGMODE);
    t.update(true, false, true); t.gammaSpace = !linear; t.anisotropicFilteringLevel = 8;
    if (repeat) { t.wrapU = t.wrapV = Texture.WRAP_ADDRESSMODE; t.uScale = repeat[0]; t.vScale = repeat[1]; } else { t.wrapU = t.wrapV = Texture.CLAMP_ADDRESSMODE; }
    return t;
  }
  // another sampler on the same GPU texture (own repeat / bump level); DynamicTexture.clone would upload a broken copy
  function share(src) {
    const t = new Texture(null, scene); t._texture = src.getInternalTexture(); t._texture.incrementReferences();
    t.gammaSpace = src.gammaSpace; t.wrapU = src.wrapU; t.wrapV = src.wrapV; t.uScale = src.uScale; t.vScale = src.vScale; t.anisotropicFilteringLevel = src.anisotropicFilteringLevel; t.level = src.level;
    return t;
  }
  const levelOf = (t, l) => { if (l == null || l === t.level) return t; const c = share(t); c.level = l; return c; };
  const loadTex = (url) => { const t = new Texture(url, scene, { noMipmap: false, invertY: true, samplingMode: Texture.TRILINEAR_SAMPLINGMODE }); t.anisotropicFilteringLevel = 8; return t; };
  const whiteTex = canvasTex(4, 4, (g) => { g.fillStyle = '#fff'; g.fillRect(0, 0, 4, 4); }, null, { mips: false });

  // ── materials
  let matN = 0;
  function pbr(o = {}) {
    const m = new PBRMaterial('m' + matN++, scene);
    m.albedoColor = o.color instanceof Color3 ? o.color : lin(o.color ?? 0xffffff);
    m.metallic = o.metal ?? 0; m.roughness = o.rough ?? 0.8;
    if (o.map) m.albedoTexture = o.map;
    if (o.normal) m.bumpTexture = levelOf(o.normal, o.nl);
    if (o.roughMap) { m.metallicTexture = o.roughMap; m.useRoughnessFromMetallicTextureGreen = true; m.useRoughnessFromMetallicTextureAlpha = false; m.useMetallnessFromMetallicTextureBlue = false; m.roughness = 1; }
    // the extra lobes (coat, brushed highlights, cloth sheen) cost shader time and variants: strong GPUs only. The record
    // (coat: true) keeps a thin coat on every tier, it is the one surface that has to look glossy
    if (o.cc && (tier === 2 || o.coat)) { m.clearCoat.isEnabled = true; m.clearCoat.intensity = o.cc; m.clearCoat.roughness = o.ccRough ?? 0.15; if (o.ccMap) { m.clearCoat.texture = o.ccMap; m.clearCoat.useRoughnessFromMainTexture = false; } }
    if (o.aniso && tier === 2) { m.anisotropy.isEnabled = true; m.anisotropy.intensity = o.aniso; if (o.anisoMap) m.anisotropy.texture = o.anisoMap; }
    if (o.sheen && tier === 2) { m.sheen.isEnabled = true; m.sheen.intensity = o.sheen; m.sheen.color = lin(o.sheenColor ?? 0xffffff); m.sheen.roughness = o.sheenRough ?? 0.5; }
    if (o.emissive != null) { m.emissiveColor = lin(o.emissive).scale(o.ei ?? 1); if (o.emissiveMap) m.emissiveTexture = o.emissiveMap; }
    if (o.alphaTest) { m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST; m.alphaCutOff = 0.5; if (m.albedoTexture) m.albedoTexture.hasAlpha = true; m.useAlphaFromAlbedoTexture = true; }
    if (o.alpha != null) { m.alpha = o.alpha; m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND; if (o.map) { m.albedoTexture.hasAlpha = true; m.useAlphaFromAlbedoTexture = true; } }
    if (o.double) { m.backFaceCulling = false; m.twoSidedLighting = true; }
    if (o.noDepth) m.disableDepthWrite = true;
    // metals live off their reflections: they see a bit more of the room
    if (m.metallic > 0.5) m.environmentIntensity = o.env ?? 1.4;
    m.maxSimultaneousLights = maxLights;
    m.useRadianceOverAlpha = m.useSpecularOverAlpha = false;
    return m;
  }
  // unlit colour (LEDs, glowing bits): HDR, so it blooms and glows
  function led(col, k = 1) { const m = new PBRMaterial('l' + matN++, scene); m.unlit = true; m.albedoColor = Color3.Black(); m.emissiveColor = (col instanceof Color3 ? col : lin(col)).scale(k); return m; }
  // unlit picture with alpha (glows, labels, flames); colour multiplies it. glow: the picture shines in that colour instead
  function decal(tex, col = 0xffffff, { alpha = 1, add = false, fog = true, glow = null } = {}) {
    const m = new PBRMaterial('d' + matN++, scene); m.unlit = true;
    m.albedoTexture = tex; tex.hasAlpha = true; m.useAlphaFromAlbedoTexture = true; m.albedoColor = col instanceof Color3 ? col : lin(col);
    if (glow) { m.albedoColor = Color3.Black(); m.emissiveTexture = tex; m.emissiveColor = glow; }
    m.alpha = alpha; m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND; m.disableDepthWrite = true; m.backFaceCulling = false; m.fogEnabled = fog;
    if (add) m.alphaMode = Constants.ALPHA_ADD;
    return m;
  }

  // ── mesh helpers. mk(vertexData, material(s), parent, { p, r, order, s, cast, dyn, name })
  const casters = [], dynMeshes = new Set();
  let meshN = 0;
  function mk(d, mat, parent = null, o = {}) {
    const m = new Mesh(o.name || 'n' + meshN++, scene);
    d.applyToMesh(m, false);
    if (Array.isArray(mat)) {
      const mm = new MultiMaterial('mm' + matN++, scene); mm.subMaterials = mat; m.material = mm;
      m.subMeshes = []; const nv = d.positions.length / 3;
      for (const g of d.groups) new SubMesh(Math.min(g.mi, mat.length - 1), 0, nv, g.start, g.count, m);
    } else m.material = mat;
    if (parent) m.parent = parent;
    place(m, o);
    m.receiveShadows = true;
    if (o.cast) casters.push(m);
    if (o.dyn) dynMeshes.add(m);
    return m;
  }
  function place(n, o) {
    if (o.p) n.position.set(...o.p);
    n.rotationQuaternion = o.q ? o.q.clone() : E(...(o.r || [0, 0, 0]), o.order);
    if (o.s != null) typeof o.s === 'number' ? n.scaling.setAll(o.s) : n.scaling.set(...o.s);
    return n;
  }
  const grp = (parent = null, o = {}) => { const n = new TransformNode(o.name || 'g' + meshN++, scene); if (parent) n.parent = parent; place(n, o); if (o.dyn) n.metadata = { dyn: 1 }; return n; };
  const setRot = (n, x, y, z, order) => { n.rotationQuaternion = E(x, y, z, order); };
  // a rod between two points (like the old tube helper)
  function rod(a, b, r, mat, parent, o = {}) {
    const dir = b.subtract(a), l = dir.length();
    const m = mk(cyl(r, r, l, 16), mat, parent, { cast: true, ...o });
    m.position = a.add(dir.scale(0.5));
    const q = new Quaternion(); Quaternion.FromUnitVectorsToRef(V(0, 1, 0), dir.normalize(), q); m.rotationQuaternion = q;
    return m;
  }
  // a camera-facing card (glows, flames, steam)
  function bill(mat, w, h, parent, p) { const m = mk(plane(1, 1), mat, parent, { p, s: [w, h, 1], dyn: true }); m.billboardMode = Mesh.BILLBOARDMODE_ALL; m.receiveShadows = false; return m; }

  const camera = new TargetCamera('cam', V(0, 5, 30), scene);
  camera.minZ = 0.1; camera.maxZ = 220; camera.fov = (30 * Math.PI) / 180;
  camera.rotationQuaternion = new Quaternion(); camera.updateUpVectorFromRotation = true;
  const accentCol = lin(accent); let accentHex = hexStr(accent);

  if (await step()) return null;
  // ── lights: sun or moon through a window off to the left, sky fill, a warm pool of light on the deck
  // Babylon's PBR lights are not scaled like three.js physical lights; these factors keep the old balance.
  const KD = 1, KP = 1, KH = 1;
  const key = new DirectionalLight('key', V(0, -1, 0), scene);
  key.shadowMinZ = 1; key.shadowMaxZ = 110; key.autoUpdateExtends = false; key.autoCalcShadowZBounds = false;
  key.orthoLeft = -28; key.orthoRight = 30; key.orthoTop = 20; key.orthoBottom = -18;
  const hemi = new HemisphericLight('hemi', V(0, 1, 0), scene); hemi.specular = Color3.Black();
  const deckSpot = new SpotLight('deck', V(1.8, 11, 4.2), V(0.6 - 1.8, -0.2 - 11, 0 - 4.2).normalize(), 0.72, 2, scene);
  deckSpot.innerAngle = 0.72 * 0.25; deckSpot.diffuse = lin(0xffc48a);
  // a small light right above a glossy record mirrors as a hard white dot: its highlight stays soft and weak
  deckSpot.specular = lin(0xffc48a).scale(0.07); deckSpot.range = 30; deckSpot.shadowMinZ = 4; deckSpot.shadowMaxZ = 18;
  // accent glow on the wall behind the deck: follows the lows of the music
  const rim = new PointLight('rim', V(-3.2, 3.4, -1.8), scene); rim.diffuse = accentCol.clone(); rim.range = 18; rim.specular = Color3.Black();
  // the fireplace (built further down): made here, before the lamps, so weak devices with fewer lights per material keep it
  const fireLight = new PointLight('fire', V(-20.4, -4.8, -1.4), scene);
  const root = grp(null, { name: 'root' });

  if (await step()) return null;
  // ── environment for reflections: a small room with a window and warm lamps, worked out per mood (procedural, HDR)
  let envTex = null;
  const envHalf = webgl2 && engine.getCaps().textureHalfFloatLinearFiltering && engine.getCaps().textureHalfFloatRender;
  function bakeEnv() {
    const S = 48, faces = [];
    // direction → colour: walls, a bright window behind, the sun/moon side on the left, lamps, ceiling, floor
    const wall = lin(0x3a2c22).scale(0.35 + mood.hemiI * 0.25), sky = mood.sky1.scale(1.2 + (1 - mood.lamps) * 5), sun = mood.key.scale(mood.keyI * 1.4), lampC = lin(0xffb070), ceil = lin(0xfff1e0).scale(0.5 + mood.hemiI * 0.4), flo = lin(0x4a3020).scale(0.25);
    const env = (x, y, z, o) => {
      let c = wall;
      const l = Math.hypot(x, y, z); x /= l; y /= l; z /= l;
      if (y > 0.75) c = ceil; else if (y < -0.6) c = flo;
      const add = (k, col) => { o[0] += col.r * k; o[1] += col.g * k; o[2] += col.b * k; };
      o[0] = c.r; o[1] = c.g; o[2] = c.b;
      // window behind (-z), sun window left (-x), lamps left and right behind
      add(Math.pow(Math.max(0, -z * 0.95 + y * 0.3), 14), sky);
      add(Math.pow(Math.max(0, -x * 0.9 + y * 0.35 + z * 0.15), 16), sun);
      add(Math.pow(Math.max(0, -x * 0.6 - z * 0.6 + y * 0.3), 60) * (6 * mood.lamps + 0.4), lampC);
      add(Math.pow(Math.max(0, x * 0.6 - z * 0.6 + y * 0.15), 60) * (5 * mood.lamps + 0.4), lampC);
    };
    // face order +x -x +y -y +z -z, directions per texel as in WebGL cube maps
    const dirs = [(u, v) => [1, -v, -u], (u, v) => [-1, -v, u], (u, v) => [u, 1, v], (u, v) => [u, -1, -v], (u, v) => [u, -v, 1], (u, v) => [-u, -v, -1]];
    const o = [0, 0, 0];
    const floatFaces = [];
    for (let f = 0; f < 6; f++) {
      const data = new Float32Array(S * S * 4);
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        const u = ((i + 0.5) / S) * 2 - 1, v = ((j + 0.5) / S) * 2 - 1; env(...dirs[f](u, v), o);
        const k = (j * S + i) * 4; data[k] = o[0]; data[k + 1] = o[1]; data[k + 2] = o[2]; data[k + 3] = 1;
      }
      floatFaces.push(data);
      if (envHalf) { const h = new Uint16Array(data.length); for (let q = 0; q < data.length; q++) h[q] = ToHalfFloat(data[q]); faces.push(h); }
      else { const b = new Uint8Array(data.length); for (let q = 0; q < data.length; q++) b[q] = Math.min(255, Math.pow(Math.min(1, data[q] / 4), 1 / 2.2) * 255); faces.push(b); }
    }
    const t = new RawCubeTexture(scene, faces, S, Constants.TEXTUREFORMAT_RGBA, envHalf ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE, true, false, Texture.TRILINEAR_SAMPLINGMODE);
    t.gammaSpace = !envHalf; if (!envHalf) t.level = 4;
    try {
      t.sphericalPolynomial = CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({ size: S, right: floatFaces[0], left: floatFaces[1], up: floatFaces[2], down: floatFaces[3], front: floatFaces[4], back: floatFaces[5], format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_FLOAT, gammaSpace: false });
    } catch (e) { console.warn('room env', e); }
    const old = envTex; envTex = t; scene.environmentTexture = t; old?.dispose();
  }
  bakeEnv();
  scene.environmentIntensity = mood.env;

  const chrome = pbr({ color: 0xe4e6ec, rough: 0.14, metal: 1 });
  const satinBlack = pbr({ color: 0x101115, rough: 0.45, metal: 0.4 });

  if (await step()) return null;
  // ── plinth: walnut veneer under a satin lacquer
  const brushedT = canvasTex(anisoCanvas(false, 64), 0, null, null, { linear: true, mips: false });
  const plinthG = grp(root, { name: 'plinth' });
  // (wood material gets its grain below, once the oak texture exists)
  const wood = pbr({ color: 0x8a5a3c, rough: 0.5, cc: 0.7, ccRough: 0.18 });
  mk(rbox(6.6, 0.55, 4.9, 6, 0.16), wood, plinthG, { p: [0.5, -0.36, -0.05], cast: true });
  mk(rbox(6.3, 0.04, 4.6, 4, 0.1), pbr({ color: 0x1d1f25, rough: 0.36, metal: 0.9, aniso: 0.75, anisoMap: brushedT }), root, { p: [0.5, -0.07, -0.05] });

  // ── platter + vinyl
  // the platter rim under the record: satin aluminium that takes a soft highlight, not a white band of reflected room
  const metal = pbr({ color: 0x9a9da5, rough: 0.42, metal: 1, env: 0.9, aniso: 0.6, anisoMap: brushedT });
  const platter = grp(root, { name: 'platter', dyn: true });
  mk(cyl(1.84, 1.84, 0.13, 128), metal, platter, { cast: true });
  const dotMat = pbr({ color: 0x2a2c33, rough: 0.4, metal: 0.8 });
  for (let i = 0; i < 90; i++) { const a = (i / 90) * TAU; mk(box(0.05, 0.05, 0.02), dotMat, platter, { p: [Math.cos(a) * 1.845, 0, Math.sin(a) * 1.845], r: [0, -a + Math.PI / 2, 0] }); }
  mk(cyl(1.74, 1.74, 0.012, 128), pbr({ color: 0x15161d, rough: 0.95 }), platter, { p: [0, 0.071, 0] });
  mk(cyl(0.035, 0.035, 0.18, 24), metal, platter, { p: [0, 0.15, 0] });
  // the grooves catch the light as a radial streak: anisotropy along the radius, a glossy coat; the paper label stays matte
  const vSurf = canvasTex(256, 256, (g, S) => { g.fillStyle = tier === 2 ? 'rgb(255,82,0)' : 'rgb(255,120,0)'; g.fillRect(0, 0, S, S); g.fillStyle = 'rgb(0,200,0)'; g.beginPath(); g.arc(S / 2, S / 2, S * 0.167, 0, TAU); g.fill(); }, null, { linear: true, mips: false });
  if (await step()) return null;
  const VS = tier ? 1536 : 1024;
  const plainVinyl = canvasTex(vinylCanvas(accentHex, false, null, VS));
  if (await step()) return null;
  const vinylMat = pbr({ map: plainVinyl, roughMap: vSurf, cc: tier === 2 ? 0.35 : 0.22, ccRough: 0.32, ccMap: vSurf, coat: true, aniso: 0.9, anisoMap: canvasTex(anisoCanvas(true, tier ? 256 : 128), 0, null, null, { linear: true, mips: false }) });
  // without the groove streak (anisotropy, strong GPUs) a glossy record mirrors the bright window as a grey veil: less of it
  if (tier < 2) vinylMat.environmentIntensity = 0.5;
  const vinylSide = pbr({ color: 0x050506, rough: 0.3 });
  const vinyl = grp(root, { name: 'vinyl', dyn: true });
  mk(cyl(1.72, 1.72, 0.03, 160), [vinylSide, vinylMat, vinylMat], vinyl, { cast: true, dyn: true });
  document.fonts?.ready.then(() => { if (disposed || vinylMat.albedoTexture !== plainVinyl) return; const c = vinylCanvas(accentHex, true, null, VS); plainVinyl.getContext().drawImage(c, 0, 0); plainVinyl.update(true); });

  if (await step()) return null;
  // ── the room around the turntable
  const TOP = -0.64, FLOOR = -6.6, WALL = -4.4;
  const coverTex = tracks.map((tr) => loadTex(tr.cover));
  // room decoration (crate, CDs, shelf, ledge, prints): the tracks by default, or any covers (e.g. the queue) via setDecor
  const deco = [];
  let decoTex = coverTex.slice();
  let decoNames = tracks.map((tr) => ({ artist: tr.artist || '', title: tr.title || '' }));
  function decoMat(i, opts, plain) { const m = pbr(opts); deco.push({ m, i, plain }); paintDeco(deco[deco.length - 1]); return m; }
  function paintDeco(d) {
    const n = decoTex.length, use = n && (d.plain == null || d.i < n);
    d.m.albedoTexture = use ? decoTex[d.i % n] : whiteTex;
    d.m.albedoColor = use ? Color3.White() : lin(d.plain || '#2b2b30');
  }
  const rnd = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  // woven fabric, used as a normal map for cushions, chair, rugs
  const weaveN = canvasTex(detailCanvases((() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, 64, 64); for (let y = 0; y < 64; y += 4) for (let x = 0; x < 64; x += 4) { g.fillStyle = ((x + y) / 4) % 2 ? '#b0b0b0' : '#505050'; g.fillRect(x, y, 4, 2); g.fillStyle = ((x + y) / 4) % 2 ? '#606060' : '#a0a0a0'; g.fillRect(x, y + 2, 4, 2); } return c; })(), { strength: 3 }).normal, 0, null, [10, 10], { linear: true });
  const plankC = (() => { const c = document.createElement('canvas'); c.width = c.height = 1024; const g = c.getContext('2d'), w = 1024, h = 1024;
    for (let y = 0; y < h; y += 128) {
      let x = -rnd() * 400;
      while (x < w) {
        const len = 300 + rnd() * 400, l = 16 + rnd() * 8;
        g.fillStyle = `hsl(${24 + rnd() * 6}, ${34 + rnd() * 8}%, ${l * 1.25}%)`; g.fillRect(x, y, len, 126);
        for (let i = 0; i < 14; i++) { g.strokeStyle = `rgba(0,0,0,${0.05 + rnd() * 0.08})`; g.beginPath(); const yy = y + rnd() * 126; g.moveTo(x, yy); g.bezierCurveTo(x + len * 0.3, yy + rnd() * 8 - 4, x + len * 0.7, yy + rnd() * 8 - 4, x + len, yy); g.stroke(); }
        g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(x + len - 2, y, 2, 126);
        x += len;
      }
      g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(0, y + 126, w, 2);
    } return c; })();
  if (await step()) return null;
  const plankD = detailCanvases(plankC, { strength: 5, rough: [0.48, 0.85], size: det * 0.5 });
  mk(plane(80, 80), pbr({ map: canvasTex(plankC, 0, null, [5, 5]), normal: canvasTex(plankD.normal, 0, null, [5, 5], { linear: true }), nl: 0.6, roughMap: canvasTex(plankD.rough, 0, null, [5, 5], { linear: true }) }), root, { p: [0, FLOOR, 0], r: [-Math.PI / 2, 0, 0], name: 'floor' });
  if (await step()) return null;
  // cabin wall: upright boards of warm pine, each its own shade, with grain, knots and dark joints between them
  const wallC = (() => { const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d'), w = 512, h = 512, bw = 64;
    for (let x = 0; x < w; x += bw) {
      const l = 25 + rnd() * 9; g.fillStyle = `hsl(${26 + rnd() * 6},${24 + rnd() * 10}%,${l}%)`; g.fillRect(x, 0, bw, h);
      for (let i = 0; i < 26; i++) { g.strokeStyle = `rgba(${rnd() < 0.5 ? '40,22,10' : '150,104,64'},${0.08 + rnd() * 0.12})`; g.lineWidth = 0.6 + rnd() * 1.6; g.beginPath(); const xx = x + rnd() * bw; g.moveTo(xx, 0); g.bezierCurveTo(xx + rnd() * 8 - 4, h * 0.3, xx + rnd() * 8 - 4, h * 0.7, xx, h); g.stroke(); }
      if (rnd() < 0.55) { const kx = x + 14 + rnd() * (bw - 28), ky = rnd() * h, r = 3 + rnd() * 5; const gr = g.createRadialGradient(kx, ky, 0, kx, ky, r * 2.4); gr.addColorStop(0, 'rgba(45,24,10,.85)'); gr.addColorStop(0.4, 'rgba(70,40,18,.4)'); gr.addColorStop(1, 'rgba(70,40,18,0)'); g.fillStyle = gr; g.beginPath(); g.ellipse(kx, ky, r * 1.6, r * 2.6, 0, 0, TAU); g.fill(); }
      g.fillStyle = 'rgba(18,10,5,.85)'; g.fillRect(x, 0, 2, h); g.fillStyle = 'rgba(255,220,170,.06)'; g.fillRect(x + 2, 0, 1, h);
    }
    return c; })();
  mk(plane(80, 30), pbr({ map: canvasTex(wallC, 0, null, [6, 2.4]), rough: 0.82, normal: canvasTex(detailCanvases(wallC, { strength: 4, size: det }).normal, 0, null, [6, 2.4], { linear: true }), nl: 0.6 }), root, { p: [0, FLOOR + 15, WALL], name: 'wall' });
  // a dark beam along the top of the wall and a skirting board: the cabin's frame
  const beamWood = pbr({ color: 0x3a2516, rough: 0.75 });
  mk(box(80, 1.1, 1.2), beamWood, root, { p: [0, 12.6, WALL + 0.6], cast: true });
  mk(box(80, 0.5, 0.16), beamWood, root, { p: [0, FLOOR + 0.25, WALL + 0.08] });

  if (await step()) return null;
  // sideboard
  const oakC = (() => { const c = document.createElement('canvas'); c.width = 1024; c.height = 256; const g = c.getContext('2d'), w = 1024, h = 256;
    g.fillStyle = '#5e4030'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 160; i++) { g.strokeStyle = `rgba(${rnd() < 0.5 ? '20,12,6' : '90,64,40'},${0.1 + rnd() * 0.2})`; g.lineWidth = 1 + rnd() * 2; g.beginPath(); const y = rnd() * h; g.moveTo(0, y); g.bezierCurveTo(w * 0.3, y + rnd() * 20 - 10, w * 0.7, y + rnd() * 20 - 10, w, y + rnd() * 10 - 5); g.stroke(); }
    return c; })();
  const oak = canvasTex(oakC), oakD = detailCanvases(oakC, { strength: 4, rough: [0.42, 0.7], size: det });
  const oakN = canvasTex(oakD.normal, 0, null, null, { linear: true }), oakR = canvasTex(oakD.rough, 0, null, null, { linear: true });
  const oakMat = pbr({ map: oak, normal: oakN, nl: 0.5, roughMap: oakR });
  wood.albedoTexture = oak; wood.bumpTexture = levelOf(oakN, 0.35);
  mk(rbox(24, 0.35, 6.2, 4, 0.08), oakMat, root, { p: [0.5, TOP - 0.175, -0.9], cast: true });
  mk(box(23.4, 4.6, 5.8), pbr({ color: 0x24180f, rough: 0.7 }), root, { p: [0.5, TOP - 0.35 - 2.3, -0.95], cast: true });
  const doorMat = pbr({ map: oak, color: 0x9a6a4a, roughMap: oakR, normal: oakN, nl: 0.4, cc: 0.35, ccRough: 0.3 });
  const knobMat = pbr({ color: 0xc9a46a, rough: 0.3, metal: 1 });
  for (const x of [-7.3, 0.5, 8.3]) {
    mk(rbox(7.6, 4.3, 0.08, 2, 0.03), doorMat, root, { p: [x, TOP - 0.35 - 2.3, 1.97] });
    mk(cyl(0.05, 0.05, 1.2, 12), knobMat, root, { p: [x + 3.2, TOP - 1.6, 2.06] });
  }
  for (const x of [-10.6, 11.6]) for (const z of [-3.4, 1.6]) mk(cyl(0.12, 0.07, 1.3, 12), oakMat, root, { p: [x, FLOOR + 0.65, z], cast: true });

  // record crate with sleeves
  const crate = grp(root, { p: [7.4, TOP, 0.1], r: [0, -0.18, 0], name: 'crate' });
  const crateMat = pbr({ map: oak, color: 0xc8a27a, rough: 0.6 });
  const side = (w, h, d, x, y, z) => mk(box(w, h, d), crateMat, crate, { p: [x, y, z], cast: true });
  side(4.0, 0.12, 3.0, 0, 0.06, 0); side(0.12, 1.6, 3.0, -1.94, 0.8, 0); side(0.12, 1.6, 3.0, 1.94, 0.8, 0); side(4.0, 1.1, 0.12, 0, 0.55, 1.44); side(4.0, 1.6, 0.12, 0, 0.8, -1.44);
  const sleeveSide = pbr({ color: 0xe9e3d6, rough: 0.8 });
  const plainCols = ['#c4472f', '#1f3b63', '#e3b23c', '#2b2b30', '#5c7c5a', '#8a3b6e', '#d9d2c3'];
  for (let i = 0; i < 16; i++) {
    const face = decoMat(i, { rough: 0.7 }, plainCols[i % plainCols.length]);
    const px = (rnd() - 0.5) * 0.08, rz = (rnd() - 0.5) * 0.03;
    // the front one is the slot the moving sleeve comes from: not drawn
    if (i === 0) continue;
    mk(box(3.6, 3.6, 0.045), [sleeveSide, sleeveSide, sleeveSide, sleeveSide, face, sleeveSide], crate, { p: [px, 1.85, 1.2 - i * 0.15], r: [-0.28 + i * 0.012, 0, rz], cast: true });
  }

  if (await step()) return null;
  // speaker: walnut cabinet on short feet, recessed baffle, drivers built from turned profiles
  const spk = grp(root, { p: [-6.4, TOP, -1.2], r: [0, 0.22, 0], name: 'spk' });
  const LIFT = 0.14, FRONT = 1.2 + 0.05;
  const walnut = pbr({ map: oak, color: 0x8a6448, rough: 0.42, cc: 0.35, ccRough: 0.4 });
  mk(rbox(2.6, 4.2, 2.4, 5, 0.09), walnut, spk, { p: [0, LIFT + 2.1, 0], cast: true });
  mk(rbox(2.36, 3.96, 0.12, 4, 0.04), pbr({ color: 0x15161b, rough: 0.78 }), spk, { p: [0, LIFT + 2.1, 1.19] });
  const footMat = pbr({ color: 0x1c1d22, rough: 0.35, metal: 0.8 });
  for (const [x, z] of [[-1.05, -0.95], [1.05, -0.95], [-1.05, 0.95], [1.05, 0.95]]) mk(cyl(0.13, 0.09, LIFT, 24), footMat, spk, { p: [x, LIFT / 2, z], cast: true });
  const satin = pbr({ color: 0x2c2d33, rough: 0.32, metal: 0.85 });
  const rubber = pbr({ color: 0x0d0d10, rough: 0.55 });
  const paper = pbr({ color: 0x55575f, rough: 0.7, metal: 0.1, double: true });
  const capMat = pbr({ color: 0x17181d, rough: 0.3, metal: 0.2 });
  const domeMat = pbr({ color: 0x3a3b42, rough: 0.45, metal: 0.35 });
  const hole = led(0x050506);
  // profile points: [radius, depth] (depth > 0 sticks out of the baffle); turned to face +z
  const turnZ = (pts, mat, parent, segs = 72, o = {}) => mk(rotX(lathe(pts, segs), Math.PI / 2), mat, parent, { cast: true, ...o });
  const arcP = (r0, r1, d0, h, n = 10) => Array.from({ length: n + 1 }, (_, i) => { const a = (i / n) * Math.PI; return [r0 + (r1 - r0) * (i / n), d0 + Math.sin(a) * h]; });
  function driver(R, y) {
    const g = grp(spk, { p: [0, LIFT + y, FRONT] });
    turnZ([[R * 0.9, -0.01], [R * 1.04, -0.01], [R * 1.05, 0.012], [R * 1.02, 0.03], [R * 0.95, 0.034], [R * 0.9, 0.022]], satin, g);
    for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU + Math.PI / 6; mk(cyl(R * 0.025, R * 0.025, 0.02, 12), capMat, g, { p: [Math.cos(a) * R * 0.975, Math.sin(a) * R * 0.975, 0.04], r: [Math.PI / 2, 0, 0] }); }
    const moving = grp(g, { dyn: true });
    turnZ(arcP(R * 0.9, R * 0.74, 0.012, R * 0.07, 14).reverse(), rubber, moving);
    const cone = Array.from({ length: 13 }, (_, i) => { const k = i / 12; return [R * (0.74 - 0.47 * k), 0.012 - R * 0.36 * Math.pow(k, 0.75)]; });
    turnZ(cone, paper, moving);
    const cr = R * 0.27, ch = R * 0.09, cd = cone[12][1];
    turnZ(Array.from({ length: 11 }, (_, i) => { const k = i / 10; return [cr * Math.cos(k * Math.PI / 2) + 0.0001, cd + ch * Math.sin(k * Math.PI / 2)]; }), capMat, moving);
    return moving;
  }
  const woofer = driver(0.86, 1.62);
  const tw = grp(spk, { p: [0, LIFT + 3.3, FRONT] });
  turnZ([[0.36, -0.01], [0.42, -0.01], [0.43, 0.014], [0.41, 0.026], [0.36, 0.024]], satin, tw);
  turnZ(Array.from({ length: 11 }, (_, i) => { const k = i / 10; return [0.36 - 0.21 * k, 0.024 - 0.07 * Math.sin(k * Math.PI / 2)]; }), pbr({ color: 0x1a1b20, rough: 0.5, metal: 0.4, double: true }), tw);
  turnZ([[0.15, -0.046], [0.152, -0.04], [0.14, -0.036], [0.13, -0.04]], satin, tw);
  turnZ(Array.from({ length: 11 }, (_, i) => { const k = i / 10; return [0.125 * Math.cos(k * Math.PI / 2) + 0.0001, -0.046 + 0.075 * Math.sin(k * Math.PI / 2)]; }), domeMat, tw);
  mk(rbox(1.5, 0.2, 0.06, 3, 0.03), hole, spk, { p: [0, LIFT + 0.42, FRONT - 0.035] });
  mk(rbox(1.58, 0.28, 0.04, 3, 0.04), pbr({ color: 0x0f1014, rough: 0.5 }), spk, { p: [0, LIFT + 0.42, FRONT - 0.045] });
  mk(rbox(0.42, 0.07, 0.015, 2, 0.006), satin, spk, { p: [0, LIFT + 2.78, FRONT + 0.005] });

  if (await step()) return null;
  // CDs: jewel cases, a stack and a few standing. Clear shell, black tray, booklet and a printed spine with the artist.
  const cds = grp(root, { p: [-9.7, TOP, 1.3], r: [0, 0.35, 0], name: 'cds' });
  const shellMat = pbr({ color: 0xf2f6ff, rough: 0.04, alpha: 0.22, cc: 1, noDepth: true });
  const edgeTex = canvasTex(64, 32, (g, w, h) => { g.fillStyle = '#0b0b0e'; g.fillRect(0, 0, w, h); g.fillStyle = '#d9d4c8'; g.fillRect(0, 0, w, h * 0.22); g.fillStyle = '#26262c'; g.fillRect(0, h * 0.22, w, h * 0.06); });
  const edgeMat = pbr({ map: edgeTex, rough: 0.45 }), trayMat = pbr({ color: 0x0b0b0e, rough: 0.4 });
  const spineCds = ['#e9e4d8', '#15161c', '#b8432f', '#2f4a6a', '#d8b25a', '#3f5e46', '#f0efe9', '#5a2f4e', '#1d2b3a'];
  const cdSpines = [];
  function paintSpine(d) {
    const n = decoNames.length, nm = n ? decoNames[d.i % n] : null, c = d.tex.getContext(), w = d.w, h = d.h;
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.fillStyle = d.bg; c.fillRect(0, 0, w, h);
    const artist = (nm?.artist || 'Streyn').toUpperCase(), title = nm?.title || '';
    c.fillStyle = d.ink; c.textBaseline = 'middle';
    let fs = 24; c.font = `800 ${fs}px ${SANS}`;
    const maxW = w - 110; let aw = c.measureText(artist).width;
    while (aw > maxW * 0.7 && fs > 14) { fs--; c.font = `800 ${fs}px ${SANS}`; aw = c.measureText(artist).width; }
    c.fillText(artist, 26, h / 2 + 1, maxW * 0.7);
    if (title) { c.globalAlpha = 0.72; c.font = `500 ${Math.round(fs * 0.85)}px ${SANS}`; c.fillText(title, 26 + Math.min(aw, maxW * 0.7) + 16, h / 2 + 1, Math.max(0, maxW - Math.min(aw, maxW * 0.7) - 16)); }
    c.globalAlpha = 0.55; c.fillRect(w - 66, 12, 40, 16); c.globalAlpha = 1;
    d.tex.update(true);
  }
  function jewelCase(i, parent, o) {
    const g = grp(parent, o);
    const bg = spineCds[i % spineCds.length], ink = /^#(1|2|3|5)/.test(bg) ? '#efe9dc' : '#1a1a1e';
    const spine = new DynamicTexture('sp' + i, { width: 512, height: 40 }, scene, true, Texture.TRILINEAR_SAMPLINGMODE); spine.anisotropicFilteringLevel = 8;
    const d = { i: i + 2, tex: spine, w: 512, h: 40, bg, ink }; cdSpines.push(d); paintSpine(d);
    const sp = pbr({ map: spine, rough: 0.5 });
    const top = decoMat(i + 2, { rough: 0.4 });
    mk(box(1.36, 0.1, 1.2), [edgeMat, edgeMat, top, trayMat, sp, edgeMat], g, { cast: true });
    mk(box(1.4, 0.13, 1.25), shellMat, g, { dyn: true }).alphaIndex = 2;
    mk(box(1.4, 0.022, 0.03), trayMat, g, { p: [0, 0.052, 0.62] });
    return g;
  }
  for (let i = 0; i < 9; i++) jewelCase(i, cds, { p: [(rnd() - 0.5) * 0.1, 0.065 + i * 0.132, (rnd() - 0.5) * 0.08], r: [0, (rnd() - 0.5) * 0.14, 0] });
  for (let i = 0; i < 3; i++) jewelCase(i + 9, cds, { p: [1.95 + i * 0.16, 0.63, 0.45 - i * 0.12], r: [Math.PI / 2 - 0.05, -0.3, 0.04 * i], order: 'YXZ' });
  document.fonts?.ready.then(() => { if (!disposed) cdSpines.forEach(paintSpine); });
  mk(cyl(0.6, 0.6, 0.012, 64), pbr({ color: 0xd8dbe6, rough: 0.15, metal: 1 }), root, { p: [-10.75, TOP + 0.007, -0.1], name: 'disc' });
  mk(cyl(0.22, 0.22, 0.014, 48), decoMat(0, { rough: 0.5 }), root, { p: [-10.75, TOP + 0.008, -0.1] });
  mk(cyl(0.05, 0.05, 0.016, 24), pbr({ color: 0x2a2018, rough: 0.7 }), root, { p: [-10.75, TOP + 0.009, -0.1] });

  if (await step()) return null;
  // floor shelf full of records, with an amplifier on top
  const SHX = 17.6, SHZ = -1.4;
  const shelf = grp(root, { p: [SHX, FLOOR, SHZ], r: [0, -0.25, 0], name: 'shelf' });
  const shelfMat = pbr({ color: 0xe8e2d6, rough: 0.6 });
  const plank = (w, h, d, x, y, z) => mk(box(w, h, d), shelfMat, shelf, { p: [x, y, z], cast: true });
  const CW = 3.7, SW = CW * 2 + 0.3 * 3, SH_H = CW * 2 + 0.3 * 3;
  for (let i = 0; i < 3; i++) { plank(SW, 0.3, 3.8, 0, 0.15 + i * (CW + 0.3), 0); plank(0.3, SH_H, 3.8, -SW / 2 + 0.15 + i * (CW + 0.3), SH_H / 2, 0); }
  mk(plane(SW, SH_H), pbr({ color: 0x1b1d26, rough: 0.9 }), shelf, { p: [0, SH_H / 2, -1.85] });
  const recPool = Array.from({ length: 12 }, (_, k) => decoMat(k + 5, { rough: 0.7 }));
  const recMat = () => recPool[Math.floor(rnd() * recPool.length)];
  const spineSet = [['#ecebe6', '#1c1c20'], ['#f4f2ec', '#b23a2a'], ['#141417', '#d9d6cf'], ['#1d1d22', '#e6b84a'], ['#c9a27a', '#2a1c12'], ['#d8cdb8', '#2a2a2e'], ['#26354f', '#e9e4d8'], ['#7a2f2a', '#f0e6d2'], ['#e9e4d8', '#3a5a40'], ['#2f4a3a', '#e9e4d8'], ['#f0d9a8', '#3a2a1a'], ['#101012', '#8fb8d8']];
  const words = ['SLOW BLOOM', 'NIGHT DRIVE', 'LOW TIDE', 'NORTHBOUND', 'AFTERGLOW', 'VELVET HOURS', 'PAPER PLANES', 'GLASS CITY', 'SOLACE UNIT', 'MIDNIGHT', 'JUNO PARK', 'SUNDAY ROOM'];
  const spineTex = (i, flat) => canvasTex(flat ? 512 : 24, flat ? 24 : 512, (g, w, h) => {
    const [bg, ink] = spineSet[i % spineSet.length];
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,.18)'; flat ? (g.fillRect(0, 0, w, 2), g.fillRect(0, h - 2, w, 2)) : (g.fillRect(0, 0, 2, h), g.fillRect(w - 2, 0, 2, h));
    if (!flat) { g.translate(w / 2, h / 2); g.rotate(Math.PI / 2); g.translate(-h / 2, -w / 2); }
    const L = flat ? w : h, S = flat ? h : w;
    g.fillStyle = ink; g.font = `700 ${Math.round(S * 0.5)}px ${SANS}`; g.textBaseline = 'middle';
    g.fillText(words[i % words.length], L * 0.08, S / 2 + 1);
    g.globalAlpha = 0.7; g.font = `500 ${Math.round(S * 0.38)}px "JetBrains Mono", monospace`; g.textAlign = 'right'; g.fillText('LP-' + (1000 + i * 37), L * 0.94, S / 2 + 1);
  });
  const spinesV = spineSet.map((_, i) => pbr({ map: spineTex(i, false), rough: 0.8 }));
  const spinesH = spineSet.map((_, i) => pbr({ map: spineTex(i + 5, true), rough: 0.8 }));
  const RS = 3.4, unitBox = box(1, 1, 1);
  const rec = (th, x, y, z, rx = 0, ry = 0, rz = 0, flat = false) => {
    const m = recMat(), sp = (flat ? spinesH : spinesV)[Math.floor(rnd() * spineSet.length)];
    const mats = flat ? [sleeveSide, sleeveSide, m, sleeveSide, sp, sleeveSide] : [m, m, sleeveSide, sleeveSide, sp, sleeveSide];
    return mk(unitBox, mats, shelf, { p: [x, y, z], r: [rx, ry, rz], s: flat ? [RS, th, RS] : [th, RS, RS], cast: true });
  };
  const row = (x0, x1, y0, leanEnd) => {
    let x = x0;
    while (x < x1) {
      const th = 0.035 + rnd() * 0.035 + (rnd() < 0.12 ? 0.04 : 0), lean = leanEnd && x > x1 - 0.7 && rnd() < 0.5 ? 0.2 : 0;
      rec(th, x + th / 2 + (lean ? RS / 2 * Math.sin(lean) : 0), y0 + RS / 2 * Math.cos(lean) + 0.01, (rnd() - 0.5) * 0.12, 0, 0, -lean);
      x += th + 0.006; if (lean) break;
    }
  };
  const pile = (cx, y0, n) => { let y = y0; for (let i = 0; i < n; i++) { const th = 0.06 + rnd() * 0.03; rec(th, cx + (rnd() - 0.5) * 0.12, y + th / 2, (rnd() - 0.5) * 0.1, 0, (rnd() - 0.5) * 0.12, 0, true); y += th + 0.004; } };
  for (let cx = 0; cx < 2; cx++) for (let cy = 0; cy < 2; cy++) {
    const x0 = -SW / 2 + 0.3 + cx * (CW + 0.3), y0 = 0.3 + cy * (CW + 0.3), k = cx + cy * 2;
    if (k === 0) row(x0 + 0.04, x0 + CW - 0.1, y0, true);
    else if (k === 1) pile(x0 + CW / 2, y0, 8);
    else if (k === 2) row(x0 + 0.04, x0 + CW * 0.55, y0, true);
    else {
      pile(x0 + CW / 2, y0, 3);
      mk(box(RS, RS, 0.05), [sleeveSide, sleeveSide, sleeveSide, sleeveSide, decoMat(3, { rough: 0.7 }), sleeveSide], shelf, { p: [x0 + CW / 2, y0 + 0.24 + RS / 2 * Math.cos(0.12), -0.2], r: [-0.12, 0, 0], cast: true });
    }
  }
  if (await step()) return null;
  // amplifier with glowing VU meters
  mk(rbox(6.2, 1.35, 3.2, 3, 0.06), pbr({ color: 0xb9bcc6, rough: 0.32, metal: 1 }), shelf, { p: [0, SH_H + 0.68, 0], cast: true });
  const vuTex = canvasTex(256, 128, (g, w, h) => {
    g.fillStyle = '#f3d9a4'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#2a1d10'; g.lineWidth = 2;
    for (let i = 0; i <= 12; i++) { const a = -0.9 + (i / 12) * 1.8; g.beginPath(); g.moveTo(w / 2 + Math.sin(a) * 90, h - 8 - Math.cos(a) * 90); g.lineTo(w / 2 + Math.sin(a) * (i % 3 ? 100 : 108), h - 8 - Math.cos(a) * (i % 3 ? 100 : 108)); g.stroke(); }
    g.fillStyle = '#b3261e'; g.fillRect(w / 2 + 48, 12, 30, 6);
    g.fillStyle = '#2a1d10'; g.font = '600 18px sans-serif'; g.fillText('VU', w / 2 - 12, h - 30);
  });
  const vuMat = pbr({ map: vuTex, emissive: 0xffb45a, emissiveMap: vuTex, ei: 0.9 });
  const needles = [], needleMat = led(0x1a1208);
  for (const x of [-1.6, 1.6]) {
    mk(plane(1.8, 0.9), vuMat, shelf, { p: [x, SH_H + 0.72, 1.61] });
    const nd = mk(move(box(0.02, 0.62, 0.01), 0, 0.31, 0), needleMat, shelf, { p: [x, SH_H + 0.3, 1.62], dyn: true }); needles.push(nd);
  }
  for (const x of [-2.75, 2.75]) mk(cyl(0.22, 0.22, 0.2, 32), metal, shelf, { p: [x, SH_H + 0.68, 1.68], r: [Math.PI / 2, 0, 0] });

  // headphones on a stand: band on the saddle, yokes hold the cups, pads face inwards
  const phones = grp(root, { p: [11.3, TOP, 0.8], r: [0, -0.9, 0], name: 'phones' });
  const black = pbr({ color: 0x15161c, rough: 0.45, metal: 0.3 });
  const leather = pbr({ color: 0x24252c, rough: 0.85, sheen: 0.4, sheenColor: 0x9a9aa8 });
  mk(cyl(0.62, 0.7, 0.1, 48), black, phones, { p: [0, 0.05, 0], cast: true });
  rod(V(0, 0.1, 0), V(0, 2.9, 0), 0.055, metal, phones);
  mk(capsule(0.07, 0.7), black, phones, { p: [0, 2.93, 0], r: [0, 0, Math.PI / 2] });
  const BR = 0.98, BY = 3.0 + 0.09 - BR;
  mk(torus(BR, 0.075, 16, 64, Math.PI), black, phones, { p: [0, BY, 0], cast: true });
  mk(torus(BR - 0.1, 0.06, 12, 48, Math.PI * 0.62), leather, phones, { p: [0, BY, 0], r: [0, 0, Math.PI * 0.19] });
  const ringMats = [];
  for (const x of [-1, 1]) {
    rod(V(x * BR, BY + 0.02, 0), V(x * 1.06, BY - 0.42, 0), 0.04, metal, phones);
    mk(torus(0.5, 0.035, 8, 32, Math.PI), metal, phones, { p: [x * 1.06, BY - 0.92, 0], r: [0, Math.PI / 2, 0] });
    mk(cyl(0.46, 0.5, 0.26, 40), black, phones, { p: [x * 1.12, BY - 0.92, 0], r: [0, 0, (x * Math.PI) / 2], cast: true });
    mk(torus(0.34, 0.11, 12, 32), leather, phones, { p: [x * 0.9, BY - 0.92, 0], r: [0, Math.PI / 2, 0], cast: true });
    const rm = led(accentCol); ringMats.push(rm);
    mk(torus(0.44, 0.018, 8, 48), rm, phones, { p: [x * 1.255, BY - 0.92, 0], r: [0, Math.PI / 2, 0], name: 'glow' });
  }

  if (await step()) return null;
  // coffee mug and cassettes next to the deck
  const mug = grp(root, { p: [-3.7, TOP, 1.6], name: 'mug' });
  const ceramic = pbr({ color: 0xece6dc, rough: 0.35, cc: 0.4, ccRough: 0.1 });
  mk(lathe([[0, 0], [0.34, 0], [0.37, 0.02], [0.385, 0.06], [0.42, 0.9], [0.423, 0.935], [0.412, 0.955], [0.395, 0.95], [0.38, 0.92], [0.355, 0.14], [0.33, 0.11], [0, 0.11]], 56), ceramic, mug, { cast: true });
  mk(circle(0.372, 40), pbr({ color: 0x2a1609, rough: 0.3 }), mug, { p: [0, 0.8, 0], r: [-Math.PI / 2, 0, 0] });
  mk(torus(0.2, 0.055, 14, 32, Math.PI), ceramic, mug, { p: [0.4, 0.5, 0], r: [0, 0, -Math.PI / 2], cast: true });
  // steam: soft round wisps that rise and fade
  const puffTex = canvasTex(64, 64, (g, w) => { const r = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.5, 'rgba(255,255,255,.35)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, w, w); });
  const steam = Array.from({ length: 6 }, () => { const m = decal(puffTex, 0xffffff, { alpha: 0 }); return bill(m, 0.3, 0.4, mug, [0, 1, 0]); });
  const tapes = grp(root, { p: [-3.85, TOP, -2.4], r: [0, 0.5, 0], name: 'tapes' });
  const lblMat = pbr({ color: 0xf1ead8, rough: 0.8 });
  for (let i = 0; i < 4; i++) {
    const h = rnd(), l = 0.3 + rnd() * 0.3;
    const shellM = pbr({ color: hslHex(h, 0.35, l), rough: 0.4, cc: 0.3, ccRough: 0.2 });
    mk(box(1.3, 0.16, 0.84), [shellM, shellM, lblMat, shellM, shellM, shellM], tapes, { p: [(rnd() - 0.5) * 0.1, 0.08 + i * 0.165, 0], r: [0, (rnd() - 0.5) * 0.3, 0], cast: true });
  }

  // record ledge on the wall with three sleeves
  mk(box(12, 0.18, 0.7), oakMat, root, { p: [12.0, 3.8, WALL + 0.35], cast: true });
  mk(box(12, 0.3, 0.06), oakMat, root, { p: [12.0, 3.95, WALL + 0.68] });
  for (let i = 0; i < 3; i++) mk(box(3.4, 3.4, 0.05), [sleeveSide, sleeveSide, sleeveSide, sleeveSide, decoMat(i * 2 + 1, { rough: 0.7 }), sleeveSide], root, { p: [8.2 + i * 3.8, 3.89 + 1.7, WALL + 0.32], r: [-0.1, 0, 0], cast: true });

  // round rug
  const rugTex = canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = '#1d1a24'; g.beginPath(); g.arc(w / 2, h / 2, w / 2, 0, TAU); g.fill();
    for (let r = 40; r < w / 2; r += 34) { g.strokeStyle = `rgba(255,255,255,${0.03 + (r % 68 ? 0.03 : 0)})`; g.lineWidth = 10; g.beginPath(); g.arc(w / 2, h / 2, r, 0, TAU); g.stroke(); }
    for (let i = 0; i < 20000; i++) { g.fillStyle = `rgba(0,0,0,${rnd() * 0.15})`; g.fillRect(rnd() * w, rnd() * h, 1, 1); }
  });
  mk(circle(9, 64), pbr({ map: rugTex, rough: 1, normal: weaveN, nl: 0.3 }), root, { p: [2, FLOOR + 0.02, 8], r: [-Math.PI / 2, 0, 0] });

  // framed prints on the wall
  const frameM = pbr({ color: 0x0b0c10, rough: 0.5 });
  mk(box(5.2 * 0.82, 5.2 * 0.82, 0.15), frameM, root, { p: [-6.9, 5.3, WALL + 0.08], cast: true });
  mk(plane(3.45, 3.45), decoMat(0, { rough: 0.6 }), root, { p: [-6.9, 5.3, WALL + 0.17] });
  mk(box(2.5, 2.5, 0.12), frameM, root, { p: [-10.4, 4.9, WALL + 0.07] });
  mk(plane(2.05, 2.05), decoMat(5, { rough: 0.6 }), root, { p: [-10.4, 4.9, WALL + 0.14] });

  // warm floor lamp on the left
  const LX = -14.2, LZ = -2.4;
  const lamp = new PointLight('lamp', V(LX, 4.2, LZ), scene); lamp.diffuse = lin(0xffa860); lamp.range = 30;
  const lampShadeMat = pbr({ color: 0xf2dfc4, emissive: 0xffb36b, ei: 0.8, double: true, rough: 0.9 });
  mk(cyl(0.7, 1.1, 1.3, 32, true), lampShadeMat, root, { p: [LX, 4.6, LZ], name: 'glow' });
  rod(V(LX, FLOOR, LZ), V(LX, 4.0, LZ), 0.05, metal, root);
  mk(cyl(0.7, 0.8, 0.12, 40), black, root, { p: [LX, FLOOR + 0.06, LZ], cast: true });

  if (await step()) return null;
  // ════ the cozy part: window, candles, lights, plants, chair, books, the queue on a line ════
  const glowTex = canvasTex(64, 64, (g, w) => { const r = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,.45)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, w, w); });
  const glowSprite = (col, s, op, parent, p) => bill(decal(glowTex, col, { alpha: op, add: true, fog: false }), s, s, parent, p);
  const flames = [];

  // a big three-pane window: the forest outside, its sky, sun, moon, snow and rain follow the light scene
  const WX = 1.2, WY = 5.9, WW = 8.4, WH = 5.2;
  const winMat = new ShaderMaterial('win', scene, { vertex: 'roomWindow', fragment: 'roomWindow' }, { attributes: ['position', 'uv'], uniforms: ['worldViewProjection', 'time', 'sky0', 'sky1', 'sunK', 'moonK', 'snowK', 'rainK', 'starK', 'mistK', 'aspect'] });
  winMat.setFloat('aspect', WW / WH);
  mk(plane(WW, WH), winMat, root, { p: [WX, WY, WALL + 0.03], name: 'window' }).receiveShadows = false;
  const frameMat = pbr({ map: oak, color: 0x6a4a34, rough: 0.6 });
  const wbar = (w, h, x, y, d = 0.3) => mk(box(w, h, d), frameMat, root, { p: [x, y, WALL + d / 2], cast: true });
  wbar(WW + 0.6, 0.3, WX, WY + WH / 2 + 0.15); wbar(WW + 0.6, 0.3, WX, WY - WH / 2 - 0.15); wbar(0.3, WH, WX - WW / 2 - 0.15, WY); wbar(0.3, WH, WX + WW / 2 + 0.15, WY);
  wbar(0.14, WH, WX - WW / 6, WY, 0.18); wbar(0.14, WH, WX + WW / 6, WY, 0.18); wbar(WW, 0.12, WX, WY + WH / 4, 0.16);
  mk(rbox(WW + 1.2, 0.2, 1.0, 3, 0.05), frameMat, root, { p: [WX, WY - WH / 2 - 0.35, WALL + 0.5], cast: true });
  const SILL = WY - WH / 2 - 0.25;
  // a soft beam of light from the window
  const beamTex = canvasTex(64, 256, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(255,255,255,.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); const sx = g.createLinearGradient(0, 0, w, 0); sx.addColorStop(0, 'rgba(0,0,0,1)'); sx.addColorStop(0.2, 'rgba(0,0,0,0)'); sx.addColorStop(0.8, 'rgba(0,0,0,0)'); sx.addColorStop(1, 'rgba(0,0,0,1)'); g.globalCompositeOperation = 'destination-out'; g.fillStyle = sx; g.fillRect(0, 0, w, h); });
  const beamMat = decal(beamTex, 0x6f86c8, { alpha: 0.06, add: true });
  mk(move(plane(WW * 0.9, 9), 0, -4.5, 0), beamMat, root, { p: [WX, WY + WH / 2 - 0.2, WALL + 0.2], r: [-0.62, 0, 0], dyn: true }).receiveShadows = false;

  if (await step()) return null;
  // candles: a tray on the sideboard, two on the window sill; flames flicker, one warm light
  const wax = pbr({ color: 0xf1e3c8, rough: 0.55, emissive: 0xff9a40, ei: 0.05, sheen: 0.3, sheenColor: 0xffd9a0 });
  const flameTex = canvasTex(64, 128, (g, w, h) => { const r = g.createRadialGradient(w / 2, h * 0.68, 2, w / 2, h * 0.6, h * 0.5); r.addColorStop(0, 'rgba(255,250,230,1)'); r.addColorStop(0.25, 'rgba(255,190,90,.95)'); r.addColorStop(0.6, 'rgba(255,110,30,.35)'); r.addColorStop(1, 'rgba(255,80,0,0)'); g.fillStyle = r; g.beginPath(); g.ellipse(w / 2, h * 0.62, w * 0.3, h * 0.42, 0, 0, TAU); g.fill(); });
  const wickMat = led(0x141010);
  function candle(parent, x, z, hgt, rad) {
    mk(cyl(rad, rad * 1.02, hgt, 28), wax, parent, { p: [x, hgt / 2, z], cast: true });
    mk(cyl(0.012, 0.012, 0.08, 6), wickMat, parent, { p: [x, hgt + 0.04, z] });
    const fm = decal(flameTex, 0xffffff, { add: true, fog: false, glow: lin(0xffffff).scale(3) });
    const fl = bill(fm, 0.16, 0.34, parent, [x, hgt + 0.2, z]); fl.name = 'glow';
    const halo = glowSprite(0xff9a45, 1.1, 0.35, parent, [x, hgt + 0.2, z]);
    flames.push({ fl, halo, s: rnd() * 10 });
  }
  const candles = grp(root, { p: [4.75, TOP, -2.75], name: 'candles' });
  mk(cyl(0.72, 0.72, 0.05, 40), pbr({ color: 0x8a6a3c, rough: 0.3, metal: 0.9 }), candles, { p: [0, 0.025, 0] });
  candle(candles, -0.25, 0.12, 1.3, 0.22); candle(candles, 0.3, -0.18, 0.85, 0.2); candle(candles, 0.22, 0.38, 0.5, 0.16);
  const sillC = grp(root, { p: [WX, SILL, WALL + 0.55] });
  candle(sillC, -2.4, 0, 0.55, 0.16); candle(sillC, -2.0, 0.12, 0.35, 0.14);
  const candleLight = new PointLight('candle', V(4.75, TOP + 1.9, -2.3), scene); candleLight.diffuse = lin(0xff9440); candleLight.range = 10; candleLight.specular = lin(0xff9440).scale(0.5);

  // ── the fireplace on the left: a stone chimney breast up to the beam, an oak mantel, logs on a grate and a real fire.
  // The fire is one shader on two crossed cards (no sprites) and the room's main warm light at night.
  const FX = -20.4, FW = 7.2, FD = 1.8, FO = 3.8, FHt = 3.4, FZ = WALL + FD; // centre, width, depth, opening, opening height, front
  // fieldstone: irregular courses of grey-brown stones, each with its own light side and dark lower edge, deep joints
  const stoneC = (() => { const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d'), w = 512, h = 512;
    g.fillStyle = '#1c1814'; g.fillRect(0, 0, w, h);
    const st = (x, y, sw, rh, hue, l) => {
      const pts = [], n = 9;
      for (let i = 0; i < n; i++) { const a = (i / n) * TAU, rx = sw / 2 - 3 - rnd() * 4, ry = rh / 2 - 3 - rnd() * 4; pts.push([x + sw / 2 + Math.cos(a) * rx * (0.92 + Math.abs(Math.cos(a)) * 0.1), y + rh / 2 + Math.sin(a) * ry * (0.9 + Math.abs(Math.sin(a)) * 0.12)]); }
      const gr = g.createLinearGradient(x, y, x + sw * 0.3, y + rh);
      gr.addColorStop(0, `hsl(${hue},${7 + rnd() * 8}%,${l + 8}%)`); gr.addColorStop(0.55, `hsl(${hue},9%,${l}%)`); gr.addColorStop(1, `hsl(${hue},10%,${l - 9}%)`);
      g.fillStyle = gr; g.beginPath(); pts.forEach(([px, py], i) => (i ? g.lineTo(px, py) : g.moveTo(px, py))); g.closePath(); g.fill();
    };
    for (let y = -10; y < h; ) {
      const rh = 30 + rnd() * 34; let x = -rnd() * 60;
      while (x < w + 60) {
        const sw = 40 + rnd() * 90, hue = 22 + rnd() * 22, l = 28 + rnd() * 20, yy = y + (rnd() - 0.5) * 6;
        st(x, yy, sw, rh, hue, l); if (x + sw > w) st(x - w, yy, sw, rh, hue, l); if (x < 0) st(x + w, yy, sw, rh, hue, l);
        x += sw - 2;
      }
      y += rh - 2;
    }
    const id = g.getImageData(0, 0, w, h), d = id.data;
    for (let q = 0; q < d.length; q += 4) { const v = (rnd() - 0.5) * 18; d[q] += v; d[q + 1] += v; d[q + 2] += v; }
    g.putImageData(id, 0, 0);
    return c; })();
  const stoneD = detailCanvases(stoneC, { strength: 5, rough: [0.7, 0.95], size: det });
  const stoneT = canvasTex(stoneC, 0, null, [0.7, 1.9]);
  const stone = pbr({ map: stoneT, normal: canvasTex(stoneD.normal, 0, null, [0.7, 1.9], { linear: true }), nl: 1, roughMap: canvasTex(stoneD.rough, 0, null, [0.7, 1.9], { linear: true }) });
  const stoneS = pbr({ map: share(stoneT), normal: canvasTex(stoneD.normal, 0, null, [0.3, 0.45], { linear: true }), nl: 1, rough: 0.88 });
  stoneS.albedoTexture.uScale = 0.3; stoneS.albedoTexture.vScale = 0.45;
  const jamb = (FW - FO) / 2, upY = FLOOR + FHt + 0.5, upH = 12.05 - upY;
  // jambs left and right of the opening, the breast above the mantel up to the beam
  for (const sx of [-1, 1]) mk(box(jamb, FHt, FD), stoneS, root, { p: [FX + sx * (FO / 2 + jamb / 2), FLOOR + FHt / 2, WALL + FD / 2], cast: true });
  mk(box(FW - 0.4, upH, FD - 0.3), stone, root, { p: [FX, upY + upH / 2, WALL + (FD - 0.3) / 2], cast: true });
  mk(box(FO, 0.5, FD - 0.2), stoneS, root, { p: [FX, FLOOR + FHt + 0.25, WALL + (FD - 0.2) / 2], cast: true });
  // the firebox: soot black inside, a hearth slab in front
  const soot = pbr({ color: 0x0d0b0a, rough: 0.95 });
  mk(box(FO, FHt, 0.1), soot, root, { p: [FX, FLOOR + FHt / 2, WALL + 0.06] });
  for (const sx of [-1, 1]) mk(box(0.1, FHt, FD - 0.1), soot, root, { p: [FX + sx * (FO / 2 - 0.05), FLOOR + FHt / 2, WALL + FD / 2] });
  mk(box(FO, 0.1, FD - 0.1), soot, root, { p: [FX, FLOOR + FHt - 0.05, WALL + FD / 2] });
  mk(rbox(FW + 1.4, 0.32, 3.6, 3, 0.06), pbr({ color: 0x3a3632, rough: 0.6, normal: canvasTex(stoneD.normal, 0, null, [2, 1], { linear: true }), nl: 0.4 }), root, { p: [FX, FLOOR + 0.16, WALL + 1.8], cast: true });
  // oak mantel: a thick old beam
  mk(rbox(FW + 1.0, 0.55, FD + 0.7, 3, 0.06), pbr({ map: oak, color: 0x7a5236, roughMap: oakR, normal: oakN, nl: 0.7 }), root, { p: [FX, FLOOR + FHt + 0.78, WALL + (FD + 0.7) / 2], cast: true });
  const MANTEL = FLOOR + FHt + 1.05;
  // a cast-iron grate with logs, glowing embers beneath
  const iron = pbr({ color: 0x15130f, rough: 0.55, metal: 0.8 });
  const gz = WALL + 0.95;
  for (const sx of [-1, 1]) { rod(V(FX + sx * 1.1, FLOOR + 0.32, gz + 0.55), V(FX + sx * 1.1, FLOOR + 0.75, gz + 0.62), 0.05, iron, root); rod(V(FX + sx * 1.1, FLOOR + 0.5, gz - 0.55), V(FX + sx * 1.1, FLOOR + 0.5, gz + 0.6), 0.04, iron, root); }
  for (let i = 0; i < 5; i++) rod(V(FX - 1.3, FLOOR + 0.5, gz - 0.45 + i * 0.24), V(FX + 1.3, FLOOR + 0.5, gz - 0.45 + i * 0.24), 0.025, iron, root, { cast: false });
  const barkC = canvasTex(128, 128, (g, w) => { g.fillStyle = '#3b2818'; g.fillRect(0, 0, w, w); for (let i = 0; i < 90; i++) { g.strokeStyle = `rgba(${rnd() < 0.5 ? '20,12,6' : '110,80,50'},${0.2 + rnd() * 0.3})`; g.lineWidth = 1 + rnd() * 2; const x = rnd() * w; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + rnd() * 6 - 3, w); g.stroke(); } }, [1, 2]);
  const bark = pbr({ map: barkC, rough: 0.95 });
  const charM = pbr({ color: 0x1a120c, rough: 0.9, emissive: 0xff5a14, ei: 0.25 });
  const endGrain = pbr({ color: 0xb08a5e, rough: 0.9 });
  const logAt = (parent, x, y, z, ry, len, r, cap = charM) => mk(cyl(r, r * 0.95, len, 14), [bark, cap, cap], parent, { p: [x, y, z], r: [Math.PI / 2, ry, 0], order: 'YXZ', cast: true });
  logAt(root, FX - 0.35, FLOOR + 0.8, gz, 0.35, 2.4, 0.24); logAt(root, FX + 0.4, FLOOR + 0.82, gz + 0.05, -0.4, 2.3, 0.22); logAt(root, FX, FLOOR + 1.18, gz - 0.1, 0.05, 2.0, 0.2);
  const emberMat = led(0xff4a10, 1.4);
  mk(circle(1.25, 24, (x, y) => [x, y * 0.55, 0]), emberMat, root, { p: [FX, FLOOR + 0.36, gz], r: [-Math.PI / 2, 0, 0], name: 'embers', dyn: true }).receiveShadows = false;
  const fireMat = new ShaderMaterial('fire', scene, { vertex: 'roomFire', fragment: 'roomFire' }, { attributes: ['position', 'uv'], uniforms: ['worldViewProjection', 'time', 'k', 'seed', 'lite'], needAlphaBlending: true });
  fireMat.alphaMode = Constants.ALPHA_ADD; fireMat.disableDepthWrite = true; fireMat.backFaceCulling = false; fireMat.setFloat('k', 1); fireMat.setFloat('time', 0); fireMat.setFloat('lite', tier ? 0 : 1);
  const fireCards = [];
  // weak devices: one card (the fire fills much of the screen in its shots)
  for (const [ry, sx, seed] of tier ? [[0.5, -0.15, 0], [-0.5, 0.15, 7.3], [0, 0, 3.1]] : [[0, 0, 0]]) {
    const m = new Mesh('fireCard' + meshN++, scene); plane(2.9, 2.5).applyToMesh(m, false);
    m.material = seed ? fireMat.clone('fire' + seed) : fireMat; m.material.setFloat('seed', seed);
    m.position.set(FX + sx, FLOOR + 0.55 + 1.25, gz + (ry ? 0 : 0.25)); m.rotationQuaternion = E(0, ry, 0); m.parent = root; m.isPickable = false;
    fireCards.push(m);
  }
  const fireGlow = glowSprite(0xff8a3a, 3, 0.35, root, [FX, FLOOR + 1.3, FZ + 0.2]);
  fireLight.position.set(FX, FLOOR + 1.8, FZ + 1.2); fireLight.diffuse = lin(0xff9a48); fireLight.range = 34; fireLight.specular = lin(0xff9a48).scale(0.3);
  // on the mantel: candles in brass holders, two records leaning on the stone, a little stack of books
  const mantelG = grp(root, { p: [FX, MANTEL, WALL + 1.3], name: 'mantel' });
  mk(cyl(0.3, 0.36, 0.14, 24), pbr({ color: 0xb08850, rough: 0.3, metal: 1 }), mantelG, { p: [2.6, 0.07, 0.2] });
  candle(mantelG, 2.6, 0.2, 1.1, 0.17); candle(mantelG, 3.1, -0.1, 0.7, 0.15); candle(mantelG, -3.1, 0.15, 0.55, 0.15);
  for (let i = 0; i < 2; i++) mk(box(2.6, 2.6, 0.05), [sleeveSide, sleeveSide, sleeveSide, sleeveSide, decoMat(i * 4 + 2, { rough: 0.7 }), sleeveSide], mantelG, { p: [-0.9 + i * 1.7, 1.28, -0.45 + i * 0.12], r: [-0.16, i ? -0.08 : 0.06, 0], cast: true });
  ['#6b3a2a', '#c9b48f', '#2f3a33'].forEach((c, i) => mk(rbox(1.3 - i * 0.1, 0.22, 0.95, 2, 0.03), pbr({ color: c, rough: 0.8 }), mantelG, { p: [-2.6, 0.11 + i * 0.22, 0.1], r: [0, (i - 1) * 0.12, 0], cast: true }));
  // a stack of split logs on the hearth
  const logsG = grp(root, { p: [FX - FW / 2 + 0.3, FLOOR + 0.32, WALL + 2.6], name: 'logpile' });
  [[0, 0.22, 0], [0.48, 0.22, 0.05], [0.96, 0.22, -0.03], [0.24, 0.62, 0.02], [0.72, 0.62, -0.02], [0.48, 1.0, 0]].forEach(([x, y, z], i) => logAt(logsG, x - 0.5, y, z, Math.PI / 2 + (rnd() - 0.5) * 0.1, 1.6 + rnd() * 0.2, 0.22, endGrain));

  // table lamp at the right end of the sideboard
  const tl = grp(root, { p: [11.7, TOP, -3.2], name: 'tl' });
  const brass = pbr({ color: 0xb08850, rough: 0.3, metal: 1 });
  mk(lathe([[0, 0], [0.55, 0], [0.55, 0.06], [0.38, 0.22], [0.12, 0.36], [0.08, 0.5], [0, 0.5]], 40), brass, tl, { cast: true });
  rod(V(0, 0.5, 0), V(0, 2.0, 0), 0.04, brass, tl);
  const tlShadeMat = pbr({ color: 0xe9d4b0, emissive: 0xffa458, ei: 0.75, double: true, rough: 0.9 });
  mk(cyl(0.55, 0.85, 0.95, 40, true), tlShadeMat, tl, { p: [0, 2.25, 0], name: 'glow' });
  const tlGlow = glowSprite(0xffb066, 3.2, 0.25, tl, [0, 2.1, 0]);
  const tableLight = new PointLight('table', V(11.6, TOP + 2.0, -2.6), scene); tableLight.diffuse = lin(0xffa862); tableLight.range = 16;

  // books with a little plant on top
  const books = grp(root, { p: [-10.0, TOP, -2.7], r: [0, 0.12, 0], name: 'books' });
  const bookCols = ['#6b2f2a', '#2c4a3e', '#c9b48a', '#273450', '#7a5a2e', '#3b2d3f'];
  const pagesMat = pbr({ color: 0xe9dfc9, rough: 0.9 });
  let by = 0;
  for (let i = 0; i < 4; i++) {
    const bw = 1.9 - i * 0.12 + rnd() * 0.1, bh = 0.22 + rnd() * 0.1, bd = 1.35 - i * 0.05;
    const cover = pbr({ color: bookCols[i % bookCols.length], rough: 0.75 });
    mk(rbox(bw, bh, bd, 2, 0.02), [cover, cover, cover, cover, pagesMat, cover], books, { p: [(rnd() - 0.5) * 0.12, by + bh / 2, 0], r: [0, (rnd() - 0.5) * 0.2, 0], cast: true }); by += bh;
  }
  if (await step()) return null;
  // leaves painted in detail; `split` cuts monstera slits
  function leafTexture(c0, c1, rib, { split = false, blade = false } = {}) {
    return canvasTex(256, 512, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      const outline = () => { g.beginPath(); if (blade) { g.moveTo(w * 0.5, 0); g.bezierCurveTo(w * 0.86, h * 0.25, w * 0.82, h * 0.8, w * 0.62, h); g.lineTo(w * 0.38, h); g.bezierCurveTo(w * 0.18, h * 0.8, w * 0.14, h * 0.25, w * 0.5, 0); } else { g.moveTo(w / 2, h); g.bezierCurveTo(-w * 0.08, h * 0.72, w * 0.02, h * 0.16, w / 2, 0); g.bezierCurveTo(w * 0.98, h * 0.16, w * 1.08, h * 0.72, w / 2, h); } };
      outline(); g.save(); g.clip();
      const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, c1); gr.addColorStop(0.5, c0); gr.addColorStop(1, c1); g.fillStyle = gr; g.fillRect(0, 0, w, h);
      const gl = g.createLinearGradient(0, 0, 0, h); gl.addColorStop(0, 'rgba(255,255,220,.10)'); gl.addColorStop(1, 'rgba(0,0,0,.18)'); g.fillStyle = gl; g.fillRect(0, 0, w, h);
      if (blade) { for (let y = 0; y < h; y += 14 + rnd() * 18) { g.fillStyle = `rgba(${rnd() < 0.5 ? '210,230,170' : '10,30,10'},${0.08 + rnd() * 0.12})`; g.beginPath(); g.ellipse(w / 2, y, w * 0.4, 4 + rnd() * 5, (rnd() - 0.5) * 0.2, 0, TAU); g.fill(); } g.strokeStyle = 'rgba(220,200,90,.85)'; g.lineWidth = 12; outline(); g.stroke(); }
      else {
        g.strokeStyle = rib; g.lineWidth = 7; g.beginPath(); g.moveTo(w / 2, h); g.quadraticCurveTo(w * 0.52, h * 0.5, w / 2, h * 0.04); g.stroke();
        g.lineWidth = 2.5;
        for (let i = 1; i < 9; i++) { const y = h * (1 - i / 9.5); for (const sd of [-1, 1]) { g.beginPath(); g.moveTo(w / 2, y); g.quadraticCurveTo(w / 2 + sd * w * 0.22, y - h * 0.05, w / 2 + sd * w * 0.46, y - h * 0.11); g.stroke(); } }
        for (let i = 0; i < 1600; i++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,230' : '0,20,0'},${rnd() * 0.07})`; g.fillRect(rnd() * w, rnd() * h, 2, 2); }
      }
      g.restore();
      if (!blade) { g.strokeStyle = 'rgba(10,25,10,.55)'; g.lineWidth = 5; outline(); g.stroke(); }
      if (split) { g.globalCompositeOperation = 'destination-out'; for (let i = 1; i < 7; i++) { const y = h * (1 - i / 7.4); for (const sd of [-1, 1]) { g.lineWidth = 9 + rnd() * 5; g.beginPath(); g.moveTo(w / 2 + sd * w * 0.14, y); g.quadraticCurveTo(w / 2 + sd * w * 0.3, y - h * 0.04, w / 2 + sd * w * 0.62, y - h * 0.09); g.stroke(); } } for (let i = 0; i < 4; i++) { g.beginPath(); g.ellipse(w / 2 + (i % 2 ? 1 : -1) * w * 0.17, h * (0.3 + i * 0.13), 7, 12, 0, 0, TAU); g.fill(); } g.globalCompositeOperation = 'source-over'; }
    });
  }
  const leafSkin = (map) => pbr({ map, emissive: 0x2a3a22, emissiveMap: map, alphaTest: true, double: true, rough: 0.4, sheen: 0.25, sheenColor: 0xc8e8a0 });
  // plants are the heaviest decor (painted leaves, hundreds of meshes): weak devices (tier 0) go without
  const leafMats = !tier ? [] : [leafSkin(leafTexture('#4f8a3c', '#2a5a28', 'rgba(200,230,150,.75)')), leafSkin(leafTexture('#5e9a45', '#30612b', 'rgba(210,235,160,.7)')), pbr({ color: 0x3f6b2e, rough: 0.6 })];
  const monsteraMat = tier && leafSkin(leafTexture('#4a9a50', '#2a6a34', 'rgba(190,230,160,.75)', { split: true }));
  const bladeMat = tier && leafSkin(leafTexture('#3d6b3a', '#203f22', '', { blade: true }));
  // a leaf: folded along the midrib and bent backwards
  const leafGeometry = (w, h, fold = 0.22, bend = 0.4) => plane(w, h, 6, 14, (x, y) => { const yy = y + h / 2, k = yy / h; return [x, yy, Math.abs(x) * fold - k * k * bend * h]; });
  const leafGeo = leafGeometry(0.46, 0.95), bigLeaf = leafGeometry(1.0, 1.25, 0.12, 0.3), bladeGeo = leafGeometry(0.26, 2.2, 0.05, 0.06);
  const swaying = [];
  const potMats = new Map(); const potMat = (c) => { if (!potMats.has(c)) potMats.set(c, pbr({ color: c, rough: 0.75 })); return potMats.get(c); };
  const soilGeo = rotX(circle(0.375, 28, (x, y) => { const r = Math.hypot(x, y); return [x, y, 0.03 * (1 - (r / 0.375) ** 2) + Math.sin(x * 40) * Math.cos(y * 37) * 0.004]; }), -Math.PI / 2);
  const soilMat = pbr({ color: 0x24180f, rough: 1 }); soilMat.zOffset = -1;
  function pot(g, col, h = 0.66, sc = 1) {
    mk(lathe([[0, 0], [0.32, 0], [0.42, h * 0.94], [0.46, h], [0.46, h + 0.06], [0.4, h + 0.06], [0.38, h], [0.36, h - 0.12], [0, h - 0.12]], 40), potMat(col), g, { cast: true, s: sc });
    mk(soilGeo, soilMat, g, { p: [0, (h - 0.05) * sc, 0], s: sc });
  }
  const stemTube = (len) => tubeCurve([V(0, 0, 0), V(0, len * 0.6, 0.05), V(0, len, 0.12)], 8, 0.018, 6);
  function plant(parent, x, y, z, size, n, potCol = 0xc4683f, kind = 'leafy') {
    const g = grp(parent, { p: [x, y, z], s: size });
    pot(g, potCol);
    const leaves = grp(g, { p: [0, 0.66, 0], dyn: true });
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rnd() * 0.6;
      const stem = grp(leaves, { r: [0, a, 0] });
      if (kind === 'blade') {
        const arm = grp(stem, { r: [0.05 + rnd() * 0.22, 0, 0] });
        mk(bladeGeo, bladeMat, arm, { s: [0.9 + rnd() * 0.4, 0.6 + rnd() * 0.6, 1], r: [0, rnd() * 0.6, 0], cast: true });
        continue;
      }
      const tilt = kind === 'monstera' ? 0.5 + rnd() * 0.6 : 0.35 + rnd() * 0.75, len = kind === 'monstera' ? 1.0 + rnd() * 0.8 : 0.75 + rnd() * 0.6;
      const arm = grp(stem, { r: [tilt, 0, 0] });
      mk(stemTube(len), leafMats[2], arm);
      mk(kind === 'monstera' ? bigLeaf : leafGeo, kind === 'monstera' ? monsteraMat : leafMats[i % 2], arm, { p: [0, len, 0.12], r: [0.35 + rnd() * 0.45, (rnd() - 0.5) * 0.6, 0], s: 0.8 + rnd() * 0.5, cast: true });
    }
    swaying.push({ g: leaves, s: rnd() * 6 });
    return g;
  }
  function trailing(parent, x, y, z, vines = 5, len = 4) {
    const g = grp(parent, { p: [x, y, z] });
    pot(g, 0xe6dfd2, 0.5, 0.9);
    const hang = grp(g, { dyn: true });
    for (let v = 0; v < vines; v++) {
      const sx = (rnd() - 0.5) * 0.7, sz = 0.2 + rnd() * 0.3, L2 = len * (0.5 + rnd() * 0.6);
      const pts = [V(sx * 0.4, 0.5, sz * 0.4), V(sx, 0.6, sz + 0.35), V(sx * 1.4, 0.0, sz + 0.55), V(sx * 1.6, -L2 * 0.5, sz + 0.6), V(sx * 1.8, -L2, sz + 0.5)], cv = curve(pts);
      mk(tubeCurve(pts, 24, 0.012, 5), leafMats[2], hang);
      for (let k = 0.15; k < 1; k += 0.07 + rnd() * 0.05) { const p = cv.at(k); mk(leafGeo, leafMats[(k * 10 | 0) % 2], hang, { p: [p.x, p.y, p.z], r: [1.2 + rnd() * 0.6, rnd() * TAU, 0], s: 0.42 + rnd() * 0.18 }); }
    }
    swaying.push({ g: hang, s: rnd() * 6 });
    return g;
  }
  if (tier) {
    plant(books, 0.2, by, 0, 0.75, 9, 0xd8cfc0);
    plant(sillC, 2.3, 0, 0, 0.55, 7, 0x5b6f86);
    const mon = plant(root, -26.6, FLOOR, -0.6, 2.0, 13, 0xc4683f, 'monstera'); mon.name = 'monstera';
    mon.getChildren().find((c) => c.metadata?.dyn).scaling.z = 0.6;
    plant(root, 25.4, FLOOR, -1.6, 2.0, 16, 0x2c2c30, 'blade').name = 'bladeR';
    plant(root, -13.4, FLOOR, 9.0, 1.7, 14, 0xd6cbb8, 'blade').name = 'bladeL';
  }

  if (await step()) return null;
  // an armchair with a blanket and a cushion, turned towards the music
  const chair = grp(root, { p: [-15.6, FLOOR, 4.2], r: [0, 0.75, 0], name: 'chair' });
  const velvet = pbr({ color: 0x5c2f25, rough: 0.9, sheen: 1, sheenRough: 0.45, sheenColor: 0xd8907a, normal: weaveN, nl: 0.25 });
  const cpart = (w, h, d, x, y, z, r = 0.18, rx = 0) => mk(rbox(w, h, d, 4, r), velvet, chair, { p: [x, y, z], r: [rx, 0, 0], cast: true });
  cpart(3.4, 1.1, 3.1, 0, 1.15, 0); cpart(2.7, 0.5, 2.6, 0, 1.92, 0.2, 0.2); cpart(3.4, 2.6, 0.7, 0, 2.6, -1.2, 0.25, -0.12);
  cpart(0.62, 1.7, 3.1, -1.55, 2.0, 0, 0.22); cpart(0.62, 1.7, 3.1, 1.55, 2.0, 0, 0.22);
  const legMat = pbr({ color: 0x2a1c12, rough: 0.5 });
  for (const [x, z] of [[-1.4, -1.3], [1.4, -1.3], [-1.4, 1.3], [1.4, 1.3]]) mk(cyl(0.08, 0.05, 0.6, 10), legMat, chair, { p: [x, 0.3, z] });
  const plaid = canvasTex(256, 256, (g, w) => { g.fillStyle = '#b9a27a'; g.fillRect(0, 0, w, w); for (let i = 0; i < w; i += 32) { g.fillStyle = 'rgba(90,40,30,.45)'; g.fillRect(i, 0, 10, w); g.fillRect(0, i, w, 10); g.fillStyle = 'rgba(40,50,60,.25)'; g.fillRect(i + 18, 0, 3, w); g.fillRect(0, i + 18, w, 3); } }, [2, 2]);
  // the blanket hangs over the right arm and falls down both sides
  const blGeo = plane(2.4, 3.2, 10, 32, (v, u) => { const a = Math.abs(u); let x, y; if (a < 0.34) { x = u; y = 0.02 * Math.cos(u * 4); } else { x = Math.sign(u) * 0.36; y = -(a - 0.34); } return [x + Math.sign(u) * Math.max(0, a - 0.34) * 0.08, y + Math.sin(v * 3) * 0.03, v]; });
  const plaidMat = pbr({ map: plaid, rough: 0.95, double: true, sheen: 0.5, sheenColor: 0xe8d8b8, normal: weaveN, nl: 0.3 });
  mk(blGeo, plaidMat, chair, { p: [1.55, 2.86, 0.1], cast: true });
  mk(rbox(1.2, 1.2, 0.42, 4, 0.2), pbr({ color: 0xc89a3c, rough: 0.9, sheen: 0.6, sheenColor: 0xffe0a0, normal: weaveN, nl: 0.3 }), chair, { p: [-0.6, 2.75, -0.7], r: [-0.25, 0.25, 0.12], cast: true });
  // a small side table with a book and a candle next to the chair
  const side2 = grp(root, { p: [-12.0, FLOOR, 5.6], name: 'side2' });
  mk(cyl(0.9, 0.9, 0.1, 36), oakMat, side2, { p: [0, 2.2, 0], cast: true });
  rod(V(0, 0, 0), V(0, 2.15, 0), 0.06, brass, side2);
  mk(cyl(0.5, 0.55, 0.06, 30), brass, side2, { p: [0, 0.03, 0] });
  mk(box(1.0, 0.08, 0.7), pbr({ color: 0xece2cc, rough: 0.9 }), side2, { p: [-0.15, 2.3, 0.1], r: [0, 0.4, 0], cast: true });
  candle(side2, 0.45, -0.3, 0.45, 0.15);

  if (await step()) return null;
  // the queue on a line along the wall: polaroids of the next songs, fairy lights between them
  const LINE_A = V(-9.6, 11.4, WALL + 0.25), LINE_B = V(16.6, 11.4, WALL + 0.25);
  const linePt = (k) => V(lerp(LINE_A.x, LINE_B.x, k), LINE_A.y - Math.sin(k * Math.PI) * 0.7, LINE_A.z);
  mk(tubeCurve(Array.from({ length: 24 }, (_, i) => linePt(i / 23)), 80, 0.012, 5), pbr({ color: 0x1a1a1a, rough: 0.6 }), root);
  const polaroids = [];
  const pinMat = pbr({ color: 0xc9a47a, rough: 0.7 }), pfMat = pbr({ color: 0xf1ede4, rough: 0.85 });
  for (let i = 0; i < 9; i++) {
    const k = (i + 0.7) / 9.6, p = linePt(k);
    const z = (rnd() - 0.5) * 0.16;
    const g = grp(root, { p: [p.x, p.y, p.z], r: [0, 0, z], dyn: true });
    mk(box(1.3, 1.55, 0.02), pfMat, g, { p: [0, -0.82, 0], cast: true });
    mk(plane(1.12, 1.12), decoMat(i + 3, { rough: 0.55 }), g, { p: [0, -0.72, 0.012] });
    mk(box(0.1, 0.36, 0.08), pinMat, g, { p: [0, -0.08, 0] });
    polaroids.push({ g, s: rnd() * 6, z });
  }
  // fairy lights: along the line and under the record ledge. Bulbs (instanced, they glow) and soft halos (points)
  const bulbs = [];
  for (let i = 0; i < 46; i++) bulbs.push(linePt(i / 45).add(V(0, -0.06, 0.05)));
  for (let i = 0; i < 20; i++) { const k = i / 19; bulbs.push(V(6.2 + k * 11.6, 3.45 - Math.sin(k * Math.PI) * 0.35, WALL + 0.62)); }
  const NB = bulbs.length;
  const fairyCol = lin(0xffc27a);
  function pointsMesh(pos, seeds, o) {
    const m = new Mesh('pts' + meshN++, scene);
    const d = new VertexData(); d.positions = pos; d.indices = Array.from({ length: pos.length / 3 }, (_, i) => i); d.applyToMesh(m, true);
    m.setVerticesData('seed', seeds, false, 4);
    const sm = new ShaderMaterial('pm' + matN++, scene, { vertex: 'roomPoints', fragment: 'roomPoints' }, { attributes: ['position', 'seed'], uniforms: ['worldView', 'projection', 'time', 'size', 'pxScale', 'mode', 'energy', 'color', 'alpha'], needAlphaBlending: true });
    sm.pointsCloud = true; sm.alphaMode = Constants.ALPHA_ADD; sm.disableDepthWrite = true; sm.backFaceCulling = false;
    sm.setFloat('size', o.size); sm.setFloat('mode', o.mode); sm.setColor3('color', o.color); sm.setFloat('alpha', o.alpha); sm.setFloat('energy', 0);
    m.material = sm; m.parent = root; m.isPickable = false; m.alwaysSelectAsActiveMesh = true;
    return m;
  }
  // fairy lights (glowing bulbs and their halos) only from tier 1
  const bulbGlow = tier && pointsMesh(bulbs.flatMap((b) => [b.x, b.y, b.z]), bulbs.flatMap(() => [rnd() * 6, 0.6 + rnd() * 1.6, 0, 0]), { size: 0.55, mode: 1, color: fairyCol, alpha: 1 });
  const bulbMat = led(0xffd9a0, 1.6);
  if (tier) {
    const bulbCore = mk(sphere(0.045, 8, 6), bulbMat, root, { dyn: true, name: 'glow' });
    bulbCore.receiveShadows = false;
    const arr = new Float32Array(NB * 16); bulbs.forEach((b, i) => Matrix.Translation(b.x, b.y, b.z).copyToArray(arr, i * 16)); bulbCore.thinInstanceSetBuffer('matrix', arr, 16, true);
  }

  // a pouf on the rug and a second, darker rug under the chair
  mk(cyl(1.15, 1.2, 1.1, 40), pbr({ color: 0x2f3a33, rough: 0.95, sheen: 0.5, sheenColor: 0x9ab0a0, normal: weaveN, nl: 0.3 }), root, { p: [-5.5, FLOOR + 0.55, 7.6], cast: true, name: 'pouf' });
  const rug2Tex = canvasTex(256, 256, (g, w) => { g.fillStyle = '#3a2620'; g.fillRect(0, 0, w, w); for (let i = 0; i < 6; i++) { g.strokeStyle = `rgba(230,190,140,${0.05 + (i % 2) * 0.05})`; g.lineWidth = 6; g.strokeRect(14 + i * 14, 14 + i * 14, w - 28 - i * 28, w - 28 - i * 28); } for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(0,0,0,${rnd() * 0.2})`; g.fillRect(rnd() * w, rnd() * w, 1, 1); } });
  mk(plane(8, 6), pbr({ map: rug2Tex, rough: 1, normal: weaveN, nl: 0.3 }), root, { p: [-15.2, FLOOR + 0.015, 4.6], r: [-Math.PI / 2, 0, 0.75] });

  if (await step()) return null;
  // ════ more cozy, modern things ════
  const fabricM = new Map();
  const fabric = (c, r = 0.95) => { const k = hexStr(c) + r; if (!fabricM.has(k)) fabricM.set(k, pbr({ color: c, rough: r, sheen: 0.7, sheenRough: 0.6, sheenColor: srgb(Color3.Lerp(lin(c), Color3.White(), 0.35)), normal: weaveN, nl: 0.3 })); return fabricM.get(k); };
  // low oval coffee table on the rug: dried pampas, magazines, a candle and a record from the queue
  const ctable = grp(root, { p: [2.6, FLOOR, 9.8], r: [0, 0.08, 0], name: 'coffee' });
  mk(scaleG(cyl(1, 1, 0.22, 64), 2.7, 1, 1.55), pbr({ map: oak, color: 0x8a6448, rough: 0.38, cc: 0.4, ccRough: 0.2 }), ctable, { p: [0, 1.9, 0], cast: true });
  for (const [x, z] of [[-2.0, -0.9], [2.0, -0.9], [-2.0, 0.9], [2.0, 0.9]]) mk(cyl(0.1, 0.07, 1.8, 12), legMat, ctable, { p: [x, 0.9, z], r: [z * 0.08, 0, -x * 0.04], cast: true });
  mk(lathe([[0, 0], [0.3, 0], [0.42, 0.3], [0.36, 0.9], [0.16, 1.3], [0.14, 1.6], [0.18, 1.66], [0, 1.66]], 40), pbr({ color: 0xd9cbb3, rough: 0.85 }), ctable, { p: [-1.3, 2.01, -0.3], cast: true });
  const plumeTex = canvasTex(64, 256, (g, w, h) => { for (let i = 0; i < 4200; i++) { const y = rnd() * h, sp = Math.pow(Math.sin((y / h) * Math.PI), 0.7) * w * 0.46; g.fillStyle = `rgba(${235 + rnd() * 20},${215 + rnd() * 15},${180 + rnd() * 20},${0.25 + rnd() * 0.4})`; g.save(); g.translate(w / 2 + (rnd() - 0.5) * 2 * sp, y); g.rotate((rnd() - 0.5) * 0.8); g.fillRect(0, 0, 1.5, 6); g.restore(); } });
  const plumeMat = pbr({ map: plumeTex, alphaTest: true, double: true, rough: 1, emissive: 0x3a2a18, emissiveMap: plumeTex });
  const stalkMat = pbr({ color: 0xbfa77e, rough: 0.9 });
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU, tilt = 0.12 + rnd() * 0.22, len = 2.4 + rnd() * 1.3, dir = V(Math.sin(a) * Math.sin(tilt), Math.cos(tilt), Math.cos(a) * Math.sin(tilt));
    const b0 = V(-1.3, 3.4, -0.3), tip = b0.add(dir.scale(len));
    rod(b0, tip, 0.012, stalkMat, ctable, { cast: false });
    const q = new Quaternion(); Quaternion.FromUnitVectorsToRef(V(0, 1, 0), dir, q);
    for (const extra of [0, Math.PI / 2]) {
      const pl = grp(ctable, { dyn: true }); pl.position = tip.subtract(dir.scale(0.35)); pl.rotationQuaternion = q.multiply(Quaternion.RotationAxis(V(0, 1, 0), a + extra));
      mk(plane(0.62, 1.6), plumeMat, pl, { cast: true });
      swaying.push({ g: pl, s: rnd() * 6, base: pl.rotationQuaternion.clone() });
    }
  }
  const mag = (c, x, z, r, y) => mk(box(1.2, 0.04, 0.9), fabric(c, 0.6), ctable, { p: [x, 2.03 + y, z], r: [0, r, 0], cast: true });
  mag('#e8e1d4', 0.6, 0.3, 0.2, 0); mag('#2c3442', 0.7, 0.25, -0.15, 0.04);
  mk(box(2.0, 0.03, 2.0), [sleeveSide, sleeveSide, decoMat(15, { rough: 0.6 }), sleeveSide, sleeveSide, sleeveSide], ctable, { p: [1.4, 2.03, -0.25], r: [0, -0.35, 0], cast: true });
  const ctTop = grp(ctable, { p: [0, 2.01, 0] }); candle(ctTop, -0.2, 0.55, 0.42, 0.16);
  // floor cushions
  const cush = (c, x, z, r, y = 0) => mk(rbox(2.2, 0.55, 2.2, 4, 0.25), fabric(c), root, { p: [x, FLOOR + 0.28 + y, z], r: [0, r, 0], cast: true });
  cush(0x6b3a2a, -8.6, 9.6, 0.3); cush(0xb88a3e, -8.3, 9.4, 0.9, 0.55);
  if (await step()) return null;
  // a floating shelf on the right with a trailing plant, a small speaker and books, a wall clock above
  mk(rbox(5.2, 0.22, 1.2, 2, 0.04), oakMat, root, { p: [21.4, 4.8, WALL + 0.6], cast: true });
  if (tier) trailing(root, 19.6, 4.91, WALL + 0.55, 6, 4.2);
  mk(rbox(0.9, 1.3, 0.8, 3, 0.08), fabric(0x3a3d44, 0.8), root, { p: [21.6, 5.56, WALL + 0.6], cast: true });
  {
    const fz = WALL + 1.005, sx = 21.6;
    const ringM = pbr({ color: 0x8b8e96, rough: 0.3, metal: 1 }), coneM = pbr({ color: 0x17181c, rough: 0.75 });
    const wf = grp(root, { p: [sx, 5.38, fz] });
    turnZ([[0.3, 0], [0.32, 0.012], [0.33, 0]], ringM, wf, 40, { cast: false });
    turnZ([[0.29, 0], [0.27, 0.02], [0.24, 0]], coneM, wf, 40, { cast: false });
    turnZ([[0.24, 0], [0.1, -0.08], [0.06, -0.08]], coneM, wf, 40, { cast: false });
    turnZ([[0.075, -0.07], [0.05, -0.04], [0, -0.035]], pbr({ color: 0x2a2b31, rough: 0.35, metal: 0.3 }), wf, 40, { cast: false });
    const tw2 = grp(root, { p: [sx, 5.95, fz] });
    turnZ([[0.12, 0], [0.13, 0.01], [0.135, 0]], ringM, tw2, 32, { cast: false });
    turnZ(Array.from({ length: 8 }, (_, i) => { const k = i / 7; return [0.075 * Math.cos(k * Math.PI / 2) + 0.0001, 0.035 * Math.sin(k * Math.PI / 2)]; }), pbr({ color: 0xc9ccd4, rough: 0.25, metal: 0.8 }), tw2, 32, { cast: false });
  }
  for (let i = 0; i < 5; i++) mk(rbox(0.2 + rnd() * 0.08, 1.0 + rnd() * 0.35, 0.85, 1, 0.02), fabric(bookCols[(i + 2) % bookCols.length], 0.7), root, { p: [22.6 + i * 0.27, 4.91 + 0.55, WALL + 0.6], r: [0, 0, i === 4 ? -0.2 : 0], cast: true });
  if (await step()) return null;
  // wall clock: a turned case, a printed dial, real 3D hands with a sweeping second hand, glass on top
  const wclock = grp(root, { p: [21.4, 8.6, WALL], name: 'wclock' });
  const clkCase = pbr({ color: 0x1c1d22, rough: 0.32, metal: 0.85, double: true });
  const R0 = 1.32;
  turnZ([[0, 0.02], [R0 - 0.06, 0.02], [R0, 0.06], [R0 + 0.02, 0.2], [R0 - 0.02, 0.27], [R0 - 0.1, 0.28], [R0 - 0.12, 0.2], [R0 - 0.12, 0.08], [0, 0.08]], clkCase, wclock, 96);
  const clkTex = canvasTex(1024, 1024, (g, w) => {
    const c = w / 2;
    const bg = g.createRadialGradient(c, c * 0.8, 40, c, c, c); bg.addColorStop(0, '#f6f2ea'); bg.addColorStop(0.85, '#ece6da'); bg.addColorStop(1, '#d9d1c2');
    g.fillStyle = bg; g.fillRect(0, 0, w, w);
    for (let k = 0; k < 9000; k++) { g.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '60,50,40'},${rnd() * 0.05})`; g.fillRect(rnd() * w, rnd() * w, 1.5, 1.5); }
    g.translate(c, c);
    g.strokeStyle = 'rgba(30,28,26,.35)'; g.lineWidth = 2; g.beginPath(); g.arc(0, 0, c * 0.9, 0, TAU); g.stroke();
    for (let k = 0; k < 60; k++) {
      g.save(); g.rotate((k / 60) * TAU);
      const big = k % 5 === 0, q = k % 15 === 0;
      g.fillStyle = q ? '#c4683f' : '#26231f';
      if (big) { g.beginPath(); rrect(g, -(q ? 7 : 5.5), -c * 0.93, q ? 14 : 11, q ? 74 : 56, 3); g.fill(); } else g.fillRect(-1.6, -c * 0.93, 3.2, 22);
      g.restore();
    }
    g.fillStyle = '#26231f'; g.font = '600 64px "Streyn Inter", "Inter", "Helvetica Neue", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    [[12, 0], [3, 1], [6, 2], [9, 3]].forEach(([n, k]) => { const a = (k / 4) * TAU; g.fillText(String(n), Math.sin(a) * c * 0.62, -Math.cos(a) * c * 0.62 + 2); });
    g.font = `700 26px ${SANS}`; g.fillText('S T R E Y N', 0, -c * 0.3);
    g.font = '500 18px "JetBrains Mono", monospace'; g.fillStyle = 'rgba(38,35,31,.55)'; g.fillText('QUARTZ · SILENT SWEEP', 0, c * 0.32);
  });
  mk(circle(R0 - 0.12, 96), pbr({ map: clkTex, rough: 0.7 }), wclock, { p: [0, 0, 0.081] });
  const clkHand = (len, wBase, wTip, tail, d) => { const s = shape(); s.moveTo(-wBase / 2, -tail); s.lineTo(wBase / 2, -tail); s.lineTo(wTip / 2, len); s.lineTo(0, len + wTip * 0.6); s.lineTo(-wTip / 2, len); return extrude(s.pts, d); };
  const clkHandMat = pbr({ color: 0x1b1a19, rough: 0.35, metal: 0.6 });
  const clkSecMat = pbr({ color: 0xc4683f, rough: 0.4, metal: 0.3 });
  const hHour = grp(wclock, { p: [0, 0, 0.1], dyn: true }); mk(clkHand(0.66, 0.09, 0.06, 0.16, 0.02), [clkHandMat, clkHandMat], hHour, { cast: true });
  const hMin = grp(wclock, { p: [0, 0, 0.13], dyn: true }); mk(clkHand(1.0, 0.07, 0.04, 0.2, 0.016), [clkHandMat, clkHandMat], hMin, { cast: true });
  const hSec = grp(wclock, { p: [0, 0, 0.16], dyn: true });
  mk(clkHand(1.08, 0.022, 0.014, 0.32, 0.008), [clkSecMat, clkSecMat], hSec, { cast: true });
  mk(circle(0.06, 24), clkSecMat, hSec, { p: [0, -0.26, 0.012] });
  mk(rotX(cyl(0.05, 0.05, 0.06, 24), Math.PI / 2), clkSecMat, wclock, { p: [0, 0, 0.17] });
  const clkGlassTex = canvasTex(256, 256, (g, w) => { const gr = g.createLinearGradient(0, 0, w, w); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.32, 'rgba(255,255,255,0)'); gr.addColorStop(0.4, 'rgba(255,255,255,.55)'); gr.addColorStop(0.47, 'rgba(255,255,255,0)'); gr.addColorStop(0.55, 'rgba(255,255,255,.18)'); gr.addColorStop(0.6, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, w); });
  mk(circle(R0 - 0.1, 96), decal(clkGlassTex, 0xffffff, { alpha: 0.22 }), wclock, { p: [0, 0, 0.26], dyn: true });
  function drawClock() {
    const d = new Date(), s2 = d.getSeconds() + d.getMilliseconds() / 1000, m = d.getMinutes() + s2 / 60, h = (d.getHours() % 12) + m / 60;
    setRot(hHour, 0, 0, -(h / 12) * TAU); setRot(hMin, 0, 0, -(m / 60) * TAU); setRot(hSec, 0, 0, -(s2 / 60) * TAU);
  }
  drawClock();
  // opal glass pendant lights on long cords
  const pendants = [], globeMats = [];
  for (const [x, y, z] of [[-16.2, 7.6, 2.4], [22.4, 9.4, 3.2]]) {
    rod(V(x, y + 0.6, z), V(x, 30, z), 0.02, satinBlack, root, { cast: false });
    mk(cyl(0.16, 0.22, 0.4, 20), brass, root, { p: [x, y + 0.75, z] });
    const gm = pbr({ color: 0xfff1dc, emissive: 0xffb46a, ei: 1.1, rough: 0.3 }); globeMats.push(gm);
    mk(sphere(0.75, 40, 24), gm, root, { p: [x, y, z], name: 'glow' });
    pendants.push(glowSprite(0xffb46a, 4.2, 0.35, root, [x, y, z]));
  }
  // a woven basket with a rolled blanket next to the sideboard
  const weave = canvasTex(128, 128, (g, w) => { g.fillStyle = '#a07a4a'; g.fillRect(0, 0, w, w); for (let y = 0; y < w; y += 8) for (let x = 0; x < w; x += 16) { g.fillStyle = (y / 8 + x / 16) % 2 ? 'rgba(60,35,15,.35)' : 'rgba(255,230,180,.15)'; g.fillRect(x + ((y / 8) % 2) * 8, y, 12, 7); } }, [6, 2]);
  mk(cyl(1.15, 0.95, 1.9, 40, true), pbr({ map: weave, rough: 0.9, double: true }), root, { p: [-12.9, FLOOR + 0.95, -0.2], cast: true, name: 'basket' });
  mk(cyl(0.55, 0.55, 2.6, 24), pbr({ map: plaid, rough: 0.95, sheen: 0.5, sheenColor: 0xe8d8b8 }), root, { p: [-12.9, FLOOR + 2.2, -0.3], r: [0.25, 0, 0.35] });

  if (await step()) return null;
  // dust floating in the light
  const DUST = [110, 200, 260][tier];
  const dustSeeds = [], dustPos = [];
  for (let i = 0; i < DUST; i++) { dustPos.push(-14 + rnd() * 30, FLOOR + rnd() * 16, -3 + rnd() * 10); dustSeeds.push(0, 0, 0, rnd() * 6); }
  const dust = pointsMesh(dustPos, dustSeeds, { size: 0.08, mode: 0, color: lin(0xffe6c4), alpha: 0.5 });

  if (await step()) return null;
  // ── now playing: a small walnut-framed display on the sideboard, next to the deck
  const NPW = tier ? 1024 : 640, NPH = Math.round(NPW * 0.5625);
  const npTex = new DynamicTexture('np', { width: NPW, height: NPH }, scene, true, Texture.TRILINEAR_SAMPLINGMODE); npTex.anisotropicFilteringLevel = 8;
  const np = { title: '', artist: '', img: null, url: '', pos: 0, dur: 0, sec: -1 };
  const npLabel = (labels && labels.nowPlaying) || 'Now playing';
  const mmss = (v) => { v = Math.max(0, Math.floor(v || 0)); return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`; };
  function fitText(g, txt, maxW, lines) {
    const ws = String(txt || '').split(/\s+/).filter(Boolean), out = [];
    let line = '';
    for (const w of ws) { const tryL = line ? line + ' ' + w : w; if (g.measureText(tryL).width <= maxW || !line) line = tryL; else { out.push(line); line = w; } }
    if (line) out.push(line);
    if (out.length > lines) { out.length = lines; out[lines - 1] += '…'; }
    return out.map((l) => { if (g.measureText(l).width <= maxW) return l; while (l.length > 1 && g.measureText(l + '…').width > maxW) l = l.slice(0, -1); return l.replace(/…?$/, '…'); });
  }
  function drawNp() {
    const g = npTex.getContext(), w = NPW, h = NPH, u = w / 1024;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const bg = g.createLinearGradient(0, 0, w, h); bg.addColorStop(0, '#1d1713'); bg.addColorStop(1, '#0c0a08');
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    const cs = h - 96 * u, cx = 48 * u, cy = 48 * u;
    g.save(); g.beginPath(); rrect(g, cx, cy, cs, cs, 20 * u); g.clip();
    if (np.img) g.drawImage(np.img, cx, cy, cs, cs);
    else { const ag = g.createLinearGradient(cx, cy, cx + cs, cy + cs); ag.addColorStop(0, accentHex); ag.addColorStop(1, '#14110e'); g.fillStyle = ag; g.fillRect(cx, cy, cs, cs); }
    g.restore();
    const x0 = cx + cs + 48 * u, tw = w - x0 - 52 * u;
    g.textBaseline = 'alphabetic'; g.textAlign = 'left';
    g.fillStyle = accentHex; g.font = `700 ${Math.round(26 * u)}px ${SANS}`;
    if ('letterSpacing' in g) g.letterSpacing = `${Math.round(4 * u)}px`;
    g.fillText(npLabel.toUpperCase(), x0, cy + 30 * u);
    if ('letterSpacing' in g) g.letterSpacing = '0px';
    g.fillStyle = '#fbf3ea'; g.font = `800 ${Math.round(62 * u)}px ${SANS}`;
    const tl2 = fitText(g, np.title, tw, 2);
    tl2.forEach((l, i) => g.fillText(l, x0, cy + 112 * u + i * 72 * u));
    g.fillStyle = 'rgba(251,243,234,.66)'; g.font = `500 ${Math.round(38 * u)}px ${SANS}`;
    g.fillText(fitText(g, np.artist, tw, 1)[0] || '', x0, cy + 112 * u + tl2.length * 72 * u + 8 * u);
    const by2 = h - 110 * u, k = np.dur > 0 ? Math.min(1, np.pos / np.dur) : 0;
    g.fillStyle = 'rgba(255,255,255,.13)'; g.beginPath(); rrect(g, x0, by2, tw, 8 * u, 4 * u); g.fill();
    g.fillStyle = accentHex; g.beginPath(); rrect(g, x0, by2, Math.max(8 * u, tw * k), 8 * u, 4 * u); g.fill();
    g.fillStyle = 'rgba(251,243,234,.55)'; g.font = `500 ${Math.round(24 * u)}px ${SANS}`;
    if (np.dur > 0) { g.fillText(mmss(np.pos), x0, by2 + 46 * u); g.textAlign = 'right'; g.fillText(mmss(np.dur), x0 + tw, by2 + 46 * u); }
    npTex.update(true);
    dirty = true;
  }
  const npG = grp(root, { p: [4.78, TOP, 1.62], r: [0, -0.38, 0], name: 'nowPlaying' });
  mk(rbox(1.74, 0.1, 0.5, 2, 0.03), oakMat, npG, { p: [0, 0.05, 0], cast: true });
  const npTilt = grp(npG, { p: [0, 0.1, -0.06], r: [-0.2, 0, 0] });
  mk(rbox(1.76, 1.04, 0.08, 3, 0.03), pbr({ map: oak, color: 0x9a6a4a, rough: 0.5, normal: oakN, nl: 0.3, cc: 0.5, ccRough: 0.25 }), npTilt, { p: [0, 0.52, 0], cast: true });
  const npMat = pbr({ map: npTex, emissive: 0xffffff, emissiveMap: npTex, ei: 0.6, rough: 0.22, cc: 0.8, ccRough: 0.05 });
  const npScreen = mk(plane(1.62, 0.912), npMat, npTilt, { p: [0, 0.52, 0.042], name: 'screen' });
  // the display's text needs Inter: wait for it (at most 1.5 s, it loads while the room is built)
  await fontsLoad;
  if (await step()) return null;
  drawNp();
  function setNpImage(url) {
    if (!url || url === np.url) return;
    np.url = url;
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { if (np.url === url && !disposed) { np.img = im; drawNp(); } };
    im.src = url;
  }

  if (await step()) return null;
  // ── tonearm: S-shaped chrome arm on a gimbal, height ring, anti-skate dial, cue lever, rest with clip
  const PIVOT = V(2.25, 0, -1.55);
  const NEEDLE_R = 1.58, NEEDLE_A = 0.42;
  const target = V(Math.cos(NEEDLE_A) * NEEDLE_R, 0, Math.sin(NEEDLE_A) * NEEDLE_R);
  const toT = target.subtract(PIVOT);
  const L = Math.hypot(toT.x, toT.z);
  const PLAY_Y = Math.atan2(toT.x, toT.z);
  const REST_Y = PLAY_Y + 0.62;
  const tipR = (y) => Math.hypot(PIVOT.x + Math.sin(y) * L, PIVOT.z + Math.cos(y) * L);
  let INNER_Y = PLAY_Y; while (tipR(INNER_Y) > 0.66 && INNER_Y > PLAY_Y - 1.2) INNER_Y -= 0.002;
  const darkMetal = pbr({ color: 0x1d1f25, rough: 0.32, metal: 0.9 });
  const turn = (pts, m, parent, segs = 48, o = {}) => mk(lathe(pts, segs), m, parent, { cast: true, ...o });
  const armBase = grp(root, { p: [PIVOT.x, -0.07, PIVOT.z] });
  turn([[0, 0], [0.52, 0], [0.52, 0.04], [0.46, 0.07], [0.4, 0.07], [0.4, 0.1], [0, 0.1]], darkMetal, armBase, 64);
  turn([[0, 0.1], [0.3, 0.1], [0.3, 0.26], [0.27, 0.29], [0, 0.29]], pbr({ color: 0x2b2d35, rough: 0.25, metal: 0.95 }), armBase, 64);
  for (let i = 0; i < 36; i++) { const a = (i / 36) * TAU; mk(box(0.018, 0.13, 0.02), chrome, armBase, { p: [Math.cos(a) * 0.3, 0.18, Math.sin(a) * 0.3], r: [0, -a, 0] }); }
  rod(V(0.28, 0.2, 0.08), V(0.55, 0.22, 0.22), 0.018, chrome, armBase);
  turn([[0, 0.29], [0.1, 0.29], [0.09, 0.47], [0, 0.47]], chrome, armBase, 32);
  const dialTex = canvasTex(128, 128, (g, w) => { g.fillStyle = '#16171c'; g.beginPath(); g.arc(w / 2, w / 2, w / 2, 0, TAU); g.fill(); g.strokeStyle = '#d8d8d8'; g.lineWidth = 3; for (let i = 0; i <= 10; i++) { const a = -2.3 + (i / 10) * 4.6; g.beginPath(); g.moveTo(w / 2 + Math.sin(a) * 40, w / 2 - Math.cos(a) * 40); g.lineTo(w / 2 + Math.sin(a) * (i % 5 ? 50 : 56), w / 2 - Math.cos(a) * (i % 5 ? 50 : 56)); g.stroke(); } g.fillStyle = '#e5a03a'; g.fillRect(w / 2 - 3, 12, 6, 30); });
  const skate = grp(root, { p: [PIVOT.x + 0.62, -0.07, PIVOT.z - 0.38] });
  turn([[0, 0], [0.2, 0], [0.2, 0.12], [0.18, 0.14], [0, 0.14]], darkMetal, skate, 40);
  mk(circle(0.18, 40), pbr({ map: dialTex, rough: 0.4, metal: 0.5 }), skate, { p: [0, 0.141, 0], r: [-Math.PI / 2, 0, 0] });
  const cue = grp(root, { p: [PIVOT.x + 0.66, -0.07, PIVOT.z + 0.42] });
  turn([[0, 0], [0.11, 0], [0.1, 0.3], [0, 0.3]], darkMetal, cue, 24);
  const cueLever = grp(cue, { p: [0, 0.3, 0], dyn: true });
  rod(V(0, 0, 0), V(0.05, 0.02, 0.42), 0.022, chrome, cueLever);
  mk(sphere(0.045, 16, 10), satinBlack, cueLever, { p: [0.05, 0.02, 0.44] });
  const restPos = V(PIVOT.x + Math.sin(REST_Y) * (L * 0.62), 0, PIVOT.z + Math.cos(REST_Y) * (L * 0.62));
  const rest = grp(root, { p: [restPos.x, -0.07, restPos.z], r: [0, REST_Y, 0] });
  turn([[0, 0], [0.09, 0], [0.09, 0.03], [0.04, 0.05], [0.035, 0.33], [0, 0.33]], chrome, rest, 24);
  mk(torus(0.06, 0.022, 8, 16, Math.PI), pbr({ color: 0x2a2a2e, rough: 0.9 }), rest, { p: [0, 0.37, 0], r: [0, Math.PI / 2, Math.PI] });
  mk(torus(0.075, 0.012, 6, 16, Math.PI * 0.8), chrome, rest, { p: [0, 0.37, 0], r: [0, Math.PI / 2, 0.3] });

  const yaw = grp(root, { p: [PIVOT.x, 0.4, PIVOT.z], dyn: true, name: 'arm' });
  mk(torus(0.15, 0.035, 12, 32), darkMetal, yaw, { r: [0, Math.PI / 2, 0], cast: true });
  for (const s of [-1, 1]) mk(cyl(0.03, 0.03, 0.09, 12), chrome, yaw, { p: [s * 0.18, 0, 0], r: [0, 0, Math.PI / 2] });
  const pitch = grp(yaw, { dyn: true });
  mk(cyl(0.09, 0.09, 0.22, 24), darkMetal, pitch, { r: [0, 0, Math.PI / 2] });
  const armCurve = [V(0, 0, 0.08), V(0.02, -0.01, 0.35), V(0.11, -0.03, L * 0.36), V(-0.09, -0.07, L * 0.68), V(0.0, -0.11, L - 0.52), V(0, -0.12, L - 0.42)];
  mk(tubeCurve(armCurve, 64, 0.036, 16), chrome, pitch, { cast: true });
  rod(V(0, 0, -0.05), V(0, 0, -0.78), 0.03, chrome, pitch);
  const cwTex = canvasTex(256, 32, (g, w, h) => { g.fillStyle = '#1b1c21'; g.fillRect(0, 0, w, h); g.fillStyle = '#d9d9d9'; for (let i = 0; i < 40; i++) g.fillRect(i * (w / 40), 0, 2, i % 5 ? 10 : 18); g.fillStyle = '#e5a03a'; g.fillRect(0, 0, 3, h); });
  const cw = grp(pitch, { p: [0, 0, -0.6], r: [-Math.PI / 2, 0, 0] });
  turn([[0, -0.14], [0.15, -0.14], [0.17, -0.12], [0.17, 0.08], [0.15, 0.1], [0, 0.1]], darkMetal, cw, 48);
  mk(cyl(0.172, 0.172, 0.07, 48, true), pbr({ map: cwTex, rough: 0.4, metal: 0.6 }), cw, { p: [0, 0.13, 0] });
  turn([[0, 0.165], [0.12, 0.165], [0.12, 0.2], [0, 0.22]], chrome, cw, 32);
  turn([[0, 0], [0.07, 0], [0.07, 0.08], [0, 0.08]], chrome, pitch, 24, { p: [0, 0, -0.84], r: [-Math.PI / 2, 0, 0] });
  mk(cyl(0.05, 0.05, 0.1, 20), darkMetal, pitch, { p: [0, -0.12, L - 0.42], r: [Math.PI / 2, 0, 0] });
  const shell = grp(pitch, { p: [0, -0.15, L - 0.36], r: [0, -0.38, 0] });
  const hs = shape(); hs.moveTo(-0.06, -0.21); hs.lineTo(0.06, -0.21); hs.lineTo(0.11, 0.0); hs.lineTo(0.11, 0.2); hs.quadraticCurveTo(0.11, 0.23, 0.08, 0.23); hs.lineTo(-0.1, 0.23); hs.quadraticCurveTo(-0.13, 0.23, -0.13, 0.2); hs.lineTo(-0.13, 0.0);
  const shellMetal = pbr({ color: 0x17181d, rough: 0.3, metal: 0.85 });
  mk(move(rotX(extrude(hs.pts, 0.046), Math.PI / 2), 0, 0.03, 0), [shellMetal, shellMetal], shell, { cast: true });
  mk(tubeCurve([V(0.1, 0.0, 0.05), V(0.2, 0.01, 0.0), V(0.28, 0.06, -0.06), V(0.31, 0.11, -0.08)], 16, 0.012, 8), chrome, shell);
  const cartMat = pbr({ color: accentCol, rough: 0.35, metal: 0.3, cc: 0.8, ccRough: 0.1 });
  mk(rbox(0.15, 0.1, 0.22, 2, 0.015), cartMat, shell, { p: [0, -0.06, 0.06], cast: true });
  mk(box(0.155, 0.02, 0.22), satinBlack, shell, { p: [0, -0.005, 0.06] });
  for (const x of [-0.05, 0.05]) mk(cyl(0.012, 0.012, 0.03, 8), chrome, shell, { p: [x, 0.03, 0.04] });
  rod(V(0, -0.1, 0.16), V(0, -0.125, 0.2), 0.005, chrome, shell);
  mk(cyl(0, 0.008, 0.02, 6), pbr({ color: 0xffffff, rough: 0.05, metal: 0.2 }), shell, { p: [0, -0.135, 0.2], r: [Math.PI, 0, 0] });
  rod(V(PIVOT.x, -0.05, PIVOT.z - 0.4), V(PIVOT.x + 0.2, -0.08, -2.48), 0.02, satinBlack, root);

  if (await step()) return null;
  // ── controls: power, start/stop, 33/45, strobe, target light, pitch fader, BPM display
  const ctl = grp(root);
  const btnMat = pbr({ color: 0x24262e, rough: 0.35, metal: 0.7 });
  const labelTex = (txt, w, h, size = 26) => canvasTex(w, h, (g) => { g.clearRect(0, 0, w, h); g.fillStyle = '#c9ccd4'; g.font = `600 ${size}px "JetBrains Mono", monospace`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(txt, w / 2, h / 2); });
  const printOn = (txt, x, z, w, h, s, y = -0.048) => mk(plane(w, h), decal(labelTex(txt, 256, Math.round(256 * h / w), s), 0xffffff, { alpha: 0.75 }), ctl, { p: [x, y, z], r: [-Math.PI / 2, 0, 0] });
  const power = grp(ctl, { p: [-2.36, -0.05, 1.9] });
  turn([[0, 0], [0.24, 0], [0.24, 0.06], [0.2, 0.1], [0, 0.1]], btnMat, power, 40);
  mk(torus(0.27, 0.012, 6, 48), led(0xff5a3c, 2), power, { p: [0, 0.005, 0], r: [Math.PI / 2, 0, 0], name: 'glow' });
  mk(box(0.03, 0.012, 0.14), led(0xffffff), power, { p: [0, 0.105, -0.1] });
  printOn('POWER', -2.36, 2.27, 0.6, 0.12, 40);
  mk(rbox(0.62, 0.08, 0.46, 3, 0.03), btnMat, ctl, { p: [-1.6, -0.04, 2.06], cast: true });
  printOn('START · STOP', -1.6, 2.06, 0.56, 0.1, 30, 0.002);
  const speedLeds = [];
  [['33', -0.94, 2.2], ['45', -0.5, 2.2]].forEach(([n, x, z]) => {
    mk(rbox(0.38, 0.06, 0.18, 2, 0.02), btnMat, ctl, { p: [x, -0.045, z] });
    printOn(n, x + 0.04, z, 0.3, 0.12, 60, -0.012);
    const lm = led(0x2a2a2a); speedLeds.push(lm);
    mk(circle(0.025, 12), lm, ctl, { p: [x - 0.12, -0.012, z], r: [-Math.PI / 2, 0, 0], name: 'glow' });
  });
  const strobe = grp(ctl, { p: [-2.4, -0.05, 1.05] });
  turn([[0, 0], [0.16, 0], [0.16, 0.14], [0, 0.14]], btnMat, strobe, 24);
  const strobeLensMat = led(0xff3a24);
  mk(sphere(0.11, 16, 8, 0, Math.PI / 2), strobeLensMat, strobe, { p: [0, 0.14, 0], name: 'glow' });
  const strobeGlow = glowSprite(0xff3a24, 0.9, 0.5, strobe, [0, 0.2, 0]);
  const tlight = grp(ctl, { p: [-2.4, -0.05, -1.95] });
  turn([[0, 0], [0.13, 0], [0.13, 0.04], [0, 0.04]], btnMat, tlight, 24);
  const tStalk = grp(tlight, { dyn: true, r: [0, 0.6, 0] });
  rod(V(0, 0, 0), V(0, 0.55, 0), 0.03, chrome, tStalk);
  mk(cyl(0.07, 0.07, 0.14, 16), btnMat, tStalk, { p: [0.06, 0.55, 0], r: [0, 0, Math.PI / 2] });
  const tBeam = glowSprite(0xffe8c0, 0.7, 0.6, tStalk, [0.16, 0.55, 0]);
  mk(box(0.08, 0.02, 2.0), led(0x050506), ctl, { p: [3.35, -0.046, 0.5], s: [1, 1, 0.9] });
  const tickMat = led(0x8a8d96);
  for (let i = 0; i <= 16; i++) mk(box(i % 4 ? 0.08 : 0.16, 0.005, 0.012), tickMat, ctl, { p: [3.2 - (i % 4 ? 0 : 0.04), -0.046, -0.35 + i * (1.7 / 16)] });
  const fader = grp(ctl, { p: [3.35, -0.04, 0.5] });
  mk(rbox(0.34, 0.14, 0.18, 2, 0.03), satinBlack, fader, { p: [0, 0.07, 0], cast: true });
  mk(box(0.34, 0.005, 0.02), led(0xffffff), fader, { p: [0, 0.142, 0] });
  mk(circle(0.03, 12), led(0x46ff8a, 1.5), ctl, { p: [3.6, -0.044, 0.5], r: [-Math.PI / 2, 0, 0], name: 'glow' });
  [['±8', 3.1, 2.08], ['±16', 3.48, 2.08]].forEach(([n, x, z]) => { mk(rbox(0.3, 0.05, 0.16, 2, 0.02), btnMat, ctl, { p: [x, -0.05, z] }); printOn(n, x, z, 0.26, 0.1, 54, -0.02); });
  printOn('PITCH', 3.35, 1.55, 0.5, 0.1, 44);
  // BPM display: the tempo of the music, or the speed
  const dispTex = new DynamicTexture('disp', { width: 256, height: 96 }, scene, false, Texture.BILINEAR_SAMPLINGMODE);
  const dispMat = led(0xffffff, 1.3); dispMat.emissiveTexture = dispTex;
  mk(plane(0.8, 0.3), dispMat, ctl, { p: [2.42, -0.046, 2.08], r: [-Math.PI / 2, 0, 0], name: 'glow' });
  mk(rbox(0.88, 0.03, 0.38, 2, 0.01), satinBlack, ctl, { p: [2.42, -0.062, 2.08] });
  let dispText = '';
  function drawDisplay(txt, sub) {
    if (txt + sub === dispText) return; dispText = txt + sub;
    const g = dispTex.getContext(); g.fillStyle = '#07080a'; g.fillRect(0, 0, 256, 96);
    g.fillStyle = '#ff7a3c'; g.shadowColor = '#ff7a3c'; g.shadowBlur = 10; g.font = '700 52px "JetBrains Mono", monospace'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(txt, 196, 50);
    g.shadowBlur = 0; g.font = '600 18px "JetBrains Mono", monospace'; g.fillStyle = '#a0522d'; g.textAlign = 'left'; g.fillText(sub, 202, 60);
    dispTex.update(true);
  }
  drawDisplay('33', 'RPM');
  for (const [x, z] of [[-2.4, 2.0], [3.4, 2.0], [-2.4, -2.1], [3.4, -2.1]]) turn([[0, 0], [0.32, 0], [0.34, 0.1], [0.28, 0.2], [0, 0.2]], darkMetal, root, 32, { p: [x, TOP, z] });
  mk(plane(0.9, 0.16), decal(labelTex('STREYN', 256, 46, 34), 0xffffff, { alpha: 0.6 }), root, { p: [-2.2, -0.36, 2.426] });

  if (await step()) return null;
  // ── the dot visualizer: a ring of dots around the platter that moves with the music (thin instances, one draw)
  const RING_N = 72, RING_R = 3;
  const dotsMat = new PBRMaterial('dots', scene); dotsMat.unlit = true; dotsMat.albedoColor = Color3.White();
  const ringDots = mk(rotX(circle(0.026, 10), -Math.PI / 2), dotsMat, root, { dyn: true, name: 'glow' }); ringDots.receiveShadows = false;
  const dotCols = new Float32Array(RING_N * RING_R * 4);
  { const arr = new Float32Array(RING_N * RING_R * 16);
    for (let i = 0; i < RING_N; i++) for (let j = 0; j < RING_R; j++) { const a = (i / RING_N) * TAU, r = 1.93 + j * 0.075; Matrix.Translation(Math.cos(a) * r, -0.046, Math.sin(a) * r).copyToArray(arr, (i * RING_R + j) * 16); }
    ringDots.thinInstanceSetBuffer('matrix', arr, 16, true); ringDots.thinInstanceSetBuffer('color', dotCols, 4, false); }
  const offCol = lin(0x1a1b22);
  const bandsArr = new Float32Array(32), bandsS = new Float32Array(32);
  function dotFrame(t, eS, real, on) {
    // in the app the dots only ever show the real sound (dark while there is none); without sound a calm imitation
    if (!real) for (let i = 0; i < 32; i++) { const x = i / 32; bandsArr[i] = bands ? 0 : on * (eS * (0.75 - x * 0.45) + 0.12 + 0.12 * Math.sin(t * (2 + x * 5) + i * 0.7) * Math.sin(t * 0.9 + i)); }
    for (let i = 0; i < 32; i++) bandsS[i] += (Math.max(0, Math.min(1, bandsArr[i])) - bandsS[i]) * (bandsArr[i] > bandsS[i] ? 0.55 : 0.12);
    for (let i = 0; i < RING_N; i++) {
      const k = i / RING_N, b = bandsS[Math.min(31, Math.floor((k < 0.5 ? k * 2 : (1 - k) * 2) * 31))];
      for (let j = 0; j < RING_R; j++) {
        const lit = clamp01(b * 3.4 - j), o = (i * RING_R + j) * 4, m = 1 + lit * 1.4;
        dotCols[o] = lerp(offCol.r, accentCol.r, lit) * m; dotCols[o + 1] = lerp(offCol.g, accentCol.g, lit) * m; dotCols[o + 2] = lerp(offCol.b, accentCol.b, lit) * m; dotCols[o + 3] = 1;
      }
    }
    ringDots.thinInstanceBufferUpdated('color');
  }

  if (await step()) return null;
  // ── records
  const covers = tracks.map(() => null);
  const texs = [];
  const texFor = (i) => texs[i] || plainVinyl;
  const vinylFrom = (im) => canvasTex(vinylCanvas(accentHex, true, im, VS));
  tracks.forEach((tr, i) => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => { if (tr.freed || disposed) return; covers[i] = im; texs[i] = vinylFrom(im); if (i === cur) vinylMat.albedoTexture = texs[i]; };
    im.src = tr.cover;
  });

  // ── the sleeve that carries records between crate and turntable
  const slot = grp(crate, { p: [0, 1.85, 1.2], r: [-0.28, 0, 0] });
  crate.computeWorldMatrix(true); slot.computeWorldMatrix(true);
  const SLOT_P = V(), SLOT_Q = new Quaternion(); slot.getWorldMatrix().decompose(undefined, SLOT_Q, SLOT_P);
  const sleeveMat = pbr({ map: coverTex[0] || whiteTex, rough: 0.7 });
  const sleeve = mk(box(3.66, 3.66, 0.09), [sleeveSide, sleeveSide, sleeveSide, sleeveSide, sleeveMat, sleeveSide], root, { cast: true, dyn: true, name: 'sleeve' });
  const HOVER_P = V(5.0, 3.7, 1.4), HOVER_Q = E(-0.06, -0.42, 0.02);
  const SX = Vector3.TransformNormal(V(1, 0, 0), Matrix.FromQuaternionToRef(HOVER_Q, new Matrix()));
  const SIDE_P = HOVER_P.add(SX.scale(-3.95));
  const UP_Q = HOVER_Q.multiply(E(Math.PI / 2, 0, 0));
  const REC_P = V(0, 0.08, 0);
  const bez = (a, b, c, d, k) => { const u = 1 - k; return a.scale(u * u * u).add(b.scale(3 * u * u * k)).add(c.scale(3 * u * k * k)).add(d.scale(k * k * k)); };
  function sleevePath(k) { const e = sine(k); return [bez(SLOT_P, SLOT_P.add(V(0, 4.2, 0)), HOVER_P.add(V(1.2, 1.4, 0)), HOVER_P, e), Quaternion.Slerp(SLOT_Q, HOVER_Q, sine((k - 0.25) / 0.75))]; }
  const qFlat = (a) => Quaternion.RotationAxis(V(0, 1, 0), a);
  function recordPath(k, a) { const e = sine(k); return [bez(REC_P, REC_P.add(V(0, 2.6, 0)), SIDE_P.add(V(-0.6, 0.8, 0.3)), SIDE_P, e), Quaternion.Slerp(qFlat(a), UP_Q, sine((k - 0.15) / 0.7))]; }

  if (await step()) return null;
  // ── merge everything that never moves on its own into one mesh per material (far fewer draw calls)
  const isDyn = (n) => { for (let p = n; p; p = p.parent) if (p.metadata?.dyn || dynMeshes.has(p)) return true; return false; };
  // the nearest moving group a mesh rides on (null: the room itself)
  const anchor = (n) => { for (let p = n.parent; p; p = p.parent) if (p.metadata?.dyn) return p; return null; };
  // the room is merged in parts (the deck, left, middle, right), so parts out of view are skipped and the deck has its own shadow casters
  const inDeck = (c) => Math.abs(c.x - 0.6) < 4.5 && Math.abs(c.z) < 3.5 && c.y > -1.5 && c.y < 4;
  const region = (m) => { const c = m.getBoundingInfo().boundingSphere.centerWorld; return inDeck(c) ? 'deck' : c.x < -8 ? 'L' : c.x > 8 ? 'R' : 'M'; };
  async function bake() {
    const buckets = new Map(), done = [];
    const tmpP = V(), tmpN = V();
    let sl = performance.now();
    for (const m of scene.meshes.slice()) {
      // breaks in between, so a room built in the background never holds the page for long
      if (performance.now() - sl > 25) { if (await step()) return false; sl = performance.now(); }
      if (!(m instanceof Mesh) || m.billboardMode || m.hasThinInstances || !m.getIndices() || m.material instanceof ShaderMaterial) continue;
      if (dynMeshes.has(m) || m.name === 'glow' || m.name === 'screen') continue;
      const host = anchor(m);
      if (!host && isDyn(m)) continue;
      const wm = m.computeWorldMatrix(true), inv = host ? host.computeWorldMatrix(true).clone().invert() : Matrix.Identity(), rel = wm.multiply(inv);
      const nm = rel.clone().invert().transpose();
      const P = m.getVerticesData('position'), N = m.getVerticesData('normal'), U = m.getVerticesData('uv'), I = m.getIndices();
      const subs = m.subMeshes || [];
      for (const sm of subs) {
        const mat = m.material instanceof MultiMaterial ? m.material.subMaterials[sm.materialIndex] : m.material;
        const keyId = (host ? host.uniqueId : region(m)) + ':' + mat.uniqueId + ':' + (casters.includes(m) ? 1 : 0);
        let b = buckets.get(keyId); if (!b) buckets.set(keyId, (b = { host, mat, cast: casters.includes(m), deck: !host && region(m) === 'deck', p: [], n: [], u: [], i: [] }));
        const remap = new Map();
        for (let q = sm.indexStart; q < sm.indexStart + sm.indexCount; q++) {
          const vi = I[q]; let ni = remap.get(vi);
          if (ni === undefined) {
            ni = b.p.length / 3; remap.set(vi, ni);
            Vector3.TransformCoordinatesFromFloatsToRef(P[vi * 3], P[vi * 3 + 1], P[vi * 3 + 2], rel, tmpP); b.p.push(tmpP.x, tmpP.y, tmpP.z);
            Vector3.TransformNormalFromFloatsToRef(N[vi * 3], N[vi * 3 + 1], N[vi * 3 + 2], nm, tmpN); tmpN.normalize(); b.n.push(tmpN.x, tmpN.y, tmpN.z);
            b.u.push(U ? U[vi * 2] : 0, U ? U[vi * 2 + 1] : 0);
          }
          b.i.push(ni);
        }
      }
      done.push(m);
    }
    for (const m of done) { const ci = casters.indexOf(m); if (ci >= 0) casters.splice(ci, 1); m.dispose(false, false); }
    for (const b of buckets.values()) {
      const m = new Mesh((b.deck ? 'deck' : 'baked') + meshN++, scene); vd(b.p, b.n, b.u, b.i, null, false).applyToMesh(m, false);
      m.material = b.mat; m.receiveShadows = true; if (b.host) m.parent = b.host;
      if (b.cast) casters.push(m);
      if (!b.host) m.freezeWorldMatrix();
      m.isPickable = false;
    }
    // MultiMaterials left without meshes
    for (const mm of scene.multiMaterials.slice()) if (!scene.meshes.some((x) => x.material === mm)) mm.dispose(false, false);
  }
  if ((await bake()) === false || disposed) return null;
  scene.meshes.forEach((m) => { m.isPickable = false; });

  if (await step()) return null;
  // ── shadows: the key light (soft) and the deck spot (sharper, deck only). Both maps are drawn only when something that
  // casts has moved (see frame), not every frame
  // (drawn rarely, so a sharp map costs memory, not frame time)
  const keySG = new ShadowGenerator(2048, key);
  keySG.bias = 0.0008; keySG.normalBias = 0.03;
  if (webgl2) { keySG.usePercentageCloserFiltering = true; keySG.filteringQuality = tier ? ShadowGenerator.QUALITY_MEDIUM : ShadowGenerator.QUALITY_LOW; }
  else keySG.usePoissonSampling = true;
  keySG.darkness = 0;
  casters.forEach((m) => keySG.addShadowCaster(m, false));
  keySG.getShadowMap().refreshRate = 0;
  let deckSG = null;
  if (tier > 0) {
    deckSG = new ShadowGenerator(tier === 2 ? 1024 : 512, deckSpot);
    deckSG.bias = 0.0006; deckSG.normalBias = 0.02;
    if (webgl2) { deckSG.usePercentageCloserFiltering = true; deckSG.filteringQuality = ShadowGenerator.QUALITY_LOW; }
    casters.filter((m) => m.name.startsWith('deck')).forEach((m) => deckSG.addShadowCaster(m, false));
    for (const n of [platter, vinyl, yaw]) n.getChildMeshes().forEach((m) => deckSG.addShadowCaster(m, false));
    deckSG.addShadowCaster(sleeve, false);
    deckSG.getShadowMap().refreshRate = 0;
  }
  // the moving parts cast too (they are not merged)
  for (const n of [platter, vinyl, yaw]) n.getChildMeshes().forEach((m) => keySG.addShadowCaster(m, false));
  keySG.addShadowCaster(sleeve, false);
  const shadowsNow = () => { keySG.getShadowMap().resetRefreshCounter(); deckSG?.getShadowMap().resetRefreshCounter(); };

  if (await step()) return null;
  // ── post: bloom, depth of field, ACES tone mapping, vignette, a colour grade per light scene → the shot mix. No glow layer and no SSAO: both drew
  // the whole room again every frame (the glow layer doubled the draw calls), the lamps and LEDs bloom on their own
  const fx = new DefaultRenderingPipeline('fx', true, scene, [camera]);
  fx.samples = webgl2 && tier === 2 ? 4 : 1;
  fx.fxaaEnabled = tier < 2;
  fx.imageProcessingEnabled = true;
  const ip = fx.imageProcessing;
  ip.toneMappingEnabled = true; ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
  ip.contrast = 1.08; ip.vignetteEnabled = true; ip.vignetteWeight = 1.6; ip.vignetteStretch = 0.15; ip.vignetteColor = new Color4(0, 0, 0, 0); ip.vignetteCameraFov = 0.6;
  // bloom only on what is really bright (lamp shades, flames, the fire, fairy lights, LEDs) and only a soft halo, no haze
  fx.bloomEnabled = tier > 0; fx.bloomThreshold = 1.15; fx.bloomKernel = 48; fx.bloomScale = 0.5; fx.bloomWeight = mood.bloom;
  // no grain, no colour fringes, no sharpening (V2): the picture stays clean and soft
  // depth of field: only the close shots get a shallow focus (strong GPUs)
  fx.depthOfFieldEnabled = tier === 2;
  if (tier === 2) { fx.depthOfFieldBlurLevel = 0; fx.depthOfField.focalLength = 50; fx.depthOfField.fStop = 22; fx.depthOfField.focusDistance = 10000; fx.depthOfField.lensSize = 50; }
  const EXP = 1.62; // three.js' ACES has a built-in 1/0.6 exposure; Babylon's does not
  // shot mix: a copy pass at the end keeps the last frame; during a fade it leaves the chain and its picture is mixed in
  let snap = null, mix = null;
  if (tier > 0) {
    snap = new PassPostProcess('snap', 1, camera, Texture.BILINEAR_SAMPLINGMODE, engine, false);
    mix = new PostProcess('mix', 'roomMix', ['p', 'mode'], ['oldSampler'], 1, null, Texture.BILINEAR_SAMPLINGMODE, engine, false);
    mix.onApply = (e) => { e.setTextureFromPostProcess('oldSampler', snap); e.setFloat('p', mixP); e.setFloat('mode', mixMode); };
  }
  let mixP = 0, mixMode = 2, mixOn = false;
  // keeps snap/mix the last post process of the camera, even after the pipeline was built again
  function fixOrder() {
    if (!snap) return;
    const want = mixOn ? mix : snap, other = mixOn ? snap : mix;
    camera.detachPostProcess(other);
    const list = camera._postProcesses.filter(Boolean);
    if (list[list.length - 1] !== want) { camera.detachPostProcess(want); camera.attachPostProcess(want); }
  }
  fixOrder();
  scene.blockMaterialDirtyMechanism = false;

  if (await step()) return null;
  // ── layout / camera
  let W = 1, H = 1, mx = 0, my = 0, tx = 0, ty = 0, scrollT = 0;
  function resize() {
    // layout size, not the rendered one: a scale() animation on the way in must not shrink the drawing buffer
    const r = canvas.getBoundingClientRect();
    W = Math.max(1, canvas.offsetWidth || r.width); H = Math.max(1, canvas.offsetHeight || r.height);
    const eff = Math.max(0.4, Math.min(maxDpr, Math.sqrt(pixCap / (W * H))) * dpr);
    canvas.width = Math.round(W * eff); canvas.height = Math.round(H * eff);
    engine.setHardwareScalingLevel(1 / eff);
    engine.resize(true);
    pxScale = engine.getRenderHeight() / 2;
    dirty = true;
  }
  let pxScale = 400;
  const onMove = (e) => { tx = (e.clientX / innerWidth) * 2 - 1; ty = (e.clientY / innerHeight) * 2 - 1; };
  const onScroll = () => { scrollT = Math.min(1, scrollY / innerHeight); };
  addEventListener('resize', resize);
  // also when the canvas itself changes size, e.g. a room built ahead of time is put on the page
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (canvas.offsetWidth !== W || canvas.offsetHeight !== H) resize(); }) : null;
  ro?.observe(canvas);
  offs.push(() => ro?.disconnect());
  resize();
  addEventListener('pointermove', onMove, { passive: true });
  if (follow) addEventListener('scroll', onScroll, { passive: true });
  offs.push(() => { removeEventListener('resize', resize); removeEventListener('pointermove', onMove); removeEventListener('scroll', onScroll); });

  // ── camera moves. Each move travels from pose a to pose b while it is on screen.
  // pose: [azimuth, elevation, distance, target, roll, fov]
  const MV = {
    room: { a: [-0.42, 0.3, 30, [1.5, -1.5, -1], 0, 30] },
    wide: { a: [-0.55, 0.62, 12.9, [0.5, -0.35, 0], 0, 30] },
    deck: { a: [-0.55, 0.42, 19, [3.4, 1.0, 0], -0.02, 30], b: [-0.25, 0.32, 16.5, [3.6, 1.2, 0], 0.01, 30] },
    deck2: { a: [-0.1, 0.3, 16, [2.4, 0.6, 0], 0.02, 30], b: [-0.45, 0.4, 14, [1.2, 0.2, 0], -0.02, 30] },
    sleeve: { a: [-0.8, 0.26, 12, [3.6, 3.0, 1.0], 0.03, 30], b: [-0.25, 0.12, 9.5, [2.6, 2.6, 1.0], -0.02, 32] },
    needle: { a: [-0.6, 0.38, 3.9, [1.35, 0.1, 0.7], -0.04, 30], b: [0.15, 0.14, 2.7, [1.3, 0.05, 0.7], 0.05, 30] },
    label: { a: [-1.2, 0.62, 5.6, [0, 0.1, 0], 0.12, 30], b: [-0.1, 1.35, 3.6, [0, 0.1, 0], -0.08, 30] },
    low: { a: [1.25, 0.05, 9, [0.5, 0.05, 0], 0.04, 30], b: [0.2, 0.13, 7, [0.5, 0.1, 0], -0.03, 30] },
    top: { a: [-1.0, 1.46, 13, [0.4, 0, 0], 0, 30], b: [0.6, 1.49, 9, [0.4, 0, 0], 0, 30] },
    arm: { a: [-1.6, 0.26, 4.6, [2.0, 0.35, -1.0], 0.05, 30], b: [-0.7, 0.5, 3.1, [1.6, 0.3, -0.6], -0.05, 30] },
    crate: { a: [-0.6, 0.45, 11, [7.4, 1.4, 0.4], 0.03, 30], b: [0.15, 0.22, 7, [7.6, 1.7, 0.4], -0.02, 30] },
    shelf: { a: [-0.9, 0.12, 23, [17.4, -1.5, -1.4], -0.03, 30], b: [-0.3, 0.28, 17, [17.0, 0, -1.4], 0.03, 30] },
    amp: { a: [-0.6, 0.3, 13, [17.2, 2.3, -1.0], 0.04, 30], b: [0.05, 0.1, 9, [17.5, 2.4, -1.0], -0.03, 30] },
    phones: { a: [-1.0, 0.35, 10, [11.3, 1.3, 0.8], 0.05, 30], b: [0.3, 0.2, 7.5, [11.3, 1.4, 0.8], -0.04, 30] },
    cds: { a: [1.1, 0.45, 8, [-9.2, 0.2, 1.5], -0.04, 30], b: [0.25, 0.22, 5.4, [-9.2, 0.3, 1.5], 0.04, 30] },
    mug: { a: [0.6, 0.32, 9, [-3.8, 0.4, 1.0], 0.04, 30], b: [-0.3, 0.2, 6.8, [-3.9, 0.3, 0.6], -0.03, 30] },
    // dolly zoom: the camera pulls back while the lens zooms in
    speaker: { a: [0.55, 0.2, 7, [-6.4, 1.6, -1.0], 0, 44], b: [0.75, 0.22, 15, [-6.4, 1.6, -1.0], 0, 21] },
    wall: { a: [-0.5, 0.02, 15, [-9.6, 5.2, -4.0], 0.02, 30], b: [0.3, 0.12, 11, [-7.6, 5.4, -4.0], -0.02, 30] },
    ledge: { a: [-0.5, 0.05, 12, [10.2, 5.4, -4.0], 0.04, 30], b: [0.4, -0.05, 9, [13.2, 5.6, -4.0], -0.03, 30] },
    roomL: { a: [0.62, 0.2, 36, [-1, -0.8, -2], -0.02, 30], b: [0.42, 0.26, 32, [1, -0.6, -2], 0.01, 30] },
    roomR: { a: [-0.72, 0.16, 38, [6, -0.8, -2], 0.02, 30], b: [-0.5, 0.22, 34, [4, -0.6, -2], -0.01, 30] },
    floorWide: { a: [0.25, -0.02, 30, [2.5, -0.6, -2], 0, 32], b: [-0.2, 0.02, 27, [3.5, -0.4, -2], 0, 32] },
    pullback: { a: [-0.3, 0.42, 9, [0.5, 0.1, 0], 0, 30], b: [-0.18, 0.24, 34, [3, -0.8, -2], 0, 30] },
    high: { a: [-0.35, 0.95, 32, [3, -2.2, -2], 0.02, 30], b: [0.25, 0.85, 28, [2, -2, -2], -0.02, 30] },
    along: { a: [-1.32, 0.1, 22, [1, 0.2, -1], 0.02, 32], b: [-1.18, 0.18, 19, [2.5, 0.4, -1], -0.01, 32] },
    alongR: { a: [1.12, 0.14, 21, [-3, 0.6, -1], -0.02, 32], b: [0.98, 0.2, 18, [-4, 0.8, -1], 0.01, 32] },
    spk2: { a: [0.05, 0.1, 12, [-6.1, 1.6, 0], 0.03, 30], b: [0.45, 0.18, 9.5, [-6.15, 1.5, 0], -0.03, 30] },
    fly: { path: [V(-20, 10, 13), V(-13, 4.2, 11), V(-7, 2.4, 10.5), V(-1, 3.4, 10.5), V(5, 4.2, 11), V(10.5, 2.8, 10), V(15, 1.6, 13), V(22, 4.0, 17)],
      look: [V(-20.4, 3, -3), V(-9.0, 0.4, 0.6), V(-6.4, 1.8, -1), V(0.5, 0.2, 0), V(7.4, 1.6, 0.4), V(11, 1.2, -0.2), V(17, 1.0, -2.4), V(17, 2.4, -2.4)], roll: [0.06, -0.06] },
    window: { a: [-0.35, 0.04, 14, [1.2, 5.9, -4.4], 0.02, 30], b: [0.1, -0.03, 10.5, [1.2, 6.5, -4.4], -0.02, 30] },
    rain: { a: [0.12, 0.02, 4.4, [0.2, 6.6, -4.4], -0.02, 30], b: [-0.14, 0.06, 3.3, [2.4, 5.6, -4.4], 0.03, 30] },
    candles: { a: [-0.5, 0.25, 4.6, [4.75, 0.3, -2.75], 0.03, 32], b: [-0.18, 0.12, 3.3, [4.75, 0.4, -2.75], -0.03, 34] },
    sill: { a: [0.35, 0.1, 5.5, [0.4, 3.6, -3.9], 0.02, 30], b: [-0.2, 0.18, 4.2, [1.6, 3.7, -3.9], -0.02, 30] },
    queue: { a: [-0.1, 0.06, 13, [-3, 10.1, -4.4], 0.02, 30], b: [0.1, 0.0, 13, [10, 10.1, -4.4], -0.02, 30] },
    polaroid: { a: [-0.25, 0.04, 6.2, [3, 9.9, -4.4], 0.03, 30], b: [0.2, -0.02, 4.6, [6.5, 9.9, -4.4], -0.02, 30] },
    chair: { a: [0.95, 0.32, 13, [-15.4, -4.2, 4.2], 0.02, 30], b: [0.45, 0.22, 10, [-15.4, -4.0, 4.2], -0.02, 30] },
    plant: { a: [0.55, 0.12, 14, [-26.4, -3.2, -0.6], 0.02, 30], b: [0.15, 0.05, 11.5, [-26.4, -2.8, -0.6], -0.03, 30] },
    lampF: { a: [0.55, -0.12, 9, [-14.2, 3.8, -2.4], -0.03, 32], b: [0.1, -0.2, 7, [-14.2, 4.2, -2.4], 0.03, 32] },
    tlamp: { a: [-0.55, 0.15, 8, [11.5, 1.3, -2.6], 0.03, 30], b: [-0.12, 0.05, 6.4, [11.5, 1.5, -2.6], -0.02, 30] },
    books: { a: [0.5, 0.3, 6.5, [-10.0, 0.6, -2.7], -0.03, 30], b: [0.12, 0.2, 5, [-10.0, 0.8, -2.7], 0.03, 30] },
    side: { a: [0.2, 0.35, 8, [-12.0, -4.0, 5.6], 0.03, 32], b: [-0.3, 0.25, 6.2, [-12.0, -4.1, 5.6], -0.02, 32] },
    crane: { path: [V(3, -5.2, 15), V(2.5, -1.5, 13), V(1.8, 3.5, 11.5), V(1.4, 8.6, 12)], look: [V(1.5, -4.5, 1), V(1.2, -0.4, 0), V(1.2, 4.8, -4.4), V(2.5, 9.3, -4.4)], roll: [0, 0] },
    orbit: { path: Array.from({ length: 7 }, (_, i) => { const a = -1.15 + (i / 6) * 2.1; return V(0.5 + Math.sin(a) * 7.5, 3.0 - Math.cos(i) * 0.4, Math.cos(a) * 7.5); }), look: Array.from({ length: 7 }, () => V(0.6, 0.1, 0)), roll: [0.03, -0.03] },
    cozy: { path: [V(-14, -1.5, 13), V(-9, 0.5, 10), V(-3, 1.8, 8), V(2, 2.6, 7)], look: [V(-15.4, -4.2, 4.2), V(-10, -1, 1), V(-3, 0.3, 0), V(1, 0.2, 0)], roll: [-0.03, 0.02] },
    line: { path: [V(-8, 9.0, 2), V(-1, 9.4, 1.5), V(6, 9.2, 1.5), V(14, 9.0, 2)], look: [V(-6, 10.1, -4.4), V(1, 10.0, -4.4), V(8, 10.0, -4.4), V(15.5, 10.1, -4.4)], roll: [0.02, -0.02] },
    // the fireplace: the fire, the flames up close, the mantel, the chair beside it, the room seen from the chair
    fire: { a: [0.25, 0.08, 9, [-20.4, -4.6, -2.6], 0.02, 30], b: [-0.1, 0.05, 6.5, [-20.4, -4.8, -2.6], -0.02, 32] },
    hearth: { a: [0.35, 0.02, 4.6, [-20.4, -5.1, -3.3], 0.03, 34], b: [-0.2, 0.06, 3.6, [-20.3, -5.0, -3.4], -0.02, 36] },
    mantel: { a: [-0.4, 0.15, 10, [-20.4, -1.0, -3.0], 0.02, 30], b: [0.25, 0.1, 8, [-19.8, -1.0, -3.0], -0.02, 30] },
    fireside: { a: [0.18, 0.16, 17, [-18.5, -3.6, 0.6], 0.02, 30], b: [-0.08, 0.12, 14, [-18.2, -3.4, 0.4], -0.02, 30] },
    fromChair: { path: [V(-12.5, -0.9, 12.5), V(-10.8, -0.6, 13.2), V(-9, -0.3, 13.6)], look: [V(-1, -0.3, -1), V(0.5, 0, -1), V(2, 0.4, -1)], roll: [0.01, -0.01] },
    hearthGlide: { path: [V(-27, -4.0, 4.5), V(-24, -4.4, 2.8), V(-21, -4.5, 2.4), V(-18.8, -4.2, 1.6)], look: [V(-22, -5, -2), V(-20.8, -5, -3), V(-20.4, -4.9, -3.2), V(-19.5, -4.6, -3)], roll: [-0.02, 0.02] },
    controls: { a: [-0.35, 0.55, 3.6, [-1.6, -0.05, 1.9], 0.03, 30], b: [0.25, 0.45, 3.0, [-1.0, -0.05, 1.9], -0.02, 30] },
    pitch: { a: [-0.9, 0.5, 3.4, [3.3, 0.0, 0.8], -0.03, 30], b: [-0.4, 0.38, 2.7, [3.3, 0.0, 0.5], 0.03, 32] },
    dots: { a: [-0.25, 0.08, 5.0, [0.6, -0.4, 2.4], 0.02, 30], b: [0.3, 0.12, 4.0, [1.2, -0.4, 2.4], -0.02, 30] },
    ring: { a: [-0.2, 0.75, 5.2, [0.2, 0, 0.8], 0.04, 30], b: [0.4, 0.6, 4.4, [0.6, 0, 0.6], -0.03, 30] },
    gimbal: { a: [-1.9, 0.35, 2.8, [2.2, 0.4, -1.4], 0.04, 30], b: [-1.3, 0.2, 2.2, [2.0, 0.35, -1.1], -0.03, 32] },
    shellCam: { a: [0.9, 0.12, 2.0, [1.25, 0.15, 0.95], 0.03, 32], b: [0.45, 0.06, 1.6, [1.25, 0.12, 0.85], -0.03, 34] },
    nowCard: { a: [-0.5, 0.2, 4.4, [4.7, -0.05, 1.55], 0.02, 30], b: [-0.1, 0.12, 3.5, [4.7, -0.05, 1.55], -0.02, 30] },
    coffee: { a: [-0.6, 0.55, 10, [2.4, -4.5, 9.6], 0.02, 30], b: [0.3, 0.75, 8, [2.6, -4.6, 9.8], -0.02, 30] },
    pampas: { a: [0.5, 0.05, 7, [1.2, -2.2, 9.5], 0.03, 32], b: [-0.2, 0.15, 5.5, [1.2, -1.7, 9.5], -0.03, 32] },
    clock: { a: [-0.45, -0.02, 9, [21.4, 8.3, -4.4], 0.02, 30], b: [0.12, -0.08, 7.2, [21.3, 7.9, -4.4], -0.02, 30] },
    pendant: { a: [0.5, -0.25, 9, [-16.2, 6.2, 2.4], -0.03, 32], b: [0.0, -0.3, 7, [-16.2, 6.8, 2.4], 0.03, 32] },
    basket: { a: [0.6, 0.35, 8, [-12.9, -5.2, -0.2], 0.03, 30], b: [0.2, 0.25, 6.4, [-12.9, -5.0, -0.2], -0.02, 30] },
    rugGlide: { path: [V(-12, -5.0, 18), V(-5, -4.6, 15), V(2, -4.2, 15.5), V(8, -3.5, 17)], look: [V(-5, -5, 7), V(0, -3.5, 5), V(1.5, -1, 0), V(6, 0, -1)], roll: [-0.02, 0.03] },
    rise: { path: [V(4, -3.8, 14), V(3, -1, 9), V(2, 2.5, 6), V(1.5, 5.5, 4)], look: [V(2.6, -4.6, 9.8), V(1.5, -1, 3), V(0.8, 0, 0), V(1.2, 5.6, -4.4)], roll: [0, 0] },
    rightPan: { path: [V(10, -2.5, 20), V(16, 0, 16), V(20, 3, 12), V(21, 6.5, 9)], look: [V(12.2, -4.8, 8.4), V(17.4, -1.5, -1.4), V(21.2, 4.6, -4), V(21.4, 8.4, -4.4)], roll: [0.02, -0.02] },
    leftPan: { path: [V(-8, -2, 18), V(-13, 0.5, 13), V(-15, 4, 9), V(-12, 7.5, 6)], look: [V(-15.4, -4, 4.2), V(-16.9, -1.5, -2.9), V(-19, 7, -4.4), V(-11, 8.2, -4.4)], roll: [-0.02, 0.02] },
    sweep: { path: [V(-14, 13, 14), V(-4, 9, 12), V(6, 8, 11), V(15, 11, 12)], look: [V(-6, -0.5, -1), V(-1, -0.2, 0), V(4, 0.2, 0), V(10, 0, -1)], roll: [-0.03, 0.04] },
  };
  for (const k in MV) if (MV[k].path) { MV[k].pc = curve(MV[k].path); MV[k].lc = curve(MV[k].look); }
  // between record changes the camera wanders: a random shot each time, none of the last few again
  // the fire, the window and the chair come up more often: they are what the room is about
  const REST = [...Object.keys(MV).filter((k) => !['room', 'wide', 'deck', 'deck2', 'sleeve'].includes(k)), 'fire', 'fireside', 'hearth', 'window', 'fromChair', 'mantel'];
  const syncMode = (v) => (v === true ? 'beat' : v === 'bar' || v === 'beat' ? v : 'off');
  let restCur = null, beatMode = syncMode(beatSync); const recent = [];
  let beatNow = false, barNow = false;
  function restAt(t, from, limit) {
    const wait = beatMode === 'bar' ? 4 : 2.5;
    const due = restCur && t >= restCur[3] && (beatMode === 'off' || (beatMode === 'bar' ? barNow : beatNow) || t >= restCur[3] + wait);
    if (!restCur || due || t < restCur[1] || restCur[1] < from) {
      let k; do { k = REST[Math.floor(Math.random() * REST.length)]; } while (recent.includes(k));
      recent.push(k); if (recent.length > 8) recent.shift();
      const fast = Math.random() < 0.12, style = { amp: fast ? 1.6 : 1, spin: Math.random() < 0.2 ? (Math.random() < 0.5 ? -1 : 1) * (0.55 + Math.random() * 0.4) : 0 };
      let e = t + (MV[k].path ? (fast ? 8 : 14) + Math.random() * 4 : fast ? 5.5 + Math.random() * 1.5 : 10 + Math.random() * 5);
      if (limit - e < 3.5) e = Math.max(e, limit);
      restCur = [k, t, e + (beatMode === 'off' ? 0 : wait), e, style];
    }
    return restCur;
  }
  const T0 = 24, C = 46, CH = 24; // first change, cycle length, change duration
  const SP = manual ? 1.85 : 1; // in the app the next song waits for the change, so it runs faster
  const chg = [];
  let pending = null;
  function cyc(t) {
    const n = tracks.length || 1;
    if (!manual) { const k = Math.floor((t - T0) / C); return { k, r: t - T0 - k * C, base: T0 + k * C, prev: ((k % n) + n) % n, next: (k + 1) % n }; }
    if (!chg.length) { const r = CH + t - 7.2; return { k: -1, r, base: t - r, prev: 0, next: 0 }; }
    const k = chg.length - 1, c = chg[k]; return { k, r: (t - c.s) * SP, base: c.s, prev: k ? chg[k - 1].to : 0, next: c.to };
  }
  function shotAt(t) {
    if (t < 9) return ['intro', 0, 9];
    if (t < 16.5) return ['needle', 9, 16.5];
    if (t < T0) return ['label', 16.5, T0];
    const { base, r: u } = cyc(t);
    if (u < 7) return ['deck', base, base + 7 / SP];
    if (u < 17.5) return ['sleeve', base + 7 / SP, base + 17.5 / SP];
    if (u < CH) return ['deck2', base + 17.5 / SP, base + CH / SP];
    return restAt(t, base + CH / SP, manual ? Infinity : base + C);
  }
  function orbit(P) {
    const [az, el, d, T, r = 0, f = 30] = P;
    return { p: V(T[0] + Math.sin(az) * Math.cos(el) * d, T[1] + Math.sin(el) * d, T[2] + Math.cos(az) * Math.cos(el) * d), l: V(...T), r, f };
  }
  const flow = (k) => k * 0.8 + smooth(k) * 0.2;
  function poseAt(name, t, s, e, st) {
    const k = clamp01((t - s) / (e - s));
    if (name === 'intro') {
      const r = MV.room.a, w = MV.wide.a, i = sine(t / 8.5);
      return orbit([lerp(r[0], w[0], i) + Math.sin(i * Math.PI) * 0.35, lerp(r[1], w[1], i), lerp(r[2], w[2], i), r[3].map((v, j) => lerp(v, w[3][j], i)), Math.sin(i * Math.PI) * -0.05, 30]);
    }
    const m = MV[name];
    if (m.path) {
      const q = st ? flow(k) : smooth(k) * 0.7 + k * 0.3;
      return { p: m.pc.at(q), l: m.lc.at(q), r: lerp(m.roll[0], m.roll[1], smooth(k)) + (st ? st.spin * 0.16 * (k - 0.5) : 0), f: 30 };
    }
    if (!m.b) return orbit(m.a);
    const q = st ? flow(k) : smooth(k), A = m.a, Bp = m.b;
    const qa = st ? 0.5 + (q - 0.5) * st.amp : q, sp = st ? st.spin * (q - 0.5) : 0;
    return orbit([lerp(A[0], Bp[0], qa) + sp, lerp(A[1], Bp[1], qa), lerp(A[2], Bp[2], q), A[3].map((v, j) => lerp(v, Bp[3][j], q)), lerp(A[4], Bp[4], q) + sp * 0.12, lerp(A[5], Bp[5], q)]);
  }
  // [name, seconds, fits a beat, mode]: 0 glide, 1 cut, 2 fade, 3 dip to black, 13 drift
  const TRN = [['glide', 3.2, false, 0], ['cut', 0, true, 1], ['fade', 1.3, true, 2], ['black', 1.4, false, 3], ['drift', 1.6, false, 13], ['glide', 3.2, false, 0], ['fade', 1.3, true, 2]];
  let trn = null, lastTrn = -1;
  const testTr = roomParam('tr'); let testFrames = 0;
  function pickTransition(onBeat) {
    if (reduced) return snap ? 2 : 1;
    if (onBeat) return Math.random() < 0.35 || !snap ? 1 : 2;
    let i; do { i = Math.floor(Math.random() * TRN.length); } while (TRN[i][3] === lastTrn || (!snap && (TRN[i][3] === 2 || TRN[i][3] === 13)));
    lastTrn = TRN[i][3]; return i;
  }

  let shotE = 9, shot = 'intro', shotS = 0, from = null, switchT = 0, lastP = null, glideT = 3.6;
  // a page can steer the camera (drive): it glides to the named move and stays there until the next one
  let driveShot = null, driveReq, driveT0 = 0, driveGlide = 2.6, driveUntil = 0;
  const _up = V(0, 1, 0), _m = new Matrix();
  function aim(P) {
    const f = P.l.subtract(P.p).normalize(), rt = Vector3.Cross(f, _up).normalize();
    const pos = P.p.add(rt.scale(mx * 0.35)).add(_up.scale(-my * 0.2));
    // roll: the up vector turned around the view direction
    const up = _up.scale(Math.cos(P.r)).add(Vector3.Cross(f, _up).scale(Math.sin(P.r))).add(f.scale(Vector3.Dot(f, _up) * (1 - Math.cos(P.r))));
    camera.position.copyFrom(pos);
    Matrix.LookAtRHToRef(pos, P.l.add(rt.scale(mx * 0.35)).add(_up.scale(-my * 0.2)), up, _m); _m.invert();
    Quaternion.FromRotationMatrixToRef(_m, camera.rotationQuaternion);
    camera.fov = (fovFor(P.f) * Math.PI) / 180;
    focusOn(Vector3.Distance(P.p, P.l));
  }
  // portrait screens: every shot keeps most of the width it has on a wide screen
  function fovFor(f) {
    const a = W / H;
    if (a >= 1.2) return f;
    const half = Math.tan((f * Math.PI) / 360) * 1.6 * 0.68;
    return Math.min(70, Math.max(f, (Math.atan(half / a) * 360) / Math.PI));
  }
  // close shots get a shallow focus on their subject, wide ones stay sharp
  let fStop = 22;
  function focusOn(d) {
    if (tier !== 2) return;
    const want = d < 7 ? 1.6 + d * 0.35 : 22;
    fStop += (want - fStop) * 0.08;
    fx.depthOfField.fStop = fStop; fx.depthOfField.focusDistance = d * 1000;
  }

  // ── animation timeline (seconds)
  const T_SWING = [1.2, 5.2], T_DROP = [5.2, 7.2], T_SPIN = [6.2, 9.4];
  const RPM = (33.333 / 60) * TAU;
  let tStart = performance.now(), sceneReady = false;
  let eS = 0, lastNow = performance.now();
  const accentTo = accentCol.clone();
  let angle = 0, energy = 0, raf = 0, visible = true, lastT = 0, shown = -1;
  const fixed = roomParam('tt'), testShot = roomParam('shot');
  const start = reduced ? -10 : 0;
  if (reduced) lastT = 10;

  let heard = -1, playOn = true, playK = 1, changing = false, spinNow = 0;
  let armProg = 0, armFrom = 0, lastArmY = 0, inChange = false, parkK = 0, pausedFor = 0;
  // beats from the lows of the music, for the tempo display and (if wanted) cuts on the beat
  let lowPrev = 0, fluxAvg = 0.02, lastBeat = -9, bpm = 0, popK = 0, lowLvl = 0.3;
  let period = 0, nextBeat = 0, beatNo = 0; const beatGaps = [], slotE = [0, 0, 0, 0];
  function listen(t) {
    const real = bands ? !!bands(bandsArr) : false;
    beatNow = barNow = false;
    let onset = 0;
    if (bands && !real) energy = 0;
    if (real) {
      const low = (bandsArr[0] + bandsArr[1] + bandsArr[2] + bandsArr[3]) / 4, fl = Math.max(0, low - lowPrev);
      lowLvl = Math.max(low, lowLvl * 0.998);
      energy = Math.min(1, (0.75 * low) / Math.max(0.15, lowLvl));
      lowPrev = low; fluxAvg += (fl - fluxAvg) * 0.04;
      if (fl > fluxAvg * 2.3 + 0.025 && t - lastBeat > 0.28) {
        onset = fl;
        const gap = t - lastBeat;
        if (gap > 0.28 && gap < 1.4) { beatGaps.push(gap); if (beatGaps.length > 16) beatGaps.shift(); }
        if (beatGaps.length > 5) { const m = [...beatGaps].sort((a, b) => a - b)[beatGaps.length >> 1]; period = m; bpm = Math.round(60 / m); }
        lastBeat = t;
        if (period) { let d = t - nextBeat; d -= Math.round(d / period) * period; if (Math.abs(d) < period * 0.3) nextBeat += d * 0.5; }
      }
    }
    if (!real || t - lastBeat > 4) { period = 0; if (t - lastBeat > 4) bpm = 0; }
    if (period) {
      if (nextBeat < t - period) nextBeat = t;
      if (t >= nextBeat) {
        beatNow = true; beatNo++; nextBeat += period;
        for (let i = 0; i < 4; i++) slotE[i] *= 0.97;
        slotE[beatNo % 4] += onset || 0.6 * fluxAvg;
        let best = 0; for (let i = 1; i < 4; i++) if (slotE[i] > slotE[best]) best = i;
        barNow = beatNo % 4 === best;
      }
    } else if (onset) { beatNow = true; barNow = ++beatNo % 4 === 0; }
    return real;
  }
  const green = lin(0x46ff8a).scale(1.5), dimLed = lin(0x24252b);
  function deckFrame(t, up, eS2, real) {
    setRot(cueLever, -Math.min(1, up / 0.18) * 0.5, 0, 0);
    popK += ((spinNow > 0.3 ? 1 : 0) - popK) * 0.05;
    tStalk.position.y = -0.52 * (1 - popK); tBeam.material.alpha = 0.6 * popK;
    strobeGlow.material.alpha = 0.12 + 0.45 * spinNow; strobeLensMat.emissiveColor.set(0.3 + 0.7 * spinNow, 0.04 + 0.05 * spinNow, 0.02).scaleInPlace(1.8);
    speedLeds[0].emissiveColor.copyFrom(spinNow > 0.1 ? green : dimLed);
    drawDisplay(bpm >= 60 && bpm <= 200 ? String(bpm) : spinNow > 0.05 ? '33' : '--', bpm >= 60 && bpm <= 200 ? 'BPM' : 'RPM');
    dotFrame(t, eS2, real, Math.min(1, spinNow * 1.2));
  }

  // ── mood: sun, sky, lamps and the window follow the local time
  let lampF = 1;
  const lampBase = [[lamp, 'intensity', 46 * KP * 2.2], [tableLight, 'intensity', 16 * KP * 2.2]];
  // colour grade per light scene (colour curves: one cheap step in the image processing that already runs)
  ip.colorCurvesEnabled = true;
  let fireK = 1, fairyK = 1;
  function applyMood() {
    lampF = 0.15 + 0.85 * mood.lamps;
    ip.exposure = mood.exposure * EXP;
    key.diffuse.copyFrom(mood.key); key.intensity = mood.keyI * KD;
    const kp = V(...mood.keyPos).scale(2.4); key.position.copyFrom(kp); key.direction = kp.scale(-1).normalize();
    hemi.diffuse.copyFrom(mood.hemiSky); hemi.groundColor.copyFrom(mood.hemiGround); hemi.intensity = mood.hemiI * KH;
    scene.environmentIntensity = mood.env;
    scene.fogColor.copyFrom(mood.fog); scene.clearColor = Color4.FromColor3(mood.fog, 1);
    winMat.setColor3('sky0', mood.sky0); winMat.setColor3('sky1', mood.sky1); winMat.setFloat('moonK', mood.moon); winMat.setFloat('sunK', mood.sun); winMat.setFloat('starK', mood.stars); winMat.setFloat('snowK', mood.snow); winMat.setFloat('mistK', mood.mist); winMat.setFloat('rainK', tier ? mood.rain : 0);
    fireK = mood.fire; fairyK = mood.fairy;
    const cc = ip.colorCurves, gr = mood.grade; cc.globalHue = gr[0]; cc.globalDensity = gr[1]; cc.globalSaturation = gr[2]; cc.shadowsHue = gr[3]; cc.shadowsDensity = gr[4];
    lampBase.forEach(([o, k, b]) => { o[k] = b * lampF; });
    lampShadeMat.emissiveColor = lin(0xffb36b).scale(0.8 * lampF * 1.6); tlShadeMat.emissiveColor = lin(0xffa458).scale(0.75 * lampF * 1.6); tlGlow.material.alpha = 0.25 * lampF;
    globeMats.forEach((m) => { m.emissiveColor = lin(0xffb46a).scale(1.1 * lampF * 1.8); });
    beamMat.albedoColor = Color3.Lerp(mood.sky1, mood.key, 0.5); beamMat.alpha = mood.beam;
    deckSpot.intensity = 170 * KP * (0.5 + 0.5 * mood.lamps);
    fx.bloomWeight = mood.bloom;
  }
  applyMood();
  let moodCheck = 0, moodFrom = null, moodT0 = 0, moodFrames = 0;
  const snapMood = () => { const o = {}; for (const k in mood) o[k] = mood[k] instanceof Color3 ? mood[k].clone() : Array.isArray(mood[k]) ? mood[k].slice() : mood[k]; return o; };
  function moodTick(t) {
    if (t - moodCheck > 30) { moodCheck = t; const k = moodName(); if (k !== moodKey) { moodKey = k; moodFrom = snapMood(); moodT0 = t; } }
    if (!moodFrom) return;
    const e = sine((t - moodT0) / 6), to = MOODS[moodKey];
    for (const k in to) {
      if (mood[k] instanceof Color3) mood[k] = Color3.Lerp(moodFrom[k], lin(to[k]), e);
      else if (Array.isArray(to[k])) to[k].forEach((v, i) => { mood[k][i] = lerp(moodFrom[k][i], v, e); });
      else mood[k] = lerp(moodFrom[k], to[k], e);
    }
    applyMood();
    // the sun moves during the change: its shadows follow every 10th frame
    if (++moodFrames % 10 === 0) shadowsNow();
    if (e >= 1) { moodFrom = null; bakeEnv(); shadowsNow(); }
  }

  function cozyFrame(t, eS2) {
    drawClock();
    // reduced motion: rain, clouds, dust and the fairy lights' twinkle stand still
    const st = reduced ? 0 : t;
    pendants.forEach((p, i) => { p.material.alpha = (0.32 + Math.sin(t * 0.7 + i) * 0.03) * lampF; });
    // wrapped: float precision in the shaders stays fine in long sessions
    winMat.setFloat('time', st % 3600);
    let fl = 0;
    flames.forEach((f, i) => { const k = 0.85 + Math.sin(t * 9 + f.s) * 0.06 + Math.sin(t * 23 + f.s * 2) * 0.04 + Math.sin(t * 2.3 + f.s) * 0.05; f.fl.scaling.set(0.16 * (2 - k), 0.34 * k, 1); f.halo.material.alpha = 0.28 + k * 0.1; if (i < 3) fl += k; });
    candleLight.intensity = (6.2 * (fl / 3) + Math.sin(t * 17) * 0.25) * (0.5 + 0.5 * lampF) * KP * 2.4;
    if (bulbGlow) { bulbGlow.material.setFloat('time', st); bulbGlow.material.setFloat('energy', eS2); bulbGlow.material.setFloat('pxScale', pxScale); }
    dust.material.setFloat('time', st); dust.material.setFloat('pxScale', pxScale);
    bulbMat.emissiveColor = fairyCol.scale((1.4 + eS2 * 0.6) * (0.2 + 0.8 * fairyK));
    // the fire breathes: slow swells, quick flickers, a little lift with the music
    const fk = fireK * (0.86 + Math.sin(st * 7.3) * 0.06 + Math.sin(st * 13.1 + 1) * 0.04 + Math.sin(st * 2.1) * 0.05 + eS2 * 0.08);
    fireLight.intensity = 70 * KP * fk;
    fireLight.position.x = FX + Math.sin(st * 3.7) * 0.12;
    fireGlow.material.alpha = 0.3 * fk;
    emberMat.emissiveColor.set(1, 0.06, 0.005).scaleInPlace(1.6 * (0.35 + 0.65 * fk) * (0.85 + Math.sin(st * 1.7) * 0.15));
    fireCards.forEach((c) => { c.material.setFloat('time', st % 3600); c.material.setFloat('k', fk); });
    polaroids.forEach((p) => setRot(p.g, 0, 0, p.z + Math.sin(t * 0.6 + p.s) * 0.025));
    swaying.forEach((p) => { const q = E(Math.sin(t * 0.31 + p.s) * 0.015, 0, Math.sin(t * 0.4 + p.s) * 0.02); p.g.rotationQuaternion = p.base ? p.base.multiply(q) : q; });
  }

  // ── frame pacing and quality
  // The screen's refresh interval is taken from the shortest steady rAF gaps (10th percentile of a long window, the
  // smallest such value kept), so a GPU-bound room that only manages every second refresh still counts as slow instead
  // of looking like a 30 Hz screen. Gaps of frames that draw nothing (shader wait, skipped refreshes) count too.
  // Only clearly faster screens (> ~83 Hz) skip refreshes, by a whole number, so 120/144/240 Hz draw at 60-72 fps;
  // 60/75/90/100 Hz and WebKitGTK's 16 ms ticks draw every refresh. Load is measured by the main-thread time of a frame,
  // the share of drawn frames that came later than the screen allows, and the real interval between drawn frames.
  const gaps = [];
  let lastTick = 0, dispInt = 16.7, dispBest = Infinity, every = 1, tickN = 0, lastFrame = 0;
  let cpuT = 4, miss = 0, frameInt = 16.7, paceHold = performance.now() + 3500, shadowKey = null, compileT = 0;
  // a frame that compiled shaders (a pipeline change, a new material) says nothing about the steady load
  const onCompile = engine.onBeforeShaderCompilationObservable?.add(() => { compileT = performance.now(); });
  offs.push(() => engine.onBeforeShaderCompilationObservable?.remove(onCompile));
  function tickGap(now) {
    if (lastTick) {
      const g = now - lastTick;
      if (g > 3 && g < 60) {
        gaps.push(g); if (gaps.length > 120) gaps.shift();
        if (gaps.length >= 8) {
          const o = gaps.slice().sort((x, y) => x - y), p10 = o[Math.floor(o.length * 0.1)];
          // a short window only gives a first guess; a long one is steady enough to remember
          if (gaps.length >= 40) dispBest = Math.min(dispBest, p10);
          dispInt = Math.min(dispBest, p10);
          every = dispInt < 12 ? Math.max(1, Math.floor(16.7 / dispInt + 0.15)) : 1;
        }
      }
    }
    lastTick = now;
  }
  // the time one frame may take: a screen refresh, or the calm gap when the page asks for fewer frames
  const frameSlot = () => (calm > 0 ? Math.max(calm, dispInt * every) : dispInt * every);
  function pace(now) {
    tickGap(now);
    // reduced motion: about 6 frames a second, or right away when something changed
    if (reduced && !dirty && lastFrame && now - lastFrame < 160) return false;
    // a page that only shows the room (calm: ms between frames) draws slower once the camera has arrived
    if (calm > 0 && !dirty && now > driveUntil && lastFrame && now - lastFrame < calm) return false;
    if (++tickN < every) return false;
    tickN = 0;
    // (not across a frame that compiled shaders: that hitch is not the steady load)
    if (lastFrame && !reduced && performance.now() - compileT > 400) {
      const d = now - lastFrame;
      if (d < 250) { miss += ((d > frameSlot() * 1.6 ? 1 : 0) - miss) * 0.04; frameInt += (d - frameInt) * 0.05; }
      // a very slow renderer (seconds per frame) counts as slow too, so the resolution never climbs there
      else if (d < 5000) { miss += (1 - miss) * 0.04; frameInt += (250 - frameInt) * 0.05; }
    }
    lastFrame = now; dirty = false;
    return true;
  }
  // what is given up when the room stays slow, in this order: the costly lens effects before any resolution, bloom only
  // at the lowest resolution. Gone for the session: each one rebuilds the post-process pipeline (shaders, a visible
  // hitch), so bringing it back and cutting it again would stutter.
  const preCuts = [
    tier === 2 && (() => { fx.depthOfFieldEnabled = false; }),
  ].filter(Boolean);
  const cuts = [tier > 0 && (() => { fx.bloomEnabled = false; })].filter(Boolean);
  let cutN = 0;
  // after a drawn frame: steadily slow → the lens effects, then a bit less resolution, then bloom; smooth for a while →
  // the resolution back up (only when frames really come as often as the screen refreshes, not just a light main thread)
  function load(now, spent) {
    if (now - compileT < 400) return;
    cpuT += (spent - cpuT) * 0.05;
    if (reduced || now < paceHold) return;
    const budget = frameSlot();
    const relax = () => { miss = 0; cpuT = budget * 0.4; frameInt = budget; };
    if (cpuT > budget * 0.7 || miss > 0.25 || frameInt > budget * 1.45) {
      if (preCuts.length) { preCuts.shift()(); fixOrder(); }
      else if (dpr > minK) { dpr = Math.max(minK, dpr - 0.1); resize(); }
      else if (cutN < cuts.length) { cuts[cutN++](); fixOrder(); }
      else return;
      paceHold = now + 2500; relax();
    } else if (cpuT < budget * 0.35 && miss < 0.04 && frameInt < budget * 1.12 && dpr < 1) {
      // back up after 8 s without trouble
      dpr = Math.min(1, dpr + 0.075); resize();
      paceHold = now + 8000; relax();
    }
  }
  function frame(ts) {
    raf = 0;
    if (disposed || !canvas.isConnected) return;
    dropHeld();
    // nothing is drawn until the shaders are compiled (no half built room, at most 4 s); the intro starts then
    if (!sceneReady) { tickGap(ts || performance.now()); sceneReady = performance.now() - tStart > 4000 || scene.isReady(false); if (!sceneReady) { schedule(); return; } tStart = performance.now(); shadowsNow(); }
    if (fixed === null && !pace(ts || performance.now())) { schedule(); return; }
    const c0 = performance.now();
    const t = fixed !== null ? +fixed : (performance.now() - tStart) / 1000 - start;
    if (pending !== null && t >= T0) {
      const c = chg.length ? t - chg[chg.length - 1].s : Infinity;
      if (c * SP >= CH + 1.6) { chg.push({ s: t, to: pending }); pending = null; }
    }
    const now = performance.now(), rdt = Math.min(0.1, (now - lastNow) / 1000); lastNow = now;
    eS += (energy - eS) * (1 - Math.exp(-rdt * (energy > eS ? 7 : 2.5)));
    if (!accentCol.equals(accentTo)) {
      const c = Color3.Lerp(accentCol, accentTo, fixed !== null ? 1 : 1 - Math.exp(-rdt * 2.2));
      if (Math.abs(c.r - accentTo.r) + Math.abs(c.g - accentTo.g) + Math.abs(c.b - accentTo.b) < 0.003) c.copyFrom(accentTo);
      accentCol.copyFrom(c);
      cartMat.albedoColor = accentCol.clone(); ringMats.forEach((m) => { m.emissiveColor = accentCol.clone(); });
    }
    changing = false;
    let armY, up, spin, idx = manual && reduced ? tracks.length - 1 : 0, now3 = idx;
    let recP = REC_P, recQ = null, recVis = true, slP = SLOT_P, slQ = SLOT_Q, slTex = 0;
    const dt = Math.min(0.05, Math.max(0, t - lastT)); lastT = t;
    const hasProg = np.dur > 0;
    const playY = (since) => hasProg ? PLAY_Y + (INNER_Y - PLAY_Y) * armProg : PLAY_Y + (INNER_Y - PLAY_Y) * 0.1 * clamp01(since / 20);
    if (t < T0 || reduced || !tracks.length) {
      const swing = sine((t - T_SWING[0]) / (T_SWING[1] - T_SWING[0]));
      const drop = sine((t - T_DROP[0]) / (T_DROP[1] - T_DROP[0]));
      spin = sine((t - T_SPIN[0]) / (T_SPIN[1] - T_SPIN[0]));
      armY = REST_Y + (playY(t - T_DROP[1]) - REST_Y) * swing;
      up = swing < 1 ? 0.17 * sine(swing * 2.5) + 0.01 : 0.18 * (1 - drop);
    } else {
      // change: arm up and parked, old record back into its sleeve, sleeve into the crate,
      // next sleeve out, record out of it and onto the platter, needle down
      const { r, prev, next } = cyc(t);
      const ph = (a, b) => sine((r - a) / (b - a));
      if (r < CH) {
        changing = true;
        if (!inChange) { inChange = true; armFrom = hasProg ? lastArmY : playY(C); armProg = 0; }
        const raise = ph(0, 1.6), park = ph(1.6, 4.4), back = ph(19.6, 22), drop = ph(22, 23.8);
        armY = r < 19.6 ? lerp(armFrom, REST_Y, park) : lerp(REST_Y, PLAY_Y, back);
        up = r < 22 ? 0.18 * raise : 0.18 * (1 - drop);
        spin = r < 0.6 ? 1 : r < 4.2 ? 1 - ph(0.6, 4.2) : 0;
        if (r < 4.2) slTex = prev;
        else if (r < 7.2) { [slP, slQ] = sleevePath(ph(4.2, 7.2)); slTex = prev; }
        else if (r < 11.6) { slP = HOVER_P; slQ = HOVER_Q; slTex = prev; }
        else if (r < 14) { [slP, slQ] = sleevePath(1 - ph(11.6, 14)); slTex = prev; }
        else if (r < 16.4) { [slP, slQ] = sleevePath(ph(14, 16.4)); slTex = next; }
        else if (r < 19.6) { slP = HOVER_P; slQ = HOVER_Q; slTex = next; }
        else if (r < 22) { [slP, slQ] = sleevePath(1 - ph(19.6, 22)); slTex = next; }
        else slTex = next;
        const frozen = -angle;
        if (r < 6.4) { recP = REC_P; recQ = qFlat(frozen); }
        else if (r < 9.6) { [recP, recQ] = recordPath(ph(6.4, 9.6), frozen); }
        else if (r < 11.6) { recP = Vector3.Lerp(SIDE_P, HOVER_P, ph(9.6, 11.6)); recQ = UP_Q; recVis = r < 11.5; }
        else if (r < 16.4) recVis = false;
        else if (r < 18) { recP = Vector3.Lerp(HOVER_P, SIDE_P, ph(16.4, 18)); recQ = UP_Q; }
        else if (r < 21) { [recP, recQ] = recordPath(1 - ph(18, 21), frozen); }
        else { recP = REC_P; recQ = qFlat(frozen); }
        if (r > 22.4) { spin = ph(22.4, 25.4); recQ = null; }
        idx = r < 16.4 ? prev : next;
        now3 = prev;
      } else {
        inChange = false;
        armY = playY(r - CH);
        up = 0;
        spin = r < 25.4 ? ph(22.4, 25.4) : 1;
        slTex = next; idx = next; now3 = next;
      }
    }
    if (now3 !== heard) { heard = now3; if (tracks.length) onTrack(now3); }
    if (idx !== cur || shown < 0) { cur = idx; shown = idx; vinylMat.albedoTexture = texFor(idx); }
    const sTex = coverTex[slTex] || whiteTex;
    if (sleeveMat.albedoTexture !== sTex) sleeveMat.albedoTexture = sTex;
    sleeve.position.copyFrom(slP); sleeve.rotationQuaternion.copyFrom(slQ);
    if (!changing) armProg += ((hasProg ? Math.min(1, np.pos / np.dur) : 0) - armProg) * (1 - Math.exp(-dt * 2));
    // paused: the cue lifts the arm and it swings back to its rest; on play it returns and lowers
    const wantPark = !playOn && !changing && t > T_DROP[1] && !reduced;
    pausedFor = wantPark ? pausedFor + dt : 0;
    parkK = clamp01(parkK + (pausedFor > 0.6 ? dt : -dt) / 2.4);
    if (parkK > 0) { const lift = sine(parkK / 0.25), swing = sine((parkK - 0.25) / 0.75); armY = lerp(armY, REST_Y, swing); up = Math.max(up, 0.18 * lift); }
    lastArmY = armY;
    setRot(yaw, 0, armY, 0);
    setRot(pitch, -up + (up < 0.01 ? Math.sin(t * 9) * 0.0012 : 0), 0, 0);
    playK += ((playOn ? 1 : 0) - playK) * (1 - Math.exp(-dt * 1.6));
    spinNow = spin * (changing ? 1 : playK);
    angle += RPM * spinNow * dt;
    setRot(platter, 0, -angle, 0);
    vinyl.setEnabled(recVis);
    vinyl.position.copyFrom(recP);
    vinyl.rotationQuaternion.copyFrom(recQ || qFlat(-angle));
    steam.forEach((s, i) => { const k = ((t * 0.18 + i / steam.length) % 1); s.position.set(Math.sin(t * 0.9 + i * 2.1) * 0.08 * k, 0.95 + k * 1.1, Math.cos(t * 0.7 + i) * 0.06 * k); s.material.alpha = Math.sin(k * Math.PI) * 0.09; const sc = 0.25 + k * 0.55; s.scaling.set(sc, sc * 1.3, 1); });
    needles.forEach((n, i) => setRot(n, 0, 0, -0.8 + Math.min(1.5, eS * 2.4 + 0.15 + Math.sin(t * (7 + i * 3)) * 0.06 * (spin > 0.5 && !bands ? 1 : 0)) * spin));
    woofer.position.z = eS * 0.03;
    cozyFrame(t, eS);
    deckFrame(t, up, eS, listen(t));

    // camera
    if (driveReq !== undefined) { driveShot = driveReq.n; driveGlide = driveReq.g; driveT0 = t; driveReq = undefined; }
    const cur3 = testShot ? [testShot, 0, 1] : driveShot ? [driveShot, driveT0, driveT0 + (reduced ? 1e6 : 45)] : scrollT > 0.05 ? ['wide', t, t + 1] : shotAt(t);
    if (cur3[0] !== shot || (cur3[1] !== shotS && shot !== 'wide')) {
      const m = cur3[0] === 'wide' || shot === 'wide' || !lastP || driveShot ? 0 : pickTransition(beatMode !== 'off' && beatNow);
      const mode = TRN[m][3];
      if (mode === 0) { from = lastP; switchT = t; glideT = driveShot ? (reduced ? 0.01 : driveGlide) : shot === 'wide' || cur3[0] === 'wide' ? 5 : TRN[0][1]; trn = null; }
      else if (mode === 1) { from = null; trn = null; }
      else { from = null; trn = { m: mode, t0: t, d: beatMode !== 'off' && beatNow ? 0.12 : TRN[m][1], name: shot, s: shotS, e: shotE }; }
      shot = cur3[0]; shotS = cur3[1]; shotE = cur3[2];
    }
    let P = poseAt(cur3[0], t, cur3[1], cur3[2], cur3[4]);
    if (shot === 'wide') P = orbit([MV.wide.a[0] + scrollT * 0.3, MV.wide.a[1] - scrollT * 0.1, MV.wide.a[2], MV.wide.a[3]]);
    const bk = clamp01((t - switchT) / glideT), blend = from ? bk * bk * bk * (bk * (bk * 6 - 15) + 10) : 1;
    if (from && blend < 1) {
      // travel on an arc between the two moves instead of a straight line
      const dist = Vector3.Distance(from.p, P.p);
      const p = Vector3.Lerp(from.p, P.p, blend); p.y += Math.sin(blend * Math.PI) * Math.min(4, dist * 0.12);
      P = { p, l: Vector3.Lerp(from.l, P.l, blend), r: lerp(from.r, P.r, blend), f: lerp(from.f, P.f, blend) };
    }
    lastP = P;
    mx += (tx - mx) * 0.02; my += (ty - my) * 0.02;
    rim.intensity = (8 + eS * 30) * KP * (0.5 + 0.5 * mood.lamps);
    if (fx.bloomEnabled) fx.bloomWeight = mood.bloom + eS * 0.04;
    moodTick(t);
    if (testTr !== null && testShot && ++testFrames > 30) { const m = +testTr; trn = { m: TRN[m][3], t0: t - (+roomParam('trp') || 0.5) * TRN[m][1], d: TRN[m][1], name: roomParam('from') || 'roomL', s: 0, e: 1 }; }
    // shadows: drawn again only when a caster moved (arm, record, sleeve); the turning platter and record are round
    const sk = [armY, up, vinyl.position.x, vinyl.position.y, vinyl.position.z, sleeve.position.x, sleeve.position.y, sleeve.position.z, recVis ? 1 : 0];
    if (!shadowKey || changing || sk.some((v, i) => Math.abs(v - shadowKey[i]) > 0.002)) { shadowKey = sk; shadowsNow(); }
    // transitions: a dip to black keeps the old shot moving into the dark; fades mix in the kept last frame
    let expK = 1, wantMix = false;
    if (trn && t - trn.t0 < trn.d && t >= trn.t0) {
      const p = (t - trn.t0) / trn.d;
      if (trn.m === 3) { if (p < 0.5) P = poseAt(trn.name, t, trn.s, trn.e); expK = p < 0.5 ? 1 - smooth(p * 2) : smooth(p * 2 - 1); }
      else if (snap) { wantMix = true; mixP = p; mixMode = trn.m; }
    } else trn = null;
    if (wantMix !== mixOn) { mixOn = wantMix; fixOrder(); }
    ip.exposure = mood.exposure * EXP * Math.max(0.001, expK);
    aim(P);
    engine.beginFrame(); scene.render(); engine.endFrame();
    if (fixed === null) load(performance.now(), performance.now() - c0);
    schedule();
  }
  // frames run only while the room is on screen and the page is visible (a room built ahead of time waits off the page)
  const running = () => visible && !document.hidden && !disposed && canvas.isConnected;
  function schedule() { if (!raf) raf = running() ? requestAnimationFrame(frame) : 0; }
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (running() && !raf) { lastFrame = lastTick = 0; raf = requestAnimationFrame(frame); } });
  io.observe(canvas);
  // back on screen: a fresh look at the refresh rate (the window may be on another screen now)
  const onVis = () => { if (running() && !raf) { lastFrame = lastTick = 0; gaps.length = 0; dispBest = Infinity; dirty = true; raf = requestAnimationFrame(frame); } };
  document.addEventListener('visibilitychange', onVis);
  offs.push(() => { cancelAnimationFrame(raf); raf = 0; visible = false; io.disconnect(); document.removeEventListener('visibilitychange', onVis); });
  raf = requestAnimationFrame(frame);

  // ── GPU memory: textures only kept by the record or sleeve material are freed once the material has moved on
  const heldTex = new Set();
  let heldV = null, heldS = null;
  // textures shared between materials or kept outside the scene's list: freed by hand before the scene goes
  offs.push(() => [...heldTex, ...coverTex, ...texs, ...decoTex].forEach((t) => t?.dispose?.()));
  function dropTex(t) {
    if (!t || t === whiteTex || t === plainVinyl || coverTex.includes(t) || texs.includes(t) || decoTex.includes(t)) return;
    if (t === vinylMat.albedoTexture || t === sleeveMat.albedoTexture) { heldTex.add(t); heldV = vinylMat.albedoTexture; heldS = sleeveMat.albedoTexture; return; }
    heldTex.delete(t);
    t.dispose();
  }
  function dropHeld() {
    if (!heldTex.size || (vinylMat.albedoTexture === heldV && sleeveMat.albedoTexture === heldS)) return;
    heldV = vinylMat.albedoTexture; heldS = sleeveMat.albedoTexture;
    for (const t of [...heldTex]) dropTex(t);
  }
  const liveTracks = new Set(tracks.map((_, i) => i));
  function freeOldTracks(newest) {
    liveTracks.add(newest);
    const need = new Set([cur, pending, newest, chg.at(-1)?.to, chg.at(-2)?.to, chg.length ? -1 : 0]);
    for (const i of liveTracks) {
      if (need.has(i)) continue;
      liveTracks.delete(i);
      tracks[i].freed = true;
      const ct = coverTex[i], vt = texs[i];
      coverTex[i] = null; texs[i] = null; covers[i] = null;
      dropTex(ct); dropTex(vt);
    }
  }

  // test hook for the URL switches (?room-shot= / ?room-tt=): what the room is doing
  if (testShot !== null || fixed !== null) window.__roomInfo = () => ({ tier, gpu, webgl2, meshes: scene.meshes.length, active: scene.getActiveMeshes().length, materials: scene.materials.length, textures: scene.textures.length, drawCalls: engine._drawCalls?.lastSecAverage, fps: Math.round(engine.getFps()), w: engine.getRenderWidth(), h: engine.getRenderHeight(), pps: camera._postProcesses.filter(Boolean).map((p) => p.name) });

  const api = {
    scene,
    setAccent(hex) { const c = lin(hex); if (c.equals(accentTo)) return; accentTo.copyFrom(c); accentHex = hexStr(hex); dirty = true; },
    setEnergy(v) { if (!bands) energy = v; },
    // paused music: the record slows down and stands still, like a real one
    setPlaying(on) { if (playOn !== !!on) dirty = true; playOn = !!on; },
    // shot changes wait for the beat of the music
    setBeatSync(v) { beatMode = syncMode(v); },
    // the light scene: one of ROOM_SCENES, or '' to follow the clock. Fades over into it
    setScene(name) { const f = MOODS[name] ? name : ''; if (f === sceneFix) return; sceneFix = f; moodCheck = -1e9; dirty = true; },
    get scene() { return moodKey; },
    // the camera follows the page: drive('window') glides there (seconds), drive(null) hands it back to the room
    drive(name, glide) { const n = name && MV[name] ? name : null; if (n === driveShot) { driveReq = undefined; return; } if (driveReq && n === driveReq.n) return; const g = glide > 0 ? glide : 2.6; driveReq = { n, g }; driveUntil = performance.now() + g * 1000 + 400; dirty = true; },
    // the newest record: the one on the platter, or the one on its way there during a change
    get track() { return tracks.length - 1; },
    // swap the record (label and sleeve) for another cover; without an index the newest record
    setCover(url, i = tracks.length - 1) {
      if (!url || !tracks[i] || tracks[i].cover === url) return;
      tracks[i].cover = url;
      const t = loadTex(url);
      t.onLoadObservable.addOnce(() => { if (tracks[i].cover !== url) return t.dispose(); const o = coverTex[i]; coverTex[i] = t; dropTex(o); });
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => { if (tracks[i].cover !== url || disposed) return; const o = texs[i]; covers[i] = im; texs[i] = vinylFrom(im); dropTex(o); if (cur === i) vinylMat.albedoTexture = texs[i]; };
      im.src = url;
    },
    // manual mode: the song changed → put the new record on with the full change animation
    next(url) {
      if (!url) return;
      const i = tracks.length;
      tracks.push({ cover: url });
      coverTex[i] = loadTex(url);
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => { if (tracks[i].freed || disposed) return; covers[i] = im; texs[i] = vinylFrom(im); if (cur === i) vinylMat.albedoTexture = texs[i]; };
      im.src = url;
      if (!reduced) pending = i;
      freeOldTracks(i);
      return i;
    },
    // the covers the room is decorated with (crate, CDs, shelf, wall); names: [{ artist, title }] for the CD spines
    setDecor(urls, names) {
      const keep = (urls || []).map((u, k) => [u, names?.[k]]).filter(([u]) => u);
      const list = keep.map(([u]) => u);
      if (names) { const nn = keep.map(([, n]) => n || { artist: '', title: '' }); if (JSON.stringify(nn) !== JSON.stringify(decoNames)) { decoNames = nn.length ? nn : decoNames; cdSpines.forEach(paintSpine); } }
      if (list.join('|') === (decoTex.urls || []).join('|')) return;
      const old = new Map((decoTex.urls || []).map((u, i) => [u, decoTex[i]]));
      const was = decoTex;
      decoTex = list.length ? list.map((u) => old.get(u) || loadTex(u)) : coverTex.slice();
      decoTex.urls = list;
      was.forEach(dropTex);
      deco.forEach(paintDeco);
    },
    // the song shown on the display in the room
    setSong({ title = '', artist = '', cover = '' } = {}) {
      if (title === np.title && artist === np.artist && (!cover || cover === np.url)) return;
      np.title = title; np.artist = artist;
      if (cover && cover !== np.url) { np.img = null; setNpImage(cover); }
      drawNp();
    },
    // playback position in seconds: the display's progress bar and the tonearm follow it
    // the display is drawn again at most once a second (every 2 s on weak devices) and not while the page is hidden;
    // a seek or another length shows at once
    setProgress(pos, dur) {
      const p = +pos || 0, d = +dur || 0;
      const jump = Math.abs(p - np.pos) > 2.5 || d !== np.dur;
      np.pos = p; np.dur = d;
      if (document.hidden || disposed) return;
      const sec = Math.floor(p);
      if (!jump && Math.abs(sec - np.sec) < (tier ? 1 : 2)) return;
      np.sec = sec; drawNp();
    },
    // a room built ahead of time: compiles every shader and draws one tiny frame off the page, so the first frame on screen
    // comes at once. Resolves true once done (false: freed meanwhile)
    async warm() {
      let t0 = performance.now();
      // in the background it waits (no work while the page is hidden; the time out does not run meanwhile)
      const pause = async () => { const p0 = performance.now(); while (document.hidden && !disposed) await new Promise((r) => setTimeout(r, 500)); t0 += performance.now() - p0; };
      // one mesh after the other, each waited for before the next starts: its shaders are prepared and linked on their own
      // instead of all at once in one long task (which blocks where linking is not parallel). Slower in total, but it
      // runs in the background and the page never stalls for long
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      for (const m of scene.meshes.slice()) {
        if (disposed) return false;
        if (m.isDisposed() || !m.isEnabled()) continue;
        while (!disposed && !m.isReady(true) && performance.now() - t0 < 30000) { await wait(16); await pause(); }
        await yieldNow();
      }
      while (!disposed && !scene.isReady(false) && performance.now() - t0 < 30000) { await wait(40); await pause(); }
      if (disposed) return false;
      if (!canvas.isConnected) { shadowsNow(); engine.beginFrame(); scene.render(); engine.endFrame(); }
      return !disposed;
    },
    // frees every mesh, material, texture, shadow map and post process, then the WebGL context; also stops waiting for a
    // lost context to come back (no onLost after this)
    dispose() {
      if (lostWait) { lostWait = false; clearTimeout(lostT); }
      unCtx();
      if (window.__roomInfo) delete window.__roomInfo;
      teardown();
    },
  };
  if (decor) api.setDecor(decor);
  // lost right at the end (its event still on the way): the handler frees the room and reports through onLost
  if (disposed || engine._gl?.isContextLost?.()) return null;
  return api;
  } catch (err) {
    // a failed build leaves nothing behind
    unCtx();
    teardown();
    throw err;
  }
}
