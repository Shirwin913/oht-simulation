// lifter_station.js — 把 lifter.html 那座跨樓層 Lifter 放進主場景（A→C 連接線西側的迴轉支線上，軌道在 network.js 的 linkWithSpur）
//   外觀和機構動作直接用 js/lifter3d.js（嵌入模式：畫進 LIFTER_EMBED.root，不建自己的畫布），這裡負責：
//   ・擺位置：lifter3d 的尺寸是配合縮小 K 倍的天車／FOUP 畫的，放大 1/K 倍才跟主模擬一樣大；
//     6F 的天車軌道（區域 x 方向、z = PZ）對準迴轉支線往北那段直線，行進方向跟 lifter.html 一樣；主模擬的地板＝6F 樓板
//   ・兩個 Port 接進主模擬：6F 的 C1（天車放貨 → 送上 8F）、6F 的 B1（8F 送下來的貨 → 天車取走），取放都要 E84 交握
//   ・叫貨：每隔一段時間從儲格叫一個 FOUP 送上樓；也每隔一段時間從 8F 送一個 FOUP 下來（之後跟 NTB 投貨一樣派車）
//   載入順序：lifter_station.js（設定 LIFTER_EMBED）→ lifter3d.js（建模型）→ factory.js 呼叫 makeLifterStation()
const LIFTER_K = 0.56;                                   // 跟 js/lifter_models.js 的 K 一樣（lifter.html 的天車、FOUP 縮小倍數）
// 只畫 6F（主模擬這一層）；8F 是送去／送來的樓層（不畫）。井道畫到主場景天花板（STB 吊桿頂 10.5 m），上面切掉：車廂看起來是穿過天花板到上層
const LIFTER_CEIL = 10.5;
window.LIFTER_EMBED = { root: new THREE.Group(), floor: 6, upper: 8, K: LIFTER_K, railY: H, ceilY: LIFTER_CEIL, canvas: renderer.domElement, camera };
const lifters = [];
const LFT = { z0: 2, outEvery: 80, inEvery: 95, auto: true, jam: false, upEvery: 60 };   // z0：井道中心的世界 z；平均每隔幾秒叫貨上樓／送貨下來；auto：自動叫貨（「系統功能」可關）；jam：塞車情境，上層每 upEvery 秒才接走一個
const lftHide = new THREE.Matrix4(); lftHide.elements.fill(0);   // elements[15]=0：FOUP 不畫（foup.js 當成隱藏）

