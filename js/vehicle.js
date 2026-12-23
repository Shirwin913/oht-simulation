// vehicle.js — OHT 天車模型（白色車體、LED 燈條、吊升機構）與位置更新

// ================== 天車 ==================
const pickables = [];
// 參考實車外觀：白色高車體、前後端板上寬下窄、車頂綠色 LED 燈條、側面露出內部機構
const WHEEL_R = OHT_TRAVEL.wheelRadius;
const END_X = 0.8;       // 前後端外殼中心位置（車體半長 = END_X + END_T/2）
const END_T = 0.4;       // 前後端外殼頂部厚度（防墜板收起時藏在外殼底部）
const BODY_W = 1.0;      // 車寬
const END_CHAMFER = 0.25; // 俯視時外殼外側兩角切掉的斜邊大小（外側面寬 = 車寬 − 2 × 這個值）
const faceX = y => END_X + END_T / 2;   // 外殼外側面位置
const VISOR_OUT = 0.12;  // 頂部防撞板往前後凸出多少
const VISOR_H = 0.055;   // 頂部防撞板厚度（薄板）
const VISOR_TOP = -0.16; // 頂部防撞板頂面（車子最頂部）
const BODY_TOP = -0.24, BODY_BOT = -1.66;
const BOX_H = 0.33, BOX_Y = -0.535;   // 捲揚盒高度與中心（盒底 -0.70，吊帶從盒底出來）
const BELT_XY = 0.22;   // 吊帶離中心的距離（前後、左右）
// 三條吊帶（[前後, 左右]）：一側兩條（前後各一）、另一側一條（置中），三點吊掛比較穩、不會晃
const BELT_POS = [[1, 1], [-1, 1], [0, -1]];
const CLAW_Z = 0.185, CLAW_OPEN = 0.045;   // 開極限 0.23＋板厚，還在凹槽（±0.25）裡   // 夾爪閉合時離中心 0.185 m；開極限再往外 4.5 cm
const GUARD_L = 0.258;   // 防墜板長度：伸直時黃色滾輪剛好頂到 FOUP 底座端面（底座外緣 0.35＋倒角＋滾輪半徑）
const GUARD_W = 0.18;    // 防墜板寬度
const GUARD_Z = 0.258;   // 防墜板轉軸的左右位置：向內收合時同一端兩片板子剛好不重疊（轉軸 z ≥ 板長）
const GUARD_ROLL_R = 0.046, GUARD_ROLL_Y = 0.031, GUARD_ROLL_X = GUARD_L - 0.065;   // 黃色滾輪半徑、高度（離轉軸底）、離轉軸距離
const GUARD_BASE_MID = 0.025, GUARD_BASE_BEVEL = 0.012;                           // FOUP 底座側邊中間高度、底座倒角外擴量

