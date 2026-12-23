// factory.js — 製程機台、Load Port、STB 儲格（沿軌道網路擺放；這個廠沒有 Stocker）
//
// 每條 Bay 有「進去」和「出來」兩條車道：
//   ・車道外側：機台（每台 2 個 Load Port，就在軌道正下方）
//   ・車道內側（兩條車道之間）：一整排 STB 儲格（吊在天花板，天車要側移才拿得到）
// 主幹線環內兩側也排一整排 STB 儲格
//
// 效能：機台本體、Load Port、STB 架子這些不會動的東西，全部合併成少數幾個網格；
//       指示燈合併成 InstancedMesh（見 scene.js 的 makeBatch / makeLedBank）

const staticBatch = makeBatch();                  // 機台本體、Load Port、STB 架子
const screenBatch = makeBatch();                  // 機台螢幕（會發光）
const portLeds = makeLedBank(new THREE.BoxGeometry(0.6, 0.08, 0.05));
const stbLeds = makeLedBank(new THREE.BoxGeometry(0.5, 0.05, 0.03));
const lcLeds = makeLedBank(new THREE.BoxGeometry(0.014, 0.66, 0.022));   // 光閘柱上的指示燈條：綠＝正常、紅＝被遮斷
// 有使用者的 NTB 模型時，機台和 NTB 的光閘柱都改用模型裡的光閘（細黑柱、正面灰色飾板、朝對面那根柱子的 6 顆指示燈）：
//   柱子在 ntb.js 載入模型後一次畫出來（lcPostSpots 記每根柱子的位置）；指示燈用 lcDotL／lcDotR 兩組（左柱燈在 +x 面、右柱燈在 -x 面），
//   模型載入前先用原本的燈條外形頂著。lcPostSpots：{ k: -1 左柱／+1 右柱, m: 柱子底部中心的世界矩陣 }
const lcBarGeo = () => new THREE.BoxGeometry(0.014, 0.66, 0.022).translate(0, 1.45, 0.022);
const lcDotL = makeLedBank(lcBarGeo()), lcDotR = makeLedBank(lcBarGeo()), lcPostSpots = [];
// 柱子正面那條飾板也當燈條：跟原本的光閘燈條一樣平常亮綠、被擋到變紅（模型載入後才換上飾板外形，之前是空的）
const lcFaceL = makeLedBank(new THREE.BufferGeometry()), lcFaceR = makeLedBank(new THREE.BufferGeometry());
function buildLcPosts(sides) {                     // sides[0]＝左柱、sides[1]＝右柱，各是 [{ geo, material }]
  [-1, 1].forEach((k, si) => { const spots = lcPostSpots.filter(s => s.k === k); if (!spots.length) return;
    sides[si].forEach(({ geo, material }) => { const im = new THREE.InstancedMesh(geo, material, spots.length);
      spots.forEach((s, i) => im.setMatrixAt(i, s.m)); im.frustumCulled = false; im.receiveShadow = true; scene.add(im); }); });
}
let pendingLc = null, pendingPio = null, pendingDeck = null;
// E84 光通訊器（PIO）：機台端那一顆裝在機台頂部（靠軌道那一側的邊緣）、朝上，對著天車車頂側邊那一顆；NTB 裝在台體頂框上
//   PIO_X＝沿軌道方向離 Port 中心的距離（天車那顆裝在同樣的位置，停在 Port 上方時兩顆對準）
const PIO_X = 0.3;
const pioLeds = makeLedBank(new THREE.BoxGeometry(0.05, 0.012, 0.05));
const pio3Leds = makeLedBank(new THREE.BoxGeometry(0.026, 0.026, 0.008));   // 機台端 PIO 正面三顆並排指示燈：電源、HO_AVBL、READY
const G = {
  box: (w, h, d) => new THREE.BoxGeometry(w, h, d),
  pin: new THREE.CylinderGeometry(0.016, 0.021, 0.024, 12),   // FOUP 定位 pin：小而矮，台面上只凸出 1.4 cm，藏在 FOUP 底座下面
  lcPost: new THREE.BoxGeometry(0.035, 0.845, 0.035), lcCap: new THREE.BoxGeometry(0.05, 0.05, 0.05),   // 光閘（Light Curtain）柱
  rod: new THREE.CylinderGeometry(0.025, 0.025, 10.5 - STB_TOP, 12),
  lamp: new THREE.CylinderGeometry(0.14, 0.14, 0.22, 24),
};
G.towerBase = new THREE.CylinderGeometry(0.1, 0.12, 0.06, 24); G.towerRing = new THREE.CylinderGeometry(0.146, 0.146, 0.012, 24); G.towerCap = new THREE.CylinderGeometry(0.12, 0.14, 0.04, 24);
// 機台是「直的」：窄面（Load Port 那一面）朝軌道，寬 3.0 m，機身往後深 4.4 m（照現場）
const MACH_W = 3.0, MACH_D = 4.4, MACH_F = 0.65;                       // 寬、深、正面離軌道中心線的距離
G.machine = G.box(MACH_W, 3.0, MACH_D); G.front = G.box(2.4, 1.6, 0.05); G.screen = G.box(0.06, 0.55, 0.9);   // 操作螢幕裝在側面靠前
G.portBase = G.box(0.95, 1.0, 0.95); G.portPlate = G.box(0.82, 0.04, 0.82);
G.pioBox = G.box(0.16, 0.12, 0.14);
G.stbShelf = G.box(2.3, 0.05, 0.95);                                       // 儲格底板
G.stbRailL = G.box(2.36, 0.06, 0.06); G.stbRailW = G.box(0.06, 0.06, 1.01);    // 底板四周的框（角鋼）
G.stbFenceL = G.box(2.3, 0.025, 0.025); G.stbFenceW = G.box(0.025, 0.025, 0.95); G.stbPost = G.box(0.03, 0.14, 0.03);   // 低矮護欄
G.stbDivider = G.box(0.03, 0.05, 0.95); G.stbTopPlate = G.box(0.14, 0.03, 0.14);   // 兩格之間的隔條、天花板吊座

