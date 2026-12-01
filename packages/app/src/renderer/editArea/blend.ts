/* Edit area: put a model's edit of a whole picture (or of a part of it) back into the picture, only where it was selected.
   Pure maths on pixel arrays, no DOM. Steps: line the edit up with the picture (models shift and stretch a little), measure the colour difference
   around the selection and take it out smoothly across it, blend with a soft edge. Pixels outside the selection are never touched. */

/** Brightness of an RGBA picture, averaged down to w x h. */
export function lumaAt(rgba: Uint8ClampedArray | Uint8Array, W: number, H: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * H) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * H) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * W) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * W) / w));
      let s = 0, n = 0;
      const sx = Math.max(1, (x1 - x0) >> 2), sy = Math.max(1, (y1 - y0) >> 2);
      for (let yy = y0; yy < y1; yy += sy) for (let xx = x0; xx < x1; xx += sx) { const i = (yy * W + xx) * 4; s += 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!; n++; }
      out[y * w + x] = s / n;
    }
  }
  return out;
}
/** Half size (2x2 average). */
export function half(a: Float32Array, w: number, h: number): { a: Float32Array; w: number; h: number } {
  const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1), o = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) { const i = y * 2 * w + x * 2; const r = x * 2 + 1 < w ? 1 : 0, d = y * 2 + 1 < h ? w : 0; o[y * nw + x] = (a[i]! + a[i + r]! + a[i + d]! + a[i + d + r]!) / 4; }
  return { a: o, w: nw, h: nh };
}

/** How the edit is shifted and stretched against the picture, in fractions of the picture's width / height: a picture point x shows up in the edit at x + tx + sx * (x - 0.5). */
export interface Shift { tx: number; ty: number; sx: number; sy: number }
export const NO_SHIFT: Shift = { tx: 0, ty: 0, sx: 0, sy: 0 };

function bil(a: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < 0) x = 0; else if (x > w - 1) x = w - 1; if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = Math.min(w - 2, x | 0), y0 = Math.min(h - 2, y | 0); if (x0 < 0 || y0 < 0) return a[0]!;
  const fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (a[i]! * (1 - fx) + a[i + 1]! * fx) * (1 - fy) + (a[i + w]! * (1 - fx) + a[i + w + 1]! * fx) * fy;
}

/**
 * Find the shift that lines the edit up with the picture, looking only where `weight` is high (outside the selection). Coarse to fine, brightness changes
 * are allowed for, and pixels that really changed count little.
 */
