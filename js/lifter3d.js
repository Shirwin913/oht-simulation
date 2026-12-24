// lifter3d.js — 跨樓層 Lifter 3D 示意（獨立頁面 lifter.html，不屬於主模擬）
//   天車在各樓層天花板下的 Port 用 E84 放貨／取貨；輸送帶把 FOUP 送到 Lifter 門口；
//   Lifter 車廂裡的移載機（Y 三節伸縮叉＋Z 升降）把 FOUP 拉進車廂，換樓層後再推出去。
//   投入口在天花板下方一點，天車捲揚只要下降一小段就能放貨。
//   機構造型（鏈條＋配重、導軌、門機、皮帶式輸送帶）是依一般做法畫的示意，不是實際圖面。
(function () {
  'use strict';
  // 嵌進主模擬（js/lifter_station.js 先設好 window.LIFTER_EMBED）：只畫 EMB.floor 這一層的 Lifter，
  //   整座畫進 EMB.root，不建自己的畫布、燈光、介面、天車；流程改由主模擬的天車放貨／取貨觸發（EMB.api，見最後面）
  const EMB = window.LIFTER_EMBED || null;
  // ---------- 尺寸（公尺） ----------
  const FLOORS = [5, 6, 7, 8, 9], FH = 5;            // 樓層、層高
  const base = f => (f - 5) * FH;                     // 該層樓板頂面高度
  const CEIL = FH - 0.3;                              // 天花板（上一層樓板底面），相對該層樓板
  const CV_TOP = 3.1;                                 // 輸送帶皮帶頂面（離地）
  const RAIL_Y = 4.45;                                // 天車軌道中心
  const CAGE_FLOOR = 2.7;                             // 車廂底板（相對樓板）
  const FORK_LO = 0.39, FORK_HI = 0.48;               // 叉子頂面（相對車廂底板）：低位在皮帶頂面下 1 cm
  const HAND_X = 1.55;                                // Lifter 門口的LD（x）：移載叉伸到這裡
  const OHT_IN = 8.5, OHT_OUT = -5.5;                 // 天車從 +x 開進來，往 -x 開走
  const SH = 1.1;                                     // 井道半寬
  const CX = 0.05, CW = 1.5, CD = 1.4, CHt = 1.25;    // 車廂中心 x、寬、深、高
  const CW_X = -0.93;                                 // 配重位置（井道後側）
  // 嵌進主模擬：主場景天花板（EMB.ceilY，世界座標）換成這裡的高度；井道畫到天花板上面一點，超過天花板的部分由主場景用裁切面切掉
  const CUT = EMB ? base(EMB.floor) + RAIL_Y + (EMB.ceilY - EMB.railY) * EMB.K : Infinity;
  const TOP = EMB ? CUT + 1.0 : base(10) + 0.4;       // 井道頂（機房）
  // 輸送帶平台（俯視）：交接段 → TRA → A1、B1-1 → TRB → B1；TRB → TR1 → TRC → C1
  const SEC_L = 0.52, GAP = 0.025;                    // 一節的長度（比 FOUP 長一點）、節與節之間的縫
  const TS = 0.6, TG = 0.14;                           // 轉向機（旋轉的那一節）長度；轉向機前後留的縫（整節轉的時候角不會撞到隔壁）
  const LD0 = SH + 0.19, LD1 = 2 * HAND_X - LD0;      // 交接段（LD在這節正中間）
  const TA_X = LD1 + TG + TS / 2;                      // TRA；A1、B1都在這條 x 上
  const A0 = TS / 2 + TG, A1E = A0 + 2 * SEC_L + GAP;  // A1＋B1-1（沿 +z）
  const TB_Z = A1E + TG + TS / 2;                      // TRB、TR1、TRC 的 z
  const TC_X = TA_X + TS + 2 * TG + SEC_L;             // TRC；C1在這條 x 上
  const PORT_L = 0.6, EXT_L = 0.5;                     // Port 那一節的長度、Port 後面的延長段
  const P0 = TB_Z + TS / 2 + TG, P1 = P0 + PORT_L, PE = P1 + GAP + EXT_L;
  const PZ = (P0 + P1) / 2;                            // B、C1 的 z：天車軌道沿 x 從這裡正上方通過

  // ---------- 場景 ----------
  const PF = EMB ? [EMB.floor] : FLOORS;              // 要畫輸送帶平台、樓層門、操作箱、井道網板的樓層
  const cv = EMB ? null : document.getElementById('c');
  const scene = EMB ? EMB.root : new THREE.Scene();
  let renderer = null, camera = null, controls = null;
  if (!EMB) {
    renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.shadowMap.enabled = true;
    scene.background = new THREE.Color(0x11161c);
    camera = new THREE.PerspectiveCamera(42, 1, 0.05, 400);
    controls = new THREE.OrbitControls(camera, cv);
    controls.enableDamping = true;  scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x30363c, 0.8));
    const sun = new THREE.DirectionalLight(0xffffff, 0.7);
    sun.position.set(14, 40, 18); sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 30, bottom: -6, near: 1, far: 90 });
    scene.add(sun);
  }

  const M = (c, o) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: 0.6, metalness: 0.1 }, o || {}));
  const box = (w, h, d, m) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.castShadow = b.receiveShadow = true; return b; };
  const cyl = (r, h, m, seg) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg || 16), m); c.castShadow = true; return c; };
  const put = (o, x, y, z, parent) => { o.position.set(x, y, z); (parent || scene).add(o); return o; };
  // 沿 x / z 方向擺的圓柱
  const cylX = (r, len, m, x, y, z, p) => { const c = cyl(r, len, m); c.rotation.z = Math.PI / 2; return put(c, x, y, z, p); };
  const cylZ = (r, len, m, x, y, z, p) => { const c = cyl(r, len, m); c.rotation.x = Math.PI / 2; return put(c, x, y, z, p); };

  // 沖孔網板貼圖（井道、車廂側板）
  function meshTex() {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(150,165,180,0.10)'; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = 'rgba(190,205,220,0.55)'; g.lineWidth = 2;
    for (let i = 0; i <= 64; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 64); g.moveTo(0, i); g.lineTo(64, i); g.stroke(); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
  }
  const MESH_T = meshTex();
  function meshPanel(w, h, parent, x, y, z, ry) {
    const t = MESH_T.clone(); t.needsUpdate = true; t.repeat.set(w / 0.12, h / 0.12);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, transparent: true, side: THREE.DoubleSide, depthWrite: false, roughness: 0.8 }));
    m.rotation.y = ry || 0; return put(m, x, y, z, parent);
  }

  const mSlab = M(0x59636d, { transparent: true, opacity: 0.5 });
  const mSteel = M(0x9aa4ad, { metalness: 0.55, roughness: 0.4 });
  const mFrame = M(0x4a5560, { metalness: 0.4, roughness: 0.5 });
  const mYellow = M(0xd8b43a, { roughness: 0.5 });
  const mDark = M(0x2e353c);
  const mChain = M(0x1c2024, { metalness: 0.7, roughness: 0.4 });
  const mDoor = M(0xc9cfd4, { metalness: 0.3, roughness: 0.45 });
  const mDoorEdge = M(0xd8653a);
  const mMotor = M(0x2f5d8a, { metalness: 0.3, roughness: 0.5 });
  const mCV = M(0x8a939c, { metalness: 0.4 }), mRoll = M(0xd5dade, { metalness: 0.7, roughness: 0.25 });
  const mFork = M(0xb9c1c8, { metalness: 0.6, roughness: 0.3 }), mFork2 = M(0x8e979f, { metalness: 0.6, roughness: 0.35 });
  const mPin = M(0xe8e8e8, { metalness: 0.8, roughness: 0.2 });
  const mRail = M(0x8a8f96, { metalness: 0.6 });
  const mOHT = M(0xf1f2ef, { roughness: 0.45 }), mBelt = M(0xd3d7db);
  const mSensor = M(0x222222), mLedG = M(0x39ff6a, { emissive: 0x39ff6a, emissiveIntensity: 0.8 });
  const mPort = new THREE.LineBasicMaterial({ color: 0x4b9be8 });
  const mUhmw = M(0xeceee8, { roughness: 0.7 });

  // ---- 輸送帶平皮帶：繞著兩端帶輪轉的一整圈平皮帶（用很多小段接成，InstancedMesh，每幀只更新 FOUP 所在那層）----
  const TR_Z = 0.215, TR_W = 0.045, TR_PR = 0.03, TR_RR = TR_PR + 0.003;   // 皮帶中心 z、寬、帶輪半徑、皮帶中心線半徑
  const TR_DEF = [[new THREE.BoxGeometry(0.018, 0.0068, TR_W + 0.0006), M(0x9cc8f0, { roughness: 0.7 })]];   // 皮帶接頭（淺色一小段，跟著皮帶繞，看得出在轉）
  const mBeltB = M(0x1f5fae, { roughness: 0.7, side: THREE.DoubleSide });                              // 藍色 PVC 皮帶
  // 一整圈平皮帶的幾何：沿著「上段→右帶輪→下段→左帶輪」把矩形斷面掃一圈，法向量連續，看起來是平滑的一條
  function beltGeo(a, b, pc, w) {
    const rr = TR_RR, h = 0.003, hw = w / 2, seg = 24, P = [[a, pc + rr, 0, 1]];
    for (let i = 0; i <= seg; i++) { const ph = Math.PI / 2 - Math.PI * i / seg; P.push([b + rr * Math.cos(ph), pc + rr * Math.sin(ph), Math.cos(ph), Math.sin(ph)]); }
    for (let i = 0; i <= seg; i++) { const ph = -Math.PI / 2 - Math.PI * i / seg; P.push([a + rr * Math.cos(ph), pc + rr * Math.sin(ph), Math.cos(ph), Math.sin(ph)]); }
    const pos = [], nor = [], idx = [];
    const strip = fn => {
      const v0 = pos.length / 3;
      P.forEach(p => fn(p).forEach(q => { pos.push(q[0], q[1], q[2]); nor.push(q[3], q[4], q[5]); }));
      for (let i = 0; i < P.length - 1; i++) { const v = v0 + i * 2; idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
    };
    strip(([x, y, nx, ny]) => [[x + nx * h, y + ny * h, -hw, nx, ny, 0], [x + nx * h, y + ny * h, hw, nx, ny, 0]]);       // 外表面
    strip(([x, y, nx, ny]) => [[x - nx * h, y - ny * h, -hw, -nx, -ny, 0], [x - nx * h, y - ny * h, hw, -nx, -ny, 0]]);   // 內面
    [-1, 1].forEach(s => strip(([x, y, nx, ny]) => [[x + nx * h, y + ny * h, s * hw, 0, 0, s], [x - nx * h, y - ny * h, s * hw, 0, 0, s]]));   // 兩側邊
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx); return g;
  }
  const cvTracks = {}, cvAng = {};
  const _im = new THREE.Matrix4(), _iq = new THREE.Quaternion(), _ip = new THREE.Vector3(), _i1 = new THREE.Vector3(1, 1, 1), _iz = new THREE.Vector3(0, 0, 1);
  function setTrack(f, u) {
    const T = cvTracks[f]; let i = 0;
    T.list.forEach(t => {
      const Ls = t.b - t.a, A = Math.PI * TR_RR, sp = t.Lt / t.N;
      for (let n = 0; n < t.N; n++) {
        let p = ((n * sp + u) % t.Lt + t.Lt) % t.Lt, x, y, r;
        if (p < Ls) { x = t.a + p; y = t.pc + TR_RR; r = 0; }                                   // 上段：往 +x
        else if ((p -= Ls) < A) { const ph = Math.PI / 2 - p / TR_RR; x = t.b + TR_RR * Math.cos(ph); y = t.pc + TR_RR * Math.sin(ph); r = ph - Math.PI / 2; }
        else if ((p -= A) < Ls) { x = t.b - p; y = t.pc - TR_RR; r = Math.PI; }                // 下段：回程
        else { p -= Ls; const ph = -Math.PI / 2 - p / TR_RR; x = t.a + TR_RR * Math.cos(ph); y = t.pc + TR_RR * Math.sin(ph); r = ph - Math.PI / 2; }
        _iq.setFromAxisAngle(_iz, r); _ip.set(x, y, t.z); _im.compose(_ip, _iq, _i1);
        T.meshes.forEach(m => m.setMatrixAt(i, _im)); i++;
      }
    });
    T.meshes.forEach(m => { m.instanceMatrix.needsUpdate = true; });
  }

  function label(text, size, color) {
    const c = document.createElement('canvas'), g = c.getContext('2d');
    c.width = 256; c.height = 96;
    g.font = 'bold 56px "Microsoft JhengHei",sans-serif'; g.fillStyle = color || '#e6e9ec';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 128, 48);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
    s.scale.set(size * 2.67, size, 1); s.renderOrder = 5; return s;
  }
  const RUNS = [], TRANS = {};
  const sqLine = (g, x, y, w) => g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, c]) => new THREE.Vector3(x + a * w / 2, y, c * w / 2))), mPort));
  // 一段直線輸送帶：一節一節的平皮帶模組，每節是獨立模組（外側板＋左右兩條平皮帶，各自一顆馬達），中間留空讓移載叉伸進來；節與節之間留小縫
  //   在自己的群組裡畫：區域 x ＝ 沿輸送帶方向、區域 z ＝ 左右；axis 'z' 的整段轉 90°（區域 x → 世界 +z）；cross ＝ 另一個座標
  function buildRun(f, key, axis, cross, secs, opts) {
    opts = opts || {};
    const b = base(f), cy = b + CV_TOP;
    const g = new THREE.Group(); scene.add(g);
    if (axis === 'x') g.position.z = cross; else { g.position.x = cross; g.rotation.y = -Math.PI / 2; }
    const id = f + key;
    buildSecs(g, cy, secs, id, opts.names);
    (opts.marks || []).forEach(({ at, name, port }) => {
      // 在席感測器（對射式光電：一側發射、另一側反射板），用 L 型支架鎖在外框上
      [-1, 1].forEach(k => put(box(0.03, 0.07, 0.004, mSteel), at, cy + 0.065, k * 0.318, g));
      put(box(0.04, 0.05, 0.03, mSensor), at, cy + 0.1, 0.33, g);
      put(box(0.012, 0.012, 0.005, mLedG), at, cy + 0.115, 0.347, g);
      put(box(0.04, 0.05, 0.006, M(0xc0392b, { metalness: 0.4 })), at, cy + 0.1, -0.322, g);
      sqLine(g, at, cy + 0.005, 0.6);
      put(label(name, 0.26, '#7fb6ee'), at, cy - 0.4, 0.6, g);
      if (!port) return;
      // Port 下方：RFID 讀取頭（讀 FOUP 底部的 tag），架在兩條皮帶中間
      put(box(0.14, 0.02, 0.1, M(0x3a3f45)), at, cy - 0.06, 0, g);
      put(box(0.1, 0.004, 0.06, M(0x2a5c8f, { emissive: 0x1a3c60, emissiveIntensity: 0.6 })), at, cy - 0.048, 0, g);
      put(box(0.14, 0.01, 0.2, mFrame), at, cy - 0.075, 0, g);
      // E84 光通訊器：在 Port 旁邊朝上
      put(box(0.12, 0.05, 0.1, mSensor), at + 0.12, cy - 0.02, -0.37, g);
      pioLeds[f][port] = put(box(0.06, 0.01, 0.05, M(0x333333, { emissive: 0x000000 })), at + 0.12, cy + 0.01, -0.37, g);
    });
    if (opts.end) {                                                     // 末端擋塊（黃色鋼座＋黑色緩衝膠）
      const xe = secs[secs.length - 1][1];
      put(box(0.04, 0.12, 0.5, mYellow), xe + 0.03, cy, 0, g);
      put(box(0.02, 0.06, 0.3, mDark), xe, cy + 0.03, 0, g);
    }
    RUNS.push({ f, id, axis, cross, lo: secs[0][0], hi: secs[secs.length - 1][1] });
  }
  // 在群組 g 裡畫幾節皮帶模組（區域 x ＝ 沿輸送帶方向），皮帶上的接頭用 cvTracks[id] 帶著走
  function buildSecs(g, cy, secs, id, names) {
    const pc = cy - TR_RR - 0.003, tlist = [];                        // pc＝帶輪中心高度（皮帶頂面＝cy）
    secs.forEach(([sa, se], si) => {
      const SL = se - sa, sc = sa + SL / 2;
      [-1, 1].forEach(k => {
        // 外側板：C 型，上翼也是導軌座
        put(box(SL, 0.17, 0.006, mCV), sc, cy - 0.065, k * 0.313, g);
        put(box(SL, 0.006, 0.05, mCV), sc, cy + 0.02, k * 0.287, g);
        put(box(SL, 0.006, 0.04, mCV), sc, cy - 0.15, k * 0.293, g);
        [sa, se].forEach(x => put(box(0.006, 0.17, 0.05, mCV), x, cy - 0.065, k * 0.29, g));
        // 導軌：每節一段，兩端微微往外撇
        put(box(SL - 0.1, 0.04, 0.012, mUhmw), sc, cy + 0.043, k * 0.27, g);
        [[sa + 0.03, 1], [se - 0.03, -1]].forEach(([x, d]) => { const o = put(box(0.065, 0.04, 0.012, mUhmw), x, cy + 0.043, k * 0.276, g); o.rotation.y = d * k * 0.25; });
        // 皮帶單元：兩端帶輪＋兩側側軌＋上段托板＋中間一顆回程托輪
        const tz = k * TR_Z, pa = sa + TR_RR + 0.012, pb = se - TR_RR - 0.012;
        [pa, pb].forEach(x => { cylZ(TR_PR, TR_W - 0.004, mSteel, x, pc, tz, g); cylZ(0.007, TR_W + 0.03, mChain, x, pc, tz, g); });
        [-1, 1].forEach(j => put(box(pb - pa + 0.05, 0.026, 0.006, mCV), sc, pc, tz + j * (TR_W / 2 + 0.006), g));
        put(box(pb - pa, 0.006, TR_W - 0.012, mFrame), sc, pc + TR_PR - 0.004, tz, g);
        cylZ(0.012, TR_W - 0.004, mSteel, sc, pc - TR_RR - 0.015, tz, g);
        [-1, 1].forEach(j => put(box(0.02, 0.03, 0.004, mCV), sc, pc - TR_RR - 0.004, tz + j * (TR_W / 2 + 0.006), g));
        // 支架：側軌 → 外側板
        [sa + 0.12, se - 0.12].forEach(x => put(box(0.03, 0.02, 0.313 - TR_Z - TR_W / 2, mCV), x, cy - 0.04, k * (0.313 + TR_Z + TR_W / 2) / 2, g));
        // 馬達：掛在皮帶下面，用時規皮帶帶動尾端帶輪
        const mx = pb - 0.17;
        put(box(0.12, 0.05, 0.055, mMotor), mx, cy - 0.12, tz, g);
        cylX(0.022, 0.05, mMotor, mx - 0.085, cy - 0.12, tz, g);
        const bl = put(box(0.012, 0.13, 0.004, M(0x1c2024)), (mx + pb) / 2, (cy - 0.12 + pc) / 2, tz + k * (TR_W / 2 + 0.014), g);
        bl.rotation.z = Math.atan2(pb - mx, pc - cy + 0.12) * -1;
        tlist.push({ a: pa, b: pb, pc, z: tz, N: 1, Lt: 2 * (pb - pa) + 2 * Math.PI * TR_RR });
      });
      // 橫撐（在叉子下面，不擋叉子）
      [sa + 0.12, se - 0.12].forEach(x => put(box(0.04, 0.02, 0.63, mFrame), x, cy - 0.163, 0, g));
      // 底板：一片鋼板封住整節底部（在叉子和馬達下面）
      put(box(SL - 0.004, 0.004, 0.62, M(0x7d868f, { metalness: 0.45, roughness: 0.45 })), sc, cy - 0.151, 0, g);
      // 每節的控制盒（區域 +z 外側）
      put(box(0.1, 0.06, 0.025, M(0x6c7680, { metalness: 0.3 })), sc, cy - 0.08, 0.33, g);
      put(box(0.012, 0.012, 0.004, mLedG), sc - 0.03, cy - 0.065, 0.344, g);
      if (names && names[si]) put(label(names[si], 0.2, '#9fb3c6'), sc, cy - 0.35, 0.55, g);
    });
    tlist.forEach(t => { const m = new THREE.Mesh(beltGeo(t.a, t.b, t.pc, TR_W), mBeltB); m.castShadow = m.receiveShadow = true; put(m, 0, 0, t.z, g); });
    const tm = TR_DEF.map(([geo, mat]) => {
      const im = new THREE.InstancedMesh(geo, mat, tlist.length); im.castShadow = im.receiveShadow = true; im.frustumCulled = false;
      g.add(im); return im;
    });
    cvTracks[id] = { list: tlist, meshes: tm };
    setTrack(id, 0);
  }
  // 轉向機（旋轉台）：上面就是一節一般的皮帶模組，整節可以繞中心轉 90°，把 FOUP 轉到另一個方向再送出去
  //   底下固定一個迴轉座（迴轉軸承＋馬達）；四根吊桿在斜角，離中心比模組的半對角線遠，轉的時候不會撞到
  function buildTransfer(f, key, x, z, name) {
    const b = base(f), cy = b + CV_TOP;
    const g = put(new THREE.Group(), x, 0, z);
    const rg = put(new THREE.Group(), 0, 0, 0, g);                      // 會旋轉的那一節
    buildSecs(rg, cy, [[-TS / 2, TS / 2]], f + 'T' + key, null);
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.03, 40), mSteel); ring.castShadow = true; put(ring, 0, cy - 0.19, 0, g);   // 迴轉軸承
    put(new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.16, 0.02, 32), mFrame), 0, cy - 0.215, 0, g);
    put(box(0.12, 0.09, 0.12, mMotor), 0.24, cy - 0.21, 0, g);                                      // 迴轉馬達＋減速機
    const R = 0.34, rl = CEIL - CV_TOP + 0.24, ry = b + (CV_TOP - 0.24 + CEIL) / 2;
    [1, -1].forEach(d => { const cb = put(box(2 * Math.SQRT2 * R + 0.04, 0.04, 0.05, mSteel), 0, cy - 0.245, 0, g); cb.rotation.y = d * Math.PI / 4; });   // X 形底座
    if (!EMB) [[1, 1], [1, -1], [-1, 1], [-1, -1]].forEach(([a, c]) => put(box(0.04, rl, 0.04, mSteel), a * R, ry, c * R, g));   // 斜角吊桿（主模擬不畫：太密會擋視線，底座直接架在平台底框上）
    put(label(name, 0.2, '#7fb6ee'), 0, cy - 0.45, 0.5, g);
    TRANS[f] = TRANS[f] || {};
    TRANS[f][key] = { rg, x, z, id: f + 'T' + key };
  }

  // =====================================================================
  // 井道：鋼構＋網板，裡面兩支車廂導軌、配重導軌，頂部機房（馬達＋減速機＋鏈輪）
  // =====================================================================
  // 嵌進主模擬：井道往下穿過 6F 樓板通到下面的樓層，從上面看是一個井口；畫一段井坑（深 PIT），再下面就看不到了
  const PIT = 3.2, H0 = EMB ? base(EMB.floor) - PIT : -0.3, HH = TOP - H0;
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b]) => put(box(0.12, HH, 0.12, mFrame), a * SH, H0 + HH / 2, b * SH));
  for (let f = 5; f <= 10; f++) {                                     // 每層的水平環梁
    if (EMB && f !== EMB.floor && f !== EMB.floor + 1) continue;
    const y = base(f) - 0.15;
    [-1, 1].forEach(k => { put(box(2 * SH, 0.1, 0.1, mFrame), 0, y, k * SH); put(box(0.1, 0.1, 2 * SH, mFrame), k * SH, y, 0); });
  }
  const HIDE_Y = CUT;                                                // 車廂底板高過天花板＝整台到上層去了，不畫
  // 側面（-x、±z）網板，每層一片（嵌進主模擬時網板一路到天花板，往下也包住井坑）
  const shaftPanels = [];
  PF.forEach(f => {
    const y0 = EMB ? H0 : base(f), y1 = EMB ? CUT : base(f) + FH - 0.3, y = (y0 + y1) / 2, h = y1 - y0;
    shaftPanels.push(meshPanel(2 * SH, h, scene, -SH, y, 0, Math.PI / 2));
    shaftPanels.push(meshPanel(2 * SH, h, scene, 0, y, -SH, 0));
    shaftPanels.push(meshPanel(2 * SH, h, scene, 0, y, SH, 0));
    // +x 面：投入口上下兩段
    const o0 = CV_TOP - 0.3, o1 = CV_TOP + 0.75, b0 = EMB ? H0 - base(f) : 0;
    shaftPanels.push(meshPanel(2 * SH, o0 - b0, scene, SH, base(f) + (o0 + b0) / 2, 0, Math.PI / 2));
    const ce = EMB ? CUT - base(f) : CEIL;
    shaftPanels.push(meshPanel(2 * SH, ce - o1, scene, SH, base(f) + (o1 + ce) / 2, 0, Math.PI / 2));
    // 投入口只有樓層門那一段（門柱 ±0.5）是開的，兩旁也封起來
    const sw = SH - 0.5, oy = base(f) + (o0 + o1) / 2;
    [-1, 1].forEach(k => shaftPanels.push(meshPanel(sw, o1 - o0, scene, SH, oy, k * (0.5 + sw / 2), Math.PI / 2)));
  });
  shaftPanels.forEach(p => { p.material.userData.shaft = true; });
  if (EMB) {                                                          // 井坑：深色坑壁＋坑底（只從井口看得到）
    const mPit = M(0x23282e, { roughness: 0.95, side: THREE.BackSide }), pw = 2 * SH + 0.3;
    const pit = put(box(pw, PIT, pw, mPit), 0, base(EMB.floor) - PIT / 2 - 0.01, 0);
    pit.material.userData.pit = true;
  }
  // 車廂導軌（T 形）：在 ±z 兩側
  [-1, 1].forEach(k => {
    put(box(0.07, HH, 0.02, mSteel), CX, H0 + HH / 2, k * 0.96);
    put(box(0.02, HH, 0.07, mSteel), CX, H0 + HH / 2, k * 0.93);
  });
  // 配重導軌：在 -x 側
  [-1, 1].forEach(k => put(box(0.04, HH, 0.04, mSteel), CW_X, H0 + HH / 2, k * 0.36));
  // 頂部機房
  put(box(2 * SH + 0.1, 0.12, 2 * SH + 0.1, mFrame), 0, TOP, 0);
  const motor = put(new THREE.Group(), -0.2, TOP + 0.35, -0.75);
  put(cylX(0.14, 0.4, mMotor, 0, 0, 0, motor), 0, 0, 0, motor);
  put(box(0.3, 0.32, 0.3, mMotor), 0.33, 0, 0, motor);                // 減速機
  const lbM = label('馬達＋減速機', 0.22, '#9cc3ea'); put(lbM, -0.2, TOP + 0.75, -0.75);
  const sprockets = [];
  [[CX, 0.18], [CW_X, 0.12]].forEach(([x, r]) => {                     // 驅動鏈輪（車廂側）、惰輪（配重側）
    [-1, 1].forEach(k => { const s = cylZ(r, 0.04, mChain, x, TOP + 0.3, k * 0.3); sprockets.push(s); });
  });
  cylX(0.025, Math.abs(CX - CW_X) + 0.1, mSteel, (CX + CW_X) / 2, TOP + 0.3, 0);   // 傳動軸
  [-1, 1].forEach(k => put(box(Math.abs(CX - CW_X), 0.025, 0.03, mChain), (CX + CW_X) / 2, TOP + 0.3 + 0.15, k * 0.3)); // 上方鏈條
  // 往下的鏈條（長度每幀更新）：車廂側兩條、配重側兩條
  const chainC = [-1, 1].map(k => put(box(0.03, 1, 0.025, mChain), CX + 0.18, 0, k * 0.3));
  const chainW = [-1, 1].map(k => put(box(0.03, 1, 0.025, mChain), CW_X + 0.12, 0, k * 0.3));
  // 配重
  const cw = put(new THREE.Group(), CW_X, 0, 0);
  put(box(0.14, 1.1, 0.6, M(0x45505a, { metalness: 0.4 })), 0, 0, 0, cw);
  for (let i = -2; i <= 2; i++) put(box(0.145, 0.015, 0.605, mFrame), 0, i * 0.2, 0, cw);
  [-1, 1].forEach(k => put(box(0.08, 0.06, 0.06, mYellow), 0, 0.5, k * 0.33, cw));     // 導靴
  const lbCw = label('配重', 0.22, '#c9d2da'); put(lbCw, 0, 0.75, 0, cw);

  // =====================================================================
  // 樓板、輸送帶（一節一節的平皮帶模組，兩條皮帶中間留給叉子通過）、樓層門機、操作箱、天車軌道
  // =====================================================================
  if (!EMB) FLOORS.concat([10]).forEach(f => {                         // 嵌進主模擬時不畫樓板（主場景有自己的地板，上面幾層的樓板會整片蓋住廠房）
    const y = base(f) - 0.15;
    put(box(8.9 - SH, 0.3, 12, mSlab), (SH + 8.9) / 2, y, 0);
    put(box(3 - SH, 0.3, 12, mSlab), -(3 + SH) / 2, y, 0);
    put(box(2 * SH, 0.3, 6 - SH, mSlab), 0, y, (6 + SH) / 2);
    put(box(2 * SH, 0.3, 6 - SH, mSlab), 0, y, -(6 + SH) / 2);
  });
  const floorDoors = {}, pioLeds = {}, opBoxes = [];
  // 操作箱（照手冊 3-3 的圖）：橫式手持觸控面板，正面中間是觸控螢幕（T/P），左右各一排 6 顆圓形按鍵，
  //   左上角 EMO 蘑菇頭（黃色底座），下面一顆小鑰匙開關，上緣「OPERATION BOX」名牌；背面握把上有 EN-SW 致能開關；
  //   底下的電纜垂到牆上的接線盒。面板面朝 +x（車廂門口那側）
  const OPB_X = SH + 0.075, OPB_Y = 1.35, OPB_Z = -0.72, OPB_W = 0.34, OPB_H = 0.27, OPB_D = 0.06;
  const OPS = { w: 0.2, h: 0.2 * 400 / 536, dy: -0.014 };          // 觸控螢幕（跟面板畫面 536×400 同比例）
  // 嵌進主模擬時整座放大 1/K 倍；操作箱是人在用的，縮回實際大小（寬 34 cm），中心離主場景地板 OPB_WY 公尺（眼睛高度 1.65 m 看得到、按得到）
  const OPB_K = EMB ? EMB.K : 1, OPB_WY = EMB ? 1.5 : OPB_Y;
  const OPB_PX = SH + 0.075 * OPB_K, OPB_PY = EMB ? RAIL_Y + (OPB_WY - EMB.railY) * EMB.K : OPB_Y;   // 操作箱中心（區域 x、相對該層樓板的高度）
  let hold = null;                                                  // 嵌入模式：可以從掛架拿起來的操作箱（見 EMB.api 後面的「手持」）
  const opKeep = [];                                                // 嵌入模式：合併零件時要留著的（EMO、EN-SW、點擊範圍）
  function textTex(t, w, h, fg, bg) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    g.fillStyle = bg; g.fillRect(0, 0, w, h); g.fillStyle = fg; g.font = `bold ${Math.round(h * 0.62)}px Consolas, monospace`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, w / 2, h / 2 + 1);
    const tx = new THREE.CanvasTexture(c); tx.anisotropy = 4; return tx;
  }
  const OPB_TEX = textTex('◈ OPERATION BOX', 256, 32, '#2a3138', '#c9ced2');
  // 依折角抹平法線：同一位置、面法線夾角小於 deg 的三角形共用平均法線（倒角的小折面看起來就是連續曲面，正面和側面的分界仍保持）
  function smoothNormals(geo, deg) {
    const p = geo.attributes.position, n = p.count, cos = Math.cos(deg * Math.PI / 180), fn = [], map = new Map();
    const a = new THREE.Vector3(), b2 = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(p, i); b2.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
      const v = new THREE.Vector3().subVectors(c, b2).cross(new THREE.Vector3().subVectors(a, b2));
      const len = v.length(); v.normalize(); fn.push(v, v, v);
      for (let j = 0; j < 3; j++) {
        const k = `${Math.round(p.getX(i + j) * 1e5)},${Math.round(p.getY(i + j) * 1e5)},${Math.round(p.getZ(i + j) * 1e5)}`;
        if (!map.has(k)) map.set(k, []); map.get(k).push({ v: i + j, w: len });
      }
    }
    const out = new Float32Array(n * 3);
    map.forEach(list => list.forEach(({ v }) => {
      const s = new THREE.Vector3();
      list.forEach(o => { if (fn[o.v].dot(fn[v]) >= cos) s.addScaledVector(fn[o.v], Math.max(o.w, 1e-9)); });
      s.normalize(); out[v * 3] = s.x; out[v * 3 + 1] = s.y; out[v * 3 + 2] = s.z;
    }));
    geo.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  }
  function buildOpBox(f, b) {
    const g = put(new THREE.Group(), OPB_PX, b + OPB_PY, OPB_Z); g.rotation.y = Math.PI / 2; g.scale.setScalar(OPB_K);   // 群組裡：+x＝看的人的右邊，+z＝朝外
    const W = OPB_W, H = OPB_H, D = OPB_D, r = 0.035;
    // 外殼：圓角矩形擠出＋大圓弧倒角（外形尺寸不變：形狀往內縮 bv，倒角再長回來），再把法線抹平，邊緣才會是圓滑的
    const bv = 0.012, hw = W / 2 + 0.006 - bv, hh = H / 2 + 0.006 - bv, rr = r - 0.006;
    const sh = new THREE.Shape();
    sh.moveTo(-hw + rr, -hh); sh.lineTo(hw - rr, -hh); sh.absarc(hw - rr, -hh + rr, rr, -Math.PI / 2, 0);
    sh.lineTo(hw, hh - rr); sh.absarc(hw - rr, hh - rr, rr, 0, Math.PI / 2); sh.lineTo(-hw + rr, hh);
    sh.absarc(-hw + rr, hh - rr, rr, Math.PI / 2, Math.PI); sh.lineTo(-hw, -hh + rr); sh.absarc(-hw + rr, -hh + rr, rr, Math.PI, Math.PI * 1.5);
    const geo = new THREE.ExtrudeGeometry(sh, { depth: D - 2 * bv, bevelEnabled: true, bevelThickness: bv, bevelSize: bv, bevelSegments: 8, curveSegments: 12 });
    geo.translate(0, 0, -(D - 2 * bv) / 2);
    smoothNormals(geo, 50);
    const mBody = M(0xd3d8dc, { roughness: 0.55 }), mKey = M(0x30373e, { roughness: 0.5 }), mBlack = M(0x1b1f23, { roughness: 0.6 });
    const parts = [];
    const hand = EMB ? put(new THREE.Group(), 0, 0, 0, g) : g;         // 主模擬：本體可以拿起來，跟掛架、接線盒分開
    const add = (o, x, y, z) => { put(o, x, y, z, hand); parts.push(o); return o; };
    add(new THREE.Mesh(geo, mBody), 0, 0, 0).castShadow = true;
    const fz = D / 2;
    add(box(OPS.w + 0.024, OPS.h + 0.024, 0.004, M(0x3a4148)), 0, OPS.dy, fz + 0.001);                 // 螢幕外框
    add(box(OPS.w, OPS.h, 0.003, M(0x10273d, { emissive: 0x16426e, emissiveIntensity: 0.55 })), 0, OPS.dy, fz + 0.003);   // T/P
    // 左右兩排按鍵
    [-1, 1].forEach(sd => {
      for (let i = 0; i < 6; i++) {
        const y = 0.036 - i * 0.023, x = sd * (OPS.w / 2 + 0.034);   // 左排在 EMO 和鑰匙開關下面
        add(box(0.024, 0.02, 0.004, M(0xbfc5ca)), x, y, fz + 0.001);
        const k = cyl(0.0075, 0.006, mKey, 20); k.rotation.x = Math.PI / 2; add(k, x, y, fz + 0.004);
      }
    });
    // 名牌、下方銘板
    const np = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.016), new THREE.MeshStandardMaterial({ map: OPB_TEX, roughness: 0.7 }));
    add(np, 0.035, H / 2 - 0.014, fz + 0.002);
    add(box(0.05, 0.012, 0.003, mBlack), 0, -H / 2 + 0.016, fz + 0.001);
    // EMO：左上角，黃色底座＋紅色蘑菇頭（向外凸）；下面一顆小鑰匙開關和指示燈
    const ex = -W / 2 + 0.04, ey = H / 2 - 0.035;
    const ring = cyl(0.03, 0.012, M(0xe8c21c, { roughness: 0.45 }), 28); ring.rotation.x = Math.PI / 2; add(ring, ex, ey, fz + 0.006);
    const emo = cyl(0.022, 0.024, M(0xd02020, { roughness: 0.35 }), 28); emo.rotation.x = Math.PI / 2; add(emo, ex, ey, fz + 0.022);
    emo.userData.emo = true;
    const ky = ey - 0.043, kx = -(OPS.w / 2 + 0.034) - 0.004;
    const ks = cyl(0.0065, 0.008, mBlack, 16); ks.rotation.x = Math.PI / 2; add(ks, kx, ky, fz + 0.004);
    add(box(0.002, 0.008, 0.002, M(0xe6e6e6)), kx, ky, fz + 0.009);
    add(cyl(0.0028, 0.004, M(0x3bd25a, { emissive: 0x2a9a40, emissiveIntensity: 0.8 }), 10), kx + 0.016, ky, fz + 0.002).rotation.x = Math.PI / 2;
    // 背面握把＋EN-SW（三段式致能開關，握在中段才 ON）
    add(box(0.06, 0.15, 0.03, mBody), -W / 2 + 0.07, -0.01, -fz - 0.012);
    const en = add(box(0.016, 0.05, 0.018, M(0x2b2f33, { emissive: 0x000000 })), -W / 2 + 0.04, -0.01, -fz - 0.016);
    en.userData.ensw = true;
    // 掛架（鎖在井道框上）、電纜往下垂到接線盒
    put(box(0.08, 0.05, 0.07, mFrame), 0, H / 2 - 0.02, -fz - 0.04, g);
    put(box(0.3, 0.02, 0.02, mFrame), 0, H / 2 + 0.005, -fz - 0.062, g);
    const cl = OPB_WY - 0.5 - H / 2;
    const cab0 = put(cyl(0.01, cl, mBlack, 10), 0.02, -H / 2 - cl / 2, -0.01, g);
    put(box(0.09, 0.12, 0.06, M(0x9aa4ad)), 0.02, -H / 2 - cl - 0.05, -fz - 0.02, g);
    if (EMB) {                                                        // 主模擬會把不動的零件合併：只留 EMO、EN-SW 和一個看不見的點擊範圍
      const hit = put(box(W, H, D, mBody), 0, 0, 0, hand); hit.visible = false;
      const dock = put(box(0.32, 0.27, 0.06, mBody), 0, 0, -fz - 0.05, g); dock.visible = false; dock.userData.dock = true;   // 掛架的點擊範圍：手持時點這裡＝掛回去
      [hit, emo, en, dock].forEach(o => { o.userData.opBox = f; opBoxes.push(o); opKeep.push(o); });
      const cab = put(new THREE.Mesh(new THREE.BufferGeometry(), M(0x1b1f23, { roughness: 0.6 })), 0, 0, 0, g); cab.visible = false; cab.frustumCulled = false;   // 拿起來之後的電纜（每次移動重算）
      opKeep.push(hand, cab0, cab);
      hold = { g, hand, cab0, cab, cabA: new THREE.Vector3(0.02, -H / 2 - cl + 0.01, -0.01), floorY: -OPB_WY + 0.014, k: 0, on: false, near: false, drag: false, off: { lo: [0, 0], hi: [0, 0] } };
      return;
    }
    parts.forEach(o => { o.userData.opBox = f; opBoxes.push(o); });
  }
  if (EMB) put(label(EMB.floor + 'F', 0.9), -1.9, base(EMB.floor) + 1.2, 1.9);   // 樓層名牌貼在井道旁
  PF.forEach(f => {
    const b = base(f);
    if (!EMB) put(label(f + 'F', 0.9), -3.6, b + 1.2, 4.5);
    // ---- 輸送帶平台（俯視是 L 型再分岔）----
    //   Lifter 門口的交接段 → TRA → A1、B1-1（往 +z）→ TRB ─┬→ B1（往 +z）
    //                                                              └→ TR1（往 +x）→ TRC → C1（往 +z）
    //   B、C1 在天車軌道正下方；Port 後面再接一節延長段，最後一組吊架裝在延長段上，不在天車車體走的範圍內
    pioLeds[f] = {};
    buildRun(f, 'LD', 'x', 0, [[LD0, LD1]], { marks: [{ at: HAND_X, name: 'LD' }] });
    buildTransfer(f, 'A', TA_X, 0, 'TRA');
    buildRun(f, 'AL', 'z', TA_X, [[A0, A0 + SEC_L], [A0 + SEC_L + GAP, A1E]], { names: ['A1', 'B1-1'] });
    buildTransfer(f, 'B', TA_X, TB_Z, 'TRB');
    buildRun(f, 'TR', 'x', TB_Z, [[TA_X + TS / 2 + TG, TC_X - TS / 2 - TG]], { names: ['TR1'] });
    buildTransfer(f, 'C', TC_X, TB_Z, 'TRC');
    [['B', TA_X], ['C', TC_X]].forEach(([k, x]) => {
      buildRun(f, k + 'L', 'z', x, [[P0, P1]], { marks: [{ at: PZ, name: k + '1', port: k }], end: true });
      // 延長段：沒有皮帶，只是 Port 那節的外框往外延伸的鋼架，最後一組吊架鎖在這裡
      const cy = b + CV_TOP, L0 = P1 + 0.05, EL = PE - L0, ec = L0 + EL / 2;
      [-1, 1].forEach(j => {
        put(box(0.05, 0.1, EL, mFrame), x + j * 0.29, cy - 0.1, ec);                       // 兩側縱樑
        put(box(0.012, 0.012, 0.012, mFrame), x + j * 0.29, cy - 0.04, PE - 0.01);
      });
      put(box(0.63, 0.06, 0.05, mFrame), x, cy - 0.12, PE - 0.025);                       // 尾端橫樑
      put(box(0.63, 0.04, 0.04, mFrame), x, cy - 0.12, L0 + 0.02);                        // 接 Port 那節的橫樑
    });
    // 底部擋板＋四周護板：整個平台（含 B、C1中間那塊）底下用一格一格的正方形鋼板封起來，像輕鋼架天花板；
    //   外圍一圈護板圍住機構。格子對齊同一個網格，用「哪些格子跟平台範圍重疊」決定形狀，護板就沿著外圍格子的邊
    const TH = 0.45, UH = 0.355, T = 0.25, gx0 = LD0 - 0.02, gz0 = -0.5;
    const areas = [[gx0, TA_X + TH, -UH, UH], [TA_X - TH, TA_X + TH, -TH, TB_Z], [TA_X - TH, TC_X + TH, TB_Z - TH, PE + 0.1]];
    const NX = Math.ceil((TC_X + TH - gx0) / T), NZ = Math.ceil((PE + 0.1 - gz0) / T), cell = new Set();
    const ov = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > 0.04;
    for (let i = 0; i < NX; i++) for (let k = 0; k < NZ; k++) {
      const x0 = gx0 + i * T, z0 = gz0 + k * T;
      if (areas.some(([a0, a1, c0, c1]) => ov(x0, x0 + T, a0, a1) && ov(z0, z0 + T, c0, c1))) cell.add(i + ',' + k);
    }
    const yb = b + CV_TOP - 0.29, has = (i, k) => cell.has(i + ',' + k);
    const tiles = new THREE.InstancedMesh(new THREE.BoxGeometry(T - 0.008, 0.01, T - 0.008),
      M(0x9aa3ab, { metalness: 0.3, roughness: 0.6 }), cell.size);
    const grid = new THREE.InstancedMesh(new THREE.BoxGeometry(T, 0.008, T), M(0x3c444c, { metalness: 0.4, roughness: 0.5 }), cell.size);
    const mtx = new THREE.Matrix4(); let n = 0;
    const mPanel = M(0xb8c0c7, { metalness: 0.35, roughness: 0.5 }), PH = 0.25;
    cell.forEach(key => {
      const [i, k] = key.split(',').map(Number), cx = gx0 + (i + 0.5) * T, cz = gz0 + (k + 0.5) * T;
      mtx.makeTranslation(cx, yb, cz); tiles.setMatrixAt(n, mtx);
      mtx.makeTranslation(cx, yb + 0.002, cz); grid.setMatrixAt(n++, mtx);        // 格子之間的深色龍骨（略高一點，從下面看是縫）
      // 護板：這格的某一邊外面沒有格子就立一片；朝 Lifter 井道那一邊（x = gx0）留空給牙叉進出
      [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dz]) => {
        if (has(i + dx, k + dz) || (dx === -1 && i === 0)) return;
        const px = cx + dx * T / 2, pz = cz + dz * T / 2;
        put(box(dx ? 0.015 : T, PH, dz ? 0.015 : T, mPanel), px, yb + PH / 2, pz);
        put(box(dx ? 0.03 : T, 0.02, dz ? 0.03 : T, mFrame), px, yb + PH, pz);       // 上緣收邊
      });
    });
    [tiles, grid].forEach(im => { im.instanceMatrix.needsUpdate = true; im.receiveShadow = true; scene.add(im); });
    // 吊架：天花板下來的 C 型鋼＋橫擔。[x, z, 橫擔方向, 吊桿離中心]；靠天車軌道那一側的吊桿都離軌道中心 0.4 m 以上
    //   （轉向機自己有斜角的四根吊桿，見 buildTransfer）
    //   主模擬：只留四組共 8 根（B1、C1 尾端共用一支長橫擔），再加平台外側兩個轉角（TRC、TRA）各一根；一路接到主場景的天花板，頂端有固定座
    const htop = EMB ? CUT - b : CEIL;
    [[LD0 + 0.35, 0, 'z', 0.41], [TA_X, A0 + SEC_L + GAP / 2, 'x', 0.41], [(TA_X + TC_X) / 2, TB_Z, 'z', 0.36]].concat(EMB ? [[(TA_X + TC_X) / 2, PE - 0.15, 'x', (TC_X - TA_X) / 2 + 0.41]]
      : [[TA_X, PE - 0.15, 'x', 0.41], [TC_X, PE - 0.15, 'x', 0.41]]).forEach(([x, z, d, h]) => {
      const cy = b + CV_TOP, rl = htop - CV_TOP + 0.2, ry = b + (CV_TOP - 0.2 + htop) / 2;
      put(box(d === 'x' ? 2 * h + 0.04 : 0.05, 0.05, d === 'z' ? 2 * h + 0.04 : 0.05, mSteel), x, cy - 0.2, z);
      [-1, 1].forEach(k => { const hx = d === 'x' ? x + k * h : x, hz = d === 'z' ? z + k * h : z; put(box(0.04, rl, 0.04, mSteel), hx, ry, hz);
        if (EMB) put(box(0.16, 0.03, 0.16, mSteel), hx, CUT - 0.02, hz); });
    });
    if (EMB) [[TC_X, TB_Z], [TA_X, 0]].forEach(([tx, tz]) => {          // TRC、TRA 轉角各一根：鎖在轉向機 X 形底座的外側端，離中心夠遠，轉的時候不會撞到
      const hx = tx + 0.34, hz = tz - 0.34, y0 = b + CV_TOP - 0.24;
      put(box(0.04, htop - (y0 - b), 0.04, mSteel), hx, (y0 + b + htop) / 2, hz); put(box(0.16, 0.03, 0.16, mSteel), hx, CUT - 0.02, hz);
    });
    // ---- 樓層門（往 -z 滑開）：門框、上方滑軌、門機 ----
    const dy = b + CV_TOP + 0.22;
    put(box(0.1, 0.1, 1.9, mFrame), SH + 0.06, b + CV_TOP + 0.8, -0.45);    // 上方滑軌
    put(box(0.1, 0.1, 1.0, mFrame), SH + 0.06, b + CV_TOP - 0.32, 0);      // 門檻
    put(box(0.09, 0.04, 1.9, mFrame), SH + 0.13, dy - 0.5, -0.45);           // 下方滑軌（門下緣的導槽，跟上方滑軌一樣長）
    [-1, 1].forEach(k => put(box(0.012, 0.03, 1.9, mSteel), SH + 0.13 + k * 0.03, dy - 0.47, -0.45));   // 導槽兩側的唇邊
    [-1, 1].forEach(k => put(box(0.1, 1.2, 0.06, mFrame), SH + 0.06, dy, k * 0.5)); // 門柱
    put(box(0.2, 0.18, 0.3, mMotor), SH + 0.12, b + CV_TOP + 0.98, -1.05);   // 門機
    const door = put(new THREE.Group(), SH + 0.13, dy, 0);
    put(box(0.03, 0.95, 0.9, mDoor), 0, 0, 0, door);
    put(box(0.035, 0.95, 0.03, mDoorEdge), 0, 0, 0.45, door);
    put(box(0.04, 0.1, 0.12, mSteel), 0, 0.5, 0, door);                    // 吊輪
    floorDoors[f] = door;
    // 門口安全光柵
    [-1, 1].forEach(k => put(box(0.03, 0.9, 0.03, M(0xd8b43a)), SH + 0.2, dy, k * 0.56));
    // ---- 每層操作箱（OPERATION BOX）：手持式觸控面板，掛在井道旁的掛架上，在人員高度 ----
    //   點操作箱會走到它前面、打開觸控面板（js/lifter_hmi.js）
    buildOpBox(f, b);
    put(label('操作箱', EMB ? 0.08 * OPB_K : 0.2, '#c9d2da'), EMB ? OPB_PX : SH + 0.25, b + OPB_PY + (EMB ? 0.2 * OPB_K : 0.27), OPB_Z);
    // ---- 天車軌道：沿 x 通過 B、C1 正上方 ----
    //   C 形斷面：頂板＋兩側壁＋底部兩片內翻的走行面，中間開槽讓天車吊下來；走行部在軌道裡面
    if (EMB && f === EMB.floor) return;                                 // 主模擬那一層：天車軌道就是主場景的軌道
    const RL = OHT_IN - OHT_OUT + 1, RC = (OHT_IN + OHT_OUT) / 2;
    put(box(RL, 0.02, 0.36, mRail), RC, b + RAIL_Y + 0.19, PZ);
    [-1, 1].forEach(k => {
      put(box(RL, 0.29, 0.02, mRail), RC, b + RAIL_Y + 0.045, PZ + k * 0.17);
      put(box(RL, 0.02, 0.09, mRail), RC, b + RAIL_Y - 0.09, PZ + k * 0.135);
    });
    for (let x = -5; x <= 8; x += 4) put(box(0.04, CEIL - RAIL_Y - 0.2, 0.04, mSteel), x, b + (RAIL_Y + 0.2 + CEIL) / 2, PZ);
    const arr = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 12), M(0x7f77dd));
    arr.rotation.z = Math.PI / 2; put(arr, 6, b + RAIL_Y + 0.36, PZ);
  });

  // =====================================================================
  // 車廂：鋼框＋網板、導靴、頂部掛鏈點、車廂門（往 -z 滑開）
  // 移載機：Z 軸兩支線性滑軌＋滾珠螺桿＋底部馬達；Y 軸三節伸縮叉，頂板上有三根定位銷
  // =====================================================================
  const cage = new THREE.Group(); scene.add(cage);
  const cx0 = CX - CW / 2, cx1 = CX + CW / 2;
  put(box(CW, 0.08, CD, mFrame), CX, 0.04, 0, cage);                                   // 底座
  put(box(CW, 0.08, CD, mFrame), CX, CHt, 0, cage);                                    // 頂框
  [[cx0, -1], [cx1, -1], [cx1, 1], [cx0, 1]].forEach(([x, b]) => put(box(0.06, CHt, 0.06, mFrame), x, CHt / 2, b * (CD / 2 - 0.03), cage));
  meshPanel(CD, CHt - 0.08, cage, cx0, CHt / 2, 0, Math.PI / 2);
  meshPanel(CW, CHt - 0.08, cage, CX, CHt / 2, -CD / 2, 0);
  meshPanel(CW, CHt - 0.08, cage, CX, CHt / 2, CD / 2, 0);
  [-1, 1].forEach(k => [0.12, CHt - 0.1].forEach(y => put(box(0.12, 0.08, 0.2, mYellow), CX, y, k * (CD / 2 + 0.1), cage))); // 導靴
  put(box(0.5, 0.12, 0.7, mFrame), CX + 0.18, CHt + 0.1, 0, cage);                    // 掛鏈橫樑
  put(box(0.1, 0.1, CD, mFrame), cx1 - 0.02, CHt - 0.12, 0, cage);                     // 車廂門上方滑軌
  const cageDoor = put(new THREE.Group(), cx1 + 0.03, 0.62, 0, cage);
  put(box(0.03, 0.95, 0.9, mDoor), 0, 0, 0, cageDoor);
  put(box(0.035, 0.95, 0.03, mDoorEdge), 0, 0, 0.45, cageDoor);
  put(box(0.18, 0.14, 0.22, mMotor), cx1 - 0.12, CHt - 0.25, -0.58, cage);              // 車廂門機
  // Z 軸
  const ZX = cx0 + 0.16;
  [-1, 1].forEach(k => put(box(0.05, CHt - 0.12, 0.05, mSteel), ZX, CHt / 2, k * 0.28, cage)); // 線性滑軌
  put(cyl(0.018, CHt - 0.2, mPin), ZX, CHt / 2, 0, cage);                               // 滾珠螺桿
  put(box(0.16, 0.14, 0.16, mMotor), ZX, 0.15, 0, cage);                                // Z 軸馬達
  const zCar = put(new THREE.Group(), 0, 0, 0, cage);                                   // Z 滑台（跟著上下）
  put(box(0.1, 0.18, 0.66, mFrame), ZX + 0.06, -0.12, 0, zCar);                          // 滑塊座
  put(box(0.9, 0.04, 0.3, mFrame), ZX + 0.5, -0.14, 0, zCar);                            // 托臂（滑塊座 → 固定節底下）
  // Y 軸三節伸縮叉（頂面 = zCar 原點）：上下疊在一起，伸到底時每兩節之間都還重疊 20 cm 以上，不會懸空斷開
  //   上節（托 FOUP 的那片）只比 FOUP 長一點、寬度跟 FOUP 差不多，伸出去不會碰到後面排隊的 FOUP；
  //   中節較長，負責把行程接出去；固定節鎖在托臂上不動
  const FORK_C = 0.2, FORK_W = 0.34;                                                     // 固定節中心（x）、叉子寬（FOUP 寬約 0.47，皮帶在兩側托 FOUP 邊緣）
  const FL_B = 0.9, FL_M = 1.21, FL_T = 0.44;                                            // 固定節、中節、上節長度
  const stage = (L, w, h, y, m, lip) => {                                                // 一節：板子＋兩側導軌條
    const g = put(new THREE.Group(), 0, y, 0, zCar);
    put(box(L, h, w, m), 0, 0, 0, g);
    if (lip) [-1, 1].forEach(k => put(box(L, h + 0.012, 0.012, mFrame), 0, 0.006, k * (w / 2 - 0.006), g));
    return g;
  };
  const forkBase = stage(FL_B, FORK_W + 0.02, 0.05, -0.095, mFork2, true);                // 固定節（鎖在托臂上）
  const forkMid = stage(FL_M, FORK_W, 0.04, -0.05, mFork, true);                          // 中節
  const forkTop = stage(FL_T, FORK_W, 0.03, -0.015, mFork, false);                        // 上節（原點＝FOUP 中心）
  [-1, 1].forEach(k => put(box(FL_T - 0.04, 0.004, 0.05, M(0x2b3035)), 0, 0.017, k * (FORK_W / 2 - 0.04), forkTop));   // 止滑墊
  [[0.11, 0], [-0.07, 0.07], [-0.07, -0.07]].forEach(([x, z]) => put(cyl(0.012, 0.025, mPin, 10), x, 0.027, z, forkTop)); // 三根定位銷
  put(box(0.14, 0.08, 0.12, mMotor), -FL_B / 2 + 0.08, -0.04, FORK_W / 2 + 0.08, forkBase);   // Y 軸馬達（固定節尾端側面）  put(label('車廂', 0.28, '#c9d2da'), CX - 0.4, CHt + 0.4, 0.75, cage);

  // =====================================================================
  // 天車：走行輪、車體、前後蓋、捲揚、三條吊帶、夾爪
  // =====================================================================
  // 天車、FOUP 用主模擬的模型（js/lifter_models.js），縮小 K 倍配合這頁的尺寸
  //   嵌進主模擬時不用：天車就是主模擬的天車，FOUP 用主模擬的 FOUP（位置由 EMB.api 交出去）
  const LM = EMB ? null : window.LifterModels;
  const oht = new THREE.Group(); if (!EMB) scene.add(oht);                               // 原點在軌道中心
  const ohtM = EMB ? null : LM.makeOHT();
  if (ohtM) {
    ohtM.group.scale.setScalar(LM.K); ohtM.group.rotation.y = Math.PI;                   // 模型車頭 +x → 這頁往 -x 開
    ohtM.group.traverse(o => { if (o.isMesh) o.castShadow = true; });
    oht.add(ohtM.group);
    const oLabel = label('天車', 0.3, '#b9b4ff'); put(oLabel, 0, 0.45, 0, oht);
  }
  const FOUP_SINK = EMB ? 0 : (LM.GRIP_REST - LM.FOUP_OFF) * LM.K;                       // 吊著時 FOUP 底部離軌道中心多少（負值）
  const FOUP_R = Math.PI / 2;                                                           // 吊著、放在 Port 上的 FOUP 朝向：和主模擬一樣，門朝軌道側面

  const foup = new THREE.Group(); if (!EMB) scene.add(foup);
  if (!EMB) { const foupM = LM.makeFOUP(); foupM.scale.setScalar(LM.K); foup.add(foupM); }

  // ---------- 流程（和對話裡的 2D 動畫一樣） ----------
  const lerp = (a, b, p) => a + (b - a) * p, clamp = v => Math.max(0, Math.min(1, v));
  const ease = p => p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
  const SIG = ['Load req', 'UnLoad req', 'Access', 'Access Ans', 'Access Comp', 'AccessCompAns', '在荷確認'];
  const E84 = ['VALID', 'CS_0', 'TR_REQ', 'BUSY', 'COMPT', 'L_REQ', 'U_REQ', 'READY'];
  const seq = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
  const start = R => [['VALID', 'CS_0'], ['VALID', 'CS_0', R], ['VALID', 'CS_0', R, 'TR_REQ'], ['VALID', 'CS_0', R, 'TR_REQ', 'READY'], ['VALID', 'CS_0', R, 'TR_REQ', 'READY', 'BUSY']];
  const mid = R => ['VALID', 'CS_0', R, 'TR_REQ', 'READY', 'BUSY'];
  const fin = [['VALID', 'CS_0', 'TR_REQ', 'READY', 'BUSY'], ['VALID', 'CS_0', 'READY', 'COMPT'], ['VALID', 'CS_0', 'COMPT'], []];
  const A = ['Load req', 'Access', 'Access Ans'], B = ['在荷確認', 'UnLoad req', 'Access', 'Access Ans'];
  // 輸送帶上的路線：起點 [x, z]，後面每一項是移動到 [x, z]，或 { rot: [轉向機], to: 角度 }（轉向機整節轉到這個角度）
  //   角度 0 ＝ 皮帶沿 x、-π/2 ＝ 皮帶沿 z；FOUP 在轉向機上的話跟著一起轉
  //   移動一公尺算 1、轉一次算 0.6，照比例分配這一步的時間
  const RZ = -Math.PI / 2;
  const TPOS = { A: [TA_X, 0], B: [TA_X, TB_Z], C: [TC_X, TB_Z] };
  function route(s, f, pts, p) {
    const w = []; let px = pts[0][0], pz = pts[0][1];
    pts.slice(1).forEach(it => { if (Array.isArray(it)) { w.push(Math.hypot(it[0] - px, it[1] - pz)); px = it[0]; pz = it[1]; } else w.push(0.6); });
    let t = p * w.reduce((a, v) => a + v, 0), x = pts[0][0], z = pts[0][1];
    s.rot = Object.assign({}, s.rot);
    for (let i = 1; i < pts.length; i++) {
      const it = pts[i], q = clamp(t / w[i - 1]); t -= w[i - 1];
      if (Array.isArray(it)) { x = lerp(x, it[0], q); z = lerp(z, it[1], q); }
      else it.rot.forEach(k => {
        const id = f + k, a0 = s.rot[id], a = lerp(a0, it.to, q);
        if (Math.hypot(x - TPOS[k][0], z - TPOS[k][1]) < 0.05) s.fr += a - a0;   // FOUP 在這台上：跟著轉
        s.rot[id] = a;
      });
      if (q < 1) break;
    }
    s.foup = { m: 'cv', f, x, z };
  }
  const S = [
    { t: '天車沿軌道開過來，停在 6F C1 正上方（Port 在天花板下方，靠近天車）', o: 1, d: 2.5, f: (s, p) => { s.oht.x = lerp(OHT_IN, TC_X, p); } },
    { t: 'E84 交握開始：天車送 VALID + CS_0，Port 回 L_REQ；天車送 TR_REQ，Port 回 READY，天車送 BUSY', o: 1, d: 3, e: p => seq(start('L_REQ'), p), f: s => { s.oht.x = TC_X; } },
    { t: 'BUSY 期間吊具只下降一小段，就把 FOUP 放到 Port 上', o: 1, d: 1.6, e: p => p < .9 ? mid('L_REQ') : fin[0], f: (s, p) => { s.oht.h = p; } },
    { t: 'Port 的在席感測器偵測到 FOUP，關掉 L_REQ；夾爪鬆開、吊具收回', o: 1, d: 1.6, e: () => fin[0], f: (s, p) => { s.foup = { m: 'cv', f: 6, x: TC_X, z: PZ }; s.oht.h = 1 - p; } },
    { t: '交握結束：天車關 BUSY、TR_REQ，送 COMPT；Port 關 READY；最後天車關 VALID、CS_0、COMPT', o: 1, d: 2.4, e: p => seq(fin.slice(1), p), f: () => {} },
    { t: '天車沿軌道繼續往前開走', o: 1, d: 2.2, f: (s, p) => { s.oht.x = lerp(TC_X, OHT_OUT, p); } },
    { t: 'C1把 FOUP 送進TRC；TRC 載著 FOUP 轉 90°，再經TR1送到TRB', o: 1, d: 3.8,
      f: (s, p) => route(s, 6, [[TC_X, PZ], [TC_X, TB_Z], { rot: ['C'], to: 0 }, [TA_X, TB_Z]], p) },
    { t: 'TRB 載著 FOUP 轉 90°（TRA 同時轉過來接貨），經過B1-1、A1送進TRA', o: 1, d: 3.6,
      f: (s, p) => route(s, 6, [[TA_X, TB_Z], { rot: ['B', 'A'], to: RZ }, [TA_X, 0]], p) },
    { t: 'TRA 載著 FOUP 轉回來，把 FOUP 送到 Lifter 門口的LD，送出 Load req', d: 2.2, il: ['Load req'],
      f: (s, p) => route(s, 6, [[TA_X, 0], { rot: ['A'], to: 0 }, [HAND_X, 0]], p) },
    { t: 'Lifter 把車廂開到 6F（鏈條帶動，配重往反方向走）', d: 2, il: ['Load req'], f: (s, p) => { s.cage = lerp(C0, 6, p); } },
    { t: '打開車廂門和 6F 樓層門；Lifter 送 Access，輸送帶回 Access Ans', d: 1.6, il: A, f: (s, p) => { s.cd = p; s.fd[6] = p; } },
    { t: '叉子在低位（比皮帶低一點），三節伸縮叉從兩條皮帶中間伸到 FOUP 底下', d: 2, il: A, f: (s, p) => { s.fy = p; } },
    { t: 'Z 軸上升，叉子頂板的定位銷卡進 FOUP 底部，把 FOUP 從皮帶上托起來', d: 1.3, il: A, f: (s, p) => { s.foup = { m: 'fork' }; s.fz = p; } },
    { t: 'Y 軸縮回車廂，「在荷確認」亮起', d: 2, il: ['在荷確認', 'Access'], f: (s, p) => { s.fy = 1 - p; } },
    { t: '關上車廂門和 6F 樓層門，送出 Access Comp', d: 1.6, il: ['在荷確認', 'Access Comp', 'AccessCompAns'], f: (s, p) => { s.cd = 1 - p; s.fd[6] = 1 - p; } },
    { t: '車廂載著 FOUP 開到 8F', d: 3.4, il: ['在荷確認'], f: (s, p) => { s.cage = lerp(6, 8, p); } },
    { t: '8F 輸送帶送出 UnLoad req，打開車廂門和 8F 樓層門', d: 1.6, il: B, f: (s, p) => { s.cd = p; s.fd[8] = p; } },
    { t: 'Y 軸往前伸到 8F 輸送帶上方', d: 2, il: B, f: (s, p) => { s.fy = p; } },
    { t: 'Z 軸下降，叉子降到皮帶下面，FOUP 落在皮帶上', d: 1.3, il: B, f: (s, p) => { s.fz = 1 - p; } },
    { t: 'Y 軸縮回、關門，送出 Access Comp，「在荷確認」熄滅', d: 2.4, il: ['Access Comp', 'AccessCompAns'], f: (s, p) => { s.foup = { m: 'cv', f: 8, x: HAND_X, z: 0 }; s.fy = p < .5 ? 1 - p * 2 : 0; const c = p < .5 ? 1 : 1 - (p - .5) * 2; s.cd = c; s.fd[8] = c; } },
    { t: '8F 輸送帶把 FOUP 從LD送進TRA；TRA 載著 FOUP 轉 90°（TRB 同時轉成同一個方向），FOUP 往 A1、B1-1走', o: 1, d: 3.4,
      f: (s, p) => route(s, 8, [[HAND_X, 0], [TA_X, 0], { rot: ['A', 'B'], to: RZ }, [TA_X, TB_Z]], p) },
    { t: 'FOUP 直接穿過TRB，送到 B1，等天車來取', o: 1, d: 2,
      f: (s, p) => route(s, 8, [[TA_X, TB_Z], [TA_X, PZ]], p) },
    { t: '8F 的天車開過來，停在 B1 上方', o: 1, d: 2.5, f: (s, p) => { s.oht.f = 8; s.oht.x = lerp(OHT_IN, TA_X, p); } },
    { t: 'E84 交握開始：天車送 VALID + CS_0，Port 回 U_REQ；天車送 TR_REQ，Port 回 READY，天車送 BUSY', o: 1, d: 3, e: p => seq(start('U_REQ'), p), f: s => { s.oht.x = TA_X; } },
    { t: 'BUSY 期間吊具下降一小段，夾爪夾住 FOUP 頂部的 flange', o: 1, d: 1.6, e: () => mid('U_REQ'), f: (s, p) => { s.oht.h = p; } },
    { t: '吊具把 FOUP 吊起來，Port 偵測到貨被取走後關掉 U_REQ', o: 1, d: 1.6, e: p => p < .2 ? mid('U_REQ') : fin[0], f: (s, p) => { s.foup = { m: 'oht' }; s.oht.h = 1 - p; } },
    { t: '交握結束：天車關 BUSY、TR_REQ，送 COMPT；Port 關 READY；最後天車關 VALID、CS_0、COMPT', o: 1, d: 2.4, e: p => seq(fin.slice(1), p), f: () => {} },
    { t: '天車載著 FOUP 沿軌道繼續往前開走', o: 1, d: 2.4, f: (s, p) => { s.oht.x = lerp(TA_X, OHT_OUT, p); } }
  ];
  const starts = []; let tot = 0; S.forEach(x => { starts.push(tot); tot += x.d; });
  let C0 = 7;                                          // 循環開始時車廂停的樓層（操作面板手動開過車廂後，從那層重新開始）
  const init = () => ({ cage: C0, cd: 0, fd: { 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 }, fy: 0, fz: 0, foup: { m: 'oht' }, oht: { f: 6, x: OHT_IN, h: 0 },
    // FOUP 的朝向：跟一般天車下貨一樣，門朝軌道側面（軌道沿 x → 轉 90°）；在轉向機上會跟著轉
    fr: FOUP_R, rot: FLOORS.reduce((o, f) => Object.assign(o, { [f + 'A']: 0, [f + 'B']: 0, [f + 'C']: RZ }), {}) });
  function state(t) {
    const s = init(); let idx = S.length - 1, cp = 1;
    for (let i = 0; i < S.length; i++) {
      const p = (t - starts[i]) / S[i].d;
      if (p >= 1) { S[i].f(s, 1); continue; }
      if (p >= 0) { cp = clamp(p); S[i].f(s, ease(cp)); idx = i; }
      break;
    }
    return { s, idx, cp };
  }

  // ---------- 套用狀態到 3D ----------
  const foupPos = new THREE.Vector3();
  const CMIN = base(5) + CAGE_FLOOR, CMAX = base(9) + CAGE_FLOOR;
  let lastCage = null, sprAng = 0;
  function apply(s, e84on) {
    PF.forEach(f => { floorDoors[f].position.z = -s.fd[f] * 0.95; });
    const cy = base(s.cage) + CAGE_FLOOR;
    cage.position.set(0, cy, 0);
    cage.visible = cy < HIDE_Y;                                      // 嵌進主模擬：升進天花板封板裡就不畫
    cageDoor.position.z = -s.cd * 0.95;
    // 配重：和車廂反方向
    const wy = CMIN + CMAX - cy + 1.2;
    cw.position.y = wy;
    cw.visible = wy + 0.55 < HIDE_Y && wy - 0.55 > H0;
    const cTop = cy + CHt + 0.16, sy = TOP + 0.3;
    chainC.forEach(c => { c.visible = sy - cTop > 0.02; c.scale.y = Math.max(0.01, sy - cTop); c.position.y = (sy + cTop) / 2; });
    chainW.forEach(c => { c.visible = sy - (wy + 0.55) > 0.02; c.scale.y = Math.max(0.01, sy - (wy + 0.55)); c.position.y = (sy + wy + 0.55) / 2; });
    if (lastCage !== null) sprAng += (cy - lastCage) / 0.18;
    lastCage = cy;
    sprockets.forEach(sp => { sp.rotation.y = sprAng; });
    // 移載機
    const ft = lerp(FORK_LO, FORK_HI, s.fz);
    zCar.position.y = ft;
    forkBase.position.x = FORK_C;
    forkMid.position.x = FORK_C + s.fy * HAND_X / 2;
    forkTop.position.x = s.fy * HAND_X;
    // 天車
    const ob = base(s.oht.f);
    const drop = RAIL_Y + FOUP_SINK - CV_TOP;                      // 吊具要下降多少（公尺）
    oht.visible = s.oht.x > OHT_OUT + 0.5 && s.oht.x < OHT_IN - 0.5;
    oht.position.set(s.oht.x, ob + RAIL_Y, PZ);
    const carry = s.foup.m === 'oht';
    const sink = FOUP_SINK - drop * s.oht.h;                        // 夾到的 FOUP 底部（相對軌道中心）
    if (ohtM) {
      ohtM.set(LM.GRIP_REST - drop * s.oht.h / LM.K, carry ? 1 : 0, carry ? clamp(s.oht.h * 5) : 1);   // 防墜板：吊具快收到頂才揮出
      ohtM.roll(OHT_IN - s.oht.x);
    }
    // E84 光通訊器燈：交握中亮（天車停在哪個 Port 就亮哪個）；嵌進主模擬時由 e84on 直接指定 'B'／'C'
    const pioOn = EMB ? e84on || '' : e84on ? (Math.abs(s.oht.x - TA_X) < 0.05 ? 'B' : 'C') : '';
    PF.forEach(f => ['B', 'C'].forEach(k => { pioLeds[f][k].material.emissive.setHex(f === s.oht.f && k === pioOn ? 0x39ff6a : 0x000000); }));
    // 轉向機：整節旋轉
    PF.forEach(f => ['A', 'B', 'C'].forEach(k => { TRANS[f][k].rg.rotation.y = s.rot[f + k]; }));
    // FOUP
    foup.rotation.y = s.fr;
    if (s.foup.m === 'cv') {
      const { f, x, z } = s.foup;
      foupPos.set(x, base(f) + CV_TOP, z);
      RUNS.forEach(r => {                                            // 皮帶上段跟 FOUP 一起走
        if (r.f !== f) return;
        const al = r.axis === 'x' ? x : z, cr = r.axis === 'x' ? z : x;
        if (Math.abs(cr - r.cross) > 0.3 || al < r.lo - 0.05 || al > r.hi + 0.05 || cvAng[r.id] === al) return;
        cvAng[r.id] = al; setTrack(r.id, al);
      });
      if (TRANS[f]) ['A', 'B', 'C'].forEach(k => {                   // 轉向機上的皮帶：沿那一節目前的方向
        const u = TRANS[f][k], dx = x - u.x, dz = z - u.z, r = s.rot[f + k];
        if (Math.abs(dx) > TS / 2 + 0.05 || Math.abs(dz) > TS / 2 + 0.05) return;
        const al = dx * Math.cos(r) - dz * Math.sin(r);
        if (cvAng[u.id] !== al) { cvAng[u.id] = al; setTrack(u.id, al); }
      });
    }
    else if (s.foup.m === 'fork') foupPos.set(s.fy * HAND_X, cy + ft, 0);
    else foupPos.set(s.oht.x, ob + RAIL_Y + sink, PZ);
    foup.position.copy(foupPos);
    foup.visible = s.foup.m !== 'oht' || oht.visible;
  }

  // ---------- 嵌進主模擬：不跑上面的固定流程，改由主模擬叫一趟一趟的搬送 ----------
  //   out：主模擬的天車把 FOUP 放到 F0 的 C1 → 輸送帶送到 LD → 車廂載上 FU → 送到 FU 的 B1（上層的天車來取）
  //   in ：FU 的 C1 上有一個要下來的 FOUP → 同樣的路線送到 F0 的 B1，給主模擬的天車取走
  //   每一步跟上面 S 的動作一樣；狀態 s 一直留著（不是每幀從頭算），每一步開始時記下當時的狀態，這一步就從那裡內插過去
  if (EMB) {
    const F0 = EMB.floor, FU = EMB.upper;
    let s = init(), q = [], cur = null, snap = null, el = 0, done = null;
    s.cage = F0; s.oht.f = F0; s.foup = { m: 'none' };
    const clone = o => JSON.parse(JSON.stringify(o));
    const ST = (d, f, il) => ({ d, f, il }), BT = (d, f, il) => ({ d, f, il, belt: true });   // il：I/L 訊號；belt：輸送帶在動的步驟（操作箱手動操作碰不到）
    const IL_L = A, IL_U = B, IL_H = ['在荷確認'], IL_C = ['Access Comp', 'AccessCompAns'];
    const reset = F => BT(0.6, (s, p) => ['A', 'B', 'C'].forEach(k => { s.rot[F + k] = lerp(s.rot[F + k], k === 'C' ? RZ : 0, p); }));   // 轉向機轉回待命方向
    const cageTo = (F, il) => ({ d: sn => 1.2 + 1.1 * Math.abs(sn.cage - F), f: (s, p) => { s.cage = lerp(s.cage, F, p); }, il });
    const door = (F, open, il) => ST(1.6, (s, p) => { const c = open ? p : 1 - p; s.cd = c; s.fd[F] = c; }, il);
    // 只畫 F0 這一層：送上樓＝車廂載著 FOUP 升進天花板就結束；從樓上下來＝車廂（已經在上面）帶著 FOUP 降下來
    const tripOut = () => [
      reset(F0),
      BT(3.8, (s, p) => route(s, F0, [[TC_X, PZ], [TC_X, TB_Z], { rot: ['C'], to: 0 }, [TA_X, TB_Z]], p)),
      BT(3.6, (s, p) => route(s, F0, [[TA_X, TB_Z], { rot: ['B', 'A'], to: RZ }, [TA_X, 0]], p)),
      BT(2.2, (s, p) => route(s, F0, [[TA_X, 0], { rot: ['A'], to: 0 }, [HAND_X, 0]], p), ['Load req']),
      Object.assign(cageTo(F0, ['Load req']), { up: true }), door(F0, 1, IL_L),                      // ← OUT_MECH：FOUP 已經在 LD 上，從這裡開始是車廂的動作
      ST(2, (s, p) => { s.fy = p; }, IL_L),
      ST(1.3, (s, p) => { s.foup = { m: 'fork' }; s.fz = p; }, IL_L),
      ST(2, (s, p) => { s.fy = 1 - p; }, IL_H.concat('Access')),
      door(F0, 0, IL_H.concat(IL_C)), cageTo(FU, IL_H),
    ];
    const OUT_MECH = 4, IN_BELT = 7;                                    // tripOut 從第幾步起是車廂取貨；tripIn 從第幾步起是輸送帶送往 B1
    const tripIn = () => [
      cageTo(FU),                                                       // 車廂停在本層的話，先空車上去
      ST(0.05, s => { s.foup = { m: 'fork' }; s.fz = 1; s.fy = 0; s.fr = FOUP_R - RZ; }),   // 上層的轉向機已經轉過淨 90°（C +90、B -90、A +90），下來經 TRA 再轉 RZ，到 B1 剛好是 Port 的朝向
      cageTo(F0, IL_H), door(F0, 1, IL_U),
      ST(2, (s, p) => { s.fy = p; }, IL_U),
      ST(1.3, (s, p) => { s.fz = 1 - p; }, IL_U),
      ST(2.4, (s, p) => { s.foup = { m: 'cv', f: F0, x: HAND_X, z: 0 }; s.fy = p < .5 ? 1 - p * 2 : 0; const c = p < .5 ? 1 : 1 - (p - .5) * 2; s.cd = c; s.fd[F0] = c; }, IL_C),
      BT(0.6, (s, p) => ['A', 'B'].forEach(k => { s.rot[F0 + k] = lerp(s.rot[F0 + k], 0, p); })),   // ← IN_BELT（TRC 不用動，可能有貨在上面排隊）
      BT(3.4, (s, p) => route(s, F0, [[HAND_X, 0], [TA_X, 0], { rot: ['A', 'B'], to: RZ }, [TA_X, TB_Z]], p)),
      BT(2, (s, p) => route(s, F0, [[TA_X, TB_Z], [TA_X, PZ]], p)),
    ];
    // ---- 送上樓的 FOUP 在輸送帶上排隊：C1 → TRC → TR1 → TRB → B1-1 → A1 → TRA，一個位置一個，前面空了才往前 ----
    //   排到 TRA 的由 tripOut 接手（從 BELT_LD 那一步開始）送上 LD，LD 上永遠是「目前這一趟」的 FOUP（操作箱手動操作也是動它）。
    //   TRB～TRA 上下樓共用，有貨要下來時（gate）先不讓後面的進 TRB，等前面的走完才放下來，不然兩邊會互相卡死
    const BELT_LD = 3, LV = 0.7, RT = 0.9;                              // tripOut 的第幾步是 TRA → LD；輸送帶速度（m/s）、轉向機轉 90° 幾秒
    const SLOT = [[TC_X, PZ], [TC_X, TB_Z], [(TA_X + TC_X) / 2, TB_Z], [TA_X, TB_Z], [TA_X, A1E - SEC_L / 2], [TA_X, A0 + SEC_L / 2], [TA_X, 0]];
    const R_IN = { 1: ['C', RZ], 3: ['B', 0], 6: ['A', RZ] }, R_OUT = { 1: ['C', 0], 3: ['B', RZ] };   // 轉向機接貨、送出時的角度
    const line = [], ROT = { A: 0, B: 0, C: RZ };                       // line：{ key, slot, to（-1＝停著）, p, x, z, r }，最前面的排第一個
    let gate = false, upHold = false;
    const ldBound = () => !!done && kind === 'out' && (!!cur && !!cur.belt || s.foup.m === 'cv' && s.foup.x > HAND_X + 0.01);   // 目前這一趟還在 TRA → LD 的路上
    const rotOwn = () => !done ? '' : kind === 'in' ? 'AB' : ldBound() ? 'A' : '';                     // 目前這一趟正在用哪幾台轉向機
    const slotFull = i => line.some(t => t.slot === i || t.to === i) || (i === 6 && ldBound());
    const rotAt = q => !q || Math.abs(ROT[q[0]] - q[1]) < 1e-3;
    function syncRot(own) { for (const k in ROT) if (own.includes(k)) ROT[k] = s.rot[F0 + k]; else { s.rot[F0 + k] = ROT[k]; if (snap) snap.rot[F0 + k] = ROT[k]; } }
    function lineTick(dt) {
      const own = rotOwn(), moved = new Set();
      const belt = (id, d) => { if (moved.has(id)) return; moved.add(id); cvAng[id] = (cvAng[id] || 0) + d; setTrack(id, cvAng[id]); };
      for (const t of line) {
        if (t.to < 0) {
          const n = t.slot + 1; if (n > 6 || slotFull(n)) continue;
          if (n === 3 && (gate || (done && kind === 'in'))) continue;
          if (n === 6 && own.includes('A')) continue;
          if (!rotAt(R_OUT[t.slot]) || !rotAt(R_IN[n])) continue;
          t.to = n; t.p = 0;
        }
        const a = SLOT[t.slot], b = SLOT[t.to], x0 = t.x, z0 = t.z;
        t.p = clamp(t.p + dt * LV / Math.hypot(b[0] - a[0], b[1] - a[1]));
        t.x = lerp(a[0], b[0], t.p); t.z = lerp(a[1], b[1], t.p);
        RUNS.forEach(r => { const al = r.axis === 'x' ? t.x : t.z, cr = r.axis === 'x' ? t.z : t.x;
          if (r.f === F0 && Math.abs(cr - r.cross) < 0.3 && al > r.lo - 0.25 && al < r.hi + 0.25) belt(r.id, r.axis === 'x' ? t.x - x0 : t.z - z0); });
        ['A', 'B', 'C'].forEach(k => { const u = TRANS[F0][k]; if (Math.hypot(t.x - u.x, t.z - u.z) < TS / 2 + 0.2) belt(u.id, (t.x - x0) * Math.cos(ROT[k]) - (t.z - z0) * Math.sin(ROT[k])); });
        if (t.p >= 1) { t.slot = t.to; t.to = -1; }
      }
      [[1, 'C'], [3, 'B'], [6, 'A']].forEach(([i, k]) => {               // 轉向機：上面有貨就轉到送出的方向，空的就轉回接貨的方向
        if (own.includes(k) || line.some(t => t.to >= 0 && (t.slot === i || t.to === i))) return;
        const on = line.find(t => t.slot === i), to = on ? R_OUT[i] : R_IN[i]; if (!to) return;
        const m = dt * Math.PI / 2 / RT, d = Math.max(-m, Math.min(m, to[1] - ROT[k])); ROT[k] += d; if (on) on.r += d;
      });
      syncRot(own);
    }
    let pio = '', run = true, man = null, kind = '', step = 0, cyc = 0, lastCyc = 0;   // run：自動運轉中（操作箱的 START／STOP）；man：操作箱手動操作的狀態（取代 s 顯示）
    const shown = () => man || s;
    const finish = f => { cur = null; q = []; lastCyc = cyc; const d = done; done = null; s.foup = f === F0 ? s.foup : { m: 'none' }; if (d) d(f); };   // f：FOUP 最後在哪一層
    // 手動操作後按 START（各軸都在原點、門都關好）：從手動操作後的狀態接著做，依 FOUP 現在在哪決定剩下的步驟
    function adopt(m) {
      const nx = cur || q[0];
      if (done && nx && nx.belt && JSON.stringify(m.foup) === JSON.stringify(s.foup)) {   // FOUP 還在輸送帶上走：車廂換成新的位置，輸送帶從停下來的地方繼續
        [s, snap].forEach(o => { if (o) { o.cage = m.cage; o.cd = m.cd; o.fd = clone(m.fd); o.fy = m.fy; o.fz = m.fz; } });
        return '輸送帶從停下來的地方繼續';
      }
      s = clone(m); cur = null; q = [];
      if (!done) return '等下一個搬送';
      if (s.foup.m === 'cv' && s.foup.f !== F0) { const f = s.foup.f; finish(f); return `FOUP 在 ${f}F 的 LD 上，由 ${f}F 接走，這一趟結束`; }
      if (s.foup.m === 'cv') s.foup.x = HAND_X;
      if (kind === 'out') { q = tripOut().slice(OUT_MECH); step = OUT_MECH; return 'FOUP 在 LD 上，車廂過來取貨'; }
      if (s.foup.m === 'none') { q = tripIn(); step = 0; return `車廂重新去 ${FU}F 載貨`; }
      q = tripIn().slice(IN_BELT); step = IN_BELT; return `FOUP 在 LD 上，輸送帶送到 B1`;
    }
    apply(s, '');
    // 效能：這座 Lifter 有三千多個小零件，主模擬每個零件一次繪製呼叫會非常卡。
    //   不會動的零件依材質合併成一個網格；會動的（車廂、叉子、門、轉向機、鏈條、配重、E84 燈）各自當一個單位，裡面不動的零件也合併
    const dyn = new Set([cage, cageDoor, zCar, forkBase, forkMid, forkTop, cw, ...chainC, ...chainW, ...sprockets,
      ...PF.map(f => floorDoors[f]), ...PF.flatMap(f => ['A', 'B', 'C'].map(k => TRANS[f][k].rg)), ...PF.flatMap(f => Object.values(pioLeds[f])), ...opKeep]);
    const matKey = m => [m.type, m.color && m.color.getHex(), m.emissive && m.emissive.getHex(), m.emissiveIntensity, m.metalness, m.roughness,
      m.transparent, m.opacity, m.side, m.depthWrite, m.map ? m.map.uuid : ''].join('|');
    function mergeStatic(box0) {
      box0.updateMatrixWorld(true);
      const inv = new THREE.Matrix4().copy(box0.matrixWorld).invert(), bins = new Map(), gone = [];
      (function walk(o) {
        for (const c of o.children) {
          if (dyn.has(c)) continue;
          if (c.isMesh && !c.isInstancedMesh && !c.children.length && !Array.isArray(c.material)) {
            const k = matKey(c.material); if (!bins.has(k)) bins.set(k, { mat: c.material, list: [] });
            bins.get(k).list.push([c.geometry, new THREE.Matrix4().multiplyMatrices(inv, c.matrixWorld)]); gone.push(c);
          } else walk(c);
        }
      })(box0);
      gone.forEach(c => c.parent.remove(c));
      bins.forEach(({ mat, list }) => {
        const uv = !!mat.map, parts = list.map(([g, m]) => { const n = (g.index ? g.toNonIndexed() : g.clone()); if (!n.attributes.normal) n.computeVertexNormals(); n.applyMatrix4(m); return n; });
        const cnt = parts.reduce((a, g) => a + g.attributes.position.count, 0), pos = new Float32Array(cnt * 3), nor = new Float32Array(cnt * 3), uvs = uv ? new Float32Array(cnt * 2) : null;
        let o = 0;
        parts.forEach(g => { const c = g.attributes.position.count; pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3);
          if (uv && g.attributes.uv) uvs.set(g.attributes.uv.array, o * 2); o += c; g.dispose(); });
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        if (uv) geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        const m = new THREE.Mesh(geo, mat); m.castShadow = !mat.transparent; m.receiveShadow = true; box0.add(m);
      });
    }
    [scene, ...dyn].forEach(o => { if (!o.isMesh) mergeStatic(o); });
    EMB.api = {
      geo: { PZ, SH, TA_X, TC_X, CV_TOP, RAIL_Y, TOP, FOUP_R, base, F0, FU },
      busy: () => !!cur || q.length > 0,
      ready: () => run && !man,                                           // 可以開始新的一趟（操作箱沒有停止、沒有切手動）
      mode: () => man ? 'manual' : run ? 'auto' : 'stop',
      // 給「系統功能」顯示：車廂在哪一層（小數＝移動中）、本層樓層門開度、FOUP 在哪（cv 輸送帶／fork 車廂裡／none）
      state: () => { const s = shown(); return { cage: s.cage, door: s.fd[F0] || 0, foup: s.foup.m, x: s.foup.x }; },
      // kind 'out'：FOUP 在 F0 的 C1，送上樓；'in'：從樓上帶一個 FOUP 下來送到 F0 的 B1。走完呼叫 cb（FOUP 最後在哪一層）
      start(kd, cb) {
        kind = kd; step = 0; cyc = 0;
        if (kind === 'out') { const t = line.shift(); s.foup = { m: 'cv', f: F0, x: TA_X, z: 0 }; s.fr = t.r; q = tripOut().slice(BELT_LD); step = BELT_LD; }   // 接手排在 TRA 上的那個
        else { s.foup = { m: 'none' }; q = tripIn(); }
        cur = null; done = cb;
      },
      clear() { s.foup = { m: 'none' }; },
      // 輸送帶上排隊的 FOUP（送上樓）
      feed(key) { line.push({ key, slot: 0, to: -1, p: 0, x: TC_X, z: PZ, r: FOUP_R }); },              // C1 上的 FOUP 交給輸送帶
      portClear: () => !line.some(t => t.slot === 0),                       // C1 那一節空了
      head: () => line.length && line[0].slot === 6 ? line[0].key : null,   // 排到 TRA、可以開始這一趟的
      runClear: () => !line.some(t => t.slot >= 3 || t.to >= 3),            // 上下樓共用的那段（TRB～TRA）沒有貨
      queue: () => line, queueY: base(F0) + CV_TOP,
      gate(v) { gate = v; }, upHold(v) { upHold = v; },                     // gate：不讓後面的進 TRB；upHold：上層平台滿了，車廂先不取貨
      // 井道外板：true＝實心鋼板（實際設備的樣子），false＝透明網板（像 lifter.html，看得到裡面的車廂）
      shaftSolid(on) {
        const sp = []; scene.traverse(o => { if (o.isMesh && o.material.userData && o.material.userData.shaft) sp.push(o); });   // 合併之後的網格
        sp.forEach(p => {
          const m = p.material, u = m.userData;
          if (!u.map0) u.map0 = m.map;
          m.map = on ? null : u.map0; m.color.set(on ? 0xa9b2ba : 0xffffff);
          m.transparent = !on; m.depthWrite = on; m.metalness = on ? 0.35 : 0; m.roughness = on ? 0.55 : 0.8;
          p.castShadow = on; m.needsUpdate = true;
        });
      },
      pio(k) { pio = k; },                                                // 主模擬天車在 C1／B1 交握中：亮那個 Port 的 E84 燈
      // FOUP 在 Lifter 區域座標的位置與朝向；沒有 FOUP 時 null；在車廂裡、車廂升進天花板時 hidden
      foup: () => { const s = shown(); return s.foup.m === 'none' ? null : { p: foupPos, r: s.fr, hidden: s.foup.m === 'fork' ? foupPos.y + 0.2 > CUT : s.foup.f !== F0 }; },   // FOUP 一半以上進到天花板就不畫（主模擬的 FOUP 不能裁切）
      tick(dt) {
        if (run && !man) {
          const own = rotOwn();
          if (!cur && q.length && !(q[0].up && upHold)) { cur = q.shift(); step++; snap = clone(s); el = 0; cur.dd = typeof cur.d === 'function' ? cur.d(snap) : cur.d; }
          if (cur) {
            el += dt; cyc += dt; const p = clamp(el / cur.dd);
            s = clone(snap); cur.f(s, ease(p));
            if (p >= 1) { cur = null; if (!q.length && done) finish(kind === 'out' ? FU : F0); }
          }
          syncRot(own); lineTick(dt);
        }
        apply(shown(), pio);
      },
      // 每張畫面一次：操作箱面板（js/lifter_hmi.js）。dt＝模擬走了幾秒（機構動作用）、rt＝實際過了幾秒（按鈕按住的時間用）
      frame(dt, rt) {
        const H = window.LIFTER; if (!H || !H.hook) return;
        const r = { s, idx: Math.max(0, step - 1), il: run && cur && cur.il || [] };
        man = H.hook(r, dt, rt) ? r.s : null;
        apply(shown(), pio);
      },
    };
    // 給操作箱面板用的介面（跟 lifter.html 最後面那份同樣的欄位）。面板的計算都在區域座標裡做，所以相機也換成區域座標的一份
    const hm = new THREE.Matrix4(), hp = new THREE.Vector3(), hq = new THREE.Quaternion(), hs = new THREE.Vector3();
    const dp = new THREE.Vector3(), dq = new THREE.Quaternion(), ds = new THREE.Vector3(), cp = new THREE.Vector3(), holdAt = { x: 0, y: 0, d: 0 };
    // 操作箱的位置：k＝0 在掛架上、1 在手上（中間是拿起／掛回的過程）。
    //   手上的位置跟著鏡頭：放低＝畫面右下角（看得到機構），舉近＝畫面中間（看清楚螢幕）。
    //   實際畫在鏡頭前 0.36 m、等比例縮小，看起來一樣大，但走近牆壁、機台時不會插進去
    // 晃動：拖得快、頭轉得快，操作箱就往反方向歪一下，再像彈簧一樣擺回來（角度：前後、左右、歪斜）
    const lim2 = (v, a, b) => Math.max(a, Math.min(b, v));
    const sway = [0, 0, 0], swV = [0, 0, 0], sq = new THREE.Quaternion(), se = new THREE.Euler(), sf = new THREE.Vector3(), sl = new THREE.Vector3();
    function holdSway(dt, vx, vy, c) {
      sf.set(0, 0, -1).applyQuaternion(c.quaternion);
      if (!dt) { sway.fill(0); swV.fill(0); sl.copy(sf); return; }
      const yr = Math.atan2(sl.x * sf.z - sl.z * sf.x, sl.x * sf.x + sl.z * sf.z) / dt, pr = (Math.asin(lim2(sf.y, -1, 1)) - Math.asin(lim2(sl.y, -1, 1))) / dt; sl.copy(sf);   // 頭轉的速度（右轉、抬頭為正）
      const lim = v => Math.max(-0.22, Math.min(0.22, v)), to = [lim(vy * 0.22 - pr * 0.05), lim(-vx * 0.22 + yr * 0.05), lim(-vx * 0.2 + yr * 0.05)];
      for (let n = Math.ceil(dt / 0.01), h = dt / n, j = 0; j < n; j++) for (let i = 0; i < 3; i++) { swV[i] += ((to[i] - sway[i]) * 130 - swV[i] * 9) * h; sway[i] = Math.max(-0.28, Math.min(0.28, sway[i] + swV[i] * h)); }
    }
    // 拿在手上時畫在最後：名牌（配重、LD、車號…）是不管遠近都畫在最上層的，不這樣做會蓋到手上的操作箱。
    //   天花板裁切也要拿掉（俯瞰時鏡頭比天花板高）
    function onTop(on) {
      [hold.hand, hold.cab].forEach(g => g.traverse(o => {
        if (!o.isMesh) return;
        if (!o.userData.handMat) { o.material = o.material.clone(); o.material.clippingPlanes = null; o.userData.handMat = true; }
        o.material.transparent = on; o.renderOrder = on ? 1e6 : 0;
      }));
    }
    function holdPose(dt) {
      const c = EMB.camera, h = hold, tan = Math.tan(c.fov * Math.PI / 360);
      h.hand.matrixAutoUpdate = false;
      if (h.k <= 0) h.hand.matrix.identity();
      else {
        const vr = window.LIFTER.viewRight ? window.LIFTER.viewRight() : 1, fit = OPB_W / (2 * tan * c.aspect * vr);                      // fit：在這個距離，操作箱剛好佔滿可見寬度
        const d = h.near ? Math.max(0.5, fit / 0.92) : Math.max(1.0, fit / 0.55), hh = d * tan, hw = hh * c.aspect, xr = hw * (2 * vr - 1);   // xr：沒被右側面板蓋住的右邊界
        const to = h.near ? { x: (xr - hw) / 2, y: Math.min(0, -hh + OPB_H / 2 + 0.025), d } : { x: Math.max((xr - hw) / 2, xr - OPB_W / 2 - 0.025), y: -hh + OPB_H / 2 + 0.03, d };
        // 加上拖曳的位移；操作箱中心留在看得到的範圍裡，不會拖到不見
        const o = h.near ? h.off.hi : h.off.lo, cx = lim2(to.x + o[0] * hh, -hw + 0.03, xr - 0.03), cy = lim2(to.y + o[1] * hh, -hh + 0.03, hh - 0.03);
        o[0] = (cx - to.x) / hh; o[1] = (cy - to.y) / hh; to.x = cx; to.y = cy;
        const x0 = holdAt.x, y0 = holdAt.y, first = dt === undefined || h.k < 0.1, a = first ? 1 : 1 - Math.exp(-dt * (h.drag ? 28 : 10)); for (const i in to) holdAt[i] += (to[i] - holdAt[i]) * a;
        holdSway(first ? 0 : Math.min(dt, 0.05), first ? 0 : (holdAt.x - x0) / dt, first ? 0 : (holdAt.y - y0) / dt, c);
        const f = 0.36 / holdAt.d, e = h.k * h.k * (3 - 2 * h.k);
        cp.set(holdAt.x * f, holdAt.y * f, -0.36).applyQuaternion(c.quaternion).add(c.position);
        h.g.matrixWorld.decompose(dp, dq, ds);
        dp.lerp(cp, e); dq.slerp(sq.setFromEuler(se.set(sway[0], sway[1], sway[2])).premultiply(c.quaternion), e); ds.multiplyScalar(1 + (f - 1) * e);
        h.hand.matrix.compose(dp, dq, ds).premultiply(hm.copy(h.g.matrixWorld).invert());
      }
      h.hand.updateMatrixWorld(true);
      if (h.top !== h.k > 0) onTop(h.top = h.k > 0);
      h.cab0.visible = h.k <= 0; h.cab.visible = h.k > 0 && (!window.LIFTER.onFoot || window.LIFTER.onFoot());   // 俯瞰視角拿著時不畫電纜（人不在地上）
      if (h.cab.visible) cable(dt); else footOk = false;
    }
    // 電纜：接線盒 → 垂到地上 → 沿地面拉到人腳邊 → 往上接到操作箱底部。每張畫面都重算，才不會一跳一跳；
    //   腳邊那點跟著「人」慢慢移動，不跟著手晃。先照操作箱真正的位置（離眼睛約 1 m）算好整條線，
    //   再把靠近手的那段往鏡頭縮（跟操作箱同一個比例）：看起來的樣子完全不變，只是不會插進牆裡
    const foot = new THREE.Vector3(), eye = new THREE.Vector3(), cB = new THREE.Vector3(), cF = new THREE.Vector3(), cv3 = new THREE.Vector3(); let footOk = false;
    function cable(dt) {
      const h = hold, inv = hm.copy(h.g.matrixWorld).invert(), A = h.cabA, y = h.floorY, N = 64, R = 10;
      const e = h.k * h.k * (3 - 2 * h.k), f = 1 + (0.36 / holdAt.d - 1) * e;
      eye.copy(EMB.camera.position).applyMatrix4(inv);
      cF.set(0, 0, -1).applyQuaternion(EMB.camera.quaternion).setY(0).normalize().multiplyScalar(0.3).add(EMB.camera.position).applyMatrix4(inv); cF.y = y;
      if (footOk) foot.lerp(cF, 1 - Math.exp(-(dt || 0) * 5)); else { foot.copy(cF); footOk = true; }
      cB.set(0.02, -OPB_H / 2, -0.01).applyMatrix4(h.hand.matrix).sub(eye).divideScalar(f).add(eye);
      const at = (t, yy, z = 0) => new THREE.Vector3(A.x + (foot.x - A.x) * t, yy, A.z + (foot.z - A.z) * t + z);
      const pts = [A, at(0.06, A.y + (y - A.y) * 0.6, 0.04), at(0.25, y), at(0.6, y), at(0.95, y + 0.01),
        new THREE.Vector3(foot.x + (cB.x - foot.x) * 0.55, y + (cB.y - y) * 0.45, foot.z + (cB.z - foot.z) * 0.55), new THREE.Vector3(cB.x, cB.y - 0.2, cB.z), cB.clone()];
      const crv = new THREE.CatmullRomCurve3(pts, false, 'centripetal'), gp = crv.getPoint;
      crv.getPoint = (t, o) => { const p = gp.call(crv, t, o); if (p.y < y) p.y = y; return p; };   // 平滑曲線在貼地的點之間會往下凹：不能低於地面
      const geo = new THREE.TubeGeometry(crv, N, 0.01, R), p = geo.attributes.position;
      for (let i = 0; i <= N; i++) {
        const u = clamp((i / N - 0.6) / 0.4), s = 1 + (f - 1) * u * u * (3 - 2 * u); if (u <= 0) continue;
        for (let q = 0; q <= R; q++) { const n = i * (R + 1) + q; cv3.fromBufferAttribute(p, n).sub(eye).multiplyScalar(s).add(eye); p.setXYZ(n, cv3.x, cv3.y, cv3.z); }
      }
      h.cab.geometry.dispose(); h.cab.geometry = geo;
    }
    const lcam = new THREE.PerspectiveCamera(), ri = new THREE.Matrix4(), rq = new THREE.Quaternion(), rs = new THREE.Vector3(), rp = new THREE.Vector3();
    window.LIFTER = { embed: true, state, S, starts, tot, FLOORS, SIG, HAND_X, opBoxes, canvas: EMB.canvas, boxFloors: PF, hook: null, post: null, seeDist: 1.4 * EMB.K,
      get play() { return run; }, setPlay(v) { run = v; },
      flowNow: () => s, adopt,
      pickCam: EMB.camera,
      get camera() {
        const c = EMB.camera; scene.matrixWorld.decompose(rp, rq, rs); ri.copy(scene.matrixWorld).invert();
        lcam.fov = c.fov; lcam.aspect = c.aspect; lcam.near = c.near * EMB.K; lcam.far = c.far * EMB.K; lcam.updateProjectionMatrix();
        lcam.position.copy(c.position).applyMatrix4(ri); lcam.quaternion.copy(rq).invert().multiply(c.quaternion); lcam.updateMatrixWorld();
        return lcam;
      },
      // ---- 手持：操作箱從掛架拿起來，跟著人走（人員視角） ----
      handObj: hold.hand,
      get held() { return hold.on; }, get holdNear() { return hold.near; }, set holdNear(v) { hold.near = v; },
      take() { hold.on = true; hold.near = false; hold.off = { lo: [0, 0], hi: [0, 0] }; },
      // 抓著在畫面上移動：dx、dy＝從抓住的地方算起的滑鼠移動量（畫面高度的幾分之幾，往右、往上為正）；放低、舉近各記各的位置
      holdDrag(on, dx = 0, dy = 0) { const o = hold.near ? hold.off.hi : hold.off.lo; if (on) { if (!hold.drag) hold.from = [...o]; o[0] = hold.from[0] + dx * 2; o[1] = hold.from[1] + dy * 2; } hold.drag = on; },
      putBack(now) { hold.on = false; if (now) { hold.k = 0; holdPose(); } },
      pre(dt) { if (hold.on || hold.k > 0) { hold.k = clamp(hold.k + (hold.on ? dt : -dt) / 0.5); holdPose(dt); } },   // 鏡頭動完、畫之前呼叫
      // 螢幕現在的位置、朝向（區域座標）：掛著跟 opScreen 一樣，拿在手上就跟著手
      scrAt() {
        hm.copy(scene.matrixWorld).invert().multiply(hold.hand.matrixWorld); hm.decompose(hp, hq, hs);
        const p = new THREE.Vector3(0, OPS.dy, OPB_D / 2 + 0.0046).applyMatrix4(hm);
        return { x: p.x, y: p.y, z: p.z, q: hq, w: OPS.w * hs.x };
      },
      opScreen: f => ({ x: OPB_PX + (OPB_D / 2 + 0.0046) * OPB_K, y: base(f) + OPB_PY + OPS.dy * OPB_K, z: OPB_Z, w: OPS.w * OPB_K, h: OPS.h * OPB_K }),
      // AUTO RUN MONITOR 顯示的資料：現在這一趟從哪一層到哪一層、第幾步、上一趟花幾秒
      monitor() {
        if (!done) return { from: 0, to: 0, move: 0, main: 0, load: 0, unld: 0, cycle: lastCyc };
        const o = kind === 'out', i = step - 1, a = OUT_MECH + 1;
        return { from: o ? F0 : FU, to: o ? FU : F0, move: o ? (i < a + 5 ? F0 : FU) : (i < 1 ? FU : F0), main: step, load: o && i >= a && i < a + 5 ? i - a + 1 : 0, unld: !o && i >= 3 && i < IN_BELT ? i - 2 : 0, cycle: lastCyc };
      },
    };
    return;
  }

  // ---------- 介面 ----------
  const $ = id => document.getElementById(id);
  const mk = (el, list) => { el.innerHTML = list.map(n => '<span><i class="dot" data-s="' + n + '"></i>' + n + '</span>').join(''); return [...el.querySelectorAll('.dot')]; };
  const eD = mk($('sE'), E84), iD = mk($('sI'), SIG);
  let t = 0, play = true, spd = 1, shown = -1, lastE = '', view = 'all';
  function e84Of(r) { const st = S[r.idx]; return st.e ? st.e(r.cp) : []; }
  function ui(r, on) {
    const st = S[r.idx], k = on.join();
    if (k !== lastE) { lastE = k; eD.forEach(d => d.classList.toggle('on', on.includes(d.dataset.s))); }
    if (r.idx === shown) return; shown = r.idx;
    $('txt').innerHTML = '<span class="tag ' + (st.o ? 'o">手冊沒寫（推測）' : 'm">手冊有的動作') + '</span>' + st.t;
    $('no').textContent = (r.idx + 1) + ' / ' + S.length;
    iD.forEach(d => d.classList.toggle('on', (st.il || []).includes(d.dataset.s)));
  }
  const setPlay = v => { play = v; $('bPlay').textContent = v ? '暫停' : '播放'; };
  $('bPlay').onclick = () => setPlay(!play);
  $('bPrev').onclick = () => { setPlay(false); const i = Math.max(0, shown - 1); t = starts[i] + S[i].d * .999; };
  $('bNext').onclick = () => { setPlay(false); const i = Math.min(S.length - 1, shown + 1); t = starts[i] + S[i].d * .999; };
  $('bReset').onclick = () => { t = 0; setPlay(true); };
  $('spd').oninput = e => { spd = +e.target.value; $('spdO').textContent = spd + 'x'; };

  // 視角：平滑飛過去
  let fly = null;
  function flyTo(pos, tgt, dur) {
    fly = { t: 0, dur: dur || 1.2, p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: tgt };
  }
  const views = {
    all: () => flyTo(new THREE.Vector3(24, 19, 27), new THREE.Vector3(1.5, 11, 0)),
    side: () => flyTo(new THREE.Vector3(2, 12, 30), new THREE.Vector3(2, 12, 0)),
    top: () => { const y = base(shown >= S.findIndex(x => x.t.includes('開到 8F')) ? 8 : 6), cx = (LD0 + TC_X) / 2, cz = PE / 2 - 0.3; flyTo(new THREE.Vector3(cx, y + 10, cz + 0.01), new THREE.Vector3(cx, y + 2.5, cz)); },
    follow: () => flyTo(foupPos.clone().add(new THREE.Vector3(3.6, 0.5, 4.8)), foupPos.clone())
  };
  const vb = { all: $('vAll'), follow: $('vFollow'), side: $('vSide'), top: $('vTop') };
  Object.keys(vb).forEach(k => vb[k].onclick = () => { view = k; Object.keys(vb).forEach(j => vb[j].classList.toggle('on', j === k)); views[k](); });
  ['pointerdown', 'wheel'].forEach(ev => cv.addEventListener(ev, () => { fly = null; }));
  camera.position.set(24, 19, 27); controls.target.set(1.5, 11, 0);

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize); resize();

  let last = performance.now();
  const prevFoup = new THREE.Vector3();
  function loop(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (play) { t += dt * spd; if (t >= tot + 1.5) t = 0; }
    const r = state(Math.min(t, tot - 0.001));
    // 操作面板（js/lifter_hmi.js）：手動操作時用面板自己的狀態取代流程的狀態
    const man = window.LIFTER && LIFTER.hook ? LIFTER.hook(r, dt) : false, on = man ? [] : e84Of(r);
    prevFoup.copy(foupPos);
    apply(r.s, on.length > 0); ui(r, on);
    if (fly) {
      fly.t += dt; const p = ease(clamp(fly.t / fly.dur));
      if (view === 'follow') { fly.p1.add(foupPos).sub(prevFoup); fly.t1.copy(foupPos); }
      camera.position.lerpVectors(fly.p0, fly.p1, p); controls.target.lerpVectors(fly.t0, fly.t1, p);
      if (p >= 1) fly = null;
    } else if (view === 'follow') {
      const d = foupPos.clone().sub(prevFoup);
      camera.position.add(d); controls.target.add(d);
    }
    controls.update();
    renderer.render(scene, camera);
    if (window.LIFTER && LIFTER.post) LIFTER.post();                  // 操作箱螢幕（CSS3D）跟著同一台相機畫
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  window.LIFTER = { state, S, starts, tot, get t() { return t; }, set t(v) { t = v; }, get play() { return play; }, setPlay, camera, controls, scene, foup, cage,
    get C0() { return C0; }, set C0(v) { C0 = v; }, FLOORS, SIG, HAND_X, opBoxes, canvas: cv, hook: null, post: null,
    // 操作箱觸控螢幕的中心（螢幕面朝 +x）和大小（公尺）
    opScreen: f => ({ x: OPB_X + OPB_D / 2 + 0.0046, y: base(f) + OPB_Y + OPS.dy, z: OPB_Z, w: OPS.w, h: OPS.h }),
    fly: (p, tg, dur) => { view = ''; Object.keys(vb).forEach(j => vb[j].classList.remove('on')); flyTo(p, tg, dur); } };
  // 操作面板
  const hs = document.createElement('script'); hs.src = 'js/lifter_hmi.js' + (location.protocol === 'file:' ? '' : '?t=' + Date.now()); document.body.appendChild(hs);
})();
