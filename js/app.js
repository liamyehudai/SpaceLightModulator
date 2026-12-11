/*!
 * Light Space Modulator · Color Studio — editor
 * Three.js scene, selection + gizmo, panels, undo history, wall projection,
 * turntable, assembly playback and exports.
 *
 * index.html loads Three.js as an ES module and then calls
 *   LSM.startApp({ THREE, OrbitControls, TransformControls })
 * This file is a classic script so the app also works when opened from file://.
 */
(function () {
  'use strict';
  const LSM = (window.LSM = window.LSM || {});

  LSM.startApp = function (libs) {
    try {
      createStudio(libs);
      LSM.started = true;
    } catch (err) {
      console.error(err);
      const el = document.getElementById('loading');
      if (el) el.textContent = 'The editor failed to start: ' + err.message;
    }
  };

  function createStudio({ THREE, OrbitControls, TransformControls }) {
    const G = LSM.geom;
    const X = LSM.exporters;
    const DEG = Math.PI / 180;
    const $ = (s) => document.querySelector(s);
    const $$ = (s) => Array.from(document.querySelectorAll(s));
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const round = (v, d = 2) => {
      const k = 10 ** d;
      const r = Math.round(v * k) / k;
      return Object.is(r, -0) ? 0 : r;
    };
    const clone = (o) => JSON.parse(JSON.stringify(o));
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const finite = (v, fb) => (typeof v === 'number' && isFinite(v) ? v : fb);

    // ------------------------------------------------------------ data
    const STORE_DESIGN = 'lsm-color-studio.design.v1';
    const STORE_PREFS = 'lsm-color-studio.prefs.v1';

    const MATERIALS = [
      { key: 'gel', label: 'Colour gel / film · 0.2 mm', t: 0.2, clr: 0.1 },
      { key: 'acrylic-1.6', label: 'Acrylic 1/16″ · 1.6 mm', t: 1.6, clr: 0.1 },
      { key: 'acrylic-3', label: 'Acrylic 3 mm', t: 3, clr: 0.15 },
      { key: 'acrylic-3.175', label: 'Acrylic 1/8″ · 3.175 mm', t: 3.175, clr: 0.15 },
      { key: 'acrylic-4.5', label: 'Acrylic 3/16″ · 4.5 mm', t: 4.5, clr: 0.2 },
      { key: 'custom', label: 'Custom thickness', t: null, clr: null },
    ];
    const SHEETS = [
      { key: 'letter', label: 'Letter · 8.5 × 11 in', w: 215.9, h: 279.4 },
      { key: 'tabloid', label: 'Tabloid · 11 × 17 in', w: 279.4, h: 431.8 },
      { key: 'a4', label: 'A4 · 210 × 297 mm', w: 210, h: 297 },
      { key: 'a3', label: 'A3 · 297 × 420 mm', w: 297, h: 420 },
      { key: 'bed', label: 'Laser bed · 24 × 12 in', w: 609.6, h: 304.8 },
      { key: 'custom', label: 'Custom size', w: null, h: null },
    ];

    // Example: a crossed pair of disks on the turntable with smaller disks
    // climbing out of it. Every disk crosses one other, so it can be assembled.
    const PRESET_DISKS = [
      { id: 'd1', name: 'M1', color: 'magenta', radius: 100, position: [0, 86, 0], rotation: [0, 90, 0] },
      { id: 'd2', name: 'Y1', color: 'yellow', radius: 85, position: [0, 71, 0], rotation: [0, 0, 0] },
      { id: 'd3', name: 'R1', color: 'red', radius: 80, position: [0, 143, 65], rotation: [-15, 163, 16] },
      { id: 'd4', name: 'C1', color: 'cyan', radius: 70, position: [38, 114, 0], rotation: [-63, 118, 24] },
      { id: 'd5', name: 'B1', color: 'blue', radius: 60, position: [8, 202, 52], rotation: [71, 157, -8] },
      { id: 'd6', name: 'G1', color: 'green', radius: 55, position: [-9, 219, 79], rotation: [-17, 134, 12] },
      { id: 'd7', name: 'Y2', color: 'yellow', radius: 45, position: [-20, 259, 55], rotation: [-75, 157, -3] },
      { id: 'd8', name: 'R2', color: 'red', radius: 38, position: [-11, 272, 21], rotation: [19, 163, -23] },
      { id: 'd9', name: 'C2', color: 'cyan', radius: 32, position: [3, 270, 51], rotation: [17, 161, 27] },
    ];
    const DEFAULT_FAB = { thickness: 3, clearance: 0.15, depthAllowance: 0, slotMode: 'angled', segments: 128 };
    const DEFAULT_PREFS = {
      units: 'mm', view: 'filter', tool: 'translate', space: 'local', snap: false,
      wall: true, spin: 'off', jointLines: true,
      lampH: 240, lampD: 1000, lampA: 28, wallD: 600,
      sheet: 'letter', sheetW: 215.9, sheetH: 279.4, labels: true,
      addDiameter: 150,
    };

    const presetDesign = () => ({ version: 1, disks: clone(PRESET_DISKS), joints: {}, fab: Object.assign({}, DEFAULT_FAB), base: Object.assign({}, G.DEFAULT_BASE) });

    function sanitizeDesign(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const src = raw.design && Array.isArray(raw.design.disks) ? raw.design : raw;
      if (!Array.isArray(src.disks)) return null;
      const seen = new Set();
      const disks = [];
      for (const d of src.disks) {
        if (!d || typeof d !== 'object') continue;
        let id = typeof d.id === 'string' && d.id ? d.id.slice(0, 40) : newId();
        while (seen.has(id)) id = newId();
        seen.add(id);
        const v3 = (a, fb) => (Array.isArray(a) && a.length === 3 ? a.map((x, i) => finite(+x, fb[i])) : fb.slice());
        const disk = {
          id,
          name: String(d.name || 'D').slice(0, 16),
          color: G.COLOR_BY_KEY[d.color] ? d.color : 'red',
          radius: clamp(finite(+d.radius, 75), 2.5, 2000),
          position: v3(d.position, [0, 100, 0]),
          rotation: v3(d.rotation, [0, 0, 0]),
          hidden: !!d.hidden,
        };
        Object.assign(disk, sanitizeShape(d));
        disks.push(disk);
      }
      const joints = {};
      if (src.joints && typeof src.joints === 'object') {
        for (const [k, v] of Object.entries(src.joints)) if (v && v.flip) joints[k] = { flip: true };
      }
      const f = src.fab || {};
      const thickness = clamp(finite(+f.thickness, DEFAULT_FAB.thickness), 0.05, 50);
      const ct = f.colorThickness || {};
      const fab = {
        thickness,
        perColor: !!f.perColor,
        colorThickness: Object.fromEntries(G.COLORS.map((c) => [c.key, clamp(finite(+ct[c.key], thickness), 0.05, 50)])),
        clearance: clamp(finite(+f.clearance, DEFAULT_FAB.clearance), -3, 5),
        depthAllowance: clamp(finite(+f.depthAllowance, 0), 0, 20),
        slotMode: f.slotMode === 'straight' ? 'straight' : 'angled',
        segments: clamp(Math.round(finite(+f.segments, 128)), 32, 512),
      };
      return { version: 1, disks, joints, fab, base: G.normalizeBase(src.base) };
    }

    /** Shape fields of a disk from untrusted JSON ({} for a plain circle). */
    function sanitizeShape(d) {
      const out = {};
      const shape = G.SHAPES.some((s) => s.key === d.shape) ? d.shape : 'circle';
      if (shape === 'star') {
        const s = d.star || {};
        out.star = {
          points: clamp(Math.round(finite(+s.points, G.DEFAULT_STAR.points)), 3, 24),
          inner: clamp(finite(+s.inner, G.DEFAULT_STAR.inner), 0.1, 0.95),
        };
      }
      if (shape === 'custom') {
        const c = d.custom || {};
        const ring = (list) =>
          Array.isArray(list)
            ? list.slice(0, 2000).filter((p) => Array.isArray(p) && isFinite(+p[0]) && isFinite(+p[1]) && Math.abs(p[0]) <= 2 && Math.abs(p[1]) <= 2).map((p) => [+p[0], +p[1]])
            : [];
        const pts = ring(c.pts);
        if (pts.length < 3) return out; // unusable custom outline: fall back to a circle
        out.custom = { name: String(c.name || 'custom').slice(0, 40), pts };
        const holes = Array.isArray(c.holes) ? c.holes.slice(0, 200).map(ring).filter((h) => h.length >= 3) : [];
        if (holes.length) out.custom.holes = holes;
      }
      if (shape !== 'circle') out.shape = shape;
      return out;
    }

    function load(key) {
      try {
        const s = localStorage.getItem(key);
        return s ? JSON.parse(s) : null;
      } catch (e) {
        return null;
      }
    }
    function save(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (e) {
        /* storage unavailable (private mode / file quota): keep working without it */
      }
    }

    let idCounter = 0;
    function newId() {
      idCounter++;
      return 'd' + Date.now().toString(36) + idCounter.toString(36) + Math.random().toString(36).slice(2, 5);
    }

    let design = sanitizeDesign(load(STORE_DESIGN)) || presetDesign();
    const prefs = Object.assign({}, DEFAULT_PREFS, load(STORE_PREFS) || {});
    let selectedId = null;
    let hoverId = null;
    let model = null;
    const partCache = new Map();

    const diskById = (id) => design.disks.find((d) => d.id === id) || null;
    const selectedDisk = () => diskById(selectedId);
    const BASE_ID = G.BASE_ID;
    const nameOf = (id) => (id === BASE_ID ? 'Base' : (diskById(id) || { name: '?' }).name);
    const colorOf = (id) => (id === BASE_ID ? { hex: '#a8a29e' } : G.COLOR_BY_KEY[(diskById(id) || { color: 'red' }).color]);

    // ------------------------------------------------------------ units
    const unitF = () => (prefs.units === 'in' ? 25.4 : 1);
    const toUnit = (mm) => (prefs.units === 'in' ? round(mm / 25.4, 4) : round(mm, 3));
    const fromUnit = (v) => v * unitF();
    function L(mm, digits) {
      if (prefs.units === 'in') return (mm / 25.4).toFixed(digits == null ? (Math.abs(mm) < 25.4 ? 3 : 2) : digits) + '″';
      return mm.toFixed(digits == null ? (Math.abs(mm) < 10 ? 2 : 1) : digits) + ' mm';
    }

    // ------------------------------------------------------------ history
    const history = { stack: [], index: -1 };
    function commit() {
      const snap = JSON.stringify(design);
      if (history.stack[history.index] === snap) return;
      history.stack.splice(history.index + 1);
      history.stack.push(snap);
      if (history.stack.length > 250) history.stack.shift();
      history.index = history.stack.length - 1;
      save(STORE_DESIGN, design);
      updateUndoButtons();
    }
    function restore(i) {
      history.index = i;
      design = JSON.parse(history.stack[i]);
      if (!diskById(selectedId)) selectedId = null;
      save(STORE_DESIGN, design);
      afterDesignSwap();
      updateUndoButtons();
    }
    const undo = () => history.index > 0 && restore(history.index - 1);
    const redo = () => history.index < history.stack.length - 1 && restore(history.index + 1);
    function updateUndoButtons() {
      $('#btn-undo').disabled = history.index <= 0;
      $('#btn-redo').disabled = history.index >= history.stack.length - 1;
    }

    // ------------------------------------------------------------ renderer + scene
    const viewport = $('#viewport');
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    viewport.prepend(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', '3D view of the sculpture');
    const loadingEl = $('#loading');
    if (loadingEl) loadingEl.remove();

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 5, 30000);
    camera.position.set(-420, 360, 1500);
    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.target.set(-170, 170, -230); // between the sculpture and its shadow on the wall
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.09;
    orbit.minDistance = 40;
    orbit.maxDistance = 8000;
    orbit.maxPolarAngle = Math.PI * 0.62;
    orbit.update();

    const gizmo = new TransformControls(camera, renderer.domElement);
    gizmo.setSize(0.85);
    scene.add(gizmo);

    scene.add(new THREE.HemisphereLight(0xffffff, 0xd6d3d1, 2.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(300, 900, 500);
    scene.add(sun);

    // Room: floor, a pedestal (table height) carrying the 20 × 20 in rug and the
    // turntable plate, as in the original build. The wall reaches down to the
    // floor so low shadows still land on it.
    const FLOOR_Y = -760;
    const floorMat = new THREE.MeshBasicMaterial({ color: 0xf5f5f4 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = FLOOR_Y - 0.5;
    scene.add(floor);
    const grid = new THREE.GridHelper(4000, 40, 0xd6d3d1, 0xe7e5e4);
    grid.position.y = FLOOR_Y;
    scene.add(grid);
    const pedestalMat = new THREE.MeshLambertMaterial({ color: 0xe7e5e4 });
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), pedestalMat);
    scene.add(pedestal);
    const rugMat = new THREE.MeshLambertMaterial({ color: 0x57534e });
    const rug = new THREE.Mesh(new THREE.BoxGeometry(1, 6, 1), rugMat);
    scene.add(rug);
    const turntable = new THREE.Group();
    scene.add(turntable);
    // The printed base plate (grooved), regenerated from the model.
    const plateMat = new THREE.MeshLambertMaterial({ color: 0xfafaf9 });
    const plate = new THREE.Mesh(new THREE.BufferGeometry(), plateMat);
    const plateEdgeMat = new THREE.LineBasicMaterial({ color: 0x78716c, transparent: true, opacity: 0.55 });
    const plateEdges = new THREE.LineSegments(new THREE.BufferGeometry(), plateEdgeMat);
    plate.add(plateEdges);
    turntable.add(plate);
    let plateKey = null;
    function syncPlate() {
      const P = model.base.plate;
      if (P !== plateKey) {
        plateKey = P;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(P.positions, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(P.normals, 3));
        g.computeBoundingSphere();
        plate.geometry.dispose();
        plate.geometry = g;
        // crease lines (the mesh is welded and T-junction free, so no stray lines)
        plateEdges.geometry.dispose();
        plateEdges.geometry = new THREE.EdgesGeometry(g, 20);
      }
      // the rug and pedestal sit right under the plate
      const H = model.base.height, side = Math.max(508, model.base.diameter + 60);
      rug.scale.set(side, 1, side);
      rug.position.y = -H - 3;
      pedestal.scale.set(side + 12, -H - 6 - FLOOR_Y, side + 12);
      pedestal.position.y = (FLOOR_Y - H - 6) / 2;
    }
    const sculpture = new THREE.Group();
    turntable.add(sculpture);

    // wall, lamp, projected shadows
    const wallMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(5000, 3000), wallMat);
    scene.add(wall);
    const spotMat = new THREE.MeshBasicMaterial({ map: radialTexture(), transparent: true, depthWrite: false });
    const spot = new THREE.Mesh(new THREE.CircleGeometry(1, 72), spotMat);
    spot.renderOrder = -1;
    scene.add(spot);
    const lamp = new THREE.Group();
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(14, 24, 16), new THREE.MeshBasicMaterial({ color: 0xfff4d6 }));
    const halo = new THREE.Mesh(new THREE.SphereGeometry(26, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0.25, depthWrite: false }));
    lamp.add(bulb, halo);
    scene.add(lamp);
    const shadowGroup = new THREE.Group();
    scene.add(shadowGroup);

    function radialTexture() {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      const g = c.getContext('2d');
      const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(0.3, 'rgba(255,255,255,0.85)');
      grd.addColorStop(0.65, 'rgba(255,255,255,0.35)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, 256, 256);
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      return tex;
    }

    // ------------------------------------------------------------ materials
    // Gel mode: each sheet multiplies what is behind it by its transmittance,
    // raised to the path length through the sheet (darker at grazing angles,
    // like real acrylic edges). Light mode: sheets add coloured light.
    const DISK_VERT = `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`;
    const DISK_FRAG = `
      uniform vec3 uColor; uniform float uStrength; uniform float uMode;
      varying vec3 vN; varying vec3 vV;
      void main() {
        float c = abs(dot(normalize(vN), normalize(vV)));
        float path = 1.0 / max(c, 0.3);
        if (uMode < 0.5) {
          gl_FragColor = vec4(pow(max(uColor, vec3(0.02)), vec3(uStrength * path)), 1.0);
        } else {
          gl_FragColor = vec4(uColor * uStrength * min(path, 4.0), 1.0);
        }
      }`;
    const SHADOW_VERT = `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
    const SHADOW_FRAG = `uniform vec3 uColor; void main() { gl_FragColor = vec4(uColor, 1.0); }`;
    const hexRGB = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

    const matCache = new Map();
    function multiply(m) {
      m.blending = THREE.CustomBlending;
      m.blendEquation = THREE.AddEquation;
      m.blendSrc = THREE.DstColorFactor;
      m.blendDst = THREE.ZeroFactor;
      return m;
    }
    function diskMaterial(colorKey) {
      const key = 'disk|' + colorKey + '|' + prefs.view;
      if (matCache.has(key)) return matCache.get(key);
      const c = G.COLOR_BY_KEY[colorKey];
      const gel = prefs.view === 'filter';
      const m = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Vector3(...(gel ? c.transmit : hexRGB(c.hex))) },
          uStrength: { value: gel ? 0.4 : 0.3 },
          uMode: { value: gel ? 0 : 1 },
        },
        vertexShader: DISK_VERT,
        fragmentShader: DISK_FRAG,
        transparent: true,
        depthWrite: false,
      });
      if (gel) multiply(m);
      else m.blending = THREE.AdditiveBlending;
      matCache.set(key, m);
      return m;
    }
    function shadowMaterial(colorKey) {
      const key = 'shadow|' + colorKey;
      if (matCache.has(key)) return matCache.get(key);
      // light through one sheet, softened a little by the room's ambient light
      const t = G.COLOR_BY_KEY[colorKey].transmit.map((v) => 1 - 0.82 * (1 - Math.pow(Math.max(v, 0.03), 0.6)));
      const m = multiply(new THREE.ShaderMaterial({ uniforms: { uColor: { value: new THREE.Vector3(...t) } }, vertexShader: SHADOW_VERT, fragmentShader: SHADOW_FRAG, transparent: true, depthWrite: false }));
      matCache.set(key, m);
      return m;
    }
    function edgeMaterial(colorKey, state) {
      const key = 'edge|' + colorKey + '|' + state + '|' + prefs.view;
      if (matCache.has(key)) return matCache.get(key);
      const c = G.COLOR_BY_KEY[colorKey];
      const gel = prefs.view === 'filter';
      let color = new THREE.Color(c.hex), opacity = 0.75;
      if (gel) {
        color.multiplyScalar(state === 'hover' ? 0.42 : 0.62);
        if (state === 'selected') color = new THREE.Color(0x111111);
        opacity = state === 'normal' ? 0.7 : 1;
      } else {
        if (state === 'selected') color = new THREE.Color(0xffffff);
        opacity = state === 'normal' ? 0.5 : state === 'hover' ? 0.9 : 1;
      }
      const m = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
      matCache.set(key, m);
      return m;
    }

    // ------------------------------------------------------------ disk views
    const views = new Map();
    function createView(d) {
      const group = new THREE.Group();
      const geom = new THREE.BufferGeometry();
      const mesh = new THREE.Mesh(geom, diskMaterial(d.color));
      mesh.userData.id = d.id;
      mesh.renderOrder = 1;
      const edges = new THREE.LineSegments(new THREE.BufferGeometry(), edgeMaterial(d.color, 'normal'));
      edges.renderOrder = 3;
      group.add(mesh, edges);
      sculpture.add(group);
      const shadow = new THREE.Mesh(geom, shadowMaterial(d.color));
      shadow.matrixAutoUpdate = false;
      shadow.frustumCulled = false;
      shadowGroup.add(shadow);
      return { id: d.id, group, mesh, edges, shadow, part: null, color: null, view: null, edgeKey: null };
    }
    function disposeView(v) {
      sculpture.remove(v.group);
      shadowGroup.remove(v.shadow);
      v.mesh.geometry.dispose();
      v.edges.geometry.dispose();
      if (gizmo.object === v.group) gizmo.detach();
    }
    function setPartGeometry(v, part) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(part.mesh.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(part.mesh.normals, 3));
      g.computeBoundingSphere();
      const old = v.mesh.geometry;
      v.mesh.geometry = g;
      v.shadow.geometry = g;
      old.dispose();
      const eg = new THREE.BufferGeometry();
      eg.setAttribute('position', new THREE.BufferAttribute(part.mesh.edges, 3));
      v.edges.geometry.dispose();
      v.edges.geometry = eg;
      v.part = part;
    }
    function placeGroup(group, d) {
      group.position.set(d.position[0], d.position[1], d.position[2]);
      group.rotation.set(d.rotation[0] * DEG, d.rotation[1] * DEG, d.rotation[2] * DEG, 'XYZ');
    }

    function syncViews() {
      const ids = new Set(design.disks.map((d) => d.id));
      for (const [id, v] of views) {
        if (!ids.has(id)) {
          disposeView(v);
          views.delete(id);
        }
      }
      for (const d of design.disks) {
        let v = views.get(d.id);
        if (!v) {
          v = createView(d);
          views.set(d.id, v);
        }
        if (!(gizmo.dragging && gizmo.object === v.group) && !anim) placeGroup(v.group, d);
        const part = model.parts.get(d.id);
        if (v.part !== part) setPartGeometry(v, part);
        if (v.color !== d.color || v.view !== prefs.view) {
          v.mesh.material = diskMaterial(d.color);
          v.shadow.material = shadowMaterial(d.color);
          v.color = d.color;
          v.view = prefs.view;
          v.edgeKey = null;
        }
        if (!anim) v.group.visible = !d.hidden;
      }
      updateEdgeStates();
    }
    function updateEdgeStates() {
      for (const d of design.disks) {
        const v = views.get(d.id);
        if (!v) continue;
        const state = d.id === selectedId ? 'selected' : d.id === hoverId ? 'hover' : 'normal';
        const key = state + '|' + d.color + '|' + prefs.view;
        if (v.edgeKey !== key) {
          v.edges.material = edgeMaterial(d.color, state);
          v.edgeKey = key;
        }
      }
    }

    // joint lines (all + the selected disk's, stronger)
    const jointLinesAll = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x292524, transparent: true, opacity: 0.35, depthWrite: false }));
    const jointLinesSel = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x0c0a09, transparent: true, opacity: 0.95, depthWrite: false }));
    jointLinesAll.renderOrder = jointLinesSel.renderOrder = 4;
    sculpture.add(jointLinesAll, jointLinesSel);
    function syncJointLines() {
      const all = [], sel = [];
      for (const j of model.joints) {
        const target = selectedId && (j.a === selectedId || j.b === selectedId) ? sel : all;
        target.push(...j.start, ...j.end);
        // a small tick across the joint at the halfway point
        const nA = model.frames.get(j.a).ez;
        const tick = G.vec.mul(nA, 4);
        target.push(...G.vec.sub(j.mid, tick), ...G.vec.add(j.mid, tick));
      }
      const set = (obj, arr) => {
        obj.geometry.dispose();
        obj.geometry = new THREE.BufferGeometry();
        obj.geometry.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      };
      set(jointLinesAll, all);
      set(jointLinesSel, sel);
      const dark = prefs.view === 'light';
      jointLinesAll.material.color.set(dark ? 0xe7e5e4 : 0x292524);
      jointLinesSel.material.color.set(dark ? 0xffffff : 0x0c0a09);
      jointLinesAll.visible = jointLinesSel.visible = prefs.jointLines && !anim;
    }

    // ------------------------------------------------------------ stage (wall + lamp + spin)
    const shadowM = new THREE.Matrix4();
    const tmpM = new THREE.Matrix4();
    function lampPosition() {
      const a = prefs.lampA * DEG;
      return new THREE.Vector3(Math.sin(a) * prefs.lampD, prefs.lampH, Math.cos(a) * prefs.lampD);
    }
    function updateStage() {
      const gel = prefs.view === 'filter';
      const W = prefs.wallD;
      wall.position.set(0, FLOOR_Y + 1500, -W);
      wallMat.color.set(gel ? 0xe9e4dc : 0x101014);
      const Lp = lampPosition();
      lamp.position.copy(Lp);
      // the lamp aims at the middle of the sculpture; the bright spot is where that ray meets the wall
      const aim = new THREE.Vector3(0, sculptureCenterY(), 0);
      const dir = aim.clone().sub(Lp);
      const t = dir.z < -1e-6 ? (-W + 0.3 - Lp.z) / dir.z : 1;
      const hit = Lp.clone().add(dir.multiplyScalar(t));
      spot.position.copy(hit);
      const r = Math.max(300, Lp.distanceTo(hit) * 0.62);
      spot.scale.set(r, r, 1);
      spotMat.color.set(gel ? 0xfffbf2 : 0xfff3dc);
      spotMat.opacity = gel ? 0.9 : 0.95;
      // shadow projection onto the plane z = -W + 0.6
      const d = W - 0.6, Lx = Lp.x, Ly = Lp.y, Lz = Lp.z;
      const dot = Lz + d;
      shadowM.set(dot, 0, -Lx, -Lx * d, 0, dot, -Ly, -Ly * d, 0, 0, dot - Lz, -Lz * d, 0, 0, -1, dot - d);
      const on = prefs.wall && Lz > -W + 50;
      wall.visible = spot.visible = lamp.visible = shadowGroup.visible = on;
      scene.background = new THREE.Color(gel ? 0xf5f5f4 : 0x0b0b0e);
      floorMat.color.set(gel ? 0xf0eeea : 0x0e0e11);
      grid.material.color.set(gel ? 0xe7e5e4 : 0x3f3f46);
      pedestalMat.color.set(gel ? 0xe2ded7 : 0x18181b);
      rugMat.color.set(gel ? 0x57534e : 0x1c1917);
      plateMat.color.set(gel ? 0xfafaf9 : 0x3f3f46);
      plateEdgeMat.color.set(gel ? 0x78716c : 0xa1a1aa);
    }
    function updateShadows() {
      if (!shadowGroup.visible) return;
      for (const v of views.values()) {
        v.shadow.visible = v.group.visible;
        v.group.updateWorldMatrix(true, false);
        v.shadow.matrix.multiplyMatrices(shadowM, tmpM.copy(v.group.matrixWorld));
        v.shadow.matrixWorldNeedsUpdate = true;
      }
    }
    function sculptureCenterY() {
      if (!design.disks.length) return 150;
      let lo = Infinity, hi = -Infinity;
      for (const d of design.disks) {
        lo = Math.min(lo, d.position[1] - d.radius);
        hi = Math.max(hi, d.position[1] + d.radius);
      }
      return (lo + hi) / 2;
    }

    let spinT = 0;
    function spinAngle(t) {
      if (prefs.spin === 'smooth') return (t * Math.PI * 2) / 14;
      if (prefs.spin === 'stepper') {
        // The Arduino sketch: step(200) then step(-400) at 9 RPM on a 2050-step motor.
        const sps = (9 * 2050) / 60;
        const cycle = 600 / sps;
        const k = Math.floor(t / cycle), tau = t - k * cycle, t1 = 200 / sps;
        const steps = -200 * k + (tau < t1 ? tau * sps : 200 - (tau - t1) * sps);
        return (-steps / 2050) * Math.PI * 2; // positive steps turn clockwise seen from above
      }
      return 0;
    }

    // ------------------------------------------------------------ rebuild
    let needsRebuild = true;
    let panelsDirty = true;
    let lastPanels = 0;
    const requestRebuild = () => (needsRebuild = true);
    function rebuild() {
      model = G.computeModel(design, partCache);
      syncPlate();
      syncViews();
      syncJointLines();
      panelsDirty = true;
    }

    // ------------------------------------------------------------ selection + picking
    function select(id) {
      selectedId = id && diskById(id) ? id : null;
      attachGizmo();
      updateEdgeStates();
      if (model) syncJointLines();
      renderDiskList();
      renderInspector(true);
    }
    function attachGizmo() {
      const v = selectedId && views.get(selectedId);
      if (v && !anim && !(diskById(selectedId) || {}).hidden) gizmo.attach(v.group);
      else gizmo.detach();
    }

    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    function idsAt(x, y) {
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const meshes = [];
      for (const v of views.values()) if (v.group.visible) meshes.push(v.mesh);
      const ids = [];
      for (const h of raycaster.intersectObjects(meshes, false)) if (!ids.includes(h.object.userData.id)) ids.push(h.object.userData.id);
      return ids;
    }
    let down = null;
    renderer.domElement.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY, gizmo: gizmo.axis !== null, button: e.button };
      closePopovers();
    });
    renderer.domElement.addEventListener('pointerup', (e) => {
      if (!down || down.gizmo || down.button !== 0 || gizmo.dragging || anim) return (down = null);
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 4) return;
      const ids = idsAt(e.clientX, e.clientY);
      if (!ids.length) return select(null);
      const k = ids.indexOf(selectedId);
      select(k >= 0 ? ids[(k + 1) % ids.length] : ids[0]); // click again to reach the disk behind
    });
    let hoverQueued = null;
    renderer.domElement.addEventListener('pointermove', (e) => {
      if (e.buttons || gizmo.dragging) return;
      hoverQueued = { x: e.clientX, y: e.clientY };
    });
    renderer.domElement.addEventListener('pointerleave', () => {
      hoverQueued = null;
      setHover(null);
    });
    function processHover() {
      if (!hoverQueued) return;
      const { x, y } = hoverQueued;
      hoverQueued = null;
      const id = gizmo.axis ? null : idsAt(x, y)[0] || null;
      setHover(id, x, y);
    }
    const tooltip = $('#tooltip');
    function setHover(id, x, y) {
      if (id !== hoverId) {
        hoverId = id;
        updateEdgeStates();
      }
      renderer.domElement.style.cursor = id ? 'pointer' : '';
      if (id) {
        const r = viewport.getBoundingClientRect();
        const d = diskById(id);
        tooltip.textContent = `${d.name} · Ø ${L(2 * d.radius, prefs.units === 'in' ? 2 : 0)}`;
        tooltip.style.left = x - r.left + 14 + 'px';
        tooltip.style.top = y - r.top + 12 + 'px';
        tooltip.classList.remove('hidden');
      } else tooltip.classList.add('hidden');
    }

    // ------------------------------------------------------------ gizmo
    let dragging = false;
    gizmo.addEventListener('dragging-changed', (e) => {
      orbit.enabled = !e.value;
      dragging = e.value;
      if (!e.value) {
        commit();
        panelsDirty = true;
      }
    });
    gizmo.addEventListener('objectChange', () => {
      const d = selectedDisk();
      const g = gizmo.object;
      if (!d || !g) return;
      d.position = [round(g.position.x), round(g.position.y), round(g.position.z)];
      d.rotation = [round(g.rotation.x / DEG), round(g.rotation.y / DEG), round(g.rotation.z / DEG)];
      requestRebuild();
    });
    function applyGizmoPrefs() {
      gizmo.setMode(prefs.tool);
      gizmo.setSpace(prefs.space);
      gizmo.setTranslationSnap(prefs.snap ? 5 : null);
      gizmo.setRotationSnap(prefs.snap ? 15 * DEG : null);
      $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === prefs.tool)));
      $('#tool-space').textContent = prefs.space === 'local' ? 'Local' : 'World';
      $('#tool-snap').setAttribute('aria-pressed', String(prefs.snap));
    }

    // ------------------------------------------------------------ camera framing
    let camTween = null;
    function frame(ids) {
      const list = (ids && ids.length ? ids.map(diskById).filter(Boolean) : design.disks).filter((d) => !d.hidden);
      const center = new THREE.Vector3();
      let radius = 160;
      if (list.length) {
        const pts = list.map((d) => sculpture.localToWorld(new THREE.Vector3(...d.position)));
        pts.forEach((p) => center.add(p));
        center.multiplyScalar(1 / pts.length);
        radius = Math.max(...list.map((d, i) => pts[i].distanceTo(center) + d.radius), 40);
      } else center.set(0, 150, 0);
      const dir = camera.position.clone().sub(orbit.target).normalize();
      const dist = (radius / Math.sin((camera.fov * DEG) / 2)) * 1.08;
      camTween = { t0: performance.now(), p0: camera.position.clone(), q0: orbit.target.clone(), p1: center.clone().add(dir.multiplyScalar(dist)), q1: center };
    }
    function updateCamTween(now) {
      if (!camTween) return;
      const k = clamp((now - camTween.t0) / 380, 0, 1);
      const e = 1 - Math.pow(1 - k, 3);
      camera.position.lerpVectors(camTween.p0, camTween.p1, e);
      orbit.target.lerpVectors(camTween.q0, camTween.q1, e);
      if (k >= 1) camTween = null;
    }

    // ------------------------------------------------------------ assembly playback
    let anim = null;
    function playAssembly() {
      if (anim) return stopAssembly();
      if (!model || !model.assembly.steps.length) return;
      prefs.spin === 'off' || setSpin('off');
      anim = { t0: performance.now(), steps: model.assembly.steps, per: 1150 };
      gizmo.detach();
      syncJointLines();
      $('#btn-play').lastChild.textContent = ' Stop';
    }
    function stopAssembly() {
      anim = null;
      plate.visible = true;
      plate.position.set(0, 0, 0);
      for (const d of design.disks) {
        const v = views.get(d.id);
        if (!v) continue;
        placeGroup(v.group, d);
        v.group.visible = !d.hidden;
      }
      attachGizmo();
      syncJointLines();
      $('#btn-play').lastChild.textContent = ' Play';
    }
    function updateAssembly(now) {
      if (!anim) return;
      const t = now - anim.t0;
      const k = Math.floor(t / anim.per);
      if (k >= anim.steps.length + 1) return stopAssembly();
      anim.steps.forEach((s, i) => {
        if (s.id === BASE_ID) {
          plate.position.set(0, 0, 0);
          plate.visible = i <= k;
          if (i === k && s.dir) {
            const e = 1 - Math.pow(1 - clamp((t - k * anim.per) / (anim.per * 0.8), 0, 1), 3);
            plate.position.set(...s.dir.map((c) => -c * 140 * (1 - e)));
          }
          return;
        }
        const v = views.get(s.id), d = diskById(s.id);
        if (!v || !d) return;
        placeGroup(v.group, d);
        v.group.visible = i <= k && !d.hidden;
        if (i === k && s.dir) {
          const f = clamp((t - k * anim.per) / (anim.per * 0.8), 0, 1);
          const e = 1 - Math.pow(1 - f, 3);
          const dist = d.radius * 1.7 + 30;
          v.group.position.x -= s.dir[0] * dist * (1 - e);
          v.group.position.y -= s.dir[1] * dist * (1 - e);
          v.group.position.z -= s.dir[2] * dist * (1 - e);
        }
      });
    }

    // ------------------------------------------------------------ editing actions
    function uniqueName(prefix) {
      const used = new Set(design.disks.map((d) => d.name));
      let n = 1;
      while (used.has(prefix + n)) n++;
      return prefix + n;
    }
    function addDisk(colorKey) {
      const c = G.COLOR_BY_KEY[colorKey];
      const r = clamp(prefs.addDiameter / 2, 2.5, 2000);
      const k = design.disks.length;
      const target = sculpture.worldToLocal(orbit.target.clone());
      const ang = k * 2.39996;
      const pos = [round(target.x + Math.cos(ang) * 35, 0), round(Math.max(r * 0.6, target.y + Math.sin(ang) * 35), 0), round(target.z, 0)];
      const rnd = (a, b) => round(a + Math.random() * (b - a), 0);
      const d = { id: newId(), name: uniqueName(c.short), color: colorKey, radius: r, position: pos, rotation: [rnd(-40, 40), rnd(0, 180), rnd(-20, 20)] };
      design.disks.push(d);
      rebuild();
      select(d.id);
      commit();
      toast(`Added ${d.name}. Drag the gizmo to cross it with other disks`);
    }
    function deleteDisk(id) {
      const d = diskById(id);
      if (!d) return;
      design.disks = design.disks.filter((x) => x.id !== id);
      for (const k of Object.keys(design.joints)) if (k.split('|').includes(id)) delete design.joints[k];
      if (selectedId === id) selectedId = null;
      rebuild();
      select(null);
      commit();
      toast(`Deleted ${d.name}. Press ⌘Z / Ctrl+Z to undo`);
    }
    function duplicateDisk(id) {
      const d = diskById(id);
      if (!d) return;
      const F = G.diskFrame(d);
      const off = d.radius * 0.5 + 10;
      const copy = clone(d);
      copy.id = newId();
      copy.name = uniqueName(G.COLOR_BY_KEY[d.color].short);
      copy.position = d.position.map((v, i) => round(v + F.ex[i] * off + F.ey[i] * off * 0.4, 1));
      copy.hidden = false;
      design.disks.push(copy);
      rebuild();
      select(copy.id);
      commit();
    }
    function orient(kind) {
      const d = selectedDisk();
      if (!d) return;
      if (kind === 'upright') d.rotation = [0, 0, 0];
      else if (kind === 'side') d.rotation = [0, 90, 0];
      else if (kind === 'flat') d.rotation = [-90, 0, 0];
      else if (kind === 'camera') {
        const dir = camera.position.clone().sub(orbit.target).normalize();
        dir.applyQuaternion(sculpture.getWorldQuaternion(new THREE.Quaternion()).invert());
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
        d.rotation = [round(e.x / DEG, 1), round(e.y / DEG, 1), round(e.z / DEG, 1)];
      } else if (kind === 'floor') {
        // lower the disk until its lowest point touches the floor of a base groove
        const F = G.diskFrame(d);
        const ny = Math.abs(F.ez[1]);
        const b = G.normalizeBase(design.base);
        d.position[1] = round(b.floor - b.height - G.lowestOffset(d, F) + (G.thicknessOf(d, design.fab) / 2) * ny, 2);
      }
      rebuild();
      commit();
      renderInspector(true);
    }
    function flipJoint(key) {
      if (design.joints[key]) delete design.joints[key];
      else design.joints[key] = { flip: true };
      rebuild();
      commit();
    }
    function setDesign(next, message) {
      design = next;
      selectedId = null;
      commit();
      afterDesignSwap();
      if (message) toast(message);
    }
    function afterDesignSwap() {
      if (anim) stopAssembly();
      rebuild();
      select(selectedId);
      renderSettings();
      updateStage();
    }

    // ------------------------------------------------------------ panels
    /** "3.00 mm", or the range in use when each colour has its own thickness. */
    function thicknessSummary(fmt) {
      const f = design.fab;
      if (!f.perColor) return fmt(f.thickness);
      const ts = [...new Set(design.disks.map((d) => G.thicknessOf(d, f)))].sort((a, b) => a - b);
      if (ts.length <= 1) return fmt(ts.length ? ts[0] : f.thickness);
      return `${fmt(ts[0])}–${fmt(ts[ts.length - 1])} (per colour)`;
    }
    // one thickness field per colour (used when "Thickness per colour" is on)
    $('#percolor-rows').innerHTML = G.COLORS.map(
      (c) => `<label class="flex items-center gap-2">
        <span class="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/10" style="background:${c.hex}"></span>
        <span class="min-w-0 flex-1 leading-tight">
          <span class="block truncate text-[12px] text-stone-700">${c.label}</span>
          <span class="block text-[10px] tabular-nums text-stone-400" data-ct-count="${c.key}"></span>
        </span>
        <input class="field w-24 shrink-0 text-right" type="number" min="0.05" step="0.1" data-len data-ct="${c.key}" aria-label="${c.label} thickness" />
        <span class="unit-label w-6 shrink-0 text-[12px] text-stone-400">mm</span>
      </label>`
    ).join('');

    function renderSwatches() {
      $('#add-swatches').innerHTML = G.COLORS.map(
        (c, i) => `<button class="swatch h-9 w-9 shrink-0" style="background:${c.hex}" data-add="${c.key}" title="Add a ${c.label.toLowerCase()} disk (${i + 1})" aria-label="Add a ${c.label.toLowerCase()} disk"><span class="swatch-key">${i + 1}</span></button>`
      ).join('');
      $('#insp-colors').innerHTML = G.COLORS.map((c) => `<button class="swatch h-8 w-8 shrink-0" style="background:${c.hex}" data-recolor="${c.key}" title="${c.label}" aria-label="${c.label}" aria-pressed="false"></button>`).join('');
      $('#insp-shapes').innerHTML = G.SHAPES.map(
        (s) => `<button class="tool h-9 w-full min-w-0 px-0" data-shape="${s.key}" title="${s.label}${s.key === 'custom' ? ': load your own outline' : ''}" aria-label="${s.label}" aria-pressed="false">${shapeIcon(s.key)}</button>`
      ).join('');
    }
    /** Small outline icon of a shape (unit outline, y up). */
    function shapeIcon(key, pts, holes) {
      const wrap = (inner) => `<svg class="h-5 w-5" viewBox="-1.1 -1.1 2.2 2.2" fill="none" stroke="currentColor" stroke-width="0.13" stroke-linejoin="round">${inner}</svg>`;
      if (key === 'circle') return wrap('<circle r="1"/>');
      if (key === 'custom' && !pts) return wrap('<path d="M-0.15 -1C0.55 -1.05 1 -0.5 0.85 0.15 0.7 0.85 0.05 1.05 -0.5 0.8 -1.05 0.5 -1 -0.2 -0.75 -0.55" stroke-dasharray="0.32 0.22"/><path d="M0 0.45V-0.4M-0.32 -0.1 0 -0.42 0.32 -0.1"/>');
      const poly = pts || G.unitShape({ shape: key });
      const ring = (r) => `M${r.map((p) => `${round(p[0], 3)} ${round(-p[1], 3)}`).join('L')}Z`;
      return wrap(`<path d="${[poly].concat(holes || []).map(ring).join('')}"/>`);
    }

    function issuesByDisk() {
      const map = new Map();
      for (const is of model.issues) for (const id of is.disks) {
        const lvl = map.get(id);
        if (lvl !== 'error') map.set(id, is.level === 'error' ? 'error' : lvl || is.level);
      }
      for (const b of model.assembly.blocked) map.set(b.id, map.get(b.id) === 'error' ? 'error' : 'warn');
      return map;
    }

    function renderDiskList() {
      if (!model) return;
      const issues = issuesByDisk();
      const counts = new Map();
      for (const j of model.joints) {
        counts.set(j.a, (counts.get(j.a) || 0) + 1);
        counts.set(j.b, (counts.get(j.b) || 0) + 1);
      }
      $('#disk-count').textContent = design.disks.length ? `${design.disks.length}` : '';
      if (!design.disks.length) {
        $('#disk-list').innerHTML = '<li class="rounded-md border border-dashed border-stone-300 px-3 py-4 text-center text-[12px] text-stone-400">No disks yet</li>';
        return;
      }
      $('#disk-list').innerHTML = design.disks
        .map((d) => {
          const c = G.COLOR_BY_KEY[d.color];
          const n = counts.get(d.id) || 0;
          const lvl = issues.get(d.id);
          const badge = lvl ? `<span class="h-1.5 w-1.5 shrink-0 rounded-full ${lvl === 'error' ? 'bg-red-500' : 'bg-amber-400'}" title="See checks"></span>` : '';
          return `<li class="disk-row group flex items-center rounded-md ${d.id === selectedId ? '' : 'hover:bg-stone-100'}" aria-selected="${d.id === selectedId}">
            <button class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[13px]" data-select="${d.id}">
              <span class="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/10" style="background:${c.hex};${d.hidden ? 'opacity:.3' : ''}"></span>
              <span class="truncate font-medium ${d.hidden ? 'opacity-50' : ''}">${esc(d.name)}</span>
              <span class="muted shrink-0 text-[12px] tabular-nums text-stone-400">Ø ${toUnit(2 * d.radius)}</span>
              ${badge}
              <span class="muted ml-auto shrink-0 text-[11px] tabular-nums text-stone-400">${n ? n + ' slot' + (n > 1 ? 's' : '') : 'no slots'}</span>
            </button>
            <button class="muted mr-1 rounded p-1 text-stone-400 opacity-0 transition hover:text-stone-900 group-hover:opacity-100 ${d.hidden ? 'opacity-100' : ''}" data-vis="${d.id}" title="${d.hidden ? 'Show' : 'Hide'} in the view (still exported)">
              ${d.hidden
                ? '<svg class="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 3l14 14M8.5 8.6a2 2 0 0 0 2.9 2.8M6.2 6.3C4.2 7.5 2.8 10 2.8 10s2.6 5 7.2 5c1.3 0 2.4-.3 3.4-.9M10 5c4.6 0 7.2 5 7.2 5s-.6 1.2-1.7 2.4"/></svg>'
                : '<svg class="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2.8 10S5.4 5 10 5s7.2 5 7.2 5-2.6 5-7.2 5-7.2-5-7.2-5Z"/><circle cx="10" cy="10" r="2.2"/></svg>'}
            </button>
          </li>`;
        })
        .join('');
    }

    const setVal = (sel, v) => {
      const el = $(sel);
      if (el && document.activeElement !== el) el.value = v;
    };

    function jointCard(j, forId) {
      const other = j.a === forId ? j.b : j.a;
      const oc = colorOf(other);
      const isA = j.a === forId;
      const myLen = isA ? j.slotLenA : j.slotLenB;
      const fab = model.fab;
      const width = fab.slotMode === 'straight' ? (isA ? j.widthStraightA : j.widthStraightB) : isA ? j.widthFaceA : j.widthFaceB;
      const warn = model.issues.filter((is) => is.joint === j.key);
      return `<li class="rounded-lg border ${warn.some((w) => w.level === 'error') ? 'border-red-200 bg-red-50/40' : warn.length ? 'border-amber-200 bg-amber-50/40' : 'border-stone-200'} p-2">
        <div class="flex items-center gap-2">
          <span class="h-3 w-3 shrink-0 rounded-full ring-1 ring-black/10" style="background:${oc.hex}"></span>
          <button class="text-[13px] font-semibold text-stone-900 hover:underline" data-select="${other}">${esc(nameOf(other))}</button>
          <span class="text-[12px] tabular-nums text-stone-500">${j.angle.toFixed(1)}°</span>
          <button class="btn-ghost ml-auto px-1.5 py-0.5 text-[11px]" data-flip="${j.key}" title="Swap which side of the joint each disk is slotted from">
            <svg class="h-3.5 w-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v13M3 6l3-3 3 3M14 17V4M11 14l3 3 3-3"/></svg>
            Flip${j.flipped ? 'ped' : ''}
          </button>
        </div>
        <div class="mt-1.5 grid grid-cols-3 gap-1 text-[11px] leading-tight text-stone-500">
          <span>slot<br><b class="font-semibold tabular-nums text-stone-800">${L(myLen)}</b></span>
          <span>width<br><b class="font-semibold tabular-nums text-stone-800">${L(width)}</b></span>
          <span>${fab.slotMode === 'angled' ? 'wall lean' : 'cut'}<br><b class="font-semibold tabular-nums text-stone-800">${fab.slotMode === 'angled' ? j.bevel.toFixed(1) + '°' : 'straight'}</b></span>
        </div>
        ${warn.map((w) => `<p class="mt-1.5 text-[11px] leading-snug ${w.level === 'error' ? 'text-red-700' : 'text-amber-700'}">${esc(w.text)}</p>`).join('')}
      </li>`;
    }

    function seatCard(st) {
      const B = model.base;
      const depth = Math.min(st.depth, B.height - B.floor);
      return `<li class="rounded-lg border border-stone-200 bg-stone-50 p-2">
        <div class="flex items-center gap-2">
          <span class="h-3 w-3 shrink-0 rounded-sm bg-stone-400 ring-1 ring-black/10"></span>
          <span class="text-[13px] font-semibold text-stone-900">Base groove</span>
          <span class="text-[12px] text-stone-500">lowers in along its own plane</span>
        </div>
        <div class="mt-1.5 grid grid-cols-3 gap-1 text-[11px] leading-tight text-stone-500">
          <span>sits<br><b class="font-semibold tabular-nums text-stone-800">${L(depth)}</b> deep</span>
          <span>${st.crop ? 'cropped' : 'bottom'}<br><b class="font-semibold tabular-nums text-stone-800">${st.crop ? L(st.cropDepth) : G.unitShape(diskById(st.id) || {}) ? 'shaped' : 'curved'}</b></span>
          <span>${st.crop ? 'flat edge' : 'floor gap'}<br><b class="font-semibold tabular-nums text-stone-800">${st.crop ? L(st.flat) : L(B.height - B.floor - st.depth)}</b></span>
        </div>
      </li>`;
    }

    let lastPreviewKey = '';
    function renderInspector(force) {
      const d = selectedDisk();
      $('#inspector').classList.toggle('hidden', !d);
      if (!d || !model) return;
      const c = G.COLOR_BY_KEY[d.color];
      $('#insp-dot').style.background = c.hex;
      $('#insp-thick').classList.toggle('hidden', !design.fab.perColor);
      $('#insp-thick').textContent = design.fab.perColor ? `${c.label} sheets are ${L(G.thicknessOf(d, design.fab))} thick (set per colour under Material & slots).` : '';
      setVal('#insp-name', d.name);
      $$('[data-recolor]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.recolor === d.color)));
      const shape = G.unitShape(d) ? d.shape : 'circle';
      $$('[data-shape]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.shape === shape)));
      const customBtn = $('[data-shape="custom"]');
      if (customBtn) customBtn.innerHTML = shapeIcon('custom', shape === 'custom' ? d.custom.pts : null, shape === 'custom' ? G.unitHoles(d) : null);
      $('#insp-star').classList.toggle('hidden', shape !== 'star');
      if (shape === 'star') {
        const s = d.star || G.DEFAULT_STAR;
        setVal('#insp-star-points', s.points);
        setVal('#insp-star-inner', Math.round(s.inner * 100));
      }
      $('#insp-custom').classList.toggle('hidden', shape !== 'custom');
      if (shape === 'custom') {
        const nh = G.unitHoles(d).length;
        $('#insp-custom-name').textContent = `“${d.custom.name}” · ${d.custom.pts.length} points${nh ? ` · ${nh} hole${nh > 1 ? 's' : ''}` : ''}`;
      }
      $('#insp-diameter-label').textContent = shape === 'circle' ? 'Diameter' : 'Size Ø';
      $('#insp-diameter-note').classList.toggle('hidden', shape === 'circle');
      setVal('#insp-diameter', toUnit(2 * d.radius));
      ['px', 'py', 'pz'].forEach((k, i) => setVal('#insp-' + k, toUnit(d.position[i])));
      ['rx', 'ry', 'rz'].forEach((k, i) => setVal('#insp-' + k, round(d.rotation[i], 2)));
      const mine = model.joints.filter((j) => j.a === d.id || j.b === d.id);
      const seat = model.base.seats.find((st) => st.id === d.id);
      $('#insp-joint-count').textContent = mine.length + (seat ? 1 : 0) ? `${mine.length + (seat ? 1 : 0)}` : '';
      $('#insp-joints').innerHTML = mine.length || seat
        ? (seat ? seatCard(seat) : '') + mine.map((j) => jointCard(j, d.id)).join('')
        : '<li class="rounded-md border border-dashed border-stone-300 px-3 py-3 text-center text-[12px] text-stone-400">Not crossing any disk yet. Move it into another disk.</li>';
      const part = model.parts.get(d.id);
      const key = part.sig + '|' + d.name + '|' + d.color + '|' + mine.map((j) => nameOf(j.a === d.id ? j.b : j.a)).join();
      if (force || key !== lastPreviewKey) {
        lastPreviewKey = key;
        const tint = 'rgba(' + hexRGB(c.hex).map((v) => Math.round(255 - (255 - v * 255) * 0.28)).join(',') + ',1)';
        $('#insp-preview').innerHTML = X.partSVG(part, d, model, design, { preview: true, fill: tint, stroke: '#292524' });
      }
    }

    function renderOverview() {
      const n = design.disks.length;
      let top = 0;
      for (const d of design.disks) top = Math.max(top, d.position[1] + d.radius);
      const stat = (label, value) => `<div class="rounded-lg bg-stone-50 px-2.5 py-2"><dt class="text-[11px] text-stone-500">${label}</dt><dd class="text-[17px] font-semibold tabular-nums text-stone-900">${value}</dd></div>`;
      $('#stats').innerHTML = stat('Disks', n) + stat('Joints', model.joints.length) + stat('Height', n ? L(top, 0) : '—');
      $('#empty-hint').classList.toggle('hidden', n > 0);
    }

    function diskChip(id) {
      const c = colorOf(id);
      if (id === BASE_ID) return `<span class="inline-flex items-center gap-1 rounded bg-white px-1 font-semibold text-stone-900 ring-1 ring-stone-200"><span class="h-2 w-2 rounded-sm" style="background:${c.hex}"></span>Base</span>`;
      return `<button class="inline-flex items-center gap-1 rounded bg-white px-1 font-semibold text-stone-900 ring-1 ring-stone-200 hover:ring-stone-400" data-select="${id}"><span class="h-2 w-2 rounded-full" style="background:${c.hex}"></span>${esc(nameOf(id))}</button>`;
    }

    function renderChecks() {
      const rows = [];
      const A = model.assembly;
      for (const is of model.issues) {
        rows.push({ level: is.level, html: `${is.disks.map(diskChip).join(' & ')} ${esc(is.text)}.` });
      }
      for (const b of A.blocked) {
        rows.push({ level: 'warn', html: `${diskChip(b.id)} would have to slide two different ways to join ${b.partners.map(diskChip).join(' and ')}. Halving joints can’t close a loop, so move or flip one of those joints, or plan to split the disk.` });
      }
      for (const id of A.loose) rows.push({ level: 'info', html: `${diskChip(id)} doesn’t cross any other disk, so it would need tape or glue.` });
      rows.sort((a, b) => ['error', 'warn', 'info'].indexOf(a.level) - ['error', 'warn', 'info'].indexOf(b.level));
      $('#check-count').textContent = rows.length ? `${rows.length}` : '';
      const icon = {
        error: '<span class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-red-100 text-[10px] font-bold text-red-700">!</span>',
        warn: '<span class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-amber-100 text-[10px] font-bold text-amber-700">!</span>',
        info: '<span class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-stone-100 text-[10px] font-bold text-stone-500">i</span>',
      };
      $('#checks').innerHTML = rows.length
        ? rows.map((r) => `<li class="flex gap-2 text-[12px] leading-snug text-stone-600">${icon[r.level]}<span>${r.html}</span></li>`).join('')
        : `<li class="flex gap-2 text-[12px] text-stone-600"><span class="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full bg-emerald-100 text-[10px] font-bold text-emerald-700">✓</span>${design.disks.length ? 'Every crossing has a clean slot pair.' : 'Nothing to check yet.'}</li>`;
    }

    function renderAssembly() {
      const A = model.assembly;
      const n = design.disks.length;
      $('#assembly-summary').innerHTML = !n
        ? 'Add disks to see a build order.'
        : A.ok
          ? model.joints.length || model.base.seats.length
            ? 'Each halving joint only goes together one way, sliding along the joint line, and each disk lowers into its base groove along its own plane. This order works for every slot:'
            : 'No joints yet.'
          : '<span class="text-amber-700">No order closes every joint. The order below stops where a disk gets stuck (see checks).</span>';
      $('#btn-play').disabled = !A.steps.length || !(model.joints.length || model.base.seats.length);
      $('#assembly').innerHTML = A.steps
        .map((s, i) => {
          const how = !s.via.length ? (i === 0 ? 'start here' : 'start a new group') : `onto ${s.via.map((id) => esc(nameOf(id))).join(' + ')}, moving ${X.describeDir(s.dir)}`;
          return `<li class="flex items-baseline gap-2 text-[12px] text-stone-600"><span class="w-4 shrink-0 text-right tabular-nums text-stone-400">${i + 1}</span><button class="shrink-0" data-select="${s.id}"><span class="mr-1 inline-block h-2 w-2 rounded-full" style="background:${colorOf(s.id).hex}"></span><b class="font-semibold text-stone-900 hover:underline">${esc(nameOf(s.id))}</b></button><span class="min-w-0">${how}</span></li>`;
        })
        .concat(A.blocked.map((b) => `<li class="flex items-baseline gap-2 text-[12px] text-red-700"><span class="w-4 shrink-0 text-right">✕</span><button data-select="${b.id}"><b class="font-semibold hover:underline">${esc(nameOf(b.id))}</b></button><span>blocked</span></li>`))
        .join('');
    }

    function renderAllJoints() {
      $('#joint-count').textContent = model.joints.length ? `${model.joints.length}` : '';
      $('#joints-all').innerHTML = model.joints.length
        ? model.joints
            .map((j) => `<li class="flex items-center gap-2 text-[12px] text-stone-600">
              ${diskChip(j.a)}<span class="text-stone-400">×</span>${diskChip(j.b)}
              <span class="tabular-nums">${j.angle.toFixed(1)}°</span>
              <span class="tabular-nums text-stone-400">${L(j.overlap, prefs.units === 'in' ? 2 : 0)}</span>
              <button class="btn-ghost ml-auto px-1.5 py-0.5 text-[11px]" data-flip="${j.key}" title="Swap which side each disk is slotted from">Flip${j.flipped ? 'ped' : ''}</button>
            </li>`)
            .join('')
        : '<li class="text-[12px] text-stone-400">Joints appear wherever two disks cross.</li>';
    }

    function renderBaseInfo() {
      const B = model.base, n = B.seats.length, cropped = B.seats.filter((st) => st.crop).length;
      $('#base-info').innerHTML = n
        ? `Grooves ${L(B.height - B.floor)} deep over a ${L(B.floor)} floor. <b class="font-semibold text-stone-700">${n} disk${n === 1 ? '' : 's'}</b> seated${cropped ? `, ${cropped} cropped flat at the groove floor` : ''}.`
        : 'No disk reaches into the plate yet. Lower a disk below the turntable top (or use “Seat in base”) to cut a groove for it.';
    }

    function renderStatus() {
      const errors = model.issues.filter((i) => i.level === 'error').length;
      const warns = model.issues.filter((i) => i.level === 'warn').length + model.assembly.blocked.length;
      const n = design.disks.length;
      let html = `${n} disk${n === 1 ? '' : 's'} · ${model.joints.length} joint${model.joints.length === 1 ? '' : 's'}`;
      if (errors) html += ` · <span class="text-red-600">${errors} problem${errors > 1 ? 's' : ''}</span>`;
      if (warns) html += ` · <span class="text-amber-600">${warns} warning${warns > 1 ? 's' : ''}</span>`;
      if (!errors && !warns && n) html += ' · <span class="text-emerald-600">ready to cut</span>';
      $('#status').innerHTML = html;
    }

    function renderPanels() {
      if (!model) return;
      panelsDirty = false;
      lastPanels = performance.now();
      renderDiskList();
      renderInspector(false);
      renderOverview();
      renderChecks();
      renderAssembly();
      renderAllJoints();
      renderBaseInfo();
      renderStatus();
    }

    // ------------------------------------------------------------ settings panel
    function renderSettings() {
      const f = design.fab;
      const ts = f.perColor ? G.COLORS.map((c) => G.thicknessOf({ color: c.key }, f)) : [f.thickness];
      const mat = ts.every((t) => Math.abs(t - ts[0]) < 1e-6) ? MATERIALS.find((m) => m.t != null && Math.abs(m.t - ts[0]) < 1e-6) : null;
      $('#set-percolor').checked = !!f.perColor;
      $('#thickness-all').classList.toggle('hidden', !!f.perColor);
      $('#percolor-rows').classList.toggle('hidden', !f.perColor);
      for (const c of G.COLORS) {
        setVal(`[data-ct="${c.key}"]`, toUnit(G.thicknessOf({ color: c.key }, f)));
        const n = design.disks.filter((d) => d.color === c.key).length;
        $(`[data-ct-count="${c.key}"]`).textContent = n ? `${n} disk${n > 1 ? 's' : ''}` : 'not used';
      }
      $('#set-material').innerHTML = MATERIALS.map((m) => `<option value="${m.key}">${m.label}</option>`).join('');
      $('#set-material').value = mat ? mat.key : 'custom';
      setVal('#set-thickness', toUnit(f.thickness));
      setVal('#set-clearance', toUnit(f.clearance));
      setVal('#set-depth', toUnit(f.depthAllowance));
      $$('[data-slot]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.slot === f.slotMode)));
      $('#slot-help').textContent =
        f.slotMode === 'angled'
          ? 'Slot walls lean to match the disk that crosses them, so joints stay snug at any angle. On cut sheets, a dashed blue line marks where each slot comes out on the bottom face.'
          : 'Slots are cut straight through and widened just enough for an angled disk to pass. Best for a laser; the fit gets looser at shallow angles.';
      const B = Object.assign({}, G.DEFAULT_BASE, design.base);
      setVal('#set-base-d', toUnit(B.diameter));
      setVal('#set-base-h', toUnit(B.height));
      setVal('#set-base-f', toUnit(B.floor));
      $('#set-segments').value = f.segments;
      $('#seg-label').textContent = `${f.segments} segments`;
      $('#set-sheet').innerHTML = SHEETS.map((s) => `<option value="${s.key}">${s.label}</option>`).join('');
      $('#set-sheet').value = prefs.sheet;
      $('#sheet-custom').classList.toggle('hidden', prefs.sheet !== 'custom');
      setVal('#set-sheet-w', toUnit(prefs.sheetW));
      setVal('#set-sheet-h', toUnit(prefs.sheetH));
      $('#set-labels').checked = prefs.labels;
      setVal('#add-diameter', toUnit(prefs.addDiameter));
      $$('[data-units]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.units === prefs.units)));
      $$('.unit-label').forEach((el) => (el.textContent = prefs.units));
      $$('input[data-len]').forEach((el) => {
        if (!el.dataset.stepMm) el.dataset.stepMm = el.getAttribute('step') || '1';
        el.step = prefs.units === 'in' ? 'any' : el.dataset.stepMm;
      });
      // stage
      $('#set-wall').checked = prefs.wall;
      $('#set-jointlines').checked = prefs.jointLines;
      $('#set-lamp-h').value = prefs.lampH;
      $('#set-lamp-d').value = prefs.lampD;
      $('#set-lamp-a').value = prefs.lampA;
      $('#set-wall-d').value = prefs.wallD;
      $('#lbl-lamp-h').textContent = L(prefs.lampH, 0);
      $('#lbl-lamp-d').textContent = L(prefs.lampD, 0);
      $('#lbl-lamp-a').textContent = prefs.lampA + '°';
      $('#lbl-wall-d').textContent = L(prefs.wallD, 0);
      $$('[data-spin]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.spin === prefs.spin)));
      $$('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === prefs.view)));
      applyGizmoPrefs();
    }
    const savePrefs = () => save(STORE_PREFS, prefs);
    function setSpin(mode) {
      prefs.spin = mode;
      spinT = 0;
      turntable.rotation.y = 0;
      savePrefs();
      renderSettings();
    }

    function fabChanged() {
      rebuild();
      renderSettings();
      commit();
    }

    // ------------------------------------------------------------ input bindings
    function bindNumber(sel, apply, opts = {}) {
      const el = $(sel);
      el.addEventListener('input', () => {
        const v = parseFloat(el.value);
        if (!isFinite(v)) return;
        apply(v);
        if (!opts.noRebuild) requestRebuild();
      });
      el.addEventListener('change', () => {
        commit();
        renderSettings();
        renderInspector(true);
      });
    }

    // selection fields
    bindNumber('#insp-diameter', (v) => {
      const d = selectedDisk();
      if (d) d.radius = clamp(fromUnit(v) / 2, 2.5, 2000);
    });
    ['px', 'py', 'pz'].forEach((k, i) =>
      bindNumber('#insp-' + k, (v) => {
        const d = selectedDisk();
        if (d) d.position[i] = round(fromUnit(v), 3);
      })
    );
    ['rx', 'ry', 'rz'].forEach((k, i) =>
      bindNumber('#insp-' + k, (v) => {
        const d = selectedDisk();
        if (d) d.rotation[i] = round(v, 3);
      })
    );
    $('#insp-name').addEventListener('input', (e) => {
      const d = selectedDisk();
      if (!d) return;
      const v = e.target.value.trim().slice(0, 16);
      if (v) d.name = v;
      panelsDirty = true;
    });
    $('#insp-name').addEventListener('change', () => commit());
    $('#insp-name').addEventListener('keydown', (e) => e.key === 'Enter' && e.target.blur());

    // scrub labels: drag horizontally to change a value (Shift ×10, Alt ×0.1)
    $$('[data-scrub]').forEach((label) => {
      const field = { diameter: '#insp-diameter', px: '#insp-px', py: '#insp-py', pz: '#insp-pz', rx: '#insp-rx', ry: '#insp-ry', rz: '#insp-rz' }[label.dataset.scrub];
      const input = $(field);
      let start = null;
      label.addEventListener('pointerdown', (e) => {
        if (!selectedDisk()) return;
        start = { x: e.clientX, v: parseFloat(input.value) || 0 };
        label.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      label.addEventListener('pointermove', (e) => {
        if (!start) return;
        let step = parseFloat(label.dataset.step) || 1;
        if (input.hasAttribute('data-len') && prefs.units === 'in') step /= 25.4;
        if (e.shiftKey) step *= 10;
        if (e.altKey) step *= 0.1;
        const v = start.v + Math.round((e.clientX - start.x) / 2) * step;
        input.value = prefs.units === 'in' && input.hasAttribute('data-len') ? round(v, 3) : round(v, 2);
        input.dispatchEvent(new Event('input'));
      });
      const end = () => {
        if (!start) return;
        start = null;
        commit();
        renderInspector(true);
      };
      label.addEventListener('pointerup', end);
      label.addEventListener('pointercancel', end);
    });

    // material + slots
    $('#set-material').addEventListener('change', (e) => {
      const m = MATERIALS.find((x) => x.key === e.target.value);
      if (!m || m.t == null) return;
      design.fab.thickness = m.t;
      design.fab.clearance = m.clr;
      // a preset sets every colour at once
      if (design.fab.perColor) design.fab.colorThickness = Object.fromEntries(G.COLORS.map((c) => [c.key, m.t]));
      fabChanged();
    });
    bindNumber('#set-thickness', (v) => (design.fab.thickness = clamp(fromUnit(v), 0.05, 50)));
    for (const c of G.COLORS) {
      bindNumber(`[data-ct="${c.key}"]`, (v) => {
        design.fab.colorThickness = Object.assign({}, design.fab.colorThickness, { [c.key]: clamp(fromUnit(v), 0.05, 50) });
      });
    }
    $('#set-percolor').addEventListener('change', (e) => {
      const f = design.fab;
      f.perColor = e.target.checked;
      // start every colour from the current thickness the first time
      if (f.perColor && !f.colorThickness) f.colorThickness = Object.fromEntries(G.COLORS.map((c) => [c.key, f.thickness]));
      fabChanged();
      toast(f.perColor ? 'Each colour now has its own thickness. Slots follow the disk that passes through them' : 'All colours use one thickness again');
    });
    // Store what was typed; the model clamps floor < height when it builds.
    const baseField = (key, min, max) => (v) => {
      design.base = Object.assign({}, G.DEFAULT_BASE, design.base, { [key]: clamp(fromUnit(v), min, max) });
    };
    bindNumber('#set-base-d', baseField('diameter', 20, 3000));
    bindNumber('#set-base-h', baseField('height', 1, 300));
    bindNumber('#set-base-f', baseField('floor', 0.2, 299));
    bindNumber('#set-clearance', (v) => (design.fab.clearance = clamp(fromUnit(v), -3, 5)));
    bindNumber('#set-depth', (v) => (design.fab.depthAllowance = clamp(fromUnit(v), 0, 20)));
    $$('[data-slot]').forEach((b) =>
      b.addEventListener('click', () => {
        design.fab.slotMode = b.dataset.slot;
        fabChanged();
      })
    );
    $('#set-segments').addEventListener('input', (e) => {
      design.fab.segments = +e.target.value;
      $('#seg-label').textContent = `${design.fab.segments} segments`;
      requestRebuild();
    });
    $('#set-segments').addEventListener('change', () => commit());
    $('#set-sheet').addEventListener('change', (e) => {
      prefs.sheet = e.target.value;
      const s = SHEETS.find((x) => x.key === prefs.sheet);
      if (s && s.w) {
        prefs.sheetW = s.w;
        prefs.sheetH = s.h;
      }
      savePrefs();
      renderSettings();
    });
    bindNumber('#set-sheet-w', (v) => (prefs.sheetW = clamp(fromUnit(v), 20, 5000)), { noRebuild: true });
    bindNumber('#set-sheet-h', (v) => (prefs.sheetH = clamp(fromUnit(v), 20, 5000)), { noRebuild: true });
    $('#set-sheet-w').addEventListener('change', savePrefs);
    $('#set-sheet-h').addEventListener('change', savePrefs);
    $('#set-labels').addEventListener('change', (e) => {
      prefs.labels = e.target.checked;
      savePrefs();
    });
    $('#add-diameter').addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (isFinite(v)) prefs.addDiameter = clamp(fromUnit(v), 5, 4000);
      savePrefs();
      renderSettings();
    });
    $$('[data-units]').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.units = b.dataset.units;
        savePrefs();
        renderSettings();
        renderInspector(true);
        panelsDirty = true;
      })
    );

    // stage controls
    const stageInput = (sel, key) =>
      $(sel).addEventListener('input', (e) => {
        prefs[key] = +e.target.value;
        updateStage();
        renderSettings();
      });
    stageInput('#set-lamp-h', 'lampH');
    stageInput('#set-lamp-d', 'lampD');
    stageInput('#set-lamp-a', 'lampA');
    stageInput('#set-wall-d', 'wallD');
    ['#set-lamp-h', '#set-lamp-d', '#set-lamp-a', '#set-wall-d'].forEach((s) => $(s).addEventListener('change', savePrefs));
    $('#set-wall').addEventListener('change', (e) => {
      prefs.wall = e.target.checked;
      savePrefs();
      updateStage();
    });
    $('#set-jointlines').addEventListener('change', (e) => {
      prefs.jointLines = e.target.checked;
      savePrefs();
      syncJointLines();
    });
    $$('[data-spin]').forEach((b) => b.addEventListener('click', () => setSpin(b.dataset.spin)));
    $$('[data-view]').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.view = b.dataset.view;
        savePrefs();
        renderSettings();
        updateStage();
        syncViews();
        syncJointLines();
      })
    );
    $$('[data-tool]').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.tool = b.dataset.tool;
        savePrefs();
        applyGizmoPrefs();
      })
    );
    $('#tool-space').addEventListener('click', () => {
      prefs.space = prefs.space === 'local' ? 'world' : 'local';
      savePrefs();
      applyGizmoPrefs();
    });
    $('#tool-snap').addEventListener('click', () => {
      prefs.snap = !prefs.snap;
      savePrefs();
      applyGizmoPrefs();
    });
    $('#tool-frame').addEventListener('click', () => frame(selectedId ? [selectedId] : null));

    // popovers / menus
    const scenePop = $('#scene-pop'), exportMenu = $('#export-menu');
    function closePopovers() {
      scenePop.classList.add('hidden');
      exportMenu.classList.add('hidden');
      $('#tool-scene').setAttribute('aria-expanded', 'false');
      $('#btn-export').setAttribute('aria-expanded', 'false');
    }
    $('#tool-scene').addEventListener('click', (e) => {
      e.stopPropagation();
      const open = scenePop.classList.contains('hidden');
      closePopovers();
      scenePop.classList.toggle('hidden', !open);
      $('#tool-scene').setAttribute('aria-expanded', String(open));
    });
    $('#btn-export').addEventListener('click', (e) => {
      e.stopPropagation();
      const open = exportMenu.classList.contains('hidden');
      closePopovers();
      exportMenu.classList.toggle('hidden', !open);
      $('#btn-export').setAttribute('aria-expanded', String(open));
    });
    scenePop.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#export-menu')) closePopovers();
    });

    // delegated clicks (lists are re-rendered often)
    document.addEventListener('click', (e) => {
      const t = e.target.closest('[data-add],[data-select],[data-vis],[data-flip],[data-recolor],[data-orient],[data-export],[data-shape]');
      if (!t) return;
      if (t.dataset.shape) setShape(t.dataset.shape);
      else if (t.dataset.add) addDisk(t.dataset.add);
      else if (t.dataset.select) {
        if (anim) stopAssembly();
        select(t.dataset.select);
      } else if (t.dataset.vis) {
        const d = diskById(t.dataset.vis);
        d.hidden = !d.hidden;
        syncViews();
        attachGizmo();
        renderDiskList();
        commit();
      } else if (t.dataset.flip) flipJoint(t.dataset.flip);
      else if (t.dataset.recolor) {
        const d = selectedDisk();
        if (!d || d.color === t.dataset.recolor) return;
        const prefix = G.COLOR_BY_KEY[d.color].short;
        d.color = t.dataset.recolor;
        if (new RegExp('^' + prefix + '\\d+$').test(d.name)) d.name = uniqueName(G.COLOR_BY_KEY[d.color].short);
        rebuild();
        commit();
        renderInspector(true);
      } else if (t.dataset.orient) orient(t.dataset.orient);
      else if (t.dataset.export) {
        closePopovers();
        doExport(t.dataset.export);
      }
    });

    // ------------------------------------------------------------ disk shapes
    function shapeChanged() {
      rebuild();
      commit();
      renderInspector(true);
    }
    function setShape(key) {
      const d = selectedDisk();
      if (!d) return;
      if (key === 'custom') {
        // reuse the disk's own outline if it has one, otherwise ask for a file
        if (d.shape === 'custom' || !d.custom) return $('#insp-shape-file').click();
      }
      if (key === 'circle') delete d.shape;
      else d.shape = key;
      if (key === 'star' && !d.star) d.star = Object.assign({}, G.DEFAULT_STAR);
      shapeChanged();
    }
    $('#insp-custom-replace').addEventListener('click', () => $('#insp-shape-file').click());
    $('#insp-shape-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      const d = selectedDisk();
      if (!file || !d) return;
      try {
        const res = LSM.svgShape.importSVG(await file.text(), file.name);
        d.shape = 'custom';
        d.custom = { name: res.name, pts: res.pts };
        if (res.holes && res.holes.length) d.custom.holes = res.holes;
        shapeChanged();
        toast(`${d.name} is now “${res.name}”${res.warnings.length ? '. ' + res.warnings.join('. ') : ''}`);
      } catch (err) {
        toast(`Couldn’t use ${file.name}: ${err.message}`);
      }
    });
    $('#insp-shape-template').addEventListener('click', () => download('disk-shape-template.svg', LSM.svgShape.templateSVG(), 'image/svg+xml'));
    const starField = (sel, apply) => {
      const el = $(sel);
      el.addEventListener('input', () => {
        const d = selectedDisk();
        const v = parseFloat(el.value);
        if (!d || d.shape !== 'star' || !isFinite(v)) return;
        d.star = Object.assign({}, G.DEFAULT_STAR, d.star);
        apply(d.star, v);
        requestRebuild();
      });
      el.addEventListener('change', () => {
        commit();
        renderInspector(true);
      });
    };
    starField('#insp-star-points', (s, v) => (s.points = clamp(Math.round(v), 3, 24)));
    starField('#insp-star-inner', (s, v) => (s.inner = clamp(v / 100, 0.1, 0.95)));

    $('#insp-close').addEventListener('click', () => select(null));
    $('#insp-dup').addEventListener('click', () => duplicateDisk(selectedId));
    $('#insp-del').addEventListener('click', () => deleteDisk(selectedId));
    $('#insp-svg').addEventListener('click', () => {
      const d = selectedDisk();
      if (d) download(`${slug(d.name)}.svg`, X.partSVG(model.parts.get(d.id), d, model, design, { labels: prefs.labels }), 'image/svg+xml');
    });
    $('#insp-stl').addEventListener('click', () => {
      const d = selectedDisk();
      if (d) download(`${slug(d.name)}.stl`, X.flatPartsSTL(model, design, [d.id]), 'model/stl');
    });
    $('#btn-play').addEventListener('click', playAssembly);
    $('#btn-undo').addEventListener('click', undo);
    $('#btn-redo').addEventListener('click', redo);
    $('#btn-new').addEventListener('click', () => setDesign({ version: 1, disks: [], joints: {}, fab: Object.assign({}, design.fab) }, 'Started an empty sculpture. Undo brings the old one back'));
    $('#btn-preset').addEventListener('click', () => {
      setDesign(Object.assign(presetDesign(), { fab: Object.assign({}, design.fab) }), 'Loaded the example sculpture');
      frame();
    });
    $('#btn-save').addEventListener('click', () => doExport('json'));
    $('#btn-open').addEventListener('click', () => $('#file-open').click());
    $('#file-open').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const next = sanitizeDesign(JSON.parse(await file.text()));
        if (!next) throw new Error('not a Color Studio project');
        setDesign(next, `Opened ${file.name}`);
        frame();
      } catch (err) {
        toast(`Couldn’t open ${file.name}: ${err.message}`);
      }
    });
    $('#status').addEventListener('click', () => {
      select(null);
      const el = $('#checks');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    // keyboard
    window.addEventListener('keydown', (e) => {
      const el = document.activeElement;
      // checkboxes, sliders and buttons keep shortcuts working; text fields don't
      const typing = !!el && (/^(SELECT|TEXTAREA)$/.test(el.tagName) || (el.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit)$/.test(el.type)));
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z' && !typing) {
        e.preventDefault();
        return e.shiftKey ? redo() : undo();
      }
      if (mod && e.key.toLowerCase() === 'y' && !typing) {
        e.preventDefault();
        return redo();
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        return doExport('json');
      }
      if (e.key === 'Escape') {
        if (!$('#gf-modal').classList.contains('hidden')) return closeGF();
        if (!$('#scale-modal').classList.contains('hidden')) return closeScale();
        if (!$('#sheets-modal').classList.contains('hidden')) return closeSheets();
        if (anim) return stopAssembly();
        closePopovers();
        if (typing) return document.activeElement.blur();
        return select(null);
      }
      if (typing || mod || e.altKey || $$('#sheets-modal,#gf-modal,#scale-modal').some((m) => !m.classList.contains('hidden'))) return;
      const k = e.key.toLowerCase();
      if (k >= '1' && k <= '6') addDisk(G.COLORS[+k - 1].key);
      else if (k === 'w') (prefs.tool = 'translate'), applyGizmoPrefs(), savePrefs();
      else if (k === 'e' || k === 'r') (prefs.tool = 'rotate'), applyGizmoPrefs(), savePrefs();
      else if (k === 'q') $('#tool-space').click();
      else if (k === 's') $('#tool-snap').click();
      else if (k === 'f') frame(selectedId ? [selectedId] : null);
      else if (k === 'h') frame();
      else if (k === 'd' && selectedId) duplicateDisk(selectedId);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        deleteDisk(selectedId);
      } else if (k === 't') setSpin(prefs.spin === 'off' ? 'smooth' : 'off');
    });

    // ------------------------------------------------------------ cut sheet preview
    let zoom = 1;
    function sheetOpts() {
      return { sheetW: prefs.sheetW, sheetH: prefs.sheetH, labels: prefs.labels, guides: true, units: prefs.units };
    }
    function openSheets() {
      const res = X.buildCutSheets(model, design, sheetOpts());
      const host = $('#sheets-host');
      host.innerHTML = res.overview.replace(/^<\?xml[^>]*>\s*/, '');
      const svg = host.querySelector('svg');
      if (svg) {
        svg.dataset.w = parseFloat(svg.getAttribute('width'));
        svg.dataset.h = parseFloat(svg.getAttribute('height'));
      }
      const sheetName = (SHEETS.find((s) => s.key === prefs.sheet) || {}).label || `${L(prefs.sheetW)} × ${L(prefs.sheetH)}`;
      $('#sheets-meta').textContent = res.files.length
        ? `${res.files.length} sheet${res.files.length > 1 ? 's' : ''} · ${prefs.sheet === 'custom' ? `${L(prefs.sheetW)} × ${L(prefs.sheetH)}` : sheetName} · ${thicknessSummary(L)} material · ${design.fab.slotMode === 'angled' ? 'angled slots' : 'straight slots'}`
        : 'No parts yet';
      const warn = $('#sheets-warn');
      warn.classList.toggle('hidden', !res.warnings.length);
      warn.textContent = res.warnings.join(' · ');
      $('#sheets-modal').classList.remove('hidden');
      zoom = Math.min(1.6, Math.max(0.3, (host.clientWidth - 48) / ((parseFloat(svg && svg.dataset.w) || 300) * 3.7795)));
      applyZoom();
    }
    function applyZoom() {
      const svg = $('#sheets-host svg');
      if (!svg) return;
      svg.style.width = svg.dataset.w * 3.7795 * zoom + 'px';
      svg.style.height = svg.dataset.h * 3.7795 * zoom + 'px';
      $('#zoom-label').textContent = Math.round(zoom * 100) + '%';
    }
    function closeSheets() {
      $('#sheets-modal').classList.add('hidden');
      $('#sheets-host').innerHTML = '';
    }
    $('#btn-sheets').addEventListener('click', openSheets);
    $$('#sheets-modal [data-close]').forEach((el) => el.addEventListener('click', closeSheets));
    $('#zoom-in').addEventListener('click', () => ((zoom = Math.min(6, zoom * 1.25)), applyZoom()));
    $('#zoom-out').addEventListener('click', () => ((zoom = Math.max(0.1, zoom / 1.25)), applyZoom()));

    // ------------------------------------------------------------ scale
    // Scales every disk (size and position) and optionally the base plate.
    // Sheet thickness, clearance and the base floor are material properties
    // and stay put, so the slots keep fitting the real sheets.
    let scaleMode = 'target';
    const largestDiameter = () => design.disks.reduce((m, d) => Math.max(m, 2 * d.radius), 0);
    const inches = (mm) => (mm / 25.4).toFixed(2) + '″';
    function scaleFactor() {
      if (scaleMode === 'factor') return parseFloat($('#scale-factor').value);
      const big = largestDiameter();
      return big > 0 ? fromUnit(parseFloat($('#scale-target').value)) / big : NaN;
    }
    function openScale() {
      if (!design.disks.length) return toast('Add some disks first');
      $('#scale-target').value = toUnit(largestDiameter());
      $('#scale-factor').value = 1;
      $('#scale-modal').classList.remove('hidden');
      renderScale();
      $(scaleMode === 'factor' ? '#scale-factor' : '#scale-target').select();
    }
    const closeScale = () => $('#scale-modal').classList.add('hidden');
    function renderScale() {
      $$('[data-scale-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scaleMode === scaleMode)));
      $('#scale-target-row').classList.toggle('hidden', scaleMode !== 'target');
      $('#scale-factor-row').classList.toggle('hidden', scaleMode !== 'factor');
      const f = scaleFactor();
      const ok = isFinite(f) && f > 0.01 && f < 100;
      $('#scale-apply').disabled = !ok;
      if (!ok) return void ($('#scale-preview').innerHTML = '<dd class="col-span-2">Enter a size to see the result.</dd>');
      const big = largestDiameter();
      let top = 0;
      for (const d of design.disks) top = Math.max(top, d.position[1] + d.radius);
      const b = Object.assign({}, G.DEFAULT_BASE, design.base);
      const row = (k, v) => `<dt class="text-stone-400">${k}</dt><dd class="tabular-nums text-stone-800">${v}</dd>`;
      $('#scale-preview').innerHTML =
        row('Factor', '× ' + f.toFixed(4)) +
        row('Largest disk', `Ø ${L(big)} → <b>${L(big * f)}</b> (${inches(big * f)})`) +
        row('Height', `${L(top, 0)} → ${L(top * f, 0)}`) +
        ($('#scale-base').checked ? row('Base plate', `Ø ${L(b.diameter * f)} × ${L(b.height * f)}`) : row('Base plate', 'unchanged')) +
        row('Unchanged', `thickness ${thicknessSummary(L)}, clearance ${L(design.fab.clearance)}, base floor ${L(b.floor)}`);
    }
    function applyScale(f, withBase) {
      if (!(isFinite(f) && f > 0.01 && f < 100)) return;
      for (const d of design.disks) {
        d.radius = round(d.radius * f, 4);
        d.position = d.position.map((v) => round(v * f, 4));
      }
      if (withBase) {
        const b = Object.assign({}, G.DEFAULT_BASE, design.base);
        design.base = Object.assign({}, b, { diameter: round(b.diameter * f, 3), height: round(b.height * f, 3) });
      }
      rebuild();
      commit();
      renderSettings();
      updateStage();
      renderInspector(true);
      frame();
      toast(`Scaled ×${f.toFixed(3)}. The largest disk is now Ø ${L(largestDiameter())} (${inches(largestDiameter())})`);
    }
    $('#btn-scale').addEventListener('click', openScale);
    $$('#scale-modal [data-close]').forEach((el) => el.addEventListener('click', closeScale));
    $$('[data-scale-mode]').forEach((b) => b.addEventListener('click', () => ((scaleMode = b.dataset.scaleMode), renderScale())));
    $$('[data-scale-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        scaleMode = 'target';
        $('#scale-target').value = toUnit(+b.dataset.scalePreset);
        renderScale();
      })
    );
    ['#scale-target', '#scale-factor', '#scale-base'].forEach((s) => $(s).addEventListener('input', renderScale));
    ['#scale-target', '#scale-factor'].forEach((s) => $(s).addEventListener('keydown', (e) => e.key === 'Enter' && $('#scale-apply').click()));
    $('#scale-apply').addEventListener('click', () => {
      const f = scaleFactor();
      closeScale();
      applyScale(f, $('#scale-base').checked);
    });

    // ------------------------------------------------------------ Glowforge Pro
    // Glowforge fields are always in inches (it's how the machine and its
    // materials are sold); stored in mm like everything else.
    const GF_DEFAULTS = { kerf: 0.008 * 25.4, gap: 0.1 * 25.4, margin: 0.1 * 25.4, sheetW: 12 * 25.4, sheetH: 11 * 25.4, slot: 'straight', labels: true };
    prefs.gf = Object.assign({}, GF_DEFAULTS, prefs.gf || {});
    const GF_FIT_DIAMETER = 10.75 * 25.4;
    let gfJob = null, gfTimer = 0;
    function buildGF() {
      const gf = prefs.gf;
      const m = G.computeModel(Object.assign({}, design, { fab: Object.assign({}, design.fab, { slotMode: gf.slot, kerf: gf.kerf }) }));
      gfJob = X.buildGlowforge(m, design, { kerf: gf.kerf, gap: gf.gap, margin: gf.margin, areaW: gf.sheetW, areaH: gf.sheetH, labels: gf.labels, units: 'in' });
      return gfJob;
    }
    function openGF() {
      closePopovers();
      if (!design.disks.length) return toast('Add some disks first');
      const gf = prefs.gf;
      $('#gf-kerf').value = round(gf.kerf / 25.4, 4);
      $('#gf-gap').value = round(gf.gap / 25.4, 3);
      $('#gf-margin').value = round(gf.margin / 25.4, 3);
      $('#gf-sheet-w').value = round(gf.sheetW / 25.4, 3);
      $('#gf-sheet-h').value = round(gf.sheetH / 25.4, 3);
      $('#gf-labels').checked = gf.labels;
      $('#gf-modal').classList.remove('hidden');
      renderGF();
    }
    const closeGF = () => {
      $('#gf-modal').classList.add('hidden');
      $('#gf-sheets').innerHTML = '';
    };
    function sheetPreview(svg) {
      // the files use 0.1 mm hairlines; keep them visible when shrunk
      return svg
        .replace(/^<\?xml[^>]*>\s*/, '')
        .replace(/width="[^"]*in" height="[^"]*in"/, 'width="100%" height="100%" preserveAspectRatio="xMinYMin meet"')
        .replace(/(<svg[^>]*>)/, '$1<style>path{vector-effect:non-scaling-stroke;stroke-width:1.1px}</style>');
    }
    function renderGF() {
      const job = buildGF();
      const gf = prefs.gf;
      $$('[data-gf-slot]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.gfSlot === gf.slot)));
      $('#gf-green-row').classList.toggle('hidden', gf.slot !== 'angled');
      $('#gf-slot-help').textContent =
        gf.slot === 'straight'
          ? 'The laser cuts straight down, so slots are cut straight through and widened just enough for each angled crossing. Disks slide together straight off the machine.'
          : 'Cuts the top-face profile of each angled slot and adds green guide lines where the slot leaves the bottom face. You file each wall to its bevel by hand. Tighter fit, more work.';
      const big = largestDiameter();
      const colors = new Set(job.sheets.map((s) => s.color.key)).size;
      $('#gf-meta').textContent = `${job.sheets.length} sheet${job.sheets.length === 1 ? '' : 's'} · ${colors} colour${colors === 1 ? '' : 's'} · ${thicknessSummary((mm) => (mm / 25.4).toFixed(3) + ' in')} material · largest disk Ø ${(big / 25.4).toFixed(3)} in · sheet ${round(gf.sheetW / 25.4, 3)} × ${round(gf.sheetH / 25.4, 3)} in`;
      const warn = $('#gf-warn');
      const oversize = job.sheets.some((s) => s.oversize);
      warn.classList.toggle('hidden', !job.warnings.length);
      warn.innerHTML =
        job.warnings.map((w) => `<p>${esc(w)}.</p>`).join('') +
        (oversize || job.warnings.length
          ? `<p class="mt-2">The Glowforge prints about 11 in front to back, and kerf compensation adds a hair to every circle, so an 11 in disk can’t fit with any margin. The Pro’s passthrough slot can handle the larger file, or:</p><button class="btn mt-2 px-2 py-1 text-[12px]" data-gf-fix>Scale so the largest disk is 10.75 in</button>`
          : '');
      $('#gf-sheets').innerHTML = job.sheets
        .map(
          (s, i) => `<div class="rounded-xl border ${s.oversize ? 'border-amber-300' : 'border-stone-200'} bg-white p-3 shadow-sm">
            <div class="flex items-center gap-2">
              <span class="h-3 w-3 rounded-full ring-1 ring-black/10" style="background:${s.color.hex}"></span>
              <span class="text-[13px] font-semibold text-stone-900">${s.color.label}</span>
              <span class="text-[12px] text-stone-500">${s.name}</span>
              <button class="btn-ghost ml-auto px-1.5 py-0.5 text-[11px]" data-gf-sheet="${i}">SVG</button>
            </div>
            <div class="mt-2 rounded border border-dashed ${s.oversize ? 'border-amber-400' : 'border-stone-300'} bg-[repeating-linear-gradient(45deg,#fafaf9_0_6px,#f5f5f4_6px_12px)]" style="aspect-ratio:${s.w}/${s.h}">${sheetPreview(s.svg)}</div>
            <p class="mt-2 text-[12px] text-stone-500">${s.items.map((it) => `<b class="font-semibold text-stone-700">${esc(it.name)}</b> Ø ${(it.d / 25.4).toFixed(2)}″`).join(' · ')}<span class="float-right tabular-nums">${Math.round((s.fill || 0) * 100)}% filled · uses ${(Math.min(s.usedW, s.w) / 25.4).toFixed(1)} of ${(s.w / 25.4).toFixed(1)} in</span></p>
          </div>`
        )
        .join('');
    }
    const scheduleGF = () => {
      clearTimeout(gfTimer);
      gfTimer = setTimeout(renderGF, 150);
    };
    const gfField = (sel, key, min, max) =>
      $(sel).addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        if (!isFinite(v)) return;
        prefs.gf[key] = clamp(v, min, max) * 25.4;
        savePrefs();
        scheduleGF();
      });
    gfField('#gf-kerf', 'kerf', 0, 0.05);
    gfField('#gf-gap', 'gap', 0, 2);
    gfField('#gf-margin', 'margin', 0, 2);
    // the sheet of acrylic; can't be bigger than the Glowforge's 19.5 × 11 in print area
    gfField('#gf-sheet-w', 'sheetW', 1, 19.5);
    gfField('#gf-sheet-h', 'sheetH', 1, 11);
    $('#gf-labels').addEventListener('change', (e) => {
      prefs.gf.labels = e.target.checked;
      savePrefs();
      renderGF();
    });
    $$('[data-gf-slot]').forEach((b) =>
      b.addEventListener('click', () => {
        prefs.gf.slot = b.dataset.gfSlot;
        savePrefs();
        renderGF();
      })
    );
    $$('#gf-modal [data-close]').forEach((el) => el.addEventListener('click', closeGF));
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-open-gf]')) return openGF();
      if (e.target.closest('[data-gf-fix]')) {
        applyScale(GF_FIT_DIAMETER / largestDiameter(), true);
        return renderGF();
      }
      const sh = e.target.closest('[data-gf-sheet]');
      if (sh && gfJob) {
        const s = gfJob.sheets[+sh.dataset.gfSheet];
        if (s) download(s.name, s.svg, 'image/svg+xml');
      }
    });
    $('#gf-fit').addEventListener('click', () => download('fit-test.svg', (gfJob || buildGF()).fit, 'image/svg+xml'));
    $('#gf-zip').addEventListener('click', () => {
      const job = buildGF();
      const files = [
        { name: 'GLOWFORGE-SETUP.txt', data: job.readme },
        { name: 'fit-test.svg', data: job.fit },
        ...job.sheets.map((s) => ({ name: 'sheets/' + s.name, data: s.svg })),
        { name: 'README-build-sheet.txt', data: X.buildReport(model, design, { units: 'in' }) },
        { name: 'project.json', data: projectJSON() },
      ];
      if (model.base.seats.length) files.push({ name: 'base-plate.stl', data: X.baseSTL(model) });
      download(`lsm-glowforge-${stamp()}.zip`, new Blob([X.zip(files)], { type: 'application/zip' }));
      toast(`Exported ${job.sheets.length} Glowforge sheet${job.sheets.length === 1 ? '' : 's'}, the fit test and the setup guide`);
    });

    // ------------------------------------------------------------ exports
    const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';
    const stamp = () => new Date().toISOString().slice(0, 10);
    function download(name, data, type) {
      const blob = data instanceof Blob ? data : new Blob([data], { type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    function projectJSON() {
      return JSON.stringify({ app: 'light-space-modulator-color-studio', version: 1, saved: new Date().toISOString(), design }, null, 2);
    }
    function doExport(kind) {
      if (!model) return;
      if (kind !== 'json' && !design.disks.length) return toast('Add some disks first');
      const base = 'lsm-color-' + stamp();
      if (kind === 'json') {
        download(`${base}.json`, projectJSON(), 'application/json');
        return toast('Saved the project file');
      }
      if (kind === 'svg-all' || kind === 'svg-zip') {
        const res = X.buildCutSheets(model, design, sheetOpts());
        if (kind === 'svg-all') download(`${base}-cut-sheets.svg`, res.overview, 'image/svg+xml');
        else download(`${base}-svg-sheets.zip`, new Blob([X.zip(res.files.map((f) => ({ name: f.name, data: f.svg })))], { type: 'application/zip' }));
        return toast(res.warnings.length ? res.warnings[0] : `Exported ${res.files.length} sheet${res.files.length > 1 ? 's' : ''}`);
      }
      if (kind === 'stl-assembled') {
        download(`${base}-assembled.stl`, X.assembledSTL(model, design), 'model/stl');
        return toast('Exported the assembled STL (mm, Z up)');
      }
      if (kind === 'stl-base') {
        download(`${base}-base-plate.stl`, X.baseSTL(model), 'model/stl');
        const n = model.base.seats.length;
        return toast(`Exported the base plate with ${n} groove${n === 1 ? '' : 's'}`);
      }
      if (kind === 'stl-flat') {
        download(`${base}-flat-parts.stl`, X.flatPartsSTL(model, design), 'model/stl');
        return toast('Exported all parts lying flat');
      }
      if (kind === 'pack') {
        const res = X.buildCutSheets(model, design, sheetOpts());
        const files = [
          { name: 'README-build-sheet.txt', data: X.buildReport(model, design, { units: prefs.units }) },
          { name: 'project.json', data: projectJSON() },
          { name: 'svg/all-cut-sheets.svg', data: res.overview },
          ...res.files.map((f) => ({ name: 'svg/' + f.name, data: f.svg })),
          { name: 'stl/assembled.stl', data: X.assembledSTL(model, design) },
          { name: 'stl/flat-parts.stl', data: X.flatPartsSTL(model, design) },
          { name: 'stl/base-plate.stl', data: X.baseSTL(model) },
          ...design.disks.map((d) => ({ name: `stl/parts/${slug(d.name)}-${d.color}.stl`, data: X.flatPartsSTL(model, design, [d.id]) })),
        ];
        download(`${base}-fabrication-pack.zip`, new Blob([X.zip(files)], { type: 'application/zip' }));
        return toast('Exported the fabrication pack');
      }
    }

    // ------------------------------------------------------------ toast
    let toastTimer = 0;
    function toast(msg) {
      const el = $('#toast');
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    }

    // ------------------------------------------------------------ resize + loop
    function resize() {
      const w = viewport.clientWidth, h = viewport.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    new ResizeObserver(resize).observe(viewport);
    resize();

    let last = performance.now();
    function loop(now) {
      requestAnimationFrame(loop);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (needsRebuild) {
        needsRebuild = false;
        rebuild();
      }
      if (panelsDirty && now - lastPanels > (dragging ? 120 : 30)) renderPanels();
      if (prefs.spin !== 'off' && !dragging) {
        spinT += dt;
        turntable.rotation.y = spinAngle(spinT);
      }
      processHover();
      updateAssembly(now);
      updateCamTween(now);
      orbit.update();
      updateShadows();
      renderer.render(scene, camera);
    }

    // ------------------------------------------------------------ start
    renderSwatches();
    renderSettings();
    updateStage();
    rebuild();
    commit();
    renderPanels();
    requestAnimationFrame(loop);

    // handy from the console: LSM.studio.design, LSM.studio.model()
    LSM.studio = { get design() { return design; }, model: () => model, select, frame, rebuild, doExport, camera, orbit, prefs, updateStage };
  }
})();