export function align(ref: Float32Array, mov: Float32Array, weight: Float32Array, w: number, h: number, start: Shift = NO_SHIFT): Shift {
  const levels: { r: Float32Array; m: Float32Array; k: Float32Array; w: number; h: number }[] = [{ r: ref, m: mov, k: weight, w, h }];
  while (Math.min(levels.at(-1)!.w, levels.at(-1)!.h) > 40) { const l = levels.at(-1)!; const a = half(l.r, l.w, l.h), b = half(l.m, l.w, l.h), c = half(l.k, l.w, l.h); levels.push({ r: a.a, m: b.a, k: c.a, w: a.w, h: a.h }); }
  // there must be something to line up by: real edges in the picture itself, across and down (a blank or smooth surround would follow the model's noise)
  let ex = 0, ey = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (weight[i]! < 0.02) continue; if (Math.abs(ref[i + 1]! - ref[i - 1]!) > 8) ex++; if (Math.abs(ref[i + w]! - ref[i - w]!) > 8) ey++; }
  const need = Math.max(24, w * h * 0.0004); if (ex < need || ey < need) return { ...NO_SHIFT };
  let p = { ...start };
  const cost = (l: (typeof levels)[0], q: Shift) => { let s = 0, n = 0; for (let y = 1; y < l.h - 1; y++) for (let x = 1; x < l.w - 1; x++) { const k = l.k[y * l.w + x]!; if (k < 0.02) continue; const u = x / l.w, v = y / l.h; const d = Math.abs(bil(l.m, l.w, l.h, x + (q.tx + q.sx * (u - 0.5)) * l.w, y + (q.ty + q.sy * (v - 0.5)) * l.h) - l.r[y * l.w + x]!); s += k * Math.min(d, 40); n += k; } return n ? s / n : 0; };
  // a small search first: the edit can be off by a few per cent
  const top = levels.at(-1)!; let best = cost(top, p);
  for (let r = 3; r >= 1; r--) for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const q = { ...p, tx: p.tx + (i * r) / top.w / 2, ty: p.ty + (j * r) / top.h / 2 }; const c = cost(top, q); if (c < best) { best = c; p = q; } }
  for (const l of levels.slice().reverse()) {
    const c0 = cost(l, p); let q = { ...p };
    for (let it = 0; it < 25; it++) {
      // gain and offset between the two where they should be equal
      let sw = 0, sm = 0, sr = 0, smm = 0, smr = 0;
      const vals = new Float32Array(l.w * l.h);
      for (let y = 1; y < l.h - 1; y++) for (let x = 1; x < l.w - 1; x++) { const i = y * l.w + x, k = l.k[i]!; if (k < 0.02) continue; const m = bil(l.m, l.w, l.h, x + (q.tx + q.sx * (x / l.w - 0.5)) * l.w, y + (q.ty + q.sy * (y / l.h - 0.5)) * l.h); vals[i] = m; sw += k; sm += k * m; sr += k * l.r[i]!; smm += k * m * m; smr += k * m * l.r[i]!; }
      if (!sw) break;
      const varM = smm / sw - (sm / sw) ** 2; let g = varM > 4 ? (smr / sw - (sm / sw) * (sr / sw)) / varM : 1; g = Math.min(1.6, Math.max(0.6, g)); const o = sr / sw - g * (sm / sw);
      const A = new Float64Array(16), B = new Float64Array(4);
      for (let y = 2; y < l.h - 2; y++) for (let x = 2; x < l.w - 2; x++) {
        const i = y * l.w + x, k = l.k[i]!; if (k < 0.02) continue;
        const e = g * vals[i]! + o - l.r[i]!; const rw = k / (1 + (e / 10) ** 2);
        const px = x + (q.tx + q.sx * (x / l.w - 0.5)) * l.w, py = y + (q.ty + q.sy * (y / l.h - 0.5)) * l.h;
        const gx = g * 0.5 * (bil(l.m, l.w, l.h, px + 1, py) - bil(l.m, l.w, l.h, px - 1, py)) * l.w, gy = g * 0.5 * (bil(l.m, l.w, l.h, px, py + 1) - bil(l.m, l.w, l.h, px, py - 1)) * l.h;
        const J = [gx, gy, gx * (x / l.w - 0.5), gy * (y / l.h - 0.5)];
        for (let a = 0; a < 4; a++) { B[a]! -= rw * J[a]! * e; for (let b = 0; b < 4; b++) A[a * 4 + b]! += rw * J[a]! * J[b]!; }
      }
      const tr = (A[0]! + A[5]! + A[10]! + A[15]!) / 4; for (let a = 0; a < 4; a++) A[a * 5]! += tr * 1e-4 + 1e-6;
      const d = solve4(A, B); if (!d) break;
      const lim = 0.02; const cl = (x: number) => Math.min(lim, Math.max(-lim, x));
      q = { tx: q.tx + cl(d[0]!), ty: q.ty + cl(d[1]!), sx: q.sx + cl(d[2]!), sy: q.sy + cl(d[3]!) };
      if (Math.abs(d[0]!) * l.w < 0.01 && Math.abs(d[1]!) * l.h < 0.01 && Math.abs(d[2]!) * l.w < 0.02 && Math.abs(d[3]!) * l.h < 0.02) break;
    }
    if (Math.abs(q.tx) < 0.15 && Math.abs(q.ty) < 0.15 && Math.abs(q.sx) < 0.15 && Math.abs(q.sy) < 0.15 && cost(l, q) <= c0 + 1e-6) p = q;   // never worse than before
  }
  // a plain brightness difference left aside
  const rest = (q: Shift) => { let s = 0, d = 0, n = 0; const at: number[] = []; for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (weight[i]! < 0.02) continue; const v = bil(mov, w, h, x + (q.tx + q.sx * (x / w - 0.5)) * w, y + (q.ty + q.sy * (y / h - 0.5)) * h) - ref[i]!; at.push(v); d += v; n++; } if (!n) return 0; d /= n; for (const v of at) s += Math.min(Math.abs(v - d), 40); return s / n; };
  return rest(p) < rest(NO_SHIFT) * 0.97 ? p : { ...NO_SHIFT };   // and it must clearly help
}
function solve4(A: Float64Array, B: Float64Array): number[] | null {
  const m = Array.from({ length: 4 }, (_, i) => [...A.slice(i * 4, i * 4 + 4), B[i]!]);
  for (let c = 0; c < 4; c++) {
    let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (Math.abs(m[p]![c]!) < 1e-12) return null; [m[c], m[p]] = [m[p]!, m[c]!];
    for (let r = 0; r < 4; r++) if (r !== c) { const f = m[r]![c]! / m[c]![c]!; for (let k = c; k < 5; k++) m[r]![k]! -= f * m[c]![k]!; }
  }
  return m.map((r, i) => r[4]! / r[i]!);
}
/** Where the edit has to be drawn (in picture pixels) so that it lies over the picture. */
export function placeOf(s: Shift, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const kx = 1 + s.sx, ky = 1 + s.sy;
  return { x: (-(s.tx - s.sx * 0.5) / kx) * W, y: (-(s.ty - s.sy * 0.5) / ky) * H, w: W / kx, h: H / ky };
}

