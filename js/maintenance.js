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
  const KX = 0, KZ = 0, KW = 0.8, KH = 1.85, KD = 0.5, KF = KZ - KD / 2;   // KF＝正面的 z
  b.add(new THREE.BoxGeometry(KW, 0.1, KD - 0.04), 0x2b2f36, cg, KX, 0.05, KZ);                      // 底座
  b.add(new THREE.BoxGeometry(KW, KH, KD), 0xbfc6cc, cg, KX, 0.1 + KH / 2, KZ);                     // 箱體
  b.add(new THREE.BoxGeometry(KW + 0.04, 0.04, KD + 0.04), 0xa9b1b8, cg, KX, 0.1 + KH + 0.02, KZ);  // 頂蓋
  b.add(new THREE.BoxGeometry(0.008, KH - 0.12, 0.012), 0x8f989f, cg, KX, 0.1 + KH / 2, KF - 0.004); // 兩扇門中間的縫
  [-1, 1].forEach(k => b.add(new THREE.BoxGeometry(0.025, 0.14, 0.03), 0x3a4048, cg, KX + k * 0.06, 0.95, KF - 0.015));   // 門把
  b.add(new THREE.BoxGeometry(0.3, 0.2, 0.012), 0xdfe3e6, cg, KX - 0.2, 0.45, KF - 0.006);          // 下方散熱口
  for (let i = 0; i < 5; i++) b.add(new THREE.BoxGeometry(0.26, 0.012, 0.014), 0x8f989f, cg, KX - 0.2, 0.38 + i * 0.035, KF - 0.01);
  b.add(new THREE.BoxGeometry(0.36, 0.07, 0.012), 0xf3f4f6, cg, KX + 0.18, 1.82, KF - 0.006);       // 銘牌
  // 正面：操作螢幕、按鈕（綠＝上升、黃＝下降、白＝重置）、紅色急停（黃色底座）
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.24, 0.02), new THREE.MeshStandardMaterial({ color: 0x0b1a26, emissive: 0x1d6fa5, emissiveIntensity: 0.6 }));
  panel.position.set(KX - 0.16, 1.45, KF - 0.012); cg.add(panel);
  const btnGeo = new THREE.CylinderGeometry(0.028, 0.028, 0.03, 16).rotateX(Math.PI / 2);
  [[0x22c55e, 0.14, 1.52], [0xf59e0b, 0.24, 1.52], [0xe5e7eb, 0.14, 1.4], [0x3b82f6, 0.24, 1.4]].forEach(([c, dx, y]) => {
    const m = new THREE.Mesh(btnGeo, new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.35 })); m.position.set(KX + dx, y, KF - 0.016); cg.add(m);
  });
  b.add(new THREE.CylinderGeometry(0.06, 0.06, 0.012, 24).rotateX(Math.PI / 2), 0xfacc15, cg, KX + 0.19, 1.2, KF - 0.006);   // 急停底座
  const estop = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.05, 24).rotateX(Math.PI / 2), mat(0xdc2626, { roughness: 0.35 }));
  estop.position.set(KX + 0.19, 1.2, KF - 0.035); cg.add(estop);
  [-0.06, 0.06].forEach((dx, i) => {                                                               // 電源燈、運轉燈
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.02, 14).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: i ? 0x22c55e : 0xffffff, emissive: i ? 0x22c55e : 0xffffff, emissiveIntensity: 0.8 }));
    m.position.set(KX - 0.16 + dx, 1.65, KF - 0.01); cg.add(m);
  });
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
  return { g, carrier, chains, beaconMat, status, TOP, x: f.x, z: f.z, lastText: '' };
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
    const v = L.busy, moving = v && (v.state === 'maintLower' || v.state === 'maintRaise');
    LF.beaconMat.emissiveIntensity = moving ? (Math.sin(t * 10) > 0 ? 2 : 0.1) : (v && v.state === 'repair' ? 0.4 : 0);
    const txt = lifterText(L);
    if (txt !== LF.lastText) { LF.lastText = txt; LF.status.userData.draw(txt); }
  }
}
// 一台捲揚機現在在做什麼
function lifterText(L) {
  const v = L.busy;
  if (!v) return '空閒';
  const s = { toMaint: '前往中', maintLower: '下降中', repair: `維修中 ${fmtDur(v.timer)}`, maintRaise: '上升中' }[v.state] || '';
  return `${v.id} ${s}`;
}
function maintStatusText() {
  return LIFTERS.map(L => `${L.name}：${lifterText(L)}`).join('　') + (maintQueue.length ? `　排隊 ${maintQueue.length} 台` : '');
}
// 離天車沿軌道最近的空捲揚機（都在忙就回傳 null）
function nearestFreeLifter(v) {
  let best = null, bd = Infinity;
  for (const L of LIFTERS) if (!L.busy) { const d = planRoute(v, L.seg, L.d).dist; if (d < bd) { bd = d; best = L; } }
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
  v.offline = off;
  if (off) log(`⏸ ${v.id} 切下線${v.job ? '（手上的任務做完後就不再接新任務）' : '，不再接新任務'}`);
  else {
    if (v.maintReq || v.state === 'toMaint' || MAINT_STATES.includes(v.state)) { v.offline = true; log(`${v.id} 還在保養流程中，不能切上線`); return; }
    log(`▶ ${v.id} 切上線，開始接任務`);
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
// 捲揚機上的天車：下降 → 地面維修 → 上升
function stepMaintVehicle(v, dt) {
  v.v = 0;
  switch (v.state) {
    case 'maintLower':
      v.lift = Math.min(1, (v.lift || 0) + dt / LIFT_TIME); v.lifter.rail = v.lift;
      if (v.lift >= 1) {
        v.state = 'repair';
        v.timer = (v.maintReq === 'pm' ? PM_TIME : REPAIR_TIME) * (0.75 + rndA() * 0.5);
        log(`🔧 ${v.id} 已降到地面，開始${v.maintReq === 'pm' ? '定期保養' : '維修'}`);
      }
      break;
    case 'repair':
      v.timer -= dt;
      if (v.timer <= 0) { v.timer = 0; v.state = 'maintRaise'; log(`🔧 ${v.id} ${v.maintReq === 'pm' ? '保養' : '維修'}完成，捲揚機上升`); }
      break;
    case 'maintRaise':
      v.lift = Math.max(0, v.lift - dt / LIFT_TIME); v.lifter.rail = v.lift;
      if (v.lift <= 0) {
        v.lift = 0; v.lifter.rail = 0; v.lifter.busy = null; v.lifter = null; maintDone++;
        v.state = 'idle'; v.maintReq = null; v.route = []; v.target = null; v.pushed = false;
        if (v.offline) log(`✔ ${v.id} 回到軌道，保養完成；仍是下線狀態，確認沒問題後請切上線`);
        else log(`✔ ${v.id} 回到軌道，重新上線`);
      }
      break;
  }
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
    <p class="mut">實務上故障車常常要先切手動模式，由人員慢慢開到維修區。以上為通用做法，實際以各廠 SOP 為準。</p>
    <div class="btns">${LIFTERS.map(L => `<button data-mv="${L.no - 1}">看${L.name}</button>`).join('')}${busy.map(L => `<button data-mf="${L.no - 1}">跟隨 ${L.busy.id}</button>`).join('')}<button id="mcPm" class="ok">送一台去保養</button></div>`;
  c.style.display = 'block';
  document.getElementById('acClose').onclick = closeMaintCard;
  c.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => focusMaint(LIFTERS[+b.dataset.mv]));
  c.querySelectorAll('[data-mf]').forEach(b => b.onclick = () => { const v = LIFTERS[+b.dataset.mf].busy; if (v) setFollow(v); });
  document.getElementById('mcPm').onclick = () => { sendPm(); renderMaintCard(); };
}
function openMaintCard() { if (openAlarm) closeAlarmCard(); maintCardOpen = true; renderMaintCard(); }
function closeMaintCard() { maintCardOpen = false; document.getElementById('alarmCard').style.display = 'none'; }
function focusMaint(L = LIFTERS[0]) { const LF = L.vis; setFollow(null); controls.target.set(LF.x, 2.5, LF.z); camera.position.set(LF.x + 9, 9, LF.z + 11); }