// FOUP 擺在 Port 上時的轉角：門朝向 side 那一側（side = +1 天車左手邊、-1 右手邊）
// 天車取放貨不會轉 FOUP，所以所有 Port／STB 上的 FOUP 門都朝天車右手邊（機台都在車道右側）
const facing = (f, side) => Math.atan2(-side * f.tx, -side * f.tz);
// 建一個 Port 物件（位置在軌道 seg 的 d 處，側向偏移 lat）
function addPort(seg, d, lat, top, owner, name, doorSide, ledMat) {
  const f = frameAt(seg, d);
  const p = { id: ports.length, name, seg, d, lat, top, owner, foup: null, reserved: false, ledMat,
    x: f.x + lat * f.nx, z: f.z + lat * f.nz, rot: facing(f, doorSide) };
  if (owner.type === 'machine' || owner.type === 'ntb') { p.lcLeds = pendingLc; pendingLc = null; if (pendingPio) { p.pioLed = pendingPio.led; p.pio3 = pendingPio.three; p.pioPos = pendingPio.pos; pendingPio = null; } }
  if (owner.type === 'machine') { p.deck = pendingDeck; p.dock = 0; pendingDeck = null; }
  ports.push(p); owner.ports.push(p); return p;
}
// 機台 Load Port 會前後移動（對接）的台面＋三根定位銷：全部機台合在一起畫（InstancedMesh）。
// 原本每個 Port 4 個獨立物件，312 個 Port 就是 1248 次繪製呼叫，內顯光是處理這些呼叫就很吃力
const deckBank = (() => {
  const MAX = 1024, PINS = [[.25,0],[-.15,.22],[-.15,-.22]];
  const mk = (geo, material, n) => { const im = new THREE.InstancedMesh(geo, material, n); im.count = 0; im.frustumCulled = false; im.castShadow = true; im.receiveShadow = true; scene.add(im); return im; };
  const plate = mk(G.portPlate, mat(0x2a3138, {metalness:.4}), MAX), pin = mk(G.pin, mat(0xc9ced4), MAX * 3);
  const t = new THREE.Matrix4(), w = new THREE.Matrix4();
  function write(d) {
    t.makeTranslation(d.lx, 1.0, d.z); w.multiplyMatrices(d.g.matrixWorld, t); plate.setMatrixAt(d.i, w);
    PINS.forEach(([x, z], k) => { t.makeTranslation(d.lx + x, 1.022, d.z + z); w.multiplyMatrices(d.g.matrixWorld, t); pin.setMatrixAt(d.i * 3 + k, w); });
    plate.instanceMatrix.needsUpdate = true; pin.instanceMatrix.needsUpdate = true;
  }
  return { add(g, lx) {
    g.updateMatrixWorld(true);
    const d = { g, lx, z: 0, i: plate.count, setZ(z) { if (z !== d.z) { d.z = z; write(d); } } };
    plate.count++; pin.count += 3; write(d); return d;
  } };
})();
const LC_Z = 0.46;                                   // 光閘在 Load Port 靠走道那一側（區域座標 z）
// Load Port 外觀（群組 g 的區域座標，x 沿軌道、z 側向）
function portMesh(g, lx, ledSide, pio, moving = false, noBody = false) {   // noBody：台體、台面、光閘柱由外部模型提供（NTB 用使用者的模型時）
  if (!noBody) staticBatch.add(G.portBase, 0x7d8894, g, lx, 0.5, 0);
  if (noBody) {
  } else if (moving) {
    pendingDeck = deckBank.add(g, lx);
  } else {
    staticBatch.add(G.portPlate, 0x2a3138, g, lx, 1.0, 0);
    [[.25,0],[-.15,.22],[-.15,-.22]].forEach(([px,pz]) => staticBatch.add(G.pin,0xc9ced4,g,lx+px,1.022,pz));
  }
  // 光閘：Load Port 靠走道那一側的兩根柱子（發射器／接收器），中間有看不見的光束；有東西擋到就會讓 E84 的 HO_AVBL 掉下來
  pendingLc = [-1, 1].map(k => {
    if (NTB_GLB) {                                  // 模型版光閘：機台柱子在 ±0.42；NTB 照模型裡四根柱子的位置（NTB 外觀已由模型提供，只放指示燈）
      const ax = noBody ? NTB_LC_AX[lx < 0 ? 0 : 1][k < 0 ? 0 : 1] : lx + k * 0.42;
      const ay = noBody ? 0 : -0.061;               // 模型柱底在 1.061 m（NTB 台體上）；機台 Load Port 底座頂面是 1.0 m，往下移讓柱子立在底座上
      if (!noBody) { g.updateMatrixWorld(true); lcPostSpots.push({ k, m: new THREE.Matrix4().makeTranslation(ax, ay, LC_Z).premultiply(g.matrixWorld) }); }
      return [(k < 0 ? lcDotL : lcDotR).add(g, ax, ay, LC_Z), (k < 0 ? lcFaceL : lcFaceR).add(g, ax, ay, LC_Z)];
    }
    if (!noBody) staticBatch.add(G.lcPost, 0x2b3036, g, lx + k * 0.42, 1.4225, LC_Z);   // 柱子從 Load Port 台面（1.0 m）一路到頂蓋，不能浮在空中 staticBatch.add(G.lcCap, 0xf59e0b, g, lx + k * 0.42, 1.87, LC_Z);
    return lcLeds.add(g, lx + k * 0.42, 1.45, LC_Z + 0.022);                  // 燈條貼在柱子朝走道那一面
  }).flat();
  // E84 PIO（機台端）：通訊器盒放在機台頂部／NTB 頂框上，頂面是收發窗（燈：綠＝HO_AVBL ON 待命、紅＝OFF、青色閃＝交握中）
  if (pio) {
    staticBatch.add(G.pioBox, 0x1f2937, g, lx + PIO_X, pio.y + 0.06, pio.z);
    g.updateMatrixWorld(true);
    // 正面（朝走道）三顆紅燈直排：由下往上 電源、HO、READY；人員抬頭看到三顆一起亮＝可以取放
    const three = [-0.035, 0, 0.035].map(dy => pio3Leds.add(g, lx + PIO_X + 0.045, pio.y + 0.06 + dy, pio.z + 0.074));   // 由下往上：電源、HO、READY（直排）
    pendingPio = { led: pioLeds.add(g, lx + PIO_X - 0.03, pio.y + 0.123, pio.z), three, pos: new THREE.Vector3(lx + PIO_X - 0.03, pio.y + 0.126, pio.z).applyMatrix4(g.matrixWorld) };
  }
  // Port 狀態燈條；用使用者的 NTB 模型時移到模型那排小燈下面、幾乎貼平台體前面（前面在 z≈0.45），不要蓋住模型的燈
  return noBody ? portLeds.add(g, lx, 0.7, 0.432) : portLeds.add(g, lx, 0.82, ledSide * 0.49);
}
// 在軌道 seg 的 d 處建一個群組，區域座標：x 沿行進方向、z 為天車左手邊
function groupAt(seg, d) {
  const f = frameAt(seg, d), g = new THREE.Group();
  g.position.set(f.x, 0, f.z); g.rotation.y = f.th; scene.add(g); return g;
}