function makeLifterStation() {
  const E = window.LIFTER_EMBED, api = E.api;
  if (!api) return;                                       // lifter3d.js 沒載入
  if (!lifterSpur) return;                                // 沒有迴轉支線（network.js）
  const seg = lifterSpur.seg, S = 1 / LIFTER_K, G = api.geo, X0 = lifterSpur.x;
  // 區域 → 世界：轉 90°（區域 x → 世界 -z、區域 z → 世界 +x），放大 S 倍；區域 z = PZ 落在支線往北那段直線上，
  //   高度讓 6F 的天車軌道（RAIL_Y）對準主場景的軌道（H）：輸送帶頂面離軌道的距離跟 lifter.html 一樣，天車才不會掃到平台上的 FOUP
  //   （6F 樓板因此在主場景地板下面一點點，看不到）
  const root = E.root, oy = H - S * (G.base(G.F0) + G.RAIL_Y);
  root.scale.setScalar(S); root.rotation.y = Math.PI / 2;
  root.position.set(X0 - S * G.PZ, oy, LFT.z0);
  scene.add(root); root.updateMatrixWorld(true);
  root.traverse(o => { if (o.isMesh) o.receiveShadow = true; });
  // 天花板裁切面：Lifter 的材質都只畫天花板以下（車廂、鏈條、井道上半截穿過天花板的部分會被切掉）
  const clip = [new THREE.Plane(new THREE.Vector3(0, -1, 0), LIFTER_CEIL)];
  renderer.localClippingEnabled = true;
  root.traverse(o => { if (o.material) [].concat(o.material).forEach(m => { m.clippingPlanes = clip; }); });
  // 井口：主場景地板在井道範圍挖空（模板測試：井口四邊形先在模板寫 1，地板只畫模板不是 1 的地方），看下去是井坑
  const hw = S * (G.SH + 0.15), holeM = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false,
    stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
  const hole = new THREE.Mesh(new THREE.PlaneGeometry(2 * hw, 2 * hw), holeM);
  hole.rotation.x = -Math.PI / 2; hole.position.set(root.position.x, 0.003, LFT.z0); hole.renderOrder = -100; scene.add(hole);
  Object.assign(floor.material, { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp });
  floor.material.needsUpdate = true;
  lifterSetSolid(lifterSolid);
  const owner = { type: 'lifter', name: 'LFT01', ports: [], x: X0 - S * G.PZ, z: LFT.z0, seg };
  const top = H - S * (G.RAIL_Y - G.CV_TOP), rot = Math.PI / 2 + G.FOUP_R;
  const dAt = z => { let best = 0, e0 = Infinity; for (let d = 0; d <= seg.len; d += 0.01) { const e = Math.hypot(seg.at(d)[0] - X0, seg.at(d)[1] - z); if (e < e0) { e0 = e; best = d; } } return best; };
  const mk = (lx, name, dir) => {
    const z = LFT.z0 - S * lx;
    const p = addPort(seg, dAt(z), 0, top, owner, `${owner.name}-${name}`, -1, portLeds.add(scene, X0 + 0.62, top - 0.28, z));   // 狀態燈條：輸送帶外側
    p.rot = rot; p.lifterDir = dir; p.moduleId = name; return p;
  };
  const out = mk(G.TC_X, 'C1', 'out'), inn = mk(G.TA_X, 'B1', 'in');
  const lb = makeLabel(`${owner.name} 跨樓層 Lifter（6F ⇄ 8F）`, { scale: 1.2 }); lb.position.set(X0 - S * G.PZ, LIFTER_CEIL + 1.0, LFT.z0); scene.add(lb); labels.push(lb);
  Object.assign(window.LIFTER, { approach: lifterApproach, tether: lifterTether, viewRight: lifterViewRight, active: () => walkOn, onFoot: () => walkOn && camera.position.y < 3, tooFar: () => !!WALK.tether && Math.hypot(camera.position.x - WALK.tether.x, camera.position.z - WALK.tether.z) > LFT_CABLE,                // 操作箱面板（lifter_hmi.js）：怎麼走到操作箱前、什麼時候要收起來
    note: () => paused ? '模擬暫停中：機構不會動，按上方「暫停」鈕繼續' : '' });
  lifters.push({ owner, api, root, out, in: inn, f: null, mode: null, outT: 25, inT: 45, jamT: 0, upT: 0, sent: 0, recv: 0 });
}

