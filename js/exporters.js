/*!
 * Light Space Modulator · Color Studio — exporters
 * SVG cut sheets (per colour), binary STL (assembled / flat parts), a tiny
 * ZIP writer and a plain-text build sheet. No DOM required.
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? require('./geometry.js') : root.LSM.geom);
  if (isNode) module.exports = api;
  else {
    root.LSM = root.LSM || {};
    root.LSM.exporters = api;
  }
})(typeof self !== 'undefined' ? self : this, function (G) {
  'use strict';

  const TAU = Math.PI * 2;
  const CUT = '#ff0000';
  const GUIDE = '#0050ff';
  const INK = '#000000';
  const INFO = '#9a9a9a';

  const num = (v) => {
    const r = Math.round(v * 1000) / 1000;
    return Object.is(r, -0) ? '0' : String(r);
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  // ---------------------------------------------------------------- SVG paths
  /** SVG path for one outline loop; local (x, y) maps to (ox + x, oy - y). Arcs stay true arcs. */
  function loopPath(loop, R, ox, oy, shape) {
    const P = (p) => `${num(ox + p[0])} ${num(oy - p[1])}`;
    const onCircle = (a) => [R * Math.cos(a), R * Math.sin(a)];
    const first = loop[0].type === 'arc' ? onCircle(loop[0].a0) : loop[0].type === 'rim' ? G.rimRun(shape, loop[0]).pts[0] : loop[0].p0;
    let d = 'M' + P(first);
    for (let i = 0; i < loop.length; i++) {
      const pc = loop[i];
      if (pc.type === 'seg') {
        d += ' L' + P(pc.p1);
      } else if (pc.type === 'rim') {
        // straight polygon edges: every corner, then the start of the next piece
        const run = G.rimRun(shape, pc).pts;
        for (let k = 1; k < run.length; k++) d += ' L' + P(run[k]);
        const next = loop[(i + 1) % loop.length];
        if (next !== loop[0] || loop.length > 1) d += ' L' + P(next.type === 'rim' ? G.rimRun(shape, next).pts[0] : next.p0);
      } else if (pc.a1 - pc.a0 >= TAU - 1e-9) {
        d += ` A${num(R)} ${num(R)} 0 0 0 ${P(onCircle(pc.a0 + Math.PI))}`;
        d += ` A${num(R)} ${num(R)} 0 0 0 ${P(onCircle(pc.a1))}`;
      } else {
        d += ` A${num(R)} ${num(R)} 0 ${pc.a1 - pc.a0 > Math.PI ? 1 : 0} 0 ${P(onCircle(pc.a1))}`;
      }
    }
    return d + ' Z';
  }

  /** Bottom-face slot edges (the other side of a beveled cut) as an open path. */
  function guidePath(outline, ox, oy) {
    let d = '';
    for (const loop of outline.loops) {
      for (const pc of loop) {
        if (pc.type !== 'seg') continue;
        d += `M${num(ox + pc.p0[0])} ${num(oy - pc.p0[1])} L${num(ox + pc.p1[0])} ${num(oy - pc.p1[1])} `;
      }
    }
    return d.trim();
  }

  function fmtLen(mm, units) {
    if (units === 'in') return (mm / 25.4).toFixed(Math.abs(mm) < 25.4 ? 3 : 2) + '"';
    return mm.toFixed(Math.abs(mm) < 10 ? 2 : 1) + ' mm';
  }

  /**
   * One part, drawn with its centre at (ox, oy).
   * opts: { fab, nameOf(id), labels, guides, preview, fill, stroke }
   * Returns { cut, guides, labels } SVG fragments.
   */
  function partGroup(part, disk, ox, oy, opts) {
    const R = part.R;
    const shape = part.shape || { kind: 'circle', R };
    const preview = !!opts.preview;
    const sw = preview ? Math.max(0.35, R / 160) : 0.1;
    let cut = '', guides = '', labels = '';
    const cutStroke = preview ? opts.stroke || '#1c1917' : opts.cutColor || CUT;
    const fill = preview ? opts.fill || 'none' : 'none';
    // one path per part: holes are its clockwise loops, so even-odd filling leaves them open
    if (part.top.loops.length) {
      const d = part.top.loops.map((loop) => loopPath(loop, R, ox, oy, part.shape)).join(' ');
      cut += `<path d="${d}" fill="${fill}"${fill !== 'none' ? ' fill-rule="evenodd"' : ''} stroke="${cutStroke}" stroke-width="${num(sw)}" stroke-linejoin="round"/>`;
    }
    if (opts.guides !== false && part.mode === 'angled' && part.specs.some((s) => s.bevel > 0.05)) {
      const d = guidePath(part.bottom, ox, oy);
      if (d) {
        guides += `<path d="${d}" fill="none" stroke="${preview ? '#2563eb' : opts.guideColor || GUIDE}" stroke-width="${num(sw)}" stroke-dasharray="${preview ? `${num(sw * 4)} ${num(sw * 3)}` : '1 0.8'}"/>`;
      }
    }
    if (opts.labels !== false) {
      const fs = Math.max(2.2, Math.min(5, R / 9));
      const ink = preview ? '#44403c' : INK;
      const text = (x, y, s, size, rot) =>
        opts.vectorText
          ? `<path d="${strokeText(s, ox + x, oy - y, size, rot)}" fill="none" stroke="${opts.inkColor || INK}" stroke-width="0.1" stroke-linecap="round" stroke-linejoin="round"/>`
          : `<text x="${num(ox + x)}" y="${num(oy - y)}" font-family="Helvetica, Arial, sans-serif" font-size="${num(size)}" fill="${ink}" text-anchor="middle" dominant-baseline="central"${rot ? ` transform="rotate(${num(rot)} ${num(ox + x)} ${num(oy - y)})"` : ''}>${esc(s)}</text>`;
      const fab = opts.fab;
      // Each slot is labelled with the disk that slides into it, written along
      // the slot axis starting just past the slot's inner end.
      const placedLabels = [];
      for (const s of part.specs) {
        if (s.kind === 'crop') {
          // flat bottom where the disk stands on the base's groove floor
          const bevel = s.bevel > 0.5 ? ` · bevel ${s.bevel.toFixed(1)}°` : '';
          const str = opts.shortLabels ? 'BASE' : `base floor${bevel}`;
          const size = fs * 0.7;
          const al = s.cut0 - size * 1.4;
          if (shape.kind === 'circle' ? Math.abs(al) < R - size * 2 : G.insideBy(shape, al * s.a[0], al * s.a[1], size * 2)) {
            let rot = (-Math.atan2(s.b[1], s.b[0]) * 180) / Math.PI;
            while (rot > 90) rot -= 180;
            while (rot <= -90) rot += 180;
            labels += text(al * s.a[0], al * s.a[1], str, size, rot);
            placedLabels.push({ x: al * s.a[0], y: al * s.a[1], dx: s.b[0] * str.length * 0.28 * size, dy: s.b[1] * str.length * 0.28 * size, pad: size });
          }
          continue;
        }
        const bevel = s.bevel > 0.5 ? ` · bevel ${s.bevel.toFixed(1)}°` : '';
        const str = opts.shortLabels ? opts.nameOf(s.partner) : `${opts.nameOf(s.partner)} ${s.angle.toFixed(1)}°${bevel}`;
        let size = fs * 0.7;
        const sgn = s.opensPlus ? -1 : 1; // direction from the slot end into the material
        const end = s.opensPlus ? s.beta0 : s.beta1;
        let placed = null;
        for (let tries = 0; tries < 3 && !placed; tries++, size *= 0.8) {
          const half = (str.length * 0.56 * size) / 2;
          const be = end + sgn * (size * 0.9 + half);
          const inside = (b) => {
            const x = s.alpha0 * s.a[0] + b * s.b[0], y = s.alpha0 * s.a[1] + b * s.b[1];
            return G.insideBy(shape, x, y, size);
          };
          if (inside(be - half) && inside(be + half)) placed = { be, size, half };
        }
        if (!placed) continue;
        const x = s.alpha0 * s.a[0] + placed.be * s.b[0];
        const y = s.alpha0 * s.a[1] + placed.be * s.b[1];
        let rot = (-Math.atan2(s.b[1], s.b[0]) * 180) / Math.PI;
        while (rot > 90) rot -= 180;
        while (rot <= -90) rot += 180;
        labels += text(x, y, str, placed.size, rot);
        placedLabels.push({ x, y, dx: s.b[0] * placed.half, dy: s.b[1] * placed.half, pad: placed.size });
      }
      // Disk name somewhere solid, clear of slots and slot labels.
      const nameSize = Math.max(2.5, Math.min(8, R / 5));
      const clearOfLabels = (x, y, pad) =>
        placedLabels.every((l) => {
          const vx = x - (l.x - l.dx), vy = y - (l.y - l.dy), wx = 2 * l.dx, wy = 2 * l.dy;
          const t = Math.max(0, Math.min(1, (vx * wx + vy * wy) / (wx * wx + wy * wy || 1)));
          return Math.hypot(vx - t * wx, vy - t * wy) > pad + l.pad;
        });
      const solid = (x, y, pad) => {
        for (const [dx, dy] of [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]]) {
          if (!G.pointInPart(part, fab, [x + dx, y + dy, 0])) return false;
        }
        return G.insideBy(shape, x, y, pad) && clearOfLabels(x, y, pad * 1.4);
      };
      const cands = [[0, 0]];
      for (const f of [0.45, 0.6, 0.3]) for (let k = 0; k < 8; k++) cands.push([R * f * Math.cos((k * Math.PI) / 4 + Math.PI / 2), R * f * Math.sin((k * Math.PI) / 4 + Math.PI / 2)]);
      const spot = cands.find(([x, y]) => solid(x, y, nameSize * 1.2)) || cands.find(([x, y]) => solid(x, y, nameSize * 0.6)) || [0, 0];
      labels += text(spot[0], spot[1] + nameSize * 0.35, disk.name, nameSize);
      if (part.mode === 'angled' && part.specs.some((s) => s.bevel > 0.5)) {
        labels += text(spot[0], spot[1] - nameSize * 0.75, opts.shortLabels ? 'TOP' : 'TOP FACE', nameSize * 0.42);
      }
    }
    return { cut, guides, labels };
  }

  // ---------------------------------------------------------------- layout
  /** Shelf-pack circles (diameter + kerf gap) onto sheets. */
  function packSheets(items, sheetW, sheetH, margin, gap) {
    const sheets = [];
    let sheet = null, x = 0, y = 0, rowH = 0;
    const fresh = () => {
      sheet = { w: sheetW, h: sheetH, items: [], oversize: false };
      sheets.push(sheet);
      x = margin;
      y = margin;
      rowH = 0;
    };
    const sorted = items.slice().sort((a, b) => b.size - a.size);
    for (const it of sorted) {
      if (it.size > sheetW - 2 * margin || it.size > sheetH - 2 * margin) {
        sheets.push({ w: Math.max(sheetW, it.size + 2 * margin), h: Math.max(sheetH, it.size + 2 * margin), items: [{ id: it.id, x: margin, y: margin }], oversize: true });
        continue;
      }
      if (!sheet || sheet.oversize) fresh();
      if (x + it.size > sheetW - margin + 1e-9) {
        x = margin;
        y += rowH + gap;
        rowH = 0;
      }
      if (y + it.size > sheetH - margin + 1e-9) fresh();
      sheet.items.push({ id: it.id, x, y });
      x += it.size + gap;
      rowH = Math.max(rowH, it.size);
    }
    return sheets;
  }

  const SVG_HEAD = (w, h, title) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${num(w)}mm" height="${num(h)}mm" viewBox="0 0 ${num(w)} ${num(h)}">\n` +
    `<title>${esc(title)}</title>\n`;

  function layer(label, content) {
    return content ? `<g inkscape:groupmode="layer" inkscape:label="${esc(label)}" id="${esc(label.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}">\n${content}\n</g>\n` : '';
  }

  /**
   * Lay every part out on sheets, grouped by colour.
   * opts: { sheetW, sheetH, margin, gap, labels, guides, units }
   * Returns { overview, files:[{name, svg, color, index, count, oversize}], warnings }
   */
  function buildCutSheets(model, design, opts) {
    const o = Object.assign({ sheetW: 215.9, sheetH: 279.4, margin: 6, gap: 4, labels: true, guides: true, units: 'mm' }, opts || {});
    const byId = new Map(design.disks.map((d) => [d.id, d]));
    const nameOf = (id) => (id === G.BASE_ID ? 'Base' : (byId.get(id) || { name: '?' }).name);
    const groupOpts = { fab: model.fab, nameOf, labels: o.labels, guides: o.guides };
    const files = [];
    const warnings = [];
    const colorBlocks = [];
    for (const c of G.COLORS) {
      const disks = design.disks.filter((d) => d.color === c.key);
      if (!disks.length) continue;
      const sheets = packSheets(disks.map((d) => ({ id: d.id, size: 2 * d.radius })), o.sheetW, o.sheetH, o.margin, o.gap);
      sheets.forEach((sh, si) => {
        let cut = '', guides = '', labels = '';
        for (const it of sh.items) {
          const disk = byId.get(it.id), part = model.parts.get(it.id);
          const cx = it.x + disk.radius, cy = it.y + disk.radius;
          const g = partGroup(part, disk, cx, cy, groupOpts);
          cut += g.cut + '\n';
          if (g.guides) guides += g.guides + '\n';
          if (g.labels) labels += g.labels + '\n';
        }
        if (sh.oversize) warnings.push(`${c.label}: ${sh.items.map((it) => nameOf(it.id)).join(', ')} is larger than the ${fmtLen(o.sheetW, o.units)} × ${fmtLen(o.sheetH, o.units)} sheet`);
        const title = `${c.label} sheet ${si + 1} of ${sheets.length}`;
        const svg = SVG_HEAD(sh.w, sh.h, title) + layer('Cut', cut.trim()) + layer('Bevel guides', guides.trim()) + layer('Labels', labels.trim()) + '</svg>\n';
        files.push({ name: `cut-${c.key}-${si + 1}.svg`, svg, color: c.key, index: si, count: sh.items.length, oversize: sh.oversize, sheet: sh, cut, guides, labels });
      });
      colorBlocks.push({ color: c, sheets: files.filter((f) => f.color === c.key) });
    }

    // Overview: colour blocks flow left to right and wrap, so the page stays roughly landscape.
    const gapX = 20, headH = 14, gapY = 16, pad = 10;
    const blockW = (b) => b.sheets.reduce((w, f) => w + f.sheet.w, 0) + gapX * (b.sheets.length - 1);
    const maxRow = Math.max(3 * o.sheetW + 2 * gapX, ...colorBlocks.map(blockW));
    let W = 0, x = pad, y = pad, rowH = 0, body = '';
    for (const block of colorBlocks) {
      const bw = blockW(block);
      if (x > pad && x - pad + bw > maxRow) {
        x = pad;
        y += rowH + gapY;
        rowH = 0;
      }
      const tLabel = model.fab.perColor ? ` · ${fmtLen(G.thicknessOf({ color: block.color.key }, model.fab), o.units)}` : '';
      let content = `<text x="${num(x)}" y="${num(y + 8)}" font-family="Helvetica, Arial, sans-serif" font-size="7" fill="${INFO}">${esc(block.color.label)}${tLabel} · ${block.sheets.length} sheet${block.sheets.length > 1 ? 's' : ''}</text>\n`;
      let sx = x, bh = 0;
      for (const f of block.sheets) {
        const sh = f.sheet;
        content += `<rect x="${num(sx)}" y="${num(y + headH)}" width="${num(sh.w)}" height="${num(sh.h)}" fill="none" stroke="${INFO}" stroke-width="0.3" stroke-dasharray="3 2"/>\n`;
        content += `<g transform="translate(${num(sx)} ${num(y + headH)})">${f.cut}${f.guides}${f.labels}</g>\n`;
        sx += sh.w + gapX;
        bh = Math.max(bh, headH + sh.h);
      }
      body += layer(block.color.label, content);
      x += bw + gapX;
      W = Math.max(W, x - gapX + pad);
      rowH = Math.max(rowH, bh);
    }
    const H = y + rowH + pad;
    const overview = SVG_HEAD(Math.max(W, 50), Math.max(H, 30), 'Light Space Modulator · Color Studio: all parts') + body + '</svg>\n';
    return { overview, files, warnings };
  }

  /** Stand-alone SVG of one part (used for the inspector preview and single-part export). */
  function partSVG(part, disk, model, design, opts) {
    const o = Object.assign({ preview: false, labels: true, guides: true }, opts || {});
    const byId = new Map(design.disks.map((d) => [d.id, d]));
    const nameOf = (id) => (id === G.BASE_ID ? 'Base' : (byId.get(id) || { name: '?' }).name);
    const m = o.preview ? Math.max(4, part.R * 0.06) : 4;
    const size = 2 * part.R + 2 * m;
    const g = partGroup(part, disk, m + part.R, m + part.R, Object.assign({ fab: model.fab, nameOf }, o));
    if (o.preview) {
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${num(size)} ${num(size)}" class="w-full h-auto">${g.cut}${g.guides}${g.labels}</svg>`;
    }
    return SVG_HEAD(size, size, `${disk.name} (${G.COLOR_BY_KEY[disk.color].label})`) + layer('Cut', g.cut) + layer('Bevel guides', g.guides) + layer('Labels', g.labels) + '</svg>\n';
  }

  // ---------------------------------------------------------------- STL
  /** Binary STL from triangle soups. chunks: [{ positions, map(x,y,z) -> [x,y,z] }] */
  function stlBinary(chunks, header) {
    let count = 0;
    for (const c of chunks) count += c.positions.length / 9;
    const buf = new ArrayBuffer(84 + 50 * count);
    const dv = new DataView(buf);
    const head = (header || 'Light Space Modulator Color Studio').slice(0, 79);
    for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i) & 0x7f);
    dv.setUint32(80, count, true);
    let off = 84;
    for (const c of chunks) {
      const P = c.positions;
      for (let t = 0; t < P.length; t += 9) {
        const a = c.map(P[t], P[t + 1], P[t + 2]);
        const b = c.map(P[t + 3], P[t + 4], P[t + 5]);
        const d = c.map(P[t + 6], P[t + 7], P[t + 8]);
        const n = G.vec.normalize(G.vec.cross(G.vec.sub(b, a), G.vec.sub(d, a)));
        for (const v of [n, a, b, d]) {
          dv.setFloat32(off, v[0], true);
          dv.setFloat32(off + 4, v[1], true);
          dv.setFloat32(off + 8, v[2], true);
          off += 12;
        }
        dv.setUint16(off, 0, true);
        off += 2;
      }
    }
    return buf;
  }

  // World is Y-up; STL consumers (slicers, CAD) expect Z-up: (x, y, z) -> (x, -z, y).
  const yUpToZUp = (p) => [p[0], -p[2], p[1]];

  function assembledSTL(model, design, ids, withBase) {
    const chunks = [];
    for (const d of design.disks) {
      if (ids && !ids.includes(d.id)) continue;
      const F = model.frames.get(d.id);
      const part = model.parts.get(d.id);
      chunks.push({ positions: part.mesh.positions, map: (x, y, z) => yUpToZUp(G.localToWorld(F, x, y, z)) });
    }
    if (withBase !== false && model.base) chunks.push({ positions: model.base.plate.positions, map: (x, y, z) => yUpToZUp([x, y, z]) });
    return stlBinary(chunks, 'LSM Color Studio - assembled, mm, Z up');
  }

  /** The base plate on its own, bottom face on z = 0, ready to print. */
  function baseSTL(model) {
    const H = model.base.height;
    return stlBinary([{ positions: model.base.plate.positions, map: (x, y, z) => [x, -z, y + H] }], 'LSM Color Studio - base plate, mm, Z up');
  }

  /** All parts lying flat (top face up) on a grid, ready for a print bed or CAM. */
  function flatPartsSTL(model, design, ids, gap) {
    const g = gap == null ? 6 : gap;
    const list = design.disks.filter((d) => !ids || ids.includes(d.id)).slice().sort((a, b) => b.radius - a.radius);
    const cols = Math.max(1, Math.ceil(Math.sqrt(list.length)));
    const chunks = [];
    let x = 0, y = 0, rowH = 0, col = 0;
    for (const d of list) {
      const part = model.parts.get(d.id);
      const cx = x + d.radius, cy = y + d.radius, h = part.h;
      chunks.push({ positions: part.mesh.positions, map: (px, py, pz) => [cx + px, cy + py, pz + h] });
      x += 2 * d.radius + g;
      rowH = Math.max(rowH, 2 * d.radius);
      if (++col >= cols) {
        col = 0;
        x = 0;
        y += rowH + g;
        rowH = 0;
      }
    }
    return stlBinary(chunks, 'LSM Color Studio - flat parts, mm');
  }

  // ---------------------------------------------------------------- ZIP (stored)
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  /** files: [{ name, data: string | Uint8Array | ArrayBuffer }] -> Uint8Array (.zip, no compression) */
  function zip(files, date) {
    const enc = new TextEncoder();
    const now = date || new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const entries = files.map((f) => {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data instanceof ArrayBuffer ? new Uint8Array(f.data) : f.data;
      return { name, data, crc: crc32(data) };
    });
    let size = 22;
    for (const e of entries) size += 30 + e.name.length + e.data.length + 46 + e.name.length;
    const out = new Uint8Array(size);
    const dv = new DataView(out.buffer);
    let off = 0;
    const offsets = [];
    for (const e of entries) {
      offsets.push(off);
      dv.setUint32(off, 0x04034b50, true);
      dv.setUint16(off + 4, 20, true);
      dv.setUint16(off + 6, 0x0800, true); // UTF-8 names
      dv.setUint16(off + 8, 0, true);
      dv.setUint16(off + 10, dosTime, true);
      dv.setUint16(off + 12, dosDate, true);
      dv.setUint32(off + 14, e.crc, true);
      dv.setUint32(off + 18, e.data.length, true);
      dv.setUint32(off + 22, e.data.length, true);
      dv.setUint16(off + 26, e.name.length, true);
      dv.setUint16(off + 28, 0, true);
      out.set(e.name, off + 30);
      out.set(e.data, off + 30 + e.name.length);
      off += 30 + e.name.length + e.data.length;
    }
    const cdStart = off;
    entries.forEach((e, i) => {
      dv.setUint32(off, 0x02014b50, true);
      dv.setUint16(off + 4, 20, true);
      dv.setUint16(off + 6, 20, true);
      dv.setUint16(off + 8, 0x0800, true);
      dv.setUint16(off + 10, 0, true);
      dv.setUint16(off + 12, dosTime, true);
      dv.setUint16(off + 14, dosDate, true);
      dv.setUint32(off + 16, e.crc, true);
      dv.setUint32(off + 20, e.data.length, true);
      dv.setUint32(off + 24, e.data.length, true);
      dv.setUint16(off + 28, e.name.length, true);
      dv.setUint32(off + 42, offsets[i], true);
      out.set(e.name, off + 46);
      off += 46 + e.name.length;
    });
    dv.setUint32(off, 0x06054b50, true);
    dv.setUint16(off + 8, entries.length, true);
    dv.setUint16(off + 10, entries.length, true);
    dv.setUint32(off + 12, off - cdStart, true);
    dv.setUint32(off + 16, cdStart, true);
    return out;
  }

  // ---------------------------------------------------------------- build sheet
  function describeDir(v) {
    if (!v) return '';
    const axes = [
      [[0, 1, 0], 'up'], [[0, -1, 0], 'down'],
      [[1, 0, 0], 'toward +X'], [[-1, 0, 0], 'toward −X'],
      [[0, 0, 1], 'toward +Z (front)'], [[0, 0, -1], 'toward −Z (back)'],
    ];
    let best = axes[0], bd = -2;
    for (const a of axes) {
      const d = G.vec.dot(v, a[0]);
      if (d > bd) (bd = d), (best = a);
    }
    const off = (Math.acos(Math.min(1, bd)) * 180) / Math.PI;
    return off < 1 ? best[1] : `${best[1]}, ${off.toFixed(0)}° off`;
  }

  function buildReport(model, design, opts) {
    const o = Object.assign({ units: 'mm' }, opts || {});
    const L = (mm) => fmtLen(mm, o.units);
    const byId = new Map(design.disks.map((d) => [d.id, d]));
    const name = (id) => (id === G.BASE_ID ? 'Base' : (byId.get(id) || { name: '?' }).name);
    const fab = model.fab;
    const lines = [];
    lines.push('LIGHT SPACE MODULATOR · COLOR STUDIO: BUILD SHEET');
    lines.push(`Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
    lines.push('');
    lines.push(`${thicknessLine(fab, design, L)} · fit clearance ${L(fab.clearance)} · extra slot depth ${L(fab.depthAllowance)}`);
    lines.push(`Slot cut: ${fab.slotMode === 'angled' ? 'ANGLED. Slot walls lean to match the crossing disk (see bevel per joint)' : 'STRAIGHT. Perpendicular cuts, widened so beveled crossings still slide together'}`);
    lines.push('');
    lines.push(`PARTS (${design.disks.length})`);
    for (const c of G.COLORS) {
      for (const d of design.disks.filter((x) => x.color === c.key)) {
        const p = d.position.map((v) => Math.round(v)).join(', ');
        const r = d.rotation.map((v) => Math.round(v * 10) / 10).join(', ');
        const shape = G.unitShape(d) ? d.shape : 'circle';
        const outline = shape === 'custom' ? ` · outline "${d.custom.name}"` : '';
        lines.push(`  ${d.name.padEnd(6)} ${c.label.padEnd(8)} ${shape.padEnd(9)} Ø ${L(2 * d.radius).padEnd(10)}${fab.perColor ? ` t ${L(G.thicknessOf(d, fab)).padEnd(9)}` : ''} centre (${p}) mm · rotation (${r})°${outline}`);
      }
    }
    lines.push('');
    lines.push(`JOINTS (${model.joints.length})`);
    for (const j of model.joints) {
      lines.push(
        `  ${(name(j.a) + ' × ' + name(j.b)).padEnd(14)} ${j.angle.toFixed(1).padStart(5)}°  bevel ${j.bevel.toFixed(1).padStart(4)}°  overlap ${L(j.overlap)}  ` +
          `slot ${name(j.a)} ${L(j.slotLenA)} / ${name(j.b)} ${L(j.slotLenB)}  ` +
          (fab.slotMode === 'straight'
            ? `straight width ${name(j.a)} ${L(j.widthStraightA)} / ${name(j.b)} ${L(j.widthStraightB)}`
            : `width on face ${name(j.a)} ${L(j.widthFaceA)} / ${name(j.b)} ${L(j.widthFaceB)}`)
      );
    }
    const B = model.base;
    if (B && B.seats.length) {
      lines.push('');
      lines.push(`BASE PLATE (3D print): Ø ${L(B.diameter)} × ${L(B.height)}, grooves ${L(B.height - B.floor)} deep over a ${L(B.floor)} floor`);
      for (const st of B.seats) {
        lines.push(`  ${name(st.id).padEnd(6)} sits ${L(Math.min(st.depth, B.height - B.floor))} deep` + (st.crop ? `, cropped flat ${L(st.cropDepth)} up from its rim (flat edge ${L(st.flat)}${st.crop.bevel > 0.5 ? `, bevel ${st.crop.bevel.toFixed(1)}°` : ''})` : '') + `; lower it straight down its own plane`);
      }
    }
    lines.push('');
    const A = model.assembly;
    lines.push('ASSEMBLY ORDER' + (A.ok ? '' : ' (INCOMPLETE: see blocked parts)'));
    A.steps.forEach((s, i) => {
      const how = !s.via.length ? (i === 0 ? 'start here' : 'start a new group') : `slide onto ${s.via.map(name).join(' + ')} moving ${describeDir(s.dir)}`;
      lines.push(`  ${String(i + 1).padStart(2)}. ${name(s.id).padEnd(6)} ${how}`);
    });
    for (const b of A.blocked) {
      lines.push(`  ✗  ${name(b.id)} must slide in different directions into ${b.partners.map(name).join(' and ')}. Flip a joint, move it, or split the disk`);
    }
    if (model.issues.length) {
      lines.push('');
      lines.push('CHECKS');
      for (const is of model.issues) lines.push(`  ${is.level === 'error' ? '✗' : '!'} ${is.disks.map(name).join(' & ')} ${is.text}`);
    }
    lines.push('');
    lines.push('NOTES');
    lines.push('  • Red lines (#ff0000) are cuts. Dashed blue lines show where the slot exits the bottom face; on an');
    lines.push('    angled slot, file or cut the slot wall from the red line on top to the blue line underneath.');
    lines.push('    Cut with the "TOP FACE" label facing up.');
    lines.push('  • Text is for engraving or reference. Slot labels name the disk that slides into that slot.');
    lines.push('  • A laser cuts straight through. For laser-only builds, switch the slot cut to "Straight".');
    lines.push('  • "base floor" marks the flat edge that stands on the floor of a base-plate groove.');
    return lines.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- stroke font
  // Single-stroke capitals on a 4 × 6 grid, so labels can be scored by a laser
  // (the Glowforge app ignores <text>; it needs vector paths).
  const O_RING = [[1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0]];
  const P_BOWL = [[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]];
  const FONT = {
    A: [[[0, 0], [0, 4], [2, 6], [4, 4], [4, 0]], [[0, 3], [4, 3]]],
    B: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]], [[3, 3], [4, 2], [4, 1], [3, 0], [0, 0]]],
    C: [[[4, 1], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5]]],
    D: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 1], [3, 0], [0, 0]]],
    E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
    F: [[[0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
    G: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 3], [2, 3]]],
    H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
    I: [[[1, 0], [3, 0]], [[2, 0], [2, 6]], [[1, 6], [3, 6]]],
    J: [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 6]]],
    K: [[[0, 0], [0, 6]], [[4, 6], [0, 2]], [[1, 3], [4, 0]]],
    L: [[[0, 6], [0, 0], [4, 0]]],
    M: [[[0, 0], [0, 6], [2, 3], [4, 6], [4, 0]]],
    N: [[[0, 0], [0, 6], [4, 0], [4, 6]]],
    O: [O_RING],
    P: [P_BOWL],
    Q: [O_RING, [[2, 2], [4, 0]]],
    R: [P_BOWL, [[2, 3], [4, 0]]],
    S: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 4], [1, 3], [3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]]],
    T: [[[0, 6], [4, 6]], [[2, 6], [2, 0]]],
    U: [[[0, 6], [0, 1], [1, 0], [3, 0], [4, 1], [4, 6]]],
    V: [[[0, 6], [2, 0], [4, 6]]],
    W: [[[0, 6], [1, 0], [2, 3], [3, 0], [4, 6]]],
    X: [[[0, 0], [4, 6]], [[0, 6], [4, 0]]],
    Y: [[[0, 6], [2, 3], [4, 6]], [[2, 3], [2, 0]]],
    Z: [[[0, 6], [4, 6], [0, 0], [4, 0]]],
    0: [O_RING, [[0, 1], [4, 5]]],
    1: [[[1, 5], [2, 6], [2, 0]], [[1, 0], [3, 0]]],
    2: [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [0, 0], [4, 0]]],
    3: [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]], [[1, 3], [3, 3]]],
    4: [[[3, 0], [3, 6], [0, 2], [4, 2]]],
    5: [[[4, 6], [0, 6], [0, 3], [3, 3], [4, 2], [4, 1], [3, 0], [0, 0]]],
    6: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]]],
    7: [[[0, 6], [4, 6], [1, 0]]],
    8: [[[1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3]]],
    9: [[[4, 3], [1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0], [0, 1]]],
    '.': [[[2, 0], [2, 0.5]]],
    '-': [[[1, 3], [3, 3]]],
    '+': [[[2, 1], [2, 5]], [[0, 3], [4, 3]]],
    '/': [[[0, 0], [4, 6]]],
    '"': [[[1, 6], [1, 4.5]], [[3, 6], [3, 4.5]]],
    '°': [[[1, 6], [2, 6], [2, 5], [1, 5], [1, 6]]],
    '·': [[[2, 3], [2, 3.5]]],
    '×': [[[1, 2], [3, 4]], [[1, 4], [3, 2]]],
  };
  /**
   * Path data for `str` centred on screen point (cx, cy), cap height ≈ 0.7·size,
   * rotated `rot` degrees (SVG convention: clockwise on screen).
   */
  function strokeText(str, cx, cy, size, rot) {
    const u = (0.7 * size) / 6, adv = 5 * u;
    const chars = String(str).toUpperCase().split('');
    const W = chars.length * adv - u;
    const a = ((rot || 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    let d = '';
    chars.forEach((ch, i) => {
      for (const line of FONT[ch] || []) {
        line.forEach((pt, k) => {
          const dx = i * adv + pt[0] * u - W / 2, dy = -(pt[1] * u - 3 * u);
          d += (k ? 'L' : 'M') + num(cx + dx * ca - dy * sa) + ' ' + num(cy + dx * sa + dy * ca) + ' ';
        });
      }
    });
    return d.trim();
  }

  // ---------------------------------------------------------------- Glowforge
  const IN = 25.4;
  const GF_COLORS = { cut: '#FF0000', score: '#0000FF', ignore: '#00A000' };

  /**
   * Pack circles onto sheets: largest first, each at the left-most spot where
   * it touches the walls or already-placed circles (much tighter than rows).
   * A circle too big for the margins is allowed to touch the edge ("tight");
   * one bigger than the sheet gets its own oversize sheet.
   */
  function packCircles(items, W, H, margin, gap) {
    const sheets = [];
    const fits = (sh, x, y, r, m) =>
      x - r >= m - 1e-6 && y - r >= m - 1e-6 && x + r <= W - m + 1e-6 && y + r <= H - m + 1e-6 &&
      sh.items.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + gap - 1e-6);
    const spot = (sh, r, m) => {
      const c = [[m + r, m + r], [m + r, H - m - r], [W - m - r, m + r]];
      const walls = [[0, m + r], [0, W - m - r], [1, m + r], [1, H - m - r]];
      for (const p of sh.items) {
        const R1 = p.r + r + gap;
        for (const [axis, v] of walls) {
          const d = v - (axis ? p.y : p.x);
          if (Math.abs(d) > R1) continue;
          const o = Math.sqrt(R1 * R1 - d * d);
          if (axis) c.push([p.x + o, v], [p.x - o, v]);
          else c.push([v, p.y + o], [v, p.y - o]);
        }
        for (const q of sh.items) {
          if (q === p) continue;
          const R2 = q.r + r + gap, dx = q.x - p.x, dy = q.y - p.y, D = Math.hypot(dx, dy);
          if (D < 1e-9 || D > R1 + R2 || D < Math.abs(R1 - R2)) continue;
          const t = (R1 * R1 - R2 * R2 + D * D) / (2 * D), h = Math.sqrt(Math.max(0, R1 * R1 - t * t));
          const mx = p.x + (dx * t) / D, my = p.y + (dy * t) / D;
          c.push([mx - (dy * h) / D, my + (dx * h) / D], [mx + (dy * h) / D, my - (dx * h) / D]);
        }
      }
      let best = null;
      for (const [x, y] of c) {
        if (!fits(sh, x, y, r, m)) continue;
        if (!best || x + r < best[0] + r - 1e-6 || (Math.abs(x - best[0]) < 1e-6 && y < best[1])) best = [x, y];
      }
      return best;
    };
    for (const it of items.slice().sort((a, b) => b.r - a.r)) {
      const d = 2 * it.r, room = Math.min(W, H);
      if (d > room + 1e-6) {
        sheets.push({ w: Math.max(W, d + 2 * margin), h: Math.max(H, d + 2 * margin), oversize: true, items: [Object.assign({}, it, { x: it.r + margin, y: it.r + margin })] });
        continue;
      }
      const m = d <= room - 2 * margin + 1e-6 ? margin : Math.max(0, (room - d) / 2);
      let done = false;
      for (const sh of sheets) {
        if (sh.oversize) continue;
        const p = spot(sh, it.r, m);
        if (p) {
          sh.items.push(Object.assign({}, it, { x: p[0], y: p[1], tight: m < margin }));
          done = true;
          break;
        }
      }
      if (!done) {
        const sh = { w: W, h: H, items: [] };
        sheets.push(sh);
        const p = spot(sh, it.r, m);
        sh.items.push(Object.assign({}, it, { x: p[0], y: p[1], tight: m < margin }));
      }
    }
    return sheets;
  }

  // ---------------------------------------------------------------- nesting
  // Shape-aware packing. Each part is described by its support function h[i]
  // (how far its outline reaches in direction i) over NEST_DIRS evenly spaced
  // directions. That's the smallest NEST_DIRS-gon around the part, which is
  // never smaller than the part, so spacing is never less than asked for.
  // Rotating by one direction step just shifts h, and the no-fit polygon of
  // two parts (every position where they'd collide) has support hA + hB(-d),
  // so the packing works on exact convex polygons with no geometry library.
  const NEST_DIRS = 64;
  const NEST_STEP = 360 / NEST_DIRS; // degrees per direction
  const HALF = NEST_DIRS / 2, QUARTER = NEST_DIRS / 4;
  const DIRS = Array.from({ length: NEST_DIRS }, (_, i) => [Math.cos((TAU * i) / NEST_DIRS), Math.sin((TAU * i) / NEST_DIRS)]);
  // vertex i of an NFP = crossing of lines i and i+1: p = M_i · [H_i, H_{i+1}]
  const VERT = DIRS.map((a, i) => {
    const b = DIRS[(i + 1) % NEST_DIRS], det = a[0] * b[1] - a[1] * b[0];
    return [b[1] / det, -a[1] / det, -b[0] / det, a[0] / det];
  });

  /** Outline points of a part in sheet orientation (x right, y down), centred on the disk. */
  function partOutlinePoints(part) {
    const R = part.R, pts = [];
    for (const loop of part.top.loops) {
      for (const pc of loop) {
        if (pc.type === 'seg') pts.push(pc.p0, pc.p1);
        else if (pc.type === 'rim') for (const p of G.rimRun(part.shape, pc).pts) pts.push(p);
        else {
          const n = Math.max(2, Math.ceil((pc.a1 - pc.a0) / (TAU / 256)));
          for (let k = 0; k <= n; k++) {
            const a = pc.a0 + ((pc.a1 - pc.a0) * k) / n;
            pts.push([R * Math.cos(a), R * Math.sin(a)]);
          }
        }
      }
    }
    if (!pts.length) for (let k = 0; k < 256; k++) pts.push([R * Math.cos((TAU * k) / 256), R * Math.sin((TAU * k) / 256)]);
    return pts.map((p) => [p[0], -p[1]]);
  }
  /** Support values of a point set over the nesting directions. */
  function supportOf(pts) {
    return DIRS.map(([dx, dy]) => pts.reduce((m, p) => Math.max(m, dx * p[0] + dy * p[1]), -Infinity));
  }
  /** Support of a part rotated by `steps` direction steps (SVG rotate(steps · NEST_STEP)). */
  const rotSupport = (h, steps) => h.map((_, i) => h[(((i - steps) % NEST_DIRS) + NEST_DIRS) % NEST_DIRS]);
  /** Area of the NEST_DIRS-gon described by h (shoelace over its vertices). */
  function supportArea(h) {
    const v = h.map((_, i) => {
      const M = VERT[i], a = h[i], b = h[(i + 1) % NEST_DIRS];
      return [M[0] * a + M[1] * b, M[2] * a + M[3] * b];
    });
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i][0] * v[(i + 1) % v.length][1] - v[(i + 1) % v.length][0] * v[i][1];
    return Math.abs(s) / 2;
  }
  function mulberry32(seed) {
    return () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * Nest parts of one colour onto as few W × H sheets as possible.
   * items: [{ id, r, h }] with h = supportOf(outline points), r = bounding radius.
   * opts: { margin, gap, rotations: [degrees, multiples of NEST_STEP], tries }
   * Each sheet: { w, h, items: [{ id, r, x, y, rot, tight }], usedW, oversize }.
   * x, y is the part centre; rot is the SVG rotation in degrees.
   *
   * Each part goes on the first sheet it fits, at the position and rotation
   * that keeps the sheet's used width smallest (then highest, then
   * left-most). Feasible positions are found exactly: corners of the sheet's
   * inner-fit rectangle, vertices of the no-fit polygons and the crossings of
   * their edges with each other and with the rectangle. That runs for many
   * part orders (largest first, then seeded shuffles), keeping the layout with
   * the fewest sheets, then the fullest sheets, then the shortest last sheet.
   * The seed is fixed, so the same design always gives the same layout.
   */
  function nestParts(items, W, H, opts) {
    const o = Object.assign({ margin: 0, gap: 0, rotations: [0, 90, 270, 180], tries: 0 }, opts || {});
    const gap = o.gap, eps = 1e-6;
    const rots = [...new Set(o.rotations.map((d) => ((Math.round(d / NEST_STEP) % NEST_DIRS) + NEST_DIRS) % NEST_DIRS))];
    // per part: rotated supports and its margin (0 if it only fits touching the edge)
    const parts = items.map((it) => {
      const hs = rots.map((s) => ({ s, h: rotSupport(it.h, s) }));
      const room = (hr, m) => W - 2 * m - hr[0] - hr[HALF] > -eps && H - 2 * m - hr[QUARTER] - hr[3 * QUARTER] > -eps;
      let m = o.margin, fit = hs.filter((r) => room(r.h, m));
      if (!fit.length) {
        m = 0;
        fit = hs.filter((r) => room(r.h, 0));
      }
      return Object.assign({}, it, { m, fits: fit, all: hs, area: supportArea(it.h), tight: m < o.margin });
    });
    const sheetArea = W * H;

    /** Best spot for part P on sheet S: { x, y, s, h, score } or null. */
    function spot(S, P) {
      let best = null;
      for (const { s, h } of P.fits) {
        const x0 = P.m + h[HALF], x1 = W - P.m - h[0], y0 = P.m + h[3 * QUARTER], y1 = H - P.m - h[QUARTER];
        if (x1 < x0 - eps || y1 < y0 - eps) continue;
        // no-fit polygons against everything already on the sheet
        const nfps = S.items.map((q) => {
          const Hn = new Float64Array(NEST_DIRS);
          for (let i = 0; i < NEST_DIRS; i++) Hn[i] = q.h[i] + DIRS[i][0] * q.x + DIRS[i][1] * q.y + h[(i + HALF) % NEST_DIRS] + gap;
          const v = [];
          let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
          for (let i = 0; i < NEST_DIRS; i++) {
            const M = VERT[i], a = Hn[i], b = Hn[(i + 1) % NEST_DIRS];
            const p = [M[0] * a + M[1] * b, M[2] * a + M[3] * b];
            v.push(p);
            bx0 = Math.min(bx0, p[0]);
            by0 = Math.min(by0, p[1]);
            bx1 = Math.max(bx1, p[0]);
            by1 = Math.max(by1, p[1]);
          }
          return { H: Hn, v, box: [bx0, by0, bx1, by1] };
        });
        const free = (x, y) => {
          if (x < x0 - eps || x > x1 + eps || y < y0 - eps || y > y1 + eps) return false;
          for (const n of nfps) {
            if (x <= n.box[0] + eps || x >= n.box[2] - eps || y <= n.box[1] + eps || y >= n.box[3] - eps) continue;
            let inside = true;
            for (let i = 0; i < NEST_DIRS; i++) {
              if (DIRS[i][0] * x + DIRS[i][1] * y >= n.H[i] - 1e-7) {
                inside = false;
                break;
              }
            }
            if (inside) return false;
          }
          return true;
        };
        const consider = (x, y) => {
          x = Math.min(Math.max(x, x0), x1);
          y = Math.min(Math.max(y, y0), y1);
          if (!free(x, y)) return;
          const used = Math.max(S.usedW, x + h[0]);
          // smallest used width, then top edge highest, then left edge left-most; rounded to 0.1 mm so float
          // noise doesn't decide, and on a tie the earlier rotation (upright first) wins
          const score = [Math.round(used * 10), Math.round((y - h[3 * QUARTER]) * 10), Math.round((x - h[HALF]) * 10)];
          if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && (score[1] < best.score[1] || (score[1] === best.score[1] && score[2] < best.score[2])))) {
            best = { x, y, s, h, score };
          }
        };
        consider(x0, y0);
        consider(x0, y1);
        consider(x1, y0);
        consider(x1, y1);
        for (let a = 0; a < nfps.length; a++) {
          const A = nfps[a];
          for (let i = 0; i < NEST_DIRS; i++) {
            const p = A.v[i], q = A.v[(i + 1) % NEST_DIRS];
            consider(p[0], p[1]);
            // crossings with the inner-fit rectangle's sides
            const dx = q[0] - p[0], dy = q[1] - p[1];
            if (Math.abs(dx) > 1e-12) {
              for (const X of [x0, x1]) {
                const t = (X - p[0]) / dx;
                if (t > 0 && t < 1) consider(X, p[1] + t * dy);
              }
            }
            if (Math.abs(dy) > 1e-12) {
              for (const Y of [y0, y1]) {
                const t = (Y - p[1]) / dy;
                if (t > 0 && t < 1) consider(p[0] + t * dx, Y);
              }
            }
          }
          for (let b = a + 1; b < nfps.length; b++) {
            const B = nfps[b];
            if (A.box[0] > B.box[2] || B.box[0] > A.box[2] || A.box[1] > B.box[3] || B.box[1] > A.box[3]) continue;
            for (let i = 0; i < NEST_DIRS; i++) {
              const p = A.v[i], p2 = A.v[(i + 1) % NEST_DIRS];
              const rx = p2[0] - p[0], ry = p2[1] - p[1];
              if (rx * rx + ry * ry < 1e-18) continue;
              const ex0 = Math.min(p[0], p2[0]), ex1 = Math.max(p[0], p2[0]), ey0 = Math.min(p[1], p2[1]), ey1 = Math.max(p[1], p2[1]);
              if (ex1 < B.box[0] || ex0 > B.box[2] || ey1 < B.box[1] || ey0 > B.box[3]) continue;
              for (let j = 0; j < NEST_DIRS; j++) {
                const q = B.v[j], q2 = B.v[(j + 1) % NEST_DIRS];
                if (Math.max(q[0], q2[0]) < ex0 || Math.min(q[0], q2[0]) > ex1 || Math.max(q[1], q2[1]) < ey0 || Math.min(q[1], q2[1]) > ey1) continue;
                const sx = q2[0] - q[0], sy = q2[1] - q[1];
                const den = rx * sy - ry * sx;
                if (Math.abs(den) < 1e-12) continue;
                const wx = q[0] - p[0], wy = q[1] - p[1];
                const t = (wx * sy - wy * sx) / den, u = (wx * ry - wy * rx) / den;
                if (t >= 0 && t <= 1 && u >= 0 && u <= 1) consider(p[0] + t * rx, p[1] + t * ry);
              }
            }
          }
        }
      }
      return best;
    }

    function run(order) {
      const sheets = [];
      for (const P of order) {
        if (!P.fits.length) {
          // bigger than the sheet: its own oversize sheet, in its least-overflowing rotation
          const r = P.all.slice().sort((a, b) => Math.max(a.h[0] + a.h[HALF] - W, a.h[QUARTER] + a.h[3 * QUARTER] - H) - Math.max(b.h[0] + b.h[HALF] - W, b.h[QUARTER] + b.h[3 * QUARTER] - H))[0];
          const w = r.h[0] + r.h[HALF], hh = r.h[QUARTER] + r.h[3 * QUARTER];
          const x = o.margin + r.h[HALF], y = o.margin + r.h[3 * QUARTER];
          sheets.push({ w: Math.max(W, w + 2 * o.margin), h: Math.max(H, hh + 2 * o.margin), oversize: true, usedW: x + r.h[0], area: P.area, items: [{ id: P.id, r: P.r, x, y, s: r.s, h: r.h, tight: false }] });
          continue;
        }
        let placed = false;
        for (const S of sheets) {
          if (S.oversize) continue;
          const b = spot(S, P);
          if (!b) continue;
          S.items.push({ id: P.id, r: P.r, x: b.x, y: b.y, s: b.s, h: b.h, tight: P.tight });
          S.usedW = Math.max(S.usedW, b.x + b.h[0]);
          S.area += P.area;
          placed = true;
          break;
        }
        if (!placed) {
          const S = { w: W, h: H, items: [], usedW: 0, area: 0 };
          const b = spot(S, P);
          S.items.push({ id: P.id, r: P.r, x: b.x, y: b.y, s: b.s, h: b.h, tight: P.tight });
          S.usedW = b.x + b.h[0];
          S.area = P.area;
          sheets.push(S);
        }
      }
      return sheets;
    }
    // fewest sheets, then parts concentrated on the fullest sheets, then the shortest last sheet
    const key = (sheets) => [sheets.length, -sheets.reduce((s, sh) => s + (sh.area / sheetArea) ** 2, 0), sheets.length ? sheets[sheets.length - 1].usedW : 0];
    const better = (a, b) => a[0] !== b[0] ? a[0] < b[0] : Math.abs(a[1] - b[1]) > 1e-6 ? a[1] < b[1] : a[2] < b[2] - 1e-6;

    const base = parts.slice().sort((a, b) => b.area - a.area || String(a.id).localeCompare(String(b.id)));
    let best = run(base), bestKey = key(best);
    const lower = Math.max(1, Math.ceil(parts.reduce((s, p) => s + p.area, 0) / sheetArea));
    const n = parts.length;
    const tries = o.tries || Math.max(6, Math.min(60, Math.round(2400 / Math.max(1, n * n))));
    const rnd = mulberry32(n * 7919 + 17);
    for (let t = 0; t < tries && n > 1; t++) {
      const order = base.slice();
      if (t % 3 === 2) {
        for (let i = n - 1; i > 0; i--) {
          const j = Math.floor(rnd() * (i + 1));
          [order[i], order[j]] = [order[j], order[i]];
        }
      } else {
        // a few swaps of largest-first: keeps big parts early, tries other neighbours
        const swaps = 1 + Math.floor(rnd() * Math.min(4, n));
        for (let k = 0; k < swaps; k++) {
          const i = Math.floor(rnd() * n), j = Math.min(n - 1, Math.max(0, i + Math.floor(rnd() * 5) - 2));
          [order[i], order[j]] = [order[j], order[i]];
        }
      }
      const res = run(order), k = key(res);
      if (better(k, bestKey)) {
        best = res;
        bestKey = k;
      }
      if (bestKey[0] <= lower && t >= 8 && t > tries / 2) break;
    }
    return best.map((sh) => ({
      w: sh.w,
      h: sh.h,
      oversize: !!sh.oversize,
      usedW: sh.usedW,
      fill: sh.area / (sh.w * sh.h),
      items: sh.items.map((it) => ({ id: it.id, r: it.r, x: it.x, y: it.y, rot: it.s * NEST_STEP, tight: it.tight })),
    }));
  }

  /**
   * Small slotted coupons for checking the fit before cutting the real parts:
   * one row per sheet thickness in use, each with pairs at kerf −0.1 / chosen / +0.1 mm.
   * thicknesses: [{ t, label }] (label = colours using it).
   */
  function fitTestSVG(fab, kerf, opts, thicknesses) {
    const clr = fab.clearance, dep = fab.depthAllowance || 0;
    const rows = thicknesses && thicknesses.length ? thicknesses : [{ t: fab.thickness, label: '' }];
    const L = 50, Hc = 30, gap = 4, step = 0.1; // mm; variants step kerf by ±0.1 mm (≈0.004")
    const variants = [kerf - step, kerf, kerf + step].map((k) => Math.max(0, k));
    const fmt = (mm) => (opts.units === 'in' ? (mm / IN).toFixed(3).replace(/^0/, '') : mm.toFixed(2));
    let cut = '', score = '', y = 4, W = 0;
    for (const row of rows) {
      let x = 4;
      if (rows.length > 1) {
        // which material this row is for: cut it from that sheet
        score += `<path d="${strokeText('T' + fmt(row.t) + ' ' + row.label, 4 + 60, y + 4, 6)}" fill="none" stroke="${GF_COLORS.score}" stroke-width="0.1"/>`;
        y += 9;
      }
      variants.forEach((k, vi) => {
        const w = Math.max(0.05, row.t + clr - k);
        for (let n = 0; n < 2; n++) {
          const x0 = x + L / 2 - w / 2, x1 = x + L / 2 + w / 2, d = Hc / 2 + dep;
          cut += `<path d="M${num(x)} ${num(y)} L${num(x0)} ${num(y)} L${num(x0)} ${num(y + d)} L${num(x1)} ${num(y + d)} L${num(x1)} ${num(y)} L${num(x + L)} ${num(y)} L${num(x + L)} ${num(y + Hc)} L${num(x)} ${num(y + Hc)} Z" fill="none" stroke="${GF_COLORS.cut}" stroke-width="0.1"/>`;
          score += `<path d="${strokeText('K' + fmt(k), x + L / 2, y + Hc - 6, 6)}${vi === 1 ? ' ' + strokeText('+', x + 6, y + Hc - 6, 6) : ''}" fill="none" stroke="${GF_COLORS.score}" stroke-width="0.1"/>`;
          x += L + gap;
        }
      });
      W = Math.max(W, x);
      y += Hc + 6;
    }
    const H = y;
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${num(W)}mm" height="${num(H)}mm" viewBox="0 0 ${num(W)} ${num(H)}">\n` +
      `<title>Fit test: one row per sheet thickness; the middle pair (+) uses the chosen kerf</title>\n` +
      `<g id="score">${score}</g>\n<g id="cut">${cut}</g>\n</svg>\n`
    );
  }

  /** Thicknesses in use: [{ t, label, colors }] (one entry unless per-colour mode is on). */
  function thicknessGroups(fab, design) {
    const used = G.COLORS.filter((c) => design.disks.some((d) => d.color === c.key));
    const groups = [];
    for (const c of used) {
      const t = G.thicknessOf({ color: c.key }, fab);
      let g = groups.find((x) => Math.abs(x.t - t) < 1e-9);
      if (!g) groups.push((g = { t, colors: [] }));
      g.colors.push(c.label);
    }
    for (const g of groups) g.label = g.colors.join(' ').toUpperCase();
    return groups.length ? groups : [{ t: fab.thickness, colors: [], label: '' }];
  }
  function thicknessLine(fab, design, L) {
    if (!fab.perColor) return `Sheet thickness ${L(fab.thickness)}`;
    return 'Sheet thickness per colour: ' + thicknessGroups(fab, design).map((g) => `${g.colors.join(' / ')} ${L(g.t)}`).join(' · ');
  }

  /**
   * Glowforge Pro job: one SVG per sheet of acrylic (default 12 × 11 in),
   * parts nested by shape with nestParts. Red = cut, blue = score (labels), green = ignore (bevel
   * guides, angled slots only). Labels are vector strokes, not text.
   * `model` must come from a design built with the export fab (kerf, slot mode).
   * opts: { areaW, areaH, margin, gap, labels, kerf, units }
   */
  function buildGlowforge(model, design, opts) {
    const o = Object.assign({ areaW: 12 * IN, areaH: 11 * IN, margin: 0.1 * IN, gap: 0.1 * IN, labels: true, rotate: true, kerf: 0.2, units: 'in' }, opts || {});
    const byId = new Map(design.disks.map((d) => [d.id, d]));
    const nameOf = (id) => (id === G.BASE_ID ? 'Base' : (byId.get(id) || { name: '?' }).name);
    const L = (mm) => fmtLen(mm, o.units);
    const sheets = [], warnings = [];
    let index = 0;
    const angled = model.fab.slotMode === 'angled';
    for (const c of G.COLORS) {
      const disks = design.disks.filter((d) => d.color === c.key);
      if (!disks.length) continue;
      const items = disks.map((d) => {
        const part = model.parts.get(d.id);
        return { id: d.id, r: part.R, h: supportOf(partOutlinePoints(part)) };
      });
      const packed = nestParts(items, o.areaW, o.areaH, { margin: o.margin, gap: o.gap, rotations: o.rotate ? [0, 90, 270, 180] : [0] });
      packed.forEach((sh, si) => {
        index++;
        let cut = '', score = '', ignore = '';
        for (const it of sh.items) {
          const disk = byId.get(it.id), part = model.parts.get(it.id);
          const gopts = { fab: model.fab, nameOf, labels: o.labels, guides: angled, vectorText: true, shortLabels: true, cutColor: GF_COLORS.cut, guideColor: GF_COLORS.ignore, inkColor: GF_COLORS.score };
          if (it.rot) {
            // drawn at the origin, then moved and turned as one group
            const g = partGroup(part, disk, 0, 0, gopts);
            const wrap = (s) => (s ? `<g transform="translate(${num(it.x)} ${num(it.y)}) rotate(${num(it.rot)})">${s}</g>` : '');
            cut += wrap(g.cut) + '\n';
            score += wrap(g.labels);
            ignore += wrap(g.guides);
          } else {
            const g = partGroup(part, disk, it.x, it.y, gopts);
            cut += g.cut + '\n';
            score += g.labels;
            ignore += g.guides;
          }
          if (it.tight) warnings.push(`${disk.name} (Ø ${L(2 * disk.radius)}) only fits by touching the edge of the ${L(o.areaW)} × ${L(o.areaH)} sheet`);
        }
        if (sh.oversize) warnings.push(`${nameOf(sh.items[0].id)} (Ø ${L(2 * sh.items[0].r)}) doesn't fit on the ${L(o.areaW)} × ${L(o.areaH)} sheet in any orientation. Scale the sculpture down or use a bigger sheet`);
        const name = `${String(index).padStart(2, '0')}-${c.key}-sheet-${si + 1}-of-${packed.length}.svg`;
        const svg =
          `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<svg xmlns="http://www.w3.org/2000/svg" width="${num(sh.w / IN)}in" height="${num(sh.h / IN)}in" viewBox="0 0 ${num(sh.w)} ${num(sh.h)}">\n` +
          `<title>${esc(c.label)} sheet ${si + 1} of ${packed.length}: ${esc(sh.items.map((it) => byId.get(it.id).name).join(', '))}</title>\n` +
          (score ? `<g id="score-labels">${score}</g>\n` : '') +
          (ignore ? `<g id="ignore-bevel-guides">${ignore}</g>\n` : '') +
          `<g id="cut">\n${cut}</g>\n</svg>\n`;
        sheets.push({ name, svg, color: c, w: sh.w, h: sh.h, usedW: sh.usedW + o.gap, fill: sh.fill, items: sh.items.map((it) => ({ id: it.id, name: byId.get(it.id).name, d: 2 * byId.get(it.id).radius })), oversize: !!sh.oversize });
      });
    }
    const fit = fitTestSVG(model.fab, o.kerf, o, model.fab.perColor ? thicknessGroups(model.fab, design) : null);
    const readme = glowforgeReadme(model, design, sheets, warnings, o);
    return { sheets, warnings, fit, readme };
  }

  function glowforgeReadme(model, design, sheets, warnings, o) {
    const L = (mm) => fmtLen(mm, o.units);
    const fab = model.fab;
    const lines = [];
    lines.push('GLOWFORGE PRO SETUP: LIGHT SPACE MODULATOR · COLOR STUDIO');
    lines.push(`Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
    lines.push('');
    lines.push(`${thicknessLine(fab, design, L)} · fit clearance ${L(fab.clearance)} · kerf compensation ${L(o.kerf)}`);
    lines.push(`Each sheet file is laid out on a ${L(o.areaW)} × ${L(o.areaH)} sheet of acrylic, origin at its top-left corner.`);
    lines.push(fab.slotMode === 'angled'
      ? 'Slots: ANGLED top-face profile. The laser cuts straight down, so file each slot wall from the cut line to match its bevel (green guide lines show the bottom edge; set them to Ignore).'
      : 'Slots: STRAIGHT through, widened so disks that cross at an angle still slide together. No filing needed.');
    lines.push('');
    lines.push('FILES');
    lines.push('  fit-test.svg   cut this first (see step 1)');
    for (const s of sheets) {
      lines.push(`  ${s.name.padEnd(30)} ${s.color.label.padEnd(8)} ${L(G.thicknessOf({ color: s.color.key }, fab)).padEnd(8)} ${s.items.map((it) => `${it.name} Ø${L(it.d)}`).join(', ')}`);
    }
    lines.push('');
    lines.push('STEP BY STEP');
    lines.push(fab.perColor
      ? '  1. Fit test. fit-test.svg has one row per sheet thickness; cut each row from a scrap of that material. Each row has three pairs of'
      : '  1. Fit test. Cut fit-test.svg from a scrap of the same acrylic. It has three pairs of');
    lines.push('     coupons; the pair marked "+" uses your kerf setting. Turn one coupon of a pair upside');
    lines.push('     down and slide the slots together:');
    lines.push('       - snug, slides in by hand -> keep the setting;');
    lines.push('       - too loose -> re-export with the larger K value; too tight -> the smaller one.');
    lines.push('  2. Load a sheet of the colour named in the file and upload that SVG in the Glowforge app.');
    lines.push('  3. The app makes one step per line colour. Set them to:');
    lines.push('       red   #FF0000  ->  Cut');
    lines.push('       blue  #0000FF  ->  Score   (part and slot names; set to Ignore for no marks)');
    if (fab.slotMode === 'angled') lines.push('       green #00A000  ->  Ignore  (bevel guides)');
    lines.push('     Keep Score above Cut so the labels go on before the parts drop free.');
    lines.push('     Proofgrade acrylic: use its Proofgrade setting. Other acrylic: use the settings that');
    lines.push('     cut your fit test cleanly.');
    lines.push('  4. Select everything and drag it as one group onto the material. Place it at the');
    lines.push('     sheet\'s top-left corner. Parts are nested by shape (some are turned 90° or 180°)');
    lines.push('     and packed toward the left, so the right side of the sheet stays free for leftovers.');
    lines.push('  5. Leave the masking on while cutting; peel it after. Each slot names the disk that');
    lines.push('     slides into it. Follow the assembly order in README-build-sheet.txt.');
    if (warnings.length) {
      lines.push('');
      lines.push('WARNINGS');
      for (const w of warnings) lines.push('  ! ' + w);
    }
    return lines.join('\n') + '\n';
  }

  return { strokeText, packCircles, nestParts, supportOf, partOutlinePoints, buildGlowforge, fitTestSVG, loopPath, partGroup, partSVG, packSheets, buildCutSheets, stlBinary, assembledSTL, flatPartsSTL, baseSTL, zip, crc32, buildReport, describeDir, fmtLen };
});
