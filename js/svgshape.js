/*!
 * Light Space Modulator · Color Studio — custom disk shapes from SVG
 *
 * importSVG(text, fileName) turns an SVG drawing into a disk outline:
 *   - reads <path>, <polygon>, <polyline>, <rect>, <circle>, <ellipse>
 *     (curves and arcs are flattened, transforms are applied)
 *   - the largest closed outline is the shape; closed outlines inside it are
 *     holes cut out of the plate (like a laser cutter treats them); outlines
 *     outside it, islands inside holes, and text are ignored
 *   - if the drawing has the template's guide circle (id="lsm-guide"), that
 *     circle is the disk's diameter and its centre is the disk's centre;
 *     otherwise the shape is centred on its bounding box and scaled so its
 *     farthest point touches the disk's diameter
 * Result: { pts, holes, name, warnings } with pts at unit size, counter-
 * clockwise, y up; holes are clockwise loops in the same units. Path parsing and normalising are pure JS and also run in Node.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.LSM = root.LSM || {};
    root.LSM.svgShape = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GUIDE_ID = 'lsm-guide';
  const MAX_POINTS = 400;
  const NUM = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;

  // ---------------------------------------------------------------- transforms
  // SVG matrices [a, b, c, d, e, f]
  const ID = [1, 0, 0, 1, 0, 0];
  const mul = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
  const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];

  function parseTransform(str) {
    let m = ID;
    if (!str) return m;
    const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
    let t;
    while ((t = re.exec(str))) {
      const v = (t[2].match(NUM) || []).map(Number);
      let n = ID;
      if (t[1] === 'matrix' && v.length === 6) n = v;
      else if (t[1] === 'translate') n = [1, 0, 0, 1, v[0] || 0, v[1] || 0];
      else if (t[1] === 'scale') n = [v.length ? v[0] : 1, 0, 0, v.length > 1 ? v[1] : v.length ? v[0] : 1, 0, 0];
      else if (t[1] === 'rotate') {
        const a = ((v[0] || 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
        n = [c, s, -s, c, 0, 0];
        if (v.length >= 3) n = mul(mul([1, 0, 0, 1, v[1], v[2]], n), [1, 0, 0, 1, -v[1], -v[2]]);
      } else if (t[1] === 'skewX') n = [1, 0, Math.tan(((v[0] || 0) * Math.PI) / 180), 1, 0, 0];
      else if (t[1] === 'skewY') n = [1, Math.tan(((v[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
      m = mul(m, n);
    }
    return m;
  }

  // ---------------------------------------------------------------- path data
  function cubic(p0, p1, p2, p3, N) {
    const out = [];
    for (let k = 1; k <= N; k++) {
      const t = k / N, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
    }
    return out;
  }
  function quad(p0, p1, p2, N) {
    const out = [];
    for (let k = 1; k <= N; k++) {
      const t = k / N, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
    }
    return out;
  }
  /** Elliptical arc (SVG endpoint form) as points after the start point. */
  function arc(x1, y1, rx, ry, phiDeg, large, sweep, x2, y2) {
    if (x1 === x2 && y1 === y2) return [];
    rx = Math.abs(rx);
    ry = Math.abs(ry);
    if (!rx || !ry) return [[x2, y2]];
    const phi = (phiDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const xp = cp * dx + sp * dy, yp = -sp * dx + cp * dy;
    const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
    if (lam > 1) {
      const s = Math.sqrt(lam);
      rx *= s;
      ry *= s;
    }
    const den = rx * rx * yp * yp + ry * ry * xp * xp;
    let co = Math.sqrt(Math.max(0, (rx * rx * ry * ry - den) / den));
    if (large === sweep) co = -co;
    const cxp = (co * rx * yp) / ry, cyp = (-co * ry * xp) / rx;
    const cx = cp * cxp - sp * cyp + (x1 + x2) / 2, cy = sp * cxp + cp * cyp + (y1 + y2) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
    let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const N = Math.max(2, Math.ceil(Math.abs(dt) / (Math.PI / 36)));
    const out = [];
    for (let k = 1; k <= N; k++) {
      const t = t1 + (dt * k) / N, ex = rx * Math.cos(t), ey = ry * Math.sin(t);
      out.push([cp * ex - sp * ey + cx, sp * ex + cp * ey + cy]);
    }
    out[out.length - 1] = [x2, y2];
    return out;
  }

  /** Parse SVG path data into subpaths: [{ pts, closed }]. Curves become polylines. */
  function parsePath(d) {
    const s = String(d || '');
    const n = s.length;
    const numRe = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;
    let i = 0;
    const skip = () => {
      while (i < n && /[\s,]/.test(s[i])) i++;
    };
    const num = () => {
      skip();
      numRe.lastIndex = i;
      const m = numRe.exec(s);
      if (!m) return null;
      i = numRe.lastIndex;
      return +m[0];
    };
    const flag = () => {
      skip();
      const c = s[i];
      if (c === '0' || c === '1') {
        i++;
        return c === '1';
      }
      return null;
    };
    const subs = [];
    let cur = null, cmd = null;
    let x = 0, y = 0, sx = 0, sy = 0, lastC = null, lastQ = null;
    const start = (px, py) => {
      cur = { pts: [[px, py]], closed: false };
      subs.push(cur);
      sx = px;
      sy = py;
    };
    const push = (list) => {
      if (!cur) start(x, y);
      for (const p of list) cur.pts.push(p);
    };
    for (;;) {
      skip();
      if (i >= n) break;
      if (/[MmZzLlHhVvCcSsQqTtAa]/.test(s[i])) cmd = s[i++];
      else if (!cmd) throw new Error('The path data couldn’t be read');
      const rel = cmd !== cmd.toUpperCase();
      const C = cmd.toUpperCase();
      const ox = rel ? x : 0, oy = rel ? y : 0;
      if (C === 'Z') {
        if (cur) cur.closed = true;
        x = sx;
        y = sy;
        cur = null;
        lastC = lastQ = null;
        cmd = null;
        continue;
      }
      const need = (v) => {
        if (v === null) throw new Error('The path data couldn’t be read');
        return v;
      };
      const first = num();
      if (first === null) {
        // a command letter followed by nothing usable: stop here
        break;
      }
      if (C === 'M') {
        const px = first + ox, py = need(num()) + oy;
        start(px, py);
        x = px;
        y = py;
        cmd = rel ? 'l' : 'L'; // further coordinate pairs are line-tos
        lastC = lastQ = null;
      } else if (C === 'L') {
        const px = first + ox, py = need(num()) + oy;
        push([[px, py]]);
        x = px;
        y = py;
        lastC = lastQ = null;
      } else if (C === 'H') {
        x = first + ox;
        push([[x, y]]);
        lastC = lastQ = null;
      } else if (C === 'V') {
        y = first + oy;
        push([[x, y]]);
        lastC = lastQ = null;
      } else if (C === 'C' || C === 'S') {
        let c1, c2, p;
        if (C === 'C') {
          c1 = [first + ox, need(num()) + oy];
          c2 = [need(num()) + ox, need(num()) + oy];
        } else {
          c1 = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
          c2 = [first + ox, need(num()) + oy];
        }
        p = [need(num()) + ox, need(num()) + oy];
        push(cubic([x, y], c1, c2, p, 20));
        lastC = c2;
        lastQ = null;
        x = p[0];
        y = p[1];
      } else if (C === 'Q' || C === 'T') {
        let c1, p;
        if (C === 'Q') {
          c1 = [first + ox, need(num()) + oy];
          p = [need(num()) + ox, need(num()) + oy];
        } else {
          c1 = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y];
          p = [first + ox, need(num()) + oy];
        }
        push(quad([x, y], c1, p, 16));
        lastQ = c1;
        lastC = null;
        x = p[0];
        y = p[1];
      } else if (C === 'A') {
        const rx = first, ry = need(num()), rot = need(num()), la = need(flag()), sw = need(flag());
        const px = need(num()) + ox, py = need(num()) + oy;
        push(arc(x, y, rx, ry, rot, la, sw, px, py));
        x = px;
        y = py;
        lastC = lastQ = null;
      }
    }
    return subs;
  }

  // ---------------------------------------------------------------- polygons
  const area = (pts) => {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) a += pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1];
    return a / 2;
  };
  function segDist(p, a, b) {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (ex * ex + ey * ey || 1)));
    return Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ey);
  }
  /** Douglas–Peucker on an open polyline (iterative, so long outlines don't overflow the stack). */
  function rdp(pts, eps) {
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let idx = -1, dmax = eps;
      for (let i = a + 1; i < b; i++) {
        const d = segDist(pts[i], pts[a], pts[b]);
        if (d > dmax) (dmax = d), (idx = i);
      }
      if (idx >= 0) {
        keep[idx] = 1;
        stack.push([a, idx], [idx, b]);
      }
    }
    return pts.filter((_, i) => keep[i]);
  }
  function simplifyClosed(pts, eps) {
    let f = 0, fd = -1;
    for (let i = 1; i < pts.length; i++) {
      const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
      if (d > fd) (fd = d), (f = i);
    }
    const a = rdp(pts.slice(0, f + 1), eps), b = rdp(pts.slice(f).concat([pts[0]]), eps);
    return a.slice(0, -1).concat(b.slice(0, -1));
  }
  function selfIntersects(pts) {
    const n = pts.length;
    const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
    for (let i = 0; i < n; i++) {
      const P = pts[i], r = [pts[(i + 1) % n][0] - P[0], pts[(i + 1) % n][1] - P[1]];
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue; // neighbours through the closing edge
        const Q = pts[j], q = [pts[(j + 1) % n][0] - Q[0], pts[(j + 1) % n][1] - Q[1]];
        const den = cross(r, q);
        if (Math.abs(den) < 1e-14) continue;
        const qp = [Q[0] - P[0], Q[1] - P[1]];
        const t = cross(qp, q) / den, u = cross(qp, r) / den;
        if (t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9) return true;
      }
    }
    return false;
  }

  function inPoly(pts, x, y) {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  /** Do the outlines of two closed loops cross or touch? */
  function loopsCross(P, Q) {
    const cr = (a, b) => a[0] * b[1] - a[1] * b[0];
    for (let i = 0; i < P.length; i++) {
      const A = P[i], r = [P[(i + 1) % P.length][0] - A[0], P[(i + 1) % P.length][1] - A[1]];
      for (let j = 0; j < Q.length; j++) {
        const B = Q[j], q = [Q[(j + 1) % Q.length][0] - B[0], Q[(j + 1) % Q.length][1] - B[1]];
        const den = cr(r, q);
        if (Math.abs(den) < 1e-14) continue;
        const ba = [B[0] - A[0], B[1] - A[1]];
        const t = cr(ba, q) / den, u = cr(ba, r) / den;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return true;
      }
    }
    return false;
  }
  /** Is loop Q entirely inside loop P? */
  const contains = (P, Q) => Q.every((p) => inPoly(P, p[0], p[1])) && !loopsCross(P, Q);
  /** Smallest distance between the outlines of two loops (vertex to edge, both ways). */
  function loopGap(P, Q) {
    let g = Infinity;
    for (const [X, Y] of [[P, Q], [Q, P]]) {
      for (const p of X) for (let i = 0; i < Y.length; i++) g = Math.min(g, segDist(p, Y[i], Y[(i + 1) % Y.length]));
    }
    return g;
  }
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

  /** Thin out a closed loop at unit size: drop straight-line points, then dense curve points. */
  function tidy(pts) {
    pts = dedupe(pts, 1e-6);
    if (pts.length < 3) return pts;
    pts = simplifyClosed(pts, 1e-5);
    let eps = 0.0008;
    while (pts.length > MAX_POINTS && eps < 0.05) {
      pts = simplifyClosed(pts, eps);
      eps *= 1.6;
    }
    return pts;
  }
  const round5 = (pts) => pts.map((p) => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]);

  /**
   * Turn candidate loops (SVG coordinates, y down) into a unit outline.
   * guide = { c:[x, y], r } from the template, or null.
   * The largest loop is the outline. Loops inside it become holes, except
   * loops inside a hole (islands can't hold on to the plate).
   */
  function normalizeLoops(loops, guide) {
    const warnings = [];
    const candidates = loops.map((l) => dedupe(l)).filter((l) => l.length >= 3);
    const closedLoops = candidates.filter((l) => Math.abs(area(l)) > 0);
    if (!closedLoops.length) {
      if (candidates.some(selfIntersects)) throw new Error('The outline crosses itself. Use a single outline that doesn’t overlap itself');
      throw new Error('No closed shape found. Draw one filled outline (a path, polygon, rect, circle or ellipse)');
    }
    closedLoops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
    let pts = closedLoops[0];

    // sort the rest: inside the outline (hole candidates) or not (ignored)
    let outside = 0, islands = 0, overlapping = 0;
    const inner = [];
    for (const l of closedLoops.slice(1)) {
      if (contains(pts, l)) inner.push(l);
      else outside++;
    }
    // a loop inside another inner loop is an island in a hole (or a hole in an island)
    let holeLoops = [];
    for (const l of inner) {
      if (inner.some((o) => o !== l && Math.abs(area(o)) >= Math.abs(area(l)) && contains(o, l))) islands++;
      else holeLoops.push(l);
    }
    // holes that cross each other can't both be cut cleanly: keep the larger
    const kept = [];
    for (const l of holeLoops) {
      if (kept.some((k) => loopsCross(k, l))) overlapping++;
      else kept.push(l);
    }
    holeLoops = kept;

    // y up, centred on the guide circle (or the bounding box)
    const flip = (l) => l.map((p) => [p[0], -p[1]]);
    pts = flip(pts);
    holeLoops = holeLoops.map(flip);
    let cx, cy, scale;
    if (guide) {
      cx = guide.c[0];
      cy = -guide.c[1];
      scale = 1 / guide.r;
    } else {
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    }
    pts = pts.map((p) => [p[0] - cx, p[1] - cy]);
    const far = Math.max(...pts.map((p) => Math.hypot(p[0], p[1])));
    if (!(far > 0)) throw new Error('The shape has no size');
    if (!guide) scale = 1 / far;
    else if (far * scale > 1 + 1e-6) {
      warnings.push('The shape reached past the dashed circle, so it was scaled down to fit inside it');
      scale = 1 / far;
    }
    const toUnit = (l) => l.map((p) => [(p[0] - cx) * scale, (p[1] - cy) * scale]);
    pts = pts.map((p) => [p[0] * scale, p[1] * scale]);

    pts = tidy(pts);
    if (pts.length < 3) throw new Error('The shape is too thin to cut');
    if (area(pts) < 0) pts.reverse();
    if (area(pts) < 0.02) throw new Error('The shape is too thin to cut (it covers almost none of its circle)');
    if (selfIntersects(pts)) throw new Error('The outline crosses itself. Use a single outline that doesn’t overlap itself');
    pts = round5(pts);

    // holes: same clean-up, clockwise, and still clear of the outline and each other
    const holes = [];
    let tiny = 0, broken = 0, thin = 0;
    for (const raw of holeLoops) {
      let h = tidy(toUnit(raw));
      if (h.length < 3 || Math.abs(area(h)) < 2e-5) {
        tiny++;
        continue;
      }
      if (area(h) > 0) h.reverse();
      h = round5(h);
      if (selfIntersects(h) || !contains(pts, h) || holes.some((k) => loopsCross(k, h) || contains(k, h) || contains(h, k))) {
        broken++;
        continue;
      }
      if (loopGap(pts, h) < 0.015 || holes.some((k) => loopGap(k, h) < 0.015)) thin++;
      holes.push(h);
    }
    if (holes.length) warnings.push(`Cut ${plural(holes.length, 'hole', 'holes')} out of the shape`);
    if (thin) warnings.push(`${plural(thin, 'hole comes', 'holes come')} very close to an edge, so the material there is thin`);
    if (outside) warnings.push(`Ignored ${plural(outside, 'outline', 'outlines')} outside the main shape (extra pieces aren’t supported)`);
    if (islands) warnings.push(`Ignored ${plural(islands, 'outline', 'outlines')} inside a hole (islands would fall out)`);
    if (overlapping) warnings.push(`Ignored ${plural(overlapping, 'hole that crosses', 'holes that cross')} another hole`);
    if (tiny) warnings.push(`Ignored ${plural(tiny, 'hole', 'holes')} too small to cut`);
    if (broken) warnings.push(`Ignored ${plural(broken, 'hole', 'holes')} that crossed itself or the outline after simplifying`);
    return { pts, holes, warnings };
  }
  function dedupe(pts, tol) {
    tol = tol || 0;
    const out = [];
    for (const p of pts) {
      if (!isFinite(p[0]) || !isFinite(p[1])) continue;
      const q = out[out.length - 1];
      if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > tol) out.push(p);
    }
    while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= tol) out.pop();
    return out;
  }

  // ---------------------------------------------------------------- SVG documents
  const SKIP = new Set(['defs', 'clippath', 'mask', 'symbol', 'pattern', 'marker', 'text', 'style', 'script', 'title', 'desc', 'metadata', 'lineargradient', 'radialgradient', 'filter', 'foreignobject', 'image']);
  const attrNum = (el, name, fb) => {
    const v = parseFloat(el.getAttribute(name));
    return isFinite(v) ? v : fb;
  };
  const ellipsePts = (cx, cy, rx, ry) => {
    const out = [];
    for (let k = 0; k < 96; k++) out.push([cx + rx * Math.cos((k / 96) * 2 * Math.PI), cy + ry * Math.sin((k / 96) * 2 * Math.PI)]);
    return out;
  };
  const hidden = (el) => el.getAttribute('display') === 'none' || /display\s*:\s*none/.test(el.getAttribute('style') || '');

  /** Loops of one element in its own coordinates. */
  function elementLoops(el) {
    const tag = el.localName.toLowerCase();
    if (tag === 'path') return parsePath(el.getAttribute('d')).map((sp) => sp.pts);
    if (tag === 'polygon' || tag === 'polyline') {
      const v = (el.getAttribute('points') || '').match(NUM) || [];
      const pts = [];
      for (let k = 0; k + 1 < v.length; k += 2) pts.push([+v[k], +v[k + 1]]);
      return [pts];
    }
    if (tag === 'rect') {
      const x = attrNum(el, 'x', 0), y = attrNum(el, 'y', 0), w = attrNum(el, 'width', 0), h = attrNum(el, 'height', 0);
      if (!(w > 0 && h > 0)) return [];
      let rx = attrNum(el, 'rx', NaN), ry = attrNum(el, 'ry', NaN);
      if (!isFinite(rx)) rx = isFinite(ry) ? ry : 0;
      if (!isFinite(ry)) ry = rx;
      rx = Math.min(rx, w / 2);
      ry = Math.min(ry, h / 2);
      if (!(rx > 0 && ry > 0)) return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
      const d = `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
      return parsePath(d).map((sp) => sp.pts);
    }
    if (tag === 'circle') {
      const r = attrNum(el, 'r', 0);
      return r > 0 ? [ellipsePts(attrNum(el, 'cx', 0), attrNum(el, 'cy', 0), r, r)] : [];
    }
    if (tag === 'ellipse') {
      const rx = attrNum(el, 'rx', 0), ry = attrNum(el, 'ry', 0);
      return rx > 0 && ry > 0 ? [ellipsePts(attrNum(el, 'cx', 0), attrNum(el, 'cy', 0), rx, ry)] : [];
    }
    return [];
  }

  /** Walk an SVG DOM tree: { loops, guide }. */
  function collect(root) {
    const loops = [];
    let guide = null;
    const walk = (el, m, inGuide) => {
      const tag = el.localName ? el.localName.toLowerCase() : '';
      if (SKIP.has(tag) || hidden(el)) return;
      const M = mul(m, parseTransform(el.getAttribute('transform')));
      const g = inGuide || el.getAttribute('id') === GUIDE_ID;
      if (g) {
        // the template's dashed circle sets the size and centre
        if (tag === 'circle' && !guide) {
          const c = apply(M, [attrNum(el, 'cx', 0), attrNum(el, 'cy', 0)]);
          const r = attrNum(el, 'r', 0) * Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
          if (r > 0) guide = { c, r };
        }
      } else {
        for (const l of elementLoops(el)) loops.push(l.map((p) => apply(M, p)));
      }
      for (const ch of Array.from(el.children || [])) walk(ch, M, g);
    };
    walk(root, ID, false);
    return { loops, guide };
  }

  function importSVG(text, fileName) {
    if (typeof DOMParser === 'undefined') throw new Error('SVG import needs a browser');
    const doc = new DOMParser().parseFromString(String(text), 'image/svg+xml');
    const root = doc.documentElement;
    if (!root || root.localName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length) {
      throw new Error('That file isn’t a readable SVG');
    }
    const { loops, guide } = collect(root);
    const res = normalizeLoops(loops, guide);
    const name = String(fileName || 'custom').replace(/\.svg$/i, '').slice(0, 40) || 'custom';
    return { pts: res.pts, holes: res.holes, name, warnings: res.warnings, usedTemplate: !!guide };
  }

  /** Template: draw inside the dashed circle; the cross is the disk's centre. */
  function templateSVG() {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!--
  Light Space Modulator · Color Studio: custom disk shape template

  1. Delete the red example shape and draw your own, or edit it.
  2. Keep it inside the dashed circle. The circle is the disk's diameter
     (you set the actual size in the app), and the cross is the disk's centre.
  3. Use ONE closed outer outline. Curves are fine. Closed outlines inside it
     are cut out as holes. Extra pieces outside it, islands inside holes,
     and text are ignored. Fill or stroke doesn't matter.
  4. Leave the "lsm-guide" group in the file: it tells the app where the
     centre and the circle are. Without it the shape is centred and scaled
     to fit automatically.
  5. Save as SVG and load it with the Custom shape button.

  Up in this drawing is up on the disk when it stands upright (rotation 0, 0, 0).
-->
<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="200mm" viewBox="-100 -100 200 200">
  <g id="${GUIDE_ID}" fill="none" stroke="#a8a29e" stroke-width="0.5">
    <circle cx="0" cy="0" r="90" stroke-dasharray="3 2"/>
    <path d="M-6 0H6M0 -6V6"/>
    <text x="0" y="97" fill="#a8a29e" stroke="none" font-family="Helvetica, Arial, sans-serif" font-size="4" text-anchor="middle">Draw inside the dashed circle · the cross is the disk centre · one outline, inner outlines become holes</text>
  </g>
  <path id="shape" fill="#ff3b3b" fill-opacity="0.3" stroke="#ff3b3b" stroke-width="0.6"
        d="M0 -86 C30 -86 52 -62 60 -40 C70 -14 88 6 82 32 C76 60 46 80 14 84 C-14 88 -48 82 -68 58 C-88 34 -82 2 -70 -20 C-56 -46 -30 -86 0 -86 Z"/>
</svg>
`;
  }

  return { importSVG, templateSVG, parsePath, normalizeLoops, parseTransform, GUIDE_ID };
});