// 井道外板：預設實心（實際設備不是透明的），「設定」裡可以切成透明網板看裡面的車廂
let lifterSolid = true;
try { lifterSolid = localStorage.getItem('ohtLifterSee') !== '1'; } catch (er) {}
function lifterSetSolid(on) {
  lifterSolid = on;
  const api = window.LIFTER_EMBED && window.LIFTER_EMBED.api; if (api) api.shaftSolid(on);
}
// 遠近顯示：鏡頭離 Lifter 遠的時候，名牌、皮帶接頭、Port 框線、半透明網板都不畫（看不到細節，省繪製次數）
let lifterLodT = 0;
function lifterLod(dt) {
  lifterLodT += dt; if (lifterLodT < 0.3) return; lifterLodT = 0;
  for (const L of lifters) {
    if (!L.fine) { L.fine = []; L.root.traverse(o => { if (o.isSprite || o.isLine || o.isInstancedMesh || (o.isMesh && o.material.transparent && !o.material.userData.shaft)) L.fine.push(o); }); }   // 井道外板不算（實心時遠看也要在）
    const near = camera.position.distanceTo(_lv.set(L.owner.x, Math.min(camera.position.y, 20), L.owner.z)) < 65;
    if (near !== L.near) { L.near = near; L.fine.forEach(o => { o.visible = near; }); }
  }
}
// 主模擬的 FOUP 跟著 Lifter 裡的位置走
const _lv = new THREE.Vector3(), _lm = new THREE.Matrix4(), _lq = new THREE.Quaternion(), _le = new THREE.Euler(), _ls = new THREE.Vector3(1, 1, 1);
function lifterSyncFoup(L) {
  for (const t of L.api.queue()) lifterPlace(L, t.key, _lv.set(t.x, L.api.queueY, t.z), t.r);     // 輸送帶上排隊的
  const at = L.api.foup(); if (!at || !L.f) return;
  if (at.hidden) { if (!L.fHidden) { L.fHidden = true; L.f.lodFar = true; setFoupMatrix(L.f, lftHide); nearSlot(L.f, false); } return; }   // 在車廂裡、車廂在天花板上面
  L.fHidden = false;
  lifterPlace(L, L.f, _lv.copy(at.p), at.r);
}
function lifterPlace(L, f, p, r) {                                        // p：Lifter 區域座標
  p.applyMatrix4(L.root.matrixWorld); f.rot = Math.PI / 2 + r;
  _lm.compose(p, _lq.setFromEuler(_le.set(0, f.rot, 0)), _ls);
  setFoupMatrix(f, _lm);
}
// FOUP 離開這層（上層的天車取走）：從畫面上拿掉，位置還給 FOUP 池
function lifterRemoveFoup(f) {
  f.lodFar = true; setFoupMatrix(f, lftHide); nearSlot(f, false);
  FB.foups.delete(f.idx); FB.free.push(f.idx);
  f.state = 'gone'; f.port = null; f.job = null;
}
// 8F 要送下來的新 FOUP（還不屬於任何 Port）
function lifterNewFoup() {
  if (!FB.free.length && FB.used >= FOUP_MAX) return null;
  const idx = FB.free.length ? FB.free.pop() : FB.used++;
  const f = { empty: false, id: 'LOT' + String(++foupSeq).padStart(4, '0'), idx, state: 'lifterCv', timer: 0, job: null, port: null, carrier: null, rot: 0, localRot: 0 };
  const r = rndD(); f.pri = r < 0.03 ? 2 : r < 0.15 ? 1 : 0;
  setFoupTag(f); return f;
}
// 天車把 FOUP 放到 C1（simulation.js／hmi.js 放貨完成時呼叫）
function lifterReceived(port, f) {
  f.state = 'lifterOut'; delete f.outputKind; f.storageWaitingSince = null;
  log(`🛗 ${f.id} 放上 ${port.name}，等 Lifter 送上 8F`);
}
// C1 還不能放貨：上面有貨，或上一個還沒完全離開 C1 那一節（天車停在上面等，simulation.js）
const lifterPortBusy = p => p.lifterDir === 'out' && lifters.length > 0 && (!!p.foup || !lifters[0].api.portClear());
// 6F 平台 9 個位置（C1、TRC、TR1、TRB、B1-1、A1、TRA、LD、B1）現在放了幾個
const lifterOnDeck = L => L.api.queue().length + (L.out.foup ? 1 : 0) + (L.in.foup ? 1 : 0) + (L.f && L.api.state().foup === 'cv' ? 1 : 0);
const lifterComing = p => jobs.filter(j => j.to === p && j.foup.job === j).length;   // 正要送來這個 Port、還沒放下的有幾個
// 塞車情境：同時派好幾台天車把貨送來；平台滿了以後還會多兩台吊著貨在支線上等
function lifterJam(L, dt) {
  if (!L.in.foup) L.inT = 0;                                              // B1 空著：先放一個下來（之後沒有車來取，一直佔著）
  L.jamT -= dt; if (L.jamT > 0) return; L.jamT = 4;
  const free = 7 - L.api.queue().length - (L.out.foup ? 1 : 0), coming = lifterComing(L.out);
  if (coming < Math.min(4, free + 2)) lifterRequestOut(L, true);
}
function lifterSetJam(on) {
  LFT.jam = on; const L = lifters[0]; if (!L) return;
  L.jamT = 0; L.upT = 0;
  if (!on) { L.outT = LFT.outEvery; L.inT = LFT.inEvery; }
  log(on ? '🛗 Lifter 塞車情境：開（搬送指令大量湧入，上層來不及接貨）' : '🛗 Lifter 塞車情境：關，開始消化平台上的貨');
}
// 叫一個儲格裡的 FOUP 送上樓：從離 C1 最近的幾格裡挑一個，派天車送過來
function lifterRequestOut(L, many) {                                       // many：塞車情境，C1 有貨也照樣派
  const p = L.out;
  if (L.owner.down) return 'Lifter 停機中';
  if (!many && (p.foup || p.reserved || p.e84 || jobs.some(j => j.to === p))) return `${p.name} 已經有貨或天車正在送貨過來`;
  if (!usable(p)) return `${p.name} 目前不能用`;
  const cand = ports.filter(q => q.owner.type === 'stb' && q.foup && !q.foup.empty && !q.foup.job && !q.foup.unreported && !q.reserved
    && (q.foup.state === 'buffered' || q.foup.state === 'ready') && usable(q)).map(q => [routeDist(q, p), q]).filter(x => x[0] < Infinity).sort((a, b) => a[0] - b[0]).slice(0, 8);
  if (!cand.length) return '附近儲格沒有可以送的 FOUP';
  const from = cand[Math.floor(rndD() * cand.length)][1], f = from.foup;
  p.reserved = true; f.state = 'ready';
  const job = { id: ++jobSeq, from, to: p, foup: f, created: simTime, vehicle: null, pri: f.pri || 0 };
  f.job = job; jobs.push(job);
  log(`🛗 ${f.id} 要送上 8F：${from.name} → ${p.name}`);
  return `已派車：${f.id} 從 ${from.name} 送到 ${p.name}，放上後送上 8F`;
}
function lifterTick(dt) {
  for (const L of lifters) {
    const P1 = L.out, P2 = L.in;
    if (!L.owner.down) {
      const rdy = L.api.ready();                                                      // 操作箱按了 STOP、切手動或異常中：不開始新的一趟
      if (LFT.jam) { if (rdy) lifterJam(L, dt); }
      else if (LFT.auto) {
        L.outT -= dt; L.inT -= dt;
        if (L.outT <= 0) { L.outT = LFT.outEvery * (0.6 + 0.8 * rndD()); lifterRequestOut(L); }
      }
      if (L.forceIn) { L.inT = 0; }
      if (P2.foup && P2.foup.state === 'lifterWait' && !LFT.jam) P2.foup.state = 'ready';           // 塞車解除：B1 的貨可以派車了
      P1.reserved = lifterComing(P1) > 0;                                         // 好幾台車要送 C1 時，前一台放完還是保持預約
      L.upT -= dt; L.api.upHold(LFT.jam && L.upT > 0);
      const wantIn = L.inT <= 0 && !P2.foup && !P2.reserved && !P2.e84;
      L.api.gate(wantIn);
      if (rdy && P1.foup && P1.foup.state === 'lifterOut' && !P1.e84 && L.api.portClear()) {       // C1 上有貨、天車已離開：交給輸送帶，往前排隊
        const f = P1.foup; P1.foup = null; f.port = null; f.state = 'lifterCv'; L.api.feed(f);
      }
      if (rdy && !L.mode && L.api.head()) {                                                         // 排到 Lifter 門口：送上 8F
        L.f = L.api.head(); L.mode = 'out';
        L.api.start('out', fl => {                                                    // 車廂升進天花板：送上 8F 了（操作箱手動操作可能送到別的樓層）
          log(`🛗 ${L.f.id} 已送到 ${fl}F，離開本層`);
          lifterRemoveFoup(L.f); L.f = null; L.mode = null; L.api.clear(); L.sent++; L.upT = LFT.upEvery;
        });
      } else if (rdy && !L.mode && wantIn && L.api.runClear()) {   // 從 8F 送一個下來
        const f = lifterNewFoup();
        L.inT = LFT.inEvery * (0.6 + 0.8 * rndD()); L.forceIn = false;
        if (f) {
          L.f = f; L.mode = 'in'; P2.reserved = true;
          log(`🛗 8F 的 ${f.id} 要送下來到 ${P2.name}`);
          L.api.start('in', fl => {
            const g = L.f; L.f = null; L.mode = null; L.api.clear();
            if (fl !== L.api.geo.F0) { P2.reserved = false; log(`🛗 ${g.id} 改送到 ${fl}F，沒有下來`); lifterRemoveFoup(g); return; }   // 操作箱手動操作把它放到別的樓層
            placeFoupAt(g, P2); P2.foup = g; g.port = P2; g.state = LFT.jam ? 'lifterWait' : 'ready'; g.job = null; P2.reserved = false; L.recv++;
            log(`🛗 ${g.id} 到 ${P2.name}，${LFT.jam ? '沒有天車來取（塞車中）' : '等派車'}`);
          });
        }
      }
      L.api.tick(dt);
    }
    // C1／B1 上的主模擬天車在交握：亮 Lifter 那一節的 E84 光通訊器
    L.api.pio(P1.e84 ? 'C' : P2.e84 ? 'B' : '');
    lifterSyncFoup(L);
  }
}