// ---------- 製程機台（在車道外側，side = -1）----------
const lampBank = makeLedBank(G.lamp);              // 所有機台的三色燈合在一起畫
const machineLabels = [];                          // 機台名牌（只在鏡頭附近顯示）
function makeMachine(seg, dc, name) {
  const side = -1, m = { type: 'machine', name, ports: [], lights: [] };
  const g = groupAt(seg, dc), zc = side * (MACH_F + MACH_D / 2);
  { const f = frameAt(seg, dc); m.x = f.x + zc * f.nx; m.z = f.z + zc * f.nz; m.seg = seg; }
  staticBatch.add(G.machine, 0xd3d9df, g, 0, 1.5, zc);
  staticBatch.add(G.front, 0x23303c, g, 0, 1.9, side * 0.63);
  screenBatch.add(G.screen, 0x1d6fa5, g, MACH_W / 2 + 0.03, 1.75, side * 1.5);
  // 三色燈塔：機台頂上一個深色底座，三顆燈直接疊在上面，燈與燈之間是細細的深色分隔環，最上面一個頂蓋
  { const tx = -1.05, tz = side * (MACH_F + 0.6);
    staticBatch.add(G.towerBase, 0x2b3036, g, tx, 3.03, tz);
    [3.06, 3.28, 3.50, 3.72].forEach(y => staticBatch.add(G.towerRing, 0x3a4047, g, tx, y, tz));
    staticBatch.add(G.towerCap, 0x2b3036, g, tx, 3.745, tz); }
  ['#ef4444', '#f59e0b', '#22c55e'].forEach((c, i) => {                 // 三色燈：紅、黃、綠
    const led = lampBank.add(g, -1.05, 3.06 + 0.11 + (2 - i) * 0.22, side * (MACH_F + 0.6));   // 三顆燈一顆疊一顆貼在一起，最下面坐在底座上
    led.emissive.set(c); led.emissiveIntensity = 0.05; m.lights.push(led);
  });
  const lb = makeLabel(name, { scale: 0.8 }); lb.position.set(0, 3.9, zc); g.add(lb); labels.push(lb);
  g.updateMatrixWorld(true); lb.userData.wp = lb.getWorldPosition(new THREE.Vector3()); machineLabels.push(lb);
  [-0.95, 0.95].forEach((lx, i) => addPort(seg, dc + lx, 0, PORT_TOP, m, `${name}-P${i + 1}`, side, portMesh(g, lx, -side, { y: 3.0, z: -0.8 }, true)));
  machines.push(m);
}