/** Signed distance to the edge of a mask (pixels): negative inside, positive outside. */
export function signedDistance(mask: Uint8Array, w: number, h: number): Float32Array {
  const inside = edt(mask, w, h, 0), outside = edt(mask, w, h, 1), o = new Float32Array(w * h);
  for (let i = 0; i < o.length; i++) o[i] = mask[i]! ? -(Math.sqrt(inside[i]!) - 0.5) : Math.sqrt(outside[i]!) - 0.5;
  return o;
}
/** Squared distance to the nearest pixel whose "in the mask" equals `want`. */
function edt(mask: Uint8Array, w: number, h: number, want: 0 | 1): Float64Array {
  const INF = 1e12, f = new Float64Array(w * h);
  for (let i = 0; i < f.length; i++) f[i] = (mask[i]! ? 1 : 0) === want ? 0 : INF;
  const n = Math.max(w, h), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(n);
  const pass = (len: number, off: number, step: number) => {
    for (let i = 0; i < len; i++) g[i] = f[off + i * step]!;
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s = (g[q]! + q * q - (g[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
      while (s <= z[k]!) { k--; s = (g[q]! + q * q - (g[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1]! < q) k++; d[q] = (q - v[k]!) ** 2 + g[v[k]!]!; }
    for (let i = 0; i < len; i++) f[off + i * step] = d[i]!;
  };
  for (let x = 0; x < w; x++) pass(h, x, w);
  for (let y = 0; y < h; y++) pass(w, y * w, 1);
  return f;
}
/** How strongly the edit shows at a signed distance: the selection grown by `grow`, fading inwards over `feather` (so nothing outside is touched). */
export function alphaAt(sd: number, grow: number, feather: number): number {
  const t = (grow - sd) / Math.max(0.75, feather);
  if (t <= 0) return 0; if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/**
 * The colour difference picture - edit, smooth over the whole area: known around the selection, filled in across it. 3 channels per point of a small
 * grid (w x h). Points where the two differ in a way that is not just colour (something really changed there) count little.
 */
export function colourField(orig: Float32Array, edit: Float32Array, sd: Float32Array, w: number, h: number, ring: number): Float32Array {
  const n = w * h, val = new Float32Array(n * 3), wt = new Float32Array(n);
  // the usual difference around the selection, so odd ones can be told apart
  const near: number[][] = [[], [], []];
  for (let i = 0; i < n; i++) if (sd[i]! > 1 && sd[i]! < ring) for (let c = 0; c < 3; c++) near[c]!.push(orig[i * 3 + c]! - edit[i * 3 + c]!);
  const med = (a: number[]) => { if (!a.length) return 0; a.sort((x, y) => x - y); return a[a.length >> 1]!; };
  const m = near.map(med), mad = near.map((a, c) => med(a.map((x) => Math.abs(x - m[c]!))) + 3);
  for (let i = 0; i < n; i++) {
    if (sd[i]! <= 0.5 || sd[i]! >= ring) continue;
    let odd = 0; for (let c = 0; c < 3; c++) odd = Math.max(odd, Math.abs(orig[i * 3 + c]! - edit[i * 3 + c]! - m[c]!) / (mad[c]! * 3));
    const k = 1 / (1 + odd ** 4) * Math.min(1, Math.max(0.05, 1 - sd[i]! / ring));
    wt[i] = k; for (let c = 0; c < 3; c++) val[i * 3 + c] = k * (orig[i * 3 + c]! - edit[i * 3 + c]!);
  }
  // average down to nothing, then fill what is unknown from the coarser level
  const lv: { v: Float32Array; k: Float32Array; w: number; h: number }[] = [{ v: val, k: wt, w, h }];
  while (lv.at(-1)!.w > 1 || lv.at(-1)!.h > 1) {
    const l = lv.at(-1)!, nw = Math.max(1, (l.w + 1) >> 1), nh = Math.max(1, (l.h + 1) >> 1), v = new Float32Array(nw * nh * 3), k = new Float32Array(nw * nh);
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) { const i = y * l.w + x, j = (y >> 1) * nw + (x >> 1); k[j]! += l.k[i]!; for (let c = 0; c < 3; c++) v[j * 3 + c]! += l.v[i * 3 + c]!; }
    lv.push({ v, k, w: nw, h: nh });
  }
  let up = new Float32Array(3); { const l = lv.at(-1)!; for (let c = 0; c < 3; c++) up[c] = l.k[0]! > 1e-6 ? l.v[c]! / l.k[0]! : 0; }
  let uw = 1, uh = 1;
  for (let s = lv.length - 2; s >= 0; s--) {
    const l = lv[s]!, o = new Float32Array(l.w * l.h * 3);
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) {
      const i = y * l.w + x, gx = Math.min(uw - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), gy = Math.min(uh - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = gx | 0, y0 = gy | 0, x1 = Math.min(uw - 1, x0 + 1), y1 = Math.min(uh - 1, y0 + 1), fx = gx - x0, fy = gy - y0, k = Math.min(1, l.k[i]! * 1.5);
      for (let c = 0; c < 3; c++) {
        const b = (up[(y0 * uw + x0) * 3 + c]! * (1 - fx) + up[(y0 * uw + x1) * 3 + c]! * fx) * (1 - fy) + (up[(y1 * uw + x0) * 3 + c]! * (1 - fx) + up[(y1 * uw + x1) * 3 + c]! * fx) * fy;
        o[i * 3 + c] = l.k[i]! > 1e-6 ? b * (1 - k) + (l.v[i * 3 + c]! / l.k[i]!) * k : b;
      }
    }
    up = o; uw = l.w; uh = l.h;
  }
  // soft: only colour and light may come across, no detail
  return blur3(blur3(up, w, h, Math.max(1, Math.round(ring / 4))), w, h, Math.max(1, Math.round(ring / 4)));
}
function blur3(a: Float32Array, w: number, h: number, r: number): Float32Array {
  const t = new Float32Array(a.length), o = new Float32Array(a.length), k = 2 * r + 1;
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) { let s = 0; for (let x = -r; x <= r; x++) s += a[(y * w + Math.min(w - 1, Math.max(0, x))) * 3 + c]!; for (let x = 0; x < w; x++) { t[(y * w + x) * 3 + c] = s / k; s += a[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c]! - a[(y * w + Math.max(0, x - r)) * 3 + c]!; } }
    for (let x = 0; x < w; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[(Math.min(h - 1, Math.max(0, y)) * w + x) * 3 + c]!; for (let y = 0; y < h; y++) { o[(y * w + x) * 3 + c] = s / k; s += t[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c]! - t[(Math.max(0, y - r) * w + x) * 3 + c]!; } }
  }
  return o;
}
/** RGB of a picture averaged down to w x h. */
export function rgbAt(rgba: Uint8ClampedArray | Uint8Array, W: number, H: number, w: number, h: number): Float32Array {
  const o = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) { const y0 = Math.floor((y * H) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * H) / h)); for (let x = 0; x < w; x++) {
    const x0 = Math.floor((x * W) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * W) / w)); let r = 0, g = 0, b = 0, n = 0;
    const sx = Math.max(1, (x1 - x0) >> 2), sy = Math.max(1, (y1 - y0) >> 2);
    for (let yy = y0; yy < y1; yy += sy) for (let xx = x0; xx < x1; xx += sx) { const i = (yy * W + xx) * 4; r += rgba[i]!; g += rgba[i + 1]!; b += rgba[i + 2]!; n++; }
    const j = (y * w + x) * 3; o[j] = r / n; o[j + 1] = g / n; o[j + 2] = b / n;
  } }
  return o;
}