// 防墜板揮出時停住的角度：從收合角往 0 轉，滾輪碰到 FOUP 底座外緣就停
//   pv：轉軸群組（userData.k/sz/open），rot：FOUP 在車上的方向（localRot）
let _guardOutline = null;
function guardContact(pv, rot) {
  if (!_guardOutline) _guardOutline = foupShape(...FOUP_BASE).getPoints(24).map(p => [p.x, -p.y]);   // 底座外形（x, z）
  const c = Math.cos(rot), s = Math.sin(rot);
  const poly = _guardOutline.map(([x, z]) => [x * c + z * s, -x * s + z * c]);
  const { k, open } = pv.userData, px = pv.position.x, pz = pv.position.z, lim = GUARD_ROLL_R + GUARD_BASE_BEVEL;
  const hit = (x, z) => {                                   // 滾輪中心在底座內，或離外緣小於滾輪半徑
    let inside = false, d2 = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, az] = poly[j], [bx, bz] = poly[i];
      if ((az > z) !== (bz > z) && x < ax + (z - az) * (bx - ax) / (bz - az)) inside = !inside;
      const ex = bx - ax, ez = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
      d2 = Math.min(d2, (ax + t * ex - x) ** 2 + (az + t * ez - z) ** 2);
    }
    return inside || d2 < lim * lim;
  };
  const N = 240; let prev = open;
  for (let i = 0; i <= N; i++) {
    const th = open * (1 - i / N);
    if (hit(px - k * GUARD_ROLL_X * Math.cos(th), pz + k * GUARD_ROLL_X * Math.sin(th))) return prev;
    prev = th;
  }
  return 0;
}
function idPlateMat(id, accent) {                 // 車號牌：白底黑字＋車色條
  const c = document.createElement('canvas'); c.width = 192; c.height = 108;
  const x = c.getContext('2d');
  x.fillStyle = '#f3f4f2'; x.fillRect(0, 0, 192, 108);
  x.fillStyle = '#111'; x.font = 'bold 64px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(id.replace('V', '0'), 96, 48);
  x.fillStyle = accent; x.fillRect(16, 88, 160, 12);
  return new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true });
}
const VG = (() => {
  // 前後端外殼：從上往下看，外側兩個角切成斜邊；前後兩個外殼合起來，整台車俯視是長八邊形
  //   （兩條比較長的對稱邊＝車子左右兩側）。+x 為外側
  const B = 0.02;                                                        // 小倒角
  const t = END_T / 2 - B, w = BODY_W / 2 - B, ch = END_CHAMFER;
  const sh = new THREE.Shape();
  sh.moveTo(-t, -w); sh.lineTo(t - ch, -w); sh.lineTo(t, -w + ch);        // 側邊 → 斜邊
  sh.lineTo(t, w - ch); sh.lineTo(t - ch, w); sh.lineTo(-t, w);           // 外側面 → 斜邊 → 側邊
  sh.closePath();                                                        // 內側面（直的，留給 FOUP）
  const endPanel = new THREE.ExtrudeGeometry(sh, { depth: BODY_TOP - BODY_BOT - 2 * B, bevelEnabled: true, bevelThickness: B, bevelSize: B, bevelSegments: 2 });
  endPanel.rotateX(-Math.PI / 2); endPanel.translate(0, BODY_BOT + B, 0);
  // 整台車俯視的長八邊形輪廓（前後往外擴 gx、左右往外擴 gz）
  const octagon = (gx, gz = gx, path = new THREE.Shape()) => {
    const hx = END_X + END_T / 2 + gx, hw = BODY_W / 2 + gz, cc = END_CHAMFER + (gx + gz) / 2 * 0.414;
    path.moveTo(-hx + cc, -hw); path.lineTo(hx - cc, -hw); path.lineTo(hx, -hw + cc); path.lineTo(hx, hw - cc);
    path.lineTo(hx - cc, hw); path.lineTo(-hx + cc, hw); path.lineTo(-hx, hw - cc); path.lineTo(-hx, -hw + cc); path.closePath();
    return path;
  };
  // 車頂蓋
  const capGeo = new THREE.ExtrudeGeometry(octagon(0.01), { depth: 0.07, bevelEnabled: false });
  capGeo.rotateX(-Math.PI / 2); capGeo.translate(0, -0.235, 0);
  // 頂部防撞板（像遮陽板一樣往前凸出的薄板）：只在車頭、車尾，沿外側面和兩個斜角往外凸出；
  //   板子下緣內嵌綠色 LED 燈條。形狀用「機殼外緣往外偏移 dIn ~ dOut 的一圈帶狀」做，以外殼中心為原點、+x 朝外
  const ht = END_T / 2, hw2 = BODY_W / 2, hc = END_CHAMFER, k8 = 0.414, n = 0.7071;
  const band = (dIn, dOut) => {
    const P = d => [[ht - hc + d * n, -hw2 - d * n], [ht + d, -hw2 + hc - d * k8], [ht + d, hw2 - hc + d * k8], [ht - hc + d * n, hw2 + d * n]];
    const a = P(dIn), b = P(dOut).reverse(), sh = new THREE.Shape();
    [...a, ...b].forEach(([x, z], i) => i ? sh.lineTo(x, z) : sh.moveTo(x, z)); sh.closePath(); return sh;
  };
  const visorGeo = new THREE.ExtrudeGeometry(band(-0.06, VISOR_OUT - 0.012), { depth: VISOR_H - 0.024, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3 });
  visorGeo.rotateX(-Math.PI / 2); visorGeo.translate(0, VISOR_TOP - VISOR_H + 0.012, 0);
  const visorLedGeo = new THREE.ExtrudeGeometry(band(VISOR_OUT - 0.055, VISOR_OUT - 0.02), { depth: 0.018, bevelEnabled: false });
  visorLedGeo.rotateX(-Math.PI / 2); visorLedGeo.translate(0, VISOR_TOP - VISOR_H - 0.016, 0);
  // 防墜板（照 OHT_Travel_Model_V32）：圓角不鏽鋼薄板，末端黃色滾輪（藍色軸蓋），
  //   根部有固定座、黑色感測器、兩顆螺絲、扭力彈簧和感測器線。從轉軸往 +x 伸出、左右置中
  //   所有零件合成一個幾何（頂點色），四片共用，一片只要一次繪製
  const guardB = makeBatch(), GS = 0xa7a9a5, GY = 0xc6a333, GBL = 0x254c86, GK = 0x24272a;
  const cyl = (r, h) => new THREE.CylinderGeometry(r, r, h, 20);
  guardB.add(cyl(0.026, 0.055), GS, null, 0, 0.018, 0);                                       // 直立轉軸
  {
    const L = GUARD_L, W = GUARD_W, r = 0.025, s = new THREE.Shape();
    s.moveTo(r, -W / 2); s.lineTo(L - r, -W / 2); s.quadraticCurveTo(L, -W / 2, L, -W / 2 + r); s.lineTo(L, W / 2 - r);
    s.quadraticCurveTo(L, W / 2, L - r, W / 2); s.lineTo(r, W / 2); s.quadraticCurveTo(0, W / 2, 0, W / 2 - r);
    s.lineTo(0, -W / 2 + r); s.quadraticCurveTo(0, -W / 2, r, -W / 2);
    const pg = new THREE.ExtrudeGeometry(s, { depth: 0.006, bevelEnabled: true, bevelSize: 0.002, bevelThickness: 0.002, bevelSegments: 2, curveSegments: 6 });
    pg.rotateX(-Math.PI / 2); guardB.add(pg, GS, null, 0, 0, 0);                              // 圓角薄板
    guardB.add(cyl(0.046, 0.048), GY, null, L - 0.065, 0.031, 0);                            // 末端黃色滾輪
    guardB.add(cyl(0.017, 0.004), GBL, null, L - 0.065, 0.057, 0);                           // 藍色軸蓋
    guardB.add(cyl(0.009, 0.006), GS, null, L - 0.065, 0.060, 0);
  }
  guardB.add(new THREE.BoxGeometry(0.08, 0.025, 0.045), GS, null, 0.055, 0.023, 0);          // 根部固定座
  guardB.add(new THREE.BoxGeometry(0.035, 0.018, 0.028), GK, null, 0.09, 0.033, 0.033);      // 感測器
  [-0.025, 0.025].forEach(z => guardB.add(cyl(0.008, 0.008), GS, null, 0.04, 0.041, z));      // 螺絲
  {
    const pts = []; for (let j = 0; j <= 96; j++) { const t = j / 96, a = t * Math.PI * 16; pts.push(new THREE.Vector3(0.018 + t * 0.045, 0.041 + 0.008 * Math.cos(a), 0.008 * Math.sin(a))); }
    guardB.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 96, 0.0017, 5, false), GS, null, 0, 0, 0);   // 扭力彈簧
    guardB.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0.09, 0.04, 0.033), new THREE.Vector3(0.05, 0.045, 0.045), new THREE.Vector3(0.012, 0.055, 0.02)]), 12, 0.003, 6, false), GK, null, 0, 0, 0);   // 感測器線
  }
  const guardGeo = guardB.geometry();
  guardGeo.computeBoundingBox();
  // ---------- 外殼花紋（照使用者模型外殼上的花紋）：斜向散熱槽一整片＋下面一排圓孔＋上方維修蓋板框 ----------
  //   貼在前後外殼四個斜角面上；外殼最底下一圈深色護邊
  const pc = document.createElement('canvas'); pc.width = 256; pc.height = 320;
  const px = pc.getContext('2d');
  px.strokeStyle = 'rgba(120,126,132,.85)'; px.lineWidth = 3; px.strokeRect(30, 14, 196, 70);            // 維修蓋板框
  [[44, 28], [212, 28], [44, 70], [212, 70]].forEach(([x, y]) => { px.fillStyle = '#9aa1a8'; px.beginPath(); px.arc(x, y, 4, 0, 7); px.fill(); });
  for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) {                                            // 斜向散熱槽
    const x0 = 34 + c * 34 + r * 6, y0 = 110 + r * 34;
    px.save(); px.translate(x0, y0); px.rotate(-Math.PI / 4);
    px.fillStyle = '#4f5459'; px.fillRect(-15, -4, 30, 8);
    px.fillStyle = 'rgba(255,255,255,.75)'; px.fillRect(-15, 4, 30, 2);                                // 槽下緣的亮邊（看起來有深度）
    px.restore();
  }
  for (let c = 0; c < 7; c++) { const x = 40 + c * 30; px.fillStyle = '#4f5459'; px.beginPath(); px.arc(x, 270, 6, 0, 7); px.fill();
    px.fillStyle = 'rgba(255,255,255,.7)'; px.beginPath(); px.arc(x, 273, 6, 0.2, Math.PI - 0.2); px.lineWidth = 1.5; px.strokeStyle = 'rgba(255,255,255,.7)'; px.stroke(); }
  const patTex = new THREE.CanvasTexture(pc); patTex.anisotropy = 4;
  const patMat = new THREE.MeshStandardMaterial({ map: patTex, transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, depthWrite: false });
  const patGeo = new THREE.PlaneGeometry(0.3, 0.375);
  // 底部深色護邊（外殼形狀往外擴一點的薄片）
  const trimGeo = new THREE.ExtrudeGeometry(sh, { depth: 0.055, bevelEnabled: true, bevelThickness: 0.004, bevelSize: B + 0.008, bevelSegments: 1 });
  trimGeo.rotateX(-Math.PI / 2); trimGeo.translate(0, BODY_BOT + 0.004, 0);
  // C 型夾爪（以 +z 那片為準，爪尖朝 -z＝中間）：藏在夾爪底部的凹槽裡（凹槽頂 y 0.074），垂直板從凹槽頂往下伸，底端爪部往內 3.2 cm
  //   夾爪座標：FOUP flange 在 y +0.036～+0.062、邊緣在 ±0.173。閉合時垂直板內面在 0.179（離 flange 6 mm），爪尖伸到 0.149，勾在 flange 下面（爪部 y 0.016～0.026）
  const clawB = makeBatch();
  clawB.add(new THREE.BoxGeometry(0.24, 0.056, 0.016), 0xa9b2ba, null, 0, 0.044, 0.002);       // 垂直段（不鏽鋼色）
  clawB.add(new THREE.BoxGeometry(0.24, 0.01, 0.032), 0x8d969e, null, 0, 0.021, -0.020);       // 爪部：往內伸到 flange 下面
  clawB.add(new THREE.BoxGeometry(0.08, 0.006, 0.03), 0x59616a, null, 0, 0.0705, 0.004);       // 上端滑塊（貼著凹槽頂，接導軌）
  const clawGeo = clawB.geometry();
  // 車尾反光片：白色稜鏡反光材質（蜂巢紋），兩片小擋板從頂部防撞板底下垂下來
  const rc = document.createElement('canvas'); rc.width = 128; rc.height = 128;
  const rx = rc.getContext('2d');
  rx.fillStyle = '#eceee9'; rx.fillRect(0, 0, 128, 128);
  for (let r = 0; r < 12; r++) for (let c = 0; c < 12; c++) {                     // 稜鏡反光片的蜂巢紋
    const x = 5 + c * 11 + (r % 2) * 5.5, y = 5 + r * 11;
    rx.strokeStyle = 'rgba(150,156,160,.55)'; rx.lineWidth = 1;
    rx.beginPath(); for (let i = 0; i <= 6; i++) { const a = Math.PI / 3 * i + Math.PI / 6; rx.lineTo(x + 5 * Math.cos(a), y + 5 * Math.sin(a)); } rx.stroke();
  }
  const reflTex = new THREE.CanvasTexture(rc); reflTex.wrapS = reflTex.wrapT = THREE.RepeatWrapping;
  const reflMat = new THREE.MeshStandardMaterial({ map: reflTex, roughness: 0.3, metalness: 0.05, emissive: 0x3a3a38, polygonOffset: true, polygonOffsetFactor: -2 });
  const flapGeo = new THREE.BoxGeometry(0.006, 0.17, 0.1);
  return {
    reflMat, flapGeo,
    patMat, patGeo, trimGeo, trimMat: mat(0x26282d, { roughness: 0.7 }),
    clawGeo, clawMat: vcMat({ metalness: 0.5, roughness: 0.4 }),
    endPanel, capGeo, visorGeo, visorLedGeo, visorMat: mat(0xdfe3e6, { roughness: 0.45, metalness: 0.15 }), guardGeo,
    guardMat: vcMat({ metalness: 0.62, roughness: 0.36 }),
    white: mat(0xf3f4f2, { roughness: 0.45 }), offWhite: mat(0xe3e6e6, { roughness: 0.5 }),
    black: mat(0x15181b, { roughness: 0.6 }), gray: mat(0x8f979e, { metalness: 0.5 }),
    orange: mat(0xff6a1a, { emissive: 0x7a2200, emissiveIntensity: 0.5 }), red: mat(0x2a0505, { emissive: 0xff2a2a, emissiveIntensity: 0.6 }),
    belt: mat(0x1d2329), motor: mat(0xd0d4d8, { metalness: 0.5, roughness: 0.4 }),
    tire: mat(0x2a2c2e, { roughness: 0.9 }), hub: mat(0xb7bec5, { metalness: 0.7 }),
  };
})();
// ---------- 天車外形：使用者和同事做的 3D 模型（js/vehicle_model.js，由 OHT.glb 轉出）----------
//   shift：側移＋捲揚單元（跟著側移動）；grip：夾爪（跟著捲揚上下，原點在夾爪底面）
//   near 近看用、far 遠看用（簡化）。每個三角形一個顏色，用頂點色畫，所以一個部件只要一次 draw call
// 夾爪模組底部往內挖一個凹槽：FOUP 被夾起來時，頂部 flange 和兩片 C 型爪都在凹槽裡
//   模型底面是 y≈0 的一片方形（x -0.316～0.323、z ±0.316，兩個三角形），裡面的零件從 y 0.08 以上才開始，
//   所以把底面換成「中間挖空 ±0.25 的方框」，再補四面內牆和凹槽頂（y 0.074）
const GRIP_POCKET = { half: 0.25, depth: 0.074 };
function carveGrip(pos, col) {
  const P = [], C = [];
  const n = pos.length / 9;
  for (let t = 0; t < n; t++) {
    const o = t * 9, flat = pos[o + 1] < 0.001 && pos[o + 4] < 0.001 && pos[o + 7] < 0.001;
    if (flat) continue;                                                     // 拿掉原本的底面
    for (let k = 0; k < 9; k++) { P.push(pos[o + k]); C.push(col[o + k]); }
  }
  const tri = (a, b, c, want, rgb) => {                                    // want：這個面要朝哪個方向（法線）
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const pts = nn[0] * want[0] + nn[1] * want[1] + nn[2] * want[2] < 0 ? [a, c, b] : [a, b, c];
    pts.forEach(p => { P.push(...p); C.push(...rgb); });
  };
  const quad = (a, b, c, d, want, rgb) => { tri(a, b, c, want, rgb); tri(a, c, d, want, rgb); };
  const Y = -0.001, h = GRIP_POCKET.half, D = GRIP_POCKET.depth, W = [1, 1, 0.96], dark = [0.32, 0.35, 0.38], top = [0.22, 0.24, 0.26];
  const x0 = -0.316, x1 = 0.323, z0 = -0.316, z1 = 0.316, dn = [0, -1, 0];
  quad([x0, Y, z0], [x1, Y, z0], [x1, Y, -h], [x0, Y, -h], dn, W);           // 底面方框：前後兩條
  quad([x0, Y, h], [x1, Y, h], [x1, Y, z1], [x0, Y, z1], dn, W);
  quad([x0, Y, -h], [-h, Y, -h], [-h, Y, h], [x0, Y, h], dn, W);            // 左右兩條
  quad([h, Y, -h], [x1, Y, -h], [x1, Y, h], [h, Y, h], dn, W);
  quad([-h, Y, -h], [h, Y, -h], [h, D, -h], [-h, D, -h], [0, 0, 1], dark);   // 四面內牆（朝凹槽中間）
  quad([-h, Y, h], [h, Y, h], [h, D, h], [-h, D, h], [0, 0, -1], dark);
  quad([-h, Y, -h], [-h, Y, h], [-h, D, h], [-h, D, -h], [1, 0, 0], dark);
  quad([h, Y, -h], [h, Y, h], [h, D, h], [h, D, -h], [-1, 0, 0], dark);
  quad([-h, D, -h], [h, D, -h], [h, D, h], [-h, D, h], dn, top);            // 凹槽頂
  return [new Float32Array(P), new Float32Array(C)];
}
const MODEL = (() => {
  const b64 = str => { const bin = atob(str), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; };
  const geo = (e, carve) => {
    const q = new Int16Array(b64(e.p)), c = new Uint8Array(b64(e.c));
    let pos = new Float32Array(q.length), col = new Float32Array(q.length);
    for (let i = 0; i < q.length; i++) pos[i] = q[i] / 10000;
    for (let t = 0; t < e.n; t++) for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) col[t * 9 + v * 3 + k] = c[t * 3 + k] / 255;
    if (carve) [pos, col] = carveGrip(pos, col);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals(); return g;
  };
  const M = OHT_MODEL.meta, out = { meta: M, near: {}, far: {} };
  for (const k of ['shift', 'grip', 'sensor']) { out.near[k] = geo(OHT_MODEL.near[k], k === 'grip'); out.far[k] = geo(OHT_MODEL.far[k]); }
  out.mat = vcMat({ roughness: 0.5, metalness: 0.15 });
  // 前後狀態燈：貼在前後外殼頂部下緣的一條燈帶
  out.ledGeo = new THREE.BoxGeometry(0.012, 0.035, 0.62);
  return out;
})();

