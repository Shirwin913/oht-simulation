// maintenance.js — 車輛維修區：捲揚機（Lifter）把天車連同一小段軌道放到地面，人員在地面維修，修好再升回軌道
//   流程：排隊 → 前往維修區 → 捲揚機下降 → 地面維修 → 捲揚機上升 → 回到線上
//   一次只能修一台：那段軌道降下去的時候，軌道是斷的，所以下一台要等前一台升回來、離開以後才會被叫過去

const MAINT_STATES = ['maintLower', 'repair', 'maintRaise'];
const maintQueue = [];          // 等著進維修區的天車（排隊中照常巡航，但不派任務）
let maintDone = 0;

// ---------- 外觀 ----------
function buildLifter(LI) {
  const f = frameAt(LI.seg, LI.d);
  const g = new THREE.Group(); g.position.set(f.x, 0, f.z); g.rotation.y = f.th; scene.add(g);
  // 區域座標：x ＝ 沿軌道方向，z ＝ 軌道左右
  // 照現場照片：被放下來的那段軌道兩端各有一塊吊板，吊板正面左右各三顆凸輪滾輪（cam follower）夾著垂直導軌；
  //   吊板兩側各一條白色齒形皮帶（timing belt）往上拉到頂上的皮帶輪，馬達在頂上帶動兩端的皮帶輪
  const b = makeBatch();
  const TOP = H + 0.8, ALU = 0xc5ccd2, DARK = 0x2f3740;
  // 照片的比例：吊板寬度跟軌道差不多（稍微寬一點），高度約寬度的 1/3；滾輪集中在吊板中間，左右各三顆排成 V 字，
  //   夾著中間那兩條垂直導軌；皮帶在吊板左右最外側
  const PX = LIFT_HALF - 0.02, PW = 0.72, PH = 0.25;                        // 吊板位置（活動軌道兩端）、寬、高
  const GX = PX + 0.03, GZ = 0.092;                                         // 垂直導軌：在滾輪那一面，軌道中心左右各一條
  const BZ = PW / 2 - 0.03;                                                 // 皮帶的 z
  // 導軌從天花板往下吊到軌道上方（地面沒有柱子）：活動軌道在上面時，吊板上的滾輪夾著導軌定位
  const CEIL = 10.5, G0 = H + 0.36, gl = CEIL - G0;
  const guide = new THREE.BoxGeometry(0.03, gl, 0.018);
  [[GX, GZ], [GX, -GZ], [-GX, GZ], [-GX, -GZ]].forEach(([x, z]) => {
    b.add(guide, 0x9aa4ad, g, x, G0 + gl / 2, z);
    b.add(new THREE.BoxGeometry(0.03, gl, 0.05), ALU, g, x + Math.sign(x) * 0.03, G0 + gl / 2, z);         // 導軌背後的鋁擠型
    b.add(new THREE.BoxGeometry(0.05, 0.03, 0.06), 0x6b7682, g, x, G0 + 0.015, z);                          // 導軌下端的擋塊
    b.add(new THREE.BoxGeometry(0.14, 0.03, 0.12), 0x6b7682, g, x, CEIL - 0.015, z);                        // 天花板吊座
  });
  // 頂上：兩端各一根橫樑跨過軌道、兩根縱樑；皮帶輪＋傳動軸；中間一顆馬達＋減速機
  const beamZ = new THREE.BoxGeometry(0.1, 0.12, PW + 0.1), beamX = new THREE.BoxGeometry(2 * GX + 0.2, 0.1, 0.08);
  [GX + 0.06, -GX - 0.06].forEach(x => b.add(beamZ, ALU, g, x, TOP, 0));
  [PW / 2, -PW / 2].forEach(z => b.add(beamX, ALU, g, 0, TOP + 0.02, z));
  const pulley = new THREE.CylinderGeometry(0.06, 0.06, 0.05, 24).rotateZ(Math.PI / 2);
  const shaft = new THREE.CylinderGeometry(0.018, 0.018, 2 * BZ, 12).rotateX(Math.PI / 2);
  [PX, -PX].forEach(x => {
    [BZ - 0.06, -BZ + 0.06].forEach(z => b.add(pulley, 0xb8bec4, g, x, TOP - 0.12, z));
    b.add(shaft, 0x6b7280, g, x, TOP - 0.12, 0);
  });
  b.add(new THREE.CylinderGeometry(0.02, 0.02, 2 * PX, 12).rotateZ(Math.PI / 2), 0x6b7280, g, 0, TOP + 0.16, 0);   // 兩端皮帶輪的連動軸
  b.add(new THREE.BoxGeometry(0.5, 0.36, 0.42), 0x3a4652, g, 0, TOP + 0.28, 0);       // 減速機
  b.add(new THREE.CylinderGeometry(0.13, 0.13, 0.36, 24).rotateZ(Math.PI / 2), 0x111827, g, 0.43, TOP + 0.28, 0);   // 黑色伺服馬達
  // 交通錐（照現場：粉紅色、兩圈淺色反光帶，放在維修區旁邊）
  const cone = new THREE.CylinderGeometry(0.035, 0.17, 0.7, 20), band = h => new THREE.CylinderGeometry(0.17 - 0.134 * h - 0.004, 0.17 - 0.134 * (h - 0.06) + 0.004, 0.042, 20);
  [[GX + 0.7, 1.15], [-GX - 0.7, -1.15]].forEach(([x, z]) => {
    b.add(new THREE.BoxGeometry(0.4, 0.035, 0.4), 0x2b2f36, g, x, 0.018, z);
    b.add(cone, 0xf0567a, g, x, 0.385, z);
    [0.45, 0.68].forEach(h => b.add(band(h), 0xf3e9ea, g, x, 0.035 + h * 0.7, z));
  });
  // 捲揚機的控制電箱：放在 Bay 中間走道上，正面朝走道（背對活動軌道）；人員在這裡操作升降
  //   電箱自己一個群組（轉 180°），裡面的座標：正面在 -z
  const cg = new THREE.Group(); cg.position.set(-0.9, 0, 2.3); cg.rotation.y = Math.PI; g.add(cg); g.updateMatrixWorld(true);
  // 照現場照片：淺灰色落地櫃、左窄右寬兩扇門；右門上方一台大觸控螢幕（黑框），下面一排綠燈、紅色按鈕、橘色電源燈，
  //   再下面兩顆藍色按鈕和 EMO（紅色蘑菇頭、黃色護罩、上面紅色牌子）；左門上方一個紅色七段顯示的數字表頭，門中間有警告貼紙；兩扇門在縫的兩邊各一個鍍鉻把手
  const KX = 0, KZ = 0, KW = 1.0, KH = 2.0, KD = 0.5, KF = KZ - KD / 2;   // KF＝正面的 z
  const ux = u => KX - u;                                                   // 從正面看往右 u 公尺（群組轉了 180°，所以 x 要反過來）
  const FZ = KF - 0.008, SEAM = -0.15, Y0 = 0.1;                            // FZ＝門板表面；SEAM＝兩扇門的縫（左門窄、右門寬）
  b.add(new THREE.BoxGeometry(KW, Y0, KD - 0.04), 0x2b2f36, cg, KX, Y0 / 2, KZ);                     // 底座
  b.add(new THREE.BoxGeometry(KW, KH, KD), 0xc4c8cb, cg, KX, Y0 + KH / 2, KZ);                      // 箱體
  b.add(new THREE.BoxGeometry(KW + 0.02, 0.03, KD + 0.02), 0xb3b8bc, cg, KX, Y0 + KH + 0.015, KZ);  // 頂蓋
  const doorH = KH - 0.05;
  [[-0.49, SEAM - 0.003], [SEAM + 0.003, 0.49]].forEach(([u0, u1]) =>                                // 兩扇門板（比箱體凸出一點）
    b.add(new THREE.BoxGeometry(u1 - u0, doorH, 0.008), 0xd3d6d8, cg, ux((u0 + u1) / 2), Y0 + KH / 2, KF - 0.004));
  b.add(new THREE.BoxGeometry(0.006, doorH, 0.006), 0x7d858b, cg, ux(SEAM), Y0 + KH / 2, KF - 0.003);   // 門縫
  [SEAM - 0.06, SEAM + 0.065].forEach(u => {                                                        // 鍍鉻把手（門縫兩邊）
    b.add(new THREE.BoxGeometry(0.034, 0.17, 0.012), 0xd5d9dc, cg, ux(u), 0.78, FZ - 0.006);
    b.add(new THREE.BoxGeometry(0.018, 0.13, 0.006), 0x6b7177, cg, ux(u), 0.78, FZ - 0.013);
  });
  // 小牌子、貼紙、表頭的字：畫在小畫布上
  const plate = (draw, u, y, w, h, z = FZ - 0.001, px = 256) => {
    const c = document.createElement('canvas'); c.width = px; c.height = Math.round(px * h / w); const x = c.getContext('2d'); draw(x, c.width, c.height);
    const t = new THREE.CanvasTexture(c); t.anisotropy = 4;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, toneMapped: false })); m.rotation.y = Math.PI; m.position.set(ux(u), y, z); cg.add(m);
    return { c, x, t, m };
  };
  const word = (txt, bg, fg, size = 0.62) => (x, w, h) => { x.fillStyle = bg; x.fillRect(0, 0, w, h); x.fillStyle = fg; x.textAlign = 'center'; x.textBaseline = 'middle';
    const ls = txt.split('\n'); x.font = `bold ${Math.round(h * size / ls.length)}px "Microsoft JhengHei",sans-serif`; ls.forEach((s, i) => x.fillText(s, w / 2, h * (i + 0.5) / ls.length)); };
  // 觸控螢幕：黑框（mtl.js 把畫面貼在前面）
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.38, 0.02), new THREE.MeshStandardMaterial({ color: 0x1a1d21, roughness: 0.4 }));
  panel.position.set(ux(0.17), 1.58, FZ - 0.01); cg.add(panel);
  // 螢幕下面的燈和按鈕（燈：綠＝運轉、紅＝異常、橘＝電源；字是照片上看不清楚，照一般控制盤的用法標的）
  const lens = (r, d) => new THREE.CylinderGeometry(r, r, d, 24).rotateX(Math.PI / 2);
  const lamp = (u, y, color, on) => {
    b.add(lens(0.032, 0.012), 0x9aa1a7, cg, ux(u), y, FZ - 0.006);                                    // 外圈
    const m = new THREE.Mesh(lens(0.024, 0.02), new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.3), emissive: color, emissiveIntensity: on ? 1.4 : 0.08, roughness: 0.3 }));   // 底色暗、亮不亮看 emissive
    m.position.set(ux(u), y, FZ - 0.016); cg.add(m); return m.material;
  };
  const ROW1 = 1.2, ROW2 = 0.99, C1 = 0.0, C2 = 0.15, C3 = 0.3;
  plate(word('運轉指示', '#eef0f1', '#222'), C1, ROW1 + 0.055, 0.07, 0.022);
  plate(word('異常停止', '#eef0f1', '#222'), C2, ROW1 + 0.055, 0.07, 0.022);
  plate(word('電源', '#eef0f1', '#222'), C3, ROW1 + 0.055, 0.07, 0.022);
  const runLamp = lamp(C1, ROW1, 0x22e04a, true);
  b.add(new THREE.BoxGeometry(0.06, 0.06, 0.01), 0xb9bec2, cg, ux(C2), ROW1, FZ - 0.005);           // 紅色按鈕（方形底座）
  const alarmLamp = lamp(C2, ROW1, 0x8e1010, false);
  lamp(C3, ROW1, 0xff6a00, true).emissiveIntensity = 0.75;                                                                 // 電源燈：一直亮
  plate(word('異常復歸', '#eef0f1', '#222'), C1, ROW2 + 0.05, 0.07, 0.022);
  plate(word('警報停止', '#eef0f1', '#222'), C2, ROW2 + 0.05, 0.07, 0.022);
  [C1, C2].forEach(u => { b.add(lens(0.028, 0.012), 0x9aa1a7, cg, ux(u), ROW2, FZ - 0.006); b.add(lens(0.019, 0.022), 0x1f5fd6, cg, ux(u), ROW2, FZ - 0.017); });   // 藍色按鈕
  // EMO：紅色牌子、黃色護罩、紅色蘑菇頭
  plate(word('EMO\n緊急停止', '#d42a2a', '#fff', 0.78), C3, ROW1 - 0.1, 0.12, 0.045);
  b.add(new THREE.BoxGeometry(0.1, 0.17, 0.012), 0xf2c21b, cg, ux(C3), ROW2 - 0.03, FZ - 0.006);    // 護罩底板
  [-1, 1].forEach(k => b.add(new THREE.BoxGeometry(0.014, 0.17, 0.06), 0xf2c21b, cg, ux(C3 + k * 0.043), ROW2 - 0.03, FZ - 0.036));   // 護罩兩側
  // 蘑菇頭（可以按：人員視角點它＝按下並卡住，再點一次＝旋轉復歸；mtl.js 的 mtlEmo）
  const emoG = new THREE.Group(); cg.add(emoG);
  const emoBtn = new THREE.Mesh(lens(0.045, 0.045), mat(0xd42a2a, { roughness: 0.35 })); emoBtn.position.set(ux(C3), ROW2 - 0.03, FZ - 0.035); emoG.add(emoBtn);
  const emoTxt = plate(word('EMO', '#d42a2a', '#fff', 0.85), C3, ROW2 - 0.03, 0.07, 0.03, FZ - 0.0585, 128); emoG.add(emoTxt.m);
  // 左門：數字表頭（紅色七段顯示＋四顆藍色小按鍵），上面一張小標籤
  b.add(new THREE.BoxGeometry(0.15, 0.08, 0.03), 0x15171a, cg, ux(-0.37), 1.48, FZ - 0.015);
  plate(word('位置顯示器', '#eef0f1', '#222'), -0.37, 1.545, 0.08, 0.02);
  const meter = plate((x, w, h) => { x.fillStyle = '#120404'; x.fillRect(0, 0, w, h); }, -0.37, 1.492, 0.12, 0.035, FZ - 0.031);
  [-0.045, -0.015, 0.015, 0.045].forEach(du => b.add(new THREE.BoxGeometry(0.018, 0.012, 0.004), 0x2a62c9, cg, ux(-0.37 + du), 1.458, FZ - 0.032));
  // 警告貼紙（左門中間）
  plate((x, w, h) => {
    x.fillStyle = '#f4f4f2'; x.fillRect(0, 0, w, h); x.fillStyle = '#d42a2a'; x.fillRect(4, 4, w * 0.36, h * 0.16); x.fillRect(w * 0.62, 4, w * 0.36 - 4, h * 0.16);
    x.fillStyle = '#f2c21b'; x.strokeStyle = '#111'; x.lineWidth = 3; const cx = w / 2, cy = h * 0.58, r = h * 0.3;
    x.beginPath(); x.moveTo(cx, cy - r); x.lineTo(cx + r, cy + r * 0.75); x.lineTo(cx - r, cy + r * 0.75); x.closePath(); x.fill(); x.stroke();
    x.fillStyle = '#111'; x.font = `bold ${Math.round(r)}px sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('⚡', cx, cy + r * 0.2);
    x.fillStyle = '#777'; for (let i = 0; i < 4; i++) { x.fillRect(10, h * 0.32 + i * h * 0.14, w * 0.3, 4); x.fillRect(w * 0.66, h * 0.32 + i * h * 0.14, w * 0.3, 4); }
  }, -0.31, 0.95, 0.13, 0.065);
  const cab = { runLamp, alarmLamp, meter, meterText: '', emoG, emoHit: [emoBtn, emoTxt.m] };
  const kLabel = makeLabel(`${LI.name} 控制箱`, { scale: 0.55, w: 280, bg: 'rgba(51,65,85,.9)' }); kLabel.position.set(KX, 0.1 + KH + 0.35, KZ); cg.add(kLabel); labels.push(kLabel);
  scene.add(b.build(vcMat({ metalness: 0.35, roughness: 0.55 })));

  // 會動的部分：一小段軌道＋兩端吊板（跟著天車一起升降），四條齒形皮帶
  const carrier = new THREE.Group(); g.add(carrier);
  const L = 2 * LIFT_HALF + 0.04;
  // 斷面跟 track.js 直軌一樣（縫 ±0.174），但照現場：活動軌道上面是開的（沒有頂板），從上面直接看得到天車的走行機構
  [[new THREE.BoxGeometry(L, 0.452, 0.023), 0.076, 0.2985], [new THREE.BoxGeometry(L, 0.452, 0.023), 0.076, -0.2985],
   [new THREE.BoxGeometry(L, 0.03, 0.113), -0.135, 0.2305], [new THREE.BoxGeometry(L, 0.03, 0.113), -0.135, -0.2305]]
    .forEach(([geo, y, z]) => { const m = new THREE.Mesh(geo, railMat); m.position.set(0, y, z); m.castShadow = true; carrier.add(m); });
  const plateMat = mat(0xdcdad0, { metalness: 0.25, roughness: 0.5 }), aluMat = mat(ALU, { metalness: 0.5, roughness: 0.4 }), steel = mat(0xb8bec4, { metalness: 0.75, roughness: 0.3 });
  // 軌道頂部左右兩條鋁擠型邊框（沿整段），兩端各一根橫樑壓在軌道頂上；吊板直接鎖在這根橫樑上
  [0.29, -0.29].forEach(z => { const m = box(2 * LIFT_HALF, 0.07, 0.07, aluMat); m.position.set(0, 0.337, z); carrier.add(m); });
  const ENDY = 0.302 + 0.05;                                                        // 兩端橫樑中心（坐在軌道頂上，高 0.1）
  [PX - 0.02, -PX + 0.02].forEach(x => { const m = box(0.1, 0.1, PW + 0.02, aluMat); m.position.set(x, ENDY, 0); carrier.add(m); });
  const PY = ENDY + 0.05 + PH / 2;                                                  // 吊板中心高度（軌道中心為 0）：直接坐在兩端橫樑上
  const roller = new THREE.CylinderGeometry(0.034, 0.034, 0.03, 24).rotateZ(Math.PI / 2), hole = new THREE.CylinderGeometry(0.012, 0.012, 0.032, 12).rotateZ(Math.PI / 2);
  const holeMat = mat(0x2b2f36);
  [PX, -PX].forEach(x => {
    const s = Math.sign(x), p = box(0.03, PH, PW, plateMat); p.position.set(x, PY, 0); carrier.add(p);   // 吊板
    // 正面左右各三顆凸輪滾輪：外上、內中、外下（V 字），中間夾著垂直導軌
    [-1, 1].forEach(k => [[0.135, 0.07], [0.05, -0.015], [0.135, -0.07]].forEach(([dz, dy]) => {
      const r = new THREE.Mesh(roller, steel); r.position.set(x + s * 0.03, PY + dy, k * dz); r.castShadow = true; carrier.add(r);
      const h = new THREE.Mesh(hole, holeMat); h.position.set(x + s * 0.031, PY + dy, k * dz); carrier.add(h);
    }));
  });
  // 齒形皮帶：從吊板兩側往上到頂上的皮帶輪（長度每幀依吊板高度更新）；貼圖畫出齒
  const tc = document.createElement('canvas'); tc.width = 16; tc.height = 64; const tx = tc.getContext('2d');
  tx.fillStyle = '#efece3'; tx.fillRect(0, 0, 16, 64); tx.fillStyle = '#cfcabb'; for (let i = 0; i < 64; i += 8) tx.fillRect(0, i, 16, 3);
  const beltTex = new THREE.CanvasTexture(tc); beltTex.wrapS = beltTex.wrapT = THREE.RepeatWrapping;
  const beltMat = new THREE.MeshStandardMaterial({ map: beltTex, roughness: 0.6 });
  const beltGeo = new THREE.BoxGeometry(0.05, 1, 0.012);
  const chains = [];
  [PX, -PX].forEach(x => [BZ, -BZ].forEach(z => {                                  // 吊板左右最外側，往上接到皮帶輪外緣
    const m = new THREE.Mesh(beltGeo, beltMat.clone()); m.material.map = beltTex.clone(); m.material.map.needsUpdate = true;
    m.userData.x = x; m.userData.z = z; g.add(m); chains.push(m);
  }));
  // 頂上的旋轉警示燈：升降時閃
  const beaconMat = mat(0xf59e0b, { emissive: 0xf59e0b, emissiveIntensity: 0 });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.22, 24), beaconMat); beacon.position.set(-0.45, TOP + 0.62, 0); g.add(beacon);

  const label = makeLabel(`🔧 ${LI.name}・捲揚機`, { scale: 1.5, w: 400, bg: 'rgba(180,83,9,.92)' });
  label.position.set(f.x, TOP + 1.4, f.z); scene.add(label); labels.push(label);
  const status = makeLabel('空閒', { scale: 1.2, w: 320, bg: 'rgba(15,23,42,.85)', fg: '#67e8f9' });
  status.position.set(f.x, TOP + 0.85, f.z); scene.add(status); labels.push(status);
  return { g, carrier, chains, beaconMat, status, TOP, x: f.x, z: f.z, lastText: '', panel, cab };   // panel：MTL 觸控螢幕裝在這裡（mtl.js）
}
LIFTERS.forEach(L => L.vis = buildLifter(L));

function updateMaintVisuals(t) {
  for (const L of LIFTERS) {
    const LF = L.vis, y = liftY(L.rail);
    LF.carrier.position.y = y;
    const top = LF.TOP - 0.12, bot = y + 0.652;                        // 皮帶：頂上皮帶輪 → 吊板上緣（0.302＋0.1＋吊板高 0.25）
    for (const c of LF.chains) {
      const len = Math.max(0.01, top - bot); c.position.set(c.userData.x, (top + bot) / 2, c.userData.z); c.scale.y = len;
      c.material.map.repeat.set(1, len * 12); c.material.map.offset.y = -bot * 12;   // 齒的間距固定，皮帶動的時候齒跟著動
    }
    const v = L.busy, moving = L.mtl.mv && !mtlFrozen(L.mtl);   // 空台面手動升降也會閃
    LF.beaconMat.emissiveIntensity = moving ? (Math.sin(t * 10) > 0 ? 2 : 0.1) : (v && v.state === 'repair' ? 0.4 : 0);
    const txt = lifterText(L);
    if (txt !== LF.lastText) { LF.lastText = txt; LF.status.userData.draw(txt); }
  }
}
// 一台捲揚機現在在做什麼
function lifterText(L) {
  const v = L.busy;
  if (!v) return L.mtl && !mtlOnline(L.mtl) ? `空閒（MTL ${L.mtl.mode === 'manual' ? '手動模式' : '本地控制／停止'}）` : '空閒';
  const ground = L.rail >= 0.999;
  const s = { toMaint: '前往中', maintLower: '下降中', maintRaise: '上升中',
    repair: !ground ? '在台面上' : v.maintReq === 'call' ? '在地面（人員叫車）' : `維修中 ${fmtDur(v.timer)}` }[v.state] || '';
  return `${v.id} ${s}`;
}
function maintStatusText() {
  return LIFTERS.map(L => `${L.name}：${lifterText(L)}`).join('　') + (maintQueue.length ? `　排隊 ${maintQueue.length} 台` : '');
}
// 離天車沿軌道最近的空捲揚機（都在忙就回傳 null）
function nearestFreeLifter(v) {
  let best = null, bd = Infinity;
  for (const L of LIFTERS) if (!L.busy && mtlReady(L)) { const d = planRoute(v, L.seg, L.d).dist; if (d < bd) { bd = d; best = L; } }
  return best;
}
const distToLifter = v => Math.min(...LIFTERS.map(L => planRoute(v, L.seg, L.d).dist));

// ---------- 流程 ----------
function cancelPick(v) {
  const job = v.job;
  job.to.reserved = false; job.foup.job = null; jobs.splice(jobs.indexOf(job), 1);
  v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null;
  log(`✕ 取消 ${job.foup.id} 的取貨（${v.id} 要進維修區）`);
}
// 把天車排進維修區：why ＝ 'repair'（故障維修）或 'pm'（定期保養）
function requestMaint(v, why) {
  if (!v || v.maintReq || v.state === 'toMaint' || MAINT_STATES.includes(v.state)) return false;
  v.maintReq = why;
  if (v.state === 'toPick') cancelPick(v);                     // 還沒取到貨：任務取消，交給別台
  maintQueue.push(v);
  log(`🔧 ${v.id} 排入維修區（${why === 'pm' ? '定期保養' : '故障維修'}）${v.job ? '，先把手上的貨送完' : ''}`);
  return true;
}
// 切上線／下線：下線的車不再接新任務；手上的任務會做完，之後在線上慢慢巡航（不停在軌道上擋路）
function setOffline(v, off) {
  if (!v || !!v.offline === off) return;
  if (!off && !commOk(v)) { log(`${v.id} 通訊中斷，不能切 AutoRemote`); return; }
  v.offline = off;
  if (off) log(`⏸ ${v.id} 切 AutoLocal（本地，不接新派送）${v.job ? '（手上的任務做完後就不再接新任務）' : '，不再接新任務'}`);
  else {
    if (v.maintReq || v.state === 'toMaint' || MAINT_STATES.includes(v.state)) { v.offline = true; log(`${v.id} 還在保養流程中，不能切上線`); return; }
    log(`▶ ${v.id} 切 AutoRemote（遠端）；依派送資格接任務`);
  }
}
// 對單台下線的車下「保養」指令
function vehPm(v) {
  if (!v || !v.offline) { log('要先把天車切下線，才能下保養指令'); return false; }
  return requestMaint(v, 'pm');
}
// 異常說明卡上的「送維修區」
function sendToMaint(a) {
  const v = a.target;
  clearAlarm(a);
  requestMaint(v, 'repair');
}
// 定期保養：挑一台閒置、沒在排隊的車
function sendPm() {
  const cand = vehicles.filter(v => v.state === 'idle' && !v.fault && !v.maintReq && !v.job && !v.offline);
  const v = cand.sort((a, b) => distToLifter(a) - distToLifter(b))[0];
  if (!v) { log('目前沒有閒置的天車可以送保養'); return null; }
  requestMaint(v, 'pm');
  return v;
}
// 每 0.5 秒（dispatch）：有捲揚機空著，就叫排最前面、已經閒下來的車去離它最近的那台
function stepMaintQueue() {
  for (let i = maintQueue.length - 1; i >= 0; i--) if (!vehicles.includes(maintQueue[i])) maintQueue.splice(i, 1);
  for (const L of LIFTERS) if (L.busy && !vehicles.includes(L.busy)) { L.busy = null; L.rail = 0; }
  for (const v of maintQueue.slice()) {
    if (v.state !== 'idle' || v.fault || v.manual || v.job || !commOk(v)) continue;   // 通訊中斷的車收不到「去維修區」的指令
    const L = nearestFreeLifter(v);
    if (!L) break;                                               // 兩台都在忙
    if (!setTarget(v, L)) continue;
    maintQueue.splice(maintQueue.indexOf(v), 1);
    v.state = 'toMaint'; v.lifter = L; L.busy = v;
    log(`🔧 ${v.id} 前往${L.name}（${L.bay.name}）`);
  }
}
// 捲揚機台面上的天車：升降、維修倒數、送回軌道都由 MTL 控制（mtl.js 的 mtlTick），車只要跟著台面高度
function stepMaintVehicle(v, dt) {
  v.v = 0;
  if (v.lifter) v.lift = v.lifter.rail;
}

// ---------- 說明卡 ----------
let maintCardOpen = false;
function renderMaintCard() {
  const c = document.getElementById('alarmCard'), busy = LIFTERS.filter(L => L.busy);
  c.innerHTML = `<div class="hd"><span>🔧 車輛維修區・捲揚機（Lifter）</span><button id="acClose">✕</button></div>
    <div class="mut">${LIFTERS.map(L => `${L.name}（${L.bay.name}）：${lifterText(L)}`).join(' · ')} · 排隊 ${maintQueue.length} 台 · 已修好 ${maintDone} 台</div>
    <h4>這是什麼</h4><p>天車吊在天花板的軌道上，人員爬上去修既危險又不方便。所以會在一條專用的 Bay 設「車輛維修區」，
    軌道上有一段是活動的：天車開到這段軌道上停好，捲揚機就把<b>天車連同這段軌道</b>一起用齒形皮帶慢慢放到地面（兩端的吊板沿垂直導軌滑動），人員站在地上就能檢修。</p>
    <h4>流程</h4><ol><li>天車排進維修區（故障車、或是到了定期保養的時間）</li><li>手上有貨的先送完；還沒取到貨的任務取消，交給別台</li>
    <li>開到捲揚機上方停好 → 捲揚機下降（頂上黃燈閃）</li><li>地面維修／保養（倒數計時）</li><li>捲揚機上升，軌道接回去 → 天車重新上線</li></ol>
    <h4>要注意的地方</h4><ul class="impact"><li>全廠有 ${LIFTERS.length} 個維修區，每一台捲揚機一次只能修一台：軌道降下去時那段是斷的。排隊的車會被叫去離自己最近、空著的那一台</li>
    <li>排隊中的車照常在線上巡航，但不會派新任務，所以線上能用的車會變少</li>
    <li>升降中和車在地面時，黃黑警示範圍內禁止進入；實際作業要先上鎖掛牌（LOTO）</li></ul>
    <h4>MTL 觸控螢幕</h4><p>控制箱正面的螢幕可以操作：用「人員視角」走到控制箱前點螢幕（俯瞰時點螢幕會自動走過去）。自動模式＋運轉啟動時可以用「人員叫車操作」輸入車號 Car out／Car in；切手動模式可以自己操作 ALN、HID、STP(B) 和上下定位，這時系統不會派車到這台。</p>
    <p class="mut">實務上故障車常常要先切手動模式，由人員慢慢開到維修區。以上為通用做法，實際以各廠 SOP 為準。</p>
    <div class="btns">${LIFTERS.map(L => `<button data-mv="${L.no - 1}">看${L.name}</button><button data-mw="${L.no - 1}">🚶 ${L.name}控制箱</button>`).join('')}${busy.map(L => `<button data-mf="${L.no - 1}">跟隨 ${L.busy.id}</button>`).join('')}<button id="mcPm" class="ok">送一台去保養</button></div>`;
  c.style.display = 'block';
  document.getElementById('acClose').onclick = closeMaintCard;
  c.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => focusMaint(LIFTERS[+b.dataset.mv]));
  c.querySelectorAll('[data-mw]').forEach(b => b.onclick = () => { closeMaintCard(); mtlApproach(LIFTERS[+b.dataset.mw]); });   // 人員視角站到控制箱螢幕前（mtl.js）
  c.querySelectorAll('[data-mf]').forEach(b => b.onclick = () => { const v = LIFTERS[+b.dataset.mf].busy; if (v) setFollow(v); });
  document.getElementById('mcPm').onclick = () => { sendPm(); renderMaintCard(); };
}
function openMaintCard() { if (openAlarm) closeAlarmCard(); maintCardOpen = true; renderMaintCard(); }
function closeMaintCard() { maintCardOpen = false; document.getElementById('alarmCard').style.display = 'none'; }
function focusMaint(L = LIFTERS[0]) { const LF = L.vis; setFollow(null); if (walkOn) exitWalk(); orbitFly(new THREE.Vector3(LF.x + 9, 9, LF.z + 11), new THREE.Vector3(LF.x, 2.5, LF.z)); }