// NTB 外觀：有使用者的 NTB 模型（models/ntb_station.glb，跟著 repo 一起上 GitHub Pages）就用模型，加上氣動窗門；
//   模型載不到（例如直接開本機的 index.html，file:// 不能讀檔）就用程式畫的版本。模型裡兩格台面中心距約 0.84 m，所以用模型時兩個 Port 在 ±0.42
const NTB_GLB_URL = 'models/ntb_station.glb';
const NTB_GLB = (() => { if (location.protocol === 'file:') return false; try { const x = new XMLHttpRequest(); x.open('HEAD', NTB_GLB_URL, false); x.send(); return x.status === 200; } catch (e) { return false; } })();
const NTB_LX = NTB_GLB ? .42 : .95;
// 模型裡四根光閘柱的中心 x（左格的左右柱、右格的左右柱），換成 NTB 區域座標（未乘 NTB_SCALE，跟 portMesh 用的 lx 一樣）
const NTB_LC_MX = [[-0.084115, -0.014735], [-0.011345, 0.057225]];
const NTB_LC_AX = NTB_LC_MX.map(r => r.map(mx => (mx + 0.0125) * PORT_TOP / (0.113 - 0.024)));
// 整座 NTB（台體、玻璃、窗門、燈塔、操作面板）等比例放大；Port 位置、台面高度跟著乘上去，天車才會放在放大後的台面上
const NTB_SCALE = 1.3, NTB_SCALE_Y = 1.1;   // 寬、深放大 1.3 倍；高度只放大 1.1 倍（台面 1.12 m），不要太高
// ---------- NTB：地面人員投取貨站，一區一站、每站兩個 Port ----------
const ntbs = [], ntbZones = new Set();
function makeNtb(seg, dc, zone) {
  const stationNo = ntbs.length + 1, name = `NTB${String(stationNo).padStart(2,'0')}`, owner = {type:'ntb', name, ports:[], zone}, g = groupAt(seg, dc);
  owner.x = g.position.x; owner.z = g.position.z;
  // NTB 外觀都放在 vg 底下（放大 NTB_SCALE 倍、以地板為基準）；鐵架和名牌留在 g（不放大）
  const vg = new THREE.Group(); vg.scale.set(NTB_SCALE, NTB_SCALE_Y, NTB_SCALE); g.add(vg); g.updateMatrixWorld(true);
  // NTB 直接安裝於原地板；無獨立操作台、無黃色地板或大型背板。
  [-NTB_LX,NTB_LX].forEach((lx,i) => {
    const moduleId = `M${String((stationNo-1)*2+i+1).padStart(2,'0')}`;
    const p = addPort(seg, dc+lx*NTB_SCALE, 0, PORT_TOP*NTB_SCALE_Y, owner, `${name}-${moduleId}`, -1, portMesh(vg,lx,1,undefined,false,NTB_GLB));   // NTB 不裝 E84 光通訊器（PIO）外觀
    p.moduleId = moduleId; p.ntbDirection = i === 0 ? 'in' : 'out';
    const tag = makeLabel(`${moduleId} ${i === 0 ? '投貨' : '取貨'}`, {scale:.55}); tag.position.set(lx*NTB_SCALE,2.6*NTB_SCALE_Y,.5*NTB_SCALE); g.add(tag); labels.push(tag);   // 高過燈塔與玻璃罩頂
  });
  const lb = makeLabel(name + ' 投取貨站', {scale:1.0}); lb.position.set(0,3.2*NTB_SCALE_Y,-1.1); g.add(lb); labels.push(lb);
  const metal = mat(0xa8b4bf, {metalness:.6, roughness:.35});
  const piece = (w,h,d,x,y,z,material=metal,parent=vg) => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material); mesh.position.set(x,y,z); parent.add(mesh); return mesh; };
  if (NTB_GLB) {
    // 使用者的模型（載入後由 ntb.js 掛到 owner.glbHolder 底下）＋氣動窗門：窗片在台體前面那一圈光幕後面，下降時收進台體
    owner.glbHolder = new THREE.Group(); vg.add(owner.glbHolder);
    const acrylicG = new THREE.MeshStandardMaterial({color:0xbceafa, transparent:true, opacity:.25, roughness:.18, metalness:0, depthWrite:false, side:THREE.DoubleSide});
    const doorFrame = mat(0x9aa3ab, {metalness:.6, roughness:.35});
    // 固定玻璃：模型上半部鋁框（x -0.86..0.85、z -0.35..0.41、台面 1.0 到頂框 1.94）的後面、兩側和兩格之間的隔板；頂部留空讓天車吊下來
    const GX0 = -.852, GX1 = .84, GZ0 = -.345, GZ1 = .405, GY0 = 1.0, GY1 = 1.93;
    piece(GX1-GX0, GY1-GY0, .012, (GX0+GX1)/2, (GY0+GY1)/2, GZ0, acrylicG);
    [GX0, 0, GX1].forEach(x => piece(.012, GY1-GY0, GZ1-GZ0, x, (GY0+GY1)/2, (GZ0+GZ1)/2, acrylicG));
    owner.ports.forEach((p,i) => {
      const lx = i ? NTB_LX : -NTB_LX;
      const door = new THREE.Group(); door.position.set(lx,0,LC_Z-.035); vg.add(door);
      const pane = new THREE.Mesh(new THREE.BoxGeometry(.74,.86,.02), acrylicG); pane.position.set(0,1.46,0); door.add(pane);
      [[0,1.895,.76,.035],[0,1.0175,.76,.065]].forEach(([x,y,w,h]) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w,h,.035), doorFrame); b.position.set(x,y,0); door.add(b); });   // 窗框上下緣；下緣伸到台面（0.988～0.997）以下一點，關門時才不會留縫
      [-.375,.375].forEach(x => { const b = new THREE.Mesh(new THREE.BoxGeometry(.02,.86,.03), doorFrame); b.position.set(x,1.46,0); door.add(b); });
      p.gate = 0; p.gateAccess = false; p.gateMesh = door;
    });
  } else {  // 外觀：兩個 Port 合成一座米色台體（灰色鋁框），上面是一整個玻璃罩、中間一片隔板，頂部開口讓天車吊下來；
  //   每格前緣一條燈條（窗門全開＝綠燈，可以投取貨）、台體前板一排狀態小燈，左側掛觸控操作面板（EMO＋按鍵）和三色燈塔
  const acrylic = new THREE.MeshStandardMaterial({color:0xbceafa, transparent:true, opacity:.22, roughness:.18, metalness:0, depthWrite:false, side:THREE.DoubleSide});
  const frameM = mat(0xb4b4b4, {metalness:.5, roughness:.4}), bodyM = mat(0xc8cc88, {roughness:.65}), frontM = mat(0xb9bd7c, {roughness:.65});
  const HW = 1.45, HD = .485, TOP = 1.87;                        // 台體半寬、半深、玻璃罩頂框高度
  // 台體（包住兩個 Port 底座）＋鋁框
  piece(2*HW, 1.0, 2*HD, 0, .5, 0, bodyM);
  [-HW, 0, HW].forEach(x => [-HD, HD].forEach(z => piece(.05, 1.0, .05, x, .5, z, frameM)));
  [-HD, HD].forEach(z => piece(2*HW+.05, .05, .05, 0, .995, z, frameM));
  [-HW, 0, HW].forEach(x => piece(.05, .05, 2*HD, x, .995, 0, frameM));
  // 玻璃罩：後面一整片、兩側、中間隔板、前面兩格之間固定的一片；四角、中間立柱與頂框
  piece(2*HW, TOP-1.0, .02, 0, (1.0+TOP)/2, -HD, acrylic);
  [-HW, 0, HW].forEach(x => piece(.02, TOP-1.0, 2*HD, x, (1.0+TOP)/2, 0, acrylic));
  piece(1.0, TOP-1.0, .02, 0, (1.0+TOP)/2, LC_Z, acrylic);
  [-HW, 0, HW].forEach(x => [-HD, LC_Z].forEach(z => piece(.045, TOP-1.0, .045, x, (1.0+TOP)/2, z, frameM)));
  [-HD, LC_Z].forEach(z => piece(2*HW+.045, .045, .045, 0, TOP, z, frameM));
  [-HW, 0, HW].forEach(x => piece(.045, .045, HD+LC_Z, x, TOP, (LC_Z-HD)/2, frameM));
  owner.ports.forEach((p,i) => {
    const lx = i ? .95 : -.95;
    // 氣缸在台體內，窗片向下收入 NTB，並由台體前板遮住。
    piece(.91,.98,.055,lx,.51,LC_Z+.06,frontM);
    piece(.06,.65,.06,lx+.37,.52,LC_Z-.05);
    // 前板上一排狀態小燈（電源、在席、門位置、警告、可投、可取）
    [0xf2f2f2, 0xf2f2f2, 0x3b82f6, 0xf59e0b, 0x22c55e, 0x22c55e].forEach((c,k) => piece(.04,.03,.01,lx-.3+k*.065,.86,LC_Z+.092,mat(c,{emissive:c,emissiveIntensity:.35})));
    // 前緣燈條：窗門全開時亮綠燈
    const led = piece(.78,.01,.018,lx,1.025,.4,new THREE.MeshStandardMaterial({color:0x0f3a1c, emissive:0x22ff66, emissiveIntensity:0}));
    const door = new THREE.Group(); door.position.set(lx,0,LC_Z); vg.add(door);
    piece(.79,.82,.025,0,1.425,0,acrylic,door);
    piece(.81,.035,.04,0,1.84,0,metal,door);
    p.gate = 0; p.gateAccess = false; p.gateMesh = door; p.ntbLed = led;
  });
  // 左側操作面板：掛在台體左前立柱上，朝走道；觸控螢幕、EMO、四顆按鍵，上方三色燈塔
  const px = -HW - .3, pz = LC_Z - .05;
  piece(.32, .05, .05, -HW - .14, 1.5, pz, frameM);                                   // 支架
  piece(.5, .62, .12, px, 1.5, pz, bodyM);
  piece(.34, .24, .01, px, 1.6, pz + .065, mat(0x1c3b5a, {emissive:0x1c4f86, emissiveIntensity:.6}));   // 觸控螢幕
  const emo = new THREE.Mesh(new THREE.CylinderGeometry(.045,.045,.04,16), mat(0xd02020)); emo.rotation.x = Math.PI/2; emo.position.set(px - .15, 1.33, pz + .08); vg.add(emo);
  piece(.11, .11, .01, px - .15, 1.33, pz + .062, mat(0xf5c518));                    // EMO 黃色底牌
  [-.02, .06, .14].forEach(x => piece(.045, .045, .02, px + x, 1.33, pz + .07, mat(0x1f2937)));   // 按鍵
  piece(.09, .025, .01, px + .06, 1.42, pz + .062, mat(0xf2f2f2));                    // 標示牌
  [[0x222222,.10],[0xd62828,.07],[0xf59e0b,.07],[0x22c55e,.07],[0x3b82f6,.07]].reduce((y,[c,h]) => {   // 燈塔：底座＋紅黃綠藍
    const t = new THREE.Mesh(new THREE.CylinderGeometry(.04,.04,h,16), mat(c, c === 0x222222 ? {} : {emissive:c, emissiveIntensity:.25})); t.position.set(px + .17, y + h/2, pz); vg.add(t); return y + h;
  }, 1.81);
  }
  // 鐵架：兩層、每層三格，放在投取貨站外側的人員區。
  owner.rack = [];
  [-1.45,1.45].forEach(x => [-3.85,-2.95].forEach(z => piece(.06,2.55,.06,x,1.275,z,metal,g)));
  [.65,1.65,2.55].forEach(y => piece(3,.06,1.0,0,y,-3.4,metal,g));
  const frame = frameAt(seg,dc);
  [.68,1.68].forEach(top => [-1.0,0,1.0].forEach(x => {   // 每層三格（FOUP 約 0.65 m 寬，間距 1 m）
    owner.rack.push({name:`${name}-R${owner.rack.length+1}`, top, x:frame.x+x*frame.tx-3.4*frame.nx, z:frame.z+x*frame.tz-3.4*frame.nz, rot:owner.ports[0].rot, foup:null});
  }));
  const rackLabel = makeLabel(name + ' FOUP 鐵架', {scale:.8}); rackLabel.position.set(0,2.95,-3.4);g.add(rackLabel);labels.push(rackLabel);
  ntbs.push(owner);
}