function createVehicle(seg, d) {
  const id = 'V' + String(++vehSeq).padStart(2, '0');
  const accent = new THREE.Color().setHSL((vehSeq * 0.137) % 1, 0.7, 0.55);
  const g = new THREE.Group();
  const add = (m, x, y, z) => { m.position.set(x, y, z); g.add(m); return m; };
  // ---------- 走行部：前後兩組台車，在 C 形軌道裡跑；過彎時台車會相對車體轉向 ----------
  const bogies=[.42,-.42].map(ox=>{const b=OHTTravelModel.create(ox);g.add(b);return b;});
  // ---------- 外殼：原本的造型（八邊形前後外殼、車頂蓋、頂部防撞板＋LED）----------
  const M = MODEL.meta;
  const capMat = mat(0xf3f4f2, { roughness: 0.45, emissive: accent, emissiveIntensity: 0 });
  const cap = add(new THREE.Mesh(VG.capGeo, capMat), 0, 0, 0); cap.castShadow = true;
  const ledMat = new THREE.MeshStandardMaterial({ color: 0x0a2a12, emissive: 0x39ff6a, emissiveIntensity: 1.3 });
  const pads = [1, -1].map(k => {
    const pd = add(new THREE.Mesh(VG.visorGeo, VG.visorMat), k * END_X, 0, 0); pd.castShadow = true;
    const led = add(new THREE.Mesh(VG.visorLedGeo, ledMat), k * END_X, 0, 0);
    if (k < 0) { pd.rotation.y = Math.PI; led.rotation.y = Math.PI; }
    return pd;
  });
  const OX = END_X + END_T / 2;
  const front = new THREE.Mesh(VG.endPanel, VG.white); front.castShadow = true; add(front, END_X, 0, 0);
  const rear = new THREE.Mesh(VG.endPanel, VG.white); rear.castShadow = true; add(rear, -END_X, 0, 0); rear.rotation.y = Math.PI;
  [-1, 1].forEach(k => add(box(2 * (END_X - END_T / 2) + 0.04, 0.04, 0.05, VG.gray), 0, BODY_BOT + 0.02, k * 0.47)); // 底部連接框
  [1, -1].forEach(k => {                                                  // 底部深色護邊＋四個斜角面上的花紋
    const tr = add(new THREE.Mesh(VG.trimGeo, VG.trimMat), k * END_X, 0, 0); if (k < 0) tr.rotation.y = Math.PI;
    [-1, 1].forEach(sz => {
      const n = [k / Math.SQRT2, sz / Math.SQRT2];                         // 斜角面的朝外方向
      const cx = END_T / 2 - END_CHAMFER / 2, cz = BODY_W / 2 - END_CHAMFER / 2;
      const d = add(new THREE.Mesh(VG.patGeo, VG.patMat), k * (END_X + cx) + n[0] * 0.004, -0.8, sz * cz + n[1] * 0.004);
      d.rotation.y = Math.atan2(n[0], n[1]);
    });
  });
  // 車頭的測距 Area Sensor（用使用者模型裡的：上下兩組），裝在車頭外側面上
  const sens = add(new THREE.Mesh(MODEL.near.sensor, MODEL.mat), OX - M.sensorBack + 0.003, BODY_BOT - M.sensorBottom, 0); sens.castShadow = true;
  const plateMat = idPlateMat(id, '#' + accent.getHexString());           // 前後車號牌
  const plateGeo = new THREE.PlaneGeometry(0.34, 0.19);
  const pf = add(new THREE.Mesh(plateGeo, plateMat), OX + 0.006, -0.65, 0); pf.rotation.y = Math.PI / 2;
  const pr = add(new THREE.Mesh(plateGeo, plateMat), -OX - 0.006, -0.65, 0); pr.rotation.y = -Math.PI / 2;
  // 車尾反光（照現場照片）：
  //   兩片小擋板從頂部防撞板底下垂下來，從上往下看排成 V 字（尖端靠車身、開口朝車尾），在車尾正中間
  const flapTop = VISOR_TOP - VISOR_H;
  const VX = -OX - 0.02, VZ = 0, VA = Math.PI / 4, VGAP = 0.06;                // V 字尖端位置、每片和車尾面的夾角、尖端兩片分開的距離
  [-1, 1].forEach(s => {                                                          // 兩片各往左右後方斜出去，尖端不相連
    const f = add(new THREE.Mesh(VG.flapGeo, VG.reflMat), VX - Math.sin(VA) * 0.05, flapTop - 0.085, VZ + s * (VGAP / 2 + Math.cos(VA) * 0.05));
    f.rotation.y = -s * VA; f.castShadow = true;
  });
  add(box(1.12, 0.05, 0.92, VG.gray), 0, -0.265, 0);                       // 側移固定節（吊在車頂下）
  const body = cap;

  // ---------- 側移＋捲揚單元（模型）：整個單元跟著側移左右移動 ----------
  //   多節伸縮滑軌：固定節 → 第 1 節（移動 1/3）→ 第 2 節（移動 2/3）→ 側移＋捲揚單元（模型，移動全程）
  const stageMats = [mat(0xc3c9cf, { metalness: 0.6, roughness: 0.35 }), mat(0xaeb5bc, { metalness: 0.6, roughness: 0.35 })];
  const stages = [[1.08, -0.305, 1 / 3], [1.04, -0.345, 2 / 3]].map(([w, y, f], i) => {
    const st = add(box(w, 0.04, 0.88 - i * 0.02, stageMats[i]), 0, y, 0);
    [-1, 1].forEach(k => { const lip = box(0.02, 0.06, 0.88 - i * 0.02, VG.gray); lip.position.x = k * w / 2; st.add(lip); });
    st.userData.f = f; return st;
  });
  const shiftG = new THREE.Group(); g.add(shiftG);
  const sAdd = (m, x, y, z) => { m.position.set(x, y, z); shiftG.add(m); return m; };
  const housing = sAdd(new THREE.Mesh(MODEL.near.shift, MODEL.mat), 0, UNIT_DY, 0); housing.castShadow = true;
  // 捲揚鼓：在捲揚盒裡（勾「透視」才看得到）
  const drum = new THREE.Group(); sAdd(drum, 0, M.hoistBoxY + UNIT_DY, 0);
  const drumCyl = new THREE.Mesh(new THREE.CylinderGeometry(DRUM_R, DRUM_R, 0.8, 32), mat(0x9aa3ab, { metalness: 0.7, roughness: 0.3 }));
  drumCyl.rotation.z = Math.PI / 2; drum.add(drumCyl);
  const mark = box(0.75, 0.025, 0.03, mat(0xf2c94c)); mark.position.y = DRUM_R + 0.005; drum.add(mark);
  // 夾爪（模型）：跟著捲揚上下
  const gripper = new THREE.Group(); sAdd(gripper, 0, GRIP_REST, 0);
  const gm = new THREE.Mesh(MODEL.near.grip, MODEL.mat); gm.castShadow = true; gripper.add(gm);
  // 夾爪的兩片 C 型爪：從左右（車體 z 方向）夾住 FOUP 頂部 flange，爪尖勾在 flange 下緣
  const fingers = [-1, 1].map(k => {
    const f = new THREE.Mesh(VG.clawGeo, VG.clawMat); f.castShadow = true;
    if (k < 0) f.rotation.y = Math.PI;                                    // 另一片轉 180°，爪尖一樣朝中間
    f.userData.k = k; gripper.add(f); return f;
  });
  // 三條吊帶：一邊兩條、另一邊一條（位置照模型）
  const beltMat = mat(0xd3d7db, { roughness: 0.6 });
  const belts = M.belts.map(([bx, bz]) => sAdd(new THREE.Mesh(new THREE.BoxGeometry(0.045, 1, 0.008), beltMat), bx, 0, bz));

  // ---------- 防墜機構：前後外殼底部各兩片小金屬板，伸到 FOUP 四個角落下方 ----------
  //   轉軸直立、裝在外殼內側角落；收起時板子轉 90° 藏進外殼底部，
  //   揮出時水平轉進車體中間，前後四片在 FOUP 底下合起來托住
  const guards = [];
  // 黃色滾輪中心對齊 FOUP 底座側邊的中間高度（底座 0.004～0.046），揮出時滾輪貼住底座側邊，
  //   讓 FOUP 行走中不會晃；薄板在底座下方（頂面離底座底面約 2 mm）
  const guardY = GRIP_REST - FOUP_OFF + GUARD_BASE_MID - GUARD_ROLL_Y;
  [-1, 1].forEach(k => {                                                  // k=+1 車頭端，k=-1 車尾端
    [-1, 1].forEach(sz => {                                               // sz：左右兩片
      const pv = new THREE.Group(); pv.position.set(k * (END_X - END_T / 2), guardY, sz * (GUARD_Z + 0.008)); g.add(pv);   // 整組固定在外殼下部，伸出後位於 FOUP 底盤下方
      const arm = new THREE.Mesh(VG.guardGeo, VG.guardMat); arm.castShadow = true;
      arm.rotation.y = k > 0 ? Math.PI : 0; pv.add(arm);                  // 板子從轉軸往車體中間伸
      pv.userData.open = -sz * k * Math.PI / 2;                           // 收起時的轉角：往車體中線向內收進外殼底下
      pv.userData.k = k; pv.userData.sz = sz;
      guards.push(pv);
    });
  });

  // E84 光通訊器（PIO）天車端裝在夾爪單元裡面，外面看不到，所以不畫
  const label = makeLabel(id, { scale: 0.62, w: 160, bg: '#' + accent.getHexString() + 'dd', fg: '#0b0f14' });
  scene.add(label); labels.push(label); label.visible = showLabels;   // 名牌不放在車子群組裡：遠看（簡化外形）時也看得到
  scene.add(g);
  // 效能：遠處的車畫簡化外形（VP），完整車體整組隱藏；隱藏時不用每幀重算底下近 500 個零件的位置
  //   （three.js 預設連看不到的物件也會更新矩陣，56 台車約 2.7 萬個物件、每幀 2 ms 多）
  g.updateMatrixWorld = function (force) { if (this.visible) THREE.Object3D.prototype.updateMatrixWorld.call(this, force); };
  const v = { id, seg, d, prevSeg: null, route: [], target: null, v: 0, state: 'idle', op: null, job: null, carry: null, timer: 0,
    hoist: 0, hv: 0, shift: 0, guard: 1, claw: 0, dist: 0,          // 機構狀態：捲揚深度、捲揚速度、側移量、防墜(0伸出托住、1收合；空車平常收合)、夾爪(0開1合)
    group: g, bogies, shiftG, stages, drum, gripper, belts, fingers, guards, label,
    topMat: capMat, ledMat, color: '#' + accent.getHexString() };
  [cap, ...pads, front, rear, housing, gm].forEach(m => pickables.push(m));
  if (xray) setXrayMat(capMat, true);
  setHiddenParts(v);
  g.traverse(o => o.userData.vehicle = v);
  vehicles.push(v); placeVehicle(v); return v;
}
// 走行部（在軌道裡）和捲揚鼓（在盒子裡）平常看不到，只在透視模式才畫，省效能
//   fineTravel：用精細版走行部（跟「看軌道」教學同一個模型）：在維修區地面，或透視時離鏡頭近的幾台（main.js 每幀挑）
let roofProto = null;
const FINE_TRAVEL = { max: 8, dist: 30 };
const fineTravel = v => (!!v.lift || (xray && !!v.fineNear)) && typeof OHTTravelDetail !== 'undefined';
function setHiddenParts(v) { const d = fineTravel(v) && v.bogiesD; if (v.roofD) v.roofD.visible = xray && !!d; v.bogies.forEach(b => b.visible = !d && (xray || !!v.lift)); if (v.bogiesD) v.bogiesD.forEach(b => b.visible = !!d); v.drum.visible = xray; }
function placeVehicle(v, detailed = true) {
  const pa = pathAhead(v, 0.6);
  const [x, z] = pointAlong(v, 0, pa), [x2, z2] = pointAlong(v, 0.05, pa);
  v.group.position.set(x, liftY(v.lift || 0), z);                    // 平常在軌道高度；在維修區捲揚機上會跟著降下去
  v.group.rotation.y = Math.atan2(-(z2 - z), x2 - x);
  v.label.position.set(x, v.group.position.y + 0.95, z);
  // 側移、捲揚（被吊著的 FOUP 跟著夾爪走，所以遠處也要更新）
  v.shiftG.position.z = v.shift;
  const gy = GRIP_REST - v.hoist;
  v.gripper.position.y = gy;
  if (!detailed) return;                                             // 遠處只畫簡化外形，下面的細節不用算
  // 走行部：台車跟著自己所在位置的軌道方向轉，輪子依行走距離轉動
  const th = v.group.rotation.y, c = Math.cos(th), sn = Math.sin(th);
  // 放到維修區地面的車、透視時離鏡頭近的車：看得到走行部，改用精細版（travel_detail.js，前面那組轉 180°、電控面朝內）
  //   第一次用到才建、之後留著；其他時候換回簡化版
  const useD = fineTravel(v);
  if (useD && xray && !v.roofD) { if (!roofProto) { roofProto = new THREE.Group(); travelRoofParts(roofProto, { drop: 0 }); } v.roofD = roofProto.clone(); v.group.add(v.roofD); }   // 光學模組、集電器
  if (v.roofD) v.roofD.visible = useD && xray;
  if (useD && !v.bogiesD) v.bogiesD = [.42, -.42].map(ox => { const b = OHTTravelDetail.create(ox, ox > 0 ? -1 : 1); b.traverse(o => { o.castShadow = true; }); v.group.add(b); return b; });
  const TMv = useD ? OHTTravelDetail : OHTTravelModel, list = useD ? v.bogiesD : v.bogies;
  if (useD) v.bogies.forEach(b => b.visible = false); else if (v.bogiesD) v.bogiesD.forEach(b => b.visible = false);
  list.forEach(b => {
    b.visible=xray || !!v.lift; if(!b.visible)return;
    const ox = b.userData.ox, [bx, bz] = pointAlong(v, ox, pa), [bx2, bz2] = pointAlong(v, ox + 0.05, pa);
    const wx = bx - x, wz = bz - z;
    b.position.set(wx * c - wz * sn, 0, wx * sn + wz * c);
    let rel = Math.atan2(-(bz2 - bz), bx2 - bx) - th;
    rel = ((rel + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    b.rotation.y = rel;
    TMv.mountYaw(b, -rel);                                             // 回轉軸承以下（底座、連接座）固定在車身上，不跟著台車轉
    TMv.update(b,v,ox>0);
  });
  v.stages.forEach(st => st.position.z = v.shift * st.userData.f);
  v.drum.rotation.x = v.hoist / DRUM_R;
  const top = MODEL.meta.beltTop + UNIT_DY, bot = gy + MODEL.meta.beltGrip, len = Math.max(0.01, top - bot);
  v.belts.forEach(b => { b.scale.y = len; b.position.y = (top + bot) / 2; });
  // 夾爪
  v.fingers.forEach(f => f.position.z = f.userData.k * (CLAW_Z + CLAW_OPEN * (1 - v.claw)));   // claw：0＝開極限（往外 4.5 cm），1＝閉極限（夾住 flange）
  // 防墜板：0＝揮出（黃色滾輪貼住 FOUP 底座側邊），1＝收進外殼底部（繞直立軸水平轉動）
  //   扭力彈簧把板子往外推，轉到滾輪碰到底座就停：停住的角度依車上 FOUP 的方向算一次存起來
  const gk = v.carry ? v.carry.id + ':' + v.carry.localRot : '';
  if (v._guardKey !== gk) { v._guardKey = gk; v._guardStop = v.guards.map(pv => v.carry ? guardContact(pv, v.carry.localRot) : 0); }
  v.guards.forEach((pv, i) => pv.rotation.y = v._guardStop[i] + (pv.userData.open - v._guardStop[i]) * v.guard);
}

// ---------- 遠處的天車：只畫簡化外形（車身＋狀態燈），所有天車合在一起畫 ----------
const VEH_MAX = 150;      // 天車數量上限
const LOD_DIST = 45;      // 離鏡頭多遠以內才畫完整細節（實際用 GFX.lod，依畫質調整）
const VP = (() => {
  // 遠處用的簡化天車：同一個模型的簡化版（far），車體、側移＋捲揚單元、夾爪、吊帶、前後燈各一個 InstancedMesh，
  //   所有天車一起畫；側移單元跟著側移、夾爪跟著捲揚，所以遠看也看得到取放貨的動作
  const Mm = MODEL.meta, make = fill => { const b = makeBatch(); fill(b); return b.geometry(); };
  const beltGeo = make(b => Mm.belts.forEach(([x, z]) => b.add(new THREE.BoxGeometry(0.045, 1, 0.008), 0xd3d7db, null, x, -0.5, z)));
  const ledGeo = make(b => { b.add(VG.visorLedGeo, 0xffffff, null, END_X, 0, 0); b.add(VG.visorLedGeo, 0xffffff, null, -END_X, 0, 0, Math.PI); });
  const W = 0xf3f4f2, GR = 0x8f979e;
  const bodyGeo = make(b => {                                         // 外殼：原本的造型
    b.add(VG.endPanel, W, null, END_X, 0, 0); b.add(VG.endPanel, W, null, -END_X, 0, 0, Math.PI);
    b.add(VG.capGeo, W, null, 0, 0, 0);
    b.add(VG.visorGeo, 0xdfe3e6, null, END_X, 0, 0); b.add(VG.visorGeo, 0xdfe3e6, null, -END_X, 0, 0, Math.PI);
    b.add(VG.trimGeo, 0x26282d, null, END_X, 0, 0); b.add(VG.trimGeo, 0x26282d, null, -END_X, 0, 0, Math.PI);
    b.add(new THREE.BoxGeometry(1.12, 0.05, 0.92), GR, null, 0, -0.265, 0);
    [-1, 1].forEach(k => b.add(new THREE.BoxGeometry(2 * (END_X - END_T / 2) + 0.04, 0.04, 0.05), GR, null, 0, BODY_BOT + 0.02, k * 0.47));
  });
  const unitGeo = MODEL.far.shift.clone().translate(0, UNIT_DY, 0);
  const body = new THREE.InstancedMesh(bodyGeo, vcMat({ roughness: 0.45, metalness: 0.15 }), VEH_MAX), unit = new THREE.InstancedMesh(unitGeo, MODEL.mat, VEH_MAX);
  const grip = new THREE.InstancedMesh(MODEL.far.grip, MODEL.mat, VEH_MAX), belt = new THREE.InstancedMesh(beltGeo, vcMat({ roughness: 0.6 }), VEH_MAX);
  const led = new THREE.InstancedMesh(ledGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), VEH_MAX);
  const all = [body, unit, grip, belt, led];
  all.forEach(m => { m.frustumCulled = false; m.count = 0; scene.add(m); });
  body.castShadow = unit.castShadow = grip.castShadow = true;
  const zero = new THREE.Matrix4().makeScale(0, 0, 0), m = new THREE.Matrix4(), t = new THREE.Matrix4(), t2 = new THREE.Matrix4(), q = new THREE.Quaternion(), q0 = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), sc = new THREE.Vector3(), c = new THREE.Color();
  return {
    body, led, all, c,
    hide(i) { all.forEach(x => x.setMatrixAt(i, zero)); },
    set(i, v) {
      const g = v.group.position;
      m.compose(p.set(g.x, g.y, g.z), q.setFromEuler(e.set(0, v.group.rotation.y, 0)), one);
      body.setMatrixAt(i, m); led.setMatrixAt(i, m);
      unit.setMatrixAt(i, t.copy(m).multiply(t2.makeTranslation(0, 0, v.shift)));
      const gy = GRIP_REST - v.hoist;
      grip.setMatrixAt(i, t.copy(m).multiply(t2.makeTranslation(0, gy, v.shift)));
      const top = Mm.beltTop + UNIT_DY, len = Math.max(0.01, top - (gy + Mm.beltGrip));
      belt.setMatrixAt(i, t.copy(m).multiply(t2.compose(p.set(0, top, v.shift), q0, sc.set(1, len, 1))));
    },
    finish(n) { all.forEach(x => { x.count = n; x.instanceMatrix.needsUpdate = true; }); if (led.instanceColor) led.instanceColor.needsUpdate = true; },
  };
})();
// 初始天車：平均分散在主幹線上
function mainLoc(s) { for (const sg of mainSegs) { if (s < sg.len) return [sg, s]; s -= sg.len; } return [mainSegs[0], 0]; }
const INIT_VEHICLES = 56;
for (let i = 0; i < INIT_VEHICLES; i++) createVehicle(...mainLoc(i * MAIN_LEN / INIT_VEHICLES));