export interface BlendIn {
  /** the picture and the edit lined up with it, same size */
  orig: Uint8ClampedArray; edit: Uint8ClampedArray; W: number; H: number;
  /** signed distance of the selection, on a grid of mw x mh over the whole picture; distances in picture pixels */
  sd: Float32Array; mw: number; mh: number;
  grow: number; feather: number; /** 0-1 */ opacity: number; /** 0-1 */ match: number;
  /** colour difference on a grid of fw x fh over the whole picture */
  field?: Float32Array; fw: number; fh: number;
}
/** The finished picture (a new array) and the box of what changed. */
export function blend(b: BlendIn): { out: Uint8ClampedArray; box: { x0: number; y0: number; x1: number; y1: number } | null } {
  const out = new Uint8ClampedArray(b.orig); let x0 = b.W, y0 = b.H, x1 = -1, y1 = -1;
  const kx = b.mw / b.W, ky = b.mh / b.H, qx = b.fw / b.W, qy = b.fh / b.H;
  const g = (a: Float32Array, w: number, h: number, x: number, y: number, ch: number, st: number) => { x = Math.min(w - 1, Math.max(0, x)); y = Math.min(h - 1, Math.max(0, y)); const x0 = x | 0, y0 = y | 0, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = x - x0, fy = y - y0; return (a[(y0 * w + x0) * st + ch]! * (1 - fx) + a[(y0 * w + x1) * st + ch]! * fx) * (1 - fy) + (a[(y1 * w + x0) * st + ch]! * (1 - fx) + a[(y1 * w + x1) * st + ch]! * fx) * fy; };
  for (let y = 0; y < b.H; y++) for (let x = 0; x < b.W; x++) {
    const gx = (x + 0.5) * kx - 0.5, gy = (y + 0.5) * ky - 0.5;
    if (b.sd[Math.min(b.mh - 1, Math.max(0, Math.round(gy))) * b.mw + Math.min(b.mw - 1, Math.max(0, Math.round(gx)))]! > b.grow + 3 / kx) continue;
    const al = alphaAt(g(b.sd, b.mw, b.mh, gx, gy, 0, 1), b.grow, b.feather) * b.opacity; if (al <= 0.002) continue;
    const i = (y * b.W + x) * 4, fx = (x + 0.5) * qx - 0.5, fy = (y + 0.5) * qy - 0.5;
    for (let c = 0; c < 3; c++) { const e = b.edit[i + c]! + (b.field && b.match > 0 ? g(b.field, b.fw, b.fh, fx, fy, c, 3) * b.match : 0); out[i + c] = b.orig[i + c]! + (e - b.orig[i + c]!) * al; }
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { out, box: x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 } };
}