// ---------- STB 儲格（吊在天花板、軌道內側，天車要側移 STB_OFFSET 才拿得到）----------
// 現場：一組儲格架大約九格，整組一個框，兩側各四支吊桿（共八個吊掛點）；剩下放不滿九格的長度用比較短的一組補
const stbs = [];
const STB_SLOT = 1.15, STB_MAXN = 9, STB_GAP = 0.5;                       // 每格寬、每組最多幾格、兩組之間的空隙
const stbGeoCache = new Map();
function stbGeos(n) {                                                      // 依格數做長度不同的底板、框、護欄（同樣長度共用）
  if (!stbGeoCache.has(n)) { const L = n * STB_SLOT + 0.1;
    stbGeoCache.set(n, { L, shelf: G.box(L, 0.05, 0.95), railL: G.box(L + 0.06, 0.06, 0.06), fenceL: G.box(L, 0.025, 0.025) }); }
  return stbGeoCache.get(n);
}
function makeStb(seg, dc, name, n) {
  // 整組一個底板，四周有框；遠側和兩端有低矮護欄（天車從正上方放貨，靠軌道那一側不做護欄）；格與格之間有隔條
  const owner = { type: 'stb', name, ports: [] }, g = groupAt(seg, dc), z = STB_OFFSET, hw = 0.475, y = STB_TOP;
  const MET = 0x8d979f, FR = 0x6f7880, ROD = 0xb3bcc4, S = stbGeos(n), hl = S.L / 2;
  staticBatch.add(S.shelf, MET, g, 0, y - 0.025, z);
  [-1, 1].forEach(k => staticBatch.add(S.railL, FR, g, 0, y - 0.026, z + k * hw));   // 框比底板高 4 mm：兩個面不能在同一平面，不然會閃
  [-1, 1].forEach(k => staticBatch.add(G.stbRailW, FR, g, k * hl, y - 0.026, z));
  for (let i = 1; i < n; i++) staticBatch.add(G.stbDivider, FR, g, (i - n / 2) * STB_SLOT, y + 0.02, z);
  staticBatch.add(S.fenceL, FR, g, 0, y + 0.13, z + hw);                     // 遠側護欄
  [-1, 1].forEach(k => staticBatch.add(G.stbFenceW, FR, g, k * hl, y + 0.13, z));   // 兩端護欄
  for (let i = 0; i <= n; i += 2) staticBatch.add(G.stbPost, FR, g, Math.min(hl, -hl + i * STB_SLOT), y + 0.07, z + hw);   // 遠側護欄立柱
  [-1, 1].forEach(k => staticBatch.add(G.stbPost, FR, g, k * hl, y + 0.07, z));
  // 吊桿＋天花板吊座：兩側各四支（短的組兩支）
  const hx = n >= 5 ? [-hl, -hl / 3, hl / 3, hl] : [-hl, hl];
  hx.forEach(x => [-1, 1].forEach(b => {
    staticBatch.add(G.rod, ROD, g, x, (10.5 + y) / 2, z + b * hw);
    staticBatch.add(G.stbTopPlate, FR, g, x, 10.48, z + b * hw);
  }));
  // 每一格：FOUP 定位用的三支 pin（跟 Load Port 一樣）＋靠軌道那一側的狀態燈
  for (let i = 0; i < n; i++) {
    const lx = (i - (n - 1) / 2) * STB_SLOT;
    [[0.25, 0], [-0.15, 0.22], [-0.15, -0.22]].forEach(([px, pz]) => staticBatch.add(G.pin, 0xc9ced4, g, lx + px, y + 0.002, z + pz));
    addPort(seg, dc + lx, STB_OFFSET, STB_TOP, owner, `${name}-${i + 1}`, -1, stbLeds.add(g, lx, y - 0.03, z - hw - 0.02));
  }
  stbs.push(owner);
  scene.remove(g);                                                          // STB 群組只用來算位置，不需要留在場景
}
const STB_CLEAR = 0.6 + 0.5;   // 儲格中心到架子邊緣 0.6，再留 0.5 公尺：整組架子都要在直線段上，彎道不放儲格
// seg 上 d 附近 ±r 公尺內都是直線（沒有彎道）
const straightAround = (seg, d, r) => { for (let t = -r; t <= r; t += 0.1) { const x = d + t; if (x < 0 || x > seg.len || seg.curveAt(x)) return false; } return true; };
// 在一段軌道的 [d0, d1]（最外側儲格中心可以到的範圍）排儲格：九格一組，最後剩下的長度用短的一組補（至少三格），整排置中
function stbRow(seg, d0, d1, prefix) {
  const span = d1 - d0 + 2 * 0.6;                                         // 架子邊緣可以用的總長度
  const L9 = stbGeos(STB_MAXN).L, sizes = [];
  let left = span;
  while (left >= L9) { sizes.push(STB_MAXN); left -= L9 + STB_GAP; }
  const m = Math.floor((left - 0.1) / STB_SLOT); if (m >= 3) sizes.push(m);
  if (!sizes.length) return 0;
  const total = sizes.reduce((a, n) => a + stbGeos(n).L, 0) + STB_GAP * (sizes.length - 1);
  let x = (d0 + d1) / 2 - total / 2;
  sizes.forEach((n, i) => { const L = stbGeos(n).L; makeStb(seg, x + L / 2, `${prefix}${i + 1}`, n); x += L + STB_GAP; });
  return sizes.length;
}

