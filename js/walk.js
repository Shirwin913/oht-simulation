// walk.js — 人員視角：站在地上、眼睛高度 1.65 m，用鍵盤走路、滑鼠拖曳轉頭，看天車在頭上跑
//   W/A/S/D 或方向鍵：前後左右走；Shift：快走；按住滑鼠左鍵拖曳：轉頭／抬頭；滾輪：往前／往後一步；Esc：回到俯瞰
let walkOn = false;
const WALK = { eye: 1.65, yaw: 0, pitch: 0, keys: new Set(), drag: null, saved: null, obstacles: null };

// 機台、NTB 的佔地（照它們在軌道上的方向擺的長方形），走路時不能穿過去
function walkObstacles() {
  const list = [];
  const box = (seg, dc, along, n0, n1) => { const f = frameAt(seg, dc); list.push({ x: f.x, z: f.z, tx: f.tx, tz: f.tz, nx: f.nx, nz: f.nz, along, n0, n1 }); };
  machines.forEach(m => { const dc = m.ports.reduce((a, p) => a + p.d, 0) / m.ports.length; box(m.seg, dc, MACH_W / 2 + 0.1, -(MACH_F + MACH_D + 0.1), 0.5); });
  ntbs.forEach(o => { const dc = o.ports.reduce((a, p) => a + p.d, 0) / o.ports.length; box(o.ports[0].seg, dc, 1.95 * NTB_SCALE, -3.95, 0.6 * NTB_SCALE); });   // 含左側操作面板（NTB 外觀放大 NTB_SCALE 倍）
  return list;
}
// 實體邊界：場景裡所有「人身高範圍（離地 0.12～1.9 m）」內的東西（機台、Load Port、光閘柱、NTB、鐵架、MTL、Lifter、控制箱、角錐、玻璃…）
//   都畫到一張 10 cm 一格的平面地圖上，有東西的格子就不能走進去。每次進人員視角重新畫一次（角錐這類臨時擺的東西也算得到）。
//   會動的東西（天車、FOUP）不算：天車在頭上的軌道，FOUP 都放在台面、儲格上或被吊著。
//   做法：每個三角形在面上均勻取點（點距 5 cm），落在身高範圍的點把那一格標成「有東西」；牆面、柱子、玻璃這種直立的面就會變成一條條擋住的線
const WALK_CELL = 0.1, WALK_Y0 = 0.12, WALK_Y1 = 1.9;
function walkGrid() {
  const t0 = performance.now(), C = WALK_CELL, x0 = -FLOOR_W / 2, z0 = FLOOR_Z - FLOOR_D / 2, W = Math.ceil(FLOOR_W / C), D = Math.ceil(FLOOR_D / C);
  const cells = new Uint8Array(W * D);
  const skip = new Set([walkCeil, window.LIFTER && LIFTER.handObj, ...vehicles.map(v => v.group), FB.far, ...FB.parts.map(p => p.im),
    waferDetail.mesh, waferDetail.inMesh, waferDetail.details, waferDetail.solidHi].filter(Boolean));
  const M = new THREE.Matrix4(), IM = new THREE.Matrix4(), bb = new THREE.Box3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const mark = () => { const i = Math.floor((p.x - x0) / C), j = Math.floor((p.z - z0) / C); if (i >= 0 && i < W && j >= 0 && j < D) cells[j * W + i] = 1; };
  const tri = () => {
    if (Math.max(a.y, b.y, c.y) < WALK_Y0 || Math.min(a.y, b.y, c.y) > WALK_Y1) return;
    const n = Math.min(400, Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (C * 0.5))));
    e1.subVectors(b, a); e2.subVectors(c, a);
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      p.copy(a).addScaledVector(e1, i / n).addScaledVector(e2, j / n);
      if (p.y >= WALK_Y0 && p.y <= WALK_Y1) mark();
    }
  };
  const mesh = (geo, m) => {
    if (!geo.boundingBox) geo.computeBoundingBox();
    bb.copy(geo.boundingBox).applyMatrix4(m); if (bb.isEmpty() || bb.max.y < WALK_Y0 || bb.min.y > WALK_Y1) return;   // 整個在腳下（地板）或頭上（軌道、STB）的直接跳過
    const pos = geo.attributes.position, idx = geo.index, n = idx ? idx.count : pos.count;
    for (let t = 0; t + 2 < n; t += 3) {
      const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
      a.fromBufferAttribute(pos, i0).applyMatrix4(m); b.fromBufferAttribute(pos, i1).applyMatrix4(m); c.fromBufferAttribute(pos, i2).applyMatrix4(m); tri();
    }
  };
  scene.updateMatrixWorld(true);
  const visit = o => {
    if (skip.has(o) || !o.visible) return;
    if (o.isMesh && o.geometry && o.geometry.attributes.position) {
      if (o.isInstancedMesh) for (let k = 0; k < o.count; k++) { o.getMatrixAt(k, IM); if (IM.elements[0] === 0 && IM.elements[5] === 0) continue; mesh(o.geometry, M.multiplyMatrices(o.matrixWorld, IM)); }
      else mesh(o.geometry, o.matrixWorld);
    }
    o.children.forEach(visit);
  };
  visit(scene);
  WALK.grid = { cells, W, D, x0, z0, ms: Math.round(performance.now() - t0) };
}
function walkGridHit(x, z, r) {
  const G = WALK.grid; if (!G) return false;
  const C = WALK_CELL, ci = Math.floor((x - G.x0) / C), cj = Math.floor((z - G.z0) / C), k = Math.ceil(r / C);
  for (let j = cj - k; j <= cj + k; j++) for (let i = ci - k; i <= ci + k; i++) {
    if (i < 0 || j < 0 || i >= G.W || j >= G.D || !G.cells[j * G.W + i]) continue;
    if (Math.hypot(G.x0 + (i + 0.5) * C - x, G.z0 + (j + 0.5) * C - z) < r + C * 0.5) return true;
  }
  return false;
}
function walkBlocked(x, z, r = 0.3) {
  if (Math.abs(x) > FLOOR_W / 2 - 0.5 || Math.abs(z - FLOOR_Z) > FLOOR_D / 2 - 0.5) return true;   // 地板邊緣
  if (walkGridHit(x, z, r)) return true;
  for (const o of WALK.obstacles) {
    const dx = x - o.x, dz = z - o.z, a = dx * o.tx + dz * o.tz, n = dx * o.nx + dz * o.nz;
    if (Math.abs(a) < o.along + r && n > o.n0 - r && n < o.n1 + r) return true;
  }
  return false;
}
function enterWalk() {
  if (walkOn) return;
  setFollow(null); orbitAnim = null;
  const cd = camera.getWorldDirection(new THREE.Vector3()), p0 = camera.position.clone();
  const yaw0 = Math.atan2(-cd.x, -cd.z), pitch0 = Math.asin(Math.max(-1, Math.min(1, cd.y)));   // 現在俯瞰鏡頭的朝向：從這裡慢慢飛到地上
  if (!WALK.obstacles) WALK.obstacles = walkObstacles();
  walkGrid();                                                             // 實體邊界每次進來都重新算（臨時擺的東西也算進去）
  WALK.saved = { cam: camera.position.clone(), target: controls.target.clone() };
  // 站在目前畫面中心點的地上，面向原本鏡頭看的方向；如果剛好在機台裡面，就往旁邊找空地
  const dir = new THREE.Vector3().subVectors(controls.target, camera.position); dir.y = 0;
  if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
  dir.normalize();
  let x = controls.target.x, z = controls.target.z;
  for (let r = 0; r < 15 && walkBlocked(x, z, 1.0); r += 0.5) for (let k = 0; k < 16; k++) { const a = k / 16 * Math.PI * 2, tx = controls.target.x + Math.cos(a) * r, tz = controls.target.z + Math.sin(a) * r; if (!walkBlocked(tx, tz, 1.0)) { x = tx; z = tz; break; } }   // 找一個四周至少 1 m 空的地方
  walkOn = true; controls.enabled = false; camera.rotation.order = 'YXZ';
  walkCeiling().visible = true; WALK.bg = scene.background; scene.background = new THREE.Color(0x3a424c);   // 從地上看：有天花板，不是黑色的天空
  walkFly(p0, yaw0, pitch0, new THREE.Vector3(x, WALK.eye, z), Math.atan2(-dir.x, -dir.z), 0.18);   // 稍微抬頭，一進來就看得到軌道
  document.getElementById('btnWalk').classList.add('on'); document.getElementById('btnWalk').textContent = '🦅 俯瞰視角';
  document.getElementById('hint').textContent = '人員視角：W/A/S/D 或方向鍵走路 · Shift 快走 · 按住滑鼠拖曳轉頭 · 滾輪往前後 · 點維修區控制箱、Lifter 操作箱的螢幕可以操作 · Esc 回到俯瞰';
  walkAim();
}
function exitWalk(instant) {
  if (!walkOn) return;
  walkOn = false; controls.enabled = true; WALK.keys.clear(); WALK.drag = null; WALK.anim = null;
  camera.rotation.order = 'XYZ';
  walkCeiling().visible = false; scene.background = WALK.bg;
  if (WALK.saved && instant) { camera.position.copy(WALK.saved.cam); controls.target.copy(WALK.saved.target); orbitAnim = null; }   // 接著要跟隨天車／重設視角：直接回去
  else if (WALK.saved) {                                                  // 慢慢飛回原本的俯瞰位置
    const dir = camera.getWorldDirection(new THREE.Vector3());
    controls.target.copy(camera.position).addScaledVector(dir, 8);
    orbitFly(WALK.saved.cam, WALK.saved.target);
  }
  controls.update();
  document.getElementById('btnWalk').classList.remove('on'); document.getElementById('btnWalk').textContent = '🚶 人員視角';
  document.getElementById('hint').textContent = '左鍵拖曳旋轉 · 右鍵平移 · 滾輪縮放 · 點擊天車跟隨';
}
// 天花板（只有人員視角才顯示，俯瞰時會擋住）：吊桿上端 10.5 m 的高度，白色 600 mm 天花板＋一排排燈具
//   A 區（有微影 LITHO 機台）做成黃光區：燈具是黃光、天花板偏黃，區內再打幾盞黃色的燈，地面、機台都會染上黃光
const YELLOW_ZONE = 'A';
let walkCeil = null;
function walkCeiling() {
  if (walkCeil) return walkCeil;
  const z = ZONES.find(q => q.name === YELLOW_ZONE);
  const yx0 = z.cx < 0 ? -FLOOR_W / 2 : 0, yz0 = z.zc < FLOOR_Z ? FLOOR_Z - FLOOR_D / 2 : FLOOR_Z;   // 黃光區：地板的那四分之一
  const inYellow = (x, zz) => x >= yx0 && x < yx0 + FLOOR_W / 2 && zz >= yz0 && zz < yz0 + FLOOR_D / 2;
  const tile = (bg, line) => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
    g.fillStyle = bg; g.fillRect(0, 0, 128, 128); g.strokeStyle = line; g.lineWidth = 3; g.strokeRect(0, 0, 128, 128);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; };
  walkCeil = new THREE.Group();
  const white = tile('#f4f6f8', '#d5dade'); white.repeat.set(FLOOR_W / 1.2, FLOOR_D / 1.2);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W, FLOOR_D), new THREE.MeshBasicMaterial({ map: white, side: THREE.DoubleSide }));   // 不受光照影響，看起來就是白色
  ceil.rotation.x = Math.PI / 2; ceil.position.set(0, 10.55, FLOOR_Z); walkCeil.add(ceil);
  const yel = tile('#f7e7b4', '#ddc98a'); yel.repeat.set(FLOOR_W / 2 / 1.2, FLOOR_D / 2 / 1.2);
  const yc = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W / 2, FLOOR_D / 2), new THREE.MeshBasicMaterial({ map: yel, side: THREE.DoubleSide }));
  yc.rotation.x = Math.PI / 2; yc.position.set(yx0 + FLOOR_W / 4, 10.54, yz0 + FLOOR_D / 4); walkCeil.add(yc);
  const lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(2.4, 0.04, 0.3), new THREE.MeshBasicMaterial({ color: 0xffffff }), 400), o = new THREE.Object3D();
  const W = new THREE.Color(0xf8fafc), Y = new THREE.Color(0xffc23d); let n = 0;
  for (let x = -FLOOR_W / 2 + 4; x < FLOOR_W / 2 - 2 && n < 400; x += 6) for (let zz = FLOOR_Z - FLOOR_D / 2 + 3; zz < FLOOR_Z + FLOOR_D / 2 - 2 && n < 400; zz += 4.8) {
    o.position.set(x, 10.5, zz); o.updateMatrix(); lamps.setMatrixAt(n, o.matrix); lamps.setColorAt(n, inYellow(x, zz) ? Y : W); n++; }
  lamps.count = n; walkCeil.add(lamps);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 2; k++) {                // 黃光區裡的黃色燈光（只在人員視角開）
    const L = new THREE.PointLight(0xffb52e, 1.8, 38, 1.4);
    L.position.set(yx0 + FLOOR_W / 2 * (i + 0.5) / 3, 9.5, yz0 + FLOOR_D / 2 * (k + 0.5) / 2); walkCeil.add(L);
  }
  walkCeil.visible = false; scene.add(walkCeil); return walkCeil;
}
// 鏡頭朝向；controls.target 放在前方 8 m（陰影範圍、遠近模型切換都用它當中心）
function walkAim() {
  camera.rotation.set(WALK.pitch, WALK.yaw, 0);
  const fx = -Math.sin(WALK.yaw), fz = -Math.cos(WALK.yaw);
  controls.target.set(camera.position.x + fx * 8, WALK.eye, camera.position.z + fz * 8);
}
function walkStep(dist, side) {                                            // 往前 dist、往右 side（公尺），撞到東西就沿著邊滑過去
  const fx = -Math.sin(WALK.yaw), fz = -Math.cos(WALK.yaw), rx = -fz, rz = fx;
  const mx = fx * dist + rx * side, mz = fz * dist + rz * side, p = camera.position;
  const T = WALK.tether, far = (x, z) => { if (!T) return false; const d = Math.hypot(x - T.x, z - T.z); return d > T.r && d > Math.hypot(p.x - T.x, p.z - T.z); };   // 手上拿著有線的東西（Lifter 操作箱）：電纜拉到底就走不出去，往回走可以
  const no = (x, z) => far(x, z) || walkBlocked(x, z);
  if (!no(p.x + mx, p.z + mz)) { p.x += mx; p.z += mz; }
  else if (!no(p.x + mx, p.z)) p.x += mx;
  else if (!no(p.x, p.z + mz)) p.z += mz;
}
// 俯瞰模式的鏡頭慢慢移到 cam（位置）、看向 target；滑鼠一按（自己轉視角）就停
let orbitAnim = null;
//   track＝要跟隨的天車：終點跟著車子一起移動（off＝鏡頭相對車子的位置）
function orbitFly(cam, target, track, off) {
  const c0 = camera.position.clone(), t0 = controls.target.clone();
  orbitAnim = { t: 0, dur: Math.min(2.2, Math.max(0.8, 0.6 + c0.distanceTo(cam) / 50)), c0, t0, c1: cam.clone(), t1: target.clone(), track, off };
}
// 跟隨天車：從現在的方向飛到車子斜上方（水平 10 m、高 7 m，大約 35° 往下看），之後就一直跟著車
function followFly(v) {
  const p = v.group.getWorldPosition(new THREE.Vector3()); p.y -= 1.5;
  let dx = camera.position.x - p.x, dz = camera.position.z - p.z, h = Math.hypot(dx, dz);
  if (h < 0.5) { dx = 1; dz = 1; h = Math.SQRT2; }
  const off = new THREE.Vector3(dx / h * 10, 7, dz / h * 10);
  orbitFly(p.clone().add(off), p, v, off);
}
function orbitFlyTick(dt) {
  const A = orbitAnim;
  if (A.lastT && controls.target.distanceTo(A.lastT) > 1e-4) { orbitAnim = null; return; }   // 別的功能（看維修區、看異常位置…）改了鏡頭：讓它們優先
  if (A.track) { A.track.group.getWorldPosition(A.t1); A.t1.y -= 1.5; A.c1.copy(A.t1).add(A.off); }   // 車子在動：終點跟著更新
  A.t += Math.min(dt, 0.1);
  const k = Math.min(1, A.t / A.dur), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  camera.position.lerpVectors(A.c0, A.c1, e); controls.target.lerpVectors(A.t0, A.t1, e); A.lastT = controls.target.clone();
  if (k >= 1) orbitAnim = null;
}
// 鏡頭慢慢移到指定位置和朝向（先慢、中間快、最後慢）；距離越遠時間越長（0.8～2.5 秒）
//   從俯瞰飛下來時會穿過天花板，所以移動中先把天花板藏起來；按鍵盤或拖曳就停在當下的位置
function walkFly(p0, yaw0, pitch0, p1, yaw1, pitch1) {
  let dy = yaw1 - yaw0; dy = Math.atan2(Math.sin(dy), Math.cos(dy));                 // 轉最短的方向
  WALK.anim = { t: 0, dur: Math.min(2.5, Math.max(0.8, 0.6 + p0.distanceTo(p1) / 40)), p0: p0.clone(), p1: p1.clone(), yaw0, yaw1: yaw0 + dy, pitch0, pitch1 };
  camera.position.copy(p0); WALK.yaw = yaw0; WALK.pitch = pitch0; walkAim();
  if (walkCeil) walkCeil.visible = false;
}
function walkFlyTick(dt) {
  const A = WALK.anim; A.t += Math.min(dt, 0.1);
  const k = Math.min(1, A.t / A.dur), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  camera.position.lerpVectors(A.p0, A.p1, e);
  WALK.yaw = A.yaw0 + (A.yaw1 - A.yaw0) * e; WALK.pitch = A.pitch0 + (A.pitch1 - A.pitch0) * e;
  walkAim();
  if (k >= 1 || camera.position.y < 10.3) walkCeiling().visible = true;                // 降到天花板下面就把天花板顯示回來
  if (k >= 1) WALK.anim = null;
}
function walkStopFly() { if (!WALK.anim) return; WALK.anim = null; camera.position.y = WALK.eye; walkCeiling().visible = true; }
function walkTick(dt) {
  if (WALK.anim) { walkFlyTick(dt); return; }
  const k = WALK.keys, sp = (k.has('shift') ? 3.6 : 1.4) * Math.min(dt, 0.1);   // 走路 1.4 m/s、快走 3.6 m/s
  const f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
  const s = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
  if (f || s) walkStep(f * sp, s * sp);
  camera.position.y = WALK.eye;
  walkAim();
}
{
  const typing = e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable;
  window.addEventListener('keydown', e => {
    if (!walkOn || typing(e)) return;
    const key = e.key.toLowerCase();
    if (key === 'escape') { exitWalk(); return; }
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(key)) { WALK.keys.add(key); e.preventDefault(); walkStopFly(); }
  });
  window.addEventListener('keyup', e => WALK.keys.delete(e.key.toLowerCase()));
  window.addEventListener('blur', () => WALK.keys.clear());               // 切到別的視窗時不要一直往前走
  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', e => { orbitAnim = null; if (walkOn && e.button === 0) { walkStopFly(); WALK.drag = [e.clientX, e.clientY]; } });
  cv.addEventListener('wheel', () => { orbitAnim = null; }, { passive: true });
  window.addEventListener('pointermove', e => {
    if (!walkOn || !WALK.drag) return;
    WALK.yaw -= (e.clientX - WALK.drag[0]) * 0.004; WALK.pitch = Math.max(-1.2, Math.min(1.35, WALK.pitch - (e.clientY - WALK.drag[1]) * 0.004));
    WALK.drag = [e.clientX, e.clientY];
  });
  window.addEventListener('pointerup', () => { WALK.drag = null; });
  cv.addEventListener('wheel', e => { if (!walkOn) return; e.preventDefault(); walkStep(e.deltaY < 0 ? 0.6 : -0.6, 0); }, { passive: false });
  document.getElementById('btnWalk').onclick = () => walkOn ? exitWalk() : enterWalk();
  const sf = setFollow; setFollow = function (v) {                       // 點到天車：回俯瞰、慢慢飛到車子旁邊並跟隨
    const prev = followed;
    if (v && walkOn) exitWalk();
    if (v) orbitAnim = null;
    const r = sf(v);
    if (v && v !== prev) followFly(v);
    return r;
  };
  const rv = document.getElementById('btnView'), rvOld = rv.onclick; rv.onclick = e => { if (walkOn) exitWalk(); rvOld(e); };   // 重設視角：從人員視角也是慢慢飛回全廠
}