/** Does the edit change things right outside the selection (so the selection cuts through something)? The share of the border that changed, 0-1. Same grid for all. */
export function spill(orig: Float32Array, edit: Float32Array, field: Float32Array, sd: Float32Array, n: number, grow: number, band: number): number {
  let hit = 0, all = 0;
  for (let i = 0; i < n; i++) { if (sd[i]! <= grow || sd[i]! > grow + band) continue; all++; let d = 0; for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(orig[i * 3 + c]! - edit[i * 3 + c]! - field[i * 3 + c]!)); if (d > 28) hit++; }
  return all ? hit / all : 0;
}

/** Only what was selected, as a picture with a soft edge (RGBA): laid over the original it gives the same as `blend`. `read` gives the lined up edit's pixels of a part. */
export function blendPatch(b: Omit<BlendIn, 'orig' | 'edit'> & { read: (x: number, y: number, w: number, h: number) => Uint8ClampedArray }): { x: number; y: number; w: number; h: number; data: Uint8ClampedArray } | null {
  const kx = b.mw / b.W, ky = b.mh / b.H, qx = b.fw / b.W, qy = b.fh / b.H, lim = b.grow + b.feather + 3 / kx;
  let mx0 = b.mw, my0 = b.mh, mx1 = -1, my1 = -1;
  for (let y = 0; y < b.mh; y++) for (let x = 0; x < b.mw; x++) if (b.sd[y * b.mw + x]! <= lim) { if (x < mx0) mx0 = x; if (x > mx1) mx1 = x; if (y < my0) my0 = y; if (y > my1) my1 = y; }
  if (mx1 < 0) return null;
  const x0 = Math.max(0, Math.floor((mx0 - 1) / kx)), y0 = Math.max(0, Math.floor((my0 - 1) / ky)), x1 = Math.min(b.W, Math.ceil((mx1 + 2) / kx)), y1 = Math.min(b.H, Math.ceil((my1 + 2) / ky)), w = x1 - x0, h = y1 - y0;
  const e = b.read(x0, y0, w, h), out = new Uint8ClampedArray(w * h * 4);
  const g = (a: Float32Array, aw: number, ah: number, x: number, y: number, ch: number, st: number) => { x = Math.min(aw - 1, Math.max(0, x)); y = Math.min(ah - 1, Math.max(0, y)); const X0 = x | 0, Y0 = y | 0, X1 = Math.min(aw - 1, X0 + 1), Y1 = Math.min(ah - 1, Y0 + 1), fx = x - X0, fy = y - Y0; return (a[(Y0 * aw + X0) * st + ch]! * (1 - fx) + a[(Y0 * aw + X1) * st + ch]! * fx) * (1 - fy) + (a[(Y1 * aw + X0) * st + ch]! * (1 - fx) + a[(Y1 * aw + X1) * st + ch]! * fx) * fy; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const gx = (x + x0 + 0.5) * kx - 0.5, gy = (y + y0 + 0.5) * ky - 0.5;
    const al = alphaAt(g(b.sd, b.mw, b.mh, gx, gy, 0, 1), b.grow, b.feather) * b.opacity; if (al <= 0.002) continue;
    const i = (y * w + x) * 4, fx = (x + x0 + 0.5) * qx - 0.5, fy = (y + y0 + 0.5) * qy - 0.5;
    for (let c = 0; c < 3; c++) out[i + c] = e[i + c]! + (b.field && b.match > 0 ? g(b.field, b.fw, b.fh, fx, fy, c, 3) * b.match : 0);
    out[i + 3] = Math.round(al * 255);
  }
  return { x: x0, y: y0, w, h, data: out };
}
