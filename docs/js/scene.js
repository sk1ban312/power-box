import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// All geometry is placed in board coordinates (mm): X right, Y to the back wall, Z up, PCB top at Z = 0.
export function createScene(host, { onPick, onReady, onLid }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x1a1a1a, 0.4));
  const key = new THREE.DirectionalLight(0xffffff, 1.5); key.position.set(-140, 260, 200); scene.add(key);

  const cam = new THREE.PerspectiveCamera(30, 1, 1, 4000);
  const controls = new OrbitControls(cam, renderer.domElement);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, enablePan: false, minDistance: 70, maxDistance: 560, maxPolarAngle: Math.PI * 0.48 });

  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  root.position.set(-50, 8.6, 50);
  scene.add(root);

  // soft floor shadow
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), grd = g.createRadialGradient(128, 128, 20, 128, 128, 128);
  grd.addColorStop(0, 'rgba(0,0,0,.55)'); grd.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(300, 300), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.05; scene.add(floor);

  const M = (color, roughness = 0.6, metalness = 0, x = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...x });
  const mat = {
    pla: M(0x1d1e21, 0.85, 0, { flatShading: true }), side: M(0x1c5a31, 0.5), metal: M(0xc8cbd0, 0.28, 1),
    epoxy: M(0x17181a, 0.5), white: M(0xebe7dc, 0.65), xt60: M(0xf0c419, 0.45), cap: M(0x1f2836, 0.4),
    capTop: M(0xb9bdc3, 0.35, 0.8), ptc: M(0xd69b2b, 0.5), res: M(0x93b4da, 0.5), cer: M(0x3d6fbe, 0.5),
    glass: M(0xd8ecff, 0.05, 0, { transparent: true, opacity: 0.35 }), dkpcb: M(0x111214, 0.5), mod: M(0x1a2740, 0.5),
    wireR: M(0xc4201f, 0.55), wireK: M(0x101010, 0.55), red: M(0xc8141a, 0.3), hole: M(0x050505, 0.9)
  };


  // ---------- the whole arm (simplified, for context: the box sits on its base) ----------
  const arm = new THREE.Group(); scene.add(arm);
  const aM = { body: M(0x9a9ea5, 0.8, 0.05), base: M(0x80858c, 0.85, 0.05), rod: M(0xc3c7cc, 0.35, 0.7), screw: M(0x3b3c3f, 0.6, 0.4), screen: M(0x1d2a38, 0.25, 0.1, { emissive: 0x0d1a28, emissiveIntensity: 0.8 }), bezel: M(0x2c2f35, 0.55), cord: M(0x151515, 0.6) };
  Object.values(aM).forEach(m => { m.transparent = true; m.opacity = 0; });
  const ab = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); arm.add(o); return o; };
  const ac = (r, h, m, x, y, z, seg = 24) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), m); o.position.set(x, y, z); arm.add(o); return o; };
  const beam = (a, b, w, h, m) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), o = new THREE.Mesh(new THREE.BoxGeometry(w, h, A.distanceTo(B)), m); o.position.copy(A).add(B).multiplyScalar(0.5); o.lookAt(B); arm.add(o); return o; };
  ab(330, 80, 250, aM.base, 100, -40.3, -60);                 // base block: the Power Box sits on it
  ac(8, 560, aM.rod, 130, 280, -140); ac(8, 560, aM.rod, 210, 280, -140);   // guide rods
  ac(9, 600, aM.screw, 250, 300, -60, 16);                    // lead screw, turned by the stepper
  ab(250, 24, 190, aM.body, 175, 300, -105);                  // moving platform
  ac(36, 70, aM.body, 215, 347, -150);                        // post
  ab(64, 96, 64, aM.body, 130, 360, -80);                     // shoulder joint
  beam([130, 395, -80], [-120, 440, 90], 52, 40, aM.body);    // upper link
  ac(22, 56, aM.body, -120, 440, 90);                         // elbow joint
  beam([-120, 440, 90], [-150, 410, 132], 34, 30, aM.body);   // short link
  ab(100, 100, 8, aM.body, -150, 410, 140);                   // VESA plate
  ab(480, 285, 16, aM.bezel, -150, 410, 152);                 // monitor
  ab(462, 262, 2, aM.screen, -150, 412, 160.5);
  arm.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([[30, 20, -53], [30, 12, -110], [36, 3, -165], [42, 2, -188], [48, -40, -212], [55, -79, -250], [70, -79, -420]]
    .map(q => new THREE.Vector3(...q))), 60, 3.2, 8), aM.cord));                       // the one cable to the wall adapter
  let armT = 0, armGoal = 0, tagEl = null;

  const pickables = [];
  const put = (geo, m, x, y, z, h) => {
    const o = new THREE.Mesh(geo, m); o.position.set(x, y, z);
    if (h) { o.userData.h = h; pickables.push(o); }
    root.add(o); return o;
  };
  const box = (w, d, ht, m, x, y, z, h) => put(new THREE.BoxGeometry(w, d, ht), m, x, y, z + ht / 2, h);
  const cylZ = (r, ht, m, x, y, z, h, seg = 28) => { const o = put(new THREE.CylinderGeometry(r, r, ht, seg), m, x, y, z + ht / 2, h); o.rotation.x = Math.PI / 2; return o; };
  const cylY = (r, len, m, x, y, z, h, seg = 24) => put(new THREE.CylinderGeometry(r, r, len, seg), m, x, y, z, h);
  const cylX = (r, len, m, x, y, z, h, seg = 24) => { const o = put(new THREE.CylinderGeometry(r, r, len, seg), m, x, y, z, h); o.rotation.z = Math.PI / 2; return o; };

  // ---------- PCB ----------
  const tex = new THREE.TextureLoader().load('assets/pcb_tex.jpg');
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const top = M(0xffffff, 0.55, 0, { map: tex });
  const pcb = new THREE.Mesh(new THREE.BoxGeometry(100, 100, 1.6), [mat.side, mat.side, mat.side, mat.side, top, mat.side]);
  pcb.position.set(50, 50, -0.8); root.add(pcb);
  for (const [x, y] of [[4, 4], [79, 4], [4, 96], [96, 96]]) cylZ(2.8, 2, mat.metal, x, y, 0);

  // ---------- 1 · Power in: XT60, main fuse, reverse-polarity MOSFET, TVS, bulk cap ----------
  box(15.5, 16, 8.3, mat.xt60, 76.5, 92, 0, 1);
  box(11, 0.3, 4.2, mat.hole, 76.5, 100.05, 2.1, 1);
  const fuse = (x, y, alongX, h) => {
    for (const s of [-13.5, 13.5]) for (const t of [-3.6, 3.6]) {
      if (alongX) box(10.2, 0.6, 10.7, mat.metal, x + s, y + t, 0, h); else box(0.6, 10.2, 10.7, mat.metal, x + t, y + s, 0, h);
    }
    if (alongX) { cylX(3.15, 20, mat.glass, x, y, 8, h); cylX(3.25, 6, mat.metal, x - 13, y, 8, h); cylX(3.25, 6, mat.metal, x + 13, y, 8, h); }
    else { cylY(3.15, 20, mat.glass, x, y, 8, h); cylY(3.25, 6, mat.metal, x, y - 13, 8, h); cylY(3.25, 6, mat.metal, x, y + 13, 8, h); }
  };
  fuse(67.5, 61.5, false, 1);
  const to220 = (x, y, alongX, h) => {
    box(alongX ? 10 : 4.5, alongX ? 4.5 : 10, 9.2, mat.epoxy, x, y, 3.5, h);
    box(alongX ? 10 : 1.3, alongX ? 1.3 : 10, 6.4, mat.metal, alongX ? x : x + 1.6, alongX ? y + 1.6 : y, 12.7, h);
    for (const k of [-2.54, 0, 2.54]) box(0.8, 0.8, 3.5, mat.metal, alongX ? x + k : x, alongX ? y : y + k, 0, h);
  };
  to220(68, 37.5, true, 1);
  for (const [x, y, h] of [[68, 28, 1], [80, 68.5, 3], [13.5, 63.5, 2]]) { cylZ(5, 24.5, mat.cap, x, y, 0.3, h); cylZ(4.4, 0.4, mat.capTop, x, y, 24.8, h); }
  const diode = (x, y, alongX, r, len, h) => { (alongX ? cylX : cylY)(r, len, mat.epoxy, x, y, r + 0.3, h); const b = (alongX ? cylX : cylY)(r + 0.05, 1, mat.metal, alongX ? x + len * 0.35 : x, alongX ? y : y + len * 0.35, r + 0.3, h); return b; };
  diode(26, 15, true, 2.65, 9.5, 1); diode(59, 36, false, 1.35, 5.2, 1); cylY(1.2, 6.3, mat.res, 59.5, 24.5, 1.5, 1);

  // ---------- 2 · Jetson line: fuse, shunt + INA226, cap, TVS, DC jack ----------
  fuse(20.5, 26.5, true, 2);
  box(3.2, 6.4, 0.7, mat.epoxy, 6, 40, 0, 2); box(3, 3, 1, mat.epoxy, 12, 40, 0, 2);
  diode(3, 55, false, 2.65, 9.5, 2);
  box(9, 14, 11, mat.epoxy, 6, 85.5, 0, 8); cylX(3.2, 0.4, mat.hole, 1.4, 85.5, 6, 8);

  // ---------- 3 · Motor line: shunt + INA226, MOSFET switch, PTCs, ports ----------
  box(3.2, 6.4, 0.7, mat.epoxy, 77.6, 22, 0, 3); box(3, 3, 1, mat.epoxy, 68.5, 20, 0, 3);
  to220(77.4, 33.6, false, 3);
  for (const [x, y] of [[84, 53], [89, 46], [84, 35], [89, 30], [84, 19], [89, 9]]) { box(3.2, 13, 17, mat.ptc, x, y, 3, 3); }
  for (const y of [6.5, 18.5, 31, 43, 54.5]) { box(6, 10, 6.2, mat.white, 97, y, 0, 8); box(0.2, 7.6, 3.6, mat.hole, 100.05, y, 1.6, 8); }
  box(9.8, 14.9, 7, mat.white, 95.1, 70, 0, 8); box(6, 9.9, 4.8, mat.white, 97, 85, 0, 8);
  box(6, 7.9, 4.8, mat.white, 3, 74.5, 0, 8);
  cylY(1.2, 6.3, mat.res, 79.7, 49, 1.5, 3); cylY(1.35, 5.2, mat.epoxy, 76.2, 49, 1.6, 3); box(4, 2.5, 5, mat.cer, 77, 58.7, 0, 3);

  // ---------- 4 · E-STOP: button on the front wall, transistor, connector, wires ----------
  cylY(6.9, 1.6, mat.metal, 44.5, -3.3, 15, 4, 40);
  const cap = cylY(5.4, 3.2, mat.red, 44.5, -5.6, 15, 4, 40);
  const ringMat = M(0x330000, 0.3, 0, { emissive: 0xff2020, emissiveIntensity: 0 });
  const ring = put(new THREE.TorusGeometry(5.5, 0.45, 10, 40), ringMat, 44.5, -4.2, 15, 4); ring.rotation.x = Math.PI / 2;
  cylY(6, 26, mat.metal, 44.5, 12.5, 15, 4, 32); cylY(7.6, 2, mat.metal, 44.5, 0.6, 15, 4, 6);
  box(5.75, 12.4, 7, mat.white, 58, 10.5, 0, 4); box(5, 11, 5, mat.white, 58, 10.5, 7, 4);
  for (const [dx, m] of [[-1, mat.wireR], [1, mat.wireK]]) {
    const curve = new THREE.CatmullRomCurve3([[44.5 + dx, 25.5, 15], [50, 24, 17], [56 + dx, 16, 15], [58 + dx, 10.5, 12]].map(p => new THREE.Vector3(...p)));
    put(new THREE.TubeGeometry(curve, 32, 0.6, 8), m, 0, 0, 0);
  }
  cylZ(2.4, 4.6, mat.epoxy, 54.8, 28, 3, 4);
  for (const [x, y] of [[43, 38], [47, 38], [51, 38], [55, 38], [45, 24.5], [49, 24.5]]) cylY(1.2, 6.3, mat.res, x, y, 1.5, 4);

  // ---------- 5 · ESP32 DevKit on sockets, 5 V regulator, diode, I2C pull-ups, UART ----------
  box(2.5, 38.1, 8.5, mat.epoxy, 33.5, 70, 0, 5); box(2.5, 38.1, 8.5, mat.epoxy, 59.5, 70, 0, 5);
  box(28.5, 52, 1.6, mat.dkpcb, 46.5, 71, 8.5, 5);
  box(18, 25.5, 0.8, mat.mod, 46.5, 57.5, 10.1, 5); box(16, 17.5, 2.4, M(0xb4b7bc, 0.45, 0.9), 46.5, 61.5, 10.9, 5);
  box(9, 7.5, 3.2, mat.metal, 46.5, 96, 10.1, 5);
  box(5, 5, 1, mat.epoxy, 46.5, 84, 10.1, 5); box(6.5, 7, 1.6, mat.epoxy, 39, 88, 10.1, 5);
  for (const x of [37, 56]) { box(3.5, 4.5, 1.4, mat.metal, x, 92, 10.1, 5); box(1.6, 1.6, 0.6, mat.epoxy, x, 92, 11.5, 5); }
  box(11.6, 7.5, 10.2, mat.epoxy, 22, 95.5, 0, 5);
  diode(25, 77.5, false, 2.65, 9.5, 5);
  for (const [x, y] of [[14.8, 75.5], [14.8, 71.5], [25.5, 57.5], [25.5, 53.5]]) cylX(1.2, 6.3, mat.res, x, y, 1.5, 5);
  box(4, 2.5, 5, mat.cer, 12.5, 45, 0, 2); box(4, 2.5, 5, mat.cer, 65.5, 15, 0, 3); box(4, 2.5, 5, mat.cer, 72.5, 15, 0, 3);

  // ---------- 6 · Status LEDs (PWR, JETSON, MOTORS) ----------
  const leds = [0x2bd46a, 0xffc21a, 0xff3326].map((col, i) => {
    const x = 17 + i * 6;
    box(5.6, 6.4, 6.6, mat.epoxy, x, 3.2, 0, 6);
    const m = M(0x111111, 0.2, 0, { emissive: col, emissiveIntensity: 0 });
    cylY(1.55, 3.2, m, x, -1.6, 5.1, 6, 20);
    return m;
  });
  for (const x of [20, 24, 28]) cylY(1.2, 6.3, mat.res, x, 40, 1.5, 6);

  // ---------- 7 · Temperature ----------
  cylZ(2, 1.8, mat.epoxy, 78.5, 13.5, 3.5, 7); cylY(1.2, 6.3, mat.res, 43, 38, 1.5, 7); box(4, 2.5, 5, mat.cer, 69.5, 3.5, 0, 7);

  // ---------- enclosure ----------
  let lid = null, lidT = 0, lidGoal = 0, base = null;
  const loader = new GLTFLoader();
  let loaded = 0;
  const done = () => { if (++loaded === 2 && onReady) onReady(); };
  const shell = (url, cb) => loader.load(url, gl => { gl.scene.traverse(o => { if (o.isMesh) o.material = mat.pla; }); root.add(gl.scene); cb(gl.scene); done(); }, undefined, done);
  shell('assets/base.glb', s => base = s);
  shell('assets/lid.glb', s => lid = s);

  // ---------- current flow along the copper ----------
  const P = (pts) => pts.map(([x, y]) => new THREE.Vector3(x, y, 0.6));
  const paths = [
    { k: 'in', p: P([[80, 86], [72, 80], [67.5, 76], [67.5, 47], [68, 40], [70.5, 37.5], [73.5, 31], [76.5, 23], [77.6, 19.5]]) },
    { k: 'mot', p: P([[77.6, 19.5], [77.6, 24.8], [79.6, 27], [77.4, 31], [77.4, 33.6], [81, 34.4], [87, 28], [86, 19.7], [85.5, 12], [87, 7]]) },
    { k: 'mot', p: P([[81, 34.4], [81.2, 36.8], [87, 42.7], [84, 49.7], [82.5, 67]]) },
    { k: 'jet', p: P([[74.6, 17], [60, 15.5], [40, 16], [34, 22], [34, 26.5], [7, 26.5], [6, 40], [5, 58], [5, 76], [7.5, 84]]) }
  ].map(o => {
    const seg = []; let L = 0;
    for (let i = 1; i < o.p.length; i++) { const d = o.p[i].distanceTo(o.p[i - 1]); seg.push([o.p[i - 1], o.p[i], L, d]); L += d; }
    const n = Math.max(6, Math.round(L / 6));
    const im = new THREE.InstancedMesh(new THREE.SphereGeometry(1.15, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffe9a8 }), n);
    root.add(im);
    return { ...o, seg, L, n, im, off: 0 };
  });
  const tmpM = new THREE.Matrix4(), tmpV = new THREE.Vector3();
  const flowAt = (f, s) => { for (const [a, b, s0, d] of f.seg) if (s <= s0 + d) return tmpV.copy(a).lerp(b, (s - s0) / d); return tmpV.copy(f.seg[f.seg.length - 1][1]); };
  let flow = { in: 0, mot: 0, jet: 0 };

  // ---------- hotspots ----------
  const anchors = {
    1: { p: [71, 72, 16], inside: true }, 2: { p: [20.5, 26.5, 14], inside: true }, 3: { p: [88, 24, 22], inside: true },
    4: { p: [44.5, -8, 15], n: [0, -1, 0] }, 5: { p: [46.5, 62, 15], inside: true }, 6: { p: [23, -5, 5], n: [0, -1, 0] },
    7: { p: [78.5, 13.5, 9], inside: true }, 8: { p: [104, 31, 6], n: [1, 0, 0] }
  };
  const world = (p) => root.localToWorld(new THREE.Vector3(...p));
  const walls = [[-2.5, -2.5, -8.6, 102.5, -0.5, 31.4], [-2.5, 100.5, -8.6, 102.5, 102.5, 31.4], [-2.5, -2.5, -8.6, -0.5, 102.5, 31.4], [100.5, -2.5, -8.6, 102.5, 102.5, 31.4]]
    .map(b => new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5])));
  const wr = new THREE.Ray(), hit = new THREE.Vector3();
  const hidden = (p) => {
    const o = root.worldToLocal(cam.position.clone()), t = new THREE.Vector3(...p), d = o.distanceTo(t);
    wr.set(o, t.clone().sub(o).normalize());
    return walls.some(b => wr.intersectBox(b, hit) && o.distanceTo(hit) < d - 1);
  };
  const wn = (n) => new THREE.Vector3(...n).applyQuaternion(root.quaternion);

  // ---------- camera moves ----------
  const views = {
    home: [[175, 150, 235], [0, 16, 0]], top: [[0, 330, 1], [0, 0, 0]], act: [[20, 175, 205], [0, 4, 8]], arm: [[890, 820, 1540], [-60, 230, -10]],
    1: [[70, 150, 120], null], 2: [[-60, 140, 130], null], 3: [[150, 120, 90], null], 4: [[10, 60, 170], null],
    5: [[30, 160, 110], null], 6: [[-20, 40, 140], null], 7: [[90, 120, 140], null], 8: [[190, 60, 40], null]
  };
  let tween = null;
  const go = (k) => {
    const [pos, tgt] = views[k];
    const t = tgt ? new THREE.Vector3(...tgt) : world(anchors[k].p);
    const p = tgt ? new THREE.Vector3(...pos) : t.clone().add(new THREE.Vector3(...pos).multiplyScalar(0.85));
    tween = { p0: cam.position.clone(), t0: controls.target.clone(), p1: p, t1: t, u: 0 };
  };
  const setLid = (open) => { lidGoal = open ? 1 : 0; if (onLid) onLid(open); };

  controls.addEventListener('start', () => { controls.autoRotate = false; });

  // ---------- picking ----------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(ndc, cam);
    const hit = ray.intersectObjects(lidGoal ? pickables : [...pickables, ...(lid ? [lid] : [])], true)[0];
    if (hit && hit.object.userData.h && onPick) onPick(hit.object.userData.h);
  });

  // ---------- loop ----------
  const ease = (u) => u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
  const fit = () => { const w = host.clientWidth, h = host.clientHeight; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
  new ResizeObserver(fit).observe(host); fit();
  cam.position.set(260, 210, 340); controls.target.set(0, 16, 0); go('home');

  const hsEls = {};
  let last = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (tween) {
      tween.u = Math.min(1, tween.u + dt / 0.9); const k = ease(tween.u);
      cam.position.lerpVectors(tween.p0, tween.p1, k); controls.target.lerpVectors(tween.t0, tween.t1, k);
      if (tween.u >= 1) tween = null;
    }
    lidT += (lidGoal - lidT) * Math.min(1, dt * 5);
    armT += (armGoal - armT) * Math.min(1, dt * 4);
    const op = Math.min(1, armT * 1.25); arm.visible = op > 0.01;
    for (const k in aM) { aM[k].opacity = op; aM[k].depthWrite = op > 0.97; }
    floor.position.y = armT > 0.5 ? -79.9 : 0.05; floor.scale.setScalar(armT > 0.5 ? 3.4 : 1);
    controls.maxDistance = 560 + 1500 * armT;
    if (lid) {
      const cl = (x) => Math.min(1, Math.max(0, x)), a = cl(lidT / 0.4), b = cl((lidT - 0.4) / 0.35), c2 = cl((lidT - 0.75) / 0.25);
      lid.position.set(0, 118 * b, 30 * a - 64 * c2);
    }
    for (const f of paths) {
      const a = flow[f.k], cnt = a > 0 ? f.n : 0;
      f.im.count = cnt; if (!cnt) continue;
      f.off = (f.off + dt * (8 + 9 * a)) % f.L;
      for (let i = 0; i < f.n; i++) { flowAt(f, (f.off + i * f.L / f.n) % f.L); tmpM.makeTranslation(tmpV.x, tmpV.y, tmpV.z); f.im.setMatrixAt(i, tmpM); }
      f.im.instanceMatrix.needsUpdate = true;
    }
    controls.update();
    renderer.render(scene, cam);
    // hotspot overlay positions
    const w = host.clientWidth, h = host.clientHeight;
    if (tagEl) {
      const v = new THREE.Vector3(0, 70, 0).project(cam);
      tagEl.style.transform = `translate(${(v.x * 0.5 + 0.5) * w}px,${(-v.y * 0.5 + 0.5) * h}px) translate(-50%,-100%)`;
      tagEl.classList.toggle('off', armT < 0.6);
    }
    for (const id in anchors) {
      const el = hsEls[id]; if (!el) continue;
      const a = anchors[id], v = world(a.p);
      let vis = armT > 0.3 ? false : a.inside ? lidT > 0.6 && !hidden(a.p) : true;
      if (vis && a.n) vis = wn(a.n).dot(cam.position.clone().sub(v)) > 0;
      v.project(cam);
      el.style.transform = `translate(${(v.x * 0.5 + 0.5) * w}px,${(-v.y * 0.5 + 0.5) * h}px) translate(-50%,-50%)`;
      el.classList.toggle('off', !vis || v.z > 1);
    }
  });

  return {
    go, setLid, lidOpen: () => lidGoal === 1,
    spin: (on) => { controls.autoRotate = on; controls.autoRotateSpeed = 0.7; },
    bindHotspot: (id, el) => { hsEls[id] = el; },
    arm: (on) => { armGoal = on ? 1 : 0; },
    bindTag: (el) => { tagEl = el; },
    setState: (s) => {
      const blink = (s.trip || s.estop) && (performance.now() / 250 | 0) % 2;
      leds[0].emissiveIntensity = s.powered ? 2.2 : 0;
      leds[1].emissiveIntensity = s.powered && s.jet ? 2.2 : 0;
      leds[2].emissiveIntensity = s.motors ? 2.2 : (blink ? 2.2 : 0);
      ringMat.emissiveIntensity = s.motors ? 1.6 : 0;
      cap.position.y = s.estop ? -6.6 : -5.6;
      flow = { in: s.powered ? Math.max(0.3, s.iTot) : 0, jet: s.powered && s.jet ? Math.max(0.3, s.iJet) : 0, mot: s.motors ? Math.max(0.3, s.iMot) : 0 };
    }
  };
}