// ================== 操作箱（人員視角操作，面板在 js/lifter_hmi.js） ==================
// 每張畫面一次：面板的按鈕、手動操作；dt＝模擬走了幾秒、rt＝實際過了幾秒
function lifterFrame(dt, rt) { for (const L of lifters) { L.api.frame(dt, rt); lifterSyncFoup(L); } }
// 用人員視角站到操作箱正前方（跟維修區 MTL 螢幕的 mtlApproach 一樣，從目前的鏡頭慢慢移過去）
const LFT_STAND = 0.75;                                          // 站的位置離操作箱螢幕幾公尺
function lifterApproach() {
  const L = lifters[0], o = window.LIFTER.opScreen(L.api.geo.F0);
  const c = new THREE.Vector3(o.x, o.y, o.z).applyMatrix4(L.root.matrixWorld), n = new THREE.Vector3(1, 0, 0).transformDirection(L.root.matrixWorld);   // 螢幕中心、朝向（世界座標）
  const dir = camera.getWorldDirection(new THREE.Vector3()), p0 = camera.position.clone();
  const yaw0 = Math.atan2(-dir.x, -dir.z), pitch0 = Math.asin(Math.max(-1, Math.min(1, dir.y)));
  if (!walkOn) enterWalk();
  walkFly(p0, yaw0, pitch0, new THREE.Vector3(c.x + n.x * LFT_STAND, WALK.eye, c.z + n.z * LFT_STAND), Math.atan2(n.x, n.z), Math.atan2(c.y - WALK.eye, LFT_STAND));
}

