/*!
 * Light Space Modulator · Color Studio — geometry core
 *
 * Pure math, no DOM and no Three.js, so it also runs in Node for testing.
 *  - disk frames (Euler XYZ, same convention as three.js)
 *  - plane/plane intersection of every disk pair -> halving joint ("slot") data
 *  - slot rectangles on each face of a disk; on the angled setting the slot walls
 *    are parallel to the partner disk, so they shift across the thickness
 *  - exact 2D outlines (circle minus slots) built from labelled arcs + segments
 *  - watertight triangle meshes (top face, bottom face, beveled walls)
 *  - assembly-order analysis (every halving joint needs a sliding direction)
 *
 * Units are millimetres. World space is Y-up, like the editor.
 * A disk lives in its local XY plane; its normal is local +Z and the material
 * spans z = -t/2 … +t/2.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.LSM = root.LSM || {};
    root.LSM.geom = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;

  // ---------------------------------------------------------------- palette
  // `transmit` is the per-channel transmittance of one sheet at normal
  // incidence (used for the "filter" render and the wall projection).
  const COLORS = [
    { key: 'red', label: 'Red', short: 'R', hex: '#ff3b3b', transmit: [0.97, 0.08, 0.1] },
    { key: 'green', label: 'Green', short: 'G', hex: '#22c55e', transmit: [0.08, 0.86, 0.2] },
    { key: 'blue', label: 'Blue', short: 'B', hex: '#2b59ff', transmit: [0.1, 0.22, 0.97] },
    { key: 'cyan', label: 'Cyan', short: 'C', hex: '#00c2ee', transmit: [0.05, 0.84, 0.96] },
    { key: 'magenta', label: 'Magenta', short: 'M', hex: '#ff2bd6', transmit: [0.97, 0.1, 0.8] },
    { key: 'yellow', label: 'Yellow', short: 'Y', hex: '#ffd60a', transmit: [0.99, 0.88, 0.05] },
  ];
  const COLOR_BY_KEY = Object.fromEntries(COLORS.map((c) => [c.key, c]));

  const DEFAULT_FAB = {
    thickness: 3, // sheet thickness (mm)
    clearance: 0.15, // added to slot width (negative = press fit / kerf compensation)
    depthAllowance: 0, // extra slot length past the halfway point (each disk)
    slotMode: 'angled', // 'angled' = walls follow the partner disk, 'straight' = perpendicular clearance cut
    segments: 128, // arc resolution of a full circle in meshes
    minAngle: 5, // below this dihedral angle two disks cannot be slotted
    kerf: 0, // laser kerf to compensate for (exports only): slots drawn narrower, circles larger
  };

  // The printed base plate: a cylinder whose top sits at y = 0. Grooves hold every
  // disk that dips into it; `floor` is the solid layer left under the grooves.
  const BASE_ID = '__base';
  const DEFAULT_BASE = { diameter: 304.8, height: 15, floor: 3 };

  // ---------------------------------------------------------------- vectors
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = (a) => Math.hypot(a[0], a[1], a[2]);
  const normalize = (a) => {
    const l = len(a) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const cross2 = (a, b) => a[0] * b[1] - a[1] * b[0];
  const len2 = (a) => Math.hypot(a[0], a[1]);

  // ---------------------------------------------------------------- frames
  /** Local frame of a disk. Euler angles in degrees, order XYZ (three.js default). */
  function diskFrame(disk) {
    const rx = disk.rotation[0] * DEG, ry = disk.rotation[1] * DEG, rz = disk.rotation[2] * DEG;
    const a = Math.cos(rx), b = Math.sin(rx), c = Math.cos(ry), d = Math.sin(ry), e = Math.cos(rz), f = Math.sin(rz);
    const ae = a * e, af = a * f, be = b * e, bf = b * f;
    return {
      o: [disk.position[0], disk.position[1], disk.position[2]],
      ex: [c * e, af + be * d, bf - ae * d],
      ey: [-c * f, ae - bf * d, be + af * d],
      ez: [d, -b * c, a * c],
    };
  }

  function localToWorld(F, x, y, z) {
    return [
      F.o[0] + F.ex[0] * x + F.ey[0] * y + F.ez[0] * z,
      F.o[1] + F.ex[1] * x + F.ey[1] * y + F.ez[1] * z,
      F.o[2] + F.ex[2] * x + F.ey[2] * y + F.ez[2] * z,
    ];
  }

  const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

  /**
   * Sheet thickness of a disk. With `fab.perColor` on, each colour can be a
   * different material (fab.colorThickness[color]); otherwise all use fab.thickness.
   */
  function thicknessOf(disk, fab) {
    if (fab.perColor && fab.colorThickness) {
      const t = +fab.colorThickness[disk.color];
      if (t > 0) return t;
    }
    return fab.thickness;
  }
  /** fab settings as seen by one disk (its own thickness). */
  function fabFor(disk, fab) {
    const t = thicknessOf(disk, fab);
    return t === fab.thickness ? fab : Object.assign({}, fab, { thickness: t });
  }

  // ---------------------------------------------------------------- shapes
  /*
   * A disk is a circle unless `disk.shape` names a polygon. Every shape is sized
   * by `disk.radius`: it fits inside the circle of that radius (the farthest
   * point touches it), so the circle stays a safe bound everywhere.
   *   disk.star   = { points: 3…24, inner: 0.1…0.95 }   (optional, star only)
   *   disk.custom = { name, pts: [[x, y], …], holes?: [[[x, y], …], …] }
   *                 (unit size, from an SVG; holes are cut out of the plate)
   */
  const SHAPES = [
    { key: 'circle', label: 'Circle' },
    { key: 'octagon', label: 'Octagon' },
    { key: 'star', label: 'Star' },
    { key: 'diamond', label: 'Diamond' },
    { key: 'triangle', label: 'Triangle' },
    { key: 'square', label: 'Square' },
    { key: 'custom', label: 'Custom SVG' },
  ];
  const DEFAULT_STAR = { points: 5, inner: 0.5 };
  const DIAMOND_WIDTH = 0.62; // half-width of the diamond relative to its half-height

  function regularPolygon(n, startDeg) {
    const out = [];
    for (let k = 0; k < n; k++) {
      const a = (startDeg + (k * 360) / n) * DEG;
      out.push([Math.cos(a), Math.sin(a)]);
    }
    return out;
  }
  function starOf(disk) {
    const s = disk.star || {};
    const p = Math.round(+s.points);
    const q = +s.inner;
    return {
      points: p >= 3 && p <= 24 ? p : DEFAULT_STAR.points,
      inner: q >= 0.1 && q <= 0.95 ? q : DEFAULT_STAR.inner,
    };
  }

  /** Outline of a disk's shape at unit size, or null for a circle. */
  function unitShape(disk) {
    switch (disk && disk.shape) {
      case 'octagon':
        return regularPolygon(8, 22.5);
      case 'square':
        return regularPolygon(4, 45);
      case 'triangle':
        return regularPolygon(3, 90);
      case 'diamond':
        return [[0, -1], [DIAMOND_WIDTH, 0], [0, 1], [-DIAMOND_WIDTH, 0]];
      case 'star': {
        const { points, inner } = starOf(disk);
        const out = [];
        for (let k = 0; k < 2 * points; k++) {
          const a = (90 + (k * 180) / points) * DEG, r = k % 2 ? inner : 1;
          out.push([r * Math.cos(a), r * Math.sin(a)]);
        }
        return out;
      }
      case 'custom': {
        const pts = disk.custom && disk.custom.pts;
        return Array.isArray(pts) && pts.length >= 3 ? pts : null;
      }
      default:
        return null;
    }
  }

  /** Holes of a disk's shape at unit size (custom shapes only). */
  function unitHoles(disk) {
    if (!disk || disk.shape !== 'custom' || !unitShape(disk)) return [];
    const hs = disk.custom.holes;
    return Array.isArray(hs) ? hs.filter((h) => Array.isArray(h) && h.length >= 3) : [];
  }

  /** Stable text key of a disk's shape (for cache signatures). */
  function shapeKey(disk) {
    if (!unitShape(disk)) return 'circle';
    if (disk.shape === 'star') {
      const s = starOf(disk);
      return `star:${s.points}:${s.inner}`;
    }
    const ring = (pts) => pts.map((p) => p[0] + ' ' + p[1]).join(',');
    if (disk.shape === 'custom') return 'custom:' + ring(disk.custom.pts) + unitHoles(disk).map((h) => '|' + ring(h)).join('');
    return disk.shape;
  }

  /** Grow a CCW polygon outward by d (mitred corners, capped on very sharp tips). */
  function offsetPolygon(pts, d) {
    const n = pts.length;
    const nrm = [];
    for (let i = 0; i < n; i++) {
      const A = pts[i], B = pts[(i + 1) % n];
      const ex = B[0] - A[0], ey = B[1] - A[1];
      const l = Math.hypot(ex, ey) || 1;
      nrm.push([ey / l, -ex / l]);
    }
    return pts.map((p, i) => {
      const n1 = nrm[(i + n - 1) % n], n2 = nrm[i];
      const k = Math.max(0.1, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
      return [p[0] + (d * (n1[0] + n2[0])) / k, p[1] + (d * (n1[1] + n2[1])) / k];
    });
  }

  /**
   * The outline a disk is cut to, in its local XY plane (mm):
   *   { kind:'circle', R }  or  { kind:'poly', R, pts (CCW), n, holes, rings }
   * `holes` are CW loops cut out of the plate. `rings` lists every boundary
   * loop, outer first: { pts, n, off }, where `off` numbers its edges after
   * the previous rings' (so edge ids are unique across rings).
   * `grow` offsets it outward (kerf, groove clearance): the outline grows and
   * the holes shrink. R is the distance to the farthest point, so a circle of
   * radius R always bounds the shape.
   */
  function diskShape(disk, grow) {
    grow = grow || 0;
    const unit = unitShape(disk);
    if (!unit) return { kind: 'circle', R: disk.radius + grow };
    let pts = unit.map((p) => [p[0] * disk.radius, p[1] * disk.radius]);
    if (loopArea(pts) < 0) pts.reverse();
    if (grow) pts = offsetPolygon(pts, grow);
    let R = 0;
    for (const p of pts) R = Math.max(R, Math.hypot(p[0], p[1]));
    const holes = [];
    for (const h of unitHoles(disk)) {
      let hp = h.map((p) => [p[0] * disk.radius, p[1] * disk.radius]);
      if (loopArea(hp) > 0) hp.reverse(); // clockwise: material on the left
      if (grow) hp = offsetPolygon(hp, grow); // offsetting a CW loop "outward" shrinks it
      if (loopArea(hp) < -1e-9) holes.push(hp);
    }
    const rings = [];
    let off = 0;
    for (const r of [pts].concat(holes)) {
      rings.push({ pts: r, n: r.length, off });
      off += r.length;
    }
    return { kind: 'poly', R, pts, n: pts.length, holes, rings };
  }
  const ringsOf = (S) => S.rings || [{ pts: S.pts, n: S.n, off: 0 }];

  function inPoly(pts, x, y) {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  /** Inside a polygon shape: inside its outline and outside every hole. */
  function inPolyShape(S, x, y) {
    if (!inPoly(S.pts, x, y)) return false;
    if (S.holes) for (const h of S.holes) if (inPoly(h, x, y)) return false;
    return true;
  }
  function inShape(S, x, y) {
    return S.kind === 'circle' ? x * x + y * y < S.R * S.R : inPolyShape(S, x, y);
  }
  /** Inside the shape and at least `pad` away from its edge (and its holes' edges). */
  function insideBy(S, x, y, pad) {
    if (S.kind === 'circle') return x * x + y * y < (S.R - pad) * (S.R - pad);
    if (!inPolyShape(S, x, y)) return false;
    for (const ring of ringsOf(S)) {
      const P = ring.pts, n = ring.n;
      for (let i = 0; i < n; i++) {
        const A = P[i], B = P[(i + 1) % n];
        const ex = B[0] - A[0], ey = B[1] - A[1];
        const t = Math.max(0, Math.min(1, ((x - A[0]) * ex + (y - A[1]) * ey) / (ex * ex + ey * ey || 1)));
        if (Math.hypot(x - A[0] - t * ex, y - A[1] - t * ey) < pad) return false;
      }
    }
    return true;
  }
  /** Point on one boundary ring at perimeter parameter u (vertex k sits at u = k). Ring 0 is the outline. */
  function rimPoint(S, u, ring) {
    const R = ringsOf(S)[ring || 0], n = R.n;
    const k = ((Math.floor(u) % n) + n) % n, f = u - Math.floor(u);
    const A = R.pts[k], B = R.pts[(k + 1) % n];
    return [A[0] + f * (B[0] - A[0]), A[1] + f * (B[1] - A[1])];
  }
  /** Rim piece as points: its start, then every corner strictly inside it. */
  function rimRun(S, p) {
    const R = ringsOf(S)[p.ring || 0];
    const out = [p.p0 || rimPoint(S, p.u0, p.ring)];
    const us = [p.u0];
    for (let k = Math.floor(p.u0) + 1; k < p.u1 - 1e-7; k++) {
      if (k - p.u0 < 1e-7) continue;
      out.push(R.pts[k % R.n]);
      us.push(k);
    }
    return { pts: out, us };
  }

  /** Intervals [l0, l1] where the 2D line p + l*d (d unit) is inside the shape. */
  function shapeIntervals(S, p, d) {
    if (S.kind === 'circle') {
      const wd = p[0] * d[0] + p[1] * d[1];
      const disc = wd * wd - (p[0] * p[0] + p[1] * p[1] - S.R * S.R);
      if (disc <= 0) return [];
      const q = Math.sqrt(disc);
      return [[-wd - q, -wd + q]];
    }
    const ls = [];
    // every boundary crossing (outline and holes) toggles inside/outside
    for (const ring of ringsOf(S)) {
      const pts = ring.pts, n = ring.n;
      const side = pts.map((v) => (v[0] - p[0]) * d[1] - (v[1] - p[1]) * d[0]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (side[i] > 0 === side[j] > 0) continue;
        const t = side[i] / (side[i] - side[j]);
        const x = pts[i][0] + t * (pts[j][0] - pts[i][0]) - p[0], y = pts[i][1] + t * (pts[j][1] - pts[i][1]) - p[1];
        ls.push(x * d[0] + y * d[1]);
      }
    }
    ls.sort((a, b) => a - b);
    const out = [];
    for (let k = 0; k + 1 < ls.length; k += 2) if (ls[k + 1] - ls[k] > 1e-9) out.push([ls[k], ls[k + 1]]);
    return out;
  }

  /** Shape outline as a polygon in world space (circles sampled). */
  function shapeWorldLoop(S, F) {
    const pts = S.kind === 'circle' ? regularPolygon(96, 0).map((p) => [p[0] * S.R, p[1] * S.R]) : S.pts;
    return pts.map((p) => localToWorld(F, p[0], p[1], 0));
  }
  /** Do two coplanar-ish shapes overlap? (B's outline is projected into A's plane.) */
  function shapesOverlap(SA, FA, SB, FB) {
    const toA = (w) => {
      const v = sub(w, FA.o);
      return [dot(v, FA.ex), dot(v, FA.ey)];
    };
    const PA = shapeWorldLoop(SA, FA).map(toA), PB = shapeWorldLoop(SB, FB).map(toA);
    if (PB.some((p) => inPoly(PA, p[0], p[1])) || PA.some((p) => inPoly(PB, p[0], p[1]))) return true;
    for (let i = 0; i < PA.length; i++) {
      const P = PA[i], r = sub2(PA[(i + 1) % PA.length], P);
      for (let j = 0; j < PB.length; j++) {
        const Q = PB[j], s = sub2(PB[(j + 1) % PB.length], Q);
        const den = cross2(r, s);
        if (Math.abs(den) < 1e-12) continue;
        const qp = sub2(Q, P);
        const t = cross2(qp, s) / den, u = cross2(qp, r) / den;
        if (t > 0 && t < 1 && u > 0 && u < 1) return true;
      }
    }
    return false;
  }
  const sub2 = (a, b) => [a[0] - b[0], a[1] - b[1]];

  /** Lowest world-y offset of a disk's outline from its centre (mid-plane). */
  function lowestOffset(disk, F) {
    const S = diskShape(disk);
    if (S.kind === 'circle') return -S.R * Math.hypot(F.ex[1], F.ey[1]);
    let lo = Infinity;
    for (const p of S.pts) lo = Math.min(lo, p[0] * F.ex[1] + p[1] * F.ey[1]);
    return lo;
  }

  // ---------------------------------------------------------------- joints
  /** Parameter interval [l0, l1] where the line p0 + l*d lies inside a circle (center c, radius r). */
  function chord(p0, d, c, r) {
    const w = sub(p0, c);
    const wd = dot(w, d);
    const disc = wd * wd - (dot(w, w) - r * r);
    if (disc <= 0) return null;
    const q = Math.sqrt(disc);
    return [-wd - q, -wd + q];
  }

  /**
   * Intersect two disks. Returns null, or { joint, issues }.
   * The joint lies on the line where the two mid-planes meet; the overlap
   * segment [s0, s1] along that line is split at its middle `m`. One disk is
   * slotted from m to its rim on one side, the other from m to its rim on the
   * other side, so the two slide together along the line.
   */
  function computeJoint(A, B, FA, FB, fab, override, SA, SB) {
    SA = SA || diskShape(A);
    SB = SB || diskShape(B);
    const nA = FA.ez, nB = FB.ez;
    const cr = cross(nA, nB);
    const s = len(cr);
    const c = dot(nA, nB);
    const tA = thicknessOf(A, fab), tB = thicknessOf(B, fab);
    const key = pairKey(A.id, B.id);

    if (s < 1e-9) {
      // Parallel planes: a problem only if the sheets overlap face to face.
      const dc = sub(FB.o, FA.o);
      const gap = Math.abs(dot(nA, dc));
      const inPlane = len(sub(dc, mul(nA, dot(dc, nA))));
      const touching = inPlane < SA.R + SB.R && (SA.kind === 'circle' && SB.kind === 'circle' ? true : shapesOverlap(SA, FA, SB, FB));
      if (gap < (tA + tB) / 2 - 1e-6 && touching) {
        return { joint: null, issues: [issue('error', 'parallel', [A.id, B.id], key, 'are parallel and overlap. They can’t be slotted together')] };
      }
      return null;
    }

    const d = mul(cr, 1 / s);
    // Point on the intersection line, measured from the midpoint of the centres for precision.
    const M = mul(add(FA.o, FB.o), 0.5);
    const h1 = dot(nA, sub(FA.o, M)), h2 = dot(nB, sub(FB.o, M));
    const den = 1 - c * c;
    const p0 = add(M, add(mul(nA, (h1 - h2 * c) / den), mul(nB, (h2 - h1 * c) / den)));

    // Where the line is inside each outline. A concave shape (a star) can give
    // several intervals; the joint spans all of the overlap.
    const along = (S, F) => {
      if (S.kind === 'circle') {
        const ch = chord(p0, d, F.o, S.R);
        return ch ? [ch] : [];
      }
      const w = sub(p0, F.o);
      return shapeIntervals(S, [dot(w, F.ex), dot(w, F.ey)], [dot(d, F.ex), dot(d, F.ey)]);
    };
    const ia = along(SA, FA), ib = along(SB, FB);
    if (!ia.length || !ib.length) return null;
    let s0 = Infinity, s1 = -Infinity, overlap = 0;
    for (const x of ia) {
      for (const y of ib) {
        const lo = Math.max(x[0], y[0]), hi = Math.min(x[1], y[1]);
        if (hi - lo <= 1e-6) continue;
        s0 = Math.min(s0, lo);
        s1 = Math.max(s1, hi);
        overlap += hi - lo;
      }
    }
    if (!(s1 - s0 > 1e-6)) return null;
    const ca = [ia[0][0], ia[ia.length - 1][1]], cb = [ib[0][0], ib[ib.length - 1][1]];

    const angle = Math.atan2(s, Math.abs(c)) / DEG; // acute dihedral angle
    const issues = [];
    if (angle < fab.minAngle) {
      return { joint: null, issues: [issue('error', 'shallow', [A.id, B.id], key, `cross at only ${angle.toFixed(1)}°. Too shallow to slot; tilt one of them more`)] };
    }

    const m = 0.5 * (s0 + s1);
    // The shorter total slot length wins: compare where each chord is centred on the line.
    const midA = 0.5 * (ca[0] + ca[1]), midB = 0.5 * (cb[0] + cb[1]);
    const flipped = !!(override && override.flip);
    let aPlus = midA - midB <= 0.5; // A's slot opens toward +d
    if (flipped) aPlus = !aPlus;

    const dep = fab.depthAllowance || 0;
    const slotLenA = aPlus ? ca[1] - m + dep : m - ca[0] + dep;
    const slotLenB = aPlus ? m - cb[0] + dep : cb[1] - m + dep;
    // A's slot must pass B's sheet (and vice versa): its opening on each face
    // uses the partner's thickness; the straight cut also spans its own thickness.
    const widthFaceA = (tB + fab.clearance) / s, widthFaceB = (tA + fab.clearance) / s;
    const widthStraightA = widthFaceA + (tA * Math.abs(c)) / s;
    const widthStraightB = widthFaceB + (tB * Math.abs(c)) / s;
    const widthFace = Math.max(widthFaceA, widthFaceB), widthStraight = Math.max(widthStraightA, widthStraightB);

    if (angle < 20) {
      issues.push(issue('warn', 'shallow', [A.id, B.id], key, `meet at ${angle.toFixed(1)}°, so the slot opening is ${widthFace.toFixed(1)} mm wide on each face`));
    }
    if (overlap < 3 * Math.max(tA, tB)) {
      issues.push(issue('warn', 'short', [A.id, B.id], key, `only overlap ${overlap.toFixed(1)} mm. The joint will be weak`));
    }

    return {
      joint: {
        key, a: A.id, b: B.id, d, p0, s0, s1, m,
        chordA: ca, chordB: cb, aPlus, flipped,
        sin: s, cos: c, angle, bevel: 90 - angle,
        overlap, slotLenA, slotLenB, widthFace, widthStraight,
        widthFaceA, widthFaceB, widthStraightA, widthStraightB, tA, tB,
        start: add(p0, mul(d, s0)), end: add(p0, mul(d, s1)), mid: add(p0, mul(d, m)),
      },
      issues,
    };
  }

  function issue(level, kind, disks, joint, text) {
    return { level, kind, disks, joint, text };
  }

  /**
   * Slot description for disk X (cut by partner Y) in X's local 2D frame.
   *   b      unit vector along the joint line
   *   a      unit vector across the slot (direction of the partner's normal projected into X)
   *   beta   extent along b (from the halfway point out past the rim)
   *   alpha  slot centre across, which moves linearly with the depth w inside X:
   *          alpha(w) = alpha0 + alphaSlope * w   (slope = -cot(angle) -> the bevel)
   */
  function slotSpec(joint, X, FX, FY, fab, tX, tY, RX) {
    const isA = joint.a === X.id;
    const opensPlus = isA ? joint.aPlus : !joint.aPlus;
    const d = joint.d, nY = FY.ez;
    const cosT = dot(FX.ez, nY);
    const bx = dot(d, FX.ex), by = dot(d, FX.ey);
    const bl = Math.hypot(bx, by) || 1;
    const b = [bx / bl, by / bl];
    const gx = dot(nY, FX.ex), gy = dot(nY, FX.ey);
    const gl = Math.hypot(gx, gy);
    const a = [gx / gl, gy / gl];
    const off = dot(nY, sub(FX.o, FY.o));
    const half = (tY + fab.clearance) / 2;
    const lamC = dot(sub(FX.o, joint.p0), d);
    const kerf = fab.kerf || 0;
    const hw = Math.max(0.01, half / gl - kerf / 2);
    const shift = (tX * Math.abs(cosT)) / gl;
    const far = Math.max(X.radius, RX || 0) + hw + shift + 2;
    const dep = fab.depthAllowance || 0;
    let beta0, beta1;
    if (opensPlus) {
      beta0 = joint.m - dep - lamC + kerf / 2;
      beta1 = far;
    } else {
      beta0 = -far;
      beta1 = joint.m + dep - lamC - kerf / 2;
    }
    return {
      key: joint.key,
      partner: isA ? joint.b : joint.a,
      opensPlus, a, b, beta0, beta1,
      alpha0: -off / gl,
      alphaSlope: -cosT / gl,
      hw, shift,
      angle: joint.angle,
      bevel: joint.bevel,
    };
  }

  /** Slot rectangle (CCW quad) on the face at depth w (w = +t/2 top, -t/2 bottom). */
  function slotRect(spec, w, mode) {
    let c0, hw;
    if (mode === 'straight') {
      c0 = spec.alpha0;
      hw = spec.hw + spec.shift / 2;
    } else {
      c0 = spec.alpha0 + spec.alphaSlope * w;
      hw = spec.hw;
    }
    const a = spec.a, b = spec.b;
    const P = (al, be) => [al * a[0] + be * b[0], al * a[1] + be * b[1]];
    const pts = [P(c0 - hw, spec.beta0), P(c0 + hw, spec.beta0), P(c0 + hw, spec.beta1), P(c0 - hw, spec.beta1)];
    if (cross2(a, b) < 0) pts.reverse();
    return pts;
  }

  // ---------------------------------------------------------------- 2D outline
  function insideConvex(p, pts) {
    for (let i = 0; i < pts.length; i++) {
      const A = pts[i], B = pts[(i + 1) % pts.length];
      if ((B[0] - A[0]) * (p[1] - A[1]) - (B[1] - A[1]) * (p[0] - A[0]) <= 1e-9) return false;
    }
    return true;
  }

  /**
   * Circle of radius R minus a set of convex quads.
   * Returns { ok, loops, overlaps } where each loop is a CCW list of pieces:
   *   { type:'arc', a0, a1, from, to }            (angles in radians, a1 > a0)
   *   { type:'seg', p0, p1, from, to, src:[j,e] }  (part of edge e of quad j)
   * Node ids name the intersection that created them, so the same outline
   * computed on the top and bottom faces can be matched piece by piece.
   */
  function computeOutline(R, rects, nSlots) {
    if (nSlots == null) nSlots = rects.length;
    if (typeof R === 'object') {
      if (R.kind === 'poly') return computeOutlinePoly(R, rects, nSlots);
      R = R.R;
    }
    const circleHits = [];
    const edgeHits = rects.map((r) => r.map(() => []));
    let overlaps = false;

    for (let j = 0; j < rects.length; j++) {
      const pts = rects[j];
      for (let e = 0; e < 4; e++) {
        const P = pts[e], Q = pts[(e + 1) % 4];
        const D = [Q[0] - P[0], Q[1] - P[1]];
        const A2 = D[0] * D[0] + D[1] * D[1];
        const Bh = P[0] * D[0] + P[1] * D[1];
        const C = P[0] * P[0] + P[1] * P[1] - R * R;
        const disc = Bh * Bh - A2 * C;
        if (disc <= 1e-12) continue;
        const q = Math.sqrt(disc);
        const roots = [(-Bh - q) / A2, (-Bh + q) / A2];
        for (let k = 0; k < 2; k++) {
          const t = roots[k];
          if (t <= 1e-12 || t >= 1 - 1e-12) continue;
          const pt = [P[0] + t * D[0], P[1] + t * D[1]];
          const node = `c${j}.${e}.${k}`;
          circleHits.push({ ang: Math.atan2(pt[1], pt[0]), node, pt });
          edgeHits[j][e].push({ t, node, pt });
        }
      }
    }

    // Edge/edge intersections between different slots (only when slots overlap).
    for (let j1 = 0; j1 < rects.length; j1++) {
      for (let j2 = j1 + 1; j2 < rects.length; j2++) {
        for (let e1 = 0; e1 < 4; e1++) {
          const P = rects[j1][e1], P2 = rects[j1][(e1 + 1) % 4];
          const r = [P2[0] - P[0], P2[1] - P[1]];
          for (let e2 = 0; e2 < 4; e2++) {
            const Q = rects[j2][e2], Q2 = rects[j2][(e2 + 1) % 4];
            const s = [Q2[0] - Q[0], Q2[1] - Q[1]];
            const den = cross2(r, s);
            if (Math.abs(den) < 1e-12) continue;
            const qp = [Q[0] - P[0], Q[1] - P[1]];
            const t = cross2(qp, s) / den;
            const u = cross2(qp, r) / den;
            if (t <= 1e-12 || t >= 1 - 1e-12 || u <= 1e-12 || u >= 1 - 1e-12) continue;
            const pt = [P[0] + t * r[0], P[1] + t * r[1]];
            if (j2 < nSlots && pt[0] * pt[0] + pt[1] * pt[1] < R * R) overlaps = true;
            const node = `x${j1}.${e1}.${j2}.${e2}`;
            edgeHits[j1][e1].push({ t, node, pt });
            edgeHits[j2][e2].push({ t: u, node, pt });
          }
        }
      }
    }

    const insideAny = (p, except) => {
      for (let j = 0; j < rects.length; j++) if (j !== except && insideConvex(p, rects[j])) return true;
      return false;
    };

    const pieces = [];
    if (circleHits.length === 0) {
      if (insideAny([R, 0], -1)) return { ok: true, loops: [], overlaps, empty: true };
      // No slot reaches the rim: the full circle (slots, if any, are fully outside).
      return { ok: true, loops: [[{ type: 'arc', a0: 0, a1: TAU, from: 'o', to: 'o' }]], overlaps };
    }

    circleHits.sort((p, q) => p.ang - q.ang);
    const nh = circleHits.length;
    for (let k = 0; k < nh; k++) {
      const h0 = circleHits[k], h1 = circleHits[(k + 1) % nh];
      const a0 = h0.ang;
      let a1 = h1.ang;
      if (nh === 1 || a1 <= a0) a1 += TAU;
      const mid = 0.5 * (a0 + a1);
      if (!insideAny([R * Math.cos(mid), R * Math.sin(mid)], -1)) {
        pieces.push({ type: 'arc', a0, a1, from: h0.node, to: h1.node });
      }
    }

    for (let j = 0; j < rects.length; j++) {
      const pts = rects[j];
      for (let e = 0; e < 4; e++) {
        const P = pts[e], Q = pts[(e + 1) % 4];
        const list = [{ t: 0, node: `k${j}.${e}`, pt: P }]
          .concat(edgeHits[j][e].sort((p, q) => p.t - q.t))
          .concat([{ t: 1, node: `k${j}.${(e + 1) % 4}`, pt: Q }]);
        for (let i = 0; i + 1 < list.length; i++) {
          const u = list[i], v = list[i + 1];
          if (v.t - u.t < 1e-12) continue;
          const tm = 0.5 * (u.t + v.t);
          const mid = [P[0] + tm * (Q[0] - P[0]), P[1] + tm * (Q[1] - P[1])];
          if (mid[0] * mid[0] + mid[1] * mid[1] >= R * R) continue;
          if (insideAny(mid, j)) continue;
          // Slot edges run CCW around the slot; the material is outside it, so reverse.
          pieces.push({ type: 'seg', p0: v.pt, p1: u.pt, from: v.node, to: u.node, src: [j, e] });
        }
      }
    }

    // Chain pieces into closed loops by node id.
    const byFrom = new Map();
    let ok = true;
    for (const p of pieces) {
      if (byFrom.has(p.from)) ok = false;
      byFrom.set(p.from, p);
    }
    const loops = [];
    const seen = new Set();
    for (const start of pieces) {
      if (seen.has(start)) continue;
      const loop = [];
      let cur = start;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        loop.push(cur);
        cur = byFrom.get(cur.to);
      }
      if (cur !== start) ok = false;
      loops.push(loop);
    }
    return { ok, loops, overlaps };
  }

  /**
   * Polygon (any simple CCW polygon, concave is fine, with optional CW holes)
   * minus a set of convex quads. Same result format as computeOutline, but the
   * boundary is made of
   *   { type:'rim', ring, u0, u1, p0, from, to }   (perimeter parameters, u1 > u0)
   * where vertex k of ring `ring` (0 = outline, 1… = holes) sits at u = k.
   * Node ids are built the same way, so top and bottom outlines can be
   * matched piece by piece. A hole no slot touches comes out as its own
   * (clockwise) loop; a slot that reaches a hole joins it to the outline.
   */
  function computeOutlinePoly(S, rects, nSlots) {
    const pts = S.pts;
    const rings = ringsOf(S);
    const rimHits = rings.map(() => []);
    const edgeHits = rects.map((r) => r.map(() => []));
    let overlaps = false;

    for (let j = 0; j < rects.length; j++) {
      for (let e = 0; e < 4; e++) {
        const P = rects[j][e], Q = rects[j][(e + 1) % 4];
        const D = [Q[0] - P[0], Q[1] - P[1]];
        for (let r = 0; r < rings.length; r++) {
          const RP = rings[r].pts, n = rings[r].n;
          for (let i = 0; i < n; i++) {
            const A = RP[i], B = RP[(i + 1) % n];
            const s = [B[0] - A[0], B[1] - A[1]];
            const den = cross2(D, s);
            if (Math.abs(den) < 1e-14) continue;
            const ap = [A[0] - P[0], A[1] - P[1]];
            const t = cross2(ap, s) / den; // along the slot edge
            const u = cross2(ap, D) / den; // along the polygon edge
            if (t <= 1e-12 || t >= 1 - 1e-12 || u < 0 || u >= 1) continue;
            const pt = [P[0] + t * D[0], P[1] + t * D[1]];
            const node = `c${j}.${e}.${rings[r].off + i}`;
            rimHits[r].push({ u: i + u, node, pt });
            edgeHits[j][e].push({ t, node, pt });
          }
        }
      }
    }

    for (let j1 = 0; j1 < rects.length; j1++) {
      for (let j2 = j1 + 1; j2 < rects.length; j2++) {
        for (let e1 = 0; e1 < 4; e1++) {
          const P = rects[j1][e1], P2 = rects[j1][(e1 + 1) % 4];
          const r = [P2[0] - P[0], P2[1] - P[1]];
          for (let e2 = 0; e2 < 4; e2++) {
            const Q = rects[j2][e2], Q2 = rects[j2][(e2 + 1) % 4];
            const s = [Q2[0] - Q[0], Q2[1] - Q[1]];
            const den = cross2(r, s);
            if (Math.abs(den) < 1e-12) continue;
            const qp = [Q[0] - P[0], Q[1] - P[1]];
            const t = cross2(qp, s) / den;
            const u = cross2(qp, r) / den;
            if (t <= 1e-12 || t >= 1 - 1e-12 || u <= 1e-12 || u >= 1 - 1e-12) continue;
            const pt = [P[0] + t * r[0], P[1] + t * r[1]];
            if (j2 < nSlots && inPolyShape(S, pt[0], pt[1])) overlaps = true;
            const node = `x${j1}.${e1}.${j2}.${e2}`;
            edgeHits[j1][e1].push({ t, node, pt });
            edgeHits[j2][e2].push({ t: u, node, pt });
          }
        }
      }
    }

    const insideAny = (p, except) => {
      for (let j = 0; j < rects.length; j++) if (j !== except && insideConvex(p, rects[j])) return true;
      return false;
    };

    const pieces = [];
    if (rimHits[0].length === 0 && insideAny(pts[0], -1)) return { ok: true, loops: [], overlaps, empty: true };

    for (let r = 0; r < rings.length; r++) {
      const hits = rimHits[r], n = rings[r].n;
      if (!hits.length) {
        // untouched ring: whole, unless it lies inside a slot (then it is cut away)
        if (!insideAny(rings[r].pts[0], -1)) pieces.push({ type: 'rim', ring: r, u0: 0, u1: n, p0: rings[r].pts[0], from: 'o' + r, to: 'o' + r });
        continue;
      }
      hits.sort((p, q) => p.u - q.u);
      const nh = hits.length;
      for (let k = 0; k < nh; k++) {
        const h0 = hits[k], h1 = hits[(k + 1) % nh];
        const u0 = h0.u;
        let u1 = h1.u;
        if (nh === 1 || u1 <= u0) u1 += n;
        if (!insideAny(rimPoint(S, 0.5 * (u0 + u1), r), -1)) {
          pieces.push({ type: 'rim', ring: r, u0, u1, p0: h0.pt, from: h0.node, to: h1.node });
        }
      }
    }

    for (let j = 0; j < rects.length; j++) {
      const q = rects[j];
      for (let e = 0; e < 4; e++) {
        const P = q[e], Q = q[(e + 1) % 4];
        const list = [{ t: 0, node: `k${j}.${e}`, pt: P }]
          .concat(edgeHits[j][e].sort((a, b) => a.t - b.t))
          .concat([{ t: 1, node: `k${j}.${(e + 1) % 4}`, pt: Q }]);
        for (let i = 0; i + 1 < list.length; i++) {
          const u = list[i], v = list[i + 1];
          if (v.t - u.t < 1e-12) continue;
          const tm = 0.5 * (u.t + v.t);
          const mid = [P[0] + tm * (Q[0] - P[0]), P[1] + tm * (Q[1] - P[1])];
          if (!inPolyShape(S, mid[0], mid[1])) continue;
          if (insideAny(mid, j)) continue;
          pieces.push({ type: 'seg', p0: v.pt, p1: u.pt, from: v.node, to: u.node, src: [j, e] });
        }
      }
    }

    const byFrom = new Map();
    let ok = true;
    for (const p of pieces) {
      if (byFrom.has(p.from)) ok = false;
      byFrom.set(p.from, p);
    }
    const loops = [];
    const seen = new Set();
    for (const start of pieces) {
      if (seen.has(start)) continue;
      const loop = [];
      let cur = start;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        loop.push(cur);
        cur = byFrom.get(cur.to);
      }
      if (cur !== start) ok = false;
      loops.push(loop);
    }
    return { ok, loops, overlaps };
  }

  function loopArea(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) a += cross2(pts[i], pts[(i + 1) % n]);
    return a / 2;
  }

  // ---------------------------------------------------------------- triangulation
  /** Ear clipping for a simple CCW polygon (indices into pts). */
  function triangulate(pts) {
    const n = pts.length;
    if (n < 3) return [];
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(i);
    if (loopArea(pts) < 0) idx.reverse();
    const turn = (i0, i1, i2) => {
      const a = pts[i0], b = pts[i1], c = pts[i2];
      return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    };
    // Reflex vertices are the only ones that can sit inside an ear.
    const reflex = [];
    for (let k = 0; k < n; k++) {
      if (turn(idx[(k + n - 1) % n], idx[k], idx[(k + 1) % n]) < 0) reflex.push(idx[k]);
    }
    const alive = new Uint8Array(n).fill(1);
    const inTri = (p, a, b, c) =>
      (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= -1e-12 &&
      (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]) >= -1e-12 &&
      (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]) >= -1e-12;
    const same = (p, q) => p[0] === q[0] && p[1] === q[1];

    const out = [];
    let i = 0, misses = 0;
    while (idx.length > 3) {
      const m = idx.length;
      if (i >= m) i = 0;
      const ip = idx[(i + m - 1) % m], ic = idx[i], inx = idx[(i + 1) % m];
      const tr = turn(ip, ic, inx);
      let ear = false;
      if (tr > 1e-12) {
        ear = true;
        const a = pts[ip], b = pts[ic], c = pts[inx];
        for (const r of reflex) {
          if (!alive[r] || r === ip || r === ic || r === inx) continue;
          const p = pts[r];
          if (same(p, a) || same(p, b) || same(p, c)) continue;
          if (inTri(p, a, b, c)) {
            ear = false;
            break;
          }
        }
      } else if (Math.abs(tr) <= 1e-12) {
        // Collinear / duplicate vertex: drop it without a triangle.
        alive[ic] = 0;
        idx.splice(i, 1);
        misses = 0;
        continue;
      }
      if (ear) {
        out.push([ip, ic, inx]);
        alive[ic] = 0;
        idx.splice(i, 1);
        misses = 0;
      } else {
        i++;
        if (++misses > m) {
          // Degenerate input: finish with a fan so the mesh stays usable.
          for (let k = 1; k + 1 < idx.length; k++) out.push([idx[0], idx[k], idx[k + 1]]);
          return out;
        }
      }
    }
    out.push([idx[0], idx[1], idx[2]]);
    return out;
  }

  // ---------------------------------------------------------------- solids
  /**
   * Sample an outline into vertex rings. Arc samples sit on a global angle grid
   * (multiples of 2π/segments) so rings from different depths share most
   * angles and the rim between them is made of true cylinder facets.
   */
  function sampleOutline(outline, S, segments) {
    const R = S.R;
    const step = TAU / segments;
    return outline.loops.map((loop) => {
      const pts = [], ang = [], start = [];
      for (const p of loop) {
        start.push(pts.length);
        if (p.type === 'rim') {
          // polygon rim: its start, then every corner inside it ("angles" are perimeter parameters)
          const run = rimRun(S, p);
          for (let k = 0; k < run.pts.length; k++) {
            pts.push(run.pts[k]);
            ang.push(run.us[k]);
          }
        } else if (p.type === 'arc') {
          pts.push([R * Math.cos(p.a0), R * Math.sin(p.a0)]);
          ang.push(p.a0);
          const k0 = Math.ceil(p.a0 / step + 0.15), k1 = Math.floor(p.a1 / step - 0.15);
          for (let k = k0; k <= k1; k++) {
            pts.push([R * Math.cos(k * step), R * Math.sin(k * step)]);
            ang.push(k * step);
          }
        } else {
          pts.push(p.p0);
          ang.push(null);
        }
      }
      return { loop, pts, ang, start };
    });
  }

  /** Vertex indices of piece i of a ring, including the first vertex of the next piece. */
  function pieceRun(ring, i) {
    const n = ring.loop.length;
    const s = ring.start[i];
    const e = i + 1 < n ? ring.start[i + 1] : ring.pts.length;
    const idx = [];
    for (let k = s; k < e; k++) idx.push(k);
    idx.push(e % ring.pts.length);
    return idx;
  }

  /** Match the loops of two outlines piece by piece (same node sequence): [topLoop, bottomLoop, pieceOffset] triples. */
  function alignIndex(top, bot) {
    if (!top.ok || !bot.ok || top.loops.length !== bot.loops.length) return null;
    const used = new Set();
    const out = [];
    for (let ti = 0; ti < top.loops.length; ti++) {
      const tl = top.loops[ti];
      let hit = null;
      for (let bi = 0; bi < bot.loops.length && !hit; bi++) {
        if (used.has(bi)) continue;
        const bl = bot.loops[bi];
        if (bl.length !== tl.length) continue;
        const k = bl.findIndex((p) => p.from === tl[0].from);
        if (k < 0) continue;
        let same = true;
        for (let i = 0; i < tl.length && same; i++) {
          const p = bl[(k + i) % bl.length];
          same = p.from === tl[i].from && p.to === tl[i].to && p.type === tl[i].type;
        }
        if (same) {
          hit = [ti, bi, k];
          used.add(bi);
        }
      }
      if (!hit) return null;
      out.push(hit);
    }
    return out;
  }

  /**
   * Closed triangle mesh of one disk in local coordinates.
   * `outlineAt(w)` gives the outline at depth w. Normally only the two faces
   * are needed. If the slot topology changes inside the material (a beveled
   * slot corner crossing the rim, say), the thickness is bisected down to a
   * ~0.004 mm transition layer that is stitched by arclength.
   * Vertices are shared bit-for-bit between neighbours, so the result is watertight.
   */
  function buildSolid(outlineAt, shape, h, segments) {
    const S = typeof shape === 'number' ? { kind: 'circle', R: shape } : shape;
    const period = (pc) => (pc.type === 'rim' ? ringsOf(S)[pc.ring || 0].n : TAU);
    const top = outlineAt(h), bot = outlineAt(-h);
    const levels = [{ w: h, o: top }];
    let failed = !top.ok || !bot.ok;
    const refine = (a, b, depth) => {
      if (failed) return;
      if (alignIndex(a.o, b.o)) return void levels.push(b);
      if (a.w - b.w < 0.004 || depth > 16) {
        b.sliver = true;
        return void levels.push(b);
      }
      let wm = 0.5 * (a.w + b.w);
      let om = outlineAt(wm);
      if (!om.ok) {
        wm += (a.w - b.w) * 0.0137;
        om = outlineAt(wm);
      }
      if (!om.ok) return void (failed = true);
      const mid = { w: wm, o: om };
      refine(a, mid, depth + 1);
      refine(mid, b, depth + 1);
    };
    refine(levels[0], { w: -h, o: bot }, 0);
    if (failed) return null;
    // Bisection leaves extra levels inside stretches of constant topology; drop them.
    for (let i = 1; i + 1 < levels.length; ) {
      if (!levels[i].sliver && !levels[i + 1].sliver && alignIndex(levels[i - 1].o, levels[i + 1].o)) levels.splice(i, 1);
      else i++;
    }

    for (const L of levels) L.rings = sampleOutline(L.o, S, segments);

    const pos = [], nrm = [], edges = [];
    const pushTri = (A, B, C, nA, nB, nC) => {
      pos.push(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2]);
      nrm.push(nA[0], nA[1], nA[2], nB[0], nB[1], nB[2], nC[0], nC[1], nC[2]);
    };
    const radial = (p) => {
      const l = Math.hypot(p[0], p[1]) || 1;
      return [p[0] / l, p[1] / l, 0];
    };
    const flat = (A, B, C) => {
      const n = cross(sub(B, A), sub(C, A));
      return len(n) < 1e-14 ? [0, 0, 1] : normalize(n);
    };
    const edge = (A, B) => edges.push(A[0], A[1], A[2], B[0], B[1], B[2]);

    // Walls between two levels.
    for (let li = 0; li + 1 < levels.length; li++) {
      const U = levels[li], D = levels[li + 1];
      const wu = U.w, wd = D.w;
      const P3 = (ring, k, w) => [ring.pts[k][0], ring.pts[k][1], w];
      if (!D.sliver) {
        const map = alignIndex(U.o, D.o);
        for (const [ti, bi, off] of map) {
          const TR = U.rings[ti], BR = D.rings[bi];
          const n = TR.loop.length;
          for (let i = 0; i < n; i++) {
            const tp = TR.loop[i];
            const bj = (off + i) % n;
            const bp = BR.loop[bj];
            const ti_ = pieceRun(TR, i), bi_ = pieceRun(BR, bj);
            const t0 = P3(TR, ti_[0], wu), b0 = P3(BR, bi_[0], wd);
            if (n > 1) edge(t0, b0);
            if (tp.type === 'arc' || tp.type === 'rim') {
              const rim = tp.type === 'rim';
              const end = (pc) => (rim ? pc.u1 : pc.a1);
              const ta = ti_.map((k, q) => (q === ti_.length - 1 ? end(tp) : TR.ang[k]));
              let ba = bi_.map((k, q) => (q === bi_.length - 1 ? end(bp) : BR.ang[k]));
              const per = period(tp);
              const wrap = Math.round((ta[0] - ba[0]) / per) * per;
              ba = ba.map((a) => a + wrap);
              // Straight rim walls: flat normals, and a vertical edge at every corner
              // that both faces share.
              const wallN = rim ? (A, B, C) => flat(A, B, C) : null;
              if (rim) {
                for (let q = n > 1 ? 1 : 0; q < ti_.length - 1; q++) {
                  if (Math.abs(ta[q] - Math.round(ta[q])) > 1e-9) continue;
                  if (!ba.some((a) => Math.abs(a - ta[q]) < 1e-9)) continue;
                  const T = P3(TR, ti_[q], wu);
                  edge(T, [T[0], T[1], wd]);
                }
              }
              let i1 = 0, j1 = 0;
              while (i1 < ti_.length - 1 || j1 < bi_.length - 1) {
                const T0 = P3(TR, ti_[i1], wu), B0 = P3(BR, bi_[j1], wd);
                const advTop = j1 === bi_.length - 1 || (i1 < ti_.length - 1 && ta[i1 + 1] <= ba[j1 + 1] + 1e-12);
                if (advTop) {
                  const T1 = P3(TR, ti_[i1 + 1], wu);
                  if (wallN) {
                    const fn = wallN(T0, B0, T1);
                    pushTri(T0, B0, T1, fn, fn, fn);
                  } else pushTri(T0, B0, T1, radial(T0), radial(B0), radial(T1));
                  i1++;
                } else {
                  const B1 = P3(BR, bi_[j1 + 1], wd);
                  if (wallN) {
                    const fn = wallN(T0, B0, B1);
                    pushTri(T0, B0, B1, fn, fn, fn);
                  } else pushTri(T0, B0, B1, radial(T0), radial(B0), radial(B1));
                  j1++;
                }
              }
            } else {
              const t1 = P3(TR, ti_[1], wu), b1 = P3(BR, bi_[1], wd);
              let fn = cross(sub(b0, t0), sub(b1, t0));
              if (len(fn) < 1e-12) fn = cross(sub(b1, t0), sub(t1, t0));
              fn = normalize(fn);
              pushTri(t0, b0, b1, fn, fn, fn);
              pushTri(t0, b1, t1, fn, fn, fn);
            }
          }
        }
      } else {
        // Transition layer: zip each ring to its nearest partner by arclength.
        if (U.rings.length !== D.rings.length) return null;
        const centroid = (r) => r.pts.reduce((s, p) => [s[0] + p[0] / r.pts.length, s[1] + p[1] / r.pts.length], [0, 0]);
        const used = new Set();
        for (const TR of U.rings) {
          const c = centroid(TR);
          const hole = loopArea(TR.pts) < 0;
          let best = -1, bd = Infinity;
          D.rings.forEach((BR, k) => {
            if (used.has(k) || loopArea(BR.pts) < 0 !== hole) return;
            const q = centroid(BR);
            const dd = Math.hypot(q[0] - c[0], q[1] - c[1]);
            if (dd < bd) (bd = dd), (best = k);
          });
          if (best < 0) return null;
          used.add(best);
          const BR = D.rings[best];
          const T = TR.pts, n = T.length;
          let B = BR.pts, m = B.length;
          let j0 = 0, jd = Infinity;
          for (let k = 0; k < m; k++) {
            const dd = Math.hypot(B[k][0] - T[0][0], B[k][1] - T[0][1]);
            if (dd < jd) (jd = dd), (j0 = k);
          }
          B = B.slice(j0).concat(B.slice(0, j0));
          const cum = (P) => {
            const s = [0];
            for (let k = 0; k < P.length; k++) {
              const a = P[k], b = P[(k + 1) % P.length];
              s.push(s[k] + Math.hypot(b[0] - a[0], b[1] - a[1]));
            }
            return s.map((v) => v / s[s.length - 1]);
          };
          const sT = cum(T), sB = cum(B);
          let i1 = 0, j1 = 0;
          while (i1 < n || j1 < m) {
            const T0 = [T[i1 % n][0], T[i1 % n][1], wu], B0 = [B[j1 % m][0], B[j1 % m][1], wd];
            const advTop = j1 === m || (i1 < n && sT[i1 + 1] <= sB[j1 + 1]);
            if (advTop) {
              const T1 = [T[(i1 + 1) % n][0], T[(i1 + 1) % n][1], wu];
              const fn = flat(T0, B0, T1);
              pushTri(T0, B0, T1, fn, fn, fn);
              i1++;
            } else {
              const B1 = [B[(j1 + 1) % m][0], B[(j1 + 1) % m][1], wd];
              const fn = flat(T0, B0, B1);
              pushTri(T0, B0, B1, fn, fn, fn);
              j1++;
            }
          }
        }
      }
    }

    // Faces and their outlines. Holes (clockwise rings) are bridged into the
    // outline that contains them before triangulating.
    const up = [0, 0, 1], dn = [0, 0, -1];
    const first = levels[0], last = levels[levels.length - 1];
    for (const T of faceRegions(first.rings.map((r) => r.pts))) {
      for (const [i, j, k] of triangulate(T)) pushTri([T[i][0], T[i][1], h], [T[j][0], T[j][1], h], [T[k][0], T[k][1], h], up, up, up);
    }
    for (const ring of first.rings) {
      const T = ring.pts;
      for (let i = 0; i < T.length; i++) edge([T[i][0], T[i][1], h], [T[(i + 1) % T.length][0], T[(i + 1) % T.length][1], h]);
    }
    for (const B of faceRegions(last.rings.map((r) => r.pts))) {
      for (const [i, j, k] of triangulate(B)) pushTri([B[i][0], B[i][1], -h], [B[k][0], B[k][1], -h], [B[j][0], B[j][1], -h], dn, dn, dn);
    }
    for (const ring of last.rings) {
      const B = ring.pts;
      for (let i = 0; i < B.length; i++) edge([B[i][0], B[i][1], -h], [B[(i + 1) % B.length][0], B[(i + 1) % B.length][1], -h]);
    }
    // Drop triangles that collapse once stored as float32 (two identical corners):
    // their two remaining edges cancel each other, so the shell stays closed.
    const P32 = new Float32Array(pos), N32 = new Float32Array(nrm);
    let keep = 0;
    for (let t = 0; t < P32.length; t += 9) {
      const same = (i, j) => P32[t + i] === P32[t + j] && P32[t + i + 1] === P32[t + j + 1] && P32[t + i + 2] === P32[t + j + 2];
      if (same(0, 3) || same(3, 6) || same(0, 6)) continue;
      if (keep !== t) {
        P32.copyWithin(keep, t, t + 9);
        N32.copyWithin(keep, t, t + 9);
      }
      keep += 9;
    }
    return {
      positions: P32.slice(0, keep),
      normals: N32.slice(0, keep),
      edges: new Float32Array(edges),
      layers: levels.length - 1,
      loops: first.rings.length,
    };
  }

  /**
   * Group face rings into fillable polygons: every CCW ring with the CW rings
   * (holes) inside it bridged in, so ear clipping sees one simple polygon.
   */
  function faceRegions(rings) {
    const outers = [], holes = [];
    for (const r of rings) {
      if (r.length < 3) continue;
      (loopArea(r) >= 0 ? outers : holes).push(r);
    }
    if (!holes.length) return outers;
    const groups = outers.map((o) => ({ o, hs: [] }));
    for (const hRing of holes) {
      // the smallest outline containing the hole
      let best = null;
      for (const g of groups) {
        if (!inPoly(g.o, hRing[0][0], hRing[0][1]) && !inPoly(g.o, ...ringInnerPoint(hRing))) continue;
        if (!best || loopArea(g.o) < loopArea(best.o)) best = g;
      }
      if (best) best.hs.push(hRing);
    }
    return groups.map((g) => (g.hs.length ? bridgeHoles(g.o, g.hs) : g.o));
  }
  /** A point just inside a ring's first edge (on its interior side for CCW, exterior for CW). */
  function ringInnerPoint(r) {
    const A = r[0], B = r[1];
    return [0.5 * (A[0] + B[0]) - (B[1] - A[1]) * 1e-4, 0.5 * (A[1] + B[1]) + (B[0] - A[0]) * 1e-4];
  }
  /** Do segments PQ and AB cross (touching at shared endpoints doesn't count)? */
  function segsCross(P, Q, A, B) {
    const d1 = cross2(sub2(Q, P), sub2(A, P)), d2 = cross2(sub2(Q, P), sub2(B, P));
    const d3 = cross2(sub2(B, A), sub2(P, A)), d4 = cross2(sub2(B, A), sub2(Q, A));
    return ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12)) && ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12));
  }
  /**
   * Merge holes into an outline with zero-width bridges (a keyhole polygon).
   * Holes go in from rightmost to leftmost; each joins the nearest vertex it
   * can see without crossing any edge.
   */
  function bridgeHoles(outer, holes) {
    let poly = outer.slice();
    const pending = holes.map((h) => {
      let m = 0;
      for (let i = 1; i < h.length; i++) if (h[i][0] > h[m][0]) m = i;
      return { h, m };
    });
    pending.sort((a, b) => b.h[b.m][0] - a.h[a.m][0]);
    for (let q = 0; q < pending.length; q++) {
      const { h, m } = pending[q];
      const M = h[m];
      const blockers = [poly].concat(pending.slice(q).map((x) => x.h));
      const order = poly.map((p, i) => [i, Math.hypot(p[0] - M[0], p[1] - M[1])]).sort((a, b) => a[1] - b[1]);
      let pick = -1;
      for (const [i] of order) {
        const P = poly[i];
        let clear = true;
        for (const ring of blockers) {
          for (let k = 0; k < ring.length && clear; k++) {
            if (segsCross(M, P, ring[k], ring[(k + 1) % ring.length])) clear = false;
          }
          if (!clear) break;
        }
        if (clear) {
          pick = i;
          break;
        }
      }
      if (pick < 0) pick = order[0][0]; // degenerate: let the triangulator's fallback cope
      const loop = h.slice(m).concat(h.slice(0, m)); // starts and ends at M
      poly = poly.slice(0, pick + 1).concat(loop, [M, poly[pick]], poly.slice(pick + 1));
    }
    return poly;
  }

  function buildPart(disk, specs, fab) {
    const h = fab.thickness / 2;
    const shape = diskShape(disk, (fab.kerf || 0) / 2); // the beam eats kerf/2 off the outside
    const R = shape.R;
    const S = shape.kind === 'circle' ? R : shape;
    let mode = fab.slotMode === 'straight' ? 'straight' : 'angled';
    const nSlots = specs.filter((sp) => sp.kind !== 'crop').length;
    const outlineAt = (md) => (w) => computeOutline(S, specs.map((sp) => slotRect(sp, w, md)), nSlots);
    let top, bottom, mesh;
    if (mode === 'straight') {
      top = bottom = outlineAt('straight')(0);
      mesh = buildSolid(() => top, S, h, fab.segments);
    } else {
      const at = outlineAt('angled');
      top = at(h);
      bottom = at(-h);
      mesh = buildSolid(at, S, h, fab.segments);
    }
    let fallback = false;
    if (!mesh && mode === 'angled') {
      // Last resort (e.g. the slots cut the disk apart at some depth only).
      fallback = true;
      mode = 'straight';
      top = bottom = outlineAt('straight')(0);
      mesh = buildSolid(() => top, S, h, fab.segments);
    }
    const issues = [];
    let broken = false;
    if (!mesh) {
      broken = true;
      top = bottom = computeOutline(S, []);
      mesh = buildSolid(() => top, S, h, fab.segments);
      issues.push(issue('error', 'geometry', [disk.id], null, 'has slots that couldn’t be resolved. Move it slightly'));
    }
    if (top.empty || bottom.empty || !top.loops.length || !bottom.loops.length) issues.push(issue('error', 'consumed', [disk.id], null, 'is cut away entirely by its slots'));
    // count solid pieces (counter-clockwise loops); clockwise loops are holes
    const solidLoops = (o) => sampleOutline(o, shape, 32).filter((r) => loopArea(r.pts) > 0).length;
    const pieces = Math.max(solidLoops(top), solidLoops(bottom));
    if (pieces > 1) issues.push(issue('error', 'split', [disk.id], null, `is cut into ${pieces} pieces by its slots`));
    if (top.overlaps || bottom.overlaps) issues.push(issue('warn', 'overlap', [disk.id], null, 'has slots that cross each other (three disks meet in one spot)'));
    if (fallback) issues.push(issue('warn', 'fallback', [disk.id], null, 'couldn’t be beveled cleanly, so straight cuts are used'));
    return { id: disk.id, R, h, shape, mode, fallback, broken, top, bottom, mesh, specs, issues };
  }

  function partSignature(disk, specs, fab) {
    const r = (v) => Math.round(v * 1e5) / 1e5;
    const parts = [shapeKey(disk), disk.radius, fab.thickness, fab.clearance, fab.depthAllowance, fab.slotMode, fab.segments, fab.kerf || 0];
    for (const s of specs) parts.push(s.partner, s.opensPlus ? 1 : 0, r(s.a[0]), r(s.a[1]), r(s.b[0]), r(s.b[1]), r(s.beta0), r(s.beta1), r(s.alpha0), r(s.alphaSlope), r(s.hw), r(s.shift));
    return parts.join(',');
  }

  // ---------------------------------------------------------------- assembly
  /**
   * Each halving joint only goes together by sliding one disk along the joint
   * line, in one direction. A disk added to the build must slide the same way
   * into every disk already placed that it crosses. Search for an order.
   */
  function analyzeAssembly(disks, joints) {
    const n = disks.length;
    if (!n) return { ok: true, steps: [], blocked: [] };
    const index = new Map(disks.map((d, i) => [d.id, i]));
    const adj = disks.map(() => []);
    for (const j of joints) {
      const ia = index.get(j.a), ib = index.get(j.b);
      if (ia === undefined || ib === undefined) continue;
      const vA = j.aPlus ? j.d : mul(j.d, -1); // A's motion relative to B while sliding in
      adj[ia].push({ o: ib, v: vA, key: j.key });
      adj[ib].push({ o: ia, v: mul(vA, -1), key: j.key });
    }
    const COS_TOL = Math.cos(2 * DEG);
    const insertDir = (i, placed) => {
      let v = null;
      const via = [];
      for (const e of adj[i]) {
        if (!placed[e.o]) continue;
        if (v && dot(v, e.v) < COS_TOL) return { ok: false, via, v, conflict: e };
        if (!v) v = e.v;
        via.push(e.o);
      }
      return { ok: true, v, via };
    };

    // Disks that don't touch never constrain each other: solve each connected group alone.
    const comp = new Array(n).fill(-1);
    const groups = [];
    for (let s = 0; s < n; s++) {
      if (comp[s] >= 0) continue;
      const g = [s];
      comp[s] = groups.length;
      for (let q = 0; q < g.length; q++) {
        for (const e of adj[g[q]]) {
          if (comp[e.o] < 0) {
            comp[e.o] = groups.length;
            g.push(e.o);
          }
        }
      }
      groups.push(g);
    }
    groups.sort((x, y) => y.length - x.length);

    const low = disks.map((d) => d.position[1] - d.radius);
    const placed = new Array(n).fill(false);
    let ok = true, exhausted = false;
    const steps = [], blocked = [];
    for (const g of groups) {
      const order = [];
      let best = [];
      const failed = new Set();
      let budget = 6000;
      const dfs = () => {
        if (order.length === g.length) return true;
        if (--budget < 0) return false;
        const key = g.map((i) => (placed[i] ? 1 : 0)).join('');
        if (failed.has(key)) return false;
        let cands = [];
        for (const i of g) {
          if (placed[i]) continue;
          const r = insertDir(i, placed);
          if (r.ok) cands.push({ i, r });
        }
        // Grow the build from what's already there; start fresh only when nothing attaches.
        // Prefer the lowest disk, so the order reads bottom-up like a real build.
        const attached = cands.filter((c) => c.r.via.length > 0);
        if (attached.length) cands = attached;
        cands.sort((x, y) => y.r.via.length - x.r.via.length || low[x.i] - low[y.i] || x.i - y.i);
        for (const c of cands) {
          placed[c.i] = true;
          order.push({ i: c.i, v: c.r.v, via: c.r.via });
          if (order.length > best.length) best = order.slice();
          if (dfs()) return true;
          placed[c.i] = false;
          order.pop();
        }
        failed.add(key);
        return false;
      };
      const gok = dfs();
      if (budget < 0) exhausted = true;
      const seq = gok ? order : best;
      for (const i of g) placed[i] = false;
      for (const s of seq) placed[s.i] = true;
      for (const s of seq) steps.push({ id: disks[s.i].id, dir: s.v, via: s.via.map((i) => disks[i].id), group: steps.length && s === seq[0] ? 'new' : null });
      if (!gok) {
        ok = false;
        for (const i of g) {
          if (placed[i]) continue;
          const dirs = adj[i].filter((e) => placed[e.o]);
          blocked.push({ id: disks[i].id, partners: dirs.map((e) => disks[e.o].id), joints: dirs.map((e) => e.key) });
        }
      }
    }
    const loose = n > 1 ? disks.filter((d, i) => adj[i].length === 0).map((d) => d.id) : [];
    return { ok, steps, blocked, loose, exhausted, groups: groups.filter((g) => g.length > 1).length };
  }

  // ---------------------------------------------------------------- base plate
  function normalizeBase(b) {
    const o = Object.assign({}, DEFAULT_BASE, b || {});
    o.diameter = Math.min(3000, Math.max(20, +o.diameter || DEFAULT_BASE.diameter));
    o.height = Math.min(300, Math.max(1, +o.height || DEFAULT_BASE.height));
    o.floor = Math.min(o.height - 0.5, Math.max(0.2, +o.floor || DEFAULT_BASE.floor));
    return o;
  }

  /**
   * Crop for a disk that would reach into the base's floor layer: everything
   * below the groove floor (world y < c) is removed. It is written as a huge
   * "slot" so the outline / bevel / straight-cut code treats it like any other
   * cut: on the angled setting the cut leans so the disk stands flat on the floor.
   */
  function cropSpec(disk, F, fab, c) {
    const gx = F.ex[1], gy = F.ey[1];
    const gl = Math.hypot(gx, gy);
    if (gl < 1e-6) return null;
    const a = [-gx / gl, -gy / gl]; // in-plane direction pointing down
    const b = [-a[1], a[0]];
    const ny = F.ez[1];
    const shift = (fab.thickness * Math.abs(ny)) / gl;
    const big = 2 * disk.radius + shift + 10;
    const cut0 = (F.o[1] - c) / gl; // cut line on the mid-plane, measured along `a`
    const far = disk.radius + 5;
    const angle = Math.atan2(gl, Math.abs(ny)) / DEG;
    return {
      key: BASE_ID + '|' + disk.id, kind: 'crop', partner: BASE_ID, opensPlus: true,
      a, b, beta0: -far, beta1: far,
      alpha0: cut0 + (fab.kerf || 0) / 2 + big / 2, alphaSlope: ny / gl, hw: big / 2, shift,
      angle, bevel: 90 - angle, cut0,
    };
  }

  /** How a disk sits in the base plate: null if it doesn't reach into it. */
  function baseSeat(disk, F, fab, base) {
    const R = disk.radius, Rp = base.diameter / 2, c = base.floor - base.height;
    const S = diskShape(disk);
    const n = F.ez;
    const gl = Math.hypot(F.ex[1], F.ey[1]);
    const lowest = F.o[1] + lowestOffset(disk, F) - (fab.thickness / 2) * Math.abs(n[1]);
    if (lowest >= -1e-6) return null;
    // Only disks whose lower part actually lands on the plate's footprint.
    let over = false;
    const lands = (x, y) => {
      const p = localToWorld(F, x, y, 0);
      if (p[1] < 0 && Math.hypot(p[0], p[2]) < Rp + fab.thickness) over = true;
    };
    for (let ring = 0; ring <= 8 && !over; ring++) {
      const rr = (R * ring) / 8, steps = ring ? 48 : 1;
      for (let k = 0; k < steps && !over; k++) {
        const x = rr * Math.cos((k / steps) * TAU), y = rr * Math.sin((k / steps) * TAU);
        if (S.kind === 'circle' || inShape(S, x, y)) lands(x, y);
      }
    }
    if (S.kind === 'poly') for (const p of S.pts) if (!over) lands(p[0], p[1]);
    if (!over) return null;
    if (gl < 0.06) return { issue: issue('error', 'base-flat', [disk.id], null, 'lies almost flat inside the base plate. Tilt it so it can stand in a groove') };
    const up = normalize(sub([0, 1, 0], mul(n, n[1]))); // steepest uphill direction in the disk's plane
    const seat = { id: disk.id, up, depth: -lowest, crop: null, cropDepth: 0, flat: 0 };
    if (lowest < c - 1e-6) {
      seat.crop = cropSpec(disk, F, fab, c);
      seat.cropDepth = c - lowest;
      const k = seat.crop.cut0;
      if (S.kind === 'circle') seat.flat = Math.abs(k) < R ? 2 * Math.sqrt(R * R - k * k) : 0;
      else {
        const a = seat.crop.a, b = seat.crop.b;
        seat.flat = shapeIntervals(S, [k * a[0], k * a[1]], b).reduce((s, iv) => s + iv[1] - iv[0], 0);
      }
    }
    return seat;
  }

  // ---- convex polygons + BSP boolean (after Evan Wallace's csg.js)
  const CSG_EPS = 1e-5;
  function makePoly(v) {
    // Newell normal: robust for any planar polygon
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < v.length; i++) {
      const a = v[i], b = v[(i + 1) % v.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const n = normalize([nx, ny, nz]);
    return { v, p: { n, w: dot(n, v[0]) } };
  }
  const flipPoly = (q) => ({ v: q.v.slice().reverse(), p: { n: mul(q.p.n, -1), w: -q.p.w } });

  function splitPolygon(pl, poly, cf, cb, f, b) {
    const types = [];
    let all = 0;
    for (const v of poly.v) {
      const t = dot(pl.n, v) - pl.w;
      const ty = t < -CSG_EPS ? 2 : t > CSG_EPS ? 1 : 0;
      all |= ty;
      types.push(ty);
    }
    if (all === 0) (dot(pl.n, poly.p.n) > 0 ? cf : cb).push(poly);
    else if (all === 1) f.push(poly);
    else if (all === 2) b.push(poly);
    else {
      const fv = [], bv = [];
      for (let i = 0; i < poly.v.length; i++) {
        const j = (i + 1) % poly.v.length;
        const ti = types[i], tj = types[j], vi = poly.v[i], vj = poly.v[j];
        if (ti !== 2) fv.push(vi);
        if (ti !== 1) bv.push(vi);
        if ((ti | tj) === 3) {
          const t = (pl.w - dot(pl.n, vi)) / dot(pl.n, sub(vj, vi));
          const v = add(vi, mul(sub(vj, vi), t));
          fv.push(v);
          bv.push(v);
        }
      }
      if (fv.length >= 3) f.push({ v: fv, p: poly.p });
      if (bv.length >= 3) b.push({ v: bv, p: poly.p });
    }
  }

  class BSP {
    constructor(polys) {
      this.plane = null;
      this.front = null;
      this.back = null;
      this.polys = [];
      if (polys) this.build(polys);
    }
    invert() {
      this.polys = this.polys.map(flipPoly);
      if (this.plane) this.plane = { n: mul(this.plane.n, -1), w: -this.plane.w };
      if (this.front) this.front.invert();
      if (this.back) this.back.invert();
      [this.front, this.back] = [this.back, this.front];
    }
    clipPolygons(polys) {
      if (!this.plane) return polys.slice();
      let f = [], b = [];
      for (const p of polys) splitPolygon(this.plane, p, f, b, f, b);
      if (this.front) f = this.front.clipPolygons(f);
      b = this.back ? this.back.clipPolygons(b) : [];
      return f.concat(b);
    }
    clipTo(bsp) {
      this.polys = bsp.clipPolygons(this.polys);
      if (this.front) this.front.clipTo(bsp);
      if (this.back) this.back.clipTo(bsp);
    }
    allPolygons() {
      let out = this.polys.slice();
      if (this.front) out = out.concat(this.front.allPolygons());
      if (this.back) out = out.concat(this.back.allPolygons());
      return out;
    }
    build(polys) {
      if (!polys.length) return;
      if (!this.plane) this.plane = polys[0].p;
      const f = [], b = [];
      for (const p of polys) splitPolygon(this.plane, p, this.polys, this.polys, f, b);
      if (f.length) (this.front || (this.front = new BSP())).build(f);
      if (b.length) (this.back || (this.back = new BSP())).build(b);
    }
  }
  function csgSubtract(aPolys, bPolys) {
    const a = new BSP(aPolys), b = new BSP(bPolys);
    a.invert();
    a.clipTo(b);
    b.clipTo(a);
    b.invert();
    b.clipTo(a);
    b.invert();
    a.build(b.allPolygons());
    a.invert();
    return a.allPolygons();
  }

  /** Make every face of a convex solid point away from its centre. */
  function orientConvex(polys) {
    let c = [0, 0, 0], n = 0;
    for (const q of polys) for (const v of q.v) (c = add(c, v)), n++;
    c = mul(c, 1 / n);
    return polys.map((q) => {
      let m = [0, 0, 0];
      for (const v of q.v) m = add(m, v);
      m = mul(m, 1 / q.v.length);
      return dot(q.p.n, sub(m, c)) < 0 ? flipPoly(q) : q;
    });
  }

  function cylinderPolys(R, y0, y1, N) {
    const ring = (y) => Array.from({ length: N }, (_, k) => [R * Math.cos((k * TAU) / N), y, R * Math.sin((k * TAU) / N)]);
    const top = ring(y1), bot = ring(y0);
    const polys = [makePoly(top), makePoly(bot)];
    for (let k = 0; k < N; k++) {
      const k1 = (k + 1) % N;
      polys.push(makePoly([bot[k], bot[k1], top[k1], top[k]]));
    }
    return orientConvex(polys);
  }

  /** Keep the part of a convex solid with y >= c, closing it with a cap. */
  function clipConvexAbove(polys, c) {
    const pl = { n: [0, 1, 0], w: c };
    const out = [], cut = [];
    for (const q of polys) {
      const f = [], b = [];
      splitPolygon(pl, q, f, b, f, b);
      for (const k of f) {
        out.push(k);
        for (const v of k.v) if (Math.abs(v[1] - c) < 1e-7) cut.push(v);
      }
    }
    if (!out.length) return [];
    const uniq = [];
    for (const v of cut) if (!uniq.some((u) => Math.abs(u[0] - v[0]) < 1e-9 && Math.abs(u[2] - v[2]) < 1e-9)) uniq.push(v);
    if (uniq.length >= 3) {
      const m = mul(uniq.reduce(add, [0, 0, 0]), 1 / uniq.length);
      uniq.sort((p, q) => Math.atan2(p[2] - m[2], p[0] - m[0]) - Math.atan2(q[2] - m[2], q[0] - m[0]));
      out.push(makePoly(uniq));
    }
    return orientConvex(out);
  }

  /**
   * Groove for one disk: the disk's slab (widened by the clearance) and its
   * circle swept straight up its own plane, so it can be lowered into place.
   * The lower arc is a circumscribed polygon so the groove always clears the
   * real disk. Nothing below the floor top `c` is removed.
   */
  function grooveSpec(disk, F, fab, up) {
    const n = F.ez;
    const g = { o: F.o, n, up, h: normalize(cross(up, n)), r: disk.radius + fab.clearance / 2, th: (fab.thickness + fab.clearance) / 2 };
    const S = diskShape(disk, fab.clearance / 2);
    if (S.kind === 'poly') {
      // the outline in groove coordinates (u across, v up), and its lower envelope
      const hu = [dot(F.ex, g.h), dot(F.ey, g.h)], hv = [dot(F.ex, up), dot(F.ey, up)];
      const uv = S.pts.map((p) => [p[0] * hu[0] + p[1] * hu[1], p[0] * hv[0] + p[1] * hv[1]]);
      g.env = lowerEnvelope(uv);
    }
    return g;
  }

  /**
   * Lower envelope of a polygon in (u, v): linear pieces { u0, u1, v0, v1 }
   * giving the lowest v for each u. Sweeping the polygon up gives exactly the
   * region above this envelope.
   */
  function lowerEnvelope(poly) {
    const us = poly.map((p) => p[0]).sort((a, b) => a - b);
    const xs = [];
    for (const u of us) if (!xs.length || u - xs[xs.length - 1] > 1e-7) xs.push(u);
    const segs = [];
    for (let k = 0; k + 1 < xs.length; k++) {
      const um = 0.5 * (xs[k] + xs[k + 1]);
      let best = null, bv = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const A = poly[i], B = poly[(i + 1) % poly.length];
        if (A[0] < um === B[0] < um) continue;
        const v = A[1] + ((um - A[0]) * (B[1] - A[1])) / (B[0] - A[0]);
        if (v < bv) (bv = v), (best = [A, B]);
      }
      if (!best) continue;
      const [A, B] = best;
      const at = (u) => A[1] + ((u - A[0]) * (B[1] - A[1])) / (B[0] - A[0]);
      segs.push({ u0: xs[k], u1: xs[k + 1], v0: at(xs[k]), v1: at(xs[k + 1]) });
    }
    return segs;
  }
  function envelopeAt(env, u) {
    for (const s of env) if (u >= s.u0 - 1e-9 && u <= s.u1 + 1e-9) return s.v0 + ((u - s.u0) * (s.v1 - s.v0)) / (s.u1 - s.u0 || 1);
    return Infinity;
  }

  /** Extrude a convex (u, v) polygon into a groove solid, keeping only y >= c. */
  function grooveSolid(g, q, c) {
    if (q.length < 3) return [];
    const P = (p, w) => add(add(g.o, mul(g.h, p[0])), add(mul(g.up, p[1]), mul(g.n, w)));
    const front = q.map((p) => P(p, g.th)), back = q.map((p) => P(p, -g.th));
    const polys = [makePoly(front), makePoly(back.slice().reverse())];
    for (let k = 0; k < q.length; k++) {
      const k1 = (k + 1) % q.length;
      polys.push(makePoly([front[k], back[k], back[k1], front[k1]]));
    }
    return clipConvexAbove(orientConvex(polys), c);
  }
  function clipBelow(q, vtop) {
    const out = [];
    for (let i = 0; i < q.length; i++) {
      const A = q[i], B = q[(i + 1) % q.length];
      const ina = A[1] <= vtop, inb = B[1] <= vtop;
      if (ina) out.push(A);
      if (ina !== inb) {
        const t = (vtop - A[1]) / (B[1] - A[1]);
        out.push([A[0] + t * (B[0] - A[0]), vtop]);
      }
    }
    return out;
  }

  /**
   * Groove solids for one disk: a list of convex solids. A polygon groove is
   * split wherever its lower envelope turns concave (between star points, say);
   * neighbouring pieces overlap by a hair so the boolean leaves no wall between them.
   */
  function grooveSolids(g, c) {
    if (!g.env) return [groovePolys(g, c)];
    const vtop = (8 - g.o[1] + g.th * Math.abs(g.n[1])) / g.up[1];
    const groups = [];
    for (const s of g.env) {
      const cur = groups[groups.length - 1];
      const last = cur && cur[cur.length - 1];
      const slope = (x) => (x.v1 - x.v0) / (x.u1 - x.u0 || 1);
      if (last && Math.abs(s.v0 - last.v1) < 1e-6 && slope(s) >= slope(last) - 1e-9) cur.push(s);
      else groups.push([s]);
    }
    const EPS = 0.01;
    const out = [];
    groups.forEach((grp, gi) => {
      const first = grp[0], last = grp[grp.length - 1];
      const chain = [[first.u0, first.v0]];
      for (const s of grp) chain.push([s.u1, s.v1]);
      const slope = (x) => (x.v1 - x.v0) / (x.u1 - x.u0 || 1);
      if (gi > 0) {
        const u = first.u0 - EPS;
        chain.unshift([u, Math.max(first.v0 - EPS * slope(first), envelopeAt(g.env, u))]);
      }
      if (gi < groups.length - 1) {
        const u = last.u1 + EPS;
        chain.push([u, Math.max(last.v1 + EPS * slope(last), envelopeAt(g.env, u))]);
      }
      const hi = Math.max(vtop, ...chain.map((p) => p[1])) + 1;
      const q = clipBelow(chain.concat([[chain[chain.length - 1][0], hi], [chain[0][0], hi]]), vtop);
      const solid = grooveSolid(g, q, c);
      if (solid.length) out.push(solid);
    });
    return out;
  }

  function groovePolys(g, c) {
    const NA = 32;
    const rc = g.r / Math.cos(Math.PI / (2 * NA));
    const vtop = (8 - g.o[1] + g.th * Math.abs(g.n[1])) / g.up[1]; // safely above the plate top
    let q = [];
    for (let k = 0; k <= NA; k++) {
      const a = Math.PI + (k * Math.PI) / NA;
      q.push([rc * Math.cos(a), rc * Math.sin(a)]);
    }
    if (vtop > 0) q.push([rc, vtop], [-rc, vtop]);
    else {
      // plate top below the disk's centre: keep the arc under v = vtop
      const out = [];
      for (let i = 0; i < q.length; i++) {
        const A = q[i], B = q[(i + 1) % q.length];
        const ina = A[1] <= vtop, inb = B[1] <= vtop;
        if (ina) out.push(A);
        if (ina !== inb) {
          const t = (vtop - A[1]) / (B[1] - A[1]);
          out.push([A[0] + t * (B[0] - A[0]), vtop]);
        }
      }
      q = out;
    }
    if (q.length < 3) return [];
    const P = (p, w) => add(add(g.o, mul(g.h, p[0])), add(mul(g.up, p[1]), mul(g.n, w)));
    const front = q.map((p) => P(p, g.th)), back = q.map((p) => P(p, -g.th));
    const polys = [makePoly(front), makePoly(back.slice().reverse())];
    for (let k = 0; k < q.length; k++) {
      const k1 = (k + 1) % q.length;
      polys.push(makePoly([front[k], back[k], back[k1], front[k1]]));
    }
    return clipConvexAbove(orientConvex(polys), c);
  }

  function buildBasePlate(base, seats, byId, frames, fab) {
    const Rp = base.diameter / 2, H = base.height, c = base.floor - base.height;
    let polys = cylinderPolys(Rp, -H, 0, Math.max(48, fab.segments));
    const grooves = [];
    for (const st of seats) {
      const g = grooveSpec(byId.get(st.id), frames.get(st.id), fabFor(byId.get(st.id), fab), st.up);
      grooves.push(g);
      for (const gp of grooveSolids(g, c)) if (gp.length) polys = csgSubtract(polys, gp);
    }
    // One watertight triangle soup serves both the preview and the STL export;
    // the outer wall gets smooth normals.
    const positions = baseTriangles({ polys });
    const normals = new Float32Array(positions.length);
    for (let t = 0; t < positions.length; t += 9) {
      const A = [positions[t], positions[t + 1], positions[t + 2]], B = [positions[t + 3], positions[t + 4], positions[t + 5]], C = [positions[t + 6], positions[t + 7], positions[t + 8]];
      const fn = normalize(cross(sub(B, A), sub(C, A)));
      const smooth = Math.abs(fn[1]) < 1e-3 && [A, B, C].every((v) => Math.abs(Math.hypot(v[0], v[2]) - Rp) < 1e-3);
      for (let k = 0; k < 3; k++) {
        const v = [A, B, C][k];
        const nn = smooth ? normalize([v[0], 0, v[2]]) : fn;
        normals.set(nn, t + 3 * k);
      }
    }
    return { polys, grooves, Rp, H, c, positions, normals };
  }

  /**
   * Watertight triangle soup of the base plate for export: weld vertices,
   * split edges at T-junctions left by the boolean, and fan each (convex)
   * face from its centre so every edge is shared by exactly two triangles.
   */
  function baseTriangles(plate) {
    const verts = [], index = new Map();
    const id = (v) => {
      const k = Math.round(v[0] * 1e4) + ',' + Math.round(v[1] * 1e4) + ',' + Math.round(v[2] * 1e4);
      let i = index.get(k);
      if (i === undefined) {
        i = verts.length;
        verts.push(v);
        index.set(k, i);
      }
      return i;
    };
    const faces = [];
    for (const q of plate.polys) {
      const ids = [];
      for (const v of q.v) {
        const i = id(v);
        if (ids[ids.length - 1] !== i) ids.push(i);
      }
      while (ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
      if (ids.length >= 3) faces.push(ids);
    }
    const order = verts.map((_, i) => i).sort((i, j) => verts[i][0] - verts[j][0]);
    const xs = order.map((i) => verts[i][0]);
    const lower = (x) => {
      let lo = 0, hi = xs.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (xs[m] < x) lo = m + 1;
        else hi = m;
      }
      return lo;
    };
    const tol = 2e-4;
    const out = [];
    for (const f of faces) {
      const ring = [];
      for (let k = 0; k < f.length; k++) {
        const ia = f[k], ib = f[(k + 1) % f.length];
        const A = verts[ia], B = verts[ib];
        ring.push(ia);
        const d = sub(B, A), L2 = dot(d, d);
        if (L2 < 1e-12) continue;
        const extra = [];
        for (let s = lower(Math.min(A[0], B[0]) - tol); s < xs.length && xs[s] <= Math.max(A[0], B[0]) + tol; s++) {
          const iv = order[s];
          if (iv === ia || iv === ib) continue;
          const V = verts[iv];
          if (V[1] < Math.min(A[1], B[1]) - tol || V[1] > Math.max(A[1], B[1]) + tol) continue;
          if (V[2] < Math.min(A[2], B[2]) - tol || V[2] > Math.max(A[2], B[2]) + tol) continue;
          const t = dot(sub(V, A), d) / L2;
          if (t <= 1e-9 || t >= 1 - 1e-9) continue;
          if (len(sub(V, add(A, mul(d, t)))) < tol) extra.push([t, iv]);
        }
        extra.sort((p, q) => p[0] - q[0]);
        for (const e of extra) ring.push(e[1]);
      }
      let m = [0, 0, 0];
      for (const i of ring) m = add(m, verts[i]);
      m = mul(m, 1 / ring.length);
      for (let k = 0; k < ring.length; k++) {
        const a = verts[ring[k]], b = verts[ring[(k + 1) % ring.length]];
        out.push(m[0], m[1], m[2], a[0], a[1], a[2], b[0], b[1], b[2]);
      }
    }
    return new Float32Array(out);
  }

  /** Exact inside test for the base plate (cylinder minus true grooves), for tests. */
  function pointInBase(plate, x) {
    if (Math.hypot(x[0], x[2]) > plate.Rp || x[1] > 0 || x[1] < -plate.H) return false;
    if (x[1] < plate.c) return true;
    for (const g of plate.grooves) {
      const d = sub(x, g.o);
      const u = dot(d, g.h), v = dot(d, g.up), w = dot(d, g.n);
      if (g.env) {
        if (Math.abs(w) <= g.th && v >= envelopeAt(g.env, u)) return false;
      } else if (Math.abs(w) <= g.th && Math.abs(u) <= g.r && v >= -Math.sqrt(g.r * g.r - u * u)) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- model
  /**
   * design = { disks:[{id,name,color,radius,position:[x,y,z],rotation:[deg,deg,deg]}],
   *            joints:{ "idA|idB": { flip:true } }, fab:{…} }
   * cache  = optional Map reused between calls (parts whose slots didn't change are kept).
   */
  function computeModel(design, cache) {
    const fab = Object.assign({}, DEFAULT_FAB, design.fab || {});
    const disks = design.disks || [];
    const overrides = design.joints || {};
    const frames = new Map();
    const byId = new Map();
    const shapes = new Map();
    for (const d of disks) {
      frames.set(d.id, diskFrame(d));
      byId.set(d.id, d);
      shapes.set(d.id, diskShape(d));
    }
    const joints = [];
    const issues = [];
    for (let i = 0; i < disks.length; i++) {
      for (let j = i + 1; j < disks.length; j++) {
        let A = disks[i], B = disks[j];
        if (B.id < A.id) [A, B] = [B, A];
        const r = computeJoint(A, B, frames.get(A.id), frames.get(B.id), fab, overrides[pairKey(A.id, B.id)], shapes.get(A.id), shapes.get(B.id));
        if (!r) continue;
        if (r.joint) joints.push(r.joint);
        if (r.issues) issues.push(...r.issues);
      }
    }
    const specsByDisk = new Map(disks.map((d) => [d.id, []]));
    // Slots must run clear past the outline, kerf growth included.
    const reach = (d) => (shapes.get(d.id).kind === 'poly' ? diskShape(d, Math.abs(fab.kerf || 0) / 2).R + 1 : 0);
    for (const j of joints) {
      const A = byId.get(j.a), B = byId.get(j.b);
      specsByDisk.get(j.a).push(slotSpec(j, A, frames.get(j.a), frames.get(j.b), fab, j.tA, j.tB, reach(A)));
      specsByDisk.get(j.b).push(slotSpec(j, B, frames.get(j.b), frames.get(j.a), fab, j.tB, j.tA, reach(B)));
    }
    // Disks that dip into the base plate get a groove; ones that would reach
    // its floor layer are cropped flat at the groove floor (crop specs go last).
    const base = normalizeBase(design.base);
    const seats = [];
    for (const d of disks) {
      const seat = baseSeat(d, frames.get(d.id), fabFor(d, fab), base);
      if (!seat) continue;
      if (seat.issue) {
        issues.push(seat.issue);
        continue;
      }
      seats.push(seat);
      if (seat.crop) specsByDisk.get(d.id).push(seat.crop);
    }
    const parts = new Map();
    for (const d of disks) {
      const specs = specsByDisk.get(d.id);
      const dfab = fabFor(d, fab);
      const sig = partSignature(d, specs, dfab);
      let part = cache ? cache.get(d.id) : null;
      if (!part || part.sig !== sig) {
        part = buildPart(d, specs, dfab);
        part.sig = sig;
        if (cache) cache.set(d.id, part);
      }
      parts.set(d.id, part);
      issues.push(...part.issues);
    }
    if (cache) for (const id of Array.from(cache.keys())) if (!byId.has(id) && id !== BASE_ID) cache.delete(id);

    const baseSig = [base.diameter, base.height, base.floor, fab.thickness, fab.clearance, fab.segments]
      .concat(seats.map((st) => [st.id, shapeKey(byId.get(st.id)), byId.get(st.id).radius, thicknessOf(byId.get(st.id), fab), frames.get(st.id).o, frames.get(st.id).ez, frames.get(st.id).ex].join()))
      .join('|');
    let plate = cache ? cache.get(BASE_ID) : null;
    if (!plate || plate.sig !== baseSig) {
      plate = buildBasePlate(base, seats, byId, frames, fab);
      plate.sig = baseSig;
      if (cache) cache.set(BASE_ID, plate);
    }

    // The base takes part in the build order: each seated disk slides down its
    // own plane into its groove (equivalently, the base moves up onto it).
    const asmDisks = disks.slice(), asmJoints = joints.slice();
    if (seats.length) {
      asmDisks.push({ id: BASE_ID, position: [0, -base.height / 2, 0], radius: 0 });
      for (const st of seats) asmJoints.push({ key: BASE_ID + '|' + st.id, a: BASE_ID, b: st.id, d: st.up, aPlus: true });
    }
    const assembly = analyzeAssembly(asmDisks, asmJoints);
    return { fab, frames, joints, parts, issues, assembly, base: Object.assign({ seats, plate, floorTop: base.floor - base.height }, base) };
  }

  /**
   * Inside test for the exact (unmeshed) solid of a disk, used by tests:
   * slab ∩ cylinder minus every slot prism (beveled or straight).
   */
  function pointInPart(part, fab, local) {
    const [x, y, z] = local;
    if (Math.abs(z) > part.h) return false;
    if (part.shape && part.shape.kind === 'poly' ? !inPolyShape(part.shape, x, y) : x * x + y * y > part.R * part.R) return false;
    const mode = part.mode;
    for (const s of part.specs) {
      const al = x * s.a[0] + y * s.a[1];
      const be = x * s.b[0] + y * s.b[1];
      const c0 = mode === 'straight' ? s.alpha0 : s.alpha0 + s.alphaSlope * z;
      const hw = mode === 'straight' ? s.hw + s.shift / 2 : s.hw;
      if (Math.abs(al - c0) <= hw && be >= s.beta0 && be <= s.beta1) return false;
    }
    return true;
  }

  return {
    TAU, DEG, COLORS, COLOR_BY_KEY, DEFAULT_FAB,
    vec: { add, sub, mul, dot, cross, len, normalize },
    diskFrame, localToWorld, pairKey,
    computeJoint, slotSpec, slotRect, computeOutline, alignIndex, triangulate,
    buildSolid, buildPart, analyzeAssembly, computeModel, pointInPart, loopArea,
    BASE_ID, DEFAULT_BASE, normalizeBase, baseTriangles, pointInBase, thicknessOf,
    SHAPES, DEFAULT_STAR, unitShape, unitHoles, diskShape, shapeKey, inShape, insideBy, rimPoint, rimRun,
    shapeIntervals, lowestOffset, offsetPolygon,
  };
});
