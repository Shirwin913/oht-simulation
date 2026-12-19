// lifter3d.js — 跨樓層 Lifter 3D 示意（獨立頁面 lifter.html，不屬於主模擬）
//   天車在各樓層天花板下的 Port 用 E84 放貨／取貨；輸送帶把 FOUP 送到 Lifter 門口；
//   Lifter 車廂裡的移載機（Y 三節伸縮叉＋Z 升降）把 FOUP 拉進車廂，換樓層後再推出去。
//   投入口在天花板下方一點，天車捲揚只要下降一小段就能放貨。
//   機構造型（鏈條＋配重、導軌、門機、皮帶式輸送帶）是依一般做法畫的示意，不是實際圖面。
(function () {
  'use strict';
  // ---------- 尺寸（公尺） ----------
  const FLOORS = [5, 6, 7, 8, 9], FH = 5;            // 樓層、層高
  const base = f => (f - 5) * FH;                     // 該層樓板頂面高度
  const CEIL = FH - 0.3;                              // 天花板（上一層樓板底面），相對該層樓板
  const CV_TOP = 3.1;                                 // 輸送帶皮帶頂面（離地）
  const RAIL_Y = 4.45;                                // 天車軌道中心
  const CAGE_FLOOR = 2.7;                             // 車廂底板（相對樓板）
  const FORK_LO = 0.39, FORK_HI = 0.48;               // 叉子頂面（相對車廂底板）：低位在皮帶頂面下 1 cm
  const PORT_X = 3.8, HAND_X = 1.55;                  // Port 與交接位置（x）
  const OHT_IN = 9, OHT_OUT = -9;                     // 天車從 +z 開進來，往 -z 開走
  const SH = 1.1;                                     // 井道半寬
  const CX = 0.05, CW = 1.5, CD = 1.4, CHt = 1.25;    // 車廂中心 x、寬、深、高
  const CW_X = -0.93;                                 // 配重位置（井道後側）
  const TOP = base(10) + 0.4;                         // 井道頂（機房）

  // ---------- 場景 ----------
  const cv = document.getElementById('c');
  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x11161c);
  const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 400);
  const controls = new THREE.OrbitControls(camera, cv);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x30363c, 0.8));
  const sun = new THREE.DirectionalLight(0xffffff, 0.7);
  sun.position.set(14, 40, 18); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 30, bottom: -6, near: 1, far: 90 });
  scene.add(sun);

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
  const squareLine = (x, y, z, w, d) => {
    const g = new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => new THREE.Vector3(x + a * w / 2, y, z + b * d / 2)));
    scene.add(new THREE.Line(g, mPort));
  };

  // =====================================================================
  // 井道：鋼構＋網板，裡面兩支車廂導軌、配重導軌，頂部機房（馬達＋減速機＋鏈輪）
  // =====================================================================
  const H0 = -0.3, HH = TOP - H0;
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b]) => put(box(0.12, HH, 0.12, mFrame), a * SH, H0 + HH / 2, b * SH));
  for (let f = 5; f <= 10; f++) {                                     // 每層的水平環梁
    const y = base(f) - 0.15;
    [-1, 1].forEach(k => { put(box(2 * SH, 0.1, 0.1, mFrame), 0, y, k * SH); put(box(0.1, 0.1, 2 * SH, mFrame), k * SH, y, 0); });
  }
  // 側面（-x、±z）網板，每層一片
  FLOORS.forEach(f => {
    const y = base(f) + FH / 2 - 0.15, h = FH - 0.3;
    meshPanel(2 * SH, h, scene, -SH, y, 0, Math.PI / 2);
    meshPanel(2 * SH, h, scene, 0, y, -SH, 0);
    meshPanel(2 * SH, h, scene, 0, y, SH, 0);
    // +x 面：投入口上下兩段
    const o0 = CV_TOP - 0.3, o1 = CV_TOP + 0.75;
    meshPanel(2 * SH, o0, scene, SH, base(f) + o0 / 2, 0, Math.PI / 2);
    meshPanel(2 * SH, CEIL - o1, scene, SH, base(f) + (o1 + CEIL) / 2, 0, Math.PI / 2);
  });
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
  FLOORS.concat([10]).forEach(f => {
    const y = base(f) - 0.15;
    put(box(8.9 - SH, 0.3, 12, mSlab), (SH + 8.9) / 2, y, 0);
    put(box(3 - SH, 0.3, 12, mSlab), -(3 + SH) / 2, y, 0);
    put(box(2 * SH, 0.3, 6 - SH, mSlab), 0, y, (6 + SH) / 2);
    put(box(2 * SH, 0.3, 6 - SH, mSlab), 0, y, -(6 + SH) / 2);
  });
  const floorDoors = {}, pioLeds = {};
  FLOORS.forEach(f => {
    const b = base(f);
    put(label(f + 'F', 0.9), -3.6, b + 1.2, 4.5);
    // ---- 輸送帶：一節一節的平皮帶模組 ----
    //   每節是獨立模組：外側板＋左右兩條平皮帶（各自一顆馬達），中間留空讓移載叉伸進來；節與節之間留小縫
    const SEC_L = 0.52;                                                  // 每節只比 FOUP 長一點（FOUP 約 0.4 m），一節放一顆，可以好幾顆排隊
    const x0 = SH + 0.19, x1 = PORT_X + SEC_L / 2, cy = b + CV_TOP;
    // 分節：交接位置、Port 各自在一節的正中間（FOUP 停的地方不會跨在接縫上），中間平均分成差不多長的幾節
    const GAP = 0.025, hE = 2 * HAND_X - x0, pS = 2 * PORT_X - x1;
    const SECS = [[x0, hE]], nMid = Math.max(1, Math.round((pS - hE - GAP) / (SEC_L + GAP))), mL = (pS - hE - GAP) / nMid - GAP;
    for (let i = 0; i < nMid; i++) { const s0 = hE + GAP + i * (mL + GAP); SECS.push([s0, s0 + mL]); }
    SECS.push([pS, x1]);
    const tlist = [];
    const pc = cy - TR_RR - 0.003;                                        // 帶輪中心高度（皮帶頂面＝cy）
    for (let si = 0; si < SECS.length; si++) {
      const [sa, se] = SECS[si], SL = se - sa, sc = sa + SL / 2;
      [-1, 1].forEach(k => {
        // 外側板：C 型，上翼也是導軌座
        put(box(SL, 0.17, 0.006, mCV), sc, cy - 0.065, k * 0.313);
        put(box(SL, 0.006, 0.05, mCV), sc, cy + 0.02, k * 0.287);
        put(box(SL, 0.006, 0.04, mCV), sc, cy - 0.15, k * 0.293);
        [sa, se].forEach(x => put(box(0.006, 0.17, 0.05, mCV), x, cy - 0.065, k * 0.29));
        // 導軌：每節一段，兩端微微往外撇
        put(box(SL - 0.1, 0.04, 0.012, mUhmw), sc, cy + 0.043, k * 0.27);
        [[sa + 0.03, 1], [se - 0.03, -1]].forEach(([x, d]) => { const g = put(box(0.065, 0.04, 0.012, mUhmw), x, cy + 0.043, k * 0.276); g.rotation.y = d * k * 0.25; });
        // 皮帶單元：兩端帶輪＋兩側側軌＋上段托板＋中間一顆回程托輪
        const tz = k * TR_Z, pa = sa + TR_RR + 0.012, pb = se - TR_RR - 0.012;
        [pa, pb].forEach(x => { cylZ(TR_PR, TR_W - 0.004, mSteel, x, pc, tz); cylZ(0.007, TR_W + 0.03, mChain, x, pc, tz); });
        [-1, 1].forEach(j => put(box(pb - pa + 0.05, 0.026, 0.006, mCV), sc, pc, tz + j * (TR_W / 2 + 0.006)));
        put(box(pb - pa, 0.006, TR_W - 0.012, mFrame), sc, pc + TR_PR - 0.004, tz);
        cylZ(0.012, TR_W - 0.004, mSteel, sc, pc - TR_RR - 0.015, tz);
        [-1, 1].forEach(j => put(box(0.02, 0.03, 0.004, mCV), sc, pc - TR_RR - 0.004, tz + j * (TR_W / 2 + 0.006)));
        // 支架：側軌 → 外側板
        [sa + 0.12, se - 0.12].forEach(x => put(box(0.03, 0.02, 0.313 - TR_Z - TR_W / 2, mCV), x, cy - 0.04, k * (0.313 + TR_Z + TR_W / 2) / 2));
        // 馬達：掛在皮帶下面，用時規皮帶帶動尾端帶輪
        const mx = pb - 0.17;
        put(box(0.12, 0.05, 0.055, mMotor), mx, cy - 0.12, tz);
        cylX(0.022, 0.05, mMotor, mx - 0.085, cy - 0.12, tz);
        const bl = put(box(0.012, 0.13, 0.004, M(0x1c2024)), (mx + pb) / 2, (cy - 0.12 + pc) / 2, tz + k * (TR_W / 2 + 0.014));
        bl.rotation.z = Math.atan2(pb - mx, pc - cy + 0.12) * -1;
        tlist.push({ a: pa, b: pb, pc, z: tz, Lt: 2 * (pb - pa) + 2 * Math.PI * TR_RR });
      });
      // 橫撐（在叉子下面，不擋叉子）
      [sa + 0.12, se - 0.12].forEach(x => {
        put(box(0.04, 0.02, 0.63, mFrame), x, cy - 0.163, 0);
      });
      // 底板：一片鋼板封住整節底部（在叉子和馬達下面）
      put(box(SL - 0.004, 0.004, 0.62, M(0x7d868f, { metalness: 0.45, roughness: 0.45 })), sc, cy - 0.151, 0);
      // 每節的控制盒（+z 外側）
      put(box(0.1, 0.06, 0.025, M(0x6c7680, { metalness: 0.3 })), sc, cy - 0.08, 0.33);
      put(box(0.012, 0.012, 0.004, mLedG), sc - 0.03, cy - 0.065, 0.344);
    }
    tlist.forEach(t => { t.N = 1; const m = new THREE.Mesh(beltGeo(t.a, t.b, t.pc, TR_W), mBeltB); m.castShadow = m.receiveShadow = true; put(m, 0, 0, t.z); });
    const nL = tlist.reduce((s, t) => s + t.N, 0);
    const tm = TR_DEF.map(([g, m]) => {
      const im = new THREE.InstancedMesh(g, m, nL); im.castShadow = im.receiveShadow = true; im.frustumCulled = false;
      scene.add(im); return im;
    });
    cvTracks[f] = { list: tlist, meshes: tm };
    setTrack(f, 0);    // Port 下方：RFID 讀取頭（讀 FOUP 底部的 tag），架在兩條皮帶中間    put(box(0.14, 0.02, 0.1, M(0x3a3f45)), PORT_X, cy - 0.06, 0);
    put(box(0.1, 0.004, 0.06, M(0x2a5c8f, { emissive: 0x1a3c60, emissiveIntensity: 0.6 })), PORT_X, cy - 0.048, 0);
    put(box(0.14, 0.01, 0.2, mFrame), PORT_X, cy - 0.075, 0);
    // 末端擋塊（黃色鋼座＋黑色緩衝膠）
    put(box(0.04, 0.12, 0.5, mYellow), x1 + 0.03, cy, 0);
    put(box(0.02, 0.06, 0.3, mDark), x1 - 0.0, cy + 0.03, 0);
    // 吊架：天花板下來的 C 型鋼＋橫擔
    [x0 + 0.35, 2.8, x1 - 0.2].forEach(x => {
      put(box(0.05, 0.05, 0.86, mSteel), x, cy - 0.2, 0);
      [-1, 1].forEach(k => put(box(0.04, CEIL - CV_TOP + 0.2, 0.04, mSteel), x, b + (CV_TOP - 0.2 + CEIL) / 2, k * 0.41));
    });
    // 在席感測器：Port、交接位置各一組（對射式光電：+z 側發射、-z 側反射板），用 L 型支架鎖在外框上
    [PORT_X, HAND_X].forEach(x => {
      [-1, 1].forEach(k => put(box(0.03, 0.07, 0.004, mSteel), x, cy + 0.065, k * 0.318));
      put(box(0.04, 0.05, 0.03, mSensor), x, cy + 0.1, 0.33);
      put(box(0.012, 0.012, 0.005, mLedG), x, cy + 0.115, 0.347);
      put(box(0.04, 0.05, 0.006, M(0xc0392b, { metalness: 0.4 })), x, cy + 0.1, -0.322);
    });
    // E84 光通訊器（Port 端）：在 Port 旁邊朝上
    put(box(0.12, 0.05, 0.1, mSensor), PORT_X + 0.12, cy - 0.02, -0.37);
    const pio = put(box(0.06, 0.01, 0.05, M(0x333333, { emissive: 0x000000 })), PORT_X + 0.12, cy + 0.01, -0.37);
    pioLeds[f] = pio;
    squareLine(PORT_X, cy + 0.005, 0, 0.6, 0.6);
    squareLine(HAND_X, cy + 0.005, 0, 0.6, 0.6);
    put(label('Port', 0.3, '#7fb6ee'), PORT_X, cy - 0.4, 0.6);
    put(label('交接位置', 0.24, '#7fb6ee'), HAND_X, cy - 0.4, 0.6);
    // ---- 樓層門（往 -z 滑開）：門框、上方滑軌、門機 ----
    const dy = b + CV_TOP + 0.22;
    put(box(0.1, 0.1, 1.9, mFrame), SH + 0.06, b + CV_TOP + 0.8, -0.45);    // 上方滑軌
    put(box(0.1, 0.1, 1.0, mFrame), SH + 0.06, b + CV_TOP - 0.32, 0);      // 門檻
    [-1, 1].forEach(k => put(box(0.1, 1.2, 0.06, mFrame), SH + 0.06, dy, k * 0.5)); // 門柱
    put(box(0.2, 0.18, 0.3, mMotor), SH + 0.12, b + CV_TOP + 0.98, -1.05);   // 門機
    const door = put(new THREE.Group(), SH + 0.13, dy, 0);
    put(box(0.03, 0.95, 0.9, mDoor), 0, 0, 0, door);
    put(box(0.035, 0.95, 0.03, mDoorEdge), 0, 0, 0.45, door);
    put(box(0.04, 0.1, 0.12, mSteel), 0, 0.5, 0, door);                    // 吊輪
    floorDoors[f] = door;
    // 門口安全光柵
    [-1, 1].forEach(k => put(box(0.03, 0.9, 0.03, M(0xd8b43a)), SH + 0.2, dy, k * 0.56));
    // ---- 每層操作箱（觸控面板＋EMO）在人員高度 ----
    put(box(0.12, 0.34, 0.42, M(0xd9dde0)), SH + 0.1, b + 1.35, -0.7);
    put(box(0.01, 0.22, 0.3, M(0x1c3b5a, { emissive: 0x1c4f86, emissiveIntensity: 0.6 })), SH + 0.165, b + 1.35, -0.72);
    put(cylX(0.035, 0.04, M(0xd02020), SH + 0.18, b + 1.48, -0.52), SH + 0.18, b + 1.48, -0.52);
    put(label('操作箱', 0.2, '#c9d2da'), SH + 0.3, b + 1.68, -0.7);
    // ---- 天車軌道：沿 z 直直通過 Port 上方 ----
    //   C 形斷面：頂板＋兩側壁＋底部兩片內翻的走行面，中間開槽讓天車吊下來；走行部在軌道裡面
    put(box(0.36, 0.02, 18, mRail), PORT_X, b + RAIL_Y + 0.19, 0);
    [-1, 1].forEach(k => {
      put(box(0.02, 0.29, 18, mRail), PORT_X + k * 0.17, b + RAIL_Y + 0.045, 0);
      put(box(0.09, 0.02, 18, mRail), PORT_X + k * 0.135, b + RAIL_Y - 0.09, 0);
    });
    for (let z = -8; z <= 8; z += 4) put(box(0.04, CEIL - RAIL_Y - 0.2, 0.04, mSteel), PORT_X, b + (RAIL_Y + 0.2 + CEIL) / 2, z);
    const arr = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 12), M(0x7f77dd));
    arr.rotation.x = -Math.PI / 2; put(arr, PORT_X, b + RAIL_Y + 0.36, -5);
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
  const LM = window.LifterModels, K = LM.K;
  const oht = new THREE.Group(); scene.add(oht);                                         // 原點在軌道中心
  const ohtM = LM.makeOHT();
  ohtM.group.scale.setScalar(K); ohtM.group.rotation.y = Math.PI / 2;                    // 模型車頭 +x → 這頁往 -z 開
  ohtM.group.traverse(o => { if (o.isMesh) o.castShadow = true; });
  oht.add(ohtM.group);
  const oLabel = label('天車', 0.3, '#b9b4ff'); put(oLabel, 0, 0.45, 0, oht);
  const FOUP_SINK = (LM.GRIP_REST - LM.FOUP_OFF) * K;                                     // 吊著時 FOUP 底部離軌道中心多少（負值）

  const foup = new THREE.Group(); scene.add(foup);
  const foupM = LM.makeFOUP(); foupM.scale.setScalar(K); foup.add(foupM);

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
  const S = [
    { t: '天車沿軌道開過來，停在 6F Port 正上方（Port 在天花板下方，靠近天車）', o: 1, d: 2.5, f: (s, p) => { s.oht.z = lerp(OHT_IN, 0, p); } },
    { t: 'E84 交握開始：天車送 VALID + CS_0，Port 回 L_REQ；天車送 TR_REQ，Port 回 READY，天車送 BUSY', o: 1, d: 3, e: p => seq(start('L_REQ'), p), f: s => { s.oht.z = 0; } },
    { t: 'BUSY 期間吊具只下降一小段，就把 FOUP 放到 Port 上', o: 1, d: 1.6, e: p => p < .9 ? mid('L_REQ') : fin[0], f: (s, p) => { s.oht.h = p; } },
    { t: 'Port 的在席感測器偵測到 FOUP，關掉 L_REQ；夾爪鬆開、吊具收回', o: 1, d: 1.6, e: () => fin[0], f: (s, p) => { s.foup = { m: 'cv', x: PORT_X, f: 6 }; s.oht.h = 1 - p; } },
    { t: '交握結束：天車關 BUSY、TR_REQ，送 COMPT；Port 關 READY；最後天車關 VALID、CS_0、COMPT', o: 1, d: 2.4, e: p => seq(fin.slice(1), p), f: () => {} },
    { t: '天車沿軌道繼續往前開走', o: 1, d: 2.2, f: (s, p) => { s.oht.z = lerp(0, OHT_OUT, p); } },
    { t: '輸送帶皮帶把 FOUP 送到 Lifter 門口的交接位置，送出 Load req', d: 2.4, il: ['Load req'], f: (s, p) => { s.foup.x = lerp(PORT_X, HAND_X, p); } },
    { t: 'Lifter 把車廂開到 6F（鏈條帶動，配重往反方向走）', d: 2, il: ['Load req'], f: (s, p) => { s.cage = lerp(7, 6, p); } },
    { t: '打開車廂門和 6F 樓層門；Lifter 送 Access，輸送帶回 Access Ans', d: 1.6, il: A, f: (s, p) => { s.cd = p; s.fd[6] = p; } },
    { t: '叉子在低位（比皮帶低一點），三節伸縮叉從兩條皮帶中間伸到 FOUP 底下', d: 2, il: A, f: (s, p) => { s.fy = p; } },
    { t: 'Z 軸上升，叉子頂板的定位銷卡進 FOUP 底部，把 FOUP 從皮帶上托起來', d: 1.3, il: A, f: (s, p) => { s.foup = { m: 'fork' }; s.fz = p; } },
    { t: 'Y 軸縮回車廂，「在荷確認」亮起', d: 2, il: ['在荷確認', 'Access'], f: (s, p) => { s.fy = 1 - p; } },
    { t: '關上車廂門和 6F 樓層門，送出 Access Comp', d: 1.6, il: ['在荷確認', 'Access Comp', 'AccessCompAns'], f: (s, p) => { s.cd = 1 - p; s.fd[6] = 1 - p; } },
    { t: '車廂載著 FOUP 開到 8F', d: 3.4, il: ['在荷確認'], f: (s, p) => { s.cage = lerp(6, 8, p); } },
    { t: '8F 輸送帶送出 UnLoad req，打開車廂門和 8F 樓層門', d: 1.6, il: B, f: (s, p) => { s.cd = p; s.fd[8] = p; } },
    { t: 'Y 軸往前伸到 8F 輸送帶上方', d: 2, il: B, f: (s, p) => { s.fy = p; } },
    { t: 'Z 軸下降，叉子降到皮帶下面，FOUP 落在皮帶上', d: 1.3, il: B, f: (s, p) => { s.fz = 1 - p; } },
    { t: 'Y 軸縮回、關門，送出 Access Comp，「在荷確認」熄滅', d: 2.4, il: ['Access Comp', 'AccessCompAns'], f: (s, p) => { s.foup = { m: 'cv', x: HAND_X, f: 8 }; s.fy = p < .5 ? 1 - p * 2 : 0; const c = p < .5 ? 1 : 1 - (p - .5) * 2; s.cd = c; s.fd[8] = c; } },
    { t: '8F 輸送帶把 FOUP 送到 Port，等天車來取', d: 2.4, f: (s, p) => { s.foup.x = lerp(HAND_X, PORT_X, p); } },
    { t: '8F 的天車開過來，停在 Port 上方', o: 1, d: 2.5, f: (s, p) => { s.oht.f = 8; s.oht.z = lerp(OHT_IN, 0, p); } },
    { t: 'E84 交握開始：天車送 VALID + CS_0，Port 回 U_REQ；天車送 TR_REQ，Port 回 READY，天車送 BUSY', o: 1, d: 3, e: p => seq(start('U_REQ'), p), f: s => { s.oht.z = 0; } },
    { t: 'BUSY 期間吊具下降一小段，夾爪夾住 FOUP 頂部的 flange', o: 1, d: 1.6, e: () => mid('U_REQ'), f: (s, p) => { s.oht.h = p; } },
    { t: '吊具把 FOUP 吊起來，Port 偵測到貨被取走後關掉 U_REQ', o: 1, d: 1.6, e: p => p < .2 ? mid('U_REQ') : fin[0], f: (s, p) => { s.foup = { m: 'oht' }; s.oht.h = 1 - p; } },
    { t: '交握結束：天車關 BUSY、TR_REQ，送 COMPT；Port 關 READY；最後天車關 VALID、CS_0、COMPT', o: 1, d: 2.4, e: p => seq(fin.slice(1), p), f: () => {} },
    { t: '天車載著 FOUP 沿軌道繼續往前開走', o: 1, d: 2.4, f: (s, p) => { s.oht.z = lerp(0, OHT_OUT, p); } }
  ];
  const starts = []; let tot = 0; S.forEach(x => { starts.push(tot); tot += x.d; });
  const init = () => ({ cage: 7, cd: 0, fd: { 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 }, fy: 0, fz: 0, foup: { m: 'oht' }, oht: { f: 6, z: OHT_IN, h: 0 } });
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
    FLOORS.forEach(f => { floorDoors[f].position.z = -s.fd[f] * 0.95; });
    const cy = base(s.cage) + CAGE_FLOOR;
    cage.position.set(0, cy, 0);
    cageDoor.position.z = -s.cd * 0.95;
    // 配重：和車廂反方向
    const wy = CMIN + CMAX - cy + 1.2;
    cw.position.y = wy;
    const cTop = cy + CHt + 0.16, sy = TOP + 0.3;
    chainC.forEach(c => { c.scale.y = sy - cTop; c.position.y = (sy + cTop) / 2; });
    chainW.forEach(c => { c.scale.y = sy - (wy + 0.55); c.position.y = (sy + wy + 0.55) / 2; });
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
    oht.visible = s.oht.z > OHT_OUT + 0.5 && s.oht.z < OHT_IN - 0.5;
    oht.position.set(PORT_X, ob + RAIL_Y, s.oht.z);
    const carry = s.foup.m === 'oht';
    const sink = FOUP_SINK - drop * s.oht.h;                        // 夾到的 FOUP 底部（相對軌道中心）
    ohtM.set(LM.GRIP_REST - drop * s.oht.h / K, carry ? 1 : 0, carry ? clamp(s.oht.h * 5) : 1);   // 防墜板：吊具快收到頂才揮出
    ohtM.roll(OHT_IN - s.oht.z);
    // E84 光通訊器燈：交握中亮
    FLOORS.forEach(f => { pioLeds[f].material.emissive.setHex(e84on && f === s.oht.f ? 0x39ff6a : 0x000000); });
    // FOUP
    if (s.foup.m === 'cv') {
      foupPos.set(s.foup.x, base(s.foup.f) + CV_TOP, 0);
      if (cvAng[s.foup.f] !== s.foup.x) { cvAng[s.foup.f] = s.foup.x; setTrack(s.foup.f, s.foup.x); }   // 皮帶上段跟 FOUP 一起走
    }
    else if (s.foup.m === 'fork') foupPos.set(s.fy * HAND_X, cy + ft, 0);
    else foupPos.set(PORT_X, ob + RAIL_Y + sink, s.oht.z);
    foup.position.copy(foupPos);
    foup.visible = s.foup.m !== 'oht' || oht.visible;
  }
  // 每層的 E84 燈各自一個材質
  FLOORS.forEach(f => { pioLeds[f].material = pioLeds[f].material.clone(); });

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
    top: () => { const y = base(shown >= 13 ? 8 : 6); flyTo(new THREE.Vector3(2.2, y + 9, 0.01), new THREE.Vector3(2.2, y + 2.5, 0)); },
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
    const r = state(Math.min(t, tot - 0.001)), on = e84Of(r);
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
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  window.LIFTER = { state, S, get t() { return t; }, set t(v) { t = v; }, setPlay, camera, controls, scene, foup, cage };
})();