// 畫面沒被右側面板蓋住的部分佔幾成寬（手持操作箱擺在這個範圍裡）
function lifterViewRight() {
  const r = renderer.domElement.getBoundingClientRect(), p = document.getElementById('panel'), b = p && p.getBoundingClientRect();
  return b && b.width && b.left > r.left + r.width * 0.4 ? Math.min(1, (b.left - r.left) / r.width) : 1;
}
// 手持操作箱時：電纜接在掛架下面的接線盒，人最多走到離它 LFT_CABLE 公尺（walk.js 的 walkStep 會擋）
const LFT_CABLE = 5;
function lifterTether(on) {
  const L = lifters[0], o = window.LIFTER.opScreen(L.api.geo.F0), c = new THREE.Vector3(o.x, o.y, o.z).applyMatrix4(L.root.matrixWorld);
  WALK.tether = on ? { x: c.x, z: c.z, r: LFT_CABLE } : null;
}

// ================== 「系統功能」的 Lifter 卡片 ==================
function lifterMsg(t) { const el = document.getElementById('lftMessage'); if (el) el.textContent = t || ''; }
function lifterPortText(p) {
  const f = p.foup;
  if (f) return `${f.id}${f.state === 'lifterOut' ? (p.e84 ? ' · 天車放貨中' : ' · 等 Lifter 送上 8F') : f.state === 'lifterWait' ? ' · 沒有天車來取（塞車中）' : f.job ? ' · 天車來取中' : ' · 等派車取走'}`;
  if (p.e84) return 'E84 交握中';
  if (p.reserved || jobs.some(j => j.to === p)) return '天車送貨過來中／已預約';
  return '空閒';
}
function updateLifterUI() {
  const el = document.getElementById('lftInfo'), L = lifters[0]; if (!el || !L) return;
  const st = L.api.state(), F0 = L.api.geo.F0, up = st.cage > F0 + 0.98;
  const cage = Math.abs(st.cage - F0) < 0.02 ? `停在 ${F0}F${st.door > 0.98 ? '（樓層門開）' : st.door > 0.02 ? '（樓層門開關中）' : ''}`
    : up ? `在 ${Math.round(st.cage)}F（上層）` : `移動中（約 ${st.cage.toFixed(1)}F）`;
  const P = window.LIFTER, pi = P && P.info ? P.info() : null, md = L.api.mode();
  const held = pi && pi.err ? `<b style="color:#f87171">異常 ${pi.err}</b>` : md === 'manual' || pi && pi.mode === 'manual' ? '<b style="color:#fbbf24">操作箱手動操作中（自動搬送暫停）</b>' : md === 'stop' ? '<b style="color:#fbbf24">操作箱已按 STOP（自動搬送暫停）</b>' : '';
  const act = held ? held + (L.f ? `，${L.f.id} 還在 Lifter 裡` : '') : L.owner.down ? '停機中' : L.mode === 'out' ? `把 ${L.f ? L.f.id : 'FOUP'} 送上 8F` : L.mode === 'in' ? `把 ${L.f ? L.f.id : 'FOUP'} 從 8F 送下來` : '待命';
  const n = lifterOnDeck(L), wait = vehicles.filter(v => v.state === 'e84' && v.op === 'drop' && v.job && v.job.to === L.out && lifterPortBusy(L.out)).length;
  // 每列固定一個項目；整塊高度固定，字變多就在裡面捲動（css 的 .live）
  const kv = (k, v) => `<div class="kv"><b>${k}</b><span>${v}</span></div>`;
  el.innerHTML = kv('狀態', act) + kv('車廂', cage)
    + kv('C1 送上樓', lifterPortText(L.out)) + kv('B1 下來', lifterPortText(L.in))
    + kv('6F 平台', (n >= 9 ? '<b style="color:#f87171">滿了 9／9</b>' : `${n}／9 個位置有貨`) + (wait ? ' · 天車吊著貨在等' : ''))
    + kv('累計', `送上 ${L.sent} 個／下來 ${L.recv} 個`)
    + kv('下次自動', LFT.jam ? '塞車情境中' : LFT.auto ? `送上 ${Math.max(0, L.outT).toFixed(0)} 秒後、下來 ${Math.max(0, L.inT).toFixed(0)} 秒後` : '自動叫貨已關閉');
}
{
  const $l = id => document.getElementById(id);
  $l('lftView').onclick = () => { const L = lifters[0]; if (!L) return; setFollow(null); if (walkOn) exitWalk(); orbitFly(new THREE.Vector3(L.owner.x + 16, 13, L.owner.z - 18), new THREE.Vector3(L.owner.x - 2, 5, L.owner.z - 4)); };
  $l('lftBox').onclick = () => { const P = window.LIFTER; if (P && P.openBox && lifters.length) P.openBox(6); else lifterMsg('操作箱面板沒有載入（需要網路載入 CSS3DRenderer）'); };
  $l('lftTake').onclick = () => { const P = window.LIFTER; if (P && P.takeBox && lifters.length) { if (!P.held) P.takeBox(); } else lifterMsg('操作箱面板沒有載入（需要網路載入 CSS3DRenderer）'); };
  $l('lftDetail').onclick = () => window.open('lifter.html', '_blank');
  $l('lftOut').onclick = () => { const L = lifters[0]; if (L) lifterMsg(lifterRequestOut(L)); };
  $l('lftIn').onclick = () => {
    const L = lifters[0]; if (!L) return;
    if (L.owner.down) return lifterMsg('Lifter 停機中');
    if (!L.api.ready()) { L.forceIn = true; return lifterMsg('Lifter 不在自動運轉中：到操作箱切回 AUTO MODE 按 START 後就會送下來'); }
    if (L.in.foup || L.in.reserved) return lifterMsg(`${L.in.name} 上還有貨，${LFT.jam ? '塞車情境中不會有車來取，先把塞車關掉' : '等天車取走再送下來'}`);
    L.forceIn = true; lifterMsg(L.mode ? '排隊中：目前這一趟做完就從 8F 送一個下來' : '8F 送一個 FOUP 下來中');
  };
  $l('lftJam').onchange = e => { lifterSetJam(e.target.checked); lifterMsg(LFT.jam ? '塞車開始：大約幾分鐘（模擬時間）平台會塞滿，可以把速度調快' : '塞車解除：平台上的貨會慢慢消化完'); };
  $l('lftUpEvery').oninput = e => { LFT.upEvery = +e.target.value; $l('lftUpEveryVal').textContent = LFT.upEvery + ' 秒'; const L = lifters[0]; if (L) L.upT = Math.min(L.upT, LFT.upEvery); };
  $l('lftAuto').onchange = e => { LFT.auto = e.target.checked; log(LFT.auto ? '🛗 Lifter 自動叫貨：開' : '🛗 Lifter 自動叫貨：關'); };
  [['lftOutEvery', 'outEvery'], ['lftInEvery', 'inEvery']].forEach(([id, k]) => {
    $l(id).oninput = e => {
      LFT[k] = +e.target.value; $l(id + 'Val').textContent = LFT[k] + ' 秒';
      const L = lifters[0]; if (L) { const t = k === 'outEvery' ? 'outT' : 'inT'; L[t] = Math.min(L[t], LFT[k]); }   // 間隔調短：馬上生效
    };
  });
}