// ---------- 依 Bay 擺放：車道外側機台、內側一整排 STB ----------
const PROCESS = ['LITHO', 'ETCH', 'CVD', 'DIFF', 'CMP', 'WET', 'PVD', 'IMP', 'METRO', 'CLEAN', 'ASH', 'EPI', 'RTP', 'ALD', 'INSP'];
const BAY_PROCESS = Object.fromEntries(bays.map((b, i) => [b.name, PROCESS[i % PROCESS.length]]));
bays.forEach(b => {
  if (b.maint) return;                                                    // 車輛維修區：不放機台、儲格（maintenance.js）
  const qa = Math.PI / 2 * BAY_R, laneLen = b.len - (MAIN_R + BAY_R), uLen = Math.PI * BAY_W;
  const laneStarts = [qa, qa + laneLen + uLen];                           // 兩條車道在 Bay 軌道上的起點
  let k = 0;
  laneStarts.forEach((d0, li) => {
    [2.6, 7.6, 12.6, 17.6, 22.6].forEach(off => { if (off + 2.5 < laneLen) { const zone = b.zone.name; if (!ntbZones.has(zone)) { ntbZones.add(zone); makeNtb(b.seg, d0 + off, zone); } else makeMachine(b.seg, d0 + off, `${BAY_PROCESS[b.name]}-${b.name}${++k}`); } });
    stbRow(b.seg, d0 + STB_CLEAR, d0 + laneLen - STB_CLEAR, `STB-${b.name}${li ? 'R' : 'L'}`);
  });
});
// ---------- 主幹線環內側也排一整排 STB（只放在直線段，兩端彎道不放）----------
mainSegs.forEach((sg, i) => {
  // 一段主幹線裡可能夾著彎道（前後都是直線），所以要把每一段「連續可放」的直線分開排
  let d0 = null, d1 = null, run = 0;
  const flush = () => { if (d0 !== null) stbRow(sg, d0, d1, `STB-M${i + 1}${String.fromCharCode(97 + run++)}-`); d0 = null; };
  for (let d = 0; d <= sg.len; d += 0.1) {
    const [x, z] = sg.at(d);
    const nearCross = crosses.some(c => Math.abs(z - c.zc) < 4 && x > c.x - 2.5 - STB_CLEAR && x < c.x + 4.5 + STB_CLEAR);   // 捷徑 U 彎在環內，儲格要讓開
    const ok = d >= 1.2 && d <= sg.len - 1.2 && straightAround(sg, d, STB_CLEAR) && !nearCross;
    if (ok) { if (d0 === null) d0 = d; d1 = d; } else flush();
  }
  flush();
});

makeLifterStation();                                                      // 跨樓層 Lifter 工站（lifter_station.js），要在合併靜態物件之前建
// ---------- 把合併好的靜態物件放進場景 ----------
staticBatch.build(vcMat({ metalness: 0.3, roughness: 0.55 }));
screenBatch.build(vcMat({ color: 0x0b1a26, emissive: 0x1d6fa5, emissiveIntensity: 0.6 }), false);
portLeds.build(); stbLeds.build(); lampBank.build(); lcLeds.build(); lcDotL.build(); lcDotR.build(); lcFaceL.build(); lcFaceR.build(); pioLeds.build(); pio3Leds.build();
