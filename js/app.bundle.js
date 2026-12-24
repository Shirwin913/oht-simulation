// app.bundle.js — build.sh 自動產生，請不要直接改這個檔（改 js/ 裡的原始檔，再跑 build.sh）

// ===== rng.js =====
// rng.js — 可以「指定種子」的亂數：比較實驗時每種組合用同一組亂數，任務和異常盡量一樣，比較才公平
//   分成兩條：demand（FOUP 加工時間、下一站、優先級）、alarm（異常什麼時候發生、發生在哪、自動復歸成不成功）
//   一般開網頁時種子是隨機的；比較實驗（網址有 ?bench=1）會指定種子
function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const URLP = new URLSearchParams(location.search);
const BENCH = URLP.get('bench') ? {
  id: URLP.get('id'), seed: +URLP.get('seed') || 1, comm: URLP.get('comm') || 'ap', disp: URLP.get('disp') || 'central',
  hours: +URLP.get('hours') || 1, scen: URLP.get('scen') || 'normal', alarms: URLP.get('alarms') === '1',
} : null;
const SEED = BENCH ? BENCH.seed : Math.floor(Math.random() * 1e9);
const RNG = { demand: mulberry32(SEED), alarm: mulberry32(SEED * 7 + 13) };
const rndD = () => RNG.demand(), rndA = () => RNG.alarm();
const pickA = a => a[Math.floor(rndA() * a.length)];

;

// ===== config.js =====
// config.js — 基本參數與全域狀態（軌道幾何在 network.js）

// ================== 基本參數 ==================
const H = 7.5;           // 軌道高度
const VLEN = 2.4;        // 車長（含前後保險桿約 2.24）
const MIN_GAP = 0.6;     // 前後車最小間距
const A = 1.6;           // 加速度
// --- 捲揚（Hoist）---
let   HS = 2.2;          // 捲揚最高速度
const HA = 2.5;          // 捲揚加減速度
const HS_CREEP = 0.2;    // 接近目標時的低速段速度
const CREEP_ZONE = 0.15; // 低速段距離
const DRUM_R = 0.11;     // 捲揚鼓半徑（只影響動畫轉速）
// --- 側移（Shift / Traverse）---
const SHIFT_SPEED = 0.8; // 側移速度
// --- 防墜（Fall prevention）---
const GUARD_TIME = 0.5;  // 防墜擋片開／關時間
const CLAW_TIME = 0.9;   // 夾爪開／合時間
// --- 高度 ---
const PORT_TOP = 1.02;   // Load Port 表面高度
const STB_TOP = H - 1.9;     // STB（軌道旁暫存架）表面高度
const STB_OFFSET = 1.1;  // STB 離軌道中心的側向距離
const STB_DWELL = 2400;   // FOUP 放在 STB 暫存的最長時間（秒，實際隨機 30%~100%）
const FOUP_OFF = 0.624;   // FOUP 原點（底部）到夾爪底面的距離：夾爪底部有凹槽（深 7.4 cm，vehicle.js carveGrip），FOUP 頂部 flange（0.660～0.686）整片在凹槽裡，FOUP 外殼頂部在夾爪底面下 2 cm
const UNIT_DY = 0.07;     // 模型的側移＋捲揚單元往上移一點，接到原本外殼的滑軌下面
const GRIP_REST = OHT_MODEL.meta.gripRest + UNIT_DY; // 夾爪收起位置（車體座標，照模型夾爪底面，約 -0.86）
// 捲揚要放多深才能把 FOUP 放到某個 Port 上
const hoistDepth = port => GRIP_REST - (port.top + FOUP_OFF - H);
// 取放前要先做 E84 交握的 Port：機台 Load Port、NTB、跨樓層 Lifter 的 LD（STB 是被動儲格，不用）
const e84Port = p => !!p && (p.owner.type === 'machine' || p.owner.type === 'ntb' || p.owner.type === 'lifter');

let xray = false;   // 透視模式
let VMAX = 3.5, speed = 2, procTime = 1500, paused = false, showLabels = true;
const waitByPri = [[0, 0], [0, 0], [0, 0]], cycleByPri = [[0, 0], [0, 0], [0, 0]];   // 各優先級的 [總秒數, 筆數]
let simTime = 0, completed = 0, waitSum = 0, waitN = 0, cycleSum = 0;
let jobSeq = 0, vehSeq = 0, foupSeq = 0;
const jobs = [], vehicles = [], ports = [], machines = [], logs = [];
let followed = null;

// 自動復歸：天車異常後先自己重試 AUTO_REC_TIME 秒，成功機率依異常碼（急停不會自動復歸）
const AUTO_REC_TIME = 6;
// 復歸上線（或手動切自動）後，天車先白燈待機 ONLINE_STANDBY 秒，之後才接任務／繼續跑（綠燈）
const ONLINE_STANDBY = 3;
// 0＝不會自動復歸：機台訊號問題（E-204）、碰撞（E-108）、跟貨物安全有關的取放異常、無法賦歸（E-109）
const AUTO_REC_P = { 'E-109': 0, 'E-105': 0.6, 'E-204': 0, 'E-205': 0, 'E-206': 0, 'E-106': 0.3, 'E-107': 0.2, 'E-108': 0, 'E-101': 0.5, 'E-102': 0.7, 'E-103': 0.6, 'E-201': 0, 'E-202': 0, 'E-203': 0 };

// 車輛維修區的捲揚機（Lifter）
const LIFT_HALF = 1.45;     // 跟著天車一起降下去的那段軌道長度的一半
const LIFT_LOW = 2.15;      // 降到底時天車（軌道）的高度：車底離地約 0.5 公尺，人員站著就能修
const LIFT_TIME = 20;       // 升／降一趟的秒數（實際的捲揚機很慢，安全第一）
const REPAIR_TIME = 120;    // 故障維修平均秒數（模擬用，已縮短）
const PM_TIME = 75;         // 定期保養平均秒數
const liftEase = l => l * l * (3 - 2 * l);                         // 起步、到底都慢慢的
const liftY = l => H - liftEase(l) * (H - LIFT_LOW);

// 開場 STB 佔用率；網址可用 ?stbFill=40 切回低負載。
const requestedStbFill = Number(new URLSearchParams(location.search).get('stbFill') ?? 98);
const STB_INITIAL_FILL = Number.isFinite(requestedStbFill) ? Math.max(0, Math.min(100, requestedStbFill)) : 98;
let storageWaitSum = 0, storageWaitCount = 0, bufferedNoTool = 0;   // bufferedNoTool：下一台機台沒空、改送儲格暫放的次數
// 閒置時降速（main.js gfxTick）：記錄最後一次滑鼠／鍵盤／觸控的時間；設定頁可以關掉（記在這台電腦的瀏覽器裡）
const IDLE = { ms: 15000, last: performance.now(), on: true };
try { IDLE.on = localStorage.getItem('ohtIdleSlow') !== '0'; } catch (e) {}
if (typeof addEventListener === 'function') ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, () => { IDLE.last = performance.now(); }, { passive: true, capture: true }));

;

// ===== network.js =====
// network.js — 軌道網路：4 個區塊（2×2），每個區塊是一套主幹線環＋Bay，區塊之間有連接線互相通車
//
// 佈局是參考一般晶圓廠 AMHS 的結構自行設計的通用版：
//   ・每個區塊：主幹線是一個長環線（北側直線往東、南側直線往西、兩端半圓），北側 5 條、南側 4 條 Bay
//   ・Bay：從主幹線分岔出去的細長迴圈，一條車道進去、轉 U 彎、另一條車道出來，再匯流回主幹線
//   ・左右相鄰的區塊：北側直線接到隔壁北側直線（往東）、南側直線接到隔壁南側直線（往西）
//   ・上下相鄰的區塊：區塊西端一條往南的連接線、東端一條往北的連接線
//   ・軌道是單向的：每段軌道（segment）都有起點節點與終點節點
// 位置的表示法：(segment, d) ＝ 在某一段軌道上、離該段起點 d 公尺

const ZONE_HALF = 44;     // 每個區塊主幹線直線段半長（直線從 cx-44 到 cx+44）
const MAIN_R = 2.5;       // 主幹線兩端半圓半徑（上下兩條直線相距 2 × MAIN_R）
const ZONE_GAP = 12;      // 左右兩個區塊主幹線直線末端之間的距離（連接線長度）
const ROW_GAP = 50;       // 上下兩排區塊主幹線中心線的距離
const BAY_W = 2.5;        // Bay 兩條車道離 Bay 中心線的距離（分岔到匯流 2×(BAY_W+BAY_R)：太短的話，在匯流點前等的車會擋住 Bay 入口，塞車時整圈卡死）
const BAY_R = 2.0;        // 從主幹線轉進／轉出 Bay 的彎道半徑（太小的話車身會掃到主幹線）
const LINK_R = 2.0;       // 上下區塊連接線的彎道半徑
const LINK_X = 40;        // 上下連接線離區塊中心的 x 距離（西端往南、東端往北；在最外側 Bay 的分岔／匯流點外面）
// 4 個區塊：A 西北、B 東北、C 西南、D 東南
const ZONES = [
  { name: 'A', cx: -(ZONE_HALF + ZONE_GAP / 2), zc: -ROW_GAP / 2 }, { name: 'B', cx: ZONE_HALF + ZONE_GAP / 2, zc: -ROW_GAP / 2 },
  { name: 'C', cx: -(ZONE_HALF + ZONE_GAP / 2), zc: ROW_GAP / 2 }, { name: 'D', cx: ZONE_HALF + ZONE_GAP / 2, zc: ROW_GAP / 2 },
];
// 每個區塊北側 5 條、南側 4 條 Bay（x 為相對區塊中心）；len ＝ Bay 深度（U 彎中心離主幹線中心線的距離）
// 上排區塊南側、下排區塊北側的 Bay 會伸進兩排之間的走道，所以比較短
// Bay 間距 16 m：機台是「直的」（窄面朝軌道、機身往後深 4.4 m），兩條相鄰 Bay 背對背的機台中間還留 0.9 m
const BAY_XS_N = [-32, -16, 0, 16, 32], BAY_XS_S = [-24, -8, 8, 24];
const BAY_LENS = { outer: [18, 22, 20, 22, 18], inner: [16, 19, 19, 16] };
const CROSS_DX = null;    // 區塊內南北捷徑離區塊中心的 x 距離（null ＝ 不設捷徑，原因見下面）

// ---------- 基本圖元：直線、圓弧 ----------
function line(x0, z0, x1, z1) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  return { len, curve: false, at: u => [x0 + (x1 - x0) * u / len, z0 + (z1 - z0) * u / len] };
}
function arc(cx, cz, r, a0, a1) {
  const len = r * Math.abs(a1 - a0);
  return { len, curve: true, at: u => { const a = a0 + (a1 - a0) * u / len; return [cx + r * Math.cos(a), cz + r * Math.sin(a)]; } };
}
// 一串圖元接成一條路徑：at(d) 位置、curveAt(d) 是否在彎道上
function chain(prims) {
  const len = prims.reduce((a, p) => a + p.len, 0);
  const find = d => { for (const p of prims) { if (d <= p.len) return [p, d]; d -= p.len; } const p = prims[prims.length - 1]; return [p, p.len]; };
  return { len, at: d => { const [p, u] = find(Math.max(0, d)); return p.at(u); }, curveAt: d => find(Math.max(0, d))[0].curve };
}

// ---------- 節點與軌道段 ----------
const nodes = [], segs = [];
const newNode = name => { const n = { id: nodes.length, name, in: [], out: [], def: null }; nodes.push(n); return n; };
function newSeg(path, from, to, kind, name) {
  const s = { id: segs.length, len: path.len, at: path.at, curveAt: path.curveAt, from, to, kind, name };
  segs.push(s); from.out.push(s); to.in.push(s);
  if (kind === 'main') from.def = s;                 // 沒有指定路線時，預設沿本區塊主幹線走
  else if (!from.def) from.def = s;
  return s;
}

// 區塊主幹線（一整圈）：從北側直線西端開始，往東 → 東端半圓 → 南側直線往西 → 西端半圓
function zoneMain(z) {
  const L = ZONE_HALF, R = MAIN_R, x = z.cx, c = z.zc;
  z.main = chain([
    line(x - L, c - R, x + L, c - R), arc(x + L, c, R, -Math.PI / 2, Math.PI / 2),
    line(x + L, c + R, x - L, c + R), arc(x - L, c, R, Math.PI / 2, 3 * Math.PI / 2),
  ]);
  z.sTop = wx => wx - (x - L);                                       // 北側直線上世界座標 wx 的里程
  z.sBot = wx => 2 * L + Math.PI * R + (x + L - wx);                 // 南側直線上
  z.marks = [];                                                      // 主幹線上的節點（之後依里程切段）
  z.mark = (s, name) => { const n = newNode(name); z.marks.push({ s, node: n }); return n; };
}

// Bay 迴圈的路徑（從主幹線分岔點到匯流點），北側／南側方向相反；x、zm 為世界座標
function bayPath(x, zm, len, north) {
  const w = BAY_W, r = BAY_R;
  if (north) {
    const z1 = zm - r, zEnd = zm - (len - MAIN_R);                  // zm ＝ 北側直線的 z
    return { branchX: x - w - r, mergeX: x + w + r, path: chain([
      arc(x - w - r, z1, r, Math.PI / 2, 0), line(x - w, z1, x - w, zEnd),
      arc(x, zEnd, w, Math.PI, 2 * Math.PI), line(x + w, zEnd, x + w, z1), arc(x + w + r, z1, r, Math.PI, Math.PI / 2),
    ]) };
  }
  const z1 = zm + r, zEnd = zm + (len - MAIN_R);                     // zm ＝ 南側直線的 z
  return { branchX: x + w + r, mergeX: x - w - r, path: chain([
    arc(x + w + r, z1, r, -Math.PI / 2, -Math.PI), line(x + w, z1, x + w, zEnd),
    arc(x, zEnd, w, 0, Math.PI), line(x - w, zEnd, x - w, z1), arc(x - w - r, z1, r, 0, -Math.PI / 2),
  ]) };
}

const bays = [], crosses = [], links = [];
ZONES.forEach(zoneMain);
ZONES.forEach((z, zi) => {
  const top = zi < 2;                                                 // 上排區塊
  let k = 0;
  BAY_XS_N.forEach((dx, i) => {
    const len = top ? BAY_LENS.outer[i] : [16, 19, 20, 19, 16][i];
    const p = bayPath(z.cx + dx, z.zc - MAIN_R, len, true);
    bays.push({ zone: z, name: z.name + (++k), x: z.cx + dx, len, north: true, ...p, maint: (zi === 0 && i === 0) || (zi === 3 && i === 4),   // 車輛維修區：A 區最西北角、D 區最東北角各一條
      branchNode: z.mark(z.sTop(p.branchX), `${z.name}${k}分岔`), mergeNode: z.mark(z.sTop(p.mergeX), `${z.name}${k}匯流`) });
  });
  BAY_XS_S.forEach((dx, i) => {
    const len = top ? BAY_LENS.inner[i] : [18, 22, 22, 18][i];
    const p = bayPath(z.cx + dx, z.zc + MAIN_R, len, false);
    bays.push({ zone: z, name: z.name + (++k), x: z.cx + dx, len, north: false, ...p,
      branchNode: z.mark(z.sBot(p.branchX), `${z.name}${k}分岔`), mergeNode: z.mark(z.sBot(p.mergeX), `${z.name}${k}匯流`) });
  });
  // 區塊內南北捷徑：Bay 每 16 公尺一條、每條佔 9 公尺，主幹線上找不到離所有分岔／匯流點夠遠的位置，
  // 太近的話剛轉進捷徑的車會跟剛轉進 Bay 的車撞在一起，所以區塊內不設捷徑（要回頭就走兩端半圓或連接線）
  if (CROSS_DX !== null) {
    const cx = z.cx + CROSS_DX;
    crosses.push({ zone: z, x: cx, zc: z.zc, branchNode: z.mark(z.sTop(cx), `${z.name}捷徑分岔`), mergeNode: z.mark(z.sBot(cx), `${z.name}捷徑匯流`) });
  }
});
// 左右相鄰區塊：北側直線末端 → 隔壁北側直線起點（往東）；隔壁南側直線末端 → 本區塊南側直線起點（往西）
[[0, 1], [2, 3]].forEach(([wi, ei]) => {
  const W = ZONES[wi], E = ZONES[ei], L = ZONE_HALF;
  links.push({ kind: 'east', from: W.mark(2 * L, `${W.name}→${E.name}出口`), to: E.mark(0, `${W.name}→${E.name}入口`),
    path: chain([line(W.cx + L, W.zc - MAIN_R, E.cx - L, E.zc - MAIN_R)]), name: `${W.name}→${E.name} 連接線` });
  links.push({ kind: 'west', from: E.mark(4 * L + Math.PI * MAIN_R, `${E.name}→${W.name}出口`), to: W.mark(2 * L + Math.PI * MAIN_R, `${E.name}→${W.name}入口`),
    path: chain([line(E.cx - L, E.zc + MAIN_R, W.cx + L, W.zc + MAIN_R)]), name: `${E.name}→${W.name} 連接線` });
});
// 上下相鄰區塊：西端從上排南側直線往南接到下排北側直線；東端從下排北側直線往北接到上排南側直線
[[0, 2], [1, 3]].forEach(([ni, si]) => {
  const N = ZONES[ni], S = ZONES[si], r = LINK_R;
  const xd = N.cx - LINK_X, zN = N.zc + MAIN_R, zS = S.zc - MAIN_R;            // 往南
  links.push({ kind: 'south', from: N.mark(N.sBot(xd + r), `${N.name}→${S.name}出口`), to: S.mark(S.sTop(xd + r), `${N.name}→${S.name}入口`),
    path: chain([arc(xd + r, zN + r, r, -Math.PI / 2, -Math.PI), line(xd, zN + r, xd, zS - r), arc(xd + r, zS - r, r, Math.PI, Math.PI / 2)]),
    name: `${N.name}→${S.name} 連接線` });
  const xu = N.cx + LINK_X;                                                     // 往北
  links.push({ kind: 'north', from: S.mark(S.sTop(xu - r), `${S.name}→${N.name}出口`), to: N.mark(N.sBot(xu - r), `${S.name}→${N.name}入口`),
    path: chain([arc(xu - r, zS - r, r, Math.PI / 2, 0), line(xu, zS - r, xu, zN + r), arc(xu - r, zN + r, r, 0, -Math.PI / 2)]),
    name: `${S.name}→${N.name} 連接線` });
});
// 依里程把每個區塊的主幹線切段
ZONES.forEach(z => {
  const marks = z.marks.sort((a, b) => a.s - b.s), M = z.main;
  marks.forEach((m, i) => {
    const n = marks[(i + 1) % marks.length];
    let len = n.s - m.s; if (len <= 0) len += M.len;
    const s0 = m.s, wrap = s => s0 + s >= M.len ? s0 + s - M.len : s0 + s;
    const sg = newSeg({ len, at: d => M.at(wrap(d)), curveAt: d => M.curveAt(wrap(d)) }, m.node, n.node, 'main', `${z.name} 區主幹線`);
    sg.zone = z;
  });
});
bays.forEach(b => { b.seg = newSeg(b.path, b.branchNode, b.mergeNode, 'bay', b.maint ? `Bay ${b.name}（車輛維修區）` : 'Bay ' + b.name); b.seg.zone = b.zone; b.seg.maint = !!b.maint; });
// 車輛維修區的捲揚機（Lifter）：在維修 Bay 進車道的正中間，把天車連同一小段軌道一起放到地面
const LIFTERS = bays.filter(b => b.maint).map((b, i) => ({ no: i + 1, name: `維修區 ${i + 1}`, bay: b, seg: b.seg,
  d: Math.PI / 2 * BAY_R + (b.len - MAIN_R - BAY_R) / 2, lat: 0, top: 0, busy: null, rail: 0 }));
const onLifter = (sg, d, r) => LIFTERS.some(L => L.seg === sg && Math.abs(d - L.d) < r);
crosses.forEach(c => { c.seg = newSeg(chain([arc(c.x, c.zc, MAIN_R, -Math.PI / 2, Math.PI / 2)]), c.branchNode, c.mergeNode, 'cross', `${c.zone.name} 區捷徑`); c.seg.zone = c.zone; });
// 跨樓層 Lifter 的迴轉支線：跟 A→C 連接線合成一個橢圓。天車在南端分岔、迴轉 180° 往北經過 Lifter 的 B1、C1，
//   再從北端迴轉 180° 匯流回連接線。取放貨的車停在支線上，不擋連接線。
//   匯流點在分岔點上游，所以要回頭再進一次 Lifter 繞一圈橢圓就到；共用那段（zIn - zTop）要夠長，出來的車才來得及換手直行
const LIFTER_SPUR = { r: 3, zIn: 5, zTop: -7 };                        // r 兩端半圓半徑、zIn 南端分岔點、zTop 北端匯流點（世界 z）
let lifterSpur = null;                                                 // { seg, x ＝ 經過 Lifter 那段直線的 x }
function linkWithSpur(l, x0, zStart) {
  const { r, zIn, zTop } = LIFTER_SPUR, x1 = x0 - 2 * r;
  const cut = (a, b) => ({ len: b - a, at: d => l.path.at(a + d), curveAt: d => l.path.curveAt(a + d) });
  const q = LINK_R * Math.PI / 2, dIn = q + zTop - zStart, dOut = q + zIn - zStart;   // 匯流點、分岔點在原本連接線上的里程
  const nIn = newNode('Lifter 支線匯流'), nOut = newNode('Lifter 支線分岔');
  l.seg = newSeg(cut(0, dIn), l.from, nIn, 'link', l.name); l.seg.through = true;   // 匯流點上直行的那條（不裝三角凸塊）
  newSeg(cut(dIn, dOut), nIn, nOut, 'link', l.name);
  newSeg(cut(dOut, l.path.len), nOut, l.to, 'link', l.name);             // 直行的要比支線先建（分岔點的預設路線）
  const seg = newSeg(chain([
    arc(x0 - r, zIn, r, 0, Math.PI), line(x1, zIn, x1, zTop), arc(x0 - r, zTop, r, Math.PI, 2 * Math.PI),
  ]), nOut, nIn, 'spur', 'Lifter 迴轉支線');
  lifterSpur = { seg, x: x1 };
}
links.forEach(l => {
  if (l.name.startsWith('A→C')) linkWithSpur(l, ZONES[0].cx - LINK_X, ZONES[0].zc + MAIN_R + LINK_R);
  else l.seg = newSeg(l.path, l.from, l.to, 'link', l.name);
});
const mainSegs = segs.filter(s => s.kind === 'main');
const mergeNodes = nodes.filter(n => n.in.length > 1);
const MAIN_LEN = mainSegs.reduce((a, s) => a + s.len, 0);
const CROSS_X = crosses.map(c => c.x);

// ---------- 最短路徑（Floyd–Warshall）----------
// 軌道封鎖（seg.blocked）時要重算，被封鎖的段當成不存在
const N_ = nodes.length, DIST = [], NEXT = [];
for (let i = 0; i < N_; i++) { DIST.push(new Array(N_)); NEXT.push(new Array(N_)); }
function computeRoutes() {
  for (let i = 0; i < N_; i++) { DIST[i].fill(Infinity); NEXT[i].fill(null); DIST[i][i] = 0; }
  segs.forEach(s => { if (!s.blocked && s.len < DIST[s.from.id][s.to.id]) { DIST[s.from.id][s.to.id] = s.len; NEXT[s.from.id][s.to.id] = s; } });
  for (let k = 0; k < N_; k++) { const Dk = DIST[k]; for (let i = 0; i < N_; i++) { const Di = DIST[i], dik = Di[k]; if (dik === Infinity) continue; const Ni = NEXT[i];
    for (let j = 0; j < N_; j++) { const v = dik + Dk[j]; if (v < Di[j]) { Di[j] = v; Ni[j] = Ni[k]; } } } }
}
computeRoutes();
// 沒有指定路線時的下一段：預設主幹線；被封鎖就改走其他沒封鎖的出口
function nextDefault(seg) {
  const n = seg.to;
  if (n.def && !n.def.blocked) return n.def;
  return n.out.find(s => !s.blocked) || n.def;
}
// 從節點 a 走到節點 b 要經過哪些軌道段
function segPath(a, b) { const out = []; let n = a; while (n !== b) { const s = NEXT[n.id][b.id]; if (!s) return null; out.push(s); n = s.to; } return out; }

// 某段軌道上 d 處的姿態：位置、行進方向、天車座標轉角 th、側向單位向量 N（天車座標 +z）
function frameAt(seg, d) {
  const [x, z] = seg.at(d);
  let [x2, z2] = seg.at(Math.min(seg.len, d + 0.05)), dx = x2 - x, dz = z2 - z;
  if (Math.hypot(dx, dz) < 1e-6) { const [x0, z0] = seg.at(Math.max(0, d - 0.05)); dx = x - x0; dz = z - z0; }
  const l = Math.hypot(dx, dz) || 1, tx = dx / l, tz = dz / l;
  return { x, z, tx, tz, th: Math.atan2(-tz, tx), nx: -tz, nz: tx };
}

// ---------- 天車在軌道網路上的位置工具 ----------
// 天車位置：v.seg（目前軌道段）、v.d（離段起點距離）、v.prevSeg（上一段）、v.route（之後要走的軌道段）
// 沿天車前方路線列出接下來的軌道段：[{ seg, off }]，off ＝ 該段起點離天車的距離（第一段為負）
// Manual selection uses the same next segment for preview, spacing and movement.
function manualNext(seg, v) {
  const n = seg.to;
  if (n.out.length <= 1) return n.out[0] || null;
  if (v.handSw || v.hf !== v.hr) return null;
  return v.hf === 'down' ? n.out.find(s => s !== n.def && !s.blocked) || null : n.def && !n.def.blocked ? n.def : null;
}
function manualForwardRoom(v) {
  let room = v.seg.len - v.d, seg = v.seg;
  while (room < LOOK) {
    const next = manualNext(seg, v);
    if (!next || next.blocked) return Math.max(0, room - BOGIE_X - OHT_TRAVEL.guideStart - OHT_TRAVEL.guideMargin);
    seg = next; room += seg.len;
  }
  return Infinity;
}
function pathAhead(v, maxDist) {
  const out = [{ seg: v.seg, off: -v.d }];
  let off = v.seg.len - v.d, seg = v.seg, i = 0;
  while (off < maxDist) { seg = v.manual ? manualNext(seg, v) : i < v.route.length ? v.route[i++] : nextDefault(seg); if (!seg || (v.manual && seg.blocked)) break; out.push({ seg, off }); off += seg.len; }
  return out;
}
// 天車前方（off > 0）或後方（off < 0）某距離處的 [段, 段內距離]
function locAlong(v, off, pa) {
  if (off < 0) {
    const d = v.d + off;
    if (d >= 0 || !v.prevSeg) return [v.seg, Math.max(0, d)];
    return [v.prevSeg, Math.max(0, v.prevSeg.len + d)];
  }
  pa = pa || pathAhead(v, off + 0.1);
  for (let i = pa.length - 1; i >= 0; i--) if (off >= pa[i].off) return [pa[i].seg, Math.min(pa[i].seg.len, off - pa[i].off)];
  return [v.seg, v.d];
}
const pointAlong = (v, off, pa) => { const [s, d] = locAlong(v, off, pa); return s.at(d); };

// ---------- 分岔／匯流處要讓開多遠（開場時用車身矩形實際算，換佈局也會自動正確）----------
const BODY_HL = 1.12, BODY_HW = 0.53;   // 車身半長（含前後防撞板）、半寬
function bodyAt(seg, d) { const f = frameAt(seg, Math.max(0, Math.min(seg.len, d))); return { x: f.x, z: f.z, a: [f.tx, f.tz], b: [f.nx, f.nz] }; }
function bodiesOverlap(A, B, m = 0.08) {
  if (Math.abs(A.x - B.x) > 3 || Math.abs(A.z - B.z) > 3) return false;
  const hl = BODY_HL + m, hw = BODY_HW + m, dx = A.x - B.x, dz = A.z - B.z;
  for (const R of [A, B]) for (const ax of [R.a, R.b]) {
    const pa = hl * Math.abs(A.a[0] * ax[0] + A.a[1] * ax[1]) + hw * Math.abs(A.b[0] * ax[0] + A.b[1] * ax[1]);
    const pb = hl * Math.abs(B.a[0] * ax[0] + B.a[1] * ax[1]) + hw * Math.abs(B.b[0] * ax[0] + B.b[1] * ax[1]);
    if (Math.abs(dx * ax[0] + dz * ax[1]) > pa + pb) return false;
  }
  return true;
}
// 從某段起點往前 d 公尺（超過就沿預設下一段走）；從某段終點往回 d 公尺（超過就走回上一段）
function fwdPos(seg, d) { while (d > seg.len && seg.to.def) { d -= seg.len; seg = seg.to.def; } return bodyAt(seg, d); }
function backPos(seg, d) {
  while (d > seg.len && seg.from.in.length) { d -= seg.len; seg = seg.from.in.find(s => s.kind === 'main') || seg.from.in[0]; }
  return bodyAt(seg, seg.len - d);
}
// 分岔：天車走 own 這條分支時，另一條分支 sib 上前 clr 公尺內的車會跟自己車身重疊 → 要當成前車
nodes.forEach(n => {
  n.clr = new Map();
  if (n.out.length < 2) return;
  for (const own of n.out) for (const sib of n.out) if (own !== sib) {
    let clr = 0;
    for (let ds = 0; ds <= 10; ds += 0.1) {
      const S = fwdPos(sib, ds);
      for (let d0 = 0; d0 <= 8; d0 += 0.2) if (bodiesOverlap(S, fwdPos(own, d0))) { clr = ds; break; }
    }
    n.clr.set(own.id + '>' + sib.id, clr > 0 ? clr + 0.4 : 0);
  }
});
// 匯流：從 inSeg 進來、沒拿到鎖的車要停在離匯流點多遠，才不會跟另一條支線過來的車（或剛通過匯流點的車）重疊
nodes.forEach(n => {
  n.hold = new Map();
  if (n.in.length < 2) return;
  for (const a of n.in) {
    let need = 0;
    for (const b of n.in) if (b !== a) {
      const others = [];
      for (let db = 0; db <= 8; db += 0.2) others.push(backPos(b, db));
      for (let df = 0; df <= 6; df += 0.2) others.push(fwdPos(n.def || n.out[0], df));
      for (let da = 12; da >= 0; da -= 0.1) { const A = backPos(a, da); if (others.some(o => bodiesOverlap(A, o))) { need = Math.max(need, da); break; } }
    }
    n.hold.set(a.id, Math.max(2.5, need + 0.6));
  }
});
const MAX_HOLD = Math.max(...nodes.flatMap(n => [...n.hold.values()]), 0);

;

// ===== scene.js =====
// scene.js — Three.js 場景、相機、燈光、地板，以及共用的建模工具（mat / box / makeLabel）

// ================== 場景 ==================
const app = document.getElementById('app');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f1419);
scene.fog = new THREE.Fog(0x0f1419, 260, 520);
// ================== 畫質 ==================
// 沒有獨立顯卡（內顯）的電腦會卡：自動偵測顯示卡，內顯一開始就用「標準」；
// 「自動」模式下如果實際每秒畫面數還是太低，會再往下降一級。也可以在「控制」分頁手動選。
const GFX_LEVELS = {
  high: { name: '高',   pr: 2,    shadow: 4096, soft: true,  every: 1, lod: 45, fps: 0 },    // 陰影每幀更新、完整細節
  mid:  { name: '標準', pr: 1.25, shadow: 2048, soft: false, every: 3, lod: 30, fps: 0 },    // 解析度、陰影降一級，陰影每 3 幀更新
  low:  { name: '省電', pr: 1,    shadow: 0,    soft: false, every: 0, lod: 18, fps: 30 },   // 關陰影、近看細節範圍縮小、最多 30 FPS
};
const GFX = (() => {
  let pref = 'auto'; try { pref = localStorage.getItem('ohtGfx') || 'auto'; } catch (e) {}
  if (pref !== 'auto' && pref !== 'real' && !GFX_LEVELS[pref]) pref = 'auto';
  let gpu = '', weak = false;
  if (!BENCH) try {
    const gl = document.createElement('canvas').getContext('webgl'), ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    weak = /Intel|UHD|Iris|HD Graphics|Microsoft Basic|SwiftShader|llvmpipe|Mali|Adreno|PowerVR|Radeon\(TM\) Graphics|Radeon Graphics|Vega \d/i.test(gpu)
      && !/RTX|GTX|Quadro|Radeon RX|Radeon Pro|Arc\(TM\) A|Arc A/i.test(gpu);
    const lc = gl && gl.getExtension('WEBGL_lose_context'); if (lc) lc.loseContext();
  } catch (e) {}
  return { pref, gpu, weak, level: pref === 'auto' ? (weak ? 'mid' : 'high') : pref === 'real' ? 'high' : pref,   // real＝「高」再加上擬真（realistic.js）
    lod: 45, fps: 0, drops: 0 };
})();
// 比較實驗（背景執行）不需要畫面：用一個什麼都不畫的假 renderer，省掉 WebGL
const renderer = BENCH ? { domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render() {}, shadowMap: {}, capabilities: { getMaxAnisotropy: () => 1 } }
  : new THREE.WebGLRenderer({ antialias: !GFX.weak && GFX.level === 'high', powerPreference: 'high-performance' });   // 反鋸齒在內顯上很吃效能
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;   // 陰影由主迴圈依畫質決定多久更新一次
app.appendChild(renderer.domElement);

const camera = new THREE.PerspectiveCamera(45, 1, 0.25, 900);   // near 不要太小：深度精度才夠，重疊的面比較不會閃
const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;
// 回到全廠俯瞰：平常慢慢飛回去（walk.js 的 orbitFly）；剛開啟網頁時直接設定
function resetView(instant) {
  const cam = new THREE.Vector3(-18, 145, 145), tgt = new THREE.Vector3(0, 1, 2);
  if (instant) { camera.position.copy(cam); controls.target.copy(tgt); } else orbitFly(cam, tgt);
}
resetView(true);
function resize() { const w = app.clientWidth, h = app.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
window.addEventListener('resize', resize); resize();

const hemi = new THREE.HemisphereLight(0xffffff, 0x2a3440, 0.75);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 0.85);
sun.position.set(25, 60, 20); sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -108, right: 108, top: 58, bottom: -58, near: 1, far: 170 });
sun.shadow.bias = -0.0002; sun.shadow.normalBias = 0.02;                   // 減少陰影紋路（shadow acne）
scene.add(sun); scene.add(sun.target);
// 陰影範圍跟著「畫面看得到的地方」：把畫面四周（和中間幾條線）投到地板和天車高度，
// 換算到太陽的座標，取包住它們的方塊當陰影範圍，再夾在廠房範圍裡。
// 原本只以鏡頭看的中心點為圓心取一個正方形：斜著看整個廠房時，畫面遠處、角落超出那個方塊，影子就整片不見。
// 範圍大小一段一段跳（2 的次方）、中心點對齊陰影貼圖的像素格，平移、縮放時陰影邊緣才不會一直閃。
const SUN_DIR = new THREE.Vector3(25, 60, 20).normalize();
const _sr = new THREE.Vector3(), _su = new THREE.Vector3(), _sc = new THREE.Vector3();
_sr.crossVectors(SUN_DIR, new THREE.Vector3(0, 1, 0)).normalize(); _su.crossVectors(_sr, SUN_DIR).normalize();
const _ray = new THREE.Vector3(), _hit = new THREE.Vector3();
function fitShadow() {
  if (!sun.castShadow || BENCH) return;
  camera.updateMatrixWorld();
  const fx = FLOOR_W / 2, z0 = FLOOR_Z - FLOOR_D / 2, z1 = FLOOR_Z + FLOOR_D / 2;
  let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
  const add = p => { const a = p.dot(_sr), b = p.dot(_su); if (a < minA) minA = a; if (a > maxA) maxA = a; if (b < minB) minB = b; if (b > maxB) maxB = b; };
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    if (i > 0 && i < 4 && j > 0 && j < 4 && !(i === 2 && j === 2)) continue;          // 畫面外框＋中心
    _ray.set(i / 2 - 1, j / 2 - 1, 0.5).unproject(camera).sub(camera.position).normalize();
    for (const y of [0, 11]) {                                                        // 地板、天花板（軌道和天車的高度）
      let t = _ray.y < -1e-4 ? (y - camera.position.y) / _ray.y : 400;
      if (!(t > 0)) t = 400; t = Math.min(t, 400);
      _hit.copy(camera.position).addScaledVector(_ray, t);
      _hit.x = Math.max(-fx, Math.min(fx, _hit.x)); _hit.z = Math.max(z0, Math.min(z1, _hit.z)); _hit.y = Math.max(0, Math.min(11, _hit.y));
      add(_hit);
    }
  }
  const need = Math.max(maxA - minA, maxB - minB) / 2 + 4;                          // 邊緣多留 4 m（高的東西影子會拉長）
  const half = Math.min(128, Math.max(24, Math.pow(2, Math.ceil(Math.log2(need)))));
  const texel = 2 * half / sun.shadow.mapSize.x;
  const a = Math.round((minA + maxA) / 2 / texel) * texel, b = Math.round((minB + maxB) / 2 / texel) * texel, c = controls.target.dot(SUN_DIR);
  _sc.copy(_sr).multiplyScalar(a).addScaledVector(_su, b).addScaledVector(SUN_DIR, c);
  sun.target.position.copy(_sc); sun.position.copy(_sc).addScaledVector(SUN_DIR, 120);
  sun.target.updateMatrixWorld();
  const cam = sun.shadow.camera;
  if (cam.right !== half) { cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half; cam.far = 260; cam.updateProjectionMatrix(); }
}

function applyGfx(level, why) {
  const L = GFX_LEVELS[level]; if (!L) return; GFX.level = level; GFX.lod = L.lod;
  if (BENCH) return;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, L.pr)); resize();
  const wasShadow = sun.castShadow, wasSoft = renderer.shadowMap.type === THREE.PCFSoftShadowMap;
  sun.castShadow = L.shadow > 0;
  if (L.shadow && sun.shadow.mapSize.x !== L.shadow) { sun.shadow.mapSize.set(L.shadow, L.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
  renderer.shadowMap.type = L.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  if (wasShadow !== sun.castShadow || wasSoft !== L.soft)                      // 陰影開關、種類改了：材質要重新編譯
    scene.traverse(o => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.needsUpdate = true); });
  renderer.shadowMap.needsUpdate = true;
  scene.traverse(o => { if (o.isInstancedMesh && o.material && o.material.userData && o.material.userData.fineDetail) o.visible = level === 'high'; });   // 軌道外側溝槽等細節：只在「高」畫質畫
  if (why && typeof log === 'function') log(why);
  const sel = document.getElementById('gfxLevel'); if (sel) sel.value = GFX.pref;
}

// ================== 寫實光影 ==================
// 瀏覽器裡沒辦法對整座廠做即時光線追蹤；這裡用「環境反射＋電影色調」接近那個效果：
//   ・環境光貼圖（RoomEnvironment：一間有燈的白色房間，先算好模糊程度）→ 金屬、玻璃、烤漆面有柔和的反射和環境光，暗面不會死黑
//   ・ACES 電影色調：亮的地方不會一片死白、顏色層次比較自然
//   ・環境反射強度壓在 0.25（不然整廠白得像過曝），半球光、太陽光跟著調；指示燈、標籤（MeshBasic）不套色調，顏色維持鮮豔
const REAL = { on: true, env: null, seen: new WeakSet() };
try { REAL.on = localStorage.getItem('ohtRealLight') !== '0'; } catch (e) {}
function realLightSweep(force) {                                    // 新建的材質（模型載入、FOUP 換外形…）也要套到
  if (BENCH) return;
  scene.traverse(o => { const ms = o.material; if (!ms) return; (Array.isArray(ms) ? ms : [ms]).forEach(m => {
    if (REAL.seen.has(m) && !force) return; REAL.seen.add(m);
    if (m.isMeshStandardMaterial) m.envMapIntensity = 0.25;
    else if ((m.isMeshBasicMaterial || m.isSpriteMaterial) && m.toneMapped) { m.toneMapped = false; m.needsUpdate = true; }
    if (force) m.needsUpdate = true; }); });
}
function applyRealLight(on) {
  REAL.on = on; if (BENCH) return;
  if (on && !REAL.env && THREE.RoomEnvironment) { const pm = new THREE.PMREMGenerator(renderer); REAL.env = pm.fromScene(new THREE.RoomEnvironment(), 0.04).texture; pm.dispose(); }
  const real = on && !!REAL.env;
  scene.environment = real ? REAL.env : null;
  renderer.toneMapping = real ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping; renderer.toneMappingExposure = 0.9;
  hemi.intensity = real ? 0.55 : 0.75; sun.intensity = real ? 1.0 : 0.85;
  realLightSweep(true); renderer.shadowMap.needsUpdate = true;       // 色調改了：材質要重新編譯
}
if (!BENCH) setInterval(() => { if (REAL.on) realLightSweep(false); }, 2000);

const mat = (color, o = {}) => new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.55, metalness: 0.15 }, o));
function box(w, h, d, color, o) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), color instanceof THREE.Material ? color : mat(color, o));
  m.castShadow = true; m.receiveShadow = true; return m;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function makeLabel(text, { bg = 'rgba(15,20,28,.85)', fg = '#e6edf3', scale = 1, w = 256 } = {}) {
  const FONT = px => `bold ${px}px system-ui, "Microsoft JhengHei", sans-serif`;
  const c = document.createElement('canvas'), ctx = c.getContext('2d');
  ctx.font = FONT(34);
  w = Math.max(w, Math.ceil(ctx.measureText(String(text)).width) + 44);  // 底框寬度跟著文字長度：字比較長時加寬，不會被切掉
  c.width = w; c.height = 72;
  const tex = new THREE.CanvasTexture(c); tex.minFilter = THREE.LinearFilter;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(2.4 * scale * w / 256, 0.675 * scale, 1);
  sp.userData.draw = t => {
    ctx.clearRect(0, 0, w, 72); ctx.fillStyle = bg; roundRect(ctx, 4, 4, w - 8, 64, 14); ctx.fill();
    let px = 34; ctx.font = FONT(px);
    while (px > 16 && ctx.measureText(t).width > w - 36) ctx.font = FONT(--px);   // 之後換成更長的字：縮小字體塞進底框
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t, w / 2, 38); tex.needsUpdate = true;
  };
  sp.userData.draw(text); return sp;
}
const labels = [];

// 地板（高架地板）
const FLOOR_W = 212, FLOOR_D = 112, FLOOR_Z = 0;
const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W, FLOOR_D), mat(0x39424d, { roughness: 0.9 }));
floor.rotation.x = -Math.PI / 2; floor.position.z = FLOOR_Z; floor.receiveShadow = true; scene.add(floor);
const grid = new THREE.GridHelper(FLOOR_W, FLOOR_W, 0x4a5561, 0x434d58); grid.position.set(0, 0.01, FLOOR_Z);
grid.scale.z = FLOOR_D / FLOOR_W; scene.add(grid);

// 透視模式：把外殼材質變半透明，看得到裡面的機構
function setXrayMat(m, on) {
  m.transparent = on; m.opacity = on ? 0.18 : 1; m.depthWrite = !on; m.needsUpdate = true;
}

// ================== 合併靜態物件（場景大時減少繪圖次數，才不會卡）==================
// 把很多小幾何（各自有位置、顏色）合併成一個幾何，顏色存在頂點上
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _v3 = new THREE.Vector3(), _s3 = new THREE.Vector3();
// 平滑法線：把相鄰、夾角小於 deg 度的面法線平均起來，圓角、弧面看起來就是光滑的，不會一格一格（不增加面數）
function smoothNormals(geo, deg = 45) {
  const g = geo.index ? geo.toNonIndexed() : geo, pos = g.attributes.position, n = pos.count, cos = Math.cos(deg * Math.PI / 180);
  const fn = new Float32Array(n * 3), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    b.sub(a); c.sub(a); b.cross(c).normalize();
    for (let k = 0; k < 3; k++) { fn[(i + k) * 3] = b.x; fn[(i + k) * 3 + 1] = b.y; fn[(i + k) * 3 + 2] = b.z; }
  }
  const groups = new Map();
  for (let i = 0; i < n; i++) { const k = `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); }
  const out = new Float32Array(n * 3);
  for (const list of groups.values()) for (const i of list) {
    let x = 0, y = 0, z = 0;
    for (const j of list) if (fn[i * 3] * fn[j * 3] + fn[i * 3 + 1] * fn[j * 3 + 1] + fn[i * 3 + 2] * fn[j * 3 + 2] >= cos) { x += fn[j * 3]; y += fn[j * 3 + 1]; z += fn[j * 3 + 2]; }
    const l = Math.hypot(x, y, z) || 1; out[i * 3] = x / l; out[i * 3 + 1] = y / l; out[i * 3 + 2] = z / l;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(out, 3)); return g;
}
function makeBatch() {
  const items = [];
  const api = {
    // 加一個幾何：在群組 g 的區域座標 (x,y,z)，可轉角 ry、垂直縮放 sy；g 為 null 表示世界座標
    add(geo, color, g, x, y, z, ry = 0, sy = 1) {
      const m = new THREE.Matrix4().compose(_v3.set(x, y, z), _q.setFromEuler(_e.set(0, ry, 0)), _s3.set(1, sy, 1));
      if (g) { g.updateMatrixWorld(true); m.premultiply(g.matrixWorld); }
      items.push([geo, m, new THREE.Color(color)]);
    },
    geometry() {
      let n = 0;
      const parts = items.map(([geo, m, c]) => { const g2 = geo.index ? geo.toNonIndexed() : geo.clone(); g2.applyMatrix4(m); n += g2.attributes.position.count; return [g2, c]; });
      const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
      let o = 0;
      parts.forEach(([g2, c]) => {
        const cnt = g2.attributes.position.count;
        pos.set(g2.attributes.position.array, o * 3); nor.set(g2.attributes.normal.array, o * 3);
        for (let i = 0; i < cnt; i++) { col[(o + i) * 3] = c.r; col[(o + i) * 3 + 1] = c.g; col[(o + i) * 3 + 2] = c.b; }
        o += cnt; g2.dispose();
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      return geo;
    },
    build(material, cast = true) {
      const mesh = new THREE.Mesh(api.geometry(), material);
      mesh.castShadow = cast; mesh.receiveShadow = true; scene.add(mesh); return mesh;
    },
  };
  return api;
}
const vcMat = (o = {}) => mat(0xffffff, Object.assign({ vertexColors: true }, o));

// 很多顆指示燈合併成一個 InstancedMesh；每顆燈給一個「假材質」{ emissive, emissiveIntensity }，
// 程式照常改它的顏色，每幀再用 sync() 把顏色寫進 InstancedMesh
const ledBanks = [], LED_OFF = new THREE.Color(0x2b323a), _lc = new THREE.Color();
function makeLedBank(geo) {
  const list = [];
  const bank = {
    add(g, x, y, z) {
      g.updateMatrixWorld(true);
      const led = { emissive: new THREE.Color(0), emissiveIntensity: 0, m: new THREE.Matrix4().makeTranslation(x, y, z).premultiply(g.matrixWorld) };
      list.push(led); return led;
    },
    build() {
      bank.im = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xffffff }), Math.max(1, list.length));
      bank.im.frustumCulled = false;   // three.js r128 的 InstancedMesh 只用原點附近的包圍球判斷要不要畫，地圖大時會整批消失
      list.forEach((l, i) => { bank.im.setMatrixAt(i, l.m); bank.im.setColorAt(i, LED_OFF); });
      scene.add(bank.im);
    },
    sync() {
      if (!bank.im) return;
      list.forEach((l, i) => {
        if (l.emissiveIntensity < 0.05) _lc.copy(LED_OFF); else _lc.copy(l.emissive).multiplyScalar(Math.min(1.3, 0.35 + l.emissiveIntensity * 0.6));
        bank.im.setColorAt(i, _lc);
      });
      if (bank.im.instanceColor) bank.im.instanceColor.needsUpdate = true;
    },
  };
  ledBanks.push(bank); return bank;
}

;

// ===== travel_mechanism.js =====
// Shared photo-based travel mechanism. Dimensions are illustrative, not measured equipment data.
const OHT_TRAVEL = Object.freeze({ scale:.52, base:-.122, wheelRadius:.205*.52,
  railTop:.302, railInside:.284, guideStart:.65, guideLength:1.30, guideMargin:.15 });
const OHTTravelModel = (() => {
 const T=THREE;
 const material=(color,metalness,roughness)=>new T.MeshStandardMaterial({color,metalness,roughness});
 const metal=material(0xabb2b8,.50,.42),dark=material(0x24272c,.20,.55),rubber=material(0xe4dfcb,0,.70),hub=material(0xb9c1c7,.65,.27),wire=material(0x202328,0,.8);
 function mesh(parent,geo,mat,x=0,y=0,z=0){const o=new T.Mesh(geo,mat);o.position.set(x,y,z);parent.add(o);return o}
 const box=(p,w,h,d,m,x=0,y=0,z=0)=>mesh(p,new T.BoxGeometry(w,h,d),m,x,y,z);
 function beam(p,a,b,w,d,m){const va=new T.Vector3(...a),vb=new T.Vector3(...b),o=box(p,w,va.distanceTo(vb),d,m);o.position.copy(va).add(vb).multiplyScalar(.5);o.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),vb.sub(va).normalize());return o}
 function bolt(p,x,y,z,axis='y'){
  const group=new T.Group();group.position.set(x,y,z);p.add(group);if(axis==='z')group.rotation.x=Math.PI/2;if(axis==='x')group.rotation.z=Math.PI/2;
  mesh(group,new T.CylinderGeometry(.018,.018,.003,24),hub);
  const shape=new T.Shape();shape.absarc(0,0,.013,0,Math.PI*2,false);const hole=new T.Path();for(let i=0;i<6;i++){const a=-i*Math.PI/3;const x=Math.cos(a)*.006,z=Math.sin(a)*.006;i?hole.lineTo(x,z):hole.moveTo(x,z)}hole.closePath();shape.holes.push(hole);
  const geo=new T.ExtrudeGeometry(shape,{depth:.011,bevelEnabled:true,bevelSize:.001,bevelThickness:.001,bevelSegments:1,curveSegments:12});geo.rotateX(-Math.PI/2);mesh(group,geo,hub,0,.001,0);
 }
 function plate(p,points,depth,x,y,z){const shape=new T.Shape();points.forEach(([a,b],i)=>i?shape.lineTo(a,b):shape.moveTo(a,b));shape.closePath();const geo=new T.ExtrudeGeometry(shape,{depth,bevelEnabled:true,bevelSize:.004,bevelThickness:.003,bevelSegments:2});return mesh(p,geo,metal,x,y,z)}
 function cable(p,points,r=.005){const curve=new T.CatmullRomCurve3(points.map(v=>new T.Vector3(...v)));return mesh(p,new T.TubeGeometry(curve,28,r,8,false),wire)}
 function wheel(p,r,width,x,y,z,axis,role){const group=new T.Group();group.position.set(x,y,z);p.add(group);if(axis==='x')group.rotation.z=Math.PI/2;
  const tire=[new T.Vector2(0,-width/2)];for(let j=0;j<=6;j++){const a=j*Math.PI/12;tire.push(new T.Vector2(r*.91+r*.09*Math.sin(a),-width/2+width*.12*(1-Math.cos(a))))}tire.push(new T.Vector2(r,width*.38));for(let j=6;j>=0;j--){const a=j*Math.PI/12;tire.push(new T.Vector2(r*.91+r*.09*Math.sin(a),width/2-width*.12*(1-Math.cos(a))))}
  tire.push(new T.Vector2(0,width/2));
  mesh(group,new T.LatheGeometry(tire,56),rubber);
  for(const sign of [-1,1]){
   // Shallow dished metal insert, recessed bearing and flush solid axle cap.
   const dish=[new T.Vector2(r*.36,-.006),new T.Vector2(r*.48,-.006),new T.Vector2(r*.68,.002),new T.Vector2(r*.70,.008),new T.Vector2(r*.56,.008),new T.Vector2(r*.42,-.001),new T.Vector2(r*.36,-.001)];
   const insert=mesh(group,new T.LatheGeometry(dish,56),hub,0,sign*(width/2-.002),0);if(sign<0)insert.rotation.x=Math.PI;
   mesh(group,new T.CylinderGeometry(r*.37,r*.37,.008,40),dark,0,sign*(width/2-.003),0);
   mesh(group,new T.CylinderGeometry(r*.28,r*.28,.010,32),metal,0,sign*(width/2+.002),0);
  }
  for(const sign of [-1,1]){
   for(const rr of [.43,.57]){const race=mesh(group,new T.TorusGeometry(r*rr,r*.018,8,48),hub,0,sign*(width/2+.008),0);race.rotation.x=Math.PI/2}
   for(let i=0;i<8;i++){const a=i*Math.PI/4;mesh(group,new T.SphereGeometry(r*.055,8,6),hub,Math.cos(a)*r*.48,sign*(width/2+.008),Math.sin(a)*r*.48)}
  }
  if(axis==='x'||role){
   // Axle orientation stays fixed; only the inner rotor spins around its local axle.
   // 走行輪（有動力）、下導輪（沒動力，貼著軌道下緣被帶著轉）、換手輪（碰到導軌才轉）都各自可以轉
   const rotor=new T.Group();rotor.userData.role=role||'travelWheel';rotor.userData.r=r;rotor.userData.side=Math.sign(x)||1;
   for(const child of [...group.children])rotor.add(child);
   group.add(rotor);
  }
  return group;
 }
 const all=new T.Group();const carriers=[],units=[],rail=new T.Group();
 function unit(z){const u=new T.Group();u.position.z=z;all.add(u);units.push(u);
  // Bearing frame and hollow base with mounting screws.
  for(const x of [-.35,.35])box(u,.07,.065,.65,metal,x,.08,0);
  for(const zz of [-.29,.29]){box(u,.77,.065,.06,metal,0,.08,zz);for(const x of [-.31,0,.31])bolt(u,x,.12,zz)}
  // Central drive motor points along travel direction; it remains fixed during switching.
  const motor=mesh(u,new T.CylinderGeometry(.13,.13,.34,32),dark,0,.26,-.10);motor.rotation.x=Math.PI/2;
  const flange=mesh(u,new T.CylinderGeometry(.15,.15,.05,32),metal,0,.26,.08);flange.rotation.x=Math.PI/2;
  box(u,.17,.15,.13,dark,0,.26,-.30);
  // End cap, terminal connector, machined gearbox and front mounting plate.
  for(const zz of [-.275,.085]){const cap=mesh(u,new T.CylinderGeometry(.137,.137,.018,48),dark,0,.26,zz);cap.rotation.x=Math.PI/2}
  box(u,.235,.23,.055,metal,0,.26,-.205);
  for(const x of [-.092,.092])for(const y of [.17,.35])bolt(u,x,y,-.239,'z');
  const gear=mesh(u,new T.CylinderGeometry(.142,.142,.21,48),metal,0,.26,.18);gear.rotation.x=Math.PI/2;
  const band=mesh(u,new T.CylinderGeometry(.145,.145,.025,48),hub,0,.26,.11);band.rotation.x=Math.PI/2;
  // Smooth black motor cover with a cast square flange, as seen in the end-on photo.
  const frontCover=mesh(u,new T.CylinderGeometry(.145,.145,.065,64),dark,0,.25,.31);frontCover.rotation.x=Math.PI/2;
  plate(u,[[-.15,-.15],[.15,-.15],[.17,-.12],[.17,.12],[.14,.15],[-.14,.15],[-.17,.12],[-.17,-.12]],.025,0,.26,.245);
  for(const x of [-.127,.127])for(const yy of [.135,.365])bolt(u,x,yy,.283,'z');
  const shaft=mesh(u,new T.CylinderGeometry(.035,.035,.66,32),hub,0,.205+(.002/.52),0);shaft.rotation.z=Math.PI/2;
  for(const side of [-1,1]){const collar=mesh(u,new T.CylinderGeometry(.060,.060,.06,32),dark,side*.24,.205+(.002/.52),0);collar.rotation.z=Math.PI/2;}
  box(u,.065,.13,.07,metal,.155,.22,.30);
  for(let j=0;j<4;j++)box(u,.010,.008,.064,dark,.192,.175+j*.026,.30);
  box(u,.06,.105,.04,metal,.13,.25,-.30);for(const yy of [.22,.28])box(u,.009,.006,.045,dark,.164,yy,-.30);
  // Photo-visible central upright supports; no assumed motor or internal linkage.
  for(const zz of [-.20,.20]){
   // Continuous support from the fixed frame to the central upright; no floating bracket.
   box(u,.13,.027,.085,metal,0,.413,zz);
   box(u,.072,.073,.046,metal,0,.461,zz);
   for(const xx of [-.043,.043])bolt(u,xx,.431,zz);
   for(const side of [-1,1])beam(u,[side*.055,.425,zz],[side*.020,.520,zz],.018,.022,metal);
   box(u,.045,.13,.035,metal,0,.560,zz);
   box(u,.075,.022,.055,metal,0,.625,zz);
   for(const yy of [.52,.56,.60])bolt(u,0,yy,zz+(zz>0?.022:-.022),'z');
  }
  plate(u,[[-.36,.09],[-.36,.36],[-.28,.40],[.28,.40],[.36,.36],[.36,.09],[.30,.09],[.30,.33],[-.30,.33],[-.30,.09]],.022,0,0,-.265);
  for(const x of [-.32,-.19,.19,.32])bolt(u,x,.36,-.273,'z');
  for(const side of [-1,1]){
   box(u,.08,.25,.46,metal,side*.31,.22,0);
   // Stepped machined side pillars and their outer retaining plates.
   const pillarPoints=side>0?[[.255,.08],[.365,.08],[.365,.35],[.34,.38],[.30,.38],[.30,.31],[.255,.31]]:[[-.365,.08],[-.255,.08],[-.255,.31],[-.30,.31],[-.30,.38],[-.34,.38],[-.365,.35]];
   plate(u,pillarPoints,.06,0,0,.205);
   box(u,.023,.18,.11,hub,side*.37,.29,.205);
   for(const yy of [.20,.27,.34])bolt(u,side*.382,yy,.205,'x');
   wheel(u,.205,.09,side*.44,.205+(.002/.52),0,'x');
   // Lower guide contacts the inner vertical edge of the bottom flange: .46-.25/2=.335.
   for(const guideZ of [-.21,.21]){
    wheel(u,.102,.065,side*(.335-.102),-.025,guideZ,'y','lowerGuide');
    box(u,.17,.026,.075,metal,side*.28,.035,guideZ);
    mesh(u,new T.CylinderGeometry(.025,.025,.045,24),hub,side*.233,.032,guideZ);
    bolt(u,side*.233,.064,guideZ);
   }
   plate(u,[[0,0],[.085,0],[.085,.20],[.04,.24],[0,.24]],.045,side>0?.28:-.365,.10,-.12);
   // Two parallel sloping linear rails per side, fixed to the central assembly.
   // Low, machined mountain saddle, with its center raised and outer ends supported.
   const outline=side>0?[[.065,.365],[.385,.365],[.385,.400],[.095,.598],[.065,.598]]:[[-.385,.365],[-.065,.365],[-.065,.598],[-.095,.598],[-.385,.400]];
   // Solid saddle below the sloping rails, not two disconnected hollow side plates.
   plate(u,outline,.408,0,0,-.204);
   for(const zz of [-.195,.195]){
    for(const xx of [side*.115,side*.31])bolt(u,xx,.38,zz+(zz>0?.014:-.014),'z');
   }
   box(u,.035,.045,.46,metal,side*.345,.350,0);
   for(const zz of [-.195,.195]){
    box(u,.045,.020,.065,metal,side*.34,.326,zz);
    bolt(u,side*.36,.405,zz);
   }
   for(const zz of [-.16,.16]){
    beam(u,[side*.09,.5913,zz],[side*.44,.4223,zz],.055,.043,metal);
    beam(u,[side*.09,.6043,zz],[side*.44,.4353,zz],.018,.048,hub);
    // Parallel bearing tracks and dark center channel, rather than a single solid bar.
    for(const dz of [-.019,.019])beam(u,[side*.09,.6093,zz+dz],[side*.44,.4403,zz+dz],.009,.007,hub);
    beam(u,[side*.09,.6103,zz],[side*.44,.4413,zz],.005,.009,dark);
    for(let i=0;i<4;i++){const a=i/3;bolt(u,side*(.105+.24*a),.602-.16*a,zz)}

   }
   const carrier=new T.Group();u.add(carrier);carrier.userData.role="carrier";carrier.userData.side=side;carriers.push({group:carrier,side});
   // One long machined carrier supports both wheels, with a relieved center web.
   for(const xx of [-.048,.048])box(carrier,.025,.045,.48,metal,xx,-.055,0);
   for(const zz of [-.205,0,.205])box(carrier,.12,.045,.046,metal,0,-.055,zz);
   for(const zz of [-.145,.145])box(carrier,.12,.026,.112,metal,0,-.046,zz);
   box(carrier,.052,.035,.10,metal,0,-.058,0);
   for(const zz of [-.04,.04])bolt(carrier,0,-.036,zz);
   for(const zz of [-.145,.145]){box(carrier,.045,.030,.10,metal,0,-.038,zz);mesh(carrier,new T.CylinderGeometry(.022,.022,.082,24),hub,0,-.004,zz)}
   for(const zz of [-.145,.145]){
    box(carrier,.095,.055,.105,metal,0,-.022,zz);
    for(const xx of [-.030,.030])bolt(carrier,xx,-.038,zz-.036);
    wheel(carrier,.118,.090,0,.065,zz,'y','handWheel');
    for(const sideEdge of [-1,1]){
     plate(carrier,[[0,-.065],[.025,-.065],[.025,-.012],[0,-.035]],.012,sideEdge>0?.034:-.059,0,zz-.028);
    }
    const washer=mesh(carrier,new T.CylinderGeometry(.030,.030,.008,32),hub,0,-.045,zz);
    for(const xx of [-.031,.031])bolt(carrier,xx,-.048,zz+.035);
   }
   for(const zz of [-.145,.145]){
    const slider=box(carrier,.065,.058,.10,hub,0,-.088,zz);slider.rotation.z=side*Math.atan(.29/.14);
    for(const zoff of [-.039,.039]){const seal=box(carrier,.071,.06,.009,dark,0,-.088,zz+zoff);seal.rotation.z=side*Math.atan(.29/.14)}
    for(const xx of [-.038,.038])bolt(carrier,xx,-.027,zz);
   }
   // Limit sensor and cable gland, fixed alongside each mountain slide.
   for(const zz of [-.25,.25]){
    box(u,.033,.065,.025,dark,side*.30,.37,zz);
    box(u,.05,.012,.04,metal,side*.30,.332,zz);bolt(u,side*.30,.345,zz);
    cable(u,[[side*.30,.37,zz],[side*.27,.39,zz-.035],[side*.22,.36,-.27],[side*.10,.36,-.29]]);
   }
   for(const zz of [-.24,.24]){box(u,.055,.08,.055,metal,side*.34,.32,zz);bolt(u,side*.34,.37,zz)}
   // Cable loop on fixed support, without implying an unconfirmed transmission.
   const curve=new T.CatmullRomCurve3([new T.Vector3(side*.31,.28,-.24),new T.Vector3(side*.23,.35,-.30),new T.Vector3(side*.13,.34,-.27),new T.Vector3(side*.19,.29,-.20)]);
   mesh(u,new T.TubeGeometry(curve,16,.007,6,false),wire);
  }
  mesh(u,new T.CylinderGeometry(.10,.10,.15,24),metal,0,-.075,0);
  for(const yy of [-.014,-.13])mesh(u,new T.CylinderGeometry(.12,.12,.018,32),hub,0,yy,0);
  // Exterior of the bogie/body swivel connection; internal bearing layout is schematic.
  const pivotShell=new T.Shape();pivotShell.moveTo(-.105,-.095);pivotShell.lineTo(.105,-.095);pivotShell.lineTo(.12,-.075);pivotShell.lineTo(.12,.075);pivotShell.lineTo(.105,.095);pivotShell.lineTo(-.105,.095);pivotShell.lineTo(-.12,.075);pivotShell.lineTo(-.12,-.075);pivotShell.closePath();
  const housing=new T.ExtrudeGeometry(pivotShell,{depth:.11,bevelEnabled:true,bevelSize:.003,bevelThickness:.003,bevelSegments:2});housing.rotateX(Math.PI/2);mesh(u,housing,metal,0,-.035,0);
  for(const yy of [-.023,-.126]){
   mesh(u,new T.CylinderGeometry(.111,.111,.006,48),dark,0,yy,0);
   mesh(u,new T.CylinderGeometry(.123,.123,.009,48),hub,0,yy-.007,0);
  }
  for(let i=0;i<8;i++){const a=i*Math.PI/4;bolt(u,Math.cos(a)*.098,-.005,Math.sin(a)*.098)}
  // 回轉軸承以下（底座板、螺栓、補強三角板、往下接車廂的連接座）是固定在車身上的：台車轉彎時它不跟著轉。
  // 放在自己的 group（role 'bodyMount'），create() 之後用 mountYaw() 把它轉回車身的方向。
  const mg=new T.Group();mg.userData.role='bodyMount';u.add(mg);
  // Chamfered mounting plate, below the guide wheels rather than across their tires.
  const mount=new T.Shape();for(const [i,v]of [[-.21,-.225],[.21,-.225],[.225,-.21],[.225,.21],[.21,.225],[-.21,.225],[-.225,.21],[-.225,-.21]].entries())i?mount.lineTo(...v):mount.moveTo(...v);mount.closePath();
  const mountGeo=new T.ExtrudeGeometry(mount,{depth:.028,bevelEnabled:true,bevelSize:.004,bevelThickness:.003,bevelSegments:2});mountGeo.rotateX(-Math.PI/2);mesh(mg,mountGeo,metal,0,-.195,0);
  box(mg,.20,.018,.23,hub,0,-.157,0);
  for(const xx of [-.15,.15])for(const zz of [-.15,.15]){
   bolt(mg,xx,-.155,zz);
   mesh(mg,new T.CylinderGeometry(.018,.018,.012,6),hub,xx,-.206,zz);
  }
  // 補強三角板（加強肋）：直角邊貼著中間的軸承座，斜邊往外、往下接到底座板（四片都朝外）
  [0,Math.PI/2,Math.PI,-Math.PI/2].forEach(a=>{
   const g=plate(mg,[[0,-.157],[.080,-.157],[0,-.083]],.016,0,0,0);g.geometry.translate(0,0,-.008);
   g.rotation.y=a;g.position.set(.10*Math.cos(a),0,-.10*Math.sin(a));
  });
  // Continuous load path: frame cross-member -> pivot -> plate -> neck -> yoke.
  box(u,.33,.045,.20,metal,0,.065,0);
  mesh(u,new T.CylinderGeometry(.105,.105,.07,32),metal,0,.015,0);
  mesh(mg,new T.CylinderGeometry(.103,.103,.035,32),metal,0,-.152,0);
  box(mg,.25,.105,.25,metal,0,-.242,0);
  for(const xx of [-.16,.16])box(mg,.075,.14,.32,metal,xx,-.292,0);
  for(const zz of [-.13,.13])box(mg,.395,.045,.075,metal,0,-.352,zz);
  for(const xx of [-.16,.16])for(const zz of [-.10,.10])bolt(mg,xx,-.253,zz);
  // Bundled harness follows the upper cross member with loops near the drive unit.
  for(let i=0;i<4;i++)cable(u,[[-.31,.39+i*.006,-.28],[-.18,.37+i*.006,-.29],[0,.375+i*.006,-.28],[.18,.37+i*.006,-.29],[.31,.39+i*.006,-.28]],.0035);
  for(const x of [-.24,.24])box(u,.013,.035,.027,dark,x,.38,-.28);
  // Small retainers keep the cable bundle attached to the cross member.
  for(const xx of [-.28,-.12,.12,.28]){
   box(u,.014,.037,.024,dark,xx,.426,.245);
   box(u,.035,.012,.031,metal,xx,.397,.245);
   bolt(u,xx,.407,.23);
  }
  for(const side of [-1,1]){
   const bearing=mesh(u,new T.CylinderGeometry(.056,.056,.022,40),hub,side*.32,.205+(.002/.52),0);bearing.rotation.z=Math.PI/2;
   for(const zz of [-.034,.034])for(const yy of [.175,.243])bolt(u,side*.368,yy,zz,'x');
   box(u,.015,.13,.085,hub,side*.37,.225,.20);
   for(const yy of [.18,.235,.29])bolt(u,side*.382,yy,.20,'x');
  }
  // End-on harness, looped service leads and pale identification sleeves.
  for(let i=0;i<3;i++)cable(u,[[-.31,.40+i*.006,.245],[-.21,.414+i*.006,.25],[0,.42+i*.006,.245],[.21,.414+i*.006,.25],[.31,.40+i*.006,.245]],.0035);
  for(const side of [-1,1]){
   cable(u,[[side*.30,.40,.245],[side*.22,.45,.27],[side*.18,.42,.29],[side*.20,.36,.28],[side*.27,.37,.25]],.005);
   const sleeve=mesh(u,new T.CylinderGeometry(.010,.010,.075,20),rubber,side*.24,.417,.25);sleeve.rotation.z=Math.PI/2;
   box(u,.024,.05,.024,dark,side*.32,.423,.245);
   plate(u,[[0,0],[.045,0],[.045,.065],[.017,.065],[.017,.025],[0,.025]],.018,side*.29,.375,.22);
  }
  cable(u,[[.13,.27,-.33],[.18,.20,-.37],[.15,.13,-.38],[.05,.12,-.37],[-.06,.15,-.32]],.012);
  return u;
 }

 // Cache geometry once. Merge fixed pieces by material while retaining independently animated assemblies.
 function mergePieces(root){
   root.updateMatrixWorld(true);const inverse=new T.Matrix4().copy(root.matrixWorld).invert(),groups=new Map(),remove=[];
   function collect(node){
     if(node!==root && node.userData.role)return;
     if(node.isMesh){const geo=(node.geometry.index?node.geometry.toNonIndexed():node.geometry.clone());
       geo.applyMatrix4(new T.Matrix4().multiplyMatrices(inverse,node.matrixWorld));
       if(!geo.attributes.normal)geo.computeVertexNormals();
       if(!groups.has(node.material))groups.set(node.material,[]);groups.get(node.material).push(geo);remove.push(node);
     }else node.children.forEach(collect);
   }
   collect(root);remove.forEach(m=>m.parent.remove(m));
   for(const [mat,geos] of groups){const pos=[],normal=[];for(const geo of geos){pos.push(...geo.attributes.position.array);normal.push(...geo.attributes.normal.array);geo.dispose();}
     const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));geo.setAttribute('normal',new T.Float32BufferAttribute(normal,3));geo.computeBoundingSphere();root.add(new T.Mesh(geo,mat));
   }
 }
 const prototype=unit(0);const moving=[];prototype.traverse(o=>{if(o.userData.role)moving.push(o)});
 moving.forEach(mergePieces);mergePieces(prototype);
 function create(ox=0){const root=new T.Group(),orientation=new T.Group();root.userData.ox=ox;root.add(orientation);
   orientation.rotation.y=Math.PI/2;orientation.scale.setScalar(OHT_TRAVEL.scale);orientation.position.y=OHT_TRAVEL.base;
   const model=prototype.clone(true);orientation.add(model);root.userData.carriers=[];root.userData.wheels=[];root.userData.lowerGuides=[];root.userData.handWheels=[];
   model.traverse(o=>{const r=o.userData.role;if(r==='bodyMount')root.userData.mount=o;if(r==='carrier')root.userData.carriers.push(o);if(r==='travelWheel')root.userData.wheels.push(o);if(r==='lowerGuide')root.userData.lowerGuides.push(o);
     if(r==='handWheel'){let c=o.parent;while(c&&c.userData.role!=='carrier')c=c.parent;o.userData.side=c?c.userData.side:1;root.userData.handWheels.push(o);}});
   setHand(root,1);return root;
 }
 function setHand(root,p){p=Math.max(0,Math.min(1,p));for(const c of root.userData.carriers)c.position.set(c.userData.side*(.42-.29*p),.52+.14*p,0);}
 // 走過 dist 公尺：走行輪轉；下導輪貼著軌道下緣被帶著轉（左右兩邊方向相反）。
 // contact(side) 回傳那一側的換手輪現在有沒有碰到導軌，碰到才轉（轉的量從開始碰到算起）
 function roll(root,dist,contact){
   for(const w of root.userData.wheels)w.rotation.y=-dist/OHT_TRAVEL.wheelRadius;
   for(const w of root.userData.lowerGuides)w.rotation.y=w.userData.side*dist/(w.userData.r*OHT_TRAVEL.scale);
   for(const w of root.userData.handWheels){const on=contact&&contact(w.userData.side);
     if(on){if(w.userData.d0==null)w.userData.d0=dist-(w.userData.a||0)*w.userData.r*OHT_TRAVEL.scale;w.userData.a=(dist-w.userData.d0)/(w.userData.r*OHT_TRAVEL.scale);w.rotation.y=w.userData.side*w.userData.a;}
     else w.userData.d0=null;}
 }
 // 回轉軸承以下固定在車身上：rel＝車身方向減掉這組走行部的方向（走行部轉彎時，底座轉回去對齊車身）
 function mountYaw(root,rel){const m=root.userData.mount;if(m)m.rotation.y=rel;}
 function update(root,v,front){const state=front?v.hf:v.hr;let p=(state||v.hand)==='down'?0:1;
   const sw=v.handSw;if(sw && (sw.which==='both'||!sw.which||sw.which===(front?'f':'r'))){const u=1-Math.max(0,Math.min(1,sw.t/HAND_TIME));const to=sw.to==='up'?1:0;p=p+(to-p)*(u*u*(3-2*u));}
   setHand(root,p);roll(root,v.dist||0,null);
 }
 return {create,setHand,update,roll,mountYaw};
})();

;

// ===== travel_detail.js =====
// travel_detail.js — 精細版走行模組（3D 演示：「看軌道」教學的走行機構、換手示範；還有放到維修區地面、透視時離鏡頭近的天車，vehicle.js fineTravel）
// 全廠模擬的其他天車繼續用 travel_mechanism.js 的簡化版，所以工廠裡的效能不受影響。
// 來源：OHT_Travel_Model_V31（照實車照片細修：扇形換手齒輪、電控面、安裝擋板、步進馬達、感測器橫桿…）。
// 跟簡化版的差別：回轉軸承以下的連接座比較長（車廂要往下 0.10 m 才接得上）；create(ox, -1) 會把整組轉 180°，
// 讓前面那組的電控面朝向後面那組。尺寸與傳動是示意，不是製造資料。OHT_TRAVEL 共用 travel_mechanism.js 的。
const OHTTravelDetail = (() => {
 // V27 換手扇形齒輪：兩片在中間咬合。上手時咬合點在扇形尾端、下手時轉到扇形中間（實物照片下手狀態齒已經用掉約一半）
 const GEAR_A1=Math.PI+.1, GEAR_A0=GEAR_A1-1.9, GEAR_ROT_DOWN=Math.PI-(GEAR_A0+GEAR_A1)/2, GEAR_ROT_UP=0;
 const T=THREE;
 const material=(color,metalness,roughness)=>new T.MeshStandardMaterial({color,metalness,roughness});
 const metal=material(0xabb2b8,.50,.42),dark=material(0x24272c,.20,.55),rubber=material(0xd9d4b3,0,.70),hub=material(0xb9c1c7,.65,.27),wire=material(0x202328,0,.8);
 function mesh(parent,geo,mat,x=0,y=0,z=0){const o=new T.Mesh(geo,mat);o.position.set(x,y,z);parent.add(o);return o}
 // Rounded motor shell: quarter-circle fillets, unchanged overall radius and length.
 function roundedCylinder(r,h,b){
  b=Math.min(b,r*.45,h*.45);const p=[new T.Vector2(0,-h/2),new T.Vector2(r-b,-h/2)];
  for(let j=1;j<=10;j++){const a=j*Math.PI/20;p.push(new T.Vector2(r-b+b*Math.sin(a),-h/2+b*(1-Math.cos(a))))}
  p.push(new T.Vector2(r,h/2-b));
  for(let j=1;j<=10;j++){const a=j*Math.PI/20;p.push(new T.Vector2(r-b+b*Math.cos(a),h/2-b+b*Math.sin(a)))}
  p.push(new T.Vector2(0,h/2));return new T.LatheGeometry(p,96);
 }
 const box=(p,w,h,d,m,x=0,y=0,z=0)=>mesh(p,new T.BoxGeometry(w,h,d),m,x,y,z);
 function beam(p,a,b,w,d,m){const va=new T.Vector3(...a),vb=new T.Vector3(...b),o=box(p,w,va.distanceTo(vb),d,m);o.position.copy(va).add(vb).multiplyScalar(.5);o.quaternion.setFromUnitVectors(new T.Vector3(0,1,0),vb.sub(va).normalize());return o}
 function bolt(p,x,y,z,axis='y'){
  const group=new T.Group();group.position.set(x,y,z);p.add(group);if(axis==='z')group.rotation.x=Math.PI/2;if(axis==='x')group.rotation.z=Math.PI/2;
  mesh(group,new T.CylinderGeometry(.018,.018,.003,24),hub);
  const shape=new T.Shape();shape.absarc(0,0,.013,0,Math.PI*2,false);const hole=new T.Path();for(let i=0;i<6;i++){const a=-i*Math.PI/3;const x=Math.cos(a)*.006,z=Math.sin(a)*.006;i?hole.lineTo(x,z):hole.moveTo(x,z)}hole.closePath();shape.holes.push(hole);
  const geo=new T.ExtrudeGeometry(shape,{depth:.011,bevelEnabled:true,bevelSize:.001,bevelThickness:.001,bevelSegments:1,curveSegments:12});geo.rotateX(-Math.PI/2);mesh(group,geo,hub,0,.001,0);
 }
 function plate(p,points,depth,x,y,z){const shape=new T.Shape();points.forEach(([a,b],i)=>i?shape.lineTo(a,b):shape.moveTo(a,b));shape.closePath();const geo=new T.ExtrudeGeometry(shape,{depth,bevelEnabled:true,bevelSize:.004,bevelThickness:.003,bevelSegments:2});return mesh(p,geo,metal,x,y,z)}
 function cable(p,points,r=.005){const curve=new T.CatmullRomCurve3(points.map(v=>new T.Vector3(...v)));return mesh(p,new T.TubeGeometry(curve,28,r,8,false),wire)}
 function wheel(p,r,width,x,y,z,axis,role){const group=new T.Group();group.position.set(x,y,z);p.add(group);if(axis==='x')group.rotation.z=Math.PI/2;
  const tire=[new T.Vector2(0,-width/2)];for(let j=0;j<=6;j++){const a=j*Math.PI/12;tire.push(new T.Vector2(r*.91+r*.09*Math.sin(a),-width/2+width*.12*(1-Math.cos(a))))}tire.push(new T.Vector2(r,width*.38));for(let j=6;j>=0;j--){const a=j*Math.PI/12;tire.push(new T.Vector2(r*.91+r*.09*Math.sin(a),width/2-width*.12*(1-Math.cos(a))))}
  tire.push(new T.Vector2(0,width/2));
  mesh(group,new T.LatheGeometry(tire,56),rubber);
  for(const sign of [-1,1]){
   // Shallow dished metal insert, recessed bearing and flush solid axle cap.
   const dish=[new T.Vector2(r*.36,-.006),new T.Vector2(r*.48,-.006),new T.Vector2(r*.68,.002),new T.Vector2(r*.70,.008),new T.Vector2(r*.56,.008),new T.Vector2(r*.42,-.001),new T.Vector2(r*.36,-.001)];
   const insert=mesh(group,new T.LatheGeometry(dish,56),hub,0,sign*(width/2-.002),0);if(sign<0)insert.rotation.x=Math.PI;
   mesh(group,new T.CylinderGeometry(r*.37,r*.37,.008,40),dark,0,sign*(width/2-.003),0);
   mesh(group,new T.CylinderGeometry(r*.28,r*.28,.010,32),metal,0,sign*(width/2+.002),0);
  }
  if(role)for(const sign of [-1,1]){
   for(const rr of [.43,.57]){const race=mesh(group,new T.TorusGeometry(r*rr,r*.018,8,48),hub,0,sign*(width/2+.008),0);race.rotation.x=Math.PI/2}
   for(let i=0;i<8;i++){const a=i*Math.PI/4;mesh(group,new T.SphereGeometry(r*.055,8,6),hub,Math.cos(a)*r*.48,sign*(width/2+.008),Math.sin(a)*r*.48)}
  }
  if(!role&&axis==='x')for(const sign of [-1,1]){
   // V26: 驅動輪輪轂（實物）：中心一圈 6 顆內六角螺絲
   for(let i=0;i<6;i++){const a=i*Math.PI/3,cx=Math.cos(a)*r*.2,cz=Math.sin(a)*r*.2;
    mesh(group,new T.CylinderGeometry(.011,.011,.008,16),hub,cx,sign*(width/2+.011),cz);
    mesh(group,new T.CylinderGeometry(.0055,.0055,.002,6),dark,cx,sign*(width/2+.0155),cz);}
   mesh(group,new T.CylinderGeometry(.016,.016,.002,20),dark,0,sign*(width/2+.0075),0);
  }
  if(axis==='x'||role){
   // Axle orientation stays fixed; only the inner rotor spins around its local axle.
   // 走行輪（有動力）、下導輪（沒動力，貼著軌道下緣被帶著轉）、換手輪（碰到導軌才轉）都各自可以轉
   const rotor=new T.Group();rotor.userData.role=role||'travelWheel';rotor.userData.r=r;rotor.userData.side=Math.sign(x)||1;
   for(const child of [...group.children])rotor.add(child);
   group.add(rotor);
  }
  return group;
 }
 const all=new T.Group();const carriers=[],units=[],rail=new T.Group();
 function unit(z){const u=new T.Group();u.position.z=z;all.add(u);units.push(u);
  // Bearing frame and hollow base with mounting screws.
  for(const x of [-.35,.35])box(u,.07,.065,.65,metal,x,.08,0);
  for(const zz of [-.29,.29]){box(u,.77,.065,.06,metal,0,.08,zz);for(const x of [-.31,0,.31])bolt(u,x,.114,zz)}
  // Central drive motor points along travel direction; it remains fixed during switching.
  const motorPaint=material(0x111317,.48,.24);
  // Photo-based motor, elongated housing with fixed rear mounting face.
  const shape=new T.Shape(); const r=.018,w=.255,h=.255;
  shape.moveTo(-w/2+r,-h/2);shape.lineTo(w/2-r,-h/2);shape.quadraticCurveTo(w/2,-h/2,w/2,-h/2+r);shape.lineTo(w/2,h/2-r);shape.quadraticCurveTo(w/2,h/2,w/2-r,h/2);shape.lineTo(-w/2+r,h/2);shape.quadraticCurveTo(-w/2,h/2,-w/2,h/2-r);shape.lineTo(-w/2,-h/2+r);shape.quadraticCurveTo(-w/2,-h/2,-w/2+r,-h/2);
  mesh(u,new T.ExtrudeGeometry(shape,{depth:.49,bevelEnabled:true,bevelSize:.006,bevelThickness:.006,bevelSegments:3,curveSegments:12}),motorPaint,0,.26,-.535);
  const flange=mesh(u,roundedCylinder(.15,.09,.008),metal,0,.26,.025);flange.rotation.x=Math.PI/2;
  const cap=mesh(u,roundedCylinder(.139,.14,.018),motorPaint,0,.26,-.595);cap.rotation.x=Math.PI/2;
  const screwSteel=material(0xc4c8cc,.82,.23), socketDark=material(0x24262a,.45,.48);
  function motorScrew(x,y,z){
   const g=new T.Group();g.position.set(x,y,z);g.rotation.x=-Math.PI/2;u.add(g);
   mesh(g,new T.CylinderGeometry(.019,.019,.004,40),screwSteel,0,.002,0);
   const sh=new T.Shape();sh.absarc(0,0,.014,0,Math.PI*2,false);
   const hole=new T.Path();for(let j=0;j<6;j++){const t=-j*Math.PI/3;const xx=.007*Math.cos(t),yy=.007*Math.sin(t);j?hole.lineTo(xx,yy):hole.moveTo(xx,yy)}hole.closePath();sh.holes.push(hole);
   const geo=new T.ExtrudeGeometry(sh,{depth:.009,bevelEnabled:true,bevelSize:.002,bevelThickness:.002,bevelSegments:3,curveSegments:24});geo.rotateX(-Math.PI/2);
   mesh(g,geo,screwSteel,0,.005,0);mesh(g,new T.CylinderGeometry(.007,.007,.002,6),socketDark,0,.005,0);
  }
  for(const x of [-.108,.108])for(const y of [.152,.368])motorScrew(x,y,-.553);
  box(u,.06,.15,.12,motorPaint,.139,.23,-.56);
  box(u,.035,.12,.085,hub,.182,.23,-.56);
  for(let i=0;i<3;i++)box(u,.004,.008,.055,dark,.201,.195+i*.035,-.56);
  cable(u,[[.18,.30,-.56],[.20,.37,-.48],[.24,.40,-.285],[.29,.38,-.12]],.012);
  const label=material(0xe4e4df,.05,.7);box(u,.13,.002,.09,label,0,.395,-.285);
  for(let i=0;i<4;i++)box(u,.085-i*.008,.002,.004,dark,0,.397,-.315+i*.012);
  box(u,.072,.072,.002,label,0,.24,-.666);
  const warning=material(0xb52227,.05,.55);mesh(u,new T.TorusGeometry(.026,.003,8,40),warning,0,.24,-.668);
  const slash=box(u,.005,.052,.002,warning,0,.24,-.669);slash.rotation.z=.75;
  mesh(u,new T.ExtrudeGeometry(shape,{depth:.025,bevelEnabled:true,bevelSize:.012,bevelThickness:.005,bevelSegments:3,curveSegments:16}),motorPaint,0,.26,-.545);
  mesh(u,new T.ExtrudeGeometry(shape,{depth:.022,bevelEnabled:true,bevelSize:.017,bevelThickness:.003,bevelSegments:3,curveSegments:16}),hub,0,.26,-.045);
  for(const x of [-.132,.132])for(const y of [.128,.392])motorScrew(x,y,-.050);
  // Raised longitudinal cast edges and recessed top panel.
  const edgePaint=material(0x202328,.55,.28);
  for(const x of [-.119,.119])box(u,.012,.012,.445,edgePaint,x,.391,-.285);
  box(u,.209,.003,.365,motorPaint,0,.392,-.29);
  // Front cap concentric shoulder and rounded lip.
  const lip=mesh(u,roundedCylinder(.137,.025,.008),edgePaint,0,.26,-.646);lip.rotation.x=Math.PI/2;
  // Connector shell with stepped metal retaining tabs.
  for(const yy of [.18,.28])box(u,.012,.023,.092,hub,.207,yy,-.56);
  for(const yy of [.20,.235,.27])box(u,.006,.007,.062,socketDark,.208,yy,-.56);
  for(let j=0;j<5;j++)box(u,.038,.006,.026,edgePaint,.18,.305+j*.008,-.56+j*.012);

  const seam=mesh(u,roundedCylinder(.141,.018,.004),dark,0,.26,-.558);seam.rotation.x=Math.PI/2;
  box(u,.008,.135,.10,hub,.202,.23,-.56);
  for(const y of [.177,.283])bolt(u,.209,y,-.56,'x');

  const gear=mesh(u,new T.CylinderGeometry(.142,.142,.21,48),metal,0,.26,.18);gear.rotation.x=Math.PI/2;
  const band=mesh(u,new T.CylinderGeometry(.145,.145,.025,48),hub,0,.26,.11);band.rotation.x=Math.PI/2;
  // Smooth black motor cover with a cast square flange, as seen in the end-on photo.
  const frontCover=mesh(u,roundedCylinder(.145,.065,.012),dark,0,.25,.31);frontCover.rotation.x=Math.PI/2;
  plate(u,[[-.15,-.15],[.15,-.15],[.17,-.12],[.17,.12],[.14,.15],[-.14,.15],[-.17,.12],[-.17,-.12]],.025,0,.26,.245);
  for(const x of [-.127,.127])for(const yy of [.135,.365])bolt(u,x,yy,.2745,'z');
  const shaft=mesh(u,new T.CylinderGeometry(.035,.035,.66,32),hub,0,.205+(.002/.52),0);shaft.rotation.z=Math.PI/2;
  for(const side of [-1,1]){const collar=mesh(u,new T.CylinderGeometry(.060,.060,.06,32),dark,side*.24,.205+(.002/.52),0);collar.rotation.z=Math.PI/2;}
  box(u,.065,.13,.07,metal,.155,.22,.30);
  for(let j=0;j<4;j++)box(u,.010,.008,.064,dark,.192,.175+j*.026,.30);

  // Photo-visible central upright supports; no assumed motor or internal linkage.
  for(const zz of [-.20,.20]){
   // Continuous support from the fixed frame to the central upright; no floating bracket.
   box(u,.13,.027,.085,metal,0,.413,zz);
   box(u,.072,.073,.046,metal,0,.461,zz);
   for(const xx of [-.043,.043])bolt(u,xx,.431,zz);
   for(const side of [-1,1])beam(u,[side*.055,.425,zz],[side*.020,.520,zz],.018,.022,metal);
   box(u,.045,.13,.035,metal,0,.560,zz);
   box(u,.075,.022,.055,metal,0,.625,zz);
   for(const yy of [.52,.56,.60])bolt(u,0,yy,zz+(zz>0?.022:-.022),'z');
  }
  plate(u,[[-.36,.09],[-.36,.36],[-.28,.40],[.28,.40],[.36,.36],[.36,.09],[.30,.09],[.30,.33],[-.30,.33],[-.30,.09]],.022,0,0,-.265);
  for(const x of [-.32,-.19,.19,.32])bolt(u,x,.36,-.273,'z');
  for(const side of [-1,1]){
   box(u,.08,.25,.46,metal,side*.31,.22,0);
   // Stepped machined side pillars and their outer retaining plates.
   const pillarPoints=side>0?[[.255,.08],[.365,.08],[.365,.35],[.34,.38],[.30,.38],[.30,.31],[.255,.31]]:[[-.365,.08],[-.255,.08],[-.255,.31],[-.30,.31],[-.30,.38],[-.34,.38],[-.365,.35]];
   plate(u,pillarPoints,.06,0,0,.205);
   box(u,.023,.18,.11,hub,side*.37,.29,.205);
   for(const yy of [.20,.27,.34])bolt(u,side*.382,yy,.205,'x');
   wheel(u,.205,.09,side*.44,.205+(.002/.52),0,'x');
   // Lower guide contacts the inner vertical edge of the bottom flange: .46-.25/2=.335.
   for(const guideZ of [-.21,.21]){
    wheel(u,.102,.065,side*(.335-.102),-.025,guideZ,'y','lowerGuide');
    box(u,.17,.026,.075,metal,side*.28,.035,guideZ);
    mesh(u,new T.CylinderGeometry(.025,.025,.045,24),hub,side*.233,.032,guideZ);
    bolt(u,side*.233,.056,guideZ);
   }
   plate(u,[[0,0],[.085,0],[.085,.20],[.04,.24],[0,.24]],.045,side>0?.28:-.365,.10,-.12);
   // Two parallel sloping linear rails per side, fixed to the central assembly.
   // Low, machined mountain saddle, with its center raised and outer ends supported.
   const outline=side>0?[[.065,.365],[.385,.365],[.385,.400],[.095,.598],[.065,.598]]:[[-.385,.365],[-.065,.365],[-.065,.598],[-.095,.598],[-.385,.400]];
   // Solid saddle below the sloping rails, not two disconnected hollow side plates.
   plate(u,outline,.408,0,0,-.204);
   for(const zz of [-.195,.195]){
    for(const xx of [side*.115,side*.31])bolt(u,xx,.38,zz+(zz>0?.014:-.014),'z');
   }
   box(u,.035,.045,.46,metal,side*.345,.350,0);
   for(const zz of [-.195,.195]){
    box(u,.045,.020,.065,metal,side*.34,.326,zz);
    bolt(u,side*.36,.405,zz);
   }
   for(const zz of [-.16,.16]){
    beam(u,[side*.09,.5913,zz],[side*.44,.4223,zz],.055,.043,metal);
    beam(u,[side*.09,.6043,zz],[side*.44,.4353,zz],.018,.048,hub);
    // Parallel bearing tracks and dark center channel, rather than a single solid bar.
    for(const dz of [-.019,.019])beam(u,[side*.09,.6093,zz+dz],[side*.44,.4403,zz+dz],.009,.007,hub);
    beam(u,[side*.09,.6103,zz],[side*.44,.4413,zz],.005,.009,dark);
    for(let i=0;i<4;i++){const a=i/3;bolt(u,side*(.105+.24*a),.602-.16*a,zz)}

   }
   const carrier=new T.Group();u.add(carrier);carrier.userData.role="carrier";carrier.userData.side=side;carriers.push({group:carrier,side});
   // One long machined carrier supports both wheels, with a relieved center web.
   for(const xx of [-.048,.048])box(carrier,.025,.045,.48,metal,xx,-.055,0);
   for(const zz of [-.205,0,.205])box(carrier,.12,.045,.046,metal,0,-.055,zz);
   for(const zz of [-.145,.145])box(carrier,.12,.026,.112,metal,0,-.046,zz);
   box(carrier,.052,.035,.10,metal,0,-.058,0);
   for(const zz of [-.04,.04])bolt(carrier,0,-.036,zz);
   for(const zz of [-.145,.145]){box(carrier,.045,.030,.10,metal,0,-.038,zz);mesh(carrier,new T.CylinderGeometry(.022,.022,.082,24),hub,0,-.004,zz)}
   for(const zz of [-.145,.145]){
    box(carrier,.095,.055,.105,metal,0,-.022,zz);
    for(const xx of [-.030,.030])bolt(carrier,xx,-.038,zz-.036);
    wheel(carrier,.118,.090,0,.065,zz,'y','handWheel');
    for(const sideEdge of [-1,1]){
     plate(carrier,[[0,-.065],[.025,-.065],[.025,-.012],[0,-.035]],.012,sideEdge>0?.034:-.059,0,zz-.028);
    }
    const washer=mesh(carrier,new T.CylinderGeometry(.030,.030,.008,32),hub,0,-.045,zz);
    for(const xx of [-.031,.031])bolt(carrier,xx,-.048,zz+.035);
   }
   for(const zz of [-.145,.145]){
    const slider=box(carrier,.065,.058,.10,hub,0,-.088,zz);slider.rotation.z=side*Math.atan(.29/.14);
    for(const zoff of [-.039,.039]){const seal=box(carrier,.071,.06,.009,dark,0,-.088,zz+zoff);seal.rotation.z=side*Math.atan(.29/.14)}
    for(const xx of [-.038,.038])bolt(carrier,xx,-.027,zz);
   }
   // Limit sensor and cable gland, fixed alongside each mountain slide.
   for(const zz of [-.25,.25]){
    box(u,.033,.065,.025,dark,side*.30,.37,zz);
    box(u,.05,.012,.04,metal,side*.30,.332,zz);bolt(u,side*.30,.345,zz);
    cable(u,[[side*.30,.37,zz],[side*.27,.39,zz-.035],[side*.22,.36,-.27],[side*.10,.36,-.29]]);
   }
   for(const zz of [-.24,.24]){box(u,.055,.08,.055,metal,side*.34,.32,zz);bolt(u,side*.34,.37,zz)}
   // Cable loop on fixed support, without implying an unconfirmed transmission.
   const curve=new T.CatmullRomCurve3([new T.Vector3(side*.31,.28,-.24),new T.Vector3(side*.23,.35,-.30),new T.Vector3(side*.13,.34,-.27),new T.Vector3(side*.19,.29,-.20)]);
   mesh(u,new T.TubeGeometry(curve,16,.007,6,false),wire);
  }
  mesh(u,new T.CylinderGeometry(.10,.10,.15,24),metal,0,-.075,0);
  for(const yy of [-.014,-.13])mesh(u,new T.CylinderGeometry(.12,.12,.018,32),hub,0,yy,0);
  // Exterior of the bogie/body swivel connection; internal bearing layout is schematic.
  const pivotShell=new T.Shape();pivotShell.moveTo(-.105,-.095);pivotShell.lineTo(.105,-.095);pivotShell.lineTo(.12,-.075);pivotShell.lineTo(.12,.075);pivotShell.lineTo(.105,.095);pivotShell.lineTo(-.105,.095);pivotShell.lineTo(-.12,.075);pivotShell.lineTo(-.12,-.075);pivotShell.closePath();
  const housing=new T.ExtrudeGeometry(pivotShell,{depth:.11,bevelEnabled:true,bevelSize:.003,bevelThickness:.003,bevelSegments:2});housing.rotateX(Math.PI/2);mesh(u,housing,metal,0,-.035,0);
  for(const yy of [-.023,-.126]){
   mesh(u,new T.CylinderGeometry(.111,.111,.006,48),dark,0,yy,0);
   mesh(u,new T.CylinderGeometry(.123,.123,.009,48),hub,0,yy-.007,0);
  }
  for(let i=0;i<8;i++){const a=i*Math.PI/4;bolt(u,Math.cos(a)*.098,-.005,Math.sin(a)*.098)}
  // 回轉軸承以下（底座板、螺栓、補強三角板、往下接車廂的連接座）是固定在車身上的：台車轉彎時它不跟著轉。
  // 放在自己的 group（role 'bodyMount'），create() 之後用 mountYaw() 把它轉回車身的方向。
  const mg=new T.Group();mg.userData.role='bodyMount';u.add(mg);
  // Chamfered mounting plate, below the guide wheels rather than across their tires.
  const mount=new T.Shape();for(const [i,v]of [[-.21,-.225],[.21,-.225],[.225,-.21],[.225,.21],[.21,.225],[-.21,.225],[-.225,.21],[-.225,-.21]].entries())i?mount.lineTo(...v):mount.moveTo(...v);mount.closePath();
  const mountGeo=new T.ExtrudeGeometry(mount,{depth:.028,bevelEnabled:true,bevelSize:.004,bevelThickness:.003,bevelSegments:2});mountGeo.rotateX(-Math.PI/2);mesh(mg,mountGeo,metal,0,-.29115385,0);
  box(mg,.20,.018,.23,hub,0,-.25315385,0);
  for(const xx of [-.15,.15])for(const zz of [-.15,.15]){
   bolt(mg,xx,-.2585,zz);
   mesh(mg,new T.CylinderGeometry(.018,.018,.012,6),hub,xx,-.30215385,zz);
  }
  // 補強三角板（加強肋）：直角邊貼著中間的軸承座，斜邊往外、往下接到底座板（四片都朝外）
  [0,Math.PI/2,Math.PI,-Math.PI/2].forEach(a=>{
   const g=plate(mg,[[0,-.25315385],[.080,-.25315385],[0,-.083]],.016,0,0,0);g.geometry.translate(0,0,-.008);
   g.rotation.y=a;g.position.set(.10*Math.cos(a),0,-.10*Math.sin(a));
  });
  // Continuous load path: frame cross-member -> pivot -> plate -> neck -> yoke.
  box(u,.77,.045,.20,metal,0,.065,0);   // V26: 橫樑接到兩側框架（原本只有 .33 寬，回轉座整組懸空）
  mesh(u,new T.CylinderGeometry(.105,.105,.07,32),metal,0,.015,0);
  mesh(mg,new T.CylinderGeometry(.103,.103,.13115385,64),metal,0,-.200076925,0);
  box(mg,.25,0.20115385,.25,metal,0,-0.38623077,0);
  for(const xx of [-.16,.16])box(mg,.075,.14,.32,metal,xx,-0.48430770,0);
  for(const zz of [-.13,.13])box(mg,.395,.045,.075,metal,0,-0.54430770,zz);
  for(const xx of [-.16,.16])for(const zz of [-.10,.10])bolt(mg,xx,-0.44530770,zz);
  // Bundled harness follows the upper cross member with loops near the drive unit.
  for(let i=0;i<4;i++)cable(u,[[-.31,.39+i*.006,-.28],[-.18,.37+i*.006,-.29],[0,.375+i*.006,-.28],[.18,.37+i*.006,-.29],[.31,.39+i*.006,-.28]],.0035);
  for(const x of [-.24,.24])box(u,.013,.035,.027,dark,x,.38,-.28);
  // Small retainers keep the cable bundle attached to the cross member.
  for(const xx of [-.28,-.12,.12,.28]){
   box(u,.014,.037,.024,dark,xx,.426,.245);
   box(u,.035,.012,.031,metal,xx,.397,.245);
   bolt(u,xx,.407,.23);
  }
  for(const side of [-1,1]){
   const bearing=mesh(u,new T.CylinderGeometry(.056,.056,.022,40),hub,side*.32,.205+(.002/.52),0);bearing.rotation.z=Math.PI/2;
   box(u,.045,.13,.11,hub,side*.344,.209,0);   // V26: 軸承座板（原本螺栓懸空）
   for(const zz of [-.034,.034])for(const yy of [.175,.243])bolt(u,side*.368,yy,zz,'x');
   box(u,.015,.13,.085,hub,side*.37,.225,.20);
   for(const yy of [.18,.235,.29])bolt(u,side*.382,yy,.20,'x');
  }
  // End-on harness, looped service leads and pale identification sleeves.
  for(let i=0;i<3;i++)cable(u,[[-.31,.40+i*.006,.245],[-.21,.414+i*.006,.25],[0,.42+i*.006,.245],[.21,.414+i*.006,.25],[.31,.40+i*.006,.245]],.0035);
  for(const side of [-1,1]){
   cable(u,[[side*.30,.40,.245],[side*.22,.45,.27],[side*.18,.42,.29],[side*.20,.36,.28],[side*.27,.37,.25]],.005);
   const sleeve=mesh(u,new T.CylinderGeometry(.010,.010,.075,20),rubber,side*.24,.417,.25);sleeve.rotation.z=Math.PI/2;
   box(u,.024,.05,.024,dark,side*.32,.423,.245);
   plate(u,[[0,0],[.045,0],[.045,.065],[.017,.065],[.017,.025],[0,.025]],.018,side*.29,.375,.22);
  }
  cable(u,[[.13,.27,-.33],[.18,.20,-.37],[.15,.13,-.38],[.05,.12,-.37],[-.06,.15,-.32]],.012);

  // Photo reference detail: illustrative sector gears, linkage and electrical assembly.
  const pcbMat=material(0x247449,.12,.65), plugMat=material(0xe8e5d8,0,.7);
  const brass=material(0xb5a06a,.65,.4);
  for(const side of [-1,1]){
   // V26: 齒輪移到馬達前蓋（z .3425）的前面並抬高，換上手時不會再插進前蓋；輻板改成實物的三角形窗孔
   const pivot=new T.Group();pivot.position.set(side*.17,.37,.345);u.add(pivot);pivot.userData.role='sector';pivot.userData.side=side;
   const sh=new T.Shape(), R=.185, hubR=.05, a0=GEAR_A0,a1=GEAR_A1,N=24,ga=t=>side>0?t:Math.PI-t;
   for(let i=0;i<=N*4;i++){const a=a0+(a1-a0)*i/(N*4),rr=(i%4===1||i%4===2)?R:R-.012; i?sh.lineTo(rr*Math.cos(ga(a)),rr*Math.sin(ga(a))):sh.moveTo(rr*Math.cos(ga(a)),rr*Math.sin(ga(a)));}
   for(let i=24;i>=0;i--){const a=a0+(a1-a0)*i/24;sh.lineTo(hubR*Math.cos(ga(a)),hubR*Math.sin(ga(a)));}sh.closePath();
   for(let k=0;k<2;k++){const c=ga(a0+(a1-a0)*(k+.5)/2),w=.36,h=new T.Path();h.moveTo(.072*Math.cos(c),.072*Math.sin(c));
    for(let i=0;i<=8;i++){const a=c-w+2*w*i/8;h.lineTo(.150*Math.cos(a),.150*Math.sin(a));}h.closePath();sh.holes.push(h);}
   mesh(pivot,new T.ExtrudeGeometry(sh,{depth:.022,bevelEnabled:false,curveSegments:4}),hub,0,0,0);
   // 固定的齒輪軸：從減速機方板（z .27）伸出來，齒輪套在上面轉
   {const st=mesh(u,new T.CylinderGeometry(.02,.02,.08,20),metal,side*.17,.37,.307);st.rotation.x=Math.PI/2;}
   const axle=mesh(pivot,new T.CylinderGeometry(.037,.037,.036,32),hub,0,0,.011);axle.rotation.x=Math.PI/2;
  }
  // Square stepping motor on the exposed face; exact drivetrain is not established.
  // V26: 步進馬達（實物 PK264JDA）是銀灰色機身、四角斜切
  const stepGray=material(0x9aa1a6,.62,.34);
  const cham=(w,c)=>{const q=new T.Shape(),h=w/2;q.moveTo(-h+c,-h);q.lineTo(h-c,-h);q.lineTo(h,-h+c);q.lineTo(h,h-c);q.lineTo(h-c,h);q.lineTo(-h+c,h);q.lineTo(-h,h-c);q.lineTo(-h,-h+c);q.closePath();return q;};
  mesh(u,new T.ExtrudeGeometry(cham(.19,.022),{depth:.105,bevelEnabled:false}),stepGray,-.13,.23,.3775);
  mesh(u,new T.ExtrudeGeometry(cham(.205,.026),{depth:.025,bevelEnabled:false}),metal,-.13,.23,.4825);
  for(const x of [-.21,-.05])for(const y of [.15,.31])bolt(u,x,y,.471,'z');
  // 圓形貼紙：左紅右黑，下緣一條白底（型號欄）
  {const LR=.066,c=.036,zL=.5082;
   mesh(u,new T.CircleGeometry(LR,32,Math.PI/2,Math.PI),material(0xb3122a,.05,.55),-.13,.23,zL);
   mesh(u,new T.CircleGeometry(LR,32,-Math.PI/2,Math.PI),material(0x1f1f22,.05,.55),-.13,.23,zL);
   const bs=new T.Shape(),xw=Math.sqrt(LR*LR-c*c),aw=Math.asin(c/LR);bs.moveTo(-xw,-c);bs.lineTo(xw,-c);bs.absarc(0,0,LR,-aw,-Math.PI+aw,true);bs.closePath();
   mesh(u,new T.ShapeGeometry(bs,16),material(0xe9e6dc,0,.7),-.13,.23,zL+.0005);}
  box(u,.075,.028,.04,plugMat,-.13,.337,.49);
  box(u,.235,.19,.012,pcbMat,.17,.235,.43);
  for(const x of [.065,.275])for(const y of [.155,.315]){const post=mesh(u,new T.CylinderGeometry(.009,.009,.065,12),brass,x,y,.40);post.rotation.x=Math.PI/2;bolt(u,x,y,.446,'z');}
  box(u,.19,.033,.026,plugMat,.17,.30,.452);
  for(let j=0;j<4;j++){box(u,.042,.035,.026,plugMat,.09+j*.052,.19,.452);box(u,.027,.023,.015,dark,.09+j*.052,.23,.445);}
  const colors=[0x63a9d8,0xe6d34e,0x79a96a,0xd5a0b8,0xe6e6df,0x3066a5];
  for(let j=0;j<12;j++){const x=.09+j*.014;mesh(u,new T.TubeGeometry(new T.CatmullRomCurve3([[x,.30,.47],[x,.35,.49],[.31+j*.002,.36,.48],[.35,.29,.40]].map(a=>new T.Vector3(...a))),18,.003,6,false),material(colors[j%6],0,.7));}
  for(let j=0;j<8;j++){const x=.075+j*.027;mesh(u,new T.TubeGeometry(new T.CatmullRomCurve3([[x,.18,.47],[x,.13,.50],[.26,.10,.48],[.35,.17,.40]].map(a=>new T.Vector3(...a))),18,.004,6,false),material(colors[j%6],0,.7));}
  cable(u,[[.35,.29,.40],[.38,.35,.49],[.25,.39,.50],[-.04,.37,.49],[-.23,.39,.42]],.012);
  cable(u,[[.35,.17,.40],[.36,.10,.49],[.13,.08,.49],[-.26,.13,.44],[-.30,.27,.38]],.013);
  box(u,.075,.18,.0975,dark,-.36,.25,.31375);box(u,.10,.20,.022,metal,.38,.20,.31);   // V27: 左側深色盒往後接到框架立柱（原本懸空）
  box(u,.06,.12,.04,metal,.39,.22,.34);   // V27: 右側止擋墊片支架和側板之間的墊塊
  // V27: 電路板面的電子件安裝板：步進馬達、電路板、光纖放大器都鎖在這片板上，板子用三支支柱固定到框架立柱
  // V31: 整片安裝擋板從左側止擋板一路延伸到右側止擋板，步進馬達、主機板銅柱、DIN 軌、支柱都鎖在這片板上
  box(u,.71,.23,.008,metal,0,.235,.372);
  for(const x of [.03,.31])for(const y of [.13,.34])bolt(u,x,y,.381,'z');
  for(const x of [-.29,0,.29]){const sp=mesh(u,new T.CylinderGeometry(.012,.012,.103,16),metal,x,.14,.3165);sp.rotation.x=Math.PI/2;}
  box(u,.15,.02,.06,metal,-.325,.14,.40);   // 光纖放大器底下的 DIN 軌
  for(const y of [.14,.28])bolt(u,.41,y,.325,'z');
  // V9: photo-visible electronics, harness retainers and machined brackets.
  const black=material(0x25282b,.15,.48), ivory=material(0xe8e4d6,0,.65), red=material(0x850d19,.25,.23), steel=material(0xb7bec2,.75,.32);
  for(const x of [-.36,-.29]){
   box(u,.061,.205,.075,black,x,.235,.465);
   box(u,.055,.19,.009,dark,x,.235,.507);
   for(let k=0;k<5;k++)box(u,.042,.004,.012,metal,x,.15+k*.009,.513);
   box(u,.045,.025,.047,ivory,x,.35,.465);
   for(let k=0;k<2;k++)cable(u,[[x+k*.013-.007,.36,.465],[x+k*.013-.007,.40,.47],[-.20,.42,.50],[-.08,.38,.49]],.004);
  }
  // Motor face: recessed circular label with contrasting blocks, no invented serial number.
  for(const x of [-.20,-.06])for(const y of [.16,.30])bolt(u,x,y,.509,'z');
  // Side retaining plates and textured black pads.
  for(const side of [-1,1]){
   const x=side*.39;
   box(u,.084,.15,.022,steel,x,.22,.37);
   box(u,.075,.145,.018,black,x+side*.052,.22,.36);
   for(let i=0;i<8;i++)for(let j=0;j<5;j++)box(u,.006,.006,.004,dark,x+side*.052-.024+j*.012,.16+i*.016,.372);
   for(const y of [.17,.27])bolt(u,x,y,.386,'z');
   const pin=mesh(u,new T.CylinderGeometry(.009,.009,.065,20),steel,x,.148,.39);pin.rotation.z=Math.PI/2;
  }
  // Cable sleeves and ties follow the fixed harness, not the moving carriers.
  for(const [x,y,z] of [[-.21,.418,.497],[.03,.38,.49],[.27,.38,.49],[.27,.105,.48],[-.18,.12,.46]]){
   const sleeve=mesh(u,new T.CylinderGeometry(.016,.016,.026,16),ivory,x,y,z);sleeve.rotation.z=Math.PI/2;
   box(u,.012,.026,.025,black,x+.021,y,z);
  }
  for(let j=0;j<5;j++){box(u,.022,.009,.003,steel,.085+j*.035,.263,.439);}
  // V26: 馬達那一側的感測器橫桿（實物）：階梯狀鋁條，上面 4 顆 U 形光遮斷感測器偵測換手到位，線沿橫桿用束帶固定
  plate(u,[[-.34,.405],[.34,.405],[.34,.44],[.30,.46],[-.30,.46],[-.34,.44]],.008,0,0,-.302);
  for(const sx of [-1,1])box(u,.03,.03,.036,metal,sx*.17,.405,-.2815);
  // V31: 橫桿上的 4 顆 U 形光遮斷感測器先不畫（之後確認位置再補）
  for(const sx of [-1,1])bolt(u,sx*.18,.445,-.312,'z');
  cable(u,[[-.34,.42,-.322],[-.18,.414,-.326],[0,.416,-.326],[.18,.414,-.326],[.34,.42,-.322]],.0045);
  {const sleeveW=material(0xe8e4d6,0,.65);for(const x of [-.23,.04,.25]){const sl=mesh(u,new T.CylinderGeometry(.0075,.0075,.02,12),sleeveW,x,.415,-.326);sl.rotation.z=Math.PI/2;}
   for(const x of [-.12,.14,.31])box(u,.004,.016,.016,dark,x,.415,-.326);}
  return u;
 }

 // Cache geometry once. Merge fixed pieces by material while retaining independently animated assemblies.
 function mergePieces(root){
   root.updateMatrixWorld(true);const inverse=new T.Matrix4().copy(root.matrixWorld).invert(),groups=new Map(),remove=[];
   function collect(node){
     if(node!==root && node.userData.role)return;
     if(node.isMesh){const geo=(node.geometry.index?node.geometry.toNonIndexed():node.geometry.clone());
       geo.applyMatrix4(new T.Matrix4().multiplyMatrices(inverse,node.matrixWorld));
       if(!geo.attributes.normal)geo.computeVertexNormals();
       if(!groups.has(node.material))groups.set(node.material,[]);groups.get(node.material).push(geo);remove.push(node);
     }else node.children.forEach(collect);
   }
   collect(root);remove.forEach(m=>m.parent.remove(m));
   for(const [mat,geos] of groups){const pos=[],normal=[];for(const geo of geos){for(const v of geo.attributes.position.array)pos.push(v);for(const v of geo.attributes.normal.array)normal.push(v);geo.dispose();}
     const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(pos,3));geo.setAttribute('normal',new T.Float32BufferAttribute(normal,3));geo.computeBoundingSphere();root.add(new T.Mesh(geo,mat));
   }
 }
 // 原型第一次用到才建（全廠模擬不用精細版，載入時不多花時間）
 let prototype=null;
 function getPrototype(){if(prototype)return prototype;prototype=unit(0);const moving=[];prototype.traverse(o=>{if(o.userData.role)moving.push(o)});
   moving.forEach(mergePieces);mergePieces(prototype);return prototype;}
 // inward：-1＝整組轉 180°（電控面朝向另一組走行部）。轉在 orientation 上，外面設 root.rotation 不會蓋掉它
 function create(ox=0, inward=1){const root=new T.Group(),orientation=new T.Group();root.userData.ox=ox;root.userData.k=inward<0?-1:1;root.add(orientation);
   orientation.rotation.y=Math.PI/2+(inward<0?Math.PI:0);orientation.scale.setScalar(OHT_TRAVEL.scale);orientation.position.y=OHT_TRAVEL.base;
   const model=getPrototype().clone(true);orientation.add(model);root.userData.carriers=[];root.userData.wheels=[];root.userData.lowerGuides=[];root.userData.handWheels=[];
   model.traverse(o=>{const r=o.userData.role;if(r==='bodyMount')root.userData.mount=o;if(r==='carrier')root.userData.carriers.push(o);if(r==='travelWheel')root.userData.wheels.push(o);if(r==='lowerGuide')root.userData.lowerGuides.push(o);
     if(r==='handWheel'){let c=o.parent;while(c&&c.userData.role!=='carrier')c=c.parent;o.userData.side=c?c.userData.side:1;root.userData.handWheels.push(o);}});
   setHand(root,1);return root;
 }
 function setHand(root,p){p=Math.max(0,Math.min(1,p));for(const c of root.userData.carriers)c.position.set(c.userData.side*(.42-.29*p),.52+.14*p,0);
 root.traverse(o=>{const side=o.userData.side;if(o.userData.role==='sector')o.rotation.z=side*(GEAR_ROT_DOWN+(GEAR_ROT_UP-GEAR_ROT_DOWN)*p);});
 }
 // 走過 dist 公尺：走行輪轉；下導輪貼著軌道下緣被帶著轉（左右兩邊方向相反）。
 // contact(side) 回傳那一側的換手輪現在有沒有碰到導軌，碰到才轉（轉的量從開始碰到算起）
 function roll(root,dist,contact){
   const k=root.userData.k||1;   // 轉 180° 的那組：本地的前後、左右都反過來，輪子轉向跟著反
   for(const w of root.userData.wheels)w.rotation.y=-k*dist/OHT_TRAVEL.wheelRadius;
   for(const w of root.userData.lowerGuides)w.rotation.y=k*w.userData.side*dist/(w.userData.r*OHT_TRAVEL.scale);
   for(const w of root.userData.handWheels){const on=contact&&contact(k*w.userData.side);
     if(on){if(w.userData.d0==null)w.userData.d0=dist-(w.userData.a||0)*w.userData.r*OHT_TRAVEL.scale;w.userData.a=(dist-w.userData.d0)/(w.userData.r*OHT_TRAVEL.scale);w.rotation.y=k*w.userData.side*w.userData.a;}
     else w.userData.d0=null;}
 }
 // 回轉軸承以下固定在車身上：rel＝車身方向減掉這組走行部的方向（走行部轉彎時，底座轉回去對齊車身）
 function mountYaw(root,rel){const m=root.userData.mount;if(m)m.rotation.y=rel;}
 function update(root,v,front){const state=front?v.hf:v.hr;let p=(state||v.hand)==='down'?0:1;
   const sw=v.handSw;if(sw && (sw.which==='both'||!sw.which||sw.which===(front?'f':'r'))){const u=1-Math.max(0,Math.min(1,sw.t/HAND_TIME));const to=sw.to==='up'?1:0;p=p+(to-p)*(u*u*(3-2*u));}
   setHand(root,p);roll(root,v.dist||0,null);
 }
 return {create,setHand,update,roll,mountYaw};
})();

// 精細版才加的車頂零件（座標是車廂本地；來源 OHT_Travel_Model_V31）：
//   集電器：工字形斷面，沿車頭方向擺在車頂上；光學模組：灰殼＋紅窗、套在 U 形鈑金罩裡，罩腳站在集電器頂面，
//   背面出線接到後面那組走行部的光纖放大器（接哪裡是推測）
//   drop：車廂比走行部低多少（教學 0.10；全廠的車廂沒有往下移 → 0，集電器改放在車頂板下面、壓扁一點才不會撞到側移固定節）
function travelRoofParts(g, { own = [], drop = .10 } = {}) {
  const T = THREE;
  const mk = (color, metalness, roughness) => { const m = new T.MeshStandardMaterial({ color, metalness, roughness }); own.push(m); return m; };
  const colM = mk(0x202327, .35, .43), gm = mk(0x8d9296, .25, .5), fm = mk(0x50565b, .2, .5), lm = mk(0x15171a, .4, .4), rm = mk(0x8b101b, .2, .22), sm = mk(0xb8bec3, .7, .35), cm = mk(0x3c4146, .1, .6);
  const L = .48, w = .23, n = .19, h = drop ? .085 : .058, t = drop ? .014 : .010, roofY = drop ? -.165 : -.239;
  const prof = new T.Shape(), pts = [[-w, 0], [w, 0], [w, t], [n, t], [n, h - t], [w, h - t], [w, h], [-w, h], [-w, h - t], [-n, h - t], [-n, t], [-w, t]];
  prof.moveTo(...pts[0]); pts.slice(1).forEach(q => prof.lineTo(...q)); prof.closePath();
  const cg = new T.ExtrudeGeometry(prof, { depth: L, bevelEnabled: false }); cg.rotateY(Math.PI / 2); cg.translate(-L / 2, roofY, 0); own.push(cg);
  g.add(new T.Mesh(cg, colM));
  const dy = drop;   // V31 裡光學模組的座標是以走行部為準、車廂往下 0.10，換成車廂本地要加回來
  const part = (geo, m, x, y, z) => { own.push(geo); const o = new T.Mesh(geo, m); o.position.set(x, y + dy, z); g.add(o); return o; };
  const bx = (a, b, c, m, x, y, z) => part(new T.BoxGeometry(a, b, c), m, x, y, z);
  bx(.13, .12, .10, gm, 0, .015, .16); bx(.112, .085, .012, fm, 0, .015, .215); bx(.09, .065, .006, rm, 0, .015, .2235); bx(.004, .065, .007, fm, 0, .015, .2237);
  part(new T.CylinderGeometry(.026, .026, .07, 24), lm, 0, -.08, .16); part(new T.CylinderGeometry(.03, .03, .022, 24), lm, 0, -.095, .16);
  bx(.142, .004, .11, sm, 0, .077, .16);
  for (const s of [-1, 1]) { bx(.004, .257, .11, sm, s * .069, -.0515, .16); bx(.03, .004, .11, sm, s * .082, -.178, .16); }
  part(new T.TubeGeometry(new T.CatmullRomCurve3([[-.03, .02, .10], [-.03, .02, .072], [-.07, .035, .075], [-.11, .065, .11], [-.145, .062, .148], [-.17, .06, .151]].map(q => new T.Vector3(q[0], q[1] + dy, q[2]))), 40, .006, 8, false), cm, 0, -dy, 0);
  part(new T.CylinderGeometry(.011, .011, .02, 16), lm, -.03, .02, .10).rotation.x = Math.PI / 2;
}

;

// ===== track.js =====
// track.js — 鋁擠型軌道（沿整個軌道網路）、吊架、地面方向箭頭、Bay 名牌

// 軌道：C 形鋁擠型（下方開槽），天車的走行部在軌道裡面跑
//   直線段鋁色、彎道段淺綠色；頂板下方有非接觸供電線；外側有溝槽
// 軌道頂面是一大片平面：反光太強時，「高」畫質的環境反射會把天花板燈條照成一塊一塊的亮斑（彎道最明顯），所以霧一點、反射弱一點
const RAIL_LOOK = { metalness: 0.45, roughness: 0.7, envMapIntensity: 0.2 };
const railMat = mat(0xffffff, RAIL_LOOK); railMat.userData.even = true;   // even：擬真畫質時表面保持平整（realistic.js）
const TRACK_XRAY_MATERIALS=[railMat];
// ---------- 分岔／匯流處（照現場：分岔、匯流和彎道是一整片白色的板件，直軌是鋁擠型，兩者斷面一樣大）----------
// 每個分岔／匯流點，算出相連的各段從節點開始「跟其他路線還疊在一起」的長度 J；這段範圍叫「交會段」：
//   直軌在交會段也改用白色寬板件（跟彎軌一起掃），兩條路線的側壁互相讓開（不能穿過另一條的內部），
//   底部內翻邊也要讓出另一條路線的「縫」—— 不然天車轉進支線時，吊臂會穿過直軌的底板。
const RAIL_SEP = 1.0;                                 // 中心線離其他路線超過這個距離，就算分開了
const junctionRuns = new Map();                       // seg.id → [[a, b], ...]（該段上屬於交會段的里程）
const railJunction = (() => {
  const cells = new Map(), key = (x, z) => Math.floor(x) + ',' + Math.floor(z);
  const polyOf = sg => { const pts = []; for (let d = 0; d <= sg.len + 1e-6; d += .05) pts.push(sg.at(Math.min(d, sg.len))); return pts; };
  const distTo = (p, pts) => { let m = Infinity; for (let i = 0; i + 1 < pts.length; i++) { const a = pts[i], b = pts[i + 1], vx = b[0] - a[0], vz = b[1] - a[1], den = vx * vx + vz * vz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vz) / den)); m = Math.min(m, Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vz)); } return m; };
  const addRun = (sg, r) => { if (!junctionRuns.has(sg.id)) junctionRuns.set(sg.id, []); junctionRuns.get(sg.id).push(r); };
  const addEdges = (sg, a, b) => { for (let d = a; d < b - 1e-6; d += .08) { const p = sg.at(d), q = sg.at(Math.min(b, d + .08)), k = key((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
    if (!cells.has(k)) cells.set(k, []); cells.get(k).push({ id: sg.id, a: p, b: q }); } };
  nodes.filter(n => n.out.length > 1 || n.in.length > 1).forEach(n => {
    const div = n.out.length > 1, group = div ? n.out : n.in, near = sg => div ? d => sg.at(Math.min(d, sg.len)) : d => sg.at(Math.max(0, sg.len - d));
    const polys = new Map(group.map(sg => [sg.id, polyOf(sg)]));
    let J = 0;
    for (const sg of group) {                       // 這條路線離同一點分出去的其他路線多遠才算分開
      const at = near(sg); let d = 0;
      for (; d < Math.min(sg.len, 7); d += .05) { const p = at(d); if (group.every(o => o === sg || distTo(p, polys.get(o.id)) > RAIL_SEP)) break; }
      J = Math.max(J, d);
    }
    J = Math.min(J + .3, 7);
    for (const sg of group) { const L = Math.min(J, sg.len); if (div) { addRun(sg, [0, L]); addEdges(sg, 0, Math.min(sg.len, L + .5)); } else { addRun(sg, [sg.len - L, sg.len]); addEdges(sg, Math.max(0, sg.len - L - .5), sg.len); } }
    for (const sg of div ? n.in : n.out) { const L = Math.min(1.0, sg.len); if (div) addRun(sg, [sg.len - L, sg.len]); else addRun(sg, [0, L]); }
  });
  // (x, z) 離「別條」路線中心線多遠（只看交會段附近；遠的回傳 Infinity）
  return (x, z, own) => { const ix = Math.floor(x), iz = Math.floor(z); let m = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const e of cells.get((ix + dx) + ',' + (iz + dz)) || []) {
      if (e.id === own) continue; const vx = e.b[0] - e.a[0], vz = e.b[1] - e.a[1], den = vx * vx + vz * vz || 1;
      const t = Math.max(0, Math.min(1, ((x - e.a[0]) * vx + (z - e.a[1]) * vz) / den)); m = Math.min(m, Math.hypot(x - e.a[0] - t * vx, z - e.a[1] - t * vz)); }
    return m; };
})();
const railJunctionCavity = (x, z, own) => railJunction(x, z, own) < .286;   // 在別條路線的槽裡面（側壁要讓開）
const inJunctionRun = (sg, d) => (junctionRuns.get(sg.id) || []).some(([a, b]) => d > a - 1e-6 && d < b + 1e-6);

{
  const STEP = 0.3;                                   // 每一小段軌道的長度
  const samples = [];                                 // [x0, z0, x1, z1, 是否彎道]
  const curveRuns = [];                               // 用白色寬板件掃出來的區間：彎道＋交會段
  segs.forEach(sg => {
    const cuts=[0];let previous=sg.curveAt(0);
    for(let d=.02;d<sg.len+.02;d+=.02){
      const end=Math.min(d,sg.len), current=sg.curveAt(end);
      if(current!==previous){let lo=Math.max(0,d-.02),hi=end;
        for(let j=0;j<24;j++){const mid=(lo+hi)/2;if(sg.curveAt(mid)===previous)lo=mid;else hi=mid;}
        cuts.push((lo+hi)/2);previous=current;
      }
    }
    for(const lift of lifterCuts(sg)) cuts.push(...lift);
    for(const r of junctionRuns.get(sg.id)||[]) cuts.push(Math.max(0,r[0]),Math.min(sg.len,r[1]));
    cuts.push(sg.len);cuts.sort((a,b)=>a-b);
    for(let j=0;j+1<cuts.length;j++){
      const a=cuts[j],b=cuts[j+1],mid=(a+b)/2;if(b-a<1e-7||onLifter(sg,mid,LIFT_HALF))continue;
      if(sg.curveAt(mid)||inJunctionRun(sg,mid)){
        const last=curveRuns[curveRuns.length-1];                 // 接在一起的區間併成一段，掃出來才不會有接縫
        if(last&&last[0]===sg&&Math.abs(last[2]-a)<1e-6)last[2]=b;else curveRuns.push([sg,a,b]);
        continue;
      }
      const n=Math.max(1,Math.ceil((b-a)/STEP));
      for(let i=0;i<n;i++) samples.push([...sg.at(a+(b-a)*i/n),...sg.at(a+(b-a)*(i+1)/n),false,sg.id]);
    }
  });
  function lifterCuts(sg){return LIFTERS.filter(l=>l.seg===sg).map(l=>[Math.max(0,l.d-LIFT_HALF),Math.min(sg.len,l.d+LIFT_HALF)]);}
  // ---------- 彎道／交會段：白色寬板件（照現場照片），斷面沿路線連續掃出來 ----------
  {
    // 斷面跟直軌一樣大（外緣 ±0.31，現場彎道件跟直軌是同一個尺寸，只是顏色、做法不同）；裡面的槽、底部內翻邊和縫也一樣
    const W = .31;
    const OUT = [[-W, .302], [W, .302], [W, -.15]];
    const sub = (p, q, step) => { const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step)), o = []; for (let i = 0; i < n; i++) o.push([p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n]); return o; };
    // 底部（y ≤ -0.12）的邊切細：交會處要一小格一小格判斷是不是落在別條路線的縫裡
    // 縫 ±0.174、內壁 ±0.287：跟走行機構模型（travel_mechanism.js）對齊，下導輪剛好貼著縫邊、走行輪踩在內翻邊上
    const RAW = [...OUT, [.174, -.15], [.174, -.12], [.287, -.12], [.287, .284], [-.287, .284], [-.287, -.12], [-.174, -.12], [-.174, -.15], [-W, -.15]];
    const PROF = RAW.flatMap((p, k) => { const q = RAW[(k + 1) % RAW.length]; return p[1] <= -.11 && q[1] <= -.11 ? sub(p, q, .04) : [p]; });
    const runs = curveRuns;
    const runFrames = runs.map(([sg, a, b]) => {
      const frames = []; let last = null;
      const frame = distance => { const f = frameAt(sg, distance), pa = sg.at(Math.max(0, distance - .0001)), pb = sg.at(Math.min(sg.len, distance + .0001));
        const tangent = Math.atan2(pb[1] - pa[1], pb[0] - pa[0]); f.th = -tangent; f.nx = -Math.sin(tangent); f.nz = Math.cos(tangent); f.railOwner = sg.id; return f; };
      for (let d = a; d <= b + 1e-6; d += 0.02) {
        const f = frame(Math.min(d, b));
        if (!last) { frames.push(f); last = f; continue; }
        let dth = Math.abs(f.th - last.th); if (dth > Math.PI) dth = 2 * Math.PI - dth;
        const step = railJunction(f.x, f.z, sg.id) < 1.2 ? .05 : .8;          // 交會處切細，縫才切得準
        if (dth > 0.05 || Math.hypot(f.x - last.x, f.z - last.z) > step) { frames.push(f); last = f; }
      }
      const end = frame(b);
      if (Math.hypot(last.x - end.x, last.z - end.z) > 1e-7) frames.push(end);
      return frames;
    });
    const sweepMesh = (prof, material, cast, opt = {}) => {
      if(cast)TRACK_XRAY_MATERIALS.push(material);
      // 不用 polygonOffset：它依斜率把面往鏡頭拉，側壁（斜著看幾乎是垂直的面）被拉得最多，頂邊就從頂板透出來，看起來像黑線。
      // 交會處兩條路線的板件同色同高，重疊也看不出來；直軌在交會段已經不畫，不會跟板件打架。
      const pos = [], nor = [];
      const edgeN = prof.map((p, k) => { const q = prof[(k + 1) % prof.length], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy); return [-dy / l, dx / l]; });
      const ring = f => prof.map(([x, y]) => [f.x + x * f.nx, H + y, f.z + x * f.nz]);
      const tri = (a, b, c, na, nb, nc) => { pos.push(...a, ...b, ...c); nor.push(...na, ...nb, ...nc); };
      const quad = (A, B, C, D, n0, n1) => {
        const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
        const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;   // 三角形繞向要跟法線同一邊（外面看得到）
        if (cx * n0[0] + cy * n0[1] + cz * n0[2] >= 0) { tri(A, B, C, n0, n0, n1); tri(A, C, D, n0, n1, n1); }
        else { tri(A, C, B, n0, n1, n0); tri(A, D, C, n0, n1, n1); }
      };
      // 交會處不是整片面「留或丟」（一格一格判斷，邊緣會變成鋸齒，兩條路線的階梯轉角還會剛好都沒畫、留下縫），
      // 而是算出每個頂點離別條路線多遠，沿著交界線把三角形精確切開：側壁離別條路線中心 < 0.30 讓開、底板 < 0.18 讓開（縫）
      const limits = prof.map((p, k) => { const q = prof[(k + 1) % prof.length];
        return Math.abs(p[1] - q[1]) > Math.abs(p[0] - q[0]) ? .30 : (p[1] <= -.11 && q[1] <= -.11 ? .18 : -1); });
      const tri3 = (A, B, C, fa, fb, fc, na, nb, nc) => {
        if (fa >= 0 && fb >= 0 && fc >= 0) { tri(A, B, C, na, nb, nc); return; }
        if (fa < 0 && fb < 0 && fc < 0) return;
        const P = [A, B, C], F = [fa, fb, fc], N = [na, nb, nc], poly = [];
        for (let i = 0; i < 3; i++) { const j = (i + 1) % 3;
          if (F[i] >= 0) poly.push([P[i], N[i]]);
          if ((F[i] >= 0) !== (F[j] >= 0)) { const t = F[i] / (F[i] - F[j]), L = (u, v) => u.map((x, k) => x + (v[k] - x) * t); poly.push([L(P[i], P[j]), L(N[i], N[j])]); } }
        for (let i = 1; i + 1 < poly.length; i++) tri(poly[0][0], poly[i][0], poly[i + 1][0], poly[0][1], poly[i][1], poly[i + 1][1]);
      };
      const quadClip = (A, B, C, D, n0, n1, fA, fB, fC, fD) => {   // A,B 在前一個斷面，C,D 在下一個斷面（A→B 是斷面上的一條邊）
        const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
        const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;   // 三角形繞向要跟法線同一邊（外面看得到）
        if (cx * n0[0] + cy * n0[1] + cz * n0[2] >= 0) { tri3(A, B, C, fA, fB, fC, n0, n0, n1); tri3(A, C, D, fA, fC, fD, n0, n1, n1); }
        else { tri3(A, C, B, fA, fC, fB, n0, n1, n0); tri3(A, D, C, fA, fD, fC, n0, n1, n1); }
      };
      runFrames.forEach(frames => {
        let r0 = ring(frames[0]), d0 = r0.map(v => Math.min(9, railJunction(v[0], v[2], frames[0].railOwner)));
        for (let i = 0; i + 1 < frames.length; i++) {
          const f0 = frames[i], f1 = frames[i + 1], r1 = ring(f1), d1 = r1.map(v => Math.min(9, railJunction(v[0], v[2], f1.railOwner)));
          for (let k = 0; k < prof.length; k++) {
            const k2 = (k + 1) % prof.length, [ex, ey] = edgeN[k], L = limits[k];
            const n0 = [ex * f0.nx, ey, ex * f0.nz], n1 = [ex * f1.nx, ey, ex * f1.nz];
            if (L < 0) { quad(r0[k], r0[k2], r1[k2], r1[k], n0, n1); continue; }
            quadClip(r0[k], r0[k2], r1[k2], r1[k], n0, n1, d0[k] - L, d0[k2] - L, d1[k2] - L, d1[k] - L);
          }
          r0 = r1; d0 = d1;
        }
        // 板件兩端：比直軌寬出來的那一圈要封起來（接直軌的地方看得到端面）
        if (opt.caps) for (const [f, sgn] of [[frames[0], -1], [frames[frames.length - 1], 1]]) {
          const n = [sgn * -f.nz, 0, sgn * f.nx], tx = -f.nz, tz = f.nx;            // 行進方向
          const P = (x, y) => [f.x + x * f.nx, H + y, f.z + x * f.nz];
          for (const sd of [-1, 1]) {
            const A = P(sd * .31, .302), B = P(sd * W, .302), Cc = P(sd * W, -.15), D = P(sd * .31, -.15);
            if (railJunction(f.x + sd * .37 * f.nx, f.z + sd * .37 * f.nz, f.railOwner) < .45) continue;   // 端面落在交會處（被另一條蓋住）
            const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
            const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            if (cx * n[0] + cy * n[1] + cz * n[2] >= 0) { tri(A, B, Cc, n, n, n); tri(A, Cc, D, n, n, n); } else { tri(A, Cc, B, n, n, n); tri(A, D, Cc, n, n, n); }
          }
        }
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      const m = new THREE.Mesh(g, material); m.renderOrder = 1; m.castShadow = cast; m.frustumCulled = false; scene.add(m);
    };
    const rect = (cx, cy, hx, hy) => [[cx - hx, cy + hy], [cx + hx, cy + hy], [cx + hx, cy - hy], [cx - hx, cy - hy]];
    const plateMat = mat(0xf1eee6, RAIL_LOOK); plateMat.userData.even = true;
    sweepMesh(PROF, plateMat, true);                                     // 白色板件本體（彎道、分岔、匯流）
    sweepMesh(rect(0, 0.274, 0.025, 0.01), mat(0x1b1f24, { roughness: 0.8 }), false, { offset: false });   // 供電線（藏在頂板下面 2 cm：不能也往鏡頭拉，不然遠一點看會透出頂板，變成一條黑線）
  }
  const N = samples.length;
  const grooveMat = mat(0x8a939b, { metalness: 0.5 }); grooveMat.userData.fineDetail = true; grooveMat.userData.even = true; TRACK_XRAY_MATERIALS.push(grooveMat);   // 外側溝槽：只在「高」畫質畫（scene.js applyGfx；遠看看不出來，卻有幾十萬個三角形）
  const parts = [ // [幾何, y 偏移, 側向偏移, 是否套用軌道顏色, 材質]
    [new THREE.BoxGeometry(1, 0.018, 0.62), 0.293, 0, true],       // 頂板
    [new THREE.BoxGeometry(1, 0.452, 0.023), 0.076, 0.2985, true],      // 側壁（內面 ±0.287，外面 ±0.31）
    [new THREE.BoxGeometry(1, 0.452, 0.023), 0.076, -0.2985, true],
    [new THREE.BoxGeometry(1, 0.03, 0.113), -0.135, 0.2305, true],  // 底部內翻邊（走行輪壓在這上面跑；縫 ±0.174）
    [new THREE.BoxGeometry(1, 0.03, 0.113), -0.135, -0.2305, true],
    [new THREE.BoxGeometry(1, 0.02, 0.05), 0.274, 0, false, mat(0x1b1f24, { roughness: 0.8 })],  // 供電線
    ...[0.095, 0.035, -0.025, -0.085].flatMap(y => [              // 側面 T 型溝槽：每邊四條
      [new THREE.BoxGeometry(1, 0.016, 0.012), y, 0.312, false, grooveMat],
      [new THREE.BoxGeometry(1, 0.016, 0.012), y, -0.312, false, grooveMat],
    ]),
  ].map(([geo, oy, oz, colored, m]) => {
    const im = new THREE.InstancedMesh(geo, m || railMat, N); im.castShadow = colored; im.frustumCulled = false; scene.add(im);
    return { im, oy, oz, colored };
  });
  const ALU = new THREE.Color(0xd3d9de), MINT = new THREE.Color(0xa6dcc6), ZERO_M = new THREE.Matrix4().makeScale(0, 0, 0);
  const d = new THREE.Object3D();
  samples.forEach(([x0, z0, x1, z1, curve, owner], i) => {
    const ang = Math.atan2(-(z1 - z0), x1 - x0), len = Math.hypot(x1 - x0, z1 - z0);   // 彎道外緣比中心線長，片段要拉長一點才不會在外緣留下鋸齒缺口
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    d.rotation.set(0, ang, 0); d.scale.set(len, 1, 1);
    // 彎道段（淺綠）稍微抬高 3 mm、側壁往內縮 4 mm：分岔／合流處直軌和彎軌重疊時，兩片才不會在同一個平面上互相閃爍（Z-fighting）
    const lift = curve ? 0.003 : 0, inset = curve ? 0.004 : 0;
    for (const p of parts) {
      if (curve) { p.im.setMatrixAt(i, ZERO_M); if (p.colored) p.im.setColorAt(i, MINT); continue; }   // 彎道整個由連續曲面負責（本體、溝槽、供電線）
      const oz = p.oz ? p.oz - Math.sign(p.oz) * inset : 0;
      d.position.set(mx + oz * Math.sin(ang), H + p.oy + lift, mz + oz * Math.cos(ang));
      if(Math.abs(p.oz)>=.28&&railJunctionCavity(d.position.x,d.position.z,owner)){
        p.im.setMatrixAt(i,ZERO_M);if(p.colored)p.im.setColorAt(i,ALU);continue;
      }
      d.updateMatrix(); p.im.setMatrixAt(i, d.matrix);
      if (p.colored) p.im.setColorAt(i, curve ? MINT : ALU);
    }
  });
  parts.forEach(p => { if (p.colored) p.im.instanceColor.needsUpdate = true; });

  // 沿每段軌道每隔 every 公尺放一個東西（回傳位置與轉角）
  const along = (every, offset, fn) => segs.forEach(sg => {
    for (let s = offset; s < sg.len - 0.2; s += every) { if (onLifter(sg, s, LIFT_HALF + 0.6)) continue; const f = frameAt(sg, s); fn(f); }
  });
  // 分岔、合流處兩段軌道疊在一起：吊架、固定座各段各算會重複放在同一個位置，所以太靠近已經放過的就跳過
  const spaced = r => { const cell = new Map(), key = (i, j) => i * 100003 + j;
    return (x, z) => { const i = Math.floor(x / r), j = Math.floor(z / r);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const [px, pz] of cell.get(key(i + a, j + b)) || []) if (Math.hypot(px - x, pz - z) < r) return false;
      const k = key(i, j); if (!cell.has(k)) cell.set(k, []); cell.get(k).push([x, z]); return true; }; };
  const placeInst = (geo, material, list) => { material.userData.even = true;
    const im = new THREE.InstancedMesh(geo, material, list.length); im.castShadow = true; im.frustumCulled = false;
    list.forEach(([x, y, z, ang, sy], i) => { d.position.set(x, y, z); d.rotation.set(0, ang, 0); d.scale.set(1, sy || 1, 1); d.updateMatrix(); im.setMatrixAt(i, d.matrix); });
    scene.add(im);
  };
  // 軌道頂部兩側邊緣的小固定座（每 2 公尺一組）
  const clamps = [];
  const clampOk = spaced(0.35);
  along(2, 1, f => [-0.27, 0.27].forEach(oz => { const x = f.x + oz * f.nx, z = f.z + oz * f.nz; if (clampOk(x, z)) clamps.push([x, H + 0.337, z, f.th]); }));
  placeInst(new THREE.BoxGeometry(0.12, 0.07, 0.07), mat(0xc9ced3, { metalness: 0.65, roughness: 0.3 }), clamps);
  // 吊架＋軌道上方固定座（每 4 公尺）
  const hangers = [], brackets = [];
  const hangOk = spaced(1.6);
  along(4, 0.5, f => { if (!hangOk(f.x, f.z)) return; hangers.push([f.x, (H + 0.4 + 10.5) / 2, f.z, 0, 10.5 - H - 0.4]);   /* 吊桿從固定座上面（H+0.4）往上到天花板，不能伸進軌道裡 */ brackets.push([f.x, H + 0.352, f.z, f.th]); });
  placeInst(new THREE.CylinderGeometry(0.05, 0.05, 1, 14), mat(0x8a949d, { metalness: 0.5 }), hangers);
  placeInst(new THREE.BoxGeometry(0.28, 0.1, 0.72), mat(0xc7cdd3, { metalness: 0.6 }), brackets);

  // 地面方向箭頭（每 6 公尺，畫在軌道正下方）
  const arrowMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.35 });
  const shape = new THREE.Shape(); shape.moveTo(0.5, 0); shape.lineTo(-0.35, 0.35); shape.lineTo(-0.15, 0); shape.lineTo(-0.35, -0.35); shape.closePath();
  const ag = new THREE.ShapeGeometry(shape);
  const arrows = [];
  along(6, 2, f => arrows.push(f));
  const aim = new THREE.InstancedMesh(ag, arrowMat, arrows.length); aim.frustumCulled = false;
  const ae = new THREE.Euler(), aq = new THREE.Quaternion(), ap = new THREE.Vector3(), as = new THREE.Vector3(1, 1, 1), am = new THREE.Matrix4();
  arrows.forEach((f, i) => aim.setMatrixAt(i, am.compose(ap.set(f.x, 0.03, f.z), aq.setFromEuler(ae.set(-Math.PI / 2, 0, f.th)), as)));
  scene.add(aim);

  // 區塊名牌（浮在區塊中心上方，從遠處就看得到）
  ZONES.forEach(z => {
    const lb = makeLabel(`${z.name} 區`, { scale: 6, w: 200, bg: 'rgba(15,23,42,.75)', fg: '#7dd3fc' });
    lb.position.set(z.cx - 12, H + 6, z.zc); scene.add(lb);
  });
  // Bay 名牌（掛在 Bay 底端 U 彎上方）
  bays.forEach(b => {
    const lb = b.maint ? makeLabel(`BAY ${b.name} 車輛維修區`, { scale: 1.8, w: 380, bg: 'rgba(180,83,9,.92)' })
      : makeLabel('BAY ' + b.name, { scale: 1.8, w: 220, bg: 'rgba(30,64,175,.9)' });
    const zEnd = b.north ? b.zone.zc - MAIN_R - (b.len - MAIN_R) - BAY_W - 0.6 : b.zone.zc + MAIN_R + (b.len - MAIN_R) + BAY_W + 0.6;
    lb.position.set(b.x, H + 1.3, zEnd); scene.add(lb); labels.push(lb);
  });
}

;

// ===== lifter_station.js =====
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

;

// ===== lifter3d.js =====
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

;

// ===== factory.js =====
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

;

// ===== detail.js =====
// detail.js — 畫質細節：高架地板材質、機台／Load Port 外觀細節、軌道接頭與分岔／合流彎軌、
//             「高」畫質才開的光影（環境反射、燈光平衡、陰影偏移）
// 全部合併成少數幾個網格（makeBatch），不增加太多繪圖次數；放在 factory.js、track.js 之後載入。

// ---------- 高架地板：600 mm 方形穿孔地板 ----------
(function floorTiles() {
  if (BENCH) return;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#56606b'; g.fillRect(0, 0, 256, 256);
  const pad = 22, n = 9, step = (256 - pad * 2) / (n - 1);                 // 中間一塊穿孔區
  g.fillStyle = '#434c56';
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { g.beginPath(); g.arc(pad + i * step, pad + j * step, 5.2, 0, Math.PI * 2); g.fill(); }
  g.strokeStyle = '#2f363e'; g.lineWidth = 6; g.strokeRect(0, 0, 256, 256);   // 地板接縫
  g.strokeStyle = '#6a747f'; g.lineWidth = 2; g.strokeRect(5, 5, 246, 246);   // 邊緣倒角的亮邊
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(FLOOR_W / 0.6, FLOOR_D / 0.6);
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  floor.material.map = tex; floor.material.color.set(0xffffff); floor.material.roughness = 0.82; floor.material.metalness = 0.1;
  floor.material.needsUpdate = true;
  grid.visible = false;                                                     // 地板本身就有接縫，不用格線
})();

// ---------- 機台與 Load Port 細節 ----------
const detailBatch = makeBatch();
const LPD = { mesh: null, tmp: new THREE.Matrix4(), m: new THREE.Matrix4(), s: new THREE.Matrix4() };
{
  const B = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const D = {
    plinth: B(MACH_W + 0.1, 0.12, MACH_D + 0.1), frameH: B(2.5, 0.05, 0.035), frameV: B(0.05, 1.7, 0.035),
    lowerPanel: B(MACH_W, 0.95, 0.02), seamV: B(0.012, 2.75, 0.02), seamH: B(MACH_W + 0.02, 0.012, 0.02),
    handle: B(0.03, 0.26, 0.04), sideSeam: B(0.02, 2.75, 0.012),
    topBox: B(1.2, 0.26, 1.6), grille: B(1.0, 0.012, 1.4), duct: new THREE.CylinderGeometry(0.17, 0.17, 0.55, 28), ductCap: new THREE.CylinderGeometry(0.2, 0.2, 0.05, 28),
    tray: B(0.3, 0.06, MACH_D - 0.4), emoPlate: B(0.17, 0.17, 0.02), emo: new THREE.CylinderGeometry(0.05, 0.055, 0.05, 24),
    lpLow: B(0.95, 1.09, 0.075), lpTop: B(0.95, 0.13, 0.075), lpSide: B(0.145, 0.53, 0.075),
    lpPanel: B(0.4, 0.17, 0.02), lpBtn: new THREE.CylinderGeometry(0.026, 0.026, 0.02, 16), lpFoot: B(1.0, 0.06, 1.0),
  };
  const emoRot = new THREE.Matrix4().makeRotationX(Math.PI / 2);
  D.emo.applyMatrix4(emoRot); D.lpBtn.applyMatrix4(emoRot);
  const lpDoors = [];
  machines.forEach(m => {
    const dc = m.ports.reduce((a, p) => a + p.d, 0) / m.ports.length;
    const g = groupAt(m.seg, dc), zc = -(MACH_F + MACH_D / 2), zf = -MACH_F;   // 機台中心 z、正面（朝軌道、Load Port 那一面）
    const add = (geo, col, x, y, z) => detailBatch.add(geo, col, g, x, y, z);
    add(D.plinth, 0x2a3036, 0, 0.06, zc);                                  // 底座踢腳板
    add(D.lowerPanel, 0xbfc7ce, 0, 0.6, zf + 0.012);                       // 正面下半部面板
    add(D.frameH, 0x9aa5af, 0, 2.725, zf + 0.025); add(D.frameH, 0x9aa5af, 0, 1.075, zf + 0.025);   // 黑色觀察窗的外框
    add(D.frameV, 0x9aa5af, -1.225, 1.9, zf + 0.025); add(D.frameV, 0x9aa5af, 1.225, 1.9, zf + 0.025);
    [-MACH_W / 2, MACH_W / 2].forEach(x => {                                // 兩側（長邊）的維修門：接縫＋把手
      [zf - 1.2, zf - 2.4, zf - 3.6].forEach(z => add(D.sideSeam, 0x8b949d, x + Math.sign(x) * 0.006, 1.5, z));
      [zf - 1.8, zf - 3.0].forEach(z => add(D.handle, 0x3b434b, x + Math.sign(x) * 0.02, 1.45, z));
    });
    add(D.seamH, 0x8b949d, 0, 2.98, zf + 0.01);                             // 頂邊收邊
    add(D.topBox, 0xc6cdd4, 0.2, 3.13, zc - 0.3);                          // 頂部控制箱＋排風口
    add(D.grille, 0x59626b, 0.2, 3.267, zc - 0.3);
    add(D.duct, 0x9aa3ab, 0.8, 3.27, zc - 1.5); add(D.ductCap, 0x7c858e, 0.8, 3.55, zc - 1.5);
    add(D.duct, 0x9aa3ab, -0.7, 3.27, zc - 1.3); add(D.ductCap, 0x7c858e, -0.7, 3.55, zc - 1.3);
    add(D.tray, 0x6b747d, -1.15, 3.03, zc);                               // 頂部背面的線槽
    add(D.emoPlate, 0xf2c200, 0, 2.85, zf + 0.012); add(D.emo, 0xd62828, 0, 2.85, zf + 0.045);   // 緊急停止按鈕（正面觀察窗上方）
    m.ports.forEach(p => {                                                  // Load Port：靠機台的直立面板（FIMS 開門口）、底座操作面板
      const lx = p.d - dc;
      // FIMS 對接面：中間是開門口（FOUP 門 0.6×0.5 m 剛好塞得進去），FOUP 前移 250 mm 後外殼正面貼平這片面板
      //   外殼前緣對接後在 z = -0.575（＝ -(0.25 + 0.325)）；開門口後面就是機台的黑色觀察窗，看起來是一個深色的洞
      const PZ = -0.6145;                                                     // 面板 z：-0.652 ～ -0.577，跟對接後的外殼留 2 mm，兩個面才不會疊在一起閃
      add(D.lpLow, 0xb6bfc7, lx, 0.545, PZ);                                 // 開門口下方
      add(D.lpTop, 0xb6bfc7, lx, 1.685, PZ);                                // 開門口上方
      add(D.lpSide, 0xb6bfc7, lx - 0.4025, 1.355, PZ); add(D.lpSide, 0xb6bfc7, lx + 0.4025, 1.355, PZ);   // 開門口兩側
      // Load Port 自己的門（關著時擋住開門口；FOUP 對接後跟 FOUP 門扣在一起，一起退後、下降）
      g.updateMatrixWorld(true);
      p.lpDoor = { idx: lpDoors.length, base: new THREE.Matrix4().multiplyMatrices(g.matrixWorld, new THREE.Matrix4().makeTranslation(lx, 1.35, -0.6075)), open: -1 };
      lpDoors.push(p);
      add(D.lpFoot, 0x2f363d, lx, 0.03, 0);
      add(D.lpPanel, 0x1f252b, lx, 0.5, 0.486);
      add(D.lpBtn, 0x22c55e, lx - 0.09, 0.5, 0.5); add(D.lpBtn, 0xfacc15, lx, 0.5, 0.5); add(D.lpBtn, 0x60a5fa, lx + 0.09, 0.5, 0.5);
    });
    scene.remove(g);
  });
  // 前面 0.6015、後面 0.6135：比機台黑色觀察窗（前面 -0.605）凸出 3.5 mm，不會跟它疊在一起閃
  const dim = new THREE.InstancedMesh(new THREE.BoxGeometry(0.64, 0.5, 0.012), mat(0x59616a, { metalness: 0.45, roughness: 0.4 }), Math.max(1, lpDoors.length));
  dim.castShadow = false; dim.receiveShadow = true; dim.count = lpDoors.length; scene.add(dim);
  LPD.mesh = dim;
  // 開門口後面的機台內部空間（EFEM）：晶圓被取出時是「進到一個空間裡」，不是被機台正面切掉
  //   機台正面的黑色觀察窗是實心的，挖不開，所以用模板緩衝（stencil）：
  //   1. 開門口畫一片看不見的「洞口」，只在 stencil 寫 1（被 Load Port 框、FOUP、晶圓擋住的地方就不會寫到）
  //   2. 在洞口範圍裡把深度重設到機台裡面（一片看不見的板子，深度測試一律通過）
  //   3. 再畫內部空間（深灰色的盒子內壁）、機械手臂和正在被取出的晶圓，都只畫在 stencil＝1 的地方
  const N = Math.max(1, lpDoors.length), st = (m, func, op) => Object.assign(m, { stencilWrite: true, stencilRef: 1, stencilFunc: func, stencilZPass: op || THREE.KeepStencilOp });
  const portal = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.66, 1), st(new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), THREE.AlwaysStencilFunc, THREE.ReplaceStencilOp), N);
  const reset = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.5, 2.5), st(new THREE.MeshBasicMaterial({ colorWrite: false, depthFunc: THREE.AlwaysDepth }), THREE.EqualStencilFunc), N);
  const room = new THREE.InstancedMesh(new THREE.BoxGeometry(1.2, 0.6, 0.9), st(mat(0x3a4148, { side: THREE.BackSide, roughness: 0.8 }), THREE.EqualStencilFunc), N);
  [[portal, 1], [reset, 2], [room, 3]].forEach(([m, o]) => { m.renderOrder = o; m.frustumCulled = false; m.castShadow = false; m.count = lpDoors.length; scene.add(m); });
  Object.assign(LPD, { portal, reset, room, roomM: new THREE.Matrix4().makeTranslation(0, 0, -0.4475), resetM: new THREE.Matrix4().makeTranslation(0, 0, -0.92) });
  lpDoors.forEach(p => { const d = p.lpDoor;
    LPD.m.multiplyMatrices(d.base, LPD.roomM); room.setMatrixAt(d.idx, LPD.m);       // 內部空間（EFEM）：寬 1.2 m、往機台裡 90 cm，裡面放取晶圓的機械手臂
    LPD.m.multiplyMatrices(d.base, LPD.resetM); reset.setMatrixAt(d.idx, LPD.m); });
  lpDoors.forEach(p => setLpDoor(p, 0));
}

// ---------- EFEM 機械手臂（青蛙腿型 frog-leg＋吸盤式托片）：從 FOUP 逐片取出／放回晶圓 ----------
//   座標用 Load Port 門的座標（d.base：x 左右、y 上下、+z 朝軌道／FOUP）。手臂中心（升降立柱）在開門口後面 0.8 m。
//   青蛙腿：中心兩隻上臂（各 0.4 m）往左右對稱張開，各接一隻前臂（0.4 m），兩隻前臂在手腕會合；
//   上臂張開角度 φ＝acos(D／0.8)（D＝中心到手腕距離），兩隻手臂同時往內收，手腕就沿直線往前推，托片一直朝 FOUP。
//   托片從手腕往前 0.38 m 是吸盤中心（＝晶圓中心）：托片伸進 FOUP 時，手腕還在機台裡面。
//   只畫在近處的機台（最多 32 台，跟近看晶圓同一批）；每個零件畫兩次：一般的一份＋只畫在開門口洞口裡的一份
const ARM = { L: 0.4, blade: 0.38, colZ: -0.8, floorY: -0.3, max: 32 };
const robot = (() => {
  const st = m => Object.assign(m.clone(), { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc });
  const link = (L, w, t, col) => { const b = makeBatch();                                     // 一隻手臂：沿 +x，兩端圓頭
    b.add(new THREE.BoxGeometry(L, t, w), col, null, L / 2, 0, 0);
    [0, L].forEach(x => b.add(new THREE.CylinderGeometry(w / 2, w / 2, t, 20), col, null, x, 0, 0)); return b.geometry(); };
  const col = (() => { const b = makeBatch();                                                  // 立柱（高度用 scale.y）＋頂端的轉盤
    b.add(new THREE.CylinderGeometry(0.075, 0.085, 1, 24), 0x8b949c, null, 0, 0.5, 0); return b.geometry(); })();
  const hub = new THREE.CylinderGeometry(0.055, 0.055, 0.03, 24);                                 // 手腕會合處的轉軸
  const blade = (() => { const b = makeBatch();                                               // 托片：根部＋兩根叉指，叉指上三個黑色吸盤
    b.add(new THREE.BoxGeometry(0.16, 0.004, 0.07), 0xd9dee2, null, 0.08, 0, 0);
    [-1, 1].forEach(k => b.add(new THREE.BoxGeometry(0.3, 0.004, 0.022), 0xd9dee2, null, 0.31, 0, k * 0.028));
    [[0.3, -0.028], [0.3, 0.028], [0.44, 0]].forEach(([x, z]) => b.add(new THREE.CylinderGeometry(0.011, 0.011, 0.0015, 14), 0x1a1d21, null, x, 0.00275, z));
    b.add(new THREE.BoxGeometry(0.03, 0.004, 0.078), 0xd9dee2, null, 0.44, 0, 0); return b.geometry(); })();
  // 每個零件：[形狀, 每台幾個]
  const defs = [[col, 1], [link(ARM.L, 0.1, 0.026, 0xe7eaed), 2], [link(ARM.L, 0.075, 0.02, 0xdfe3e7), 2], [hub, 1], [blade, 1]];
  const parts = defs.map(([g, k], idx) => {
    const m = idx === 3 ? mat(0xb7bec5, { metalness: 0.45, roughness: 0.4 }) : vcMat({ metalness: 0.3, roughness: 0.45 });
    return [m, st(m)].map((mm, i) => { const im = new THREE.InstancedMesh(g, mm, ARM.max * k);
      im.count = 0; im.frustumCulled = false; im.castShadow = false; im.renderOrder = i ? 4 : 0; scene.add(im); return im; });
  });
  return { parts, per: defs.map(d => d[1]), m: new THREE.Matrix4(), t: new THREE.Matrix4(), r: new THREE.Matrix4(), sc: new THREE.Matrix4() };
})();
// 一台手臂的姿勢：armX＝托片伸出量（0＝吸盤在 FOUP 裡的晶圓中心，0.62＝收回機台裡），padTop＝吸盤上緣高度（門座標）
function robotPose(p, n, armX, padTop) {
  const d = p.lpDoor, R = robot, put = (k, slot, x, y, z, ang, sy) => {
    R.t.makeTranslation(x, y, z).multiply(R.r.makeRotationY(ang)); if (sy) R.t.multiply(R.sc.makeScale(1, sy, 1));
    R.m.multiplyMatrices(d.base, R.t); R.parts[k].forEach(im => im.setMatrixAt(n * R.per[k] + slot, R.m)); };
  const L = ARM.L, pz = 0.3425 - armX, wz = pz - ARM.blade, D = Math.max(0.08, Math.min(2 * L - 1e-3, wz - ARM.colZ));
  const phi = Math.acos(D / (2 * L)), ex = L * Math.sin(phi), ez = ARM.colZ + L * Math.cos(phi), wzz = ARM.colZ + D;
  const yB = padTop - 0.0015 - 0.002, y2 = yB - 0.014, y1 = y2 - 0.023, yc = y1 - 0.013;
  put(0, 0, 0, ARM.floorY, ARM.colZ, 0, Math.max(0.02, yc - ARM.floorY));                       // 立柱（升降軸）
  [-1, 1].forEach((k, i) => {
    put(1, i, 0, y1, ARM.colZ, Math.atan2(-(ez - ARM.colZ), k * ex), 0);                         // 上臂：中心 → 左／右手肘
    put(2, i, k * ex, y2, ez, Math.atan2(-(wzz - ez), -k * ex), 0);                              // 前臂：手肘 → 手腕
  });
  put(3, 0, 0, y2, wzz, 0, 0);                                                                  // 手腕轉軸
  put(4, 0, 0, yB, wzz, -Math.PI / 2, 0);                                                        // 托片：一直朝 FOUP（+z）
}
function drawRobots(list) {                                                                      // list：[{ p, armX, padTop }]
  const n = Math.min(list.length, ARM.max);
  for (let i = 0; i < n; i++) robotPose(list[i].p, i, list[i].armX, list[i].padTop);
  robot.parts.forEach((pp, k) => pp.forEach(im => { im.count = n * robot.per[k]; if (n) im.instanceMatrix.needsUpdate = true; }));
}

// Load Port 門的位置：open 0→0.3 往機台退 LP_DOOR_BACK，0.3→1 下降 LP_DOOR_DOWN（跟 FOUP 門同一套動作）
function setLpDoor(p, open) {
  const d = p.lpDoor; if (!d || !LPD.mesh || d.open === open) return; d.open = open;
  LPD.tmp.makeTranslation(0, -Math.max(0, (open - .3) / .7) * 0.55, -Math.min(open / .3, 1) * 0.012);
  LPD.m.multiplyMatrices(d.base, LPD.tmp); LPD.mesh.setMatrixAt(d.idx, LPD.m); LPD.mesh.instanceMatrix.needsUpdate = true;
  // 洞口：門上緣以上、開門口上緣（1.62）以下；門沒開時不畫
  if (LPD.portal) {
    const lo = Math.max(1.09, 1.60 - Math.max(0, (open - .3) / .7) * 0.55) - 1.35, hi = 1.62 - 1.35;
    if (open <= 0 || hi - lo < 0.005) LPD.tmp.makeScale(0, 0, 0);
    else LPD.tmp.makeTranslation(0, (lo + hi) / 2, 0.0085).multiply(LPD.s.makeScale(1, hi - lo, 1));   // z -0.599：在 Load Port 面板後面、黑色觀察窗前面
    LPD.m.multiplyMatrices(d.base, LPD.tmp); LPD.portal.setMatrixAt(d.idx, LPD.m); LPD.portal.instanceMatrix.needsUpdate = true;
  }
}

// ---------- 軌道：接頭、分岔／合流段槽內的彎軌、合流前的三角凸塊 ----------
{
  const joints = [];
  // 接板只在直軌（鋁擠型一段一段接起來）；彎道、分岔、匯流是一整片板件，沒有接板。
  // 接板貼在軌道兩側外面，不能橫穿過槽底的縫（不然從下面看會有一片板子卡在縫裡）
  segs.forEach(sg => { for (let s = 1.5; s < sg.len - 0.2; s += 3) { if (onLifter(sg, s, LIFT_HALF + 0.6) || sg.curveAt(s) || inJunctionRun(sg, s - .4) || inJunctionRun(sg, s + .4)) continue; const f = frameAt(sg, s); if (!joints.some(j => Math.hypot(j.x - f.x, j.z - f.z) < 1.2)) joints.push(f); } });   // 兩段軌道疊在一起的地方不要重複放
  const jGeo = new THREE.BoxGeometry(0.012, 0.452, 0.012), jMat = mat(0xc3cad0, RAIL_LOOK); jMat.userData.even = true; TRACK_XRAY_MATERIALS.push(jMat);   // 跟軌道差不多的顏色，只留一條細縫
  const jim = new THREE.InstancedMesh(jGeo, jMat, joints.length * 2), o3 = new THREE.Object3D();
  joints.forEach((f, i) => [-1, 1].forEach((sd, k) => { o3.position.set(f.x + sd * .316 * f.nx, H + .076, f.z + sd * .316 * f.nz); o3.rotation.set(0, f.th, 0); o3.updateMatrix(); jim.setMatrixAt(i * 2 + k, o3.matrix); }));
  jim.castShadow = true; jim.frustumCulled = false; scene.add(jim);

  // 彎軌：分岔點前 1.5 m 開始，沿支線 3.5 m；合流點前 3.5 m 沿支線到合流點後 0.5 m。偏支線那一側（槽頂往下凸）
  const wedges=[];const guidePos=[],guideNorm=[];
  // A paired straight/curved assembly on the same ceiling, only around each junction.
  function guideStrip(sg,a,b,sd,curved){
    a=Math.max(0,a);b=Math.min(sg.len,b);if(b<=a)return;
    const width=curved?.045*.52:.018*.52,outer=curved?.302*.52:.266*.52;
    const bottom=H+(curved?.54:.67)*.52-.122,top=H+OHT_TRAVEL.railInside;
    const pos=[];const ring=d=>{const f=frameAt(sg,d);return [[outer-width,top],[outer,top],[outer,bottom],[outer-width,bottom]].map(([x,y])=>[f.x+sd*x*f.nx,y,f.z+sd*x*f.nz]);};
    const n=Math.max(1,Math.ceil((b-a)/.04));let prev=ring(a);
    const cap=(r,flip)=>{const q=flip?[0,2,1,0,3,2]:[0,1,2,0,2,3];q.forEach(k=>pos.push(...r[k]));};   // 兩端封口：導軌是實心的鋼條，不是只有四片外皮的空管
    cap(prev,false);
    for(let i=1;i<=n;i++){const next=ring(a+(b-a)*i/n);for(let k=0;k<4;k++){const j=(k+1)%4;pos.push(...prev[k],...next[j],...prev[j],...prev[k],...next[k],...next[j]);}prev=next;}
    cap(prev,true);
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));geo.computeVertexNormals();guidePos.push(...geo.attributes.position.array);guideNorm.push(...geo.attributes.normal.array);geo.dispose();
  }
  nodes.forEach(n=>{if(n.out.length>1){const main=n.def;
    n.out.filter(br=>br!==main).forEach(br=>{const f=frameAt(main,0),[bx,bz]=br.at(Math.min(br.len,2.5)),sd=Math.sign((bx-f.x)*f.nx+(bz-f.z)*f.nz)||1;
      const inc=n.in[0];if(inc){guideStrip(inc,inc.len-OHT_TRAVEL.guideStart,inc.len,sd,false);guideStrip(inc,inc.len-OHT_TRAVEL.guideStart,inc.len,sd,true);}
      guideStrip(main,0,OHT_TRAVEL.guideLength,sd,false);guideStrip(br,0,OHT_TRAVEL.guideLength,sd,true);
    });
  }});
  nodes.forEach(n=>{if(n.in.length>1)n.in.filter(br=>br.kind!=='main'&&!br.through).forEach(br=>wedges.push({sg:br,d:br.len-3.9}));});
  const guideGeo=new THREE.BufferGeometry();guideGeo.setAttribute('position',new THREE.Float32BufferAttribute(guidePos,3));guideGeo.setAttribute('normal',new THREE.Float32BufferAttribute(guideNorm,3));
  const guideMesh=new THREE.Mesh(guideGeo,mat(0xb4bec6,{metalness:.5,roughness:.5,side:THREE.DoubleSide}));scene.add(guideMesh);
  // 三角凸塊：在支線槽內，尖角朝來車；把上手（兩導輪併在中間）撐開成下手
  const tri = new THREE.Shape(); tri.moveTo(-0.22, 0); tri.lineTo(0.22, 0.13); tri.lineTo(0.22, -0.13); tri.closePath();
  const wGeo = new THREE.ExtrudeGeometry(tri, { depth: 0.07, bevelEnabled: false }); wGeo.rotateX(Math.PI / 2); wGeo.translate(0, 0.035, 0);
  const wim = new THREE.InstancedMesh(wGeo, mat(0x8f99a3, { metalness: 0.6, roughness: 0.3 }), Math.max(1, wedges.length));
  wedges.forEach((w, i) => { const f = frameAt(w.sg, w.d); o3.position.set(f.x, H + 0.09, f.z); o3.rotation.set(0, f.th, 0); o3.updateMatrix(); wim.setMatrixAt(i, o3.matrix); });
  wim.frustumCulled = false; scene.add(wim);
}
detailBatch.build(vcMat({ metalness: 0.3, roughness: 0.5 }));

// ---------- 「高」畫質才開：環境反射、燈光平衡、陰影偏移 ----------
let envTex = null;
const hemiLight = scene.children.find(o => o.isHemisphereLight);
function makeEnvTex() {                                                    // 一個簡單的無塵室：淺灰牆、深色地板、天花板一排排燈條
  const es = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(100, 30, 100), new THREE.MeshBasicMaterial({ color: 0x7f8891, side: THREE.BackSide }));
  room.position.y = 10; es.add(room);
  const fl = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshBasicMaterial({ color: 0x353c45 }));
  fl.rotation.x = -Math.PI / 2; fl.position.y = -4.9; es.add(fl);
  const lm = new THREE.MeshBasicMaterial({ color: 0xffffff });
  for (let i = -4; i <= 4; i++) for (let j = -2; j <= 2; j++) { const l = new THREE.Mesh(new THREE.PlaneGeometry(14, 2.2), lm); l.rotation.x = Math.PI / 2; l.position.set(i * 11, 24.8, j * 18); es.add(l); }
  const pm = new THREE.PMREMGenerator(renderer), t = pm.fromScene(es, 0.02).texture; pm.dispose(); return t;
}
function setFineLook(on) {
  if (BENCH) return;
  if (on && !envTex) envTex = makeEnvTex();
  scene.environment = on ? envTex : null;
  if (hemiLight) hemiLight.intensity = on ? FINE_LOOK.hemi : 0.75;
  sun.intensity = on ? FINE_LOOK.sun : 0.85;
  scene.traverse(o => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.needsUpdate = true); });
  renderer.shadowMap.needsUpdate = true;
}
const FINE_LOOK = { hemi: 0.45, sun: 0.85 };
{
  const base = applyGfx;
  applyGfx = function (level, why) { base(level, why); setFineLook(level === 'high'); };   // eslint-disable-line no-global-assign
}

;

// ===== walklight.js =====
// walklight.js — 人員視角的燈光：黃光區、白光區（要在 realistic.js、walk.js 之前載入）
//   A 區（有微影 LITHO 機台）做成黃光區：真的黃光室是燈本身就沒有藍光，所以整區只有黃光，白色的東西看起來都是黃的、藍色的會變暗。
//   做法：不另外加黃色的燈，而是在 shader 裡依「這一點在哪一區」把收到的光換成那一區燈具的顏色；螢幕、指示燈自己發光，不受影響。兩區交界的光會互相漏過去幾公尺，所以是漸變
const YELLOW_ZONE = 'A';
const WLIT = { x: 4, dx: 6, z: 3, dz: 4.8, w: 2.4, d: 0.3, y: 10.5 };      // 燈具排列：離地板邊緣、間距、長寬、高度（realistic.js 的地板倒影也用這組）
const WTINT = { zone: new Float32Array(4), on: new Float32Array(2),       // zone：黃光區 x0,z0,x1,z1；on：0＝俯瞰（不分區）、1＝人員視角（只用第一個數字；只有一個數字的話 three.js 會快取住、不更新）。用陣列，所有材質共用同一份
  glsl: `
uniform vec4 ohtZone; uniform vec2 ohtWalk;
float ohtYellow(vec2 p) { vec2 a = smoothstep(vec2(-5.), vec2(5.), p - ohtZone.xy), b = smoothstep(vec2(-5.), vec2(5.), ohtZone.zw - p); return a.x * a.y * b.x * b.y; }
` };
{
  const z = ZONES.find(q => q.name === YELLOW_ZONE), hw = FLOOR_W / 2, hd = FLOOR_D / 2;   // 黃光區：地板的那四分之一；靠外牆的兩邊往外推，牆邊才不會變淡
  const l = z.cx < 0, t = z.zc < FLOOR_Z;
  WTINT.zone.set([l ? -hw - 9 : 0, t ? FLOOR_Z - hd - 9 : FLOOR_Z, l ? 0 : hw + 9, t ? FLOOR_Z : FLOOR_Z + hd + 9]);
  const C = THREE.ShaderChunk;
  for (const k of ['standard', 'physical']) Object.assign(THREE.ShaderLib[k].uniforms, { ohtZone: { value: WTINT.zone }, ohtWalk: { value: WTINT.on } });
  C.lights_pars_begin += '\n#ifdef STANDARD\n' + WTINT.glsl + '\n#endif\n';
  C.lights_fragment_end += `
#ifdef STANDARD
  if (ohtWalk.x > 0.) {
    vec2 wp = (cameraPosition - vViewPosition * mat3(viewMatrix)).xz;
    #ifdef OHT_REAL
      vec3 lit = mix(vec3(.97, 1., 1.02), vec3(1.52, .91, .17), ohtYellow(wp));      // 擬真：線性空間
    #else
      vec3 lit = mix(vec3(.98, 1., 1.01), vec3(1.16, .94, .36), ohtYellow(wp));
    #endif
    lit = mix(vec3(1.), lit, ohtWalk.x);
    vec3 amb = lit * mix(1., 1.75, ohtWalk.x); lit *= mix(1., .85, ohtWalk.x);       // 整片天花板都是燈：從四面八方來的光多、單一方向的光少，側面才不會太暗
    reflectedLight.directDiffuse *= lit; reflectedLight.directSpecular *= lit; reflectedLight.indirectDiffuse *= amb; reflectedLight.indirectSpecular *= amb;
  }
#endif`;
}
let walkLit = 0;
function walkLight(dt) {                                                   // 進出人員視角時慢慢換光（大約 1 秒），不要突然跳
  const to = walkOn ? 1 : 0; walkLit += (to - walkLit) * Math.min(1, dt * 4); if (Math.abs(to - walkLit) < .004) walkLit = to;
  WTINT.on[0] = walkLit;
}

;

// ===== realistic.js =====
// realistic.js — 畫質「擬真」：讓整座廠看起來像真的東西（「設定 → 畫質 → 擬真」，最吃顯示卡，需要 WebGL2）
//   只改「怎麼畫」，模型、模擬都不動；切回其他畫質就完全還原。做法：
//   1. 顏色在線性空間算光（平常是直接拿螢幕顏色去算，明暗會偏塑膠感）
//   2. 表面質感：金屬拉絲、烤漆細微起伏、使用過的不均勻反光（shader 裡用雜訊算，不用貼圖）
//   3. 無塵室環境反射：天花板一排排燈板會映在金屬、玻璃、烤漆面上
//   4. 影子：離遮住它的東西越遠越柔（PCSS），貼著的地方才銳利，像天花板整片燈照下來
//   5. 後製：接觸陰影（SSAO，角落、物品底下變暗）、亮面地板倒影（SSR）、燈光光暈、輕微暗角
//   7. 細緻度分級（REAL_TIERS）：同樣的效果，電腦慢就少畫幾個像素、少取樣幾次，再用前幾張畫面補回來；「自動」會照實際速度調
//   6. 時間累積反鋸齒（TAA）：每張畫面錯開不到一個像素再疊起來，邊緣、細線、影子和倒影的顆粒都會變平順
// 載入順序：detail.js 之後（會包住 applyGfx／applyRealLight，讓它們改完設定後再套一次擬真）
// 細緻度：px＝輸出最多幾個像素；k＝3D 實際用幾成的長寬去畫（不到 1 的由 TAA 把前幾張錯開的畫面疊回原尺寸）；every／shadow＝影子幾張更新一次、貼圖大小；
//   sh＝軟影子取樣數（找遮擋、算柔邊）；ao＝接觸陰影取樣數；ssr＝地板倒影找幾步、第一步幾公尺、每步放大幾倍；detail＝近看的拉絲、橘皮紋；fine／lod＝軌道溝槽、天車完整細節畫多遠；foup＝FOUP 完整外形畫多遠（三角形最多的東西）
const REAL_TIERS = [
  { name: '最高', px: 3e6,   k: 1,   msaa: 4, every: 1, shadow: 4096, sh: [10, 16], ao: 18, ssr: [44, .09, 1.105], detail: 1, fine: true,  lod: 45, foup: 40 },
  { name: '高',   px: 3e6,   k: .75, msaa: 0, every: 2, shadow: 4096, sh: [8, 10],  ao: 12, ssr: [32, .11, 1.15],  detail: 1, fine: true,  lod: 40, foup: 32 },
  { name: '中',   px: 2.1e6, k: .62, msaa: 0, every: 3, shadow: 2048, sh: [6, 8],   ao: 9,  ssr: [22, .15, 1.23],  detail: 1, fine: true,  lod: 30, foup: 22 },
  { name: '低',   px: 1.6e6, k: .5,  msaa: 0, every: 4, shadow: 2048, sh: [5, 6],   ao: 7,  ssr: [16, .22, 1.34],  detail: 0, fine: false, lod: 20, foup: 13 },
  { name: '最低', px: 1e6,   k: .5,  msaa: 0, every: 6, shadow: 1024, sh: [4, 4],   ao: 5,  ssr: [11, .32, 1.55],  detail: 0, fine: false, lod: 14, foup: 9 },
];
const REALX = { soft: .07, keep: 0, envK: .42, sun: 1.75, hemi: .1, exposure: .78, on: false,   // soft：影子多柔；envK：環境光（反射）強度；sun：主光；調亮度改這幾個
  env: null, saved: new Map(), rt: null, frame: 0, tier: 0, tierPref: 'auto', lod: new Float32Array(4), gpu: null, cpu: 0 };   // lod：影子取樣數兩個、近看細節（所有材質共用，改了不用重新編譯）；gpu／cpu：畫一張花幾毫秒
if (!BENCH) (function () {
  // ---------- 材質：改 three.js 的 shader 片段，只有加了 OHT_REAL 的材質會用到 ----------
  const C = THREE.ShaderChunk;
  for (const k of ['standard', 'physical']) THREE.ShaderLib[k].uniforms.ohtLod = { value: REALX.lod };
  C.uv_pars_vertex += '\n#ifdef OHT_REAL\n varying vec3 vOhtP;\n#endif\n';
  C.project_vertex += '\n#ifdef OHT_REAL\n vOhtP = transformed;\n#ifdef USE_INSTANCING\n vOhtP *= vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));\n#endif\n#endif\n';   // 有縮放的零件：換成實際公尺數，紋路才不會被拉長
  C.uv_pars_fragment += `
#ifdef OHT_REAL
  varying vec3 vOhtP; uniform vec4 ohtLod;
  float ohtH(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
  float ohtN(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(mix(ohtH(i), ohtH(i + vec3(1,0,0)), f.x), mix(ohtH(i + vec3(0,1,0)), ohtH(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(ohtH(i + vec3(0,0,1)), ohtH(i + vec3(1,0,1)), f.x), mix(ohtH(i + vec3(0,1,1)), ohtH(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
#endif
`;
  // 軟影子：先找附近擋光的東西有多高，再決定要糊多寬。sun.shadow.radius 平常沒用到，拿來帶兩個數：整數＝深度差換成幾格（texel）、小數＝第幾張畫面
  const SH = C.shadowmap_pars_fragment;
  C.shadowmap_pars_fragment = SH.replace('float getShadow(', `
  #ifdef OHT_REAL
  float ohtShadow(sampler2D sm, vec2 size, float rad, vec3 c) {
    float K = floor(rad), a0 = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))) + fract(rad) * 9.888);
    vec3 dx = dFdx(c), dy = dFdy(c); float det = dx.x * dy.y - dx.y * dy.x;                       // 斜面自己不要遮到自己
    vec2 g = abs(det) > 1e-14 ? vec2(dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z) / det : vec2(0.);
    g = clamp(g, vec2(-1.2), vec2(1.2)); vec2 tx = 1. / size;
    float sr = clamp(K * .035, 3., 42.), sum = 0., n = 0.;
    for (int i = 0; i < 10; i++) { if (float(i) >= ohtLod.x) break; float k = sqrt((float(i) + .5) / ohtLod.x), a = a0 + float(i) * 2.39996; vec2 o = vec2(cos(a), sin(a)) * k * sr * tx;
      float d = unpackRGBAToDepth(texture2DLodEXT(sm, c.xy + o, 0.)); if (d < c.z + min(dot(g, o), 0.) - 1.2e-4) { sum += d; n += 1.; } }
    if (n < .5) return 1.;
    if (ohtLod.x < 9. && n > ohtLod.x - .5 && (c.z - sum / n) * K < sr * .7) return 0.;          // 四周全被擋住：整片都在影子裡，不用再算柔邊
    float w = clamp((c.z - sum / n) * K, 1.1, 60.), s = 0.;
    for (int i = 0; i < 16; i++) { if (float(i) >= ohtLod.y) break; float k = sqrt((float(i) + .5) / ohtLod.y), a = a0 + 1.7 + float(i) * 2.39996; vec2 o = vec2(cos(a), sin(a)) * k * w * tx;
      s += step(c.z + min(dot(g, o), 0.) - 1e-5 * w, unpackRGBAToDepth(texture2DLodEXT(sm, c.xy + o, 0.))); }
    return s / ohtLod.y;
  }
  #endif
  float getShadow(`).replace('#if defined( SHADOWMAP_TYPE_PCF )\n', '#if defined( OHT_REAL )\n shadow = ohtShadow(shadowMap, shadowMapSize, shadowRadius, shadowCoord.xyz);\n#elif defined( SHADOWMAP_TYPE_PCF )\n');

  // 這裡 diffuseColor、roughnessFactor、metalnessFactor、normal 都算好了，還沒打光
  C.emissivemap_fragment = `
#if defined( OHT_REAL ) && defined( STANDARD )
  {
    diffuseColor.rgb = pow(max(diffuseColor.rgb, 0.), vec3(2.2));
    totalEmissiveRadiance = pow(max(totalEmissiveRadiance, 0.), vec3(2.2));
    vec3 q = vOhtP, dq = fwidth(q); float px = max(dq.x, max(dq.y, dq.z));          // px：一個像素涵蓋幾公尺，太遠就不算細節（不然會閃）
    float wear = ohtN(q * 2.3) - .5; if (ohtLod.z > .5) wear = wear * .6 + (ohtN(q * 9.) - .5) * .4;                        // 擦拭、使用過的不均勻
    float met = smoothstep(.32, .55, metalnessFactor);
    #ifdef OHT_EVEN
      wear = 0.;
    #endif
    #ifdef OHT_FLOOR
      vec2 cell = floor(q.xy / .6);                                                  // 每塊地板深淺差一點點
      diffuseColor.rgb *= 1. + (ohtH(vec3(cell, 1.)) - .5) * .09 + wear * .07;
      roughnessFactor = clamp(.32 + wear * .16, .16, 1.);
    #else
      metalnessFactor = mix(metalnessFactor, .86, met); diffuseColor.rgb = mix(diffuseColor.rgb, pow(diffuseColor.rgb, vec3(.62)), met);   // 金屬本身反光率高，不壓暗
      roughnessFactor = clamp(roughnessFactor * mix(.86, .8, met) + wear * mix(.1, .12, met), .16, 1.);
      diffuseColor.rgb *= 1. + wear * .045;
      float near = ohtLod.z * (1. - smoothstep(.0006, .0026, px));
      #ifdef OHT_EVEN
        near = 0.;                                                                   // 軌道：很多短塊接起來的，不加斑駁和紋路，才會是平整的一整條
      #endif
      if (near > 0.) {
        if (met > .5) {                                                              // 金屬：順著長邊的拉絲
          vec3 fn = abs(normalize(cross(dFdx(q), dFdy(q))));
          vec3 s = fn.y > .6 ? vec3(3., 3., 950.) : vec3(3., 950., 3.);
          float b = ohtN(q * s) - .5;
          roughnessFactor = clamp(roughnessFactor + b * .12 * near, .14, 1.); diffuseColor.rgb *= 1. + b * .05 * near;
        } else {                                                                     // 烤漆、塑膠：很細的橘皮紋
          vec3 p = q * 260.; float n0 = ohtN(p);
          vec3 g = vec3(ohtN(p + vec3(.35,0,0)) - n0, ohtN(p + vec3(0,.35,0)) - n0, ohtN(p + vec3(0,0,.35)) - n0);
          normal = normalize(normal + (viewMatrix * vec4(g, 0.)).xyz * .022 * near);
        }
      }
    #endif
  }
#endif
` + C.emissivemap_fragment;
  C.encodings_fragment = '#ifndef OHT_RAW\n' + C.encodings_fragment + '\n#endif\n';      // 標籤、指示燈、畫面：顏色照原本的，不轉換

  const mats = fn => scene.traverse(o => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(fn); });
  function sweep() {                                                  // 新建的材質（FOUP 換外形、複製材質…）也要套到
    mats(m => {
      const std = m.isMeshStandardMaterial, k = std ? 'OHT_REAL' : 'OHT_RAW'; if (m.defines && k in m.defines) return;
      if (!REALX.saved.has(m)) REALX.saved.set(m, { env: m.envMapIntensity, had: !!m.defines });
      m.defines = Object.assign({}, m.defines, { [k]: '' }); if (m === floor.material) m.defines.OHT_FLOOR = ''; if (m.userData.even) m.defines.OHT_EVEN = '';
      if (std) m.envMapIntensity = REALX.envK; m.needsUpdate = true;
    });
  }
  function unsweep() {
    REALX.saved.forEach((s, m) => { if (m.defines) { delete m.defines.OHT_REAL; delete m.defines.OHT_RAW; delete m.defines.OHT_FLOOR; delete m.defines.OHT_EVEN; if (!s.had) delete m.defines; }
      if (s.env !== undefined) m.envMapIntensity = s.env; m.needsUpdate = true; });
    REALX.saved.clear();
  }

  // ---------- 環境：無塵室（白天花板＋一排排燈板、淺灰牆、亮面地板），只用來反射和補環境光 ----------
  function makeEnv() {
    const es = new THREE.Scene(), B = (c, k = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide });
    const room = new THREE.Mesh(new THREE.BoxGeometry(60, 14, 60), [B(0xb4bbc0), B(0xb4bbc0), B(0xc6ccd0), B(0x868d92), B(0xaab1b6), B(0xaab1b6)]); room.position.y = 4; es.add(room);
    for (let i = -4; i <= 4; i++) for (let j = -5; j <= 5; j++) { const l = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.1), B(0xf6faff, 6)); l.rotation.x = Math.PI / 2; l.position.set(i * 6.2, 10.8, j * 5); es.add(l); }
    for (let i = -3; i <= 3; i++) { const p = new THREE.Mesh(new THREE.BoxGeometry(3.4, 5, 2.4), B(i % 2 ? 0xc3c9ce : 0x3b4147)); p.position.set(i * 7.5, -.5, i % 2 ? 22 : -21); es.add(p); }   // 遠處的機台輪廓
    const pm = new THREE.PMREMGenerator(renderer), t = pm.fromScene(es, .008).texture; pm.dispose(); return t;
  }
  // ---------- 地板：淺灰亮面高架地板 ----------
  let tile = null; const old = {};
  function makeTile() {
    const n = 512, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d');
    g.fillStyle = '#7f878d'; g.fillRect(0, 0, n, n);
    for (let i = 0; i < 9000; i++) { const v = 108 + Math.random() * 42 | 0; g.fillStyle = 'rgba(' + v + ',' + (v + 4) + ',' + (v + 7) + ',.35)'; g.fillRect(Math.random() * n, Math.random() * n, 1 + Math.random() * 3, 1 + Math.random() * 3); }   // 石紋貼面
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) { const x = 62 + i * 35.3, y = 62 + j * 35.3, r = g.createRadialGradient(x, y, 2, x, y, 8.5); r.addColorStop(0, '#22272b'); r.addColorStop(.75, '#2e3438'); r.addColorStop(1, 'rgba(120,128,134,0)'); g.fillStyle = r; g.beginPath(); g.arc(x, y, 8.5, 0, 7); g.fill(); }
    g.strokeStyle = '#3d4448'; g.lineWidth = 5; g.strokeRect(0, 0, n, n); g.strokeStyle = 'rgba(190,197,202,.6)'; g.lineWidth = 2; g.strokeRect(5, 5, n - 10, n - 10);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(FLOOR_W / .6, FLOOR_D / .6); t.anisotropy = renderer.capabilities.getMaxAnisotropy(); return t;
  }

  // ---------- 牆：人員視角才看得到（俯瞰時會擋住），無塵室的烤漆壁板 ----------
  let walls = null;
  function makeWalls() {
    const n = 256, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d');
    g.fillStyle = '#c9cfd3'; g.fillRect(0, 0, n, n); g.fillStyle = '#8f979d'; g.fillRect(0, 0, 3, n); g.fillStyle = '#e3e7ea'; g.fillRect(3, 0, 2, n);
    const m = [FLOOR_W, FLOOR_D].map(w => { const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.repeat.set(w / 1.2, 1); t.anisotropy = 8; return new THREE.MeshStandardMaterial({ map: t, roughness: .45, metalness: 0 }); });
    walls = new THREE.Group();
    [[0, -1, 0, 0], [0, 1, Math.PI, 0], [-1, 0, Math.PI / 2, 1], [1, 0, -Math.PI / 2, 1]].forEach(([x, z, ry, k]) => {
      const w = k ? FLOOR_D : FLOOR_W, q = new THREE.Mesh(new THREE.PlaneGeometry(w, 10.55), m[k]); q.position.set(x * FLOOR_W / 2, 5.27, FLOOR_Z + z * FLOOR_D / 2); q.rotation.y = ry; q.receiveShadow = true; walls.add(q);
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, .15, .03), base); b.position.set(q.position.x, .075, q.position.z); b.rotation.y = ry; walls.add(b);   // 踢腳
    });
    scene.add(walls);
  }
  const base = new THREE.MeshStandardMaterial({ color: 0x59626a, roughness: .4, metalness: .1 });

  // ---------- 後製 ----------
  const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
  const HEAD = `
    varying vec2 vUv; uniform sampler2D tDepth; uniform mat4 iProj, iView, proj, view; uniform vec2 px; uniform float nearZ, farZ;
    float linZ(vec2 uv) { float z = texture2DLodEXT(tDepth, uv, 0.).x * 2. - 1.; return 2. * nearZ * farZ / (farZ + nearZ - z * (farZ - nearZ)); }
    vec3 vPos(vec2 uv, float z) { vec4 p = iProj * vec4(uv * 2. - 1., 1., 1.); p.xyz /= p.w; return p.xyz / -p.z * z; }
    uniform float frame; float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715))) + frame * .618034); }
  `;
  const U = { tDepth: { value: null }, iProj: { value: new THREE.Matrix4() }, iView: { value: new THREE.Matrix4() }, proj: { value: new THREE.Matrix4() }, view: { value: new THREE.Matrix4() },
    px: { value: new THREE.Vector2() }, nearZ: { value: .25 }, farZ: { value: 900 }, tCol: { value: null }, tAO: { value: null }, tQ: { value: null }, tBloom: { value: null }, dir: { value: new THREE.Vector2() }, src: { value: null }, frame: { value: 0 }, pvp: { value: new THREE.Matrix4() }, tHist: { value: null }, keep: { value: 0 }, nAO: { value: 18 }, ssr: { value: new THREE.Vector3() }, pxo: { value: new THREE.Vector2() }, jit: { value: new THREE.Vector2() }, up: { value: 1 }, sg: { value: 1 }, t0: { value: .008 }, t1: { value: .05 }, floorHalf: { value: new THREE.Vector2(FLOOR_W / 2, FLOOR_D / 2) } };
  U.ohtZone = { value: null }; U.ohtWalk = { value: null }; U.inside = { value: 0 };
  const P = fs => new THREE.ShaderMaterial({ uniforms: U, vertexShader: VS, fragmentShader: HEAD + fs, depthTest: false, depthWrite: false, toneMapped: false });
  const pAO = P(`
    uniform float nAO;
    void main() {
      float z = linZ(vUv); if (z > farZ * .9) { gl_FragColor = vec4(1.); return; }
      vec3 p = vPos(vUv, z), r = vPos(vUv + vec2(px.x, 0.), linZ(vUv + vec2(px.x, 0.))) - p, l = p - vPos(vUv - vec2(px.x, 0.), linZ(vUv - vec2(px.x, 0.)));
      vec3 u = vPos(vUv + vec2(0., px.y), linZ(vUv + vec2(0., px.y))) - p, d = p - vPos(vUv - vec2(0., px.y), linZ(vUv - vec2(0., px.y)));
      vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
      float R = clamp(.45 + z * .012, .45, 2.4), rs = min(R * proj[1][1] / z * .5, .22), a0 = ign(gl_FragCoord.xy) * 6.2832, s = 0.;
      for (int i = 0; i < 18; i++) {
        if (float(i) >= nAO) break; float k = (float(i) + .5) / nAO, a = a0 + float(i) * 2.39996; vec2 uv = vUv + vec2(cos(a) * px.x / px.y, sin(a)) * rs * k;
        vec3 v = vPos(uv, linZ(uv)) - p; float vv = dot(v, v), f = max(0., 1. - vv / (R * R));
        s += f * max(0., dot(v, n) / sqrt(vv + 1e-5) - .06 - z * .0004);
      }
      gl_FragColor = vec4(vec3(clamp(1. - s / nAO * 2.1, 0., 1.)), 1.);
    }`);
  const pDown = P('uniform sampler2D src; uniform vec2 dir; void main() { vec3 c = vec3(0.); for (int i = -1; i <= 2; i++) for (int j = -1; j <= 2; j++) c += texture2D(src, vUv + (vec2(float(i), float(j)) - .5) * dir).rgb; gl_FragColor = vec4(c / 16., 1.); }');
  const pBright = P('uniform sampler2D src; void main() { vec3 c = texture2D(src, vUv).rgb; float m = max(c.r, max(c.g, c.b)), s = m - min(c.r, min(c.g, c.b)); gl_FragColor = vec4(c * smoothstep(.8, 1., m) * (.3 + s), 1.); }');   // 主要是有顏色的燈，白色機台不要整片發光
  const pBlur = P('uniform sampler2D src; uniform vec2 dir; void main() { vec3 c = vec3(0.); float w = 0.; for (int i = -6; i <= 6; i++) { float k = exp(-float(i * i) / 14.); c += texture2D(src, vUv + dir * float(i)).rgb * k; w += k; } gl_FragColor = vec4(c / w, 1.); }');
  const pOut = P(`
    uniform sampler2D tCol, tAO, tQ, tBloom; uniform vec2 floorHalf; uniform float inside; uniform vec3 ssr;
    ${WTINT.glsl}
    void main() {
      float z = linZ(vUv); vec3 col = texture2D(tCol, vUv).rgb;
      float ao = 0., w = 0.;                                                         // 接觸陰影：深度接近的才一起平均，邊緣不會糊掉
      for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) { vec2 uv = vUv + vec2(float(i), float(j)) * px * 2.5; float k = exp(-abs(linZ(uv) - z) / (z * .012 + .01)) + 1e-4; ao += texture2D(tAO, uv).r * k; w += k; }
      ao /= w;
      vec3 vp = vPos(vUv, z), wp = (iView * vec4(vp, 1.)).xyz, cam = iView[3].xyz;
      if (z < farZ * .5 && abs(wp.y) < .012 + z * z * 6e-7 && abs(wp.x) < floorHalf.x && abs(wp.z) < floorHalf.y) {   // 亮面地板：沿著反射方向找畫面上打到什麼
        vec3 v = normalize(wp - cam), rd = normalize(vec3(v.x, -v.y, v.z) + (vec3(ign(gl_FragCoord.xy + 5.), ign(gl_FragCoord.xy + 31.), ign(gl_FragCoord.xy + 67.)) - .5) * .035); float t = .06, dt = ssr.y, hit = 0., open = 1.; vec2 huv = vec2(0.); float j0 = ign(gl_FragCoord.xy); t += dt * j0;
        for (int i = 0; i < 44; i++) {
          if (float(i) >= ssr.x) break; if (inside > .5 && wp.y + rd.y * t > 10.3) break;                               // 到天花板了
          vec4 c = view * vec4(wp + rd * t, 1.); float rz = -c.z; vec4 s = proj * c; vec2 uv = s.xy / s.w * .5 + .5;
          if (rz < nearZ || uv.x < 0. || uv.x > 1. || uv.y < 0. || uv.y > 1.) break;
          float d = rz - linZ(uv); if (d > 0.) open = 0.;
          if (d > .0 && d < dt * 1.6 + .12) {                                                // 打到了：在這一步裡再細找
            float a = t - dt, b = t; for (int k = 0; k < 5; k++) { float m = (a + b) * .5; vec4 q = view * vec4(wp + rd * m, 1.), e = proj * q; if (-q.z > linZ(e.xy / e.w * .5 + .5)) b = m; else a = m; }
            vec4 e = proj * (view * vec4(wp + rd * b, 1.)); huv = e.xy / e.w * .5 + .5; hit = b; break;
          }
          t += dt; dt *= ssr.z;
        }
        float fr = .1 + .62 * pow(1. - abs(v.y), 2.2);
        if (hit > 0.) {
          vec2 e = smoothstep(vec2(0.), vec2(.08), huv) * smoothstep(vec2(0.), vec2(.08), 1. - huv);
          vec3 rc = mix(texture2D(tCol, huv).rgb, texture2D(tQ, huv).rgb, clamp(hit * .5 + .25, 0., 1.));
          col = mix(col, rc, fr * e.x * e.y * exp(-hit * .09));
        } else if (inside > .5 && open > .5 && rd.y > .02) {                                  // 沒打到東西：反射到天花板的燈（照 walk.js 的燈具排列算，越遠越霧）
          float L = (${WLIT.y.toFixed(2)} - wp.y) / rd.y; vec2 c = (wp + rd * L).xz, pit = vec2(${WLIT.dx.toFixed(2)}, ${WLIT.dz.toFixed(2)});
          vec2 q = abs(mod(c + floorHalf - vec2(${WLIT.x.toFixed(2)}, ${WLIT.z.toFixed(2)}) + pit * .5, pit) - pit * .5), hs = vec2(${(WLIT.w/2).toFixed(3)}, ${(WLIT.d/2).toFixed(3)}), sf = vec2(.08 + L * .004);
          vec2 k = (1. - smoothstep(hs - sf * .5, hs + sf, q)) * min(vec2(1.), hs * 2. / (hs + sf));
          vec2 far = 1. - smoothstep(floorHalf - 1., floorHalf, abs(c));
          col += mix(vec3(.95, .98, 1.), vec3(1., .84, .4), ohtYellow(c)) * k.x * k.y * far.x * far.y * fr * 1.5 * (1. - col * .4);
        }
      }
      col *= mix(1., ao, z < farZ * .9 ? .85 : 0.);
      vec3 bl = texture2D(tBloom, vUv).rgb; col = 1. - (1. - col) * (1. - bl * .55);
      gl_FragColor = vec4(col, 1.);
    }`);
  // TAA：上一張的結果照鏡頭移動量對回來，限制在這一張附近的顏色範圍內（車子在動也不會拖影），再跟這一張混合
  const pTaa = P(`
    uniform sampler2D src, tHist; uniform mat4 pvp; uniform float keep, up; uniform vec2 pxo, jit; uniform float sg, t0, t1;                 // pxo：輸出的像素；px：3D 畫的像素（細緻度較低時比較少）；up：放大幾倍；jit：這張錯開多少
    vec3 hist(vec2 uv) {                                                             // Catmull-Rom 取樣：一直疊也不會越來越糊
      vec2 sz = 1. / pxo, p = uv * sz, c = floor(p - .5) + .5, f = p - c, w0 = f * (-.5 + f * (1. - .5 * f)), w1 = 1. + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2. - 1.5 * f)), w3 = f * f * (-.5 + .5 * f), w12 = w1 + w2;
      vec2 a = (c - 1.) * pxo, b = (c + w2 / w12) * pxo, d = (c + 2.) * pxo; vec4 o = vec4(texture2D(tHist, vec2(b.x, a.y)).rgb, 1.) * w12.x * w0.y + vec4(texture2D(tHist, vec2(a.x, b.y)).rgb, 1.) * w0.x * w12.y
        + vec4(texture2D(tHist, b).rgb, 1.) * w12.x * w12.y + vec4(texture2D(tHist, vec2(d.x, b.y)).rgb, 1.) * w3.x * w12.y + vec4(texture2D(tHist, vec2(b.x, d.y)).rgb, 1.) * w12.x * w3.y;
      return max(o.rgb / o.a, 0.);
    }
    void main() {
      bool big = up > 1.01; vec2 ip = vUv / px, ic = floor(ip - jit) + .5, dl = ip - ic - jit, cu = big ? (ip - jit) * px : vUv;   // big：3D 畫得比較小，找最靠近這個像素的那個取樣點
      vec3 c = texture2D(src, cu).rgb, cn = texture2D(src, ic * px).rgb, m = vec3(0.), q = vec3(0.); float z = 1e9;
      for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) { vec2 uv = cu + vec2(float(i), float(j)) * px; vec3 k = texture2D(src, uv).rgb; m += k; q += k * k; z = min(z, linZ(uv)); }
      m /= 9.; vec3 sd = sqrt(max(q / 9. - m * m, 0.)) * (big ? sg : 1.3) + .004;
      vec4 h = pvp * (iView * vec4(vPos(vUv, z), 1.)); vec2 uv = h.xy / h.w * .5 + .5;
      if (keep < .5 || h.w <= 0. || uv.x < 0. || uv.y < 0. || uv.x > 1. || uv.y > 1.) { gl_FragColor = vec4(c, 1.); return; }
      float mv = length((uv - vUv) / pxo);
      vec3 h0 = hist(uv), hc = clamp(h0, m - sd, m + sd), df = abs(h0 - hc);
      float ch = smoothstep(big ? t0 : .01, big ? t1 : .07, max(df.r, max(df.g, df.b)));                    // 舊畫面跟現在差很多＝東西在動（車牌、名牌）：多用這一張，字才不會糊
      float kb = mix(.07, .16, clamp(mv * .1, 0., 1.));
      if (big) hc = mix(hc, mix(cn, c, clamp(mv, 0., 1.)), mix(min(1., kb * 1.6 * exp(-dot(dl, dl) * 2. * up * up)), .5, clamp(mv * .12, 0., 1.)));   // 取樣點離這個像素越近，算得越多；疊十幾張就補回原尺寸的細節
      gl_FragColor = vec4(mix(hc, c, max(big ? 0. : kb, ch * .85)), 1.);
    }`);
  const pEnd = P(`
    uniform sampler2D src; uniform vec2 pxo; uniform float up;
    void main() {
      vec2 px = pxo; vec3 c = texture2D(src, vUv).rgb, n = (texture2D(src, vUv + vec2(px.x, 0.)).rgb + texture2D(src, vUv - vec2(px.x, 0.)).rgb + texture2D(src, vUv + vec2(0., px.y)).rgb + texture2D(src, vUv - vec2(0., px.y)).rgb) * .25;
      c = clamp(c + (c - n) * (.35 + min(up - 1., 1.) * .3), 0., 1.); c = mix(c, c * c * (3. - 2. * c), .28);                                            // 補回一點銳利
      vec2 d = vUv - .5; c *= 1. - dot(d, d) * .22; c += (ign(gl_FragCoord.xy + 17.) - .5) / 255.;
      gl_FragColor = vec4(c, 1.);
    }`);
  const fsq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), pOut); fsq.frustumCulled = false;
  const fsScene = new THREE.Scene(), fsCam = new THREE.Camera(); fsScene.add(fsq);
  const pass = (m, to, src, dx = 0, dy = 0) => { fsq.material = m; U.src.value = src; U.dir.value.set(dx, dy); renderer.setRenderTarget(to); renderer.render(fsScene, fsCam); };
  const _sz = new THREE.Vector2(), _vp = new THREE.Matrix4(), _pm = new THREE.Matrix4(); REALX.pvp = new THREE.Matrix4();
  function targets() {
    const Q = REAL_TIERS[REALX.tier]; renderer.getSize(_sz); const pr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(Q.px / Math.max(1, _sz.x * _sz.y)));
    if (Math.abs(renderer.getPixelRatio() - pr) > .01) renderer.setPixelRatio(pr);
    renderer.getDrawingBufferSize(_sz); const W = Math.max(8, _sz.x), H0 = Math.max(8, _sz.y), w = Math.max(8, Math.round(W * Q.k)), h = Math.max(8, Math.round(H0 * Q.k)), T = REALX.rt; if (T && T.W === W && T.H === H0 && T.w === w && T.msaa === Q.msaa) return T;   // W、H：輸出；w、h：3D 畫的大小
    if (T) T.all.forEach(r => { if (r.depthTexture) r.depthTexture.dispose(); r.dispose(); });
    const main = new (Q.msaa ? THREE.WebGLMultisampleRenderTarget : THREE.WebGLRenderTarget)(w, h, { format: THREE.RGBAFormat, stencilBuffer: true, encoding: THREE.sRGBEncoding }); if (Q.msaa) main.samples = Q.msaa;
    main.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedInt248Type); main.depthTexture.format = THREE.DepthStencilFormat;
    const R = k => new THREE.WebGLRenderTarget(Math.ceil(w / k), Math.ceil(h / k), { depthBuffer: false });
    const N = { w, h, W, H: H0, msaa: Q.msaa, main, ao: R(2), q: R(4), b1: R(4), b2: R(4) }; const H = (w, h) => new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, type: THREE.HalfFloatType });
    N.cur = H(w, h); N.past = [H(W, H0), H(W, H0)]; N.all = [main, N.ao, N.q, N.b1, N.b2, N.cur, ...N.past]; REALX.keep = 0; return REALX.rt = N;
  }
  REALX.render = function () {
    if (REALX.frame++ % 20 === 0) sweep();
    const inside = walkOn && camera.position.y < 10.4; if (inside && !walls) { makeWalls(); sweep(); } if (walls) walls.visible = inside;
    const T = targets(), w = T.w, h = T.h, Q = REAL_TIERS[REALX.tier]; timerStart();
    const fr = REALX.frame % 16, hal = (i, b) => { let f = 1, o = 0; while (i > 0) { f /= b; o += f * (i % b); i = Math.floor(i / b); } return o; };
    const sc = sun.shadow.camera; sun.shadow.radius = Math.floor(REALX.soft * (sc.far - sc.near) * sun.shadow.mapSize.x / (sc.right - sc.left)) + fr / 16;
    const pm = camera.projectionMatrix, e8 = pm.elements[8], e9 = pm.elements[9];
    U.jit.value.set(hal(fr + 1, 2) - .5, hal(fr + 1, 3) - .5); pm.elements[8] += U.jit.value.x * 2 / w; pm.elements[9] += U.jit.value.y * 2 / h;                            // 錯開不到一個像素
    renderer.setRenderTarget(T.main); renderer.render(scene, camera);
    _pm.copy(pm); _pm.elements[8] = e8; _pm.elements[9] = e9; _vp.multiplyMatrices(_pm, camera.matrixWorldInverse);   // 沒錯開的鏡頭：下一張對位用
    const upd = renderer.shadowMap.needsUpdate; renderer.shadowMap.needsUpdate = false;
    U.tDepth.value = T.main.depthTexture; U.proj.value.copy(camera.projectionMatrix); U.iProj.value.copy(camera.projectionMatrix).invert(); U.frame.value = fr; U.inside.value = inside ? 1 : 0; U.ohtZone.value = WTINT.zone; U.ohtWalk.value = WTINT.on;
    U.view.value.copy(camera.matrixWorldInverse); U.iView.value.copy(camera.matrixWorld); U.nearZ.value = camera.near; U.farZ.value = camera.far; U.px.value.set(1 / w, 1 / h); U.pxo.value.set(1 / T.W, 1 / T.H); U.up.value = T.W / w; U.nAO.value = Q.ao; U.ssr.value.fromArray(Q.ssr);
    U.tCol.value = T.main.texture; U.tAO.value = T.ao.texture; U.tQ.value = T.q.texture; U.tBloom.value = T.b1.texture;
    pass(pAO, T.ao, null); pass(pDown, T.q, T.main.texture, 1 / w, 1 / h);
    pass(pBright, T.b1, T.q.texture); pass(pBlur, T.b2, T.b1.texture, 4 / w, 0); pass(pBlur, T.b1, T.b2.texture, 0, 4 / h);
    pm.elements[8] = e8; pm.elements[9] = e9;
    pass(pOut, T.cur, null);
    U.iProj.value.copy(_pm).invert();                                                                                     // 疊畫面用沒錯開的位置，鏡頭不動時才會剛好對準、不會糊
    const H0 = T.past[REALX.frame & 1], H1 = T.past[1 - (REALX.frame & 1)]; U.tHist.value = H0.texture; U.pvp.value.copy(REALX.pvp); U.keep.value = REALX.keep;
    pass(pTaa, H1, T.cur.texture); pass(pEnd, null, H1.texture); REALX.pvp.copy(_vp); REALX.keep = 1; renderer.shadowMap.needsUpdate = upd; timerEnd();
  };

  // ---------- 細緻度：量畫一張要多久，太慢就降一級、有餘裕就升一級 ----------
  let tq = null, tqOn = false, tExt, tHold = 0, slow = 0, fast = 0; const bad = {};   // bad：這一級試過太慢，過一陣子才能再試
  function timerStart() {                                              // 顯示卡實際花的時間（不是每張都量，量的本身也要時間）
    const gl = renderer.getContext(); if (tExt === undefined) tExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') || null; if (!tExt || REALX.noTimer) return;
    if (tq) { if (!gl.getQueryParameter(tq, gl.QUERY_RESULT_AVAILABLE)) return;
      if (!gl.getParameter(tExt.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(tq, gl.QUERY_RESULT) / 1e6; REALX.gpu = REALX.gpu === null ? ms : REALX.gpu * .7 + ms * .3; } gl.deleteQuery(tq); tq = null; }
    if (REALX.frame % 7 === 0) { tq = gl.createQuery(); gl.beginQuery(tExt.TIME_ELAPSED_EXT, tq); tqOn = true; }
  }
  function timerEnd() { if (tqOn) { renderer.getContext().endQuery(tExt.TIME_ELAPSED_EXT); tqOn = false; } }
  function setTier(i) {
    const Q = REAL_TIERS[REALX.tier = Math.max(0, Math.min(REAL_TIERS.length - 1, i))]; REALX.lod.set([Q.sh[0], Q.sh[1], Q.detail, 0]); REALX.gpu = null; slow = fast = 0; tHold = performance.now() + 3000;
    if (!REALX.on) return; GFX.lod = Q.lod;
    if (sun.shadow.mapSize.x !== Q.shadow) { sun.shadow.mapSize.set(Q.shadow, Q.shadow); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; } }
    scene.traverse(o => { if (o.isInstancedMesh && o.material && o.material.userData && o.material.userData.fineDetail) o.visible = Q.fine; });
    fitShadow(); renderer.shadowMap.needsUpdate = true;
  }
  try { REALX.tierPref = localStorage.getItem('ohtRealTier') || 'auto'; } catch (e) {} if (!REAL_TIERS[REALX.tierPref]) REALX.tierPref = 'auto';
  const firstTier = () => { if (REALX.tierPref !== 'auto') return +REALX.tierPref; let s = null; try { s = localStorage.getItem('ohtRealAuto'); } catch (e) {} return REAL_TIERS[s] ? +s : GFX.weak ? 3 : 0; };   // 自動：從上次的級數開始；第一次開，內顯從「低」往上試
  setTier(firstTier());
  REALX.U = U;
  REALX.setPref = v => { REALX.tierPref = REAL_TIERS[v] ? String(v) : 'auto'; try { localStorage.setItem('ohtRealTier', REALX.tierPref); } catch (e) {} for (const k in bad) delete bad[k]; setTier(firstTier()); };
  REALX.tune = function (now, fps) {                                    // 每秒一次（main.js）。FPS 低也可能是瀏覽器自己放慢（視窗被蓋住），所以有量到時間的話，要真的畫得慢才降
    if (!REALX.on || REALX.tierPref !== 'auto' || document.hidden || now < tHold) { slow = fast = 0; return; }
    const known = REALX.gpu !== null, ms = known ? Math.max(REALX.gpu, REALX.cpu) : 1000 / Math.max(1, fps), t = REALX.tier;
    slow = fps < 42 && ms > 17 ? slow + 1 : 0; fast = fps >= 55 && (known ? ms < 8.5 : true) ? fast + 1 : 0;
    if (slow >= 3 && t < REAL_TIERS.length - 1) { const b = bad[t] || (bad[t] = { n: 0 }); b.n++; b.until = now + 60000 * Math.pow(3, b.n - 1); setTier(t + (ms > 60 ? 2 : 1)); }
    else if (fast >= 6 && t > 0 && !(bad[t - 1] && bad[t - 1].until > now)) setTier(t - 1);
    else return;
    try { localStorage.setItem('ohtRealAuto', REALX.tier); } catch (e) {}
  };

  // ---------- 開關 ----------
  const BG = 0xaeb8bf;
  const bgSet = c => { if (typeof WALK !== 'undefined' && walkOn) WALK.bg = c; else scene.background = c; };
  function look() {                                                    // applyGfx、applyRealLight 會改回一般的燈光，改完再套一次
    if (!REALX.env) REALX.env = makeEnv();
    scene.environment = REALX.env; renderer.outputEncoding = THREE.sRGBEncoding; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = REALX.exposure;
    hemi.intensity = REALX.hemi; sun.intensity = REALX.sun; sweep(); renderer.shadowMap.needsUpdate = true;
  }
  function setReal(on) {
    if (on && !renderer.capabilities.isWebGL2) { if (typeof log === 'function') log('🖥 這台電腦的瀏覽器不支援 WebGL2，不能用「擬真」畫質，改用「高」'); on = false; }
    if (on === REALX.on) { if (on) { look(); setTier(REALX.tier); } return; }
    REALX.on = on; const f = floor.material;
    if (on) {
      Object.assign(old, { map: f.map, metalness: f.metalness, bg: typeof WALK !== 'undefined' && walkOn ? WALK.bg : scene.background, fog: scene.fog.color.getHex() });
      f.map = tile || (tile = makeTile()); f.metalness = 0; bgSet(new THREE.Color(BG)); scene.fog.color.setHex(BG); look(); setTier(REALX.tier); tHold = performance.now() + 8000;   // 剛切換時顯示卡在準備畫面，會頓一下，不算慢
    } else {
      sun.shadow.radius = 1; if (walls) walls.visible = false; f.map = old.map; f.metalness = old.metalness; bgSet(old.bg); scene.fog.color.setHex(old.fog); unsweep();
      renderer.outputEncoding = THREE.LinearEncoding; renderer.setRenderTarget(null);
      if (REALX.rt) { REALX.rt.all.forEach(r => { if (r.depthTexture) r.depthTexture.dispose(); r.dispose(); }); REALX.rt = null; }
      applyRealLight(REAL.on);
    }
  }
  const gfx0 = applyGfx, light0 = applyRealLight;
  applyRealLight = function (on) { light0(on); if (REALX.on) { REALX.saved.forEach(s => { if (s.env !== undefined) s.env = on ? .25 : 1; }); mats(m => { if (m.isMeshStandardMaterial) m.envMapIntensity = REALX.envK; }); look(); } };   // eslint-disable-line no-global-assign
  applyGfx = function (level, why) { const want = GFX.pref === 'real' && level === 'high'; if (!want) setReal(false); gfx0(level, why); if (want) setReal(true); else if (REAL.on) light0(true); };   // eslint-disable-line no-global-assign
})();

;

// ===== foup.js =====
// foup.js — FOUP 模型（琥珀橘半透明外殼、flange、握把、晶圓）、所有 FOUP 合在一起畫（instanced）、初始擺放

// ================== FOUP ==================
// 依照實際 FOUP 外觀：琥珀橘半透明外殼、後側大圓角、頂部 OHT flange、兩側握把、門上條碼、內部晶圓
// FOUP 本地座標：原點在底部中心，+x 為門（朝機台）
// 底座外形（寬、深、前角、後角圓角）：四個角都是小圓角，接近實物的方形底座，
//   車上防墜的黃色滾輪才頂得到底座四邊（vehicle.js guardContact 也用這個外形）
const FOUP_BASE = [.70, .70, .065, .065];   // 正方形：FOUP 不管哪個方向上車，四個滾輪都頂得到
function foupShape(w, d, rf, rb) {
  const s = new THREE.Shape(), x0 = -w / 2, x1 = w / 2, y0 = -d / 2, y1 = d / 2;
  s.moveTo(x0 + rb, y0); s.lineTo(x1 - rf, y0); s.quadraticCurveTo(x1, y0, x1, y0 + rf);
  s.lineTo(x1, y1 - rf); s.quadraticCurveTo(x1, y1, x1 - rf, y1);
  s.lineTo(x0 + rb, y1); s.quadraticCurveTo(x0, y1, x0, y1 - rb);
  s.lineTo(x0, y0 + rb); s.quadraticCurveTo(x0, y0, x0 + rb, y0); return s;
}
// 握把握持帶的局部座標：t＝沿握把方向、n＝離開外殼往外（側面 k）、b＝握持帶的寬度方向
function bandFrame(curve, k, u) {
  const t = curve.getTangentAt(u), b = new THREE.Vector3().crossVectors(t, new THREE.Vector3(0, 0, k)).normalize();
  return { t, b, n: new THREE.Vector3().crossVectors(b, t).normalize() };
}
// 沿曲線掃出一條扁平長方形斷面的帶子（寬度可沿路變化 width(u)、厚度 th），兩端封口；面的方向逐片檢查，不會有翻面看不到的面
function gripBand(curve, k, segs, width, th) {
  const pos = [], rings = [];
  for (let i = 0; i <= segs; i++) {
    const u = i / segs, p = curve.getPointAt(u), f = bandFrame(curve, k, u), w = width(u) / 2;
    rings.push({ f, c: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sb, sn]) => p.clone().addScaledVector(f.b, sb * w).addScaledVector(f.n, sn * th / 2)) });
  }
  const tri = (a, b, c, want) => {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    (n.dot(want) < 0 ? [a, c, b] : [a, b, c]).forEach(v => pos.push(v.x, v.y, v.z));
  };
  for (let i = 0; i < segs; i++) {
    const A = rings[i], B = rings[i + 1];
    for (let j = 0; j < 4; j++) {
      const j2 = (j + 1) % 4, f = A.f;
      const want = [f.n.clone().negate(), f.b, f.n, f.b.clone().negate()][j];   // 0-1 底面（貼外殼那面）、1-2 側、2-3 外面、3-0 側
      tri(A.c[j], A.c[j2], B.c[j2], want); tri(A.c[j], B.c[j2], B.c[j], want);
    }
  }
  [[rings[0], -1], [rings[segs], 1]].forEach(([R, s]) => { const want = R.f.t.clone().multiplyScalar(s); tri(R.c[0], R.c[1], R.c[2], want); tri(R.c[0], R.c[2], R.c[3], want); });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return smoothNormals(g, 40);
}
const FG = (() => {
  const shell = new THREE.ExtrudeGeometry(foupShape(0.62, 0.64, 0.035, 0.22),
    { depth: 0.46, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.018, bevelSegments: 3, curveSegments: 12 });
  shell.rotateX(-Math.PI / 2); shell.translate(0, 0.104, 0);   // 外殼底面比底板頂面高 4 mm：兩個面重疊會閃（Z-fighting）
  // 晶圓堆疊紋理
  const c = document.createElement('canvas'); c.width = 16; c.height = 256;
  const x = c.getContext('2d'); x.fillStyle = '#5b636c'; x.fillRect(0, 0, 16, 256);
  for (let i = 0; i < 25; i++) { x.fillStyle = '#d7dde3'; x.fillRect(0, 4 + i * 10, 16, 4); }
  const waferTex = new THREE.CanvasTexture(c); waferTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());   // 斜看晶圓堆疊時條紋比較不會糊、不會出現斜紋
  // 條碼紋理
  const b = document.createElement('canvas'); b.width = 128; b.height = 72;
  const y = b.getContext('2d'); y.fillStyle = '#f7f7f5'; y.fillRect(0, 0, 128, 72); y.fillStyle = '#111';
  for (let px = 10; px < 118;) { const w = 1 + Math.floor(Math.random() * 3); y.fillRect(px, 8, w, 40); px += w + 1 + Math.floor(Math.random() * 3); }
  y.font = '12px monospace'; y.fillText('F0UP-300', 34, 64);
  // 外殼、可動門獨立實例繪製；底座、長把手與 flange 共用合併幾何。
  const shellB = makeBatch();
  shellB.add(smoothNormals(shell, 50), 0xff5708, null, 0, 0, 0);   // 圓角、倒角用平滑法線，看起來光滑
  // FOUP 門獨立繪製，讓 FIMS 對接時能下降開門。
  // 效能：FOUP 有一千多個，不透明部分（底座、握把、flange）做兩種精細度：
  //   遠處用低面數（約 1.9 千個三角形）、近處 32 個（跟近看晶圓同一批）換成高面數（約 7.6 千個），近看一樣圓滑
  const detailB = makeBatch();
  const buildSolid = (Q, detailB) => {
    const solidB = makeBatch();
    // 完整不透明底盤，封住橘色外殼底面；底緣保持平順。
    const baseShape = foupShape(...FOUP_BASE);

    const base = new THREE.ExtrudeGeometry(baseShape,{depth:.022,bevelEnabled:true,bevelThickness:.010,bevelSize:.012,bevelSegments:Q.bs,curveSegments:Q.cs});
    base.rotateX(-Math.PI/2);base.translate(0,.014,0);
    solidB.add(smoothNormals(base,60),0x303438,null,0,0,0);
    const floor = new THREE.ExtrudeGeometry(foupShape(.62,.64,.055,.22),{depth:.049,bevelEnabled:true,bevelThickness:.008,bevelSize:.008,bevelSegments:Q.bs2,curveSegments:Q.cs});
    floor.rotateX(-Math.PI/2);floor.translate(0,.048,0);
    solidB.add(smoothNormals(floor,60),0x34383c,null,0,0,0);
    // 圓滑連續的底緣，不設外露齒塊。
    [-1,1].forEach(k => {
      // 側面手提握把（照實物照片）：底部兩根圓柱立在底座邊緣，往上接一條寬扁的握持帶，
      //   S 形斜斜往前上方爬（離外殼留手指空間），表面有方格防滑凸點，頂端用一個圓座固定在外殼上。
      // 握把最外緣離中心約 0.42 m：NTB 鐵架 FOUP 間距 1.0 m、STB 1.15 m，相鄰 FOUP 的握把不會插在一起
      const HX=.07;                                                     // 整支握把往門那側（+x）偏：照片裡握把頂端靠近前門框
      const pts=[[-.172,.118,.366],[-.165,.19,.39],[-.12,.30,.402],[-.05,.40,.398],[.02,.47,.384],[.06,.515,.37]];
      const gripCurve=new THREE.CatmullRomCurve3(pts.map(([x,y,z])=>new THREE.Vector3(x+HX,y,k*z)));
      const bandW=u=>.052+.032*Math.sin(Math.PI*Math.min(1,u*1.15)), BAND_T=.022;   // 握持帶寬度（中段最寬約 8.4 cm）、厚度 2.2 cm
      const band=gripBand(gripCurve,k,Q.tl,bandW,BAND_T);
      solidB.add(band,0x25292c,null,0,0,0);
      [-.198,-.146].forEach((x,i)=>{                                     // 底部兩根支柱（前面那根頭尖尖的）
        solidB.add(new THREE.CylinderGeometry(.016,.017,.10,Q.cy/2),0x2b3034,null,x+HX,.095,k*.366);
        if(i) solidB.add(new THREE.ConeGeometry(.016,.03,Q.cy/2),0x2b3034,null,x+HX,.16,k*.366);
      });
      const stem=new THREE.CylinderGeometry(.018,.022,.04,Q.cy/2);stem.rotateX(Math.PI/2);            // 握持帶頂端固定到外殼的圓座
      solidB.add(stem,0x2b3034,null,.065+HX,.515,k*.355);
      if (detailB) for(let r=0;r<12;r++) for(let c=-1;c<=1;c++) {          // 握持面的方格防滑凸點（近看才畫）
        const u=.18+r*.055, p=gripCurve.getPointAt(u), f=bandFrame(gripCurve,k,u), w=bandW(u);
        const bump=new THREE.BoxGeometry(.014,.006,.013);
        bump.applyMatrix4(new THREE.Matrix4().makeBasis(f.b,f.n,f.t).setPosition(p.clone().addScaledVector(f.b,c*w*.3).addScaledVector(f.n,BAND_T/2+.002)));
        detailB.add(bump,0x34393d,null,0,0,0);
      }
      if (detailB) for(let i=0;i<25;i++) detailB.add(new THREE.BoxGeometry(.30,.003,.025),0x783916,null,-.025,.145+i*.014,k*.265);
      if (detailB) detailB.add(new THREE.BoxGeometry(.018,.39,.024),0x683416,null,-.17,.32,k*.27);
      // 頂部透明盒殼的補強肋，以低矮橘紅構件呈現。
      solidB.add(new THREE.BoxGeometry(.45,.012,.012),0xda430a,null,-.015,.596,k*.205);
      solidB.add(new THREE.BoxGeometry(.014,.026,.40),0xf26513,null,k*.18,.594,0);
    });
    // 頂部夾取板中央為凹入的圓形定位槽，沒有凸起圓柱。
    solidB.add(new THREE.BoxGeometry(.13,.075,.13),0x41484d,null,0,.625,0);
    const flangeShape=foupShape(.34,.34,.025,.025);
    const recess=new THREE.Path();recess.absarc(0,0,.058,0,Math.PI*2,true);flangeShape.holes.push(recess);
    const flange = new THREE.ExtrudeGeometry(flangeShape,{depth:.022,bevelEnabled:true,bevelSize:.003,bevelThickness:.002,bevelSegments:1,curveSegments:Q.fl});
    flange.rotateX(-Math.PI/2); flange.translate(0,.662,0);solidB.add(flange,0x6e757a,null,0,0,0);
    solidB.add(new THREE.CylinderGeometry(.058,.058,.004,Q.cy),0x41484e,null,0,.661,0);
    if (detailB) [-1,1].forEach(x=>[-1,1].forEach(z=>detailB.add(new THREE.CylinderGeometry(.008,.008,.006,6),0x343a40,null,x*.133,.69,z*.133)));
    return solidB.geometry();
  };
  const solidHi = buildSolid({ cs: 24, bs: 5, bs2: 4, tl: 32, tr: 12, sw: 12, sh: 8, fl: 16, cy: 32 }, detailB);
  const solidLo = buildSolid({ cs: 6, bs: 2, bs2: 1, tl: 16, tr: 8, sw: 8, sh: 6, fl: 5, cy: 16 }, null);
  // 黑色圓角密封框，隨門一起移動（門板本身是平的，圖案都在貼圖上）。
  const doorB=makeBatch(),frameShape=foupShape(.63,.55,.03,.03);
  frameShape.holes.push(new THREE.Path(foupShape(.576,.498,.025,.025).getPoints(8).reverse()));
  const frame=new THREE.ExtrudeGeometry(frameShape,{depth:.014,bevelEnabled:false,curveSegments:6});
  frame.rotateY(Math.PI/2);frame.translate(.338,.335,0);doorB.add(frame,0x302c28,null,0,0,0);
  // 門板貼圖：300×260（跟門板 0.60×0.52 m 同比例，字和圖案不會被拉扁）；門板蓋是一個平面，門鎖和箭頭都畫在貼圖上，不做凸出的零件
  //   貼在門板 +x 面：貼圖左邊＝+z＝面對門的左手邊；門板範圍 y 0.075～0.595（貼圖上緣＝0.595）
  const dc=document.createElement('canvas');dc.width=300;dc.height=260;const dx=dc.getContext('2d');
  const toPx=(z,y)=>[(.30-z)/.60*300,(.595-y)/.52*260];
  dx.fillStyle='#a94312';dx.fillRect(0,0,300,260);dx.strokeStyle='#df7b35';dx.lineWidth=3;dx.strokeRect(11,11,278,238);
  // 門鎖（Load Port 開門用的兩個 latch key 圓盤）：斜對角，面對門看是左上、右下；跟門板齊平，只有顏色和細框
  [[.12,.43],[-.13,.19]].forEach(([z,y])=>{
    const [cx,cy]=toPx(z,y);
    dx.fillStyle='#4a1c06';dx.beginPath();dx.arc(cx,cy,22,0,Math.PI*2);dx.fill();
    dx.strokeStyle='#241003';dx.lineWidth=3;dx.stroke();
    dx.fillStyle='#1e0c03';dx.beginPath();dx.arc(cx,cy,8,0,Math.PI*2);dx.fill();
    dx.fillStyle='#000';dx.fillRect(cx-2,cy-7,4,14);                      // 鑰匙槽
  });
  // 左右兩個「UP」箭頭，同一高度
  const upArrow=(x,y)=>{
    dx.fillStyle='#f3d3b6';dx.beginPath();dx.moveTo(x,y);dx.lineTo(x+14,y+20);dx.lineTo(x+5,y+20);dx.lineTo(x+5,y+58);dx.lineTo(x-5,y+58);dx.lineTo(x-5,y+20);dx.lineTo(x-14,y+20);dx.closePath();dx.fill();
    dx.font='bold 17px sans-serif';dx.textAlign='center';dx.textBaseline='top';dx.fillText('UP',x,y+63);
  };
  upArrow(44,32); upArrow(256,32);
  const doorTex=new THREE.CanvasTexture(dc);doorTex.anisotropy=4;
  return {
    shellAll: shellB.geometry(), solid: solidLo, solidHi, details: detailB.geometry(), doorTrim: doorB.geometry(),
    doorMat: new THREE.MeshStandardMaterial({map:doorTex,transparent:true,opacity:.78,roughness:.28,depthWrite:false}),
    shellMat: new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, emissive: 0x3d0d00, emissiveIntensity: 0.10, roughness: 0.19,
      metalness: 0, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }),
    solidMat: vcMat({ metalness: 0.22, roughness: .48 }), tagGeo: new THREE.BoxGeometry(0.1, 0.012, 0.1),
    wafer: new THREE.CylinderGeometry(0.235, 0.235, 0.36, 40),
    waferMat: new THREE.MeshStandardMaterial({ map: waferTex, metalness: 0.55, roughness: 0.35 }),
    gray: mat(0x6f757c, { metalness: 0.3 }), darkGray: mat(0x3a4047, { metalness: 0.4 }), baseMat: mat(0x8d939a, { metalness: 0.35 }),
    label: new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(b) }),
    labelGeo: new THREE.PlaneGeometry(0.17, 0.095),
  };
})();
const portRot = p => p.rot;   // FOUP 門的朝向（在 factory.js 依 Port 位置算好）
// ---------- 所有 FOUP 合在一起畫（InstancedMesh）----------
// 每個 FOUP 佔一個編號 idx；5 個零件（不透明部分、晶圓、外殼、條碼、批號色標）各是一個 InstancedMesh
// FOUP 放在 Port 上時位置固定；被天車吊著時，每幀依夾爪位置更新（main.js）
const FOUP_MAX = ports.length + 400;
const FB = (() => {
  const M = (x, y, z, ry = 0) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(1, 1, 1));
  const tagMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
  const parts = [
    [FG.solid, FG.solidMat, M(0, 0, 0), true],
    [FG.wafer, FG.waferMat, M(0.02, 0.34, 0), false],
    [FG.labelGeo, FG.label, M(.3495,.335,0,Math.PI/2), false],   // 條碼貼在門板上（門板正面 x = .348），不要浮在空中
    [FG.tagGeo, tagMat, M(-.20,.608,0), false],
    [FG.shellAll, FG.shellMat, M(0, 0, 0), false],
    [new THREE.BoxGeometry(.026,.52,.60), FG.doorMat, M(.335,.335,0), false],
    [FG.doorTrim, FG.solidMat, M(0,0,0), false],
  ].map(([geo, material, local, cast]) => {
    const im = new THREE.InstancedMesh(geo, material, FOUP_MAX);
    im.frustumCulled = false; im.castShadow = cast; im.count = 0;
    scene.add(im); return { im, local };
  });
  parts[5].im.renderOrder = 2;
  parts[4].im.renderOrder = 2;                                           // 半透明外殼最後畫
  // 遠處的 FOUP：簡化外形（底座＋外殼＋頂部夾取板，三十幾個三角形、不透明）。
  // 一千多個 FOUP 全部用完整模型（約 3 千多個三角形，外殼還是半透明雙面）會讓內顯很卡；遠看根本看不到那些細節
  const farB = makeBatch();
  farB.add(new THREE.BoxGeometry(.68, .07, .70), 0x303438, null, 0, .035, 0);       // 底座
  farB.add(new THREE.BoxGeometry(.62, .50, .64), 0xc9581f, null, 0, .33, 0);        // 外殼（看起來是橘色外殼透出裡面的灰色晶圓，所以顏色暗一點）
  farB.add(new THREE.BoxGeometry(.012, .44, .56), 0xa94312, null, .316, .335, 0);   // 門
  farB.add(new THREE.BoxGeometry(.34, .03, .34), 0x6e757a, null, 0, .673, 0);       // 頂部夾取板（天車夾的地方）
  const far = new THREE.InstancedMesh(farB.geometry(), FG.solidMat, FOUP_MAX);
  far.frustumCulled = false; far.castShadow = true; far.count = 0; scene.add(far);
  return { parts, far, tag: parts[3].im, used: 0, free: [], tmp: new THREE.Matrix4(), local: new THREE.Matrix4(), zero: new THREE.Matrix4().makeScale(0, 0, 0), foups: new Map(), near: [], dirty: false };
})();
// 設定某個 FOUP 的世界矩陣
function setFoupMatrix(f, m) {
  FB.foups.set(f.idx,f);
  if (!f.worldMatrix) f.worldMatrix = new THREE.Matrix4(); f.worldMatrix.copy(m);
  const count = f.empty ? 0 : (f.waferCount ?? 25), open = f.doorOpen || 0;
  const hidden = m.elements[15] === 0;
  const far = hidden || (f.lodFar && !f.detailedWafers && !(open > 0 && !f.lodVeryFar));   // 遠處用簡化外形（開門中的，除非非常遠，用完整模型）
  FB.far.setMatrixAt(f.idx, far ? m : FB.zero);
  const slot = nearSlot(f, !far);
  for (let i=0;i<FB.parts.length;i++) {
    const p = FB.parts[i]; FB.local.copy(p.local);
    if (far && i !== 3) continue;                                         // 遠處的不佔完整模型的位置（GPU 完全不用處理）；批號色標（i=3）遠處也留著，看得出急件／特急
    const at = i === 3 ? f.idx : slot;
    if (i===0 && f.detailedWafers) { p.im.setMatrixAt(at, waferDetail.zero); continue; }   // 近處：換成高面數的那一份（waferDetail.solidHi）
    if (i===1) {
      if (f.detailedWafers || count===0) FB.tmp.makeScale(0,0,0);
      else { FB.local.makeScale(1,count/25,1); FB.local.setPosition(.02,.14+.18*count/25,0); FB.tmp.multiplyMatrices(m,FB.local); }
    } else {
      if (i===2 || i===5 || i===6) {   // FIMS 開門：跟 Load Port 門同一套動作（detail.js setLpDoor）：先往機台退 12 mm，再一起下降 55 cm
        FB.local.elements[12] += Math.min(open / .3, 1) * .012; FB.local.elements[13] -= Math.max(0, (open - .3) / .7) * .55;
      }
      FB.tmp.multiplyMatrices(m,FB.local);
    }
    p.im.setMatrixAt(at,FB.tmp);
  }
  FB.dirty = true;
}
// 完整模型只畫「近處」的 FOUP：近處的排在前面連續的位置（slot），count 設成近處的數量。
// 原本是全部 1000 多個都畫、遠的縮成 0，GPU 還是要跑每個頂點，內顯一樣吃力
function nearSlot(f, want) {
  if (want) { if (f.slot == null) { f.slot = FB.near.length; FB.near.push(f); } return f.slot; }
  if (f.slot != null) {
    const last = FB.near.pop(), s = f.slot; f.slot = null;
    if (last !== f) { last.slot = s; FB.near[s] = last; setFoupMatrix(last, last.worldMatrix); }   // 最後一個搬進空出來的位置
  }
  return -1;
}
const _fm = new THREE.Matrix4(), _fq = new THREE.Quaternion(), _fe = new THREE.Euler(), _fv = new THREE.Vector3(), _fs = new THREE.Vector3(1, 1, 1);
function placeFoupAt(f, port) {
  f.rot = portRot(port);
  _fm.compose(_fv.set(port.x + Math.cos(port.rot)*(port.dock || 0)*.245, port.top, port.z - Math.sin(port.rot)*(port.dock || 0)*.245), _fq.setFromEuler(_fe.set(0, f.rot, 0)), _fs);
  setFoupMatrix(f, _fm);
  if (port.lpDoor) setLpDoor(port, f.doorOpen || 0);   // Load Port 門跟著 FOUP 門一起開關
}
// 每幀：被吊著的 FOUP 跟著夾爪走；有改動才通知 GPU 更新
const _carryLocal = new THREE.Matrix4();
function updateFoupInstances() {
  for (const v of vehicles) if (v.carry) {
    const f = v.carry;
    v.gripper.updateWorldMatrix(true, false);            // 只更新車體→夾爪這一串（遠處的車整組不更新，見 vehicle.js）
    _carryLocal.compose(_fv.set(0, -FOUP_OFF, 0), _fq.setFromEuler(_fe.set(0, f.localRot, 0)), _fs);
    _fm.multiplyMatrices(v.gripper.matrixWorld, _carryLocal);
    setFoupMatrix(f, _fm);
  }
  updateDetailedWafers();
  if (FB.dirty) {
    for (const p of FB.parts) { p.im.count = p.im === FB.tag ? FB.used : FB.near.length; p.im.instanceMatrix.needsUpdate = true; }
    FB.far.count = FB.used; FB.far.instanceMatrix.needsUpdate = true;
    if (FB.tag.instanceColor) FB.tag.instanceColor.needsUpdate = true;
    FB.dirty = false;
  }
}
// 批號色標：一般 Lot 隨機顏色；急件橘色、特急紅色（一眼就看得出來）
function setFoupTag(f) {
  FB.tag.setColorAt(f.idx, f.empty ? new THREE.Color(0x22d3ee) : f.pri === 2 ? new THREE.Color(0xff1f1f) : f.pri === 1 ? new THREE.Color(0xff8a00) : new THREE.Color().setHSL(0.45 + Math.random() * 0.25, 0.25, 0.75));
  if (FB.tag.instanceColor) FB.tag.instanceColor.needsUpdate = true;
}
function spawnFoup(port, state, empty = false) {
  const idx = FB.free.length ? FB.free.pop() : FB.used++;
  const f = { empty, id: 'LOT' + String(++foupSeq).padStart(4, '0'), idx, state, timer: 0, job: null, port, carrier: null, rot: 0, localRot: 0 };
  const r = rndD(); f.pri = r < 0.03 ? 2 : r < 0.15 ? 1 : 0;              // 約 12% 急件、3% 特急
  if (empty) f.pri = 0;
  setFoupTag(f);
  placeFoupAt(f, port);
  if (state === 'processing') f.timer = procTime * (0.2 + rndD());
  port.foup = f; return f;
}
machines.forEach(m => m.ports.forEach(p => { if (rndD() < 0.55) spawnFoup(p, 'processing'); }));
// 洗牌後依比例放貨，確保開場佔用率接近設定值，且不集中於前幾條 Bay。
const initialStbs = ports.filter(p => p.owner.type === 'stb');
for (let i = initialStbs.length - 1; i > 0; i--) { const j = Math.floor(rndD() * (i + 1)); [initialStbs[i], initialStbs[j]] = [initialStbs[j], initialStbs[i]]; }
initialStbs.slice(0, Math.round(initialStbs.length * STB_INITIAL_FILL / 100)).forEach(p => {
  const f = spawnFoup(p, 'buffered', rndD() < 0.15); f.timer = rndD() * STB_DWELL;
});
// 近看才使用獨立晶圓：最多 32 個 FOUP × 25 片，共用一個 InstancedMesh。
const waferDetail = (() => {
  const mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(.235,.235,.003,36),FG.waferMat,32*25);
  mesh.count=0; mesh.frustumCulled=false; mesh.castShadow=false; scene.add(mesh);
  const details = new THREE.InstancedMesh(FG.details,FG.solidMat,32);
  const solidHi = new THREE.InstancedMesh(FG.solidHi,FG.solidMat,32); solidHi.count=0; solidHi.frustumCulled=false; solidHi.castShadow=true; scene.add(solidHi); details.count=0;details.frustumCulled=false;details.castShadow=false;scene.add(details);
  // 正在被取出／放回的那一片晶圓再畫一次，只畫在 Load Port 開門口的洞口裡（detail.js 的 stencil），看起來是進到機台內部空間
  const inMesh = new THREE.InstancedMesh(mesh.geometry, Object.assign(FG.waferMat.clone(), { stencilWrite: true, stencilRef: 1, stencilFunc: THREE.EqualStencilFunc }), 32);
  inMesh.count=0; inMesh.frustumCulled=false; inMesh.castShadow=false; inMesh.renderOrder=4; scene.add(inMesh);
  return {mesh, inMesh, details, solidHi, selected:[], time:-Infinity, local:new THREE.Matrix4(), world:new THREE.Matrix4(), zero:new THREE.Matrix4().makeScale(0,0,0)};
})();
// 換成使用者 NTB 模型裡的 FOUP 外形（模型節點 Foup_Ctrl，只有本機有模型檔時才會呼叫，見 ntb.js）
// 模型裡外殼、底座、頂部 flange、前門框是同一個零件，這裡依位置把三角形分開：
//   底座＋flange＋側邊握把用不透明深灰；外殼和前門框用原本的琥珀橘半透明外殼材質；門（蓋子）沿用原本的橘色門板（UP 箭頭、門鎖）
// 模型座標（Foup_Ctrl 本地，單位同模型）：底 y=-0.0184、頂（flange 頂）y=0.0204；前門在 -z（z=-0.0178）、握把在 ±x
function useModelFoup(gltf) {
  let fc = null; gltf.scene.traverse(o => { if (o.name === 'Foup_Ctrl') fc = o; });
  const body = fc && fc.getObjectByName('OHT_Finalbody');
  if (!body || !body.geometry.index) return false;
  gltf.scene.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(fc.matrixWorld).invert();
  const local = o => new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld);
  // 底座外框（不含握把）：前後 z -0.0177～0.0214、左右 x -0.0214～0.0222
  const XC = 0.0004, ZC = 0.00185, Y0 = -0.0184;
  // 擺到模擬的 FOUP 座標：模型 -z（門）轉到 +x、底座 0.70 見方（車上防墜滾輪、STB 間距都照這個尺寸）、flange 頂在 0.686（天車夾爪照這個高度）
  const fit = new THREE.Matrix4().makeScale(0.70 / 0.0392, 0.686 / 0.0388, 0.70 / 0.0436)
    .multiply(new THREE.Matrix4().makeRotationY(-Math.PI / 2))
    .multiply(new THREE.Matrix4().makeTranslation(-XC, -Y0, -ZC));
  const tri = { shell: [], base: [], flange: [] };
  const pos = body.geometry.attributes.position, nor = body.geometry.attributes.normal, idx = body.geometry.index.array, bm = local(body);
  const v = [0, 1, 2].map(() => new THREE.Vector3());
  for (let t = 0; t < idx.length; t += 3) {
    for (let j = 0; j < 3; j++) v[j].fromBufferAttribute(pos, idx[t + j]).applyMatrix4(bm);
    const cx = (v[0].x + v[1].x + v[2].x) / 3, cy = (v[0].y + v[1].y + v[2].y) / 3, cz = (v[0].z + v[1].z + v[2].z) / 3, ymin = Math.min(v[0].y, v[1].y, v[2].y);
    const k = cy < -0.016 ? 'base'
      : ymin > 0.0183 && Math.abs(cx) < 0.0095 && Math.abs(cz + 0.001) < 0.0095 ? 'flange'   // 頂部夾取板＋四根小柱
      : 'shell';                                                                              // 外殼＋前門框
    for (let j = 0; j < 3; j++) tri[k].push(idx[t + j]);
  }
  const part = list => {
    const g = new THREE.BufferGeometry(), P = new Float32Array(list.length * 3), N = new Float32Array(list.length * 3);
    list.forEach((i, n) => { P.set([pos.getX(i), pos.getY(i), pos.getZ(i)], n * 3); N.set([nor.getX(i), nor.getY(i), nor.getZ(i)], n * 3); });
    g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    return g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(fit, bm));
  };
  const flange = part(tri.flange); flange.computeBoundingBox();
  const fcx = (flange.boundingBox.min.x + flange.boundingBox.max.x) / 2, fcz = (flange.boundingBox.min.z + flange.boundingBox.max.z) / 2;
  // 模型的 flange 偏門那側約 5 cm，移到正中間才對得到天車夾爪。頂板照模型大小（0.28×0.257、y 0.664～0.686）重做成圓角＋圓邊，中間一個凹孔
  const FW = .28, FD = .257, FB0 = .664, FT = .686, BV = .004;
  const fShape = foupShape(FW - 2 * BV, FD - 2 * BV, .03, .03);
  fShape.holes.push(new THREE.Path().absarc(0, 0, .026, 0, Math.PI * 2, true));
  const flangeGeo = new THREE.ExtrudeGeometry(fShape, { depth: FT - FB0 - 2 * BV, bevelEnabled: true, bevelThickness: BV, bevelSize: BV, bevelSegments: 3, curveSegments: 16 });
  flangeGeo.rotateX(-Math.PI / 2); flangeGeo.translate(0, FB0 + BV, 0);
  const solid = makeBatch();
  solid.add(part(tri.base), 0x303438, null, 0, 0, 0);                    // 底座照模型原樣（2.1 cm 厚）；Port 上的定位 pin 已縮到 1.4 cm 高，藏得進底座下面
  solid.add(flangeGeo, 0x6e757a, null, 0, 0, 0);
  solid.add(new THREE.CylinderGeometry(.03, .03, .004, 24), 0x4a5056, null, 0, .672, 0);   // 凹孔底
  // 內部晶圓槽（跟原本程式畫的 FOUP 一樣）：左右內壁各 25 條橫向槽肋，每片晶圓（y 0.145＋i×0.014）剛好架在一條槽肋上，
  //   槽肋做成跟晶圓同心的弧形（半徑 0.240～0.276，晶圓中心 x=0.02、半徑 0.235），兩端順著晶圓邊緣彎進去，不會凸出槽架；
  //   外緣離外殼內壁（z +0.282／-0.290）還有幾 mm。兩根直立槽架立在弧的外緣，把 25 條槽肋串起來
  [1, -1].forEach(k => {
    const WX = .02, RI = .240, RO = .276, A0 = 62 * Math.PI / 180, A1 = 135 * Math.PI / 180, SEG = 6;
    const at = (r, a) => [WX + r * Math.cos(a), -k * r * Math.sin(a)];   // 形狀平面 (x, -z)：rotateX(-90°) 後 y 軸變成 -z
    const s = new THREE.Shape(); s.moveTo(...at(RO, A0));
    for (let j = 1; j <= SEG; j++) s.lineTo(...at(RO, A0 + (A1 - A0) * j / SEG));
    for (let j = SEG; j >= 0; j--) s.lineTo(...at(RI, A0 + (A1 - A0) * j / SEG));
    const rib = new THREE.ExtrudeGeometry(s, { depth: .004, bevelEnabled: false });
    rib.rotateX(-Math.PI / 2);
    for (let i = 0; i < 25; i++) solid.add(rib.clone(), 0x783916, null, 0, .145 + i * .014 - .0075, 0);
    [A0 + .12, A1 - .12].forEach(a => solid.add(new THREE.BoxGeometry(.014, .37, .014), 0x683416, null, WX + (RO - .004) * Math.cos(a), .31, k * (RO - .004) * Math.sin(a)));
  });
  body.traverse(o => {                                                   // 側邊握把與上面的小螺絲
    if (o === body || !o.isMesh) return;
    const g = o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(fit, local(o)));
    solid.add(g, /pCube/.test(o.name) ? 0x25292c : 0x4a4a4a, null, 0, 0, 0);
  });
  // 頂板下面四根支撐柱（外殼頂面 y=0.635 以上的部分）跟著頂板一起移到正中間，柱子才會頂在頂板四個角下面
  const shellPart = part(tri.shell);
  //   柱子底下各有一片貼在外殼頂面的圓形底墊（y=0.635），也要一起搬，不然原位會留下一個圓圈
  { const a = shellPart.attributes.position, posts = [];
    for (let i = 0; i < a.count; i++) if (a.getY(i) > .672 && Math.abs(a.getX(i) - fcx) < .16 && Math.abs(a.getZ(i) - fcz) < .15) {   // 柱頂的點 → 四根柱子的中心
      const x = a.getX(i), z = a.getZ(i); let c = posts.find(c => Math.hypot(c.x - x, c.z - z) < .06);
      if (!c) posts.push(c = { x, z, sx: 0, sz: 0, n: 0 }); c.sx += x; c.sz += z; c.n++; c.x = c.sx / c.n; c.z = c.sz / c.n;
    }
    const near = (x, z) => posts.some(c => Math.hypot(c.x - x, c.z - z) < .07);
    for (let t = 0; t < a.count; t += 3) {
      let ymin = 9, all = true; for (let j = 0; j < 3; j++) { ymin = Math.min(ymin, a.getY(t + j)); all = all && near(a.getX(t + j), a.getZ(t + j)); }
      if (ymin >= .634 && all) for (let j = 0; j < 3; j++) a.setXYZ(t + j, a.getX(t + j) - fcx, a.getY(t + j), a.getZ(t + j) - fcz);
    } }
  const shell = makeBatch(); shell.add(shellPart, 0xff5708, null, 0, 0, 0);
  const solidGeo = solid.geometry(), shellGeo = shell.geometry();
  // 前門框：模型的框正面在 x=0.351，FOUP 對接（往機台前移 0.245 m）後會插進 Load Port 面板 2.6 cm。
  //   面板正面在 FOUP 座標 x=0.332，把 x>0.29 這一段（前門框、底座前緣）壓薄到正面 x=0.330，對接後剛好貼著面板、留 2 mm
  const FR0 = 0.29, FR1 = 0.330, FRM = 0.351;
  [solidGeo, shellGeo].forEach(g => { const a = g.attributes.position;
    for (let i = 0; i < a.count; i++) { const x = a.getX(i); if (x > FR0) a.setX(i, FR0 + (x - FR0) * (FR1 - FR0) / (FRM - FR0)); } });
  // 模型自己的門板（外殼前面 x≈0.323 那一片平板，含兩個門鎖凸點）拿掉，換成模擬的橘色門板：
  //   門框開口是 z -0.338～0.328、y 0.035～0.66（四周 x 0.296～0.330 那一圈框留著）；拿掉後開門時才看得到裡面
  const DZ = -.005, DY = .3475, DW = .66, DH = .62;
  //   只拿 x 0.315～0.326 的三角形（門板在 0.323、門鎖凸點 0.318）；前框正面在 x=0.330，轉角的三角形重心可能落在開口範圍內，不能一起拿掉
  const keepTri = (a, t) => { let cx = 0, cy = 0, cz = 0, xmin = 1, xmax = 0;
    for (let j = 0; j < 3; j++) { const x = a.getX(t + j); cx += x / 3; cy += a.getY(t + j) / 3; cz += a.getZ(t + j) / 3; xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); }
    if (xmin > .315 && xmax < .326 && Math.abs(cz - DZ) < .325 && cy > .045 && cy < .655) return false;
    // 模型門板上方兩個小箭頭（x 0.32～0.33、y 0.53～0.60、z ±0.13，會穿出模擬的門板）也拿掉
    return !(xmin > .315 && xmax < .34 && Math.abs(cz) < .2 && cy > .5 && cy < .62); };
  const pick = (test, geo = shellGeo) => { const src = geo.attributes, keep = [];
    for (let t = 0; t < src.position.count; t += 3) if (test(src.position, t)) keep.push(t);
    const g = new THREE.BufferGeometry();
    Object.keys(src).forEach(k => { const s = src[k], d = new Float32Array(keep.length * 3 * s.itemSize);
      keep.forEach((t, n) => d.set(s.array.subarray(t * s.itemSize, (t + 3) * s.itemSize), n * 3 * s.itemSize));
      g.setAttribute(k, new THREE.BufferAttribute(d, s.itemSize)); });
    return g; };
  // 前門框（x>0.29 那一圈）另外拿出來，用比較不透明的材質，看得出框的輪廓
  const isRim = (a, t) => (a.getX(t) + a.getX(t + 1) + a.getX(t + 2)) / 3 > .29;
  const shellCut = pick((a, t) => keepTri(a, t) && !isRim(a, t)), rimGeo = pick((a, t) => keepTri(a, t) && isRim(a, t));
  // 模型外殼底部在 y=0.060，底座板頂面在 0.021，中間空 4 cm 看起來像浮在底座上；把外殼 0.06～0.15 這段往下拉到底座頂面
  { const SB = .060, ST = .15, BT = .021, a = shellCut.attributes.position;
    for (let i = 0; i < a.count; i++) { const y = a.getY(i); if (y < ST) a.setY(i, BT + (Math.max(y, SB) - SB) * (ST - BT) / (ST - SB)); }
    // 底座前緣有幾片三角形一角接在原本外殼底部（y≈0.06），外殼拉下來後會變成翹起來的尖角；那幾個點一起拉下來
    const s = solidGeo.attributes.position, c = solidGeo.attributes.color, br = new THREE.Color(0x303438).r;
    for (let i = 0; i < s.count; i++) { const y = s.getY(i); if (y >= .058 && y < ST && Math.abs(c.getX(i) - br) < .01) s.setY(i, BT + (Math.max(y, SB) - SB) * (ST - BT) / (ST - SB)); }
    // 底座圓角的法線改成平滑：同一個位置、面方向相差 60° 以內的三角形法線取平均，圓角邊緣才不會一格一格的
    const n = solidGeo.attributes.normal, fn = [], groups = new Map(), A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    for (let t = 0; t < s.count; t += 3) {
      A.fromBufferAttribute(s, t); B.fromBufferAttribute(s, t + 1); C.fromBufferAttribute(s, t + 2);
      const f = B.sub(A).cross(C.sub(A)).normalize().clone();
      if (f.dot(A.fromBufferAttribute(n, t)) < 0) f.negate();             // 跟模型原本的法線同一側
      fn.push(f, f, f);
    }
    for (let i = 0; i < s.count; i++) if (Math.abs(c.getX(i) - br) < .01) {
      const k = `${s.getX(i).toFixed(4)},${s.getY(i).toFixed(4)},${s.getZ(i).toFixed(4)}`;
      (groups.get(k) || groups.set(k, []).get(k)).push(i);
    }
    for (const list of groups.values()) for (const i of list) {
      const sum = new THREE.Vector3(); for (const j of list) if (fn[i].dot(fn[j]) > .5) sum.add(fn[j]);
      sum.normalize(); n.setXYZ(i, sum.x, sum.y, sum.z);
    } }
  // 前門框最下面那段（底座前緣往上翹的部分，x>0.29、高過底座板）在模型裡屬於底座、是深灰色；改到橘色前框裡，整圈框同一個顏色
  const lipBr = new THREE.Color(0x303438).r;
  const isLip = (a, t) => { const c = solidGeo.attributes.color; if (Math.abs(c.getX(t) - lipBr) > .01) return false;
    let cx = 0, ymax = 0; for (let j = 0; j < 3; j++) { cx += a.getX(t + j) / 3; ymax = Math.max(ymax, a.getY(t + j)); }
    return cx > .29 && ymax > .0225; };
  const lip = pick(isLip, solidGeo), solidMain = pick((a, t) => !isLip(a, t), solidGeo);
  { const orange = new THREE.Color(0xff5708), c = lip.attributes.color; for (let i = 0; i < c.count; i++) c.setXYZ(i, orange.r, orange.g, orange.b);
    // 前框只畫正面，三角形的頂點順序要跟法線同一側，不然會被剔掉
    const p = lip.attributes.position, nn = lip.attributes.normal, A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3();
    for (let t = 0; t < p.count; t += 3) {
      A.fromBufferAttribute(p, t); B.fromBufferAttribute(p, t + 1); C.fromBufferAttribute(p, t + 2);
      N.fromBufferAttribute(nn, t).add(C.clone().set(nn.getX(t + 1), nn.getY(t + 1), nn.getZ(t + 1))).add(C.clone().set(nn.getX(t + 2), nn.getY(t + 2), nn.getZ(t + 2)));
      if (B.clone().sub(A).cross(C.clone().sub(A)).dot(N) < 0) [p, nn].forEach(at => { const x = at.getX(t + 1), y = at.getY(t + 1), z = at.getZ(t + 1);
        at.setXYZ(t + 1, at.getX(t + 2), at.getY(t + 2), at.getZ(t + 2)); at.setXYZ(t + 2, x, y, z); });
    } }
  const rimAll = new THREE.BufferGeometry();
  ['position', 'normal', 'color'].forEach(k => { const a = rimGeo.attributes[k].array, b = lip.attributes[k].array, d = new Float32Array(a.length + b.length);
    d.set(a); d.set(b, a.length); rimAll.setAttribute(k, new THREE.BufferAttribute(d, 3)); });
  // 門板與黑色密封框照開口大小重做，四角都是大圓角；門板 x 0.303～0.329 退在密封框（x 0.318～0.332）裡面，黑框才看得到；對接時框正面貼著 Load Port 面板（x 0.332）
  const RO = .065, RI = .045, CS = 20;
  const trimShape = foupShape(DW, DH, RO, RO);
  trimShape.holes.push(new THREE.Path(foupShape(DW - .05, DH - .05, RI, RI).getPoints(CS).reverse()));
  const trim = new THREE.ExtrudeGeometry(trimShape, { depth: .014, bevelEnabled: false, curveSegments: CS });
  trim.rotateY(Math.PI / 2); trim.translate(.318, DY, DZ);
  const trimB = makeBatch(); trimB.add(trim, 0x302c28, null, 0, 0, 0);
  // 門板也做成圓角（不然方角會從黑框圓角外面露出來）；貼圖 UV 依門板位置重算：u 從 +z 到 -z、v 從下到上，跟原本方塊門板一樣
  const doorGeo = new THREE.ExtrudeGeometry(foupShape(DW - .012, DH - .012, RO - .006, RO - .006), { depth: .026, bevelEnabled: false, curveSegments: CS });
  doorGeo.rotateY(Math.PI / 2); doorGeo.translate(-.013, 0, 0);
  { const a = doorGeo.attributes.position, uv = doorGeo.attributes.uv;
    for (let i = 0; i < a.count; i++) uv.setXY(i, (DW / 2 - a.getZ(i)) / DW, (a.getY(i) + DH / 2) / DH); }
  const swap = (im, g) => { im.geometry.dispose(); im.geometry = g; };
  swap(FB.parts[0].im, solidMain); swap(FB.parts[4].im, shellCut);
  swap(FB.parts[5].im, doorGeo); swap(FB.parts[6].im, trimB.geometry());
  // 模型外殼比較不透明（0.55 → 0.74）、自發光調低，外殼的弧面和稜線才看得出來（只改模型版，程式畫的 FOUP 不動）
  FB.parts[4].im.material = Object.assign(FG.shellMat.clone(), { opacity: .74, emissiveIntensity: .04, roughness: .3 });
  { const im = new THREE.InstancedMesh(rimAll, Object.assign(FG.shellMat.clone(), { opacity: .9, emissiveIntensity: .04, side: THREE.FrontSide, depthWrite: true }), FOUP_MAX);
    im.frustumCulled = false; im.count = 0; im.renderOrder = 3; scene.add(im);   // 只畫正面、寫深度：框的內外兩層不會互相疊來疊去造成一塊深一塊淺
    FB.parts.push({ im, local: new THREE.Matrix4() }); }
  swap(waferDetail.solidHi, solidMain); swap(waferDetail.details, new THREE.BufferGeometry());   // 原本握把上的防滑凸點、內部晶圓槽是照舊外形擺的，不用（晶圓槽改照模型內壁重做，在 solid 裡）
  FB.parts[3].local.setPosition(-.20, .662, 0);                          // 批號色標貼在模型外殼頂面
  FB.parts[5].local.setPosition(.316, DY, DZ);
  FB.parts[6].local.identity();
  FB.parts[2].local.setPosition(.3305, DY, DZ);                          // 條碼貼在門板正面中間
  for (const f of FB.foups.values()) if (f.worldMatrix) setFoupMatrix(f, f.worldMatrix);
  return true;
}
// FOUP 遠近分級：離鏡頭超過 FOUP_FAR[畫質] 公尺就換成簡化外形（前後留 4 m 緩衝，在交界附近才不會一直換來換去）
const FOUP_FAR = { high: 40, mid: 28, low: 18 };
let foupLodTime = -1e9;
function updateFoupLod(now) {
  if (now - foupLodTime < 300) return; foupLodTime = now;
  const r = REALX.on ? REAL_TIERS[REALX.tier].foup : FOUP_FAR[GFX.level] || 28, cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
  for (const f of FB.foups.values()) {
    const e = f.worldMatrix && f.worldMatrix.elements; if (!e || e[15] === 0) continue;
    const d = Math.hypot(e[12] - cx, e[13] - cy, e[14] - cz), want = f.lodFar ? d > r - 4 : d > r + 4;
    const very = d > 2 * r;
    if (want !== !!f.lodFar || very !== !!f.lodVeryFar) { f.lodFar = want; f.lodVeryFar = very; setFoupMatrix(f, f.worldMatrix); }
  }
}
function updateDetailedWafers() {
  if (BENCH) return;
  updateFoupLod(performance.now());
  const bank=waferDetail, now=performance.now(), power=GFX.level==='power' || GFX.level==='low';
  if (now-bank.time > 250) {
    bank.time=now;
    const radius = REALX.on ? Math.min(28, REAL_TIERS[REALX.tier].foup) : GFX.level==='high' ? 28 : 18;
    const candidates = power ? [] : [...FB.foups.values()].filter(f=>!['cart','outside'].includes(f.state) && f.worldMatrix && f.worldMatrix.elements[15]!==0)
      .map(f=>({f,d:Math.hypot(f.worldMatrix.elements[12]-camera.position.x,f.worldMatrix.elements[13]-camera.position.y,f.worldMatrix.elements[14]-camera.position.z)}))
      .filter(o=>o.d<radius).sort((a,b)=>a.d-b.d).slice(0,32).map(o=>o.f);
    const next=new Set(candidates), previous=new Set(bank.selected);
    for (const f of bank.selected) if (!next.has(f)) {f.detailedWafers=false;setFoupMatrix(f,f.worldMatrix);}
    for (const f of candidates) if (!previous.has(f)) {f.detailedWafers=true;setFoupMatrix(f,f.worldMatrix);}
    bank.selected=candidates;
  }
  let n=0, detailCount=0, nIn=0;
  for (const f of bank.selected) {
    bank.solidHi.setMatrixAt(detailCount,f.worldMatrix);
    bank.details.setMatrixAt(detailCount++,f.worldMatrix);
    const count=f.empty?0:(f.waferCount??25), transfer=f.waferTransfer;
    for(let i=0;i<25;i++) {
      if (i<count || (transfer && transfer.index===i)) {
        const tr = transfer && transfer.index===i;
        bank.local.makeTranslation(.02+(tr?transfer.x:0),.145+i*.014+(tr?transfer.lift||0:0),0);
        bank.world.multiplyMatrices(f.worldMatrix,bank.local); bank.mesh.setMatrixAt(n++,bank.world);
        if (transfer && transfer.index===i) bank.inMesh.setMatrixAt(nIn++,bank.world);
      }
    }
  }
  bank.details.count=detailCount;if(detailCount) bank.details.instanceMatrix.needsUpdate=true;
  bank.solidHi.count=detailCount;if(detailCount) bank.solidHi.instanceMatrix.needsUpdate=true;
  bank.mesh.count=n; if(n) bank.mesh.instanceMatrix.needsUpdate=true;
  bank.inMesh.count=nIn; if(nIn) bank.inMesh.instanceMatrix.needsUpdate=true;
  // 機台裡的機械手臂：近處、FOUP 已經對接開門的製程機台才畫（沒在取放時停在收回位置）
  if (typeof drawRobots === 'function') {
    const list = [];
    for (const f of bank.selected) { const p = f.port; if (!p || !p.lpDoor || !(f.doorOpen > 0) || f.carrier) continue;
      const t = f.waferTransfer, idx = t ? t.index : 12;
      list.push({ p, armX: t ? t.arm : ARM_REACH, padTop: 1.02 + .145 + idx*.014 - .0015 - ARM_GAP + (t ? t.rise : 0) - 1.35 }); }
    drawRobots(list);
  }
}

;

// ===== process.js =====
// Load Port MOVIN / MOVOUT 與晶圓出入；加工時間沿用 procTime。
const DOCK_DISTANCE = .245, DOCK_SECONDS = 3, FOUP_DOOR_SECONDS = 2;
function machineCycleStart(p, f, duration) {
  if (p.owner.type !== 'machine') return;
  if (f.empty) { f.state='ready'; f.outputKind='stb'; f.waferCount=0; f.doorOpen=0; p.dock=0; p.processStage='空 FOUP，等待回儲位'; return; }
  f.state = 'docking'; f.timer = Math.max(.1,duration); f.processDuration = f.timer;
  f.waferCount = 25; f.waferTransfer = null; f.doorOpen = 0;
  f.storageWaitingSince = null; f.toolWaitSince = null; delete f.outputKind;
  p.dock = 0; p.processStage = 'MOVIN 前移對接';
}
// 每一片晶圓的取放（機械手臂吸盤式托片）：一片的伸出＋吸起＋收回約 3 秒（模擬時間：伸出 1.2 秒、吸起 0.6 秒、收回 1.2 秒），其餘時間停在機台裡
//   取出：托片空著伸進 FOUP（停在晶圓下面 4 mm）→ 往上抬，吸住晶圓、抬離晶圓槽 8 mm → 帶著晶圓收回機台 → 晶圓送進機台內部，手臂等下一片
//   放回：手臂托著晶圓在機台裡等 → 帶著晶圓伸進 FOUP → 往下降，晶圓放回晶圓槽 → 托片空著收回
//   x：晶圓往機台移動的距離；arm：托片伸出量（0＝在 FOUP 裡的晶圓中心）；rise：托片從「晶圓下 4 mm」往上抬了多少；lift：晶圓被抬高多少
const ARM_REACH = .62, ARM_GAP = .004, ARM_LIFT = .008, ARM_MOVE = 3;
const armEase = t => t <= 0 ? 0 : t >= 1 ? 1 : t < .5 ? 2*t*t : 1 - 2*(1-t)*(1-t);   // 加速、減速
function updateWaferProgress(f) {
  const progress = Math.max(0,Math.min(1,1-f.timer/f.processDuration)), H = ARM_GAP + ARM_LIFT;
  const cyc = .35*f.processDuration/25, M = Math.min(ARM_MOVE, cyc*.9);              // 一片的時間、手臂動作佔多久
  const T = (index, arm, rise, x) => ({ index, arm, rise, x, lift: Math.max(0, rise - ARM_GAP) });
  f.waferTransfer = null;
  if (progress < .35) {
    const u = progress/.35*25, n = Math.floor(u), e = (u-n)*cyc, k = 24-n; f.waferCount = 25-n;
    if (e < .4*M) f.waferTransfer = T(k, ARM_REACH*(1-armEase(e/(.4*M))), 0, 0);                    // 空著伸進去
    else if (e < .6*M) f.waferTransfer = T(k, 0, armEase((e-.4*M)/(.2*M))*H, 0);                      // 吸起
    else if (e < M) { const a = ARM_REACH*armEase((e-.6*M)/(.4*M)); f.waferTransfer = T(k, a, H, a); }  // 帶著晶圓收回
    else { f.waferCount = 24-n; if (k > 0) f.waferTransfer = T(k-1, ARM_REACH, 0, 0); }             // 晶圓已送進機台，手臂對準下一片等著
  } else if (progress < .65) f.waferCount = 0;
  else {
    const u = Math.min(25,(progress-.65)/.35*25), n = Math.floor(u), e = (u-n)*cyc, w = cyc - M; f.waferCount = n;
    if (n < 25) {
      if (e < w) f.waferTransfer = T(n, ARM_REACH, H, ARM_REACH);                                     // 托著晶圓在機台裡等
      else if (e < w+.4*M) { const a = ARM_REACH*(1-armEase((e-w)/(.4*M))); f.waferTransfer = T(n, a, H, a); }   // 帶著晶圓伸進去
      else if (e < w+.6*M) f.waferTransfer = T(n, 0, H*(1-armEase((e-w-.4*M)/(.2*M))), 0);           // 放下
      else f.waferTransfer = T(n, ARM_REACH*armEase((e-w-.6*M)/(.4*M)), 0, 0);                        // 空著收回
    }
  }
}
function stepMachinePort(p, dt) {
  const f = p.foup; if (!f || p.owner.down) return;
  // 人工清貨沒有未完成任務可供判斷，須另外等放貨車的捲揚回原點。
  if (p.manualReleaseVehicle) {
    if (p.manualReleaseVehicle.hoist >= 0.005) return;
    p.manualReleaseVehicle = null;
    if (f.state === 'docking') p.processStage = 'MOVIN 前移對接';
  }
  // 天車放貨後先完成吊升、交握與防墜收尾，台面才可前移。
  if (p.e84 || f.unreported || (f.state==='docking' && jobs.some(j=>j.to===p || j.from===p))) return;
  const before = [p.dock, f.doorOpen, f.waferCount];
  if (f.state === 'docking') {
    p.dock = Math.min(1,p.dock+dt/DOCK_SECONDS);
    if (p.dock >= 1) { f.state='processing'; p.processStage='開啟 FOUP 門'; }
  } else if (f.state === 'processing') {
    if (f.doorOpen < 1) f.doorOpen = Math.min(1,f.doorOpen+dt/FOUP_DOOR_SECONDS);
    else {
      f.timer = Math.max(0,f.timer-dt); updateWaferProgress(f);
      p.processStage = f.waferTransfer ? (f.timer/f.processDuration > .65 ? '逐片取出晶圓' : '逐片放回晶圓') : '機台內加工';
      if (f.timer <= 0) { f.waferCount=25; f.waferTransfer=null; f.state='undocking'; p.processStage='關閉 FOUP 門'; }
    }
  } else if (f.state === 'undocking') {
    if (f.doorOpen > 0) f.doorOpen = Math.max(0,f.doorOpen-dt/FOUP_DOOR_SECONDS);
    else {
      p.processStage='MOVOUT 後退解除對接'; p.dock=Math.max(0,p.dock-dt/DOCK_SECONDS);
      if (p.dock <= 0) { f.state='ready'; p.processStage='待取貨'; }
    }
  }
  if (p.deck) p.deck.setZ(-p.dock*DOCK_DISTANCE);
  if (before[0]!==p.dock || before[1]!==f.doorOpen || before[2]!==f.waferCount) placeFoupAt(f,p);
}
// 開場已有的在製品也走完整對接流程，保留原先隨機的剩餘加工時間。
for (const p of ports) if (p.owner.type==='machine' && p.foup && p.foup.state==='processing') machineCycleStart(p,p.foup,p.foup.timer);

function updateProcessUI() {
  const sel=document.getElementById('processPort'), info=document.getElementById('processInfo');
  if (!sel || !info) return;
  const p=ports.find(p=>p.id===Number(sel.value)); if(!p) return;
  const f=p.foup;
  const mb=document.getElementById('processMode'); if (mb) { mb.textContent = p.lpMode==='manual' ? 'Manual → 切 Auto' : 'Auto → 切 Manual'; mb.className = p.lpMode==='manual' ? 'warn' : ''; }
  info.textContent = `${p.name}（${p.lpMode==='manual'?'Manual：E84 只亮 ES、PWR，天車不能取放':'Auto'}）：${f ? (p.processStage || (f.state==='ready'?'待取貨':f.state)) : '空閒'} · 台面前移 ${Math.round((p.dock||0)*DOCK_DISTANCE*1000)} mm` +
    (f ? ` · ${f.id} · 盒內 ${f.empty?0:(f.waferCount??25)}／25 片${!f.empty && (f.waferCount??25)<25 ? '（其餘在機台內）':''}` : '');
}
{
  const sel=document.getElementById('processPort');
  sel.innerHTML=ports.filter(p=>p.owner.type==='machine').map(p=>`<option value="${p.id}">${p.name}</option>`).join('');
  const first = ports.find(p=>p.owner.type==='machine' && p.foup); if(first) sel.value=String(first.id);
  document.getElementById('processView').onclick=()=>{
    const p=ports.find(p=>p.id===Number(sel.value)); if(!p) return; setFollow(null);
    const dx=Math.cos(p.rot), dz=-Math.sin(p.rot);
    if(walkOn) exitWalk();
    orbitFly(new THREE.Vector3(p.x-dx*2.0-dz*1.7,2.15,p.z-dz*2.0+dx*1.7), new THREE.Vector3(p.x+dx*.2,1.4,p.z+dz*.2));   // 慢慢飛過去（walk.js）
  };
  sel.onchange=updateProcessUI;
  // Load Port 模式：Manual 時 HO_AVBL 關掉（機台端 E84 只剩 ES、PWR 亮），派車系統不會派車過來；取放到一半切 Manual 會報 E-204
  document.getElementById('processMode').onclick=()=>{
    const p=ports.find(p=>p.id===Number(sel.value)); if(!p) return;
    p.lpMode = p.lpMode==='manual' ? 'auto' : 'manual';
    log(`🔧 ${p.name} Load Port 切成 ${p.lpMode==='manual'?'Manual（HO_AVBL OFF，不收送貨）':'Auto（HO_AVBL ON）'}`);
    updateProcessUI();
  };
}

;

// ===== vehicle.js =====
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

;

// ===== simulation.js =====
// simulation.js — 模擬邏輯：路線規劃、天車行走／跟車／匯流讓車、吊掛狀態機、機台加工、派車規則

// ================== 模擬邏輯 ==================
const STATE_TXT = {
  idle: '閒置巡航', toPick: '前往取貨', toDrop: '前往放貨',
  guardOpen: '防墜板收回', shiftOut: '側移伸出', lower: '捲揚下降', grip: '夾爪閉合', release: '夾爪鬆開',
  raise: '捲揚上升', shiftIn: '側移縮回', guardClose: '防墜板揮出',
  e84: 'E84 交握', e84end: 'E84 完成通知',
  toMaint: '前往維修區', maintLower: '捲揚機下降', repair: '地面維修中', maintRaise: '捲揚機上升',
};
const stateText = v => (v.pushed ? '人員推車中｜' : '') + (v.noComm ? '通訊中斷｜' : '') + (v.offline ? 'AutoLocal｜' : '') + (v.operatorPause ? '操作暫停｜' : '') + (v.state === 'e84' || v.state === 'e84end' ? e84Text(v) : v.state === 'idle' && v.parked ? '軌道上休息' : v.state === 'idle' && v.pushT > 0 ? `被 ${v.pushedBy || '後車'} 推著前進` :
  (v.op && !['idle', 'toPick', 'toDrop', 'toMaint'].includes(v.state) ? (v.op === 'pick' ? '取｜' : '放｜') : '') + STATE_TXT[v.state]);
function fmt(t) { t = Math.floor(t); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60; return [h, m, s].map(n => String(n).padStart(2, '0')).join(':'); }
function log(msg) { if (typeof eventAdd === 'function') { const words=msg.split(/[^A-Za-z0-9_-]+/); for (const v of vehicles) if(words.includes(v.id)) eventAdd(v, /通訊|Mesh|AP/.test(msg)?'通訊':/派車|任務|搬運|放貨/.test(msg)?'命令':/E84/.test(msg)?'PIO':'操作',msg); } logs.unshift([fmt(simTime), msg]); if (logs.length > 40) logs.pop(); }

// ---------- 路線規劃與行走 ----------
const LOOK = 14;          // 往前看多遠找前車
const MERGE_ZONE = Math.max(7, MAX_HOLD + 3.5);  // 離匯流點多近要先取得「匯流鎖」才能通過（停車距離＋煞車距離）

// 沒拿到鎖的車要停在離匯流點多遠：每個匯流點、每條進來的支線不一樣，開場時算好（network.js 的 n.hold）
const holdOf = nm => nm.node.hold.get(nm.inSeg.id) || 4;

// ---------- 閒置停車（休息）與推車 ----------
//   沒有指令的天車不一直繞圈，而是找個不擋路的地方停在軌道上休息；後面有車要過來，才往前開讓路（推車）
//   可以停的地方：主幹線／連接線，離分岔點夠遠（不會壓到旁邊分支的車）、離下一個匯流點夠遠（不會卡住匯流鎖）
const PUSH_GAP = 3.5, PUSH_TIME = 3;
let pushCount = 0, preemptCount = 0;   // preemptCount：路權高的車搶走匯流鎖的次數     // 後車離休息車多近就「推」它；推一次至少往前開幾秒
const MERGE_SET = new Set(mergeNodes);
// 沿預設路線往前，到下一個匯流點的距離，以及是從哪一段進那個匯流點
function nextMergeAhead(seg, d) {
  let dist = seg.len - d, s = seg;
  for (let k = 0; k < 8 && dist < 60; k++) { if (MERGE_SET.has(s.to)) return [dist, s]; s = s.to.def; if (!s) break; dist += s.len; }
  return [Infinity, null];
}
segs.forEach(sg => {
  sg.park = [];
  if (sg.kind !== 'main' && sg.kind !== 'link') return;
  // 起點：剛過分岔點 → 要離開「轉進另一條分支的車」檢查的範圍（n.clr）；剛過匯流點 → 整台車要先離開匯流點（匯流鎖才放得掉）
  let a0 = VLEN / 2 + 0.3;
  for (const o of sg.from.out) if (o !== sg) a0 = Math.max(a0, (sg.from.clr.get(o.id + '>' + sg.id) || 0) + 0.3);
  if (MERGE_SET.has(sg.from)) a0 = Math.max(a0, VLEN + 0.6);
  let a = null, b = null;
  const flush = () => { if (a !== null && b - a >= 0) sg.park.push([a, b]); a = null; };
  for (let d = 0; d <= sg.len - 0.1; d += 0.1) {                     // 不停在段落最尾端（會被算到下一段去）
    // 終點：要停在下一個匯流點的等待線後面（network.js 的 n.hold），不然會跟匯流進來的車重疊
    const [dm, inSeg] = nextMergeAhead(sg, d);
    const ok = d >= a0 && !sg.curveAt(d) && (dm === Infinity || dm >= (inSeg.to.hold.get(inSeg.id) || 4) + 0.3);
    if (ok) { if (a === null) a = d; b = d; } else flush();
  }
  flush();
});
// 在 seg 上 [dMin, dMax] 範圍內找第一個可以停的位置
function parkSpot(seg, dMin, dMax) {
  for (const [a, b] of seg.park) { const d = Math.max(a, dMin); if (d <= b && d <= dMax) return d; }
  return null;
}

// ---------- 山形上下手（導引輪換手）----------
//   天車在分岔點要轉進支線（轉彎）時切「下手」，直行時切「上手」；前、後走行輪在彎道裡時不能換手。
//   要在分岔點前 HAND_LOOK 公尺內換好，來不及就停在分岔點前等。換手偶爾會失敗（E-105，開「隨機自動發生」時才會隨機出現）。
const PUSH_V = 0.35;
const HAND_LOOK = 10, HAND_TIME = 0.6, BOGIE_X = 0.42, HAND_FAIL_P = 0.0003;
let pendingHandFail = false, handSwitches = 0;
const handName = h => h === 'down' ? '下手' : '上手';
function nextDiverge(v, pa) {
  for (const e of pa) if (e.off > 0 && e.seg.from.out.length > 1) return { node: e.seg.from, off: e.off, need: e.seg === e.seg.from.def ? 'up' : 'down' };
  return null;
}
// 前、後走行輪是不是在彎道裡
function bogieInCurve(v, pa) {
  const [fs, fd] = locAlong(v, BOGIE_X, pa || pathAhead(v, BOGIE_X + 0.2)), [rs, rd] = locAlong(v, -BOGIE_X);
  return [fs.curveAt(fd), rs.curveAt(rd)];
}
// 前手、後手各自有上手／下手：v.hf（前）、v.hr（後）；v.hand＝兩手一致時的狀態，不一致是 'mixed'
function handInit(v) { if (!v.hf) { v.hf = v.hr = v.hand && v.hand !== 'mixed' ? v.hand : 'up'; v.hand = v.hf; } }
function handTick(v, dt) {
  handInit(v); const s = v.handSw; if (!s) return;
  s.t -= dt; if (s.t > 0) return;
  if (s.which !== 'r') v.hf = s.to; if (s.which !== 'f') v.hr = s.to;
  v.hand = v.hf === v.hr ? v.hf : 'mixed'; v.handSw = null;
}
const handsAre = (v, h) => (handInit(v), v.hf === h && v.hr === h);
function handCheck(v, pa, dt) {
  handTick(v, dt);
  const nd = nextDiverge(v, pa);
  if (!nd || nd.off > HAND_LOOK) { v.handNeed = null; return Infinity; }
  v.handNeed = nd.need;
  if (handsAre(v, nd.need) && !v.handSw) return Infinity;
  if (!v.handSw) {
    const [fc, rc] = bogieInCurve(v, pa);
    v.handWait = v.v < 0.05 ? (v.handWait || 0) + dt : 0;
    // 前後走行部都在直線段才換手；但如果分岔點就緊接在彎道後面，車子停下來時走行部還在彎道裡，
    // 永遠等不到「都在直線」→ 停住，後面的車一台接一台排上來整區卡死。所以停下來等超過 2 秒就直接換（慢慢換，不會撞）。
    if (!(fc || rc) || v.handWait > 2) {
      v.handWait = 0;
      if (pendingHandFail || (autoAlarm && rndA() < HAND_FAIL_P)) { const auto = !pendingHandFail; pendingHandFail = false; raiseHandFail(v, nd.need, auto ? { auto: true } : {}); return 0; }
      v.handSw = { to: nd.need, t: HAND_TIME, which: 'both' }; handSwitches++;
    }
  }
  return Math.max(0,nd.off-BOGIE_X-OHT_TRAVEL.guideStart-OHT_TRAVEL.guideMargin);
}

// ---------- 優先級與路權 ----------
//   Lot 有優先級：0 一般、1 急件（Hot Lot）、2 特急（Super Hot）
//   路權：特急載貨 > 特急去取貨 > 急件載貨 > 急件去取貨 > 一般載貨 > 一般去取貨 > 空車（閒置、休息、保養）
const PRI_NAME = ['一般', '急件', '特急'];
const RANK_SEC = 20;      // 路權差一級，等於多等了 20 秒（低路權的車等久了還是輪得到，不會永遠插不進去）
const rankOf = v => v.job ? v.job.pri * 2 + (v.carry ? 2 : 1) : 0;
const RANK_NAME = ['空車', '一般去取貨', '一般載貨', '急件去取貨', '急件載貨', '特急去取貨', '特急載貨'];
// 規劃從天車目前位置到 (seg, d) 的路線；太近煞不住的話就繞一圈
function planRoute(v, seg, d) {
  const brake = v.v * v.v / (2 * 2.5 * A) + 0.05;
  if (v.seg === seg && d - v.d >= brake) return { dist: d - v.d, route: [] };
  if (seg.blocked || DIST[v.seg.to.id][seg.from.id] === Infinity) return { dist: Infinity, route: null };   // 軌道封鎖，到不了
  const route = [...segPath(v.seg.to, seg.from), seg];
  return { dist: (v.seg.len - v.d) + DIST[v.seg.to.id][seg.from.id] + d, route };
}
function setTarget(v, port) {
  v.parked = false; v.pushT = 0;
  const p = planRoute(v, port.seg, port.d);
  v.route = p.route || []; v.target = { seg: port.seg, d: port.d };
  return p.route !== null;
}
function distToTarget(v) {
  if (!v.target) return Infinity;
  if (!v.route.length) return v.seg === v.target.seg ? Math.max(0, v.target.d - v.d) : Infinity;
  let d = v.seg.len - v.d; for (let i = 0; i < v.route.length - 1; i++) d += v.route[i].len;
  return d + v.target.d;
}
// 沿路線前進，跨過節點時換到下一段（有路線照路線，沒有就走預設：主幹線）
function advance(v, move) {
  v.d += move; v.dist += move;
  while (v.d > v.seg.len) { const over = v.d - v.seg.len; const next = v.manual ? manualNext(v.seg, v) : v.route.length ? v.route.shift() : nextDefault(v.seg); if (!next || (v.manual && next.blocked)) { v.d = v.seg.len; break; } v.prevSeg = v.seg; v.seg = next; v.d = over; }
}
// 前車：沿自己前方路線找最近的天車；匯流點：另一條支線上離匯流點更近的車先走
function leaderInfo(v, pa) {
  v.waitCause = '';
  let cd = Infinity, lv = 0, lead = null;
  for (const u of vehicles) if (u !== v) for (const e of pa) {
    let dd = -1;
    if (u.seg === e.seg) dd = e.off + u.d;
    // 剛在分岔點轉進別條路的前車：車尾還壓在分岔點上，車身完全離開之前仍要當成前車
    else if (u.prevSeg === e.seg && u.d < VLEN) dd = e.off + e.seg.len + u.d;
    if (dd > 1e-6 && dd < cd) { cd = dd; lv = u.v; lead = u; }
  }
  // 分岔點：另一條分支剛分出去的那一段，兩條軌道還靠得很近，那裡的車也要當前車
  //   （分支後面可能緊接著別的節點，所以要沿著分支跨好幾段往前找）
  for (const e of pa) {
    const node = e.seg.from; if (node.out.length < 2 || e.off > LOOK) continue;
    for (const sib of node.out) if (sib !== e.seg) {
      // 另一條分支前 clear 公尺內的車會跟自己車身重疊（開場時用車身矩形算好，network.js 的 n.clr）
      const clear = node.clr.get(e.seg.id + '>' + sib.id) || 0;
      let s = sib, off = 0;
      while (s && off < clear) {
        for (const u of vehicles) if (u !== v && u.seg === s && off + u.d < clear) {
          const dd = e.off + off + u.d; if (dd > 1e-6 && dd < cd) { cd = dd; lv = u.v; lead = null; }
        }
        off += s.len; s = s.to.def;
      }
    }
  }
  // 匯流鎖：拿到鎖的車先走；從另一條支線過來的車停在等待線（離匯流點 holdOf 公尺）等
  v.waitCause = lead ? 'obstacle' : '';
  const nm = v.nextMerge;
  if (nm) {
    const L = nm.node.lock;
    // 跟在持鎖車後面（同一條支線）的車可以一起過——除非另一條支線有車在等（拉鍊式輪流），
    // 這時還沒過等待線的車也要停下來排隊
    const sameBranch = L && L.nextMerge && L.nextMerge.node === nm.node && L.nextMerge.inSeg === nm.inSeg;
    const otherWaiting = nm.node.waitIn && [...nm.node.waitIn].some(sg => sg !== nm.inSeg);
    // 同一支線上持鎖的車排在自己後面時，自己一定要先走，不然它永遠到不了匯流點（死結）
    const mayFollow = sameBranch && (!otherWaiting || nm.dn < holdOf(nm) - 0.3 || nm.dn < L.nextMerge.dn);
    if (L && L !== v && !mayFollow) {
      const wall = nm.dn - holdOf(nm) + MIN_GAP + VLEN;             // 換算成「虛擬前車」：剛好停在等待線處
      if (wall < cd) { cd = wall; lv = 0; lead = null; v.waitCause = 'reserve'; } v.yielding = true;
    }
  }
  return { gap: cd - VLEN, leadV: lv, lead };
}
// 彎道限速：前方有彎道就提早減速
function curveLimit(v, vTop, pa) {
  const vc = Math.min(vTop, 1.6);
  if (v.seg.curveAt(v.d)) return vc;
  for (let s = 0.5; s <= 8; s += 0.5) { const [sg, d] = locAlong(v, s, pa); if (sg.curveAt(d)) return Math.min(vTop, Math.sqrt(vc * vc + 2 * A * (s - 0.3))); }
  return vTop;
}

function updateVehicle(v, dt) {
  if (v.fault || v.manual || v.estop || v.operatorPause || v.standby > simTime) { v.v = 0; v.yielding = false; v.waitCause = ''; v.waitT = 0; return; }   // 異常中、手動模式：停在原地等人處理（alarms.js、hmi.js）；剛上線：白燈待機一下
  if (v.state === 'toMaint' && v.lifter && !mtlEntryReady(v.lifter)) {
    v.v = 0; v.yielding = false; v.waitT = 0; v.waitCause = 'mtl'; return;
  }
  if (v.state === 'grip' && v.op === 'pick' && v.job && v.job.foup.foreign) { raiseTransferFault(v, { tension: true, autoFail: true }); return; }   // FOUP 上有異物：夾爪頂到
  if (pendingTransferFault && pendingTransferFault.tension) { if (v.state === 'grip' && v.op === 'pick') { raiseTransferFault(v); return; } }
  else if (pendingTransferFault && (pendingTransferFault.clawUnknown ? v.state === 'release' && v.carry : v.state === 'grip' || v.state === 'release')) { raiseTransferFault(v); return; }
  const st = v.state;
  if (st === 'idle' || st === 'toPick' || st === 'toDrop' || st === 'toMaint') {
    if (st === 'idle') {
      if (v.pushT > 0) v.pushT -= dt;
      if (v.target && v.target.seg !== v.seg && !v.route.length) v.target = null;   // 保險：錯過休息位置就重新找
      if (v.parked) {
        if (v.pushT > 0) v.parked = false;                              // 後面有車來了：往前開讓路
        else { v.v = 0; v.waitT = 0; v.yielding = false; v.waitCause = ''; return; }      // 休息中
      }
    } else v.parked = false;
    const pa = pathAhead(v, LOOK);
    v.yielding = false;
    let { gap, leadV, lead } = leaderInfo(v, pa);
    v.gapAhead = gap;                                                    // 給狀態燈用：前方有東西停車＝紫燈閃
    // 推車：前面擋路的是休息（或正要停下來休息）的空車，而且自己要開到的位置被它擋住（含目標 Port 就在它車尾前面、開不到的情況）→ 叫它往前開
    if (lead && lead.state === 'idle' && !lead.fault && (lead.parked || lead.target) && gap < PUSH_GAP && distToTarget(v) > gap - MIN_GAP - 0.05) {
      if (lead.parked) { pushCount++; lead.pushedBy = v.id; }        // 次數太多，不寫進紀錄，只統計
      lead.pushT = PUSH_TIME; lead.target = null; lead.route = [];
    }
    // 空車找地方停：在煞得住、又不會撞到前車的範圍裡，找第一個可以停的位置
    if (st === 'idle' && !v.target && !(v.pushT > 0)) {
      const brake = v.v * v.v / (2 * A) + 0.3;
      const pd = parkSpot(v.seg, v.d + brake, gap < Infinity ? v.d + gap - MIN_GAP - 0.1 : Infinity);
      if (pd !== null) { v.target = { seg: v.seg, d: pd }; v.route = []; }
    }
    const hg = handCheck(v, pa, dt);                                   // 山形上下手：分岔點前還沒換好手就停在分岔點前
    if (v.fault) return;
    if (hg < gap) { gap = hg; leadV = 0; v.waitCause = 'hand'; }
    const vTop = v.pushed ? PUSH_V : st === 'idle' ? VMAX * 0.7 : VMAX;          // 推車：人員慢慢推
    let lim = curveLimit(v, vTop, pa);
    if (gap < Infinity) { const free = gap - MIN_GAP; lim = Math.min(lim, free > 0 ? Math.sqrt(leadV * leadV + 2 * A * free) : 0); }
    const dT = distToTarget(v);
    if (dT < Infinity) lim = Math.min(lim, Math.max(0.25, Math.sqrt(2 * A * dT)));
    if (v.v < lim) v.v = Math.min(lim, v.v + A * dt); else v.v = Math.max(lim, v.v - 2.5 * A * dt);
    let move = v.v * dt;
    if (gap < Infinity) move = Math.min(move, Math.max(0, gap - 0.25));
    if (move > dT) move = dT;
    if (move < v.v * dt) v.v = move / dt;
    advance(v, move); v.odo = (v.odo || 0) + move;
    v.waitT = v.yielding && v.v < 0.05 ? (v.waitT || 0) + dt : 0;     // 在匯流點前等了多久
    if (v.target && !v.route.length && v.seg === v.target.seg && v.target.d - v.d < 0.003) {
      v.d = v.target.d; v.v = 0; v.target = null;
      if (st === 'idle') { v.parked = true; return; }                 // 到了休息位置：停車
      if (st === 'toMaint') { mtlArrive(v); return; }                  // 停到捲揚機台面上，接下來由 MTL 控制（mtl.js）
      if (st === 'toPick') { v.op = 'pick'; waitSum += simTime - v.job.created; waitN++; v.job.pickedAt = simTime;
        waitByPri[v.job.pri][0] += simTime - v.job.created; waitByPri[v.job.pri][1]++; if (benchWaits) benchWaits.push(simTime - v.job.created); }
      else v.op = 'drop';
      const port = v.op === 'pick' ? v.job.from : v.job.to;
      if (e84Port(port)) { v.state = 'e84'; v.timer = 0; v.e84Wait = 0; port.e84 = v; }   // 機台 Load Port：先做 E84 交握
      else v.state = 'guardOpen';                                       // STB 是被動的儲格，不用交握
    }
  } else {
    stepTransfer(v, dt);
  }
}

// 捲揚：梯形速度曲線（加速 → 高速 → 減速），最後一小段用低速慢慢靠上去
function hoistMove(v, target, dt) {
  const d = target - v.hoist, dist = Math.abs(d);
  let lim = dist <= CREEP_ZONE ? HS_CREEP : Math.min(HS, HS_CREEP + Math.sqrt(2 * HA * (dist - CREEP_ZONE)));
  v.hv = Math.min(lim, v.hv + HA * dt);
  const step = Math.min(dist, v.hv * dt);
  v.hoist += Math.sign(d) * step;
  if (dist - step < 1e-4) { v.hoist = target; v.hv = 0; return true; }
  return false;
}
// 側移：滑台移到目標位置
function shiftMove(v, target, dt) {
  const d = target - v.shift, step = Math.min(Math.abs(d), SHIFT_SPEED * dt);
  v.shift += Math.sign(d) * step;
  return Math.abs(target - v.shift) < 1e-4 && (v.shift = target, true);
}

// ---------- E84 交握（天車 ↔ 機台 Load Port 的訊號確認，SEMI E84）----------
const E84_TIME = 1.6, E84_END_TIME = 0.8, E84_TIMEOUT = 15;
const E84_STEPS = { drop: ['HO_AVBL ON → CS_0＋VALID', '等 L_REQ（機台：可以放）', 'TR_REQ', '確認 READY（已亮著）'], pick: ['HO_AVBL ON → CS_0＋VALID', '等 U_REQ（機台：可以取）', 'TR_REQ', '確認 READY（已亮著）'] };
function e84Text(v) {
  if (v.state === 'e84end') return (v.op === 'pick' ? '取｜' : '放｜') + 'E84：BUSY 關 → COMPT（完成）';
  const port = v.op === 'pick' ? v.job.from : v.job.to;
  if (v.op === 'drop' && lifterPortBusy(port)) return `放｜${port.name} 上還有貨，等輸送帶空出來`;
  if (!hoAvbl(port)) return `${v.op === 'pick' ? '取' : '放'}｜E84：HO_AVBL OFF（${port.owner.down ? '機台異常' : '光閘被擋'}），等待中 ${Math.ceil(E84_TIMEOUT - v.e84Wait)}s 後逾時`;
  const st = E84_STEPS[v.op], i = Math.min(st.length - 1, Math.floor(v.timer / E84_TIME * st.length));
  return `${v.op === 'pick' ? '取' : '放'}｜E84：${st[i]}`;
}
// 交握逾時：放貨改送最近的空 STB；取貨取消（交給之後重新派車）
function e84Abort(v, port) {
  port.e84 = null;
  log(`⏱ ${v.id} E84 交握逾時（${port.name} 沒回應），放棄這次${v.op === 'pick' ? '取貨' : '放貨'}`);
  const job = v.job;
  if (v.op === 'pick') {
    job.to.reserved = false; job.foup.job = null; jobs.splice(jobs.indexOf(job), 1);
    v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null;
  } else {
    // 現場：貨從儲位出來時，儲位跟這顆貨的綁定要等它成功上機才解除 → 逾時就回原儲位
    const home = job.home && job.home.homeJob === job && !job.home.foup ? job.home : null;
    const nd = home || nearest(port, ports.filter(q => q.owner.type === 'stb' && !q.foup && !q.reserved && usable(q)));
    v.op = null; v.state = 'toDrop';
    if (nd) { job.to.reserved = false; nd.reserved = true; job.to = nd; job.home = null; if (home) home.homeJob = null; log(`↪ ${job.foup.id} ${home ? '回原儲位' : '改派'} → ${nd.name}`); }
    setTarget(v, job.to);
  }
}

// 取放貨流程：防墜板收回 → (側移伸出) → 捲揚下降 → 夾爪 → 捲揚上升 → (側移縮回) → 防墜板揮出（只有取貨後有貨才揮出）
//   空車時防墜板平常就是收合的，所以取貨時「收回」那步會直接跳過
function stepTransfer(v, dt) {
  if (MAINT_STATES.includes(v.state)) return stepMaintVehicle(v, dt);   // 維修區（maintenance.js）
  const port = v.op === 'pick' ? v.job.from : v.job.to;
  // 取放到一半（BUSY 中）HO_AVBL 中斷：天車立刻停住、卡在 Port 上方（E-204）
  if (['guardOpen', 'shiftOut', 'lower', 'grip', 'release', 'raise', 'shiftIn'].includes(v.state) && e84Port(port) && !hoAvbl(port) && !v.fault) {
    e204(v, port, port.owner.down ? '機台異常' : port.curtain > simTime ? '光閘遮斷' : 'HO 訊號中斷'); return;
  }
  switch (v.state) {
    case 'e84': {
      if (v.op === 'drop' && lifterPortBusy(port)) { if (port.e84 === v) port.e84 = null; v.timer = 0; break; }   // Lifter 的 C1 上還有貨（塞車）：在上面等，不開始交握
      if (!port.e84) port.e84 = v;
      // 天車 → 機台：CS_0、VALID；機台 → 天車：L_REQ（可以放）或 U_REQ（可以取）；天車：TR_REQ；機台：READY
      if (!hoAvbl(port)) {                                            // 機台的 HO_AVBL 是 OFF（機台異常、光閘被擋）：等到逾時就放棄
        v.e84Wait += dt;
        if (v.e84Wait > E84_TIMEOUT) e84Abort(v, port);                 // 交握前就沒有 HO：不取放，放貨改送回儲位、取貨取消（現場不報警）
        break;
      }
      v.timer += dt;
      if (v.timer >= E84_TIME) { v.state = 'guardOpen'; v.timer = 0; e84Count++; }
      break;
    }
    case 'e84end':
      // 取放完成：BUSY 關 → TR_REQ 關、COMPT 開 → 機台 READY 關 → VALID、COMPT 關
      v.timer += dt;
      if (v.timer >= E84_END_TIME) { port.e84 = null; v.state = 'guardClose'; v.timer = 0; }
      break;
    case 'guardOpen':
      v.guard = Math.min(1, v.guard + dt / GUARD_TIME);
      if (v.guard >= 1) v.state = Math.abs(port.lat) > 0.05 ? 'shiftOut' : 'lower';
      break;
    case 'shiftOut':
      if (shiftMove(v, port.lat, dt)) v.state = 'lower';
      break;
    case 'lower':
      // 教學：排在下一台的光閘遮斷／HO 中斷，在下降途中的某個深度發生（有一半機會在放貨快到底、貨離機台很近時）
      if (pendingCurtain && (port.owner.type === 'machine' || port.owner.type === 'ntb') && v.hoist >= cutDepth(v, port, pendingCurtain)) { raiseCurtain(v); return; }
      if (pendingHoMid && port.owner.type === 'machine' && v.hoist >= cutDepth(v, port, pendingHoMid)) { hoMidCut(v); return; }
      if (hoistMove(v, hoistDepth(port), dt)) { v.state = v.op === 'pick' ? 'grip' : 'release'; v.timer = CLAW_TIME; }
      break;
    case 'grip':
      v.timer -= dt; v.claw = Math.min(1, 1 - v.timer / CLAW_TIME);
      if (v.timer <= 0) {
        const f = v.job.foup;
        if (port.owner.type === 'stb' && v.job.to.owner.type !== 'stb') { port.reserved = true; port.homeJob = v.job; v.job.home = port; homePorts.add(port); }   // 原儲位綁定到這顆貨上機為止
        f.localRot = f.rot - v.group.rotation.y;                 // 保持世界方向不變
        f.carrier = v;                                             // 之後每幀跟著夾爪畫（main.js）
        f.state = 'moving'; port.foup = null; v.carry = f; v.claw = 1; v.state = 'raise';
      }
      break;
    case 'release':
      v.timer -= dt; v.claw = Math.max(0, v.timer / CLAW_TIME);
      if (v.timer <= 0) {
        const f = v.carry;
        f.carrier = null; placeFoupAt(f, port);
        port.foup = f; port.reserved = false; f.port = port; f.job = null; v.carry = null; v.claw = 0;
        if (port.owner.type === 'ntb') { f.state = 'ntbOut'; delete f.outputKind; f.storageWaitingSince = null; }
        else if (port.owner.type === 'lifter') lifterReceived(port, f);       // 放到 Lifter 的 LD：等輸送段把它送進車廂（lifter_station.js）
        else if (port.owner.type === 'stb') { f.state = 'buffered'; f.timer = STB_DWELL * (0.3 + rndD() * 0.7); }
        else machineCycleStart(port, f, procTime * (0.7 + rndD() * 0.6));
        log(`${v.id} 放貨 ${f.id} → ${port.name}`);
        v.state = 'raise';
      }
      break;
    case 'raise':
      if (hoistMove(v, 0, dt)) v.state = Math.abs(v.shift) > 1e-4 ? 'shiftIn' : e84Port(port) ? 'e84end' : 'guardClose';
      break;
    case 'shiftIn':
      if (shiftMove(v, 0, dt)) v.state = 'guardClose';
      break;
    case 'guardClose': {
      // 有貨才把防墜板揮出托住 FOUP；放完貨（車上沒貨）防墜維持收合，直接結束
      const gt = v.carry ? 0 : 1;
      v.guard = gt ? Math.min(1, v.guard + dt / GUARD_TIME) : Math.max(0, v.guard - dt / GUARD_TIME);
      if (v.guard === gt) {
        if (v.op === 'pick') { v.op = null; v.state = 'toDrop'; setTarget(v, v.job.to); }
        else if (v.noComm) {                                           // 通訊中斷：完成了但回報不出去，先記在車上（comm.js）
          v.unreported = (v.unreported || 0) + 1; v.carryReport = v.carryReport || []; v.carryReport.push(v.job);
          v.job.foup.unreported = true; jobs.splice(jobs.indexOf(v.job), 1); v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null;
        } else {
          completed++; cycleSum += simTime - v.job.created; cycleByPri[v.job.pri][0] += simTime - v.job.created; cycleByPri[v.job.pri][1]++;
          jobs.splice(jobs.indexOf(v.job), 1); v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null;
        }
      }
      break;
    }
  }
}
// 沿天車前方路線找下一個匯流點（MERGE_ZONE 以內）：{ node, dn 距離, inSeg 從哪一段進去 }
// 節點之間可能很短（2 公尺），所以要跨好幾段往前找，不能只看目前這一段
function findNextMerge(v) {
  for (const e of pathAhead(v, MERGE_ZONE)) {
    const dn = e.off + e.seg.len;
    if (dn > MERGE_ZONE) break;
    if (dn >= 0 && e.seg.to.in.length > 1) return { node: e.seg.to, dn, inSeg: e.seg };
  }
  return null;
}
function stepVehicles(dt) {
  mtlTick(dt);                                                          // 維修區 MTL：台面升降、自動流程（mtl.js）
  for (const v of vehicles) v.nextMerge = v.parked ? null : findNextMerge(v);   // 休息中的車不搶匯流鎖
  // 鎖的持有者整台車通過匯流點（或改走別條路）後釋放
  for (const n of mergeNodes) if (n.lock) {
    const L = n.lock;
    if (!vehicles.includes(L) || !((L.nextMerge && L.nextMerge.node === n) || (L.seg.from === n && L.d < VLEN + 0.3))) n.lock = null;
  }
  // 每個匯流點：哪幾條支線上有車在等
  for (const n of mergeNodes) n.waitIn = null;
  for (const v of vehicles) if (v.nextMerge && v.waitT > 0) (v.nextMerge.node.waitIn || (v.nextMerge.node.waitIn = new Set())).add(v.nextMerge.inSeg);
  // 鎖沒人拿時：
  //   1. 已經煞不住、一定會開過匯流點的車先走（避免急煞）
  //   2. 否則比「路權分數」＝ 路權等級 × RANK_SEC ＋ 已經等了幾秒：急件／載貨的車先過；
  //      等最久的車分數會一直加，所以低路權的車也不會永遠插不進去（同分時給最近的車）
  //   鎖只能給「每條支線上排最前面」的車：給到後面的車，它會被前面沒鎖的車擋住，兩台互等就死結了
  const front = new Map();                                            // 匯流點|支線 → 該支線最前面的車
  for (const v of vehicles) { const nm = v.nextMerge; if (!nm) continue; const k = nm.node.id + '|' + nm.inSeg.id, f = front.get(k); if (!f || nm.dn < f.nextMerge.dn) front.set(k, v); }
  for (const n of mergeNodes) if (!n.lock) {
    let committed = null, cd = Infinity, best = null, bs = -Infinity;
    for (const v of vehicles) {
      const nm = v.nextMerge; if (!nm || nm.node !== n || front.get(n.id + '|' + nm.inSeg.id) !== v) continue;
      const brake = v.v * v.v / (2 * 2.5 * A) + 0.3;
      if (v.v > 0.1 && nm.dn - holdOf(nm) < brake && nm.dn < cd) { cd = nm.dn; committed = v; }   // 只算「還在開、煞不住」的車：已經停在等待線上的車（離線不到 0.3 m）不算，不然它每次都直接拿走鎖，另一條支線永遠輪不到
      // 只有「正在開、或停在等待線等鎖」的車才比分數；停在 Port 上取放貨、或被自己前車擋住的車拿了鎖也過不去
      const ready = ['idle', 'toPick', 'toDrop', 'toMaint'].includes(v.state) && !v.parked && ((v.waitT || 0) > 0 || v.v > 0.05);
      const sc = (ready ? 1000 : 0) + rankOf(v) * RANK_SEC + (v.waitT || 0) - nm.dn * 0.01;
      if (sc > bs) { bs = sc; best = v; }
    }
    n.lock = committed || best;
    if (n.lock && !committed) n.lockScore = bs;
  }
  // 搶鎖：路權會影響道路使用的優先順序。持鎖車還沒開到等待線、用一般減速還停得下來時，
  //   別條支線上排最前面、路權等級比它高、而且已經靠近匯流點（等待線前 8 m 內或已在等）的車，可以把鎖搶過來；
  //   被搶的車停在自己的等待線讓行。已經煞不住的車不會被搶（避免急煞），同一條支線上也不能超車。
  for (const n of mergeNodes) {
    const L = n.lock, lm = L && L.nextMerge; if (!lm || lm.node !== n) continue;
    if (lm.dn - holdOf(lm) < L.v * L.v / (2 * A) + 0.5) continue;
    let win = null, wr = rankOf(L);
    for (const v of vehicles) {
      const nm = v.nextMerge; if (!nm || nm.node !== n || nm.inSeg === lm.inSeg || front.get(n.id + '|' + nm.inSeg.id) !== v) continue;
      const ready = ['idle', 'toPick', 'toDrop', 'toMaint'].includes(v.state) && !v.parked && ((v.waitT || 0) > 0 || v.v > 0.05);
      if (ready && rankOf(v) > wr && ((v.waitT || 0) > 0 || nm.dn < holdOf(nm) + 8)) { wr = rankOf(v); win = v; }
    }
    if (win) {
      n.lock = win; n.lockScore = Infinity; preemptCount++;
      if (L.yieldTo !== win.id + '@' + n.id) { L.yieldTo = win.id + '@' + n.id; log(`🚦 ${win.id}（${RANK_NAME[rankOf(win)]}）路權比較高，${L.id}（${RANK_NAME[rankOf(L)]}）在匯流點前讓行`); }
    }
  }
  for (const v of vehicles) updateVehicle(v, dt);
}
function stepPorts(dt) {
  for (const p of ports) {
    const f = p.foup; if (!f) continue;
    if (p.owner.down) continue;                                        // 機台當機：加工暫停
    if (p.owner.type === 'machine' && ['docking','processing','undocking'].includes(f.state)) { stepMachinePort(p, dt); continue; }
    if (f.state === 'processing' || f.state === 'buffered') { f.timer -= dt; if (f.timer <= 0) { if (f.state === 'processing') { delete f.outputKind; f.storageWaitingSince = null; } f.state = 'ready'; } }
  }
}
const pick = a => a[Math.floor(rndD() * a.length)];
// 從 Port a 沿軌道開到 Port b 的距離（單向軌道，可能要繞一圈）
function routeDist(a, b) {
  if (a.seg === b.seg && b.d >= a.d) return b.d - a.d;
  return (a.seg.len - a.d) + DIST[a.seg.to.id][b.seg.from.id] + b.d;
}
const nearest = (from, list) => { const r = list.reduce((best, q) => { const d = routeDist(from, q); return d < Infinity && (!best || d < best.d) ? { q, d } : best; }, null); return r && r.q; };
// Port 現在能不能用：機台沒當機、所在軌道沒封鎖
const usable = q => !q.owner.down && !q.seg.blocked && q.lpMode !== 'manual';   // Load Port 切 Manual：不派車過去
const MAX_NEW_JOBS = 40;   // 每一輪最多產生幾筆新任務（地圖大時避免一次算太多）
const NEXT_TOOL_POOL = 12; // 機台下貨送下一台機台時，從最近的幾台空機台裡挑
const NEXT_TOOL_WAIT = 30; // 做完要送下一台機台、但全廠沒有空機台：等這麼多秒還是沒有，就先送儲格暫放、把 Load Port 讓出來
//   （不讓的話，機台 Port 會被「做完、等下一台」的 FOUP 佔滿 → 沒有空機台 → 大家互等，FOUP 一直放在機台上沒人來夾）
const CROSS_ZONE = 0.25;   // 機台下貨送到「任何地方」的機台的機率（多半會跨區塊）
// 原儲位綁定：搬運結束（上機、清貨、取消）就解除
const homePorts = new Set();
function releaseHomes() { for (const p of homePorts) if (!p.homeJob || !jobs.includes(p.homeJob)) { if (p.homeJob && !p.foup) p.reserved = false; p.homeJob = null; homePorts.delete(p); } }
function dispatch() {
  releaseHomes();
  stepMaintQueue();                                          // 維修區空出來就叫下一台排隊的車過去
  // 這一輪的空位清單只算一次；被選走的就從清單拿掉
  const freeMachines = [], freeStbs = [];
  for (const q of ports) if (q.owner.type !== 'ntb' && q.owner.type !== 'lifter' && !q.foup && !q.reserved && usable(q)) (q.owner.type === 'machine' ? freeMachines : freeStbs).push(q);
  const take = (list, q) => { list.splice(list.indexOf(q), 1); return q; };
  // 1. 產生搬運任務
  let created = 0;
  // 特急／急件先挑目的地（空機台、空儲位很少時，才不會被一般 Lot 搶光）
  const jobOrder = ports.filter(p => p.foup && p.foup.pri > 0).sort((a, b) => b.foup.pri - a.foup.pri).concat(ports.filter(p => !(p.foup && p.foup.pri > 0)));
  for (const p of jobOrder) {

    const f = p.foup;
    if (!f || f.state !== 'ready' || f.job || f.unreported || !usable(p)) continue;   // 還沒回報放好的 FOUP，MCS 不知道它在這
    let dest = null;
    if (f.empty && p.owner.type === 'stb') continue; // 空盒留在儲格，等人員下 NTB 出庫指令
    if (p.owner.type === 'ntb' && p.ntbDirection !== 'in') continue;
    if (p.owner.type === 'lifter' && p.lifterDir !== 'in') continue;   // Lifter 送出口（LD1）的貨由輸送段接走，不派車
    if (p.owner.type === 'ntb') { const q = nearest(p, freeStbs); if (q) dest = q; }
    else if (p.owner.type === 'lifter') { const q = nearest(p, freeMachines) || nearest(p, freeStbs); if (q) dest = q; }   // 上層送下來的貨：最近的空機台，沒有就先進儲格
    else if (p.owner.type === 'stb') { const q = nearest(p, freeMachines); if (q) dest = q; }  // STB → 最近的空機台
    else {
      // 每次加工結束只決定一次流向；指定回 STB 的貨滿位時不可改送機台。
      const c = freeMachines.filter(q => q.owner !== p.owner);
      if (!f.outputKind) f.outputKind = rndD() < 0.6 ? 'machine' : 'stb';
      const toMachine = f.outputKind === 'machine';
      // 下一台機台：從沿軌道最近的 NEXT_TOOL_POOL 台空機台裡隨機挑（全廠隨機的話，車會一直繞大半圈，主幹線塞爆）
      //   另外 CROSS_ZONE 的機率送到其他區塊的機台（會走區塊之間的連接線）
      const reach = c.filter(q => routeDist(p, q) < Infinity);           // 軌道封鎖時有些機台到不了
      if (toMachine && reach.length) dest = (rndD() < CROSS_ZONE ? pick(reach)
        : pick(reach.map(q => [routeDist(p, q), q]).sort((a, b) => a[0] - b[0]).slice(0, NEXT_TOOL_POOL).map(x => x[1])));
      else if (!toMachine) { const q = nearest(p, freeStbs); if (q) dest = q; }
      else {                                                            // 下一台機台都沒空：等一下，還是沒有就先送儲格暫放（之後從儲格再送機台）
        if (f.toolWaitSince == null) f.toolWaitSince = simTime;
        if (simTime - f.toolWaitSince >= NEXT_TOOL_WAIT) { const q = nearest(p, freeStbs); if (q) { dest = q; f.toStbBecauseFull = true; } }
      }
    }
    if (p.owner.type === 'machine' && f.outputKind === 'stb' && !dest) {
      if (f.storageWaitingSince == null) f.storageWaitingSince = simTime;
      // 有空位但不可達／不可用時明確區分，避免把封軌也當成滿位。
      const empty = ports.filter(q => q.owner.type === 'stb' && !q.foup && !q.reserved);
      f.storageWaitReason = empty.length ? '空位不可達／不可用' : '儲位已滿或已預約';
    }
    if (dest && created < MAX_NEW_JOBS) {
      if (f.storageWaitingSince != null) {
        const waited = simTime - f.storageWaitingSince;
        storageWaitSum += waited; storageWaitCount++;
        log(`📦 ${f.id} 等儲位 ${Math.round(waited)} 秒，已預約 ${dest.name}`);
        f.storageWaitingSince = null; f.storageWaitReason = null;
      }
      take(dest.owner.type === 'stb' ? freeStbs : freeMachines, dest);
      dest.reserved = true; created++;
      if (f.toStbBecauseFull) { bufferedNoTool++; log(`📦 ${f.id} 下一台機台都沒空（等了 ${Math.round(simTime - f.toolWaitSince)} 秒），先送 ${dest.name} 暫放，讓出 ${p.name}`); }
      f.toolWaitSince = null; f.toStbBecauseFull = false;
      const job = { id: ++jobSeq, from: p, to: dest, foup: f, created: simTime, vehicle: null, pri: f.pri || 0 };
      f.job = job; jobs.push(job);
    }
  }
  // 2. 派車：每筆任務派給沿軌道最近的閒置天車（先建立的任務先派）
  const idle = vehicles.filter(vehicleDispatchReady);
  const order = jobs.filter(j => !j.vehicle).sort((a, b) => b.pri - a.pri || a.created - b.created);   // 特急 → 急件 → 一般，同級先來先派
  if (DISPATCH_MODE === 'auto') return autoAssign(idle, order);
  for (const job of order) {
    if (!idle.length) break;
    let best = null, bd = Infinity;
    for (const v of idle) {                                    // 沿軌道網路的最短路線距離
      const d = planRoute(v, job.from.seg, job.from.d).dist;
      if (d < bd) { bd = d; best = v; }
    }
    if (!best) continue;                                       // 軌道封鎖，沒有車到得了
    idle.splice(idle.indexOf(best), 1);
    job.vehicle = best; best.job = job; best.state = 'toPick'; setTarget(best, job.from);
    log(`${best.id} 派車 ${job.pri ? '【' + PRI_NAME[job.pri] + '】' : ''}${job.foup.id}：${job.from.name} → ${job.to.name}`);
  }
}

// ---------- 天車自主接任務（競標）----------
//   MCS 只把任務公告出去，不指定車；閒置的天車自己看「附近」的任務、自己算路線距離出價，
//   出價最好（最近、優先級高）的車得標。太遠的任務沒人搶時，等越久公告範圍越大，最後一定有車接。
let DISPATCH_MODE = 'central';
const AUTO_RANGE = 45;        // 天車只看沿軌道這麼近的任務（公尺）
const AUTO_GROW = 1.5;        // 任務每多等 1 秒，公告範圍多 1.5 公尺
let autoStat = { claims: 0, bids: 0, contested: 0 };
function autoAssign(idle, order) {
  const bids = [];
  for (const job of order) {
    const range = AUTO_RANGE + (simTime - job.created) * AUTO_GROW;
    for (const v of idle) {
      const d = planRoute(v, job.from.seg, job.from.d).dist;
      if (d <= range) bids.push({ v, job, d, score: d - job.pri * 40 });   // 急件／特急出價加分
    }
  }
  bids.sort((a, b) => a.score - b.score);
  const takenV = new Set(), takenJ = new Set(), nBid = new Map();
  for (const b of bids) nBid.set(b.job, (nBid.get(b.job) || 0) + 1);
  for (const b of bids) {
    if (takenV.has(b.v) || takenJ.has(b.job)) continue;
    takenV.add(b.v); takenJ.add(b.job);
    const job = b.job, v = b.v, k = nBid.get(job);
    job.vehicle = v; v.job = job; v.state = 'toPick'; setTarget(v, job.from);
    autoStat.claims++; autoStat.bids += k; if (k > 1) autoStat.contested++;
    log(`🤝 ${v.id} 自主接任務 ${job.pri ? '【' + PRI_NAME[job.pri] + '】' : ''}${job.foup.id}（${k} 台出價，距離 ${Math.round(b.d)} m 最近）`);
  }
}

// ---------- 插特急（教學用）：挑一個還沒派車的 Lot 改成特急 ----------
function insertHotLot() {
  const cand = ports.filter(p => p.foup && usable(p) && !p.foup.empty && p.foup.pri < 2 && (!p.foup.job || !p.foup.job.vehicle) && ['ready', 'processing', 'buffered'].includes(p.foup.state));
  if (!cand.length) { log('目前找不到可以插特急的 Lot'); return null; }
  // 挑「現在就走得動」的：已有任務只差派車 → 等搬運而且目的地有空位 → 快加工完的
  //   （儲位、機台都很滿時，隨便挑一個可能等很久都沒有目的地）
  const freeM = ports.some(q => q.owner.type === 'machine' && !q.foup && !q.reserved && usable(q));
  const freeS = ports.some(q => q.owner.type === 'stb' && !q.foup && !q.reserved && usable(q));
  const canGo = p => p.owner.type === 'stb' ? freeM : (p.owner.type === 'ntb' || p.owner.type === 'lifter') ? freeS : (p.foup.outputKind === 'machine' ? freeM : p.foup.outputKind === 'stb' ? freeS : freeM || freeS);
  const proc = cand.filter(p => p.owner.type === 'machine' && p.foup.state === 'processing').sort((a, b) => a.foup.timer - b.foup.timer);
  const pickP = cand.find(p => p.foup.job && !p.foup.job.vehicle) || cand.find(p => p.foup.state === 'ready' && canGo(p))
    || proc.find(canGo) || cand.find(p => p.foup.state === 'ready') || proc[0] || cand[0];
  const f = pickP.foup;
  f.pri = 2; setFoupTag(f); if (f.job) f.job.pri = 2;
  if (f.state !== 'ready') f.timer = Math.min(f.timer, 5);
  log(`🔥 插特急：${f.id}（在 ${f.port.name}），派車時排第一、匯流點路權最大`);
  return f;
}

;

// ===== alarms.js =====
// alarms.js — 異常事件（教學用）：天車故障停車、取放貨異常
//
// 每個異常都有：警報代碼、發生了什麼、會造成什麼影響、現場一般怎麼處理（給新人看的說明），
// 以及「復歸」按鈕。可以手動觸發，也可以開「隨機自動發生」。
// 說明內容是一般 AMHS 的通用做法，各廠實際 SOP 以公司規定為準。

const alarms = [];
let alarmSeq = 0, autoAlarm = false, autoAlarmT = 120, pendingTransferFault = false;

// ---------- 教學說明 ----------
const ALARM_INFO = {
  vehicle: [
    { code: 'E-101', title: '天車走行馬達過載',
      what: '天車的走行馬達電流超過上限，控制器為了保護馬達自動停車。',
      impact: '軌道是單線的，後面的天車沒辦法超車，只能在後面排隊。塞車會一路往上游擴散，可能把匯流點堵住，連 Bay 裡的車都出不來。這台車手上的搬運任務也會延遲。',
      steps: ['在監控畫面（MCS）確認警報代碼與天車位置，通知值班的 AMHS 工程師／維修人員', '必要時把這一段軌道設為封鎖，讓其他天車改道', '維修人員到現場：警報清除（天車切手動），檢查馬達、輪子', '走行「伺服 On」', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '歸原點，原點成功後切上線', '解除封鎖，觀察後面排隊的車是否消化'] },
    { code: 'E-102', title: '定位條碼讀取失敗',
      what: '天車讀不到軌道上的定位條碼（位置標記），不確定自己的位置，為了安全停車。',
      impact: '跟所有「天車停在軌道上」的異常一樣：後面的車全部排隊，塞車往上游擴散。',
      steps: ['確認警報位置與天車編號', '檢查該處軌道的條碼標籤（髒污、刮傷、脫落）和天車的讀碼器鏡頭，清潔或更換', '警報清除（天車切手動）', '走行「前進」寸動，讓讀碼器重新讀到條碼', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '歸原點，原點成功後切上線'] },
    { code: 'E-103', title: '前方障礙物感測持續觸發',
      what: '車頭的障礙物感測器一直偵測到前方有東西（可能是掉落物、維修人員，或感測器髒污誤判），天車停下等待。',
      impact: '天車停在原地，後面的車排隊。如果真的有人或東西在軌道附近，這是保護安全的正確反應。',
      steps: ['先確認前方軌道有沒有人員、工具或掉落物；誤判的話清潔感測器鏡面', '確認安全後才警報清除（天車切手動）', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '歸原點，原點成功後切上線', '同一位置常常發生的話，要回報檢查感測器或軌道周邊'] },
    // 走到一半（還沒到機台）就停下來的異常：車上有貨的話，貨留在車上，有貨賦歸後繼續送
    { code: 'E-106', title: '走行輪異常',
      what: '走行輪的轉速／扭力回饋不正常（輪子磨損、打滑，或卡到軌道上的異物），天車為了安全停車。',
      impact: '天車停在軌道上，後面的車全部排隊、塞車往上游擴散；車上的貨也送不出去。',
      steps: ['警報清除（天車切手動）', '檢查走行輪：磨損、異物卡住、軌道面有沒有油污或掉落物', '確認輪子可以轉動後，寸動確認走得動', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '歸原點，原點成功後切上線（有貨賦歸的話切上線後繼續送）'] },
    { code: 'E-107', title: '開蓋檢知觸發',
      what: '天車外殼或維修蓋的開蓋感測器觸發（蓋子沒蓋好、鎖扣鬆脫，或被碰開），天車停車。',
      impact: '天車停在軌道上，後面的車排隊。蓋子沒蓋好時內部機構外露，不能繼續跑。',
      steps: ['警報清除（天車切手動）', '確認外殼／維修蓋蓋好、鎖扣扣好，開蓋檢知燈熄滅', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '歸原點，原點成功後切上線'] },
    { code: 'E-108', title: '碰撞感測器觸發',
      what: '天車前後的碰撞感測器（保險桿）被壓到：可能碰到前車、軌道上的東西，或感測器本身鬆脫誤動作。天車立刻停車。',
      impact: '天車停在軌道上，後面的車排隊。如果真的撞到東西，要先確認天車和貨有沒有受損。',
      steps: ['警報清除（天車切手動）', '檢查碰撞感測器（保險桿）有沒有被撞到、變形，讓它復位；確認前方沒有東西', '車上有貨一定要清貨（無貨賦歸，貨交製造部確認），夾爪切到開極限', '歸原點，原點成功後切上線'] },
    { code: 'E-109', title: '天車無法賦歸（斷線／伺服無法切換）',
      what: '天車跟系統斷線，或伺服沒辦法切 On／Off，操作介面上的按鈕都沒有反應，沒辦法照一般步驟賦歸。',
      impact: '天車停在原地（可能在軌道上，也可能在 Port 上方），後面的車排隊。',
      steps: ['天車斷電重啟（等控制器重新開機、連線）', '警報清除（天車切手動）', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '捲揚、側移回原點', '歸原點，原點成功後切上線'] },
  ],
  transfer: [
    { code: 'E-201', title: '夾爪夾取失敗',
      what: '夾爪降到 FOUP 上方後，感測器沒有確認夾到 FOUP 頂部的 flange（可能 FOUP 放歪、flange 變形或有異物）。天車停在原地，吊帶還放著。',
      impact: '天車停在這個 Port 上方不能走，後面的天車都過不去；這個 Port 也暫時不能上下貨。',
      steps: ['確認警報的天車與 Port 位置；不要直接用手拉 FOUP 或吊帶', '警報清除（天車切手動）', '檢查 FOUP 擺放位置、flange 有沒有變形，必要時把 FOUP 放正', '選賦歸方式：有貨賦歸（夾起來帶走，夾爪閉極限）或無貨賦歸（不夾貨，夾爪開極限）', '捲揚、側移回原點', '歸原點，原點成功後切上線（天車重新執行取貨）'] },
    { code: 'E-202', title: '放貨在席感測／E84 交握異常',
      what: '放下 FOUP 後，Load Port 的在席感測沒有回報「放好了」，或是天車和機台之間的 E84 交握逾時。E84 是天車和 Load Port 互相確認「可以放／放好了」的訊號交握標準（SEMI E84）。',
      impact: '天車停在 Port 上方等確認，後面的車排隊；FOUP 狀態不確定，不能直接開始加工。',
      steps: ['確認 FOUP 是否正確坐在定位銷上，檢查 Load Port 的在席感測器、E84 訊號或光通訊器', '警報清除（天車切手動）', '選賦歸方式：清貨放到機台上或推車（無貨賦歸），或貨留在夾爪上（有貨賦歸），夾爪切到對應極限', '捲揚、側移回原點', '歸原點，原點成功後切上線'] },
    { code: 'E-203', title: '捲揚吊帶異常',
      what: '升降時吊帶張力或長度異常（打滑、纏繞），天車停止升降。',
      impact: '天車停在 Port 上方、吊帶放在半空中，後面的車排隊。',
      steps: ['不可以強行升降；通知維修人員檢查吊帶與捲揚鼓，有損傷要更換', '警報清除（天車切手動）', '捲揚「伺服 On」', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '捲揚、側移回原點（順便確認升降正常）', '歸原點，原點成功後切上線'] },
  ],
  // 機台／Load Port 當機是設備工程師的事，不屬於 CIM 的範圍，所以不做成異常
  // 無線 AP／閘道器斷線是 IT 網路的事，也不屬於 CIM 的範圍，不做成異常
  // 軌道區段封鎖、派車系統當機也不做成異常
};
const ALARM_TYPE_NAME = { vehicle: '天車故障停車', transfer: '取放貨異常' };
// ---------- 換手失敗（山形上下手）----------
const E105_INFO = { code: 'E-105', title: '換手失敗（山形上下手）',
  what: '天車在分岔點前要切換導引輪（轉彎切下手、直行切上手），但換手動作沒有完成（機構卡住、感測器沒偵測到到位）。',
  impact: '天車停在分岔點前，後面的車排隊。前、後走行輪在彎道內時不能換手、不能歸原點、也不能切上線。',
  steps: ['確認天車不在彎道內（操作介面會顯示前車／後車有沒有入彎）', '警報清除（天車切手動）', '手動切換到需要的手（上手／下手）', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '歸原點，原點成功後切上線'] };
function raiseHandFail(v, need, opts) {
  if (!v) { pendingHandFail = true; log('下一台要在分岔點換手的天車，換手會失敗'); return null; }
  handInit(v);
  const side = rndA() < 0.5 ? 'f' : 'r';                              // 其中一手沒切到位：另一手已經換好
  if (side === 'f') v.hr = need; else v.hf = need; v.hand = v.hf === v.hr ? v.hf : 'mixed';
  const a = raiseAlarm('vehicle', E105_INFO, v, `天車 ${v.id}（${v.seg.name}，要切${handName(need)}，${side === 'f' ? '前手' : '後手'}沒切到位）`, opts);
  a.handSide = side; v.fault = a; v.v = 0; v.handSw = null; v.handNeed = need; return a;
}
const E205_INFO = { code: 'E-205', title: '夾爪狀態不明（開、閉極限都沒亮）',
  what: '放貨時夾爪動作到一半停住，開極限、閉極限兩個感測器都沒亮，天車不知道夾爪現在是開還是閉，FOUP 有沒有夾牢也不確定。',
  impact: '天車停在 Port 上方，吊帶放著，後面的車排隊。夾爪狀態不明時貨不能留在車上，一定要清貨。',
  steps: ['警報清除（天車切手動）', '人員扶住 FOUP，把貨清到推車或機台上', '夾爪切到開極限', '捲揚、側移回原點', '歸原點，原點成功後切上線'] };
// 教學觸發：下一台「放貨」的天車夾爪狀態不明／下一台故障的車無法復歸
//   「貨離機台很近時停住」不是一種異常，是光閘遮斷、HO 中斷發生在放貨快到底時的情況（見 cutDepth）
function raiseClawUnknown() { pendingTransferFault = { clawUnknown: true, autoFail: true }; log('下一台放貨的天車，夾爪會停在半途（狀態不明）'); return null; }
function raiseNoRecover() { return raiseVehicleFault(null, { noRecover: true, autoFail: true }); }
// ---------- 光閘遮斷／機台異常：E84 的 HO_AVBL 掉下來，取放貨中斷 ----------
// ---------- 現場常見的三種取放貨失敗 ----------
// 1) HO_AVBL 中斷：交握前就沒有 HO → 天車等到逾時，不取放、直接把貨送回儲位（不報警）；
//    取放到一半 HO 才中斷 → 天車卡在 Port 上方，報 E-204
// 2) 夾貨時捲揚皮帶張力異常：夾爪夾歪，或 FOUP 上放了東西（手機、原子筆）頂到夾爪
const E206_INFO = { code: 'E-206', title: '捲揚皮帶張力異常（夾爪夾歪／FOUP 上有異物）',
  what: '天車下降夾貨時，夾爪沒有對正 FOUP 頂部的 flange（夾歪），或是 FOUP 上面放了東西（產線人員順手放的手機、原子筆等），夾爪頂到、捲揚皮帶張力突然變大，天車立刻停止捲揚。',
  impact: '天車停在 Port 上方、吊帶放在半空中，夾爪可能卡在 FOUP 上；後面的車排隊。異物沒拿掉之前，重試一樣會失敗。',
  steps: ['警報清除（天車切手動）', '到 Port 旁檢查 FOUP 上方：拿掉異物（手機、筆等），確認 FOUP 擺正', '選有／無貨賦歸，夾爪切到對應極限（無貨開極限、有貨閉極限）', '捲揚、側移回原點', '歸原點，原點成功後切上線（天車重新取貨）'] };
// 教學觸發
function raiseHoDrop() {                                              // 交握前：下一台要到機台 Load Port 取放貨的天車，那個 Port 的 HO_AVBL 斷 40 秒
  const cand = vehicles.filter(v => !v.fault && !v.manual && v.job && (v.state === 'toPick' || v.state === 'toDrop')).map(v => [v, v.state === 'toPick' ? v.job.from : v.job.to]).filter(([, p]) => p.owner.type === 'machine' && hoAvbl(p));
  const [v, p] = cand.sort((a, b) => a[0].route.length - b[0].route.length)[0] || [];
  if (!p) { log('目前沒有天車正要去機台取放貨，等一下再試'); return null; }
  p.hoOff = simTime + 40;
  log(`⚡ ${p.name} 的 HO_AVBL 訊號中斷（約 40 秒）：${v.id} 到站後等不到 HO_AVBL，逾時就不取放、把貨送回儲位`);
  return null;
}
const FOREIGN = { phone: ['手機', () => { const g = new THREE.Group(); const b = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.009, 0.155), new THREE.MeshStandardMaterial({ color: 0x111827, roughness: .3 }));
    const sc = new THREE.Mesh(new THREE.BoxGeometry(0.066, 0.002, 0.14), new THREE.MeshStandardMaterial({ color: 0x1e3a8a, emissive: 0x1e40af, emissiveIntensity: .5 })); sc.position.y = 0.0055; g.add(b, sc); return g; }],
  pen: ['原子筆', () => { const g = new THREE.Group(); const m = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.145, 10), new THREE.MeshStandardMaterial({ color: 0x2563eb }));
    const c = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 10), new THREE.MeshStandardMaterial({ color: 0xf8fafc })); c.position.y = 0.06; g.add(m, c); g.rotation.z = Math.PI / 2; g.rotation.y = 0.5; return g; }] };
function raiseForeignObject(kind) {                                   // 產線人員把手機／筆放在等著被取走的 FOUP 上
  const ps = ports.filter(p => p.owner.type === 'machine' && p.foup && !p.foup.empty && !p.foup.foreign);
  // 先挑天車已經在路上要來取的，再挑做完在等取的，最後挑最快做完的
  const busy = q => ['docking', 'processing', 'undocking'].includes(q.foup.state);   // 對接、加工、退出中的 FOUP 在機台裡，人員放不了東西
  const p = ps.find(q => q.foup.job && q.foup.job.vehicle) || ps.find(q => q.foup.state === 'ready')
    || ps.filter(busy).sort((x, y) => x.foup.timer - y.foup.timer)[0];
  if (!p) { log('目前沒有在機台 Port 上等著被取走的 FOUP'); return null; }
  kind = kind || (rndA() < 0.5 ? 'phone' : 'pen');
  const [name, make] = FOREIGN[kind], f = p.foup, m = make();
  const r = portRot(p), ox = -0.12, oz = 0.1;
  m.position.set(p.x + ox * Math.cos(r) + oz * Math.sin(r), p.top + 0.66, p.z - ox * Math.sin(r) + oz * Math.cos(r)); m.rotation.y += r;
  if (!BENCH) scene.add(m);
  f.foreign = { kind, name, mesh: m };
  log(`📱 產線人員把${name}放在 ${p.name} 的 ${f.id} 上面，下一台來取貨的天車夾爪會頂到`);
  return null;
}
function removeForeign(f) { if (f && f.foreign) { if (f.foreign.mesh && f.foreign.mesh.parent) f.foreign.mesh.parent.remove(f.foreign.mesh); f.foreign = null; } }
function raiseCantRecover() { const v = pickA(vehicles.filter(x => !x.fault && !x.manual && (MOVING.includes(x.state) || TRANSFERRING.includes(x.state))));
  if (!v) return null; const a = raiseAlarm('vehicle', ALARM_INFO.vehicle.find(i => i.code === 'E-109'), v, `天車 ${v.id}（${v.seg.name}）`); v.fault = a; v.v = 0; return a; }
function raiseGripTilt() { pendingTransferFault = { tension: true, autoFail: true }; log('下一台夾貨的天車，夾爪會夾歪（捲揚皮帶張力異常）'); return null; }
function raiseHoMid() {                                               // 取放中：正在機台 Load Port 下降／夾放的天車，HO_AVBL 突然中斷 20 秒 → E-204 卡在那邊
  const v = pickA(vehicles.filter(x => !x.fault && ['lower', 'grip', 'release'].includes(x.state) && transferPort(x) && transferPort(x).owner.type === 'machine'));
  if (!v) { pendingHoMid = cutPlan(); log('下一台在機台 Load Port 開始下降的天車，HO_AVBL 會在取放中途中斷'); return null; }
  return hoMidCut(v);
}
let pendingHoMid = false;
// 光閘遮斷／HO 中斷「排在下一台」時，在下降途中哪裡發生：一半機會在放貨快到底時（貨離機台很近），其他在半途隨機位置
const cutPlan = () => ({ near: rndA() < 0.5, frac: 0.2 + rndA() * 0.6 });
function cutDepth(v, port, plan) {
  const full = hoistDepth(port);
  return plan.near && v.carry ? full - 0.04 : full * plan.frac;
}
const nearPortNow = (v, port) => !!v.carry && !!port && hoistDepth(port) - v.hoist < 0.08 && v.hoist > 0.3;
function hoMidCut(v) { pendingHoMid = false; const p = transferPort(v); p.hoOff = simTime + 20; log(`⚡ ${p.name} 取放到一半 HO_AVBL 訊號中斷`); return e204(v, p, 'HO 訊號中斷'); }
const E204_INFO = { code: 'E-204', title: '取放貨中斷：HO_AVBL OFF（光閘遮斷／機台異常）',
  what: '天車在機台 Load Port 取放貨時，機台送來的 E84 訊號 HO_AVBL（可以交握）突然變 OFF。常見原因：Load Port 前面的光閘被擋到（人員、手推車、工具伸進去），或是機台本身異常。',
  impact: '天車立刻停止捲揚動作，吊帶和夾爪停在半空中，這次取放貨失敗；後面的車在 Bay 裡排隊。機台端也會跳警報。如果剛好是放貨快到底時停住，貨會離機台很近：可以手動捲揚下降把貨放到機台上（無貨賦歸），現場確認後也可以有貨賦歸。',
  steps: ['確認原因：光閘區域有沒有人員、物品擋住，或是機台故障', '機台／Load Port 故障是設備問題：通知設備工程師到現場，Load Port 由設備工程師賦歸', 'CIM 不用等 HO 恢復，直接賦歸天車：警報清除 → 選有／無貨賦歸 → 捲揚、側移回原點 → 歸原點 → 切上線', '切上線後天車重新做 E84 交握；HO 還沒恢復就逾時，貨回原儲位'] };
let pendingCurtain = false;
const transferPort = v => v.job ? (v.op === 'pick' ? v.job.from : v.job.to) : null;
const hoAvbl = p => e84Port(p) &&!p.owner.down && p.lpMode !== 'manual' && !(p.curtain > simTime) && !(p.hoOff > simTime) && (p.owner.type !== 'machine' || ((p.dock || 0) <= .001 && !(p.foup && p.foup.doorOpen > .001))) && (p.owner.type !== 'ntb' || p.gate <= 0.001);   // 機台給的 HO_AVBL
// 光閘遮斷：stepTransfer 在天車開始下降時呼叫（pendingCurtain），或手動觸發時直接找正在取放的車
function raiseCurtain(v, opts = {}) {
  if (!v) {
    v = pickA(vehicles.filter(x => !x.fault && ['lower', 'grip', 'release'].includes(x.state) && transferPort(x) && transferPort(x).owner.type === 'machine'));
    if (!v) { pendingCurtain = cutPlan(); log('下一台在機台 Load Port 開始下降的天車，光閘會被擋到'); return null; }
  }
  pendingCurtain = false;
  const port = transferPort(v);
  port.curtain = simTime + (opts.block || 5);                     // 光閘被擋 5 秒
  curtainFx(port, true);
  log(`🚧 ${port.name} 光閘被遮斷 → E84 HO_AVBL OFF`);
  return e204(v, port, '光閘遮斷', opts);
}
function e204(v, port, why, opts = {}) {
  const near = nearPortNow(v, port);
  const a = raiseAlarm('transfer', E204_INFO, v, `天車 ${v.id} @ ${port.name}（${why}${near ? '，停住時貨離機台很近' : ''}）`, opts);
  if (near) a.nearPort = true;
  v.fault = a; a.port = port; return a;
}
// 光閘的紅色光束（被擋到時閃）
const curtainBeams = new Map();
function curtainFx(port, on) {
  if (on && !curtainBeams.has(port)) {
    const g = groupAt(port.seg, port.d), m = mat(0xff2020, { emissive: 0xff2020, emissiveIntensity: 2 });
    if (port.owner.type === 'ntb') g.scale.set(NTB_SCALE, NTB_SCALE_Y, NTB_SCALE);   // NTB 外觀放大了，光束位置跟著放大
    for (let k = 0; k < 6; k++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.012, 0.012), m); b.position.set(0, 1.12 + k * 0.13, LC_Z); g.add(b); }
    curtainBeams.set(port, { g, m });
  }
  if (!on && curtainBeams.has(port)) { scene.remove(curtainBeams.get(port).g); curtainBeams.delete(port); }
}
function curtainTick(t) {
  for (const [p, fx] of curtainBeams) {
    if (!(p.curtain > simTime)) { curtainFx(p, false); continue; }
    fx.m.emissiveIntensity = Math.sin(t * 12) > 0 ? 2.2 : 0.2;
  }
}
// ---------- 標記 ----------
function alarmMarker(text) {
  const sp = makeLabel(text, { bg: 'rgba(185,28,28,.95)', fg: '#fff', scale: 1.3, w: 300 });
  sp.renderOrder = 10; sp.material.depthTest = false; scene.add(sp); return sp;
}
// ---------- 發生異常 ----------
const pickInfo = type => pickA(ALARM_INFO[type]);
function raiseAlarm(type, info, target, label, opts = {}) {
  if ((type === 'vehicle' || type === 'transfer') && target) target.homeFoup = '';   // 每次異常都要重新選有／無 FOUP 才能歸原點
  const a = { id: ++alarmSeq, type, info, target, label, start: simTime, rerouted: 0, canceled: 0, auto: !!opts.auto,
    autoClearAt: opts.auto ? simTime + 150 + rndA() * 150 : null };
  // 天車的異常先「自動復歸」：天車自己重試幾秒，成功就繼續跑；失敗才需要人到現場用操作介面復歸
  if ((type === 'vehicle' || type === 'transfer') && AUTO_REC_P[info.code] === 0) { a.noAutoRec = true; a.autoRecFailed = true; }   // 機台訊號、碰撞、貨物安全相關：不會自動復歸
  else if ((type === 'vehicle' || type === 'transfer') && AUTO_REC_P[info.code] !== undefined) {
    a.autoRec = { t: AUTO_REC_TIME, ok: opts.autoFail ? false : opts.autoOk ? true : rndA() < AUTO_REC_P[info.code] };
    if (opts.noRecover || (!opts.autoFail && !a.autoRec.ok && type === 'vehicle' && rndA() < 0.12)) a.noRecover = true;   // 少數情況：連人工都復歸不了，要推車
  }
  a.marker = alarmMarker(`⚠ ${info.code}`);
  alarms.push(a);
  log(`⚠ ${info.code} ${info.title}：${label}`);
  hmiOnAlarm(a);
  return a;
}
const MOVING = ['idle', 'toPick', 'toDrop'];
function raiseVehicleFault(v, opts) {
  v = v || pickA(vehicles.filter(x => !x.fault && MOVING.includes(x.state) && x.v > 0.3));
  if (!v) return null;
  const a = raiseAlarm('vehicle', pickInfo('vehicle'), v, `天車 ${v.id}（${v.seg.name}）`, opts);
  v.fault = a; return a;
}
// 取放貨異常：找一台正在夾取／放貨的車；沒有的話，下一台開始夾取／放貨的車就會發生
function raiseTransferFault(v, opts) {
  if (!v) {
    v = pickA(vehicles.filter(x => !x.fault && (x.state === 'grip' || x.state === 'release' || x.state === 'lower')));
    if (!v) { pendingTransferFault = opts || true; log('下一台開始夾取／放貨的天車會發生取放貨異常'); return null; }
  }
  if (pendingTransferFault && pendingTransferFault !== true) opts = pendingTransferFault;
  pendingTransferFault = false;
  const port = v.job ? (v.op === 'pick' ? v.job.from : v.job.to) : null;
  opts = opts || {};
  const info = opts.tension ? E206_INFO : opts.clawUnknown ? E205_INFO : pickInfo('transfer');
  const a = raiseAlarm('transfer', info, v, `天車 ${v.id} @ ${port ? port.name : v.seg.name}`, opts);
  if (opts.clawUnknown) { a.clawUnknown = true; v.claw = 0.5; }
  if (opts.tension) { v.claw = 0.45; const f = v.job && v.job.foup; if (f && f.foreign) a.foreignObj = f; }   // 夾歪：夾爪卡在半開
  v.fault = a; return a;
}
// 天車在 Port 上方取放中的狀態
const TRANSFERRING = ['e84', 'e84end', 'guardOpen', 'shiftOut', 'lower', 'grip', 'release', 'raise', 'shiftIn', 'guardClose'];
// ---------- 復歸 ----------
function clearAlarm(a) {
  const i = alarms.indexOf(a); if (i < 0) return;
  alarms.splice(i, 1);
  if (a.type === 'vehicle' || a.type === 'transfer') hmiHistoryEnd(a);
  scene.remove(a.marker);
  if (a.type === 'vehicle' || a.type === 'transfer') {
    const v = a.target; v.fault = null; v.estop = false; v.standby = simTime + ONLINE_STANDBY;   // 剛上線：先白燈待機
    if (v.servo) Object.keys(v.servo).forEach(k => v.servo[k] = true);   // 直接按「復歸」（沒走操作介面）：伺服一起恢復
  }
  log(`✔ 復歸 ${a.info.code} ${a.label}（處理 ${fmtDur(simTime - a.start)}）`);
  if (openAlarm === a) closeAlarmCard();
}
const fmtDur = t => { t = Math.max(0, Math.floor(t)); return `${Math.floor(t / 60)}分${String(t % 60).padStart(2, '0')}秒`; };

// ---------- 每幀：標記位置、自動發生／自動復歸 ----------
function alarmPos(a) {
  const p = a.target.group.position; return [p.x, H + 2.2, p.z];   // 只剩天車相關的異常
}
function alarmTick(simDt) {
  for (const a of alarms) { const [x, y, z] = alarmPos(a); a.marker.position.set(x, y, z); }
  if (paused) return;
  for (const a of alarms.slice()) if (a.autoRec) {                    // 自動復歸倒數
    a.autoRec.t -= simDt;
    if (a.autoRec.t > 0) continue;
    if (a.autoRec.ok) { log(`🔄 ${a.target.id} 自動復歸成功（${a.info.code}），繼續運行`); a.autoRecovered = true; a.autoRec = null; clearAlarm(a); }
    else { a.autoRec = null; a.autoRecFailed = true; hmiHistory(a.target, 'Warning', '0762', '自動復歸失敗（教學）', a.id); log(`✋ ${a.target.id} 自動復歸失敗（${a.info.code}），需要人員到現場復歸`); }
  }
  for (const a of alarms.slice()) if (a.autoClearAt && simTime >= a.autoClearAt) {
    if (a.type === 'vehicle' && rndA() < 0.4) sendToMaint(a);     // 約四成的天車故障要送維修區
    else clearAlarm(a);
  }
  if (autoAlarm) {
    autoAlarmT -= simDt;
    if (autoAlarmT <= 0) {
      autoAlarmT = 120 + rndA() * 120;
      (rndA() < 0.5 ? raiseVehicleFault : raiseTransferFault)(null, { auto: true });
    }
  }
}

// ---------- 影響（即時計算，顯示在說明卡上）----------
function alarmImpact(a) {
  const v = a.target;
  // 後面被擋住的車：沿自己前方 40 公尺內會碰到故障車、而且停住的
  const queued = vehicles.filter(u => u !== v && u.v < 0.05 && MOVING.includes(u.state) &&
    pathAhead(u, 40).some(e => e.seg === v.seg && e.off + v.d > 0)).length;
  return [`後面排隊停住的天車：${queued} 台`, v.job ? `延遲中的搬運任務：${v.job.foup.id}（${v.job.from.name} → ${v.job.to.name}）` : '這台天車沒有搬運任務'];
}

// ---------- 介面：警報列表、說明卡 ----------
let openAlarm = null;
function renderAlarms() {
  const el = document.getElementById('alarmList'), ban = document.getElementById('alarmBanner');
  if (!el) return;
  // 只有警報內容變了才重建 DOM；否則只更新經過時間，避免按鈕被換掉造成滑鼠移上去時閃爍
  const html = alarms.length ? alarms.map(a => `<div class="alarm" data-id="${a.id}">
      <div><b>⚠ ${a.info.code}</b> ${a.info.title}${a.auto ? ' <span class="mut">（自動）</span>' : ''}</div>
      <div class="mut">${a.label} · 已經 <span class="aDur"></span></div>
      <div class="btns"><button data-act="info">說明</button><button data-act="view">查看位置</button><button data-act="clear" class="ok">復歸</button></div>
    </div>`).join('') : '<div class="mut">目前沒有異常</div>';
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
  el.querySelectorAll('.aDur').forEach((s, i) => { const a = alarms[i];
    s.textContent = fmtDur(simTime - a.start) + (a.autoClearAt ? ` · ${fmtDur(a.autoClearAt - simTime)} 後自動復歸` : ''); });
  ban.style.display = alarms.length ? 'block' : 'none';
  ban.textContent = `⚠ 目前 ${alarms.length} 件異常 — 點這裡看說明`;
  if (openAlarm) renderAlarmCard(); else if (maintCardOpen) renderMaintCard();
}
function focusAlarm(a) {
  setFollow(a.target);
}
function renderAlarmCard() {
  const a = openAlarm, c = document.getElementById('alarmCard');
  const html = `<div class="hd"><span>⚠ ${a.info.code}　${a.info.title}</span><button id="acClose">✕</button></div>
    <div class="mut">${ALARM_TYPE_NAME[a.type]} · ${a.label} · 已經 <span id="acDur"></span></div>
    ${a.autoRec ? `<div class="arec run">🔄 自動復歸中…（天車自己重試，約 <span id="acRec"></span> 秒）</div>` : a.autoRecFailed ? '<div class="arec fail">✋ 自動復歸失敗：需要人員到現場，用天車操作介面「警報清除」後手動復歸</div>' : ''}
    <h4>發生了什麼</h4><p>${a.info.what}</p>
    <h4>會造成什麼影響</h4><p>${a.info.impact}</p>
    <ul class="impact">${alarmImpact(a).map(t => `<li>${t}</li>`).join('')}</ul>
    <h4>現場一般怎麼處理</h4><ol>${a.info.steps.map(t => `<li>${t}</li>`).join('')}</ol>
    <p class="mut">以上是一般 AMHS 的通用做法，實際處理以各廠 SOP 為準。</p>
    <div class="btns"><button id="acView">查看位置</button>${a.type === 'vehicle' || a.type === 'transfer' ? '<button id="acHmi" class="hmiBtn">開操作介面（現場排除）</button>' : ''}${a.type === 'vehicle' ? '<button id="acMaint">送維修區</button>' : ''}<button id="acClear" class="ok">處理完成，復歸</button></div>
    ${a.type === 'vehicle' ? '<p class="mut">「復歸」＝現場排除後直接重新上線；「送維修區」＝復歸後開到車輛維修區，用捲揚機放到地面檢修。</p>' : ''}`;
  c.style.display = 'block';
  const upd = () => { document.getElementById('acDur').textContent = fmtDur(simTime - a.start);
    const r = document.getElementById('acRec'); if (r && a.autoRec) r.textContent = Math.ceil(a.autoRec.t); };
  const key = a.id + '|' + html;   // 同一張卡同樣內容：只更新時間，不重建按鈕（alarmCard 也給其他卡片用，所以要確認 #acDur 還在）
  if (c._akey === key && c.querySelector('#acDur')) { upd(); return; }
  c.innerHTML = html; c._akey = key; upd();
  document.getElementById('acClose').onclick = closeAlarmCard;
  document.getElementById('acView').onclick = () => focusAlarm(a);
  if (a.type === 'vehicle' || a.type === 'transfer') document.getElementById('acHmi').onclick = () => { const v = a.target; closeAlarmCard(); setFollow(v); openHmi(v, 'main'); };
  document.getElementById('acClear').onclick = () => clearAlarm(a);
  if (a.type === 'vehicle') document.getElementById('acMaint').onclick = () => { const v = a.target; sendToMaint(a); openMaintCard(); focusMaint(LIFTERS.slice().sort((p, q) => planRoute(v, p.seg, p.d).dist - planRoute(v, q.seg, q.d).dist)[0]); };
}
function openAlarmCard(a) { maintCardOpen = false; openAlarm = a; renderAlarmCard(); }
function closeAlarmCard() { openAlarm = null; document.getElementById('alarmCard').style.display = 'none'; }

;

// ===== maintenance.js =====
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

;

// ===== comm.js =====
// comm.js — 天車和控制系統（OCS）之間的無線通訊：天花板上的固定 AP、天車邊開邊漫遊（換 AP）
//
// 架構（一般 OHT 的做法）：AP 固定掛在天花板、用有線網路接回控制系統；天車不互相組 Mesh，
// 而是一直連著附近的 AP，訊號變弱就切到比較近的另一台 AP（漫遊）。
// 天車收不到任何 AP 時＝通訊中斷：手上已經收到的指令照做，但收不到新指令、做完了也回報不出去，
// 要等通訊恢復才補回報（這段時間 MCS 不知道 FOUP 已經放好，所以那個 FOUP 也不會被安排下一站）。
// 前後車防撞靠車頭的感測器，跟無線網路無關。

const AP_RANGE = 22;        // 訊號夠用的距離（公尺）
const ROAM_TH = 15;         // 離目前的 AP 超過這個距離，就開始找比較近的 AP
const ROAM_GAIN = 2;        // 新 AP 要比目前的近這麼多才換（避免在兩台 AP 中間一直來回切）
const HANDOVER_TIME = 0.3;  // 切換 AP 要花的時間（秒）
let showComm = false, roamCount = 0, e84Count = 0;
// 通訊方式：'ap' 固定 AP＋漫遊；'mesh' 天車自己組網狀網路（每台車都是一個節點，幫別台轉送，最後經過閘道器接回控制系統）
let COMM_MODE = 'ap';
const MESH_R = 18;          // 天車之間的無線距離
const GW_R = 12;            // 閘道器（接有線網路的節點）的範圍：比較小，大部分車要靠別台車轉送
const MESH_LOST_T = 3;     // 連續收不到這麼久才算斷線（車子開過網路比較稀的地方，短短一兩秒收不到不算）

// ---------- AP 擺放：每個區塊 4×2 台，掛在天花板 ----------
//   主幹線直線段 ±44 m、Bay 間距 16 m：每排 4 台（間距 22 m），主幹線兩端半圓、區塊之間的連接線都在 AP 的 22 m 範圍內
const aps = [];
let apMeshes = null;
ZONES.forEach(z => [-33, -11, 11, 33].forEach(dx => [-13, 13].forEach(dz => aps.push({ id: `AP-${z.name}${aps.filter(a => a.zone === z).length + 1}`, zone: z, x: z.cx + dx, z: z.zc + dz, down: null }))));
aps.forEach((a, i) => { a.idx = i; a.color = new THREE.Color().setHSL((i * 0.618) % 1, 0.75, 0.6); });

{
  const b = makeBatch(), Y = 10.25;
  for (const a of aps) {
    b.add(new THREE.BoxGeometry(0.4, 0.06, 0.4), 0x2f3740, null, a.x, 10.47, a.z);       // 天花板固定座
    b.add(new THREE.BoxGeometry(0.36, 0.1, 0.36), 0xeef0f1, null, a.x, Y + 0.12, a.z);   // AP 本體
    [[0.13, 0.13], [-0.13, 0.13], [0.13, -0.13], [-0.13, -0.13]].forEach(([ox, oz]) =>  // 四支天線（朝下）
      b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.26, 10), 0x1f2937, null, a.x + ox, Y - 0.06, a.z + oz));
  }
  apMeshes = [b.build(vcMat({ roughness: 0.5 }))];
  const ledGeo = new THREE.BoxGeometry(0.12, 0.02, 0.04);
  for (const a of aps) {
    a.ledMat = mat(0x0a2a12, { emissive: 0x22c55e, emissiveIntensity: 1.2 });
    const led = new THREE.Mesh(ledGeo, a.ledMat); led.position.set(a.x, 10.31, a.z + 0.18); scene.add(led); a.led = led;
    const lb = makeLabel(a.id, { scale: 0.8, w: 230, bg: 'rgba(15,23,42,.8)', fg: '#a5f3fc' }); lb.position.set(a.x, 9.75, a.z); scene.add(lb); a.label = lb;
    // 涵蓋範圍（地板上的圓圈，勾「顯示無線網路」才看得到）
    a.ringMat = new THREE.MeshBasicMaterial({ color: a.color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
    a.ring = new THREE.Mesh(new THREE.RingGeometry(AP_RANGE - 0.25, AP_RANGE, 72), a.ringMat);
    a.ring.rotation.x = -Math.PI / 2; a.ring.position.set(a.x, 0.04 + a.idx * 0.001, a.z); a.ring.visible = false; scene.add(a.ring);
  }
}
// 天車 → AP 的連線（細線，顏色＝連到哪一台 AP）
const commLines = (() => {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(VEH_MAX * 6), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(VEH_MAX * 6), 3));
  const ln = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8 }));
  ln.frustumCulled = false; ln.visible = false; scene.add(ln); return ln;
})();
// Mesh 模式：所有「互相收得到」的天車之間畫淡淡的網（網狀網路長這樣）
const meshWeb = (() => {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3000 * 6), 3));
  const ln = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.28 }));
  ln.frustumCulled = false; ln.visible = false; scene.add(ln); return ln;
})();
// 通訊中斷的車頭上顯示紅色記號
const noCommMarks = new Map();
function noCommMark(v, on) {
  let m = noCommMarks.get(v);
  if (on && !m) { m = makeLabel('📶✕ 通訊中斷', { scale: 0.8, w: 260, bg: 'rgba(127,29,29,.92)', fg: '#fecaca' }); scene.add(m); noCommMarks.set(v, m); }
  if (!on && m) { scene.remove(m); noCommMarks.delete(v); }
}

const vPos = v => v.seg.at(Math.min(v.d, v.seg.len));                   // 天車在軌道上的位置（不靠畫面更新）
const apDist = (a, v) => { const [x, z] = vPos(v); return Math.hypot(a.x - x, a.z - z); };
// ---------- AP 連線數上限：同一台 AP 同時能連的天車有限，滿了新來的車只能找別台，找不到就斷線 ----------
let AP_CAP = 6, apFullCount = 0;   // 預設 6：平常幾乎不會滿，前面有車故障擋路、後面塞一串時就會滿
const apLoad = new Map();
const loadOf = a => apLoad.get(a) || 0;
// 找收得到、而且還有空位的 AP 裡最近的一台；第三個值＝範圍內有 AP 但都滿了
function bestAp(v) {
  let best = null, bd = Infinity, full = false;
  for (const a of aps) if (!a.down) {
    const d = apDist(a, v); if (d > AP_RANGE) continue;
    if (a !== v.ap && a !== v.nextAp && loadOf(a) >= AP_CAP) { full = true; continue; }
    if (d < bd) { bd = d; best = a; }
  }
  return best ? [best, bd, false] : [null, Infinity, full];
}
const commOk = v => !!v.ap && !v.noComm;          // 派車系統只派給「連得上」的車

// ---------- 每 0.25 秒：漫遊判斷 ----------
let commT = 0;
function commTick(dt) {
  commT += dt; if (commT < 0.25) return; const step = commT; commT = 0;
  if (COMM_MODE === 'mesh') return meshTick(step);
  // 每台 AP 現在連了幾台（含正在切換過去的）；超過上限（例如剛把上限調低）就把最遠的幾台踢掉
  apLoad.clear();
  for (const v of vehicles) { const a = v.ap || v.nextAp; if (a) apLoad.set(a, loadOf(a) + 1); }
  for (const a of aps) if (loadOf(a) > AP_CAP) {
    const cl = vehicles.filter(v => v.ap === a).sort((p, q) => apDist(a, q) - apDist(a, p));
    for (const v of cl.slice(0, loadOf(a) - AP_CAP)) { v.ap = null; apLoad.set(a, loadOf(a) - 1); }
  }
  for (const v of vehicles) {
    if (v.handover > 0) { v.handover -= step; if (v.handover <= 0) { v.ap = v.nextAp; v.nextAp = null; roamCount++; } continue; }
    const dCur = v.ap && !v.ap.down ? apDist(v.ap, v) : Infinity;
    if (dCur <= ROAM_TH) { if (v.noComm) reconnect(v); continue; }
    const [b, bd, full] = bestAp(v);
    if (!b) { if (dCur <= AP_RANGE) continue; if (!v.noComm) lostComm(v, full ? 'full' : 'range'); continue; }   // 收不到 AP，或收得到但都滿了
    if (v.noComm) { if (bd <= AP_RANGE - 1.5) { v.ap = b; apLoad.set(b, loadOf(b) + 1); reconnect(v); } continue; }   // 訊號要夠好才算恢復（避免在邊界一直斷斷續續）
    if (b !== v.ap && (dCur > AP_RANGE || bd < dCur - ROAM_GAIN)) {               // 漫遊：換到比較近的 AP
      if (v.ap) apLoad.set(v.ap, loadOf(v.ap) - 1); apLoad.set(b, loadOf(b) + 1);
      v.nextAp = b; v.ap = null; v.handover = HANDOVER_TIME;
    }
  }
}
function lostComm(v, why) {
  benchLost++; if (why === 'full') apFullCount++;
  v.noComm = true; v.ap = null; noCommMark(v, true);
  v.lostAt = simTime; v.lostLogged = false;
  if (COMM_MODE !== 'mesh') { v.lostLogged = true; log(`📶✕ ${v.id} 通訊中斷（${why === 'full' ? `附近的 AP 連線數都滿了，上限 ${AP_CAP} 台` : '附近沒有可用的 AP'}）${v.job ? '：手上的指令照做，但收不到新指令' : ''}`); }
}
// Mesh：車子開過網路比較稀的地方常常斷幾秒又接上，太多了不一一寫紀錄；斷超過 15 秒才寫
const MESH_LOG_T = 15;
function reconnect(v) {
  v.noComm = false; noCommMark(v, false);
  const reps = v.carryReport || [];
  for (const job of reps) {                                    // 補回報：MCS 現在才知道 FOUP 放好了
    completed++; cycleSum += simTime - job.created; cycleByPri[job.pri][0] += simTime - job.created; cycleByPri[job.pri][1]++;
    job.foup.unreported = false;
  }
  if (v.lostLogged || reps.length) log(`📶 ${v.id} 恢復通訊${v.lostAt !== undefined ? `（斷了 ${Math.round(simTime - v.lostAt)} 秒）` : ''}${reps.length ? `，補回報 ${reps.length} 筆完成的搬運` : ''}`);
  v.carryReport = []; v.unreported = 0;
}
// 開場：每台車連最近的 AP
vehicles.forEach(v => { v.ap = bestAp(v)[0]; });

// ---------- Mesh 網狀網路 ----------
//   閘道器：每個區塊 3 台，接有線網路回控制系統。天車彼此在 MESH_R 內就能互傳，一跳一跳轉送到閘道器
const gws = [];
ZONES.forEach(z => [-30, 0, 30].forEach(dx => gws.push({ id: `GW-${z.name}${gws.filter(g => g.zone === z).length + 1}`, zone: z, x: z.cx + dx, z: z.zc, down: null, mesh: true })));
gws.forEach((g, i) => { g.idx = i; g.color = new THREE.Color(0xf59e0b); });
{
  const b = makeBatch();
  for (const g of gws) {
    b.add(new THREE.BoxGeometry(0.5, 0.06, 0.5), 0x2f3740, null, g.x, 10.47, g.z);
    b.add(new THREE.BoxGeometry(0.46, 0.16, 0.46), 0xfbbf24, null, g.x, 10.33, g.z);                 // 閘道器本體（黃色）
    [[0.17, 0.17], [-0.17, 0.17], [0.17, -0.17], [-0.17, -0.17], [0, 0]].forEach(([ox, oz]) =>
      b.add(new THREE.CylinderGeometry(0.014, 0.014, 0.34, 10), 0x1f2937, null, g.x + ox, 10.08, g.z + oz));
  }
  const gm = b.build(vcMat({ roughness: 0.5 })); gm.visible = false; window.gwMesh = gm;
  for (const g of gws) {
    g.ledMat = mat(0x0a2a12, { emissive: 0x22c55e, emissiveIntensity: 1.2 });
    g.led = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, 0.04), g.ledMat); g.led.position.set(g.x, 10.24, g.z + 0.24); g.led.visible = false; scene.add(g.led);
    g.label = makeLabel(g.id, { scale: 0.85, w: 240, bg: 'rgba(120,53,15,.85)', fg: '#fde68a' }); g.label.position.set(g.x, 9.65, g.z); g.label.visible = false; scene.add(g.label);
    g.ringMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false });
    g.ring = new THREE.Mesh(new THREE.RingGeometry(GW_R - 0.3, GW_R, 72), g.ringMat); g.ring.rotation.x = -Math.PI / 2; g.ring.position.set(g.x, 0.05, g.z); g.ring.visible = false; scene.add(g.ring);
  }
}
let meshStat = { ok: 0, avgHop: 0, maxHop: 0, avgLat: 0, maxLat: 0 };
// Mesh 的限制（跟固定 AP 的「連線數上限」對應，比較才公平）
let GW_CAP = 14;            // 一台閘道器最多接幾台車（包含經過別台車轉送進來的）
let RELAY_CAP = 10;          // 一台天車最多幫幾台車轉送（它後面整串的車都算）
const HOP_MS = 5, CROWD_K = 6, LAT_MAX = 100;   // 每一跳的延遲＝5 ms ×（1＋(附近車數÷6)²）：車越擠延遲增加越快；總延遲超過 100 ms 就逾時、算斷線
function meshTick(step) {
  // 從閘道器開始，一層一層往外找：每台車挑一個「收得到、而且還有容量」的上一跳（優先用原本那台，比較穩定）
  const P = vehicles.map(vPos), n = vehicles.length;
  const hop = new Array(n).fill(-1), par = new Array(n).fill(null), parI = new Array(n).fill(-1), root = new Array(n).fill(null);
  const desc = new Array(n).fill(0), lat = new Array(n).fill(0), full = new Array(n).fill(false), crowd = new Array(n).fill(0);
  const near = (i, j) => Math.hypot(P[i][0] - P[j][0], P[i][1] - P[j][1]) <= MESH_R;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (near(i, j)) { crowd[i]++; crowd[j]++; }
  const delay = i => HOP_MS * (1 + (crowd[i] / CROWD_K) ** 2);
  gws.forEach(g => { g.load = 0; });
  // 第 1 跳：直接連閘道器
  let frontier = [];
  const order = [...vehicles.keys()].sort((a, b) => Math.min(...gws.map(g => Math.hypot(P[a][0] - g.x, P[a][1] - g.z))) - Math.min(...gws.map(g => Math.hypot(P[b][0] - g.x, P[b][1] - g.z))));
  for (const i of order) {
    const v = vehicles[i];
    const cand = gws.filter(g => !g.down && Math.hypot(P[i][0] - g.x, P[i][1] - g.z) <= GW_R);
    const ok = cand.filter(g => g.load < GW_CAP);
    if (cand.length && !ok.length) full[i] = true;
    if (!ok.length) continue;
    const g = ok.includes(v.meshParent) ? v.meshParent : ok.sort((a, b) => a.load - b.load)[0];
    hop[i] = 1; par[i] = g; root[i] = g; g.load++; lat[i] = delay(i); frontier.push(i);
  }
  // 第 2 跳以後：經過別台車轉送
  const canTake = i => { for (let k = i; k >= 0; k = parI[k]) if (desc[k] >= RELAY_CAP) return false; return root[i].load < GW_CAP; };
  for (let h = 2; frontier.length; h++) {
    const next = [];
    for (let j = 0; j < n; j++) if (hop[j] < 0) {
      const cand = frontier.filter(i => near(i, j)); if (!cand.length) continue;
      const ok = cand.filter(canTake);
      if (!ok.length) { full[j] = true; continue; }
      const prev = ok.find(i => vehicles[i] === vehicles[j].meshParent);
      const i = prev !== undefined ? prev : ok.sort((a, b) => desc[a] - desc[b])[0];
      hop[j] = h; par[j] = vehicles[i]; parI[j] = i; root[j] = root[i]; full[j] = false;
      for (let k = i; k >= 0; k = parI[k]) desc[k]++;
      root[i].load++; lat[j] = lat[i] + delay(j); next.push(j);
    }
    frontier = next;
  }
  let ok = 0, sum = 0, mx = 0, latSum = 0, latMax = 0;
  vehicles.forEach((v, i) => {
    v.meshHops = hop[i]; v.meshParent = par[i]; v.meshLat = lat[i]; v.meshRelay = desc[i];
    const good = hop[i] > 0 && lat[i] <= LAT_MAX;
    if (good) {
      ok++; sum += hop[i]; mx = Math.max(mx, hop[i]); latSum += lat[i]; latMax = Math.max(latMax, lat[i]);
      v.ap = root[i]; v.lostT = 0; if (v.noComm) reconnect(v);
    } else {
      const why = hop[i] > 0 ? 'latency' : full[i] ? 'full' : 'range';
      v.lostT = (v.lostT || 0) + step;
      if (!v.noComm && v.lostT >= MESH_LOST_T) lostComm(v, why);
      if (v.noComm && !v.lostLogged && simTime - v.lostAt >= MESH_LOG_T) {
        v.lostLogged = true;
        log(`📶✕ ${v.id} Mesh 通訊中斷已經 ${MESH_LOG_T} 秒（${{ latency: '附近車太多、頻道擁擠，延遲太大', full: '附近能轉送的車或閘道器都滿了', range: '附近沒有車可以轉送、也收不到閘道器' }[why]}）${v.job ? '：手上的指令照做，但收不到新指令' : ''}`);
      }
    }
  });
  meshStat = { ok, avgHop: ok ? sum / ok : 0, maxHop: mx, avgLat: ok ? latSum / ok : 0, maxLat: latMax };
}
function setCommMode(m) {
  if (m === COMM_MODE) return;
  COMM_MODE = m;
  vehicles.forEach(v => { v.ap = null; v.handover = 0; v.nextAp = null; v.lostT = 0; v.meshHops = -1; });
  if (m === 'ap') vehicles.forEach(v => { const [b] = bestAp(v); if (b) { v.ap = b; if (v.noComm) reconnect(v); } });
  else meshTick(0);
  apLoad.clear();
  log(m === 'mesh' ? '📡 通訊方式切換：天車 Mesh 網狀網路（天車互相轉送，經閘道器接回控制系統）' : '📶 通訊方式切換：固定 AP＋漫遊');
}

// ---------- 每幀：畫面 ----------
const HOP_COL = [0x22c55e, 0x22c55e, 0x84cc16, 0xeab308, 0xf97316, 0xef4444].map(c => new THREE.Color(c));
function updateCommVisuals(t) {
  const mesh = COMM_MODE === 'mesh';
  if (window.gwMesh) window.gwMesh.visible = mesh;
  for (const g of gws) {
    g.led.visible = mesh; g.label.visible = mesh && showLabels; g.ring.visible = mesh && showComm;
    g.ledMat.emissive.setHex(g.down ? 0xef4444 : 0x22c55e); g.ledMat.emissiveIntensity = g.down ? (Math.sin(t * 6) > 0 ? 1.8 : 0.1) : 1.2;
    const gl = g.load || 0;
    g.ringMat.color.setHex(g.down || gl >= GW_CAP ? 0xef4444 : gl >= GW_CAP * 0.75 ? 0xfacc15 : 0xf59e0b);
    const lt = `${g.id}  ${gl}/${GW_CAP}`; if (g.lastLoadTxt !== lt) { g.lastLoadTxt = lt; g.label.userData.draw(lt); }
  }
  if (apMeshes) apMeshes.forEach(m => m.visible = !mesh);
  for (const a of aps) {
    a.ledMat.emissive.setHex(a.down ? 0xef4444 : 0x22c55e);
    a.ledMat.emissiveIntensity = a.down ? (Math.sin(t * 6) > 0 ? 1.8 : 0.1) : 1.2;
    a.ring.visible = showComm && !mesh; a.led.visible = !mesh; a.label.visible = !mesh && showLabels;
    const ld = loadOf(a);
    if (a.down) { a.ringMat.color.setHex(0xef4444); a.ringMat.opacity = 0.6; }
    else if (ld >= AP_CAP) { a.ringMat.color.setHex(0xef4444); a.ringMat.opacity = 0.75; }          // 滿了：紅
    else if (ld >= AP_CAP * 0.75) { a.ringMat.color.setHex(0xfacc15); a.ringMat.opacity = 0.6; }    // 快滿：黃
    else { a.ringMat.color.copy(a.color); a.ringMat.opacity = 0.35; }
    const lt = `${a.id}  ${ld}/${AP_CAP}`; if (a.lastLoadTxt !== lt) { a.lastLoadTxt = lt; a.label.userData.draw(lt); }   // 名牌顯示連線數／上限
  }
  for (const [v, m] of noCommMarks) { if (!vehicles.includes(v)) { scene.remove(m); noCommMarks.delete(v); continue; } const p = v.group.position; m.position.set(p.x, p.y + 1.55, p.z); }
  commLines.visible = showComm; meshWeb.visible = showComm && mesh;
  if (!showComm) return;
  if (mesh) {                                                          // 網狀的淡線：每一對收得到的天車
    const wp = meshWeb.geometry.attributes.position.array; let m = 0;
    for (let i = 0; i < vehicles.length && m < 3000; i++) for (let j = i + 1; j < vehicles.length && m < 3000; j++) {
      const a = vehicles[i].group.position, b = vehicles[j].group.position;
      if (Math.hypot(a.x - b.x, a.z - b.z) <= MESH_R) { wp.set([a.x, a.y - 0.9, a.z, b.x, b.y - 0.9, b.z], m * 6); m++; }
    }
    meshWeb.geometry.setDrawRange(0, m * 2); meshWeb.geometry.attributes.position.needsUpdate = true;
  }
  const pos = commLines.geometry.attributes.position.array, col = commLines.geometry.attributes.color.array;
  let n = 0;
  for (const v of vehicles) {
    const p = v.group.position;
    if (mesh) {                                                        // Mesh：畫每台車往閘道器方向的下一跳，顏色＝第幾跳
      const pr = v.meshParent; if (!pr || v.meshHops < 1) continue;
      const tp = pr.mesh ? [pr.x, 10.1, pr.z] : [pr.group.position.x, pr.group.position.y - 0.9, pr.group.position.z];
      const c = HOP_COL[Math.min(v.meshHops, HOP_COL.length - 1)];
      pos.set([p.x, p.y - 0.9, p.z, ...tp], n * 6); col.set([c.r, c.g, c.b, c.r, c.g, c.b], n * 6); n++;
      continue;
    }
    const a = v.ap; if (!a) continue;
    pos.set([p.x, p.y + 0.05, p.z, a.x, 10.1, a.z], n * 6);
    col.set([a.color.r, a.color.g, a.color.b, a.color.r, a.color.g, a.color.b], n * 6); n++;
  }
  commLines.geometry.setDrawRange(0, n * 2);
  commLines.geometry.attributes.position.needsUpdate = commLines.geometry.attributes.color.needsUpdate = true;
}

// AP／閘道器斷線是 IT 網路的範圍，不屬於 CIM，所以不做成異常

;

// ===== vehicle_status.js =====
// 車輛模式、通訊、派送資格分開判讀；燈帶與診斷使用同一份狀態。
function vehicleMode(v) { return v.manual ? 'Manual' : v.offline ? 'AutoLocal' : 'AutoRemote'; }
function vehicleDispatchReady(v) {
  return v.state === 'idle' && !v.job && !v.carry && !v.maintReq && !v.fault && !v.estop && !v.manual && !v.offline &&
    v.installed !== false && !v.operatorPause && !(v.standby > simTime) && commOk(v);
}
function vehicleMapColor(v) { return !commOk(v) ? '#111827' : v.manual ? '#f59e0b' : v.offline ? '#3b82f6' : '#22c55e'; }
function vehicleDiagnosis(v) {
  const result = (kind, title, lamp, flash, steps) => ({ kind, title, lamp, flash, steps });
  if (v.estop) return result('estop', '緊急停止', 'red', true, ['確認急停原因與現場狀況，排除後解除急停。', '依異常排除步驟清除警報、確認各軸並復歸。']);
  if (v.homing) return result('homing', '歸原點中', 'redgreen', true, ['等待原點校正完成；中斷時檢查訊息列。']);
  if (v.fault) return result('fault', '異常停止／復歸中', 'red', true, ['查看異常代碼與下方排除步驟。', '警報清除不代表故障原因已排除，依步驟完成復歸。']);
  if (v.manual) return result('manual', '手動模式', 'amber', false, ['此模式不接收自動搬送命令。', '檢查貨物、各軸與原點狀態後，再切自動／遠端。']);
  if (v.operatorPause) return result('pause', '操作暫停', 'purple', false, ['確認前方通行、人員與設備狀況。', '確認可恢復後按「解除操作暫停」；其他警報及路權互鎖仍有效。']);
  if (!commOk(v)) return result('communication', '通訊中斷', 'white', false, ['查看連線 AP／Mesh 與通訊紀錄；AutoLocal 不代表斷線。', '通訊中斷不接新任務；車載燈帶仍依本地動作顯示，不能只憑燈號判定連線。']);
  if (v.state === 'toMaint' && v.lifter && !mtlEntryReady(v.lifter)) return result('mtl', '等待 MTL 進車互鎖', 'white', true, [mtlEntryReason(v.lifter), '到 MTL 管理視窗確認連線、上定位、ALN、HID 及擋車器，恢復後繼續進車。']);
  if (v.state === 'toMaint' || MAINT_STATES.includes(v.state)) return result('maintenance', '維修流程中', 'cyan', false, ['查看 MTL 台面、模式及交握狀態。']);
  if (v.standby > simTime) return result('standby', '剛上線，待機中', 'white', false, ['等待上線待機時間結束。']);
  if (v.v < 0.05 && v.waitCause === 'hand') return result('hand', '等待換手完成', 'white', true, ['確認前後手位置與分岔路線。', '換手未完成時等待導軌入口互鎖，不強制放行。']);
  if (v.v < 0.05 && v.waitCause === 'reserve') return result('reserve', '路權等待中', 'white', true, ['查看前方匯流路權及占用車。', '等待持有路權的車通過；持續不動時先查連線與前方障礙。']);
  if (v.v < 0.05 && v.waitCause === 'obstacle' && v.gapAhead < 1.5) return result('obstacle', '前方障礙／跟車等待', 'purple', true, ['查看前車、間距與前方障礙。', '排除障礙後由正常防撞流程恢復，不以路權放行取代障礙排除。']);
  if (TRANSFERRING.includes(v.state)) return result('transfer', '取放貨中', 'green', true, ['查看 E84 交握、捲揚與夾爪步驟；等待與停車不一定是故障。']);
  if (v.v >= 0.05) return result('moving', '走行中', 'green', false, ['車輛正在走行。']);
  if (!v.job && !v.carry) return result('idle', '無搬送命令，待命中', 'white', false, ['停在休息點是正常待命。', '要接新任務需 AutoRemote、通訊正常、允許派送且無警報。']);
  return result('stopped', '有命令，停車待確認', 'green', false, ['查看目前步驟、目的地及 E84 狀態。', '先確認命令、通訊與路權，不直接強制結束命令。']);
}
function vehicleLamp(v, t) {
  let d = vehicleDiagnosis(v);
  // 斷線是監控狀態，不能把車載燈帶改成「斷線黑燈」。保留本地運行資訊。
  if (d.kind === 'communication') d = vehicleDiagnosis(Object.assign({}, v, { ap: {}, noComm: false }));
  const color = d.lamp === 'redgreen' ? (Math.sin(t * 6) > 0 ? 'red' : 'green') : d.lamp;
  return { color, intensity: d.flash && d.lamp !== 'redgreen' ? (Math.sin(t * 9) > 0 ? 1.8 : 0.12) : 1.4 };
}
function vehicleStatusPanel(v) {
  const d = vehicleDiagnosis(v), mode = vehicleMode(v), ready = vehicleDispatchReady(v);
  const reg = v.installed === false ? '移除（禁止新派送）' : '安裝（允許派送）';
  return `<div class="hbox"><h5>車輛狀態與默停判讀</h5><p>模式：<b>${mode}</b> · 通訊：<b>${commOk(v) ? '正常' : '中斷'}</b><br>派送登錄：${reg}<br>新任務：${ready ? '可接收' : '目前不可接收'} · 命令：${v.job ? 'Commanding' : 'NoCommand'}<br>目前判讀：<b>${d.title}</b></p><ol>${d.steps.map(s => `<li>${s}</li>`).join('')}</ol><p class="mut">白恆亮＝待命；白閃＝路權／換手等待；紫恆亮＝操作暫停；紫閃＝前方障礙。黃、青、紅綠交替為本模擬補充的手動、維修、歸原點提示。</p></div>`;
}

;

// ===== hmi.js =====
// hmi.js — 天車操作介面（教學版）：現場人員用來看天車狀態、切手動、操作各軸、清除警報、復歸
//
// 兩個主要畫面：
//   ・主畫面：上位命令（MCS／OCS 派下來的指令）、天車回傳狀態、位置資訊
//   ・快速操作：走行／捲揚／側移／旋轉／夾爪 五個軸的伺服、原點、寸動，防墜、I/O 感測器、警報清除
// 異常發生後天車會先「自動復歸」（自己重試），失敗才需要人工：
//   按「警報清除」＝清掉異常碼，同時天車切成手動 →（依異常：伺服 ON、寸動、檢查…）→ 選有／無貨賦歸 → 夾爪
//   →（捲揚、側移回原點）→ 歸原點 → 原點成功後切上線（同時切回自動）。
// 有「排除步驟」提示，按錯順序會在訊息列提醒（例如沒切手動不能清警報、捲揚不在原點不能走行）。
// 畫面是依一般天車操作介面的功能做的通用教學版，不是任何廠商的實際軟體。

// ---------- 各異常的排除步驟（教學用） ----------
const STEP_TXT = {
  confirm: '確認現場安全（前方軌道沒有人員、工具、掉落物）', release: '解除緊急停止', manual: '切手動（Auto → Manual）', clear: '按「警報清除」：清掉異常碼，天車同時切成手動',
  'servo:walk': '走行「伺服 On」', 'servo:hoist': '捲揚「伺服 On」', 'jog:walk': '走行「前進」寸動，讓讀碼器重新讀到條碼',
  claw: '夾爪：無貨賦歸切到開極限（放到機台上要先捲揚下降到放貨位置）、有貨賦歸確認在閉極限', 'home:hoist': '捲揚「原點」：吊帶收回', 'home:shift': '側移「原點」：滑台收回', auto: '切自動（Manual → Auto），天車恢復運行',
  cargo: '（可選）選賦歸方式：選了會提示那個流程的動作，不選也可以直接操作', homeall: '在「歸原點」旁邊選有／無 FOUP（要跟夾爪上一樣），再按「歸原點」，等原點成功',
  online: '切上線：天車恢復自動、重新接任務',
  homefail: '歸原點失敗：天車無法復歸（要清貨、推車）', foreign: '到 Port 旁檢查 FOUP 上方：拿掉異物（手機、筆等），確認 FOUP 擺正', reboot: '天車斷電重啟，等控制器重新開機、連線',
  'chk:wheel': '檢查走行輪：磨損、異物卡住、軌道面油污或掉落物', 'chk:cover': '確認外殼／維修蓋蓋好、鎖扣扣好（開蓋檢知燈熄滅）', 'chk:bumper': '檢查碰撞感測器（保險桿）：讓它復位，確認前方沒有東西、車和貨沒有受損', push: '推車：人員把天車推到維修區（天車下線、送修）', hand: '手動切換到需要的手（轉彎＝下手、直行＝上手）',
};
const RECOVERY = {
  // 現場流程：警報清除（天車切手動）→ 依異常處理（伺服、寸動、換手、清貨、夾爪開極限、捲揚／側移回原點）→ 歸原點 → 原點成功後切上線
  // 走行中的異常：車上有貨時，由處理人員選有貨賦歸（貨留在車上）或清貨到推車（無貨賦歸）
  'E-101': ['clear', 'servo:walk', 'cargo', 'claw', 'homeall', 'online'],
  'E-102': ['clear', 'jog:walk', 'cargo', 'claw', 'homeall', 'online'],
  'E-103': ['confirm', 'clear', 'cargo', 'claw', 'homeall', 'online'],
  'E-106': ['clear', 'chk:wheel', 'jog:walk', 'cargo', 'claw', 'homeall', 'online'],
  'E-107': ['clear', 'chk:cover', 'cargo', 'claw', 'homeall', 'online'],
  'E-108': ['clear', 'chk:bumper', 'cargo', 'claw', 'homeall', 'online'],
  'E-109': ['reboot', 'clear', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
  'E-104': ['confirm', 'release', 'clear', 'homeall', 'online'],
  'E-105': ['clear', 'hand', 'cargo', 'claw', 'homeall', 'online'],
  'E-201': ['clear', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
  'E-202': ['clear', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
  'E-203': ['clear', 'servo:hoist', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
  'E-204': ['clear', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
  'E-205': ['clear', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
  'E-206': ['clear', 'foreign', 'cargo', 'claw', 'home:hoist', 'home:shift', 'homeall', 'online'],
};
// 歸原點失敗＝天車無法復歸：清貨 → 夾爪開極限 → 捲揚、側移回原點（人員手動）→ 推車到維修區
const NO_RECOVER = ['clear', 'homefail', 'cargo', 'claw', 'home:hoist', 'home:shift', 'push'];
const recList = a => a.homeFailed ? NO_RECOVER : (RECOVERY[a.info.code] || ['clear', 'homeall', 'online']);
// 一定要清貨的情況（不能「保留在車上」）：天車無法復歸要推車、夾爪狀態不明、貨離機台沒多少高度
function cargoMust(v, a) {
  if (!a || !v.carry) return null;
  if (a.homeFailed) return '天車無法復歸，要推車，貨不能留在車上';
  if (a.clawUnknown && v.claw > 0.01 && v.claw < 0.99) return '夾爪狀態不明（開極限、閉極限都沒亮），不能確定 FOUP 有沒有夾牢';
  if (a.info.code === 'E-108') return '碰撞感測器觸發過，貨可能受損，要清貨交給製造部確認';
  return null;                                                         // 貨離機台很近也可以有貨賦歸（現場確認）
}
const ESTOP_INFO = { code: 'E-104', title: '緊急停止（人員按下 E-STOP）',
  what: '有人在操作介面或現場按下了緊急停止，天車所有動作立刻停止。',
  impact: '跟天車故障停車一樣：停在軌道上，後面的車排隊。如果正在取放貨，吊帶和 FOUP 會停在半空中。',
  steps: ['確認按下急停的原因已經排除、現場安全', '解除緊急停止', '警報清除（天車同時切成手動）', '歸原點，原點成功後切上線（同時切回自動）'] };
const AXIS_OF_CODE = { 'E-204': 'hoist', 'E-101': 'walk', 'E-102': 'walk', 'E-103': 'walk', 'E-104': 'walk', 'E-201': 'claw', 'E-202': 'hoist', 'E-203': 'hoist', 'E-205': 'claw', 'E-206': 'hoist', 'E-106': 'walk', 'E-107': 'walk', 'E-108': 'walk' };
const ON_HOME = (v) => v.hoist < 0.005 && Math.abs(v.shift) < 0.002;

// 異常發生時：有些異常會讓伺服跳脫（alarms.js 的 raiseAlarm 會呼叫）
const hmiProtectedTab = tab => tab === 'quick' || tab === 'detail';
const hmiAllowedTab = tab => !hmiProtectedTab(tab) || !!hmiUser;
let hmiUser = '', hmiLoginOpen = false, hmiLoginError = '', hmiLoginRefresh = false, hmiLogFilter = 'all';
function hmiHistory(v, level, code, title, alarmId) {
  eventAdd(v, '警報', `${code}：${title}`, {level, alarmId, end:null});
}
function hmiHistoryEnd(a) {
  for (const r of a.target.eventJournal || []) if (r.alarmId === a.id && r.end === null) r.end = simTime;
}
function hmiRecords(v) {
  const rows = eventFiltered(v), pages = Math.max(1,Math.ceil(rows.length/EVENT_PAGE)); eventPage=Math.min(eventPage,pages-1);
  const e=eventEscape;
  return `<div class="hrecords"><div class="hrecordtools"><b>系統紀錄 ${e(v.id)}</b><select id="hmiLogFilter">${[['all','全部'],...EVENT_TYPES.slice(1).map(x=>[x,x]),['Alarm','Alarm'],['Warning','Warning']].map(([k,n])=>`<option value="${k}" ${hmiLogFilter===k?'selected':''}>${n}</option>`).join('')}</select><input id="eventQuery" placeholder="關鍵字／異常代碼" value="${e(eventQuery)}"><input id="eventFrom" placeholder="起始 HH:MM:SS" value="${e(eventFrom)}"><input id="eventTo" placeholder="結束 HH:MM:SS" value="${e(eventTo)}"><button data-a="event:search">搜尋</button><button data-a="event:csv">CSV</button><button data-a="event:log">LOG</button></div><div class="eventscroll" tabindex="0" aria-label="系統紀錄列表"><table><thead><tr><th>模擬時間</th><th>類型／等級</th><th>說明</th><th>結束時間</th></tr></thead><tbody>${rows.slice(eventPage*EVENT_PAGE,(eventPage+1)*EVENT_PAGE).map(r=>`<tr class="${r.level==='Alarm'?'alarmrow':''}"><td>${fmt(r.time)}</td><td>${e(r.level||r.type)}</td><td>${e(r.message)}</td><td>${r.end===null?'未結束':r.end===undefined?'—':fmt(r.end)}</td></tr>`).join('')||'<tr><td colspan="4">沒有符合條件的紀錄</td></tr>'}</tbody></table></div><div class="eventpages"><button data-a="event:prev" ${eventPage===0?'disabled':''}>上一頁</button> ${eventPage+1} / ${pages} 頁・${rows.length} 筆 <button data-a="event:next" ${eventPage+1>=pages?'disabled':''}>下一頁</button></div></div>`;
}
// 教學帳號：容許大小寫、全形字元及首尾空白。
function hmiCredential(value) {
  return String(value ?? '').normalize('NFKC').trim().toUpperCase();
}
function hmiLoginAction(act) {
  if (act === 'login') { hmiLoginOpen = true; hmiLoginError = ''; }
  if (act === 'login:cancel') hmiLoginOpen = false;
  if (act === 'login:logout') { if (hmiV && hmiV.detailMove) detailStop(hmiV, '登出，動作停止'); eventAdd(hmiV,'操作',`人員登出：${hmiUser||'No User'}`); hmiUser = ''; hmiLoginOpen = false; hmiTab = 'main'; }
  if (act === 'login:submit') {
    const u = document.getElementById('hmiAccount'), p = document.getElementById('hmiPassword');
    if (hmiCredential(u?.value) === 'CIM' && hmiCredential(p?.value) === 'CIM') { eventAdd(hmiV,'操作','人員登入成功：CIM'); hmiUser = 'CIM'; hmiLoginOpen = false; hmiLoginError = ''; }
    else { eventAdd(hmiV,'操作','人員登入失敗'); hmiLoginError = '帳號或密碼不正確，請輸入 CIM / CIM'; }
  }
  if (document.activeElement) document.activeElement.blur();
  hmiHold = false; hmiLoginRefresh = true; renderHmi(); hmiLoginRefresh = false;
}
function hmiLoginDialog() {
  return hmiLoginOpen ? `<div class="hloginshade"><div class="hlogin" role="dialog" aria-label="人員登入"><h4>人員登入</h4><label>帳號 <input id="hmiAccount" autocomplete="off" autocapitalize="characters" spellcheck="false"></label><label>密碼 <input id="hmiPassword" type="password" autocomplete="off"></label><small>教學帳號：CIM / CIM</small><div class="hloginerr">${hmiLoginError}</div><div><button data-a="login:logout">登出</button><button data-a="login:cancel">取消</button><button data-a="login:submit">登入</button></div></div></div>` : '';
}
function hmiOnAlarm(a) {
  if (a.type !== 'vehicle' && a.type !== 'transfer') return;
  const v = a.target; hmiInit(v);
  hmiHistory(v, 'Alarm', a.info.code, a.info.title, a.id);
  if (a.info.code === 'E-101') v.servo.walk = false;
  if (a.info.code === 'E-203') v.servo.hoist = false;
}
function hmiInit(v) {
  if (!v.servo) v.servo = { walk: true, hoist: true, shift: true, rot: true, claw: true };
  if (!v.man) v.man = {};
  if (v.odo === undefined) v.odo = 0;
}
const vAlarm = v => alarms.find(a => (a.type === 'vehicle' || a.type === 'transfer') && a.target === v);

// 每個步驟現在算不算完成
function stepDone(v, a, s) {
  switch (s) {
    case 'confirm': return !!a.confirmed;
    case 'release': return !v.estop;
    case 'manual': return !!v.manual;
    case 'clear': return !!a.codeCleared;
    case 'servo:walk': return v.servo.walk;
    case 'servo:hoist': return v.servo.hoist;
    case 'jog:walk': return !!a.jogged;
    // 夾爪看「實際」有沒有貨：有貨＝閉極限夾牢（一定要清貨的情況除外）；沒貨＝開極限。賦歸方式選不選都可以
    case 'claw': if (v.carry && a.portDrop) return false;
      return v.carry ? v.claw > 0.99 && !cargoMust(v, a) : v.claw < 0.01;
    case 'cargo': return true;                                            // 選賦歸方式是可選的提示，不擋流程
    case 'homefail': return !!a.homeFailed;
    case 'foreign': return !!a.foreignChecked;
    case 'reboot': return !!a.rebooted && !(v.rebootUntil > simTime);
    case 'chk:wheel': case 'chk:cover': case 'chk:bumper': return !!(a.checks && a.checks[s]);
    case 'push': return false;
    case 'homeall': return !!v.homed && v.homed > a.start && !v.homing;
    case 'hand': return !v.handSw && handsAre(v, v.handNeed || 'up');
    case 'online': return false;
    case 'home:hoist': return v.hoist < 0.005;
    case 'home:shift': return Math.abs(v.shift) < 0.002;
    case 'auto': return false;
  }
  return true;
}

// ---------- 手動操作：各軸慢慢動到目標 ----------
// 清貨：人員把 FOUP 從夾爪拿下來，放到推車（交製造部確認，或從 NTB 投回天車系統）或放到機台／目的地 Port 上
const cartFoups = [];
// 這次復歸是「有貨賦歸」還是「無貨賦歸」：人員選過就照選的；沒選時，車上有貨＝有貨、空車＝無貨
const recMode = (v, a) => a && a.mode ? a.mode : v.carry ? 'cargo' : 'nocargo';
// 看紀錄：這筆搬運是要上機（放貨）還是要夾走（取貨），給建議
function recRecord(v) {
  const j = v.job; if (!j) return '';
  if (!TRANSFERRING.includes(v.state)) return v.carry ? `紀錄：載著 ${v.carry.id} 前往 ${j.to.name}（還沒到）。由處理人員決定：有貨賦歸（貨留在車上，切上線後繼續送），或清貨到推車` : '';
  const p = transferPort(v); if (!p) return '';
  const toMachine = p.owner.type === 'machine' || p.owner.type === 'ntb';
  if (v.op === 'drop') return `紀錄：放貨（要上機）— ${j.foup.id} → ${p.name}。${toMachine ? '建議：清貨，把貨放到機台上，無貨賦歸' : '建議：清貨放回儲位，或有貨賦歸重新放'}`;
  if (v.op === 'pick') return `紀錄：取貨（要夾走）— ${p.name} 的 ${j.foup.id} → ${j.to.name}。建議：有貨賦歸，把貨夾起來帶走`;
  return '';
}
// 有貨賦歸（取貨中）：夾爪已經降到要取的 FOUP 上方、FOUP 上沒有異物，才能直接夾起來
function canLift(v, a) {
  if (!a || v.carry || v.op !== 'pick' || !v.job) return false;
  const p = transferPort(v); if (!p || p.foup !== v.job.foup) return false;
  if (a.foreignObj && a.foreignObj.foreign) return false;
  return v.hoist >= hoistDepth(p) - 0.12;
}
function hmiCargo(v, a, where) {
  if (!a) return hmiMsg('目前沒有異常，不需要清貨');
  if (!v.manual) return hmiMsg('要先按「警報清除」（天車切手動）');
  if (where === 'lift') {                                               // 取貨中：夾爪就在 FOUP 上方 → 夾起來，捲揚回原點時把貨拉上天車
    if (v.carry) return hmiMsg('夾爪上已經有貨');
    if (!canLift(v, a)) return hmiMsg('夾爪沒有在要取的 FOUP 上方，不能直接夾起來');
    const p = transferPort(v), g = v.job.foup;
    g.localRot = g.rot - v.group.rotation.y; g.carrier = v; g.state = 'moving'; p.foup = null; v.carry = g; v.claw = 1;
    a.keepCargo = true; a.lifted = true; a.mode = 'cargo'; v.manTouched = true;
    log(`🧑‍🔧 ${v.id} 有貨賦歸：夾爪夾住 ${g.id}`);
    return hmiMsg('有貨賦歸：夾爪已夾住 FOUP（閉極限）。接著捲揚回原點把貨拉上天車 → 側移回原點 → 歸原點 → 切上線，天車接著把貨送到目的地');
  }
  if (where === 'none') { if (v.carry) return hmiMsg('夾爪上有貨，要無貨賦歸得先清貨（放到機台上或推車）'); a.mode = 'nocargo'; v.manTouched = true; return hmiMsg('無貨賦歸：不夾貨。接著夾爪開極限 → 捲揚、側移回原點 → 歸原點 → 切上線（天車會重新取貨）'); }
  const f = v.carry; if (!f) return hmiMsg('夾爪上沒有貨');
  if (where !== 'port') a.portDrop = null;
  if (where === 'cart') a.toCart = true;
  if (where === 'keep') { const why = cargoMust(v, a); if (why) return hmiMsg(`這個情況一定要清貨：${why}`); a.keepCargo = true; a.mode = 'cargo';
    if (v.claw < 0.99) { v.manTouched = true; return hmiMsg('有貨賦歸：夾爪現在不在閉極限，先把夾爪切到「閉極限」，確認 FOUP 夾牢，再捲揚回原點'); } return hmiMsg('有貨賦歸：貨留在夾爪上（閉極限），捲揚回原點時把貨拉上天車；切上線後天車重新執行這次取放'); }
  const job = v.job, port = TRANSFERRING.includes(v.state) ? transferPort(v) : null;   // 走行中清貨：不在 Port 上方
  if (where === 'port' && (!port || !TRANSFERRING.includes(v.state))) return hmiMsg('天車不在 Port 上方，貨只能放到推車');
  if (where === 'port' && port.foup) return hmiMsg('這個 Port 上已經有貨，不能放');
  if (where === 'port') {                                                // 放到機台上：不是直接放好，要人員自己操作 捲揚下降 → 夾爪開 → 捲揚上升
    a.portDrop = port; a.mode = 'nocargo'; v.manTouched = true;
    log(`🧑‍🔧 ${v.id} 清貨：選擇把 ${f.id} 放到 ${port.name}（人員操作捲揚下降、開爪）`);
    return hmiMsg(`清貨放到 ${port.name}：${dropHint(v, port)}`);
  }
  v.carry = null; f.carrier = null; f.job = null; v.manTouched = true;
  if (job) { if (job.to.reserved && job.to !== port) job.to.reserved = false; const i = jobs.indexOf(job); if (i >= 0) jobs.splice(i, 1); }
  setFoupMatrix(f, new THREE.Matrix4().makeScale(0, 0, 0)); f.state = 'cart'; f.port = null;
  cartFoups.push({ f, back: simTime + 300 });
  log(`🛒 ${v.id} 清貨：人員把 ${f.id} 放到推車（交製造部確認或從 NTB 投回天車系統）`);
  v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null;
  if (port) port.e84 = null;
  a.mode = 'nocargo';
  hmiMsg('清貨完成（無貨賦歸）。接著夾爪開極限 → 捲揚、側移回原點 → 歸原點 → 切上線');
}
// 清貨放到機台上：捲揚要降到放貨位置（FOUP 坐到 Load Port 上）、側移在 Port 的位置，才能開爪
const dropDepthOk = (v, p) => Math.abs(v.hoist - hoistDepth(p)) < 0.02;
const dropShiftOk = (v, p) => Math.abs(v.shift - (p.lat || 0)) < 0.01;
const dropReady = (v, p) => dropDepthOk(v, p) && dropShiftOk(v, p);
function dropHint(v, p) {
  if (!v.carry) return '貨已經放到 Port 上。接著捲揚回原點 → 側移回原點 → 歸原點 → 切上線';
  if (!dropShiftOk(v, p)) return v.hoist > 0.05 ? '側移不在 Port 的位置：先把捲揚升回原點，再把側移移到 Port 上方' : '先把側移移到 Port 上方';
  if (v.guard < 0.99) return '先把防墜「收合」，捲揚才能下降';
  if (!dropDepthOk(v, p)) return '操作捲揚「下降」，把 FOUP 放到 Load Port 上（降到放貨位置會自動停）';
  return '已到放貨位置：夾爪切到「開極限」，FOUP 就放在 Port 上了';
}
// 排除步驟裡的操作按鈕：照順序只給「現在該按的那一個」（都是一般手動操作，跟快速操作的按鈕一樣受互鎖）
function dropBtns(v, p) {
  if (!dropShiftOk(v, p)) return v.hoist > 0.05 ? '<button data-a="home:hoist">捲揚回原點</button>' : '<button data-a="drop:shift">側移到 Port 上方</button>';
  if (v.guard < 0.99) return '<button data-a="guard:in">防墜收合</button>';
  if (!dropDepthOk(v, p)) return '<button data-a="drop:lower">捲揚下降到放貨位置</button> <span class="mut">（也可以在快速操作按住捲揚「下降」）</span>';
  return '<button data-a="claw:open">夾爪開極限</button>';
}
// 夾爪開到開極限：FOUP 留在 Port 上（跟自動放貨一樣），這筆搬運結束
function finishPortDrop(v, a) {
  const f = v.carry, port = a.portDrop, job = v.job; a.portDrop = null;
  f.carrier = null; f.job = null; v.carry = null; v.claw = 0;
  if (job) { if (job.to.reserved && job.to !== port) job.to.reserved = false; const i = jobs.indexOf(job); if (i >= 0) jobs.splice(i, 1); }
  placeFoupAt(f, port); port.foup = f; port.reserved = false; f.port = port;
  if (v.op === 'pick') f.state = 'ready';                                  // 放回原本要取貨的 Port：等重新派車
  else if (port.owner.type === 'stb') { f.state = 'buffered'; f.timer = STB_DWELL * (0.3 + rndD() * 0.7); }
  else if (port.owner.type === 'ntb') f.state = 'ntbOut';
  else if (port.owner.type === 'lifter') { if (port.lifterDir === 'out') lifterReceived(port, f); else f.state = 'ready'; }
  else {
    machineCycleStart(port, f, procTime * (0.7 + rndD() * 0.6)); completed++;
    // 手動放貨會清掉任務與 E84；另保留放貨車，直到夾爪收回才允許台面前移。
    if (f.state === 'docking') { port.manualReleaseVehicle = v; port.processStage = '等待天車夾爪收回'; }
  }
  log(`🧑‍🔧 ${v.id} 清貨：人員操作捲揚把 ${f.id} 放到 ${port.name}，夾爪開極限`);
  v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null; port.e84 = null;
  hmiMsg('FOUP 已放到 Port 上（無貨賦歸）。接著捲揚回原點 → 側移回原點 → 歸原點 → 切上線');
}
function cartTick() {
  for (let i = cartFoups.length - 1; i >= 0; i--) {
    const c = cartFoups[i]; if (simTime < c.back) continue;
    // 現場：清下來的貨有些要先交給製造部確認，之後由人員從 NTB 投貨座投回天車系統
    if (c.qa === undefined) { c.qa = rndD() < 0.5; if (c.qa) { c.back = simTime + 600; log(`🛒 ${c.f.id} 交給製造部確認（約 10 分鐘）`); continue; } }
    const p = ports.find(q => q.owner.type === 'ntb' && q.ntbDirection === 'in' && !q.foup && !q.reserved && usable(q)); if (!p) continue;
    cartFoups.splice(i, 1);
    placeFoupAt(c.f, p); p.foup = c.f; c.f.port = p; c.f.state = 'ready'; c.f.job = null; delete c.f.outputKind; if (typeof ntbInCount !== 'undefined') ntbInCount++;
    log(`🛒 人員把推車上的 ${c.f.id} 從 ${p.name} 投回天車系統`);
  }
}
// ---------- 按住寸動：每一幀檢查互鎖，條件不成立就停 ----------
const HOLD_SPD = { walk: 0.3, hoist: 0.45, shift: 0.3 };
// ---------- 手動捲揚的碰撞邊界 ----------
// 沒有物理碰撞，用「捲揚最多能降到哪」模擬：看夾爪正下方是什麼，碰到就停（不會穿模）
//   有貨：下面是空 Port → FOUP 坐到 Port 上（放貨位置）；Port 上已經有 FOUP → 疊到那顆 FOUP 頂上；都沒有 → FOUP 碰到地板
//   空夾爪：下面有 FOUP → 夾爪碰到 flange（夾取位置）；空 Port → 碰到 Port 台面；都沒有 → 碰到地板
// 自動取放本來就是算好高度（hoistDepth），不經過這裡
const FOUP_TOP = 0.686, GRIP_CLEAR = 0.01;                                 // FOUP 最高點（flange 頂）；空夾爪碰到台面／地板前留的間隙
function portUnder(v) {                                                   // 夾爪正下方的 Port（含 STB、NTB）：水平距離 15 cm 內
  const g = v.group.position, th = v.group.rotation.y, gx = g.x + Math.sin(th) * v.shift, gz = g.z + Math.cos(th) * v.shift;
  let best = null, bd = 0.15;
  for (const p of ports) { const d = Math.hypot(p.x - gx, p.z - gz); if (d < bd) { bd = d; best = p; } }
  return best;
}
function hoistLimit(v) {
  const gripY = h => v.group.position.y + GRIP_REST - h;                  // 捲揚放出 h 時，夾爪底面的高度
  const toHoist = y => v.group.position.y + GRIP_REST - y;                // 夾爪底面要停在 y，捲揚放多少
  const p = portUnder(v), below = p && p.foup && !p.foup.carrier && (p.dock || 0) <= 0.001 ? p.foup : null;   // 機台已經把 FOUP 拉進去（dock）就不在正下方
  let y, why;
  if (v.carry) {
    if (below) { y = p.top + FOUP_TOP + FOUP_OFF; why = `下面的 ${p.name} 已經有 FOUP（${below.id}），再降會撞上去`; }
    else if (p) { y = p.top + FOUP_OFF; why = `已到放貨位置（FOUP 坐到 ${p.name} 上了）`; }
    else { y = FOUP_OFF; why = 'FOUP 已經碰到地板'; }
  } else {
    if (below) { y = p.top + FOUP_OFF; why = `已到夾取位置（夾爪碰到 ${below.id} 的 flange）`; }
    else if (p) { y = p.top + GRIP_CLEAR; why = `夾爪已經碰到 ${p.name} 台面`; }
    else { y = GRIP_CLEAR; why = '夾爪已經碰到地板'; }
  }
  const low = Math.min(H - 1.2, toHoist(y));
  return { low, why: low < H - 1.2 ? why : '捲揚已經到下極限', y: gripY(low) };
}
const hoistLow = v => hoistLimit(v).low;
const HOLD_NAME = { walk: ['後退', '前進'], hoist: ['上升', '下降'], shift: ['右移', '左移'], rot: ['右旋', '左旋'] };
function holdBlock(v, ax, dir) {                                         // 回傳擋下來的原因；可以動就回傳 null
  if (ax === 'walk') {
    if (!ON_HOME(v)) return '捲揚／側移不在原點，禁止走行（會撞到東西）';
    if (v.guard > 0.01 && v.carry) return '有貨時防墜要先「伸出」才能走行';
    if (v.lifter && MAINT_STATES.includes(v.state)) {                    // 停在維修區 MTL 台面上：台面要接回軌道才能開走（mtl.js）
      const L = v.lifter, M = L.mtl;
      if (mtlFrozen(M)) return 'MTL 通訊中斷／停止／急停中，不能走行';
      if (L.rail > 0.0005 || M.mv) return 'MTL 台面不在上定位，不能走行';
      if (M.hid !== 'out') return 'MTL 的 HID 取電器縮回，天車沒有電不能走行';
      if (M.aln !== 'clamp' || M.stp !== 'in') return 'MTL 的 ALN 沒夾緊／STP(B) 擋著，不能走行';
    }
  }
  if (ax === 'hoist') {
    if (Math.abs(v.shift) > 0.002 && Math.abs(v.shift) < STB_OFFSET - 0.01) return '側移在半途，捲揚不能動';
    if (v.guard < 0.99 && dir > 0) return '防墜還伸著，捲揚下降會撞到。請先「收合」防墜';
    if (dir < 0 && v.hoist <= 0) return '捲揚已經在上極限（原點）';
    if (dir > 0) { const lim = hoistLimit(v); if (v.hoist >= lim.low - 1e-4) return `捲揚停止：${lim.why}`; }
  }
  if (ax === 'shift') {
    if (v.hoist > 0.05) return '捲揚不在原點，側移不能動';
    if (Math.abs(v.shift) >= STB_OFFSET - 1e-4 && Math.sign(v.shift) === dir) return '側移已經到極限';
  }
  if (ax === 'rot') return '這個機型取放貨不旋轉 FOUP，旋轉軸固定在原點';
  return null;
}
// 寸動時前面是休息中的空車：跟自動行駛一樣「推」它往前讓路
function pushParked(v, lead) { if (!lead || !(lead.parked || lead.pushT > 0) || lead.fault || lead.manual) return false; lead.pushT = 3; lead.pushedBy = v.id; return true; }
function hmiHoldStart(v, ax, dir) {
  if (!hmiUser) return hmiMsg('請先登入人員帳號');
  hmiInit(v); if (!needManual(v, ax)) return;
  const why = holdBlock(v, ax, dir); if (why) return hmiMsg(why);
  if (ax === 'walk') v.man.jog = 0; else delete v.man[ax];
  eventAdd(v,'操作',`寸動命令：${AXIS_NAME[ax]} ${dir}`); v.man.hold = { ax, dir }; v.manTouched = true;
  hmiMsg(`${AXIS_NAME[ax]}${HOLD_NAME[ax][dir > 0 ? 1 : 0]}中（按住移動，放開停止）`);
}
// 手動倒車僅限當前軌道段，避免未確認的分岔與匯流路權。
function manualRearRoom(v) {
  let room = Math.max(0, v.d - VLEN / 2 - MIN_GAP);
  for (const u of vehicles) if (u !== v && u.seg === v.seg && u.d <= v.d)
    room = Math.min(room, Math.max(0, v.d - u.d - VLEN - MIN_GAP - 0.05));
  // 停在前一段（包含每一條匯流進來的軌道）尾端的車：車身可能已經靠近這段起點，也要保持車距
  for (const s of v.seg.from.in) for (const u of vehicles) if (u !== v && u.seg === s)
    room = Math.min(room, Math.max(0, v.d + (s.len - u.d) - VLEN - MIN_GAP - 0.05));
  return room;
}
function manualReverse(v, distance) {
  const mv = Math.min(distance, manualRearRoom(v));
  advance(v, -mv); v.odo = (v.odo || 0) - mv;
  return mv;
}
function holdStep(v, h, dt) {
  const why = holdBlock(v, h.ax, h.dir); if (why) { hmiMsg(why); return false; }
  const step = HOLD_SPD[h.ax] * dt;
  if (h.ax === 'walk') {
    if (h.dir < 0) { if (manualReverse(v, step) <= 1e-9) { hmiMsg('後方車距不足或已達軌道段倒車界限'); return false; } return true; }
    const { gap, lead } = leaderInfo(v, pathAhead(v, LOOK)), mv = Math.min(step, manualForwardRoom(v), Math.max(0, gap - MIN_GAP - 0.05));
    if (mv <= 0) { if (manualForwardRoom(v) <= 0) { hmiMsg("分岔互鎖：確認前後手一致、換手完成及軌道可通行"); return false; } if (pushParked(v, lead)) return true; hmiMsg('前方有車，寸動停止'); return false; }
    advance(v, mv); v.odo += mv;
    const a = vAlarm(v); if (a && a.codeCleared) { a.jogDist = (a.jogDist || 0) + mv; if (a.jogDist >= 0.3) a.jogged = true; }
  } else if (h.ax === 'hoist') { v.hoist = Math.max(0, Math.min(hoistLow(v), v.hoist + h.dir * step)); v.hv = 0; }
  else if (h.ax === 'shift') v.shift = Math.max(-STB_OFFSET, Math.min(STB_OFFSET, v.shift + h.dir * step));
  return true;
}
// ---------- 前手／後手（山形上下手）顯示 ----------
function handShort(v) { handInit(v); return v.hf === v.hr ? handName(v.hf) : `前${v.hf === 'down' ? '下' : '上'}・後${v.hr === 'down' ? '下' : '上'}`; }
function handLamp(v) { handInit(v); return v.hf === v.hr ? '山形' + handName(v.hf) : `前手${v.hf === 'down' ? '下' : '上'}・後手${v.hr === 'down' ? '下' : '上'}`; }
function handRows(v) {
  handInit(v); const [fc, rc] = bogieInCurve(v), sw = v.handSw;
  const row = (k, nm, cur, inCurve) => `<tr><th>${nm}</th><td colspan="4" class="mut">${sw && (sw.which === 'both' || sw.which === k) ? `換手中 → ${handName(sw.to)}` : handName(cur)} · <span class="${inCurve ? 'curveOn' : ''}">${nm === '前手' ? '前車' : '後車'}${inCurve ? '入彎' : '直線'}</span>${v.handNeed && k === 'f' ? `（下一個分岔要${handName(v.handNeed)}）` : ''}</td>
    <td class="ops"><button data-a="hand:${k}:up">上手</button><button data-a="hand:${k}:down">下手</button></td><td></td></tr>`;
  return row('f', '前手', v.hf, fc) + row('r', '後手', v.hr, rc);
}
function hmiTick(dt) {
  if (cartFoups.length) cartTick();
  for (const v of vehicles) {
    detailSample(v, dt);
    if (v.manual && v.handSw) handTick(v, dt);
    if (!v.manual || v.estop || !v.man) continue;
    if (v.detailMove) { detailTick(v, dt); continue; }
    if (v.homing) { stepHoming(v, dt); continue; }
    const m = v.man, mv = (cur, tgt, spd) => cur + Math.sign(tgt - cur) * Math.min(Math.abs(tgt - cur), spd * dt);
    if (m.hoist !== undefined) { v.hoist = mv(v.hoist, m.hoist, 0.45); v.hv = 0; if (v.hoist === m.hoist) delete m.hoist; }
    if (m.shift !== undefined) { v.shift = mv(v.shift, m.shift, 0.3); if (v.shift === m.shift) delete m.shift; }
    if (m.guard !== undefined) { v.guard = mv(v.guard, m.guard, 1 / GUARD_TIME); if (v.guard === m.guard) delete m.guard; }
    if (m.claw !== undefined) { v.claw = mv(v.claw, m.claw, 1 / CLAW_TIME); if (v.claw === m.claw) delete m.claw; }
    if (v.carry && v.claw < 0.01) { const a = vAlarm(v); if (a && a.portDrop) finishPortDrop(v, a); }   // 清貨放到機台上：開到開極限，貨留在 Port 上
    if (!v.carry && v.claw > 0.99) { const a = vAlarm(v); if (a && a.pendingLift) { a.pendingLift = false; if (canLift(v, a)) hmiCargo(v, a, 'lift'); } }   // 閉到閉極限：夾住 FOUP
    if (v.claw < 0.99 && m.claw === 0) { const a = vAlarm(v); if (a) a.pendingLift = false; }   // 中途改按開爪：取消夾取
    if (m.hold && !holdStep(v, m.hold, dt)) m.hold = null;
    if (m.jog < 0) {
      const why = holdBlock(v, 'walk', -1);
      const step = why || !v.servo.walk ? 0 : manualReverse(v, Math.min(-m.jog, 0.3 * dt));
      if (step <= 1e-9) { m.jog = 0; hmiMsg(why || '後方車距不足、伺服 Off 或已達倒車界限'); }
      else m.jog = Math.min(0, m.jog + step);
    }
    if (m.jog > 0) {                                                     // 走行寸動：慢慢往前，前車太近就停
      const { gap, lead } = leaderInfo(v, pathAhead(v, LOOK));
      const step = Math.min(m.jog, 0.3 * dt, manualForwardRoom(v), Math.max(0, gap - MIN_GAP - 0.05));
      if (step <= 0 && manualForwardRoom(v) <= 0) { m.jog = 0; hmiMsg("分岔互鎖：確認換手及軌道狀態"); }
      else if (step <= 0 && pushParked(v, lead)) { /* 前面是休息中的空車：叫它往前讓 */ }
      else if (step <= 0) { m.jog = 0; hmiMsg('前方有車，寸動停止'); }
      else { advance(v, step); v.odo += step; m.jog -= step; const a = vAlarm(v); if (a && a.codeCleared) { a.jogDist = (a.jogDist || 0) + step; if (a.jogDist >= 0.3) a.jogged = true; } }
    }
  }
}

// ---------- 歸原點：所有機構依序做一次原點校正 ----------
//   每一軸先回到原點附近，再「慢速找原點感測器」：稍微離開、再慢慢回來，碰到原點感測器就把位置歸零。
//   順序：捲揚（先把吊帶收回，其他機構才能安全動）→ 側移 → 旋轉 → 夾爪 → 防墜 → 走行位置歸零（重讀條碼）
function homingPlan(v) {
  const q = [];
  const ax = (k, lbl, ...pts) => pts.forEach(([to, spd]) => q.push({ k, lbl, to, spd }));
  ax('hoist', '捲揚回原點', [0, 0.45]); ax('hoist', '捲揚找原點感測器', [0.06, 0.1], [0, 0.04]);
  ax('shift', '側移回原點', [0, 0.3]); ax('shift', '側移找原點感測器', [0.05, 0.08], [0, 0.03]);
  ax('rot', '旋轉找原點感測器', [0.08, 0.1], [0, 0.04]);
  if (v.carry) q.push({ k: 'note', lbl: '夾爪有貨：不開爪，只確認夾爪閉合訊號' });
  else ax('claw', '夾爪開閉校正', [1, 1 / CLAW_TIME], [0, 1 / CLAW_TIME]);
  if (v.carry) ax('guard', '防墜收合／伸出校正（有貨：最後伸出托住）', [1, 1 / GUARD_TIME], [0, 1 / GUARD_TIME]);
  else ax('guard', '防墜伸出／收合校正（空車：最後收合）', [0, 1 / GUARD_TIME], [1, 1 / GUARD_TIME]);
  q.push({ k: 'enc', lbl: '走行位置歸零（重讀條碼）', t: 1.2 });
  return q;
}
function startHoming(v) {
  if (v.estop) return hmiMsg('緊急停止中，不能歸原點');
  { const [fc, rc] = bogieInCurve(v); if (fc || rc) return hmiMsg(`${fc ? '前車' : '後車'}在彎道內，不能歸原點（先用走行寸動把車移出彎道）`); }
  if (!v.manual) return hmiMsg('要先切「手動」才能歸原點');
  const a = vAlarm(v); if (a && !a.codeCleared) return hmiMsg('異常碼還沒清除，請先按「警報清除」');
  const off = ['walk', 'hoist', 'shift', 'rot', 'claw'].filter(k => !v.servo[k]);
  if (off.length) return hmiMsg(`${off.map(k => AXIS_NAME[k]).join('、')}伺服 Off，無法歸原點，請先伺服 On`);
  v.man = {}; v.manTouched = true;
  const plan = a && a.noRecover ? [{ k: 'fail', lbl: '走行找原點／重讀條碼', t: 2 }] : homingPlan(v);
  v.homing = { q: plan, n: plan.length, i: 0, t: 0 };
  log(`🛠 ${v.id} 歸原點：所有機構依序做原點校正`);
  hmiMsg('歸原點開始：捲揚 → 側移 → 旋轉 → 夾爪 → 防墜 → 走行位置歸零');
}
function stepHoming(v, dt) {
  const h = v.homing, it = h.q[0];
  if (!it) { v.homing = null; v.homed = simTime; log(`✔ ${v.id} 歸原點完成`); if (hmiV === v) hmiMsg('✔ 原點成功：所有機構都在原點。接著可以切上線'); return; }
  h.label = it.lbl;
  const mv = (cur, tgt, spd) => cur + Math.sign(tgt - cur) * Math.min(Math.abs(tgt - cur), spd * dt);
  let done = false;
  if (it.k === 'fail') {                                                  // 驅動器沒回應：原點失敗，天車無法復歸
    h.t += dt; if (h.t < it.t) return;
    v.homing = null; const a = vAlarm(v); if (a) a.homeFailed = true;
    log(`✖ ${v.id} 歸原點失敗：走行驅動器沒有回應，天車無法復歸`);
    if (hmiV === v) hmiMsg('✖ 原點失敗：走行驅動器沒有回應，天車無法復歸。依步驟清貨後推車到維修區'); return;
  }
  if (it.k === 'note' || it.k === 'enc') {
    h.t += dt;
    if (h.t >= (it.t || 0.6)) { if (it.k === 'enc') v.encZero = v.odo || 0; done = true; h.t = 0; }
  } else {
    const key = it.k === 'rot' ? 'rot' : it.k;
    const cur = v[key] || 0, nv = mv(cur, it.to, it.spd);
    v[key] = nv; if (key === 'hoist') v.hv = 0;
    done = nv === it.to;
  }
  if (done) { h.q.shift(); h.i++; }
}

// ---------- 按鈕動作 ----------
let hmiV = null, hmiTab = 'main', hmiMsgText = '', hmiMsgT = 0;
function hmiMsg(t) { hmiMsgText = t; hmiMsgT = simTime; renderHmi(); }
function needManual(v, axis) {
  if (v.detailMove) { hmiMsg('詳細操作執行中，請先停止該軸'); return false; }
  if (v.estop) { hmiMsg('緊急停止中，所有動作禁止。請先「解除急停」'); return false; }
  if (!v.manual) { hmiMsg('要先切「手動」才能操作各軸'); return false; }
  const a = vAlarm(v);
  if (a && !a.codeCleared) { hmiMsg('異常碼還沒清除，請先按「警報清除」'); return false; }
  if (axis && !v.servo[axis]) { hmiMsg('這一軸的伺服是 OFF，請先按「伺服 On」'); return false; }
  return true;
}
function hmiAct(act) {
  const v = hmiV; if (!v) return; hmiInit(v);
  if (act.startsWith('event:')) { const k=act.split(':')[1]; if(k==='search'){eventQuery=document.getElementById('eventQuery').value.trim();eventFrom=document.getElementById('eventFrom').value.trim();eventTo=document.getElementById('eventTo').value.trim();if((eventFrom&&eventTime(eventFrom)===null)||(eventTo&&eventTime(eventTo)===null))return alert('時間格式請使用 HH:MM:SS');eventPage=0;} if(k==='prev')eventPage=Math.max(0,eventPage-1);if(k==='next')eventPage++;if(k==='csv'||k==='log')eventExport(v,k==='csv'); document.activeElement?.blur(); return renderHmi(); }
  if (act === 'login' || act.startsWith('login:')) return hmiLoginAction(act);
  if (!hmiUser && !['find','stop'].includes(act) && !(act === 'estop' && !v.estop)) return hmiMsg('請先登入人員帳號');
  if (act !== 'find') eventAdd(v,'操作',`人員命令請求：${act}（${hmiUser||'No User'}）`);
  if (act.startsWith('detail:')) return detailAct(v, act);
  if (v.detailMove) {
    if (['stop', 'estop'].includes(act) || act.includes(':off')) detailStop(v, '已停止');
    else if (!['find', 'offline'].includes(act)) return hmiMsg('詳細操作執行中，請先停止該軸');
  }
  const a = vAlarm(v), [kind, axis] = act.split(':');
  switch (kind) {
    case 'opPause':
      if (!commOk(v)) return hmiMsg('通訊中斷，無法送出操作暫停命令');
      if (v.manual || v.homing) return hmiMsg('手動／歸原點中請使用手動停止或急停');
      v.operatorPause = true; v.v = 0; log(`⏸ ${v.id} 操作暫停`); return hmiMsg('操作暫停，命令保留；確認現場狀況後再解除');
    case 'opContinue':
      if (!commOk(v)) return hmiMsg('通訊中斷，無法送出解除暫停命令');
      if (v.estop || v.fault || v.manual) return hmiMsg('先完成急停／異常排除並切回自動');
      v.operatorPause = false; log(`▶ ${v.id} 解除操作暫停`); return hmiMsg('已解除操作暫停，防撞與路權互鎖仍有效');
    case 'install': v.installed = true; return hmiMsg('已安裝登錄；仍需 AutoRemote、連線與互鎖正常才能接任務');
    case 'remove': v.installed = false; return hmiMsg('已移除派送登錄；不接新任務，既有任務繼續完成');
    case 'manual':
      if (v.manual) return hmiMsg('已經是手動模式');
      if (v.v > 0.05 && !v.fault) return hmiMsg('天車行駛中不能切手動，請等它停下來（或先按急停）');
      v.manual = true; v.v = 0; log(`🛠 ${v.id} 切手動（現場操作）`); return hmiMsg('已切手動：天車停止自動運行，可以操作各軸');
    case 'auto': return hmiAuto(v, a);
    case 'clear':
      if (!a) return hmiMsg('目前沒有異常碼');
      if (a.info.code === 'E-109' && (!a.rebooted || v.rebootUntil > simTime)) return hmiMsg(!a.rebooted ? '天車斷線、伺服無法切換，按鈕沒有反應。請先「斷電重啟」' : '重啟中，等控制器開機…');
      if (a.autoRec) return hmiMsg('天車正在自動復歸，請等它結果（自動復歸失敗才需要人工）');
      if (v.estop) return hmiMsg('緊急停止還沒解除，警報清不掉');
      if (recList(a)[0] === 'confirm' && !a.confirmed) return hmiMsg('請先確認現場安全（排除步驟第 1 項按「確認」）');
      eventAdd(v,'操作',`警報清除：${a.info.code}`); hmiHistoryEnd(a); a.codeCleared = true; v.manual = true; v.v = 0;
      log(`🛠 ${v.id} 警報清除（${a.info.code}），天車切手動`); return hmiMsg('異常碼已清除，天車已切成手動。依照排除步驟繼續');
    case 'confirm': if (a) { a.confirmed = true; hmiMsg('已確認現場安全'); } return;
    case 'estop':
      if (v.estop) {                                                   // 解除急停
        v.estop = false; log(`🛠 ${v.id} 解除緊急停止`); return hmiMsg('已解除急停。接著按「警報清除」（天車切手動）');
      }
      v.estop = true; v.v = 0;
      if (!a) { const na = raiseAlarm('vehicle', ESTOP_INFO, v, `天車 ${v.id}（${v.seg.name}）`); v.fault = na; }
      return hmiMsg('⛔ 緊急停止！天車所有動作停止');
    case 'servo': {
      const on = act.endsWith(':on'); const ax = act.split(':')[1];
      if (on && a && !a.codeCleared) return hmiMsg('異常碼還在，伺服無法 On。請先「警報清除」');
      if (!on && !v.manual) return hmiMsg('自動運行中不能關伺服，請先切手動');
      v.servo[ax] = on; return hmiMsg(`${AXIS_NAME[ax]}伺服 ${on ? 'On' : 'Off'}`);
    }
    case 'home': {
      if (axis === 'all') {                                              // 歸原點：先確認有／無 FOUP 選擇跟夾爪實際一樣
        if (!v.homeFoup) return hmiMsg('歸原點前，請先在「歸原點」左邊的下拉選單選「有 FOUP」或「無 FOUP」');
        if ((v.homeFoup === 'yes') !== !!v.carry) return hmiMsg(`⚠ 選了「${v.homeFoup === 'yes' ? '有' : '無'} FOUP」，但夾爪在席感測${v.carry ? '有' : '沒有'} FOUP。選擇跟實際不一致，不能歸原點，請確認後重選`);
        return startHoming(v);
      }
      if (!needManual(v, axis)) return;
      v.manTouched = true;
      if (axis === 'all') return startHoming(v);
      if (axis === 'hoist') v.man.hoist = 0;
      if (axis === 'shift') { if (v.hoist > 0.05) return hmiMsg('捲揚不在原點，側移不能動（吊帶還放著）'); v.man.shift = 0; }
      if (axis === 'claw') v.man.claw = 0;
      return hmiMsg(`${AXIS_NAME[axis]}回原點中…`);
    }
    case 'jog': {
      const ax = axis, dir = +act.split(':')[2];
      if (!needManual(v, ax)) return;
      v.manTouched = true;
      if (ax === 'walk') {
        if (!ON_HOME(v)) return hmiMsg('捲揚／側移不在原點，禁止走行（會撞到東西）');
        if (v.guard > 0.01 && v.carry) return hmiMsg('有貨時防墜要先「伸出」才能走行');
        v.man.jog = (Math.sign(v.man.jog || 0) === dir ? v.man.jog : 0) + dir * 0.5; return hmiMsg(`走行寸動${dir < 0 ? '後退' : '前進'} 0.5 m`);
      }
      if (ax === 'hoist') {
        if (Math.abs(v.shift) > 0.002 && Math.abs(v.shift) < STB_OFFSET - 0.01) return hmiMsg('側移在半途，捲揚不能動');
        if (v.guard < 0.99 && dir > 0) return hmiMsg('防墜還伸著，捲揚下降會撞到。請先「收合」防墜');
        v.man.hoist = Math.max(0, Math.min(hoistLow(v), (v.man.hoist ?? v.hoist) + dir * 0.2)); return;
      }
      if (ax === 'shift') {
        if (v.hoist > 0.05) return hmiMsg('捲揚不在原點，側移不能動');
        v.man.shift = Math.max(-STB_OFFSET, Math.min(STB_OFFSET, (v.man.shift ?? v.shift) + dir * 0.2)); return;
      }
      if (ax === 'rot') return hmiMsg('這個機型取放貨不旋轉 FOUP，旋轉軸固定在原點');
      return;
    }
    case 'claw': {
      if (!needManual(v, 'claw')) return;
      const open = axis === 'open';
      if (!open && a && a.clawUnknown && v.carry) return hmiMsg('夾爪狀態不明，不能確定 FOUP 有沒有夾牢。請先清貨（把 FOUP 放到推車或機台上）');
      if (!open && !v.carry) {                                            // 空夾爪降在 FOUP 的 flange 上：閉爪＝把貨夾起來（有貨賦歸）
        const p = portUnder(v);
        if (p && p.foup && !p.foup.carrier && Math.abs(v.hoist - hoistDepth(p)) < 0.12) {
          if (!a) return hmiMsg('沒有異常時不能手動夾取 FOUP');
          if (a.foreignObj && a.foreignObj.foreign) return hmiMsg(`FOUP 上有${a.foreignObj.foreign.name}，夾爪夾不到。請先拿掉異物`);
          if (!canLift(v, a)) return hmiMsg('這顆 FOUP 不是這筆搬運要取的貨，禁止夾取');
          a.pendingLift = true;
        }
      }
      if (open && v.carry) {                                              // 有貨開爪：只有「清貨放到機台上」、而且捲揚降到放貨位置才行
        if (a && !a.portDrop) {                                           // 沒按「清貨放到機台上」也可以：自己把 FOUP 降到這筆搬運的 Port 上，就能開爪放貨
          const q = transferPort(v);
          if (q && TRANSFERRING.includes(v.state) && !q.foup && portUnder(v) === q && dropReady(v, q)) { a.portDrop = q; a.mode = 'nocargo'; }
        }
        if (!a || !a.portDrop) return hmiMsg('⚠ 夾爪上有 FOUP，而且沒有坐在這筆搬運的 Port 上，禁止開爪（FOUP 會掉下去）');
        if (!dropReady(v, a.portDrop)) return hmiMsg(`⚠ 還不在放貨位置，禁止開爪（FOUP 會掉下去）。${dropHint(v, a.portDrop)}`);
      }
      v.manTouched = true; v.man.claw = open ? 0 : 1; return hmiMsg(`夾爪${open ? '開' : '閉'}`);
    }
    case 'guard': {
      if (!needManual(v)) return;
      if (axis === 'out' && v.hoist > 0.05) return hmiMsg('吊帶還放著，防墜不能伸出（會夾到吊帶）');
      v.manTouched = true; v.man.guard = axis === 'out' ? 0 : 1; return hmiMsg(`防墜${axis === 'out' ? '伸出' : '收合'}`);
    }
    case 'stop': if (v.man || v.homing) { v.man = {}; if (v.homing) { v.homing = null; log(`🛠 ${v.id} 歸原點中斷`); } hmiMsg('停止：所有手動動作停止'); } return;
    case 'find': setFollow(v); return hmiMsg(`尋車：鏡頭跟隨 ${v.id}`);
    case 'online': {
      if (!commOk(v)) return hmiMsg('通訊中斷，請先確認連線；切遠端不會修復通訊');                                                       // 切上線：手動或有異常時，先檢查條件切回自動，再上線
      if (v.manual || a) { hmiAuto(v, a); if (v.manual || vAlarm(v)) return; }
      setOffline(v, false); if (v.offline) return hmiMsg('維修流程尚未完成，不能切 AutoRemote'); hmiMsg(v.installed === false ? 'AutoRemote：目前移除登錄，仍不接新任務' : '已切 AutoRemote；派送仍受暫停、警報與待機狀態限制'); return;
    }
    case 'cargo': return hmiCargo(v, a, axis);
    case 'drop': {                                                       // 清貨放到機台上：人員操作 側移對準 Port／捲揚下降到放貨位置
      const p = a && a.portDrop; if (!p || !v.carry) return hmiMsg('目前沒有要放到 Port 上的貨');
      if (axis === 'shift') { if (!needManual(v, 'shift')) return; if (v.hoist > 0.05) return hmiMsg('捲揚不在原點，側移不能動'); v.manTouched = true; v.man.shift = p.lat || 0; return hmiMsg('側移移到 Port 上方中…'); }
      if (!needManual(v, 'hoist')) return;
      const why = holdBlock(v, 'hoist', 1); if (why) return hmiMsg(why);
      v.manTouched = true; v.man.hoist = hoistDepth(p); return hmiMsg('捲揚下降中：把 FOUP 放到 Port 上…');
    }
    case 'reboot': {                                                    // 天車斷電重啟：約 15 秒後控制器重新開機、連線
      if (!a || a.info.code !== 'E-109') return hmiMsg('目前不需要重啟');
      if (v.rebootUntil > simTime) return hmiMsg('重啟中，等控制器開機…');
      v.rebootUntil = simTime + 15; a.rebooted = true; log(`🔌 ${v.id} 斷電重啟`);
      return hmiMsg('天車斷電重啟中（約 15 秒），開機連線後再按「警報清除」');
    }
    case 'chk': {                                                       // 走行中異常：人員到現場檢查（走行輪、開蓋、碰撞感測器）
      if (!a) return hmiMsg('目前沒有異常');
      if (!v.manual) return hmiMsg('要先按「警報清除」（天車切手動）');
      (a.checks = a.checks || {})['chk:' + axis] = true; v.manTouched = true;
      return hmiMsg(`已確認：${STEP_TXT['chk:' + axis]}`);
    }
    case 'foreign': {                                                   // 人員到 Port 旁檢查 FOUP：拿掉手機、筆等異物
      if (!a) return hmiMsg('目前沒有異常');
      if (!v.manual) return hmiMsg('要先按「警報清除」（天車切手動）');
      const f = a.foreignObj; a.foreignChecked = true; v.manTouched = true;
      if (f && f.foreign) { const n = f.foreign.name; removeForeign(f); log(`🧑‍🔧 ${v.id} 人員拿掉 ${f.id} 上的${n}`); return hmiMsg(`已拿掉 FOUP 上的${n}。接著夾爪開極限 → 捲揚、側移回原點 → 歸原點`); }
      return hmiMsg('已檢查：FOUP 上沒有異物、已擺正。接著夾爪開極限 → 捲揚、側移回原點 → 歸原點');
    }
    case 'push': {
      if (!a || !a.homeFailed) return hmiMsg('只有「歸原點失敗、天車無法復歸」時才需要推車');
      const miss = NO_RECOVER.filter(s => s !== 'push' && !stepDone(v, a, s));
      if (miss.length) return hmiMsg(`還不能推車，還沒完成：${STEP_TXT[miss[0]]}`);
      if (v.job) { const j = v.job, i = jobs.indexOf(j); if (j.to.reserved) j.to.reserved = false; if (j.from.e84 === v) j.from.e84 = null; if (j.to.e84 === v) j.to.e84 = null;
        if (j.foup.port) j.foup.state = 'ready'; j.foup.job = null; if (i >= 0) jobs.splice(i, 1); log(`✕ ${v.id} 無法復歸，取消 ${j.foup.id} 的搬運（重新派車）`); }
      v.job = null; v.op = null; v.state = 'idle'; v.route = []; v.target = null; v.guard = v.carry ? 0 : 1; v.claw = 0;
      v.manual = false; v.man = {}; v.manTouched = false; v.offline = true; v.pushed = true;
      a.manualFixed = true; clearAlarm(a); requestMaint(v, 'repair');
      log(`🧑‍🔧 ${v.id} 無法復歸：人員把天車推往維修區（天車已下線）`);
      return hmiMsg('推車中：人員慢慢把天車推到維修區，後面的車跟在後面。修好回到軌道後仍是下線，確認後再切上線');
    }
    case 'hand': {                                                    // hand:need（前後手一起）、hand:f:up、hand:r:down…
      if (!needManual(v, 'walk')) return;
      handInit(v); if (v.handSw) return hmiMsg('換手中，等它完成');
      const which = axis === 'need' ? 'both' : axis, to = axis === 'need' ? (v.handNeed || 'up') : act.split(':')[2];
      const [fc, rc] = bogieInCurve(v);
      if ((which !== 'r' && fc) || (which !== 'f' && rc)) return hmiMsg(`${(which !== 'r' && fc) ? '前車' : '後車'}在彎道內，不能換手`);
      const nm = which === 'f' ? '前手' : which === 'r' ? '後手' : '前、後手';
      if (which === 'both' ? handsAre(v, to) : v[which === 'f' ? 'hf' : 'hr'] === to) return hmiMsg(`${nm}已經是${handName(to)}`);
      v.handSw = { to, t: HAND_TIME, which }; v.manTouched = true; return hmiMsg(`${nm}換手中 → ${handName(to)}`);
    }
    case 'offline': setOffline(v, true); return renderHmi();
  }
}
const AXIS_NAME = { walk: '走行', hoist: '捲揚', shift: '側移', rot: '旋轉', claw: '夾爪', all: '各軸' };

// 切自動：檢查排除步驟都做完、各軸在原點，才讓天車恢復
function hmiAuto(v, a) {
  if (!v.manual && !a) return hmiMsg('已經是自動模式');
  if (v.estop) return hmiMsg('緊急停止還沒解除');
  if (v.homing) return hmiMsg('歸原點還在進行，等它完成');
  { const [fc, rc] = bogieInCurve(v); if (fc || rc) return hmiMsg(`${fc ? '前車' : '後車'}在彎道內，不能切上線／切自動（先用走行寸動把車移出彎道）`); }
  if (a) {
    if (a.homeFailed) return hmiMsg('原點失敗、天車無法復歸，不能切上線。請清貨後「推車」送維修區');
    const miss = recList(a).filter(s => s !== 'auto' && s !== 'online' && !stepDone(v, a, s));
    if (miss.length) return hmiMsg(`還不能切自動，還沒完成：${STEP_TXT[miss[0]]}`);
  }
  if (!v.servo.walk || !v.servo.hoist || !v.servo.shift) return hmiMsg('有軸的伺服是 Off，請先全部 On');
  const transferring = TRANSFERRING.includes(v.state);
  const tp = transferPort(v);
  // HO_AVBL 沒恢復也可以先賦歸天車（Load Port 由設備工程師復歸）；切上線後重新交握，等不到 HO 就逾時回原儲位
  if (v.manTouched || !transferring) {
    if (!ON_HOME(v)) return hmiMsg('捲揚／側移不在原點，請先按「歸原點」');
    if (!transferring && v.carry && v.guard > 0.01) return hmiMsg('車上有貨，防墜要先「伸出」托住（或按歸原點）');
    if (!transferring && !v.carry && v.guard < 0.99) return hmiMsg('空車時防墜要「收合」（或按歸原點）');
  }
  if (a) { a.manualFixed = true; clearAlarm(a); }
  if (transferring && v.manTouched) {                                   // 各軸被動過：取放貨從頭再做一次
    if (v.carry && v.op === 'pick') v.state = 'guardClose';            // 已經夾到貨：直接收尾、去放貨
    else {
      v.claw = v.carry ? 1 : 0;
      if (e84Port(tp)) { v.state = 'e84'; v.timer = 0; v.e84Wait = 0; tp.e84 = v; }   // 機台 Load Port：重新做一次 E84 交握
      else v.state = 'guardOpen';
    }
  }
  if (v.target) { const target = v.target; const plan = planRoute(v, target.seg, target.d); if (plan.route === null) return hmiMsg('無法重新規劃自動路線'); v.route = plan.route; } else v.route = [];
  v.manual = false; v.manTouched = false; v.man = {}; v.standby = simTime + ONLINE_STANDBY;   // 剛上線：先白燈待機，再接任務
  log(`🛠 ${v.id} 切自動，恢復運行${transferring ? '（重新執行取放貨）' : ''}`);
  hmiMsg('已切自動，天車恢復運行 ✔');
}

// ---------- 畫面 ----------
function openHmi(v, tab) {
  hmiV = v || hmiV || vehicles[0]; hmiInit(hmiV); hmiTab = hmiAllowedTab(tab) ? (tab || 'main') : 'main'; hmiLoginOpen = false;
  document.getElementById('hmi').style.display = 'flex'; hmiMsgText = ''; renderHmi();
}
function closeHmi() { hmiLoginOpen = false; if (hmiV && hmiV.detailMove) detailStop(hmiV, '視窗已關閉，動作停止'); document.getElementById('hmi').style.display = 'none'; hmiV = null; }
const f1 = x => (Math.round(x * 10) / 10).toFixed(1);
function hmiData(v) {
  const p = v.group.position, a = vAlarm(v), j = v.job;
  return {
    a, code: a && !a.codeCleared ? a.info.code : '0',
    status: vehicleDiagnosis(v).title,
    cmd: j ? `T${String(j.id).padStart(6, '0')}` : '—', step: stateText(v), mode: vehicleMode(v),
    from: j ? j.from.name : '—', to: j ? j.to.name : '—', moveTo: v.target ? `${10000 + v.target.seg.to.id}` : '—', lot: j ? j.foup.id : '—',
    run: v.v > 0.02 ? 'moving' : 'stop', addr: 10000 + v.seg.to.id, sect: 1000 + v.seg.id, dist: Math.round(v.d * 1000),
    claw: v.claw > 0.99 ? (v.carry ? '閉極限（有貨）' : '閉極限') : v.claw < 0.01 ? '開極限' : a && a.clawUnknown && !(v.man && v.man.claw !== undefined) && !v.homing ? '狀態不明' : '動作中', carry: v.carry ? v.carry.id : 'none',
    barcode: f1(v.seg.id * 1000 + v.d * 100), enc: f1((((v.odo || 0) - (v.encZero || 0)) * 100) % 100000), x: f1(p.x * 1000), y: f1(p.z * 1000),
  };
}
const fld = (label, val, cls = '') => `<div class="hf"><span>${label}</span><b class="${cls}">${val}</b></div>`;
// 寸動按鈕：按住才動、放開就停（data-hold）；導覽示範用 click()（data-a）時改成動一小段
const holdBtns = (v, ax, list) => list.map(([d, n]) => `<button class="hold ${v.man && v.man.hold && v.man.hold.ax === ax && v.man.hold.dir === d ? 'holding' : ''}" data-hold="${ax}:${d}" data-a="jog:${ax}:${d}" title="按住移動，放開停止">${n}</button>`).join('');
function axisRow(v, ax, name, pos, spd, code, btns) {
  const hk = v.homing && v.homing.q[0] && v.homing.q[0].k;
  const busy = (v.man && ((ax === 'walk' && !!v.man.jog) || v.man[ax] !== undefined || (v.man.hold && v.man.hold.ax === ax))) || hk === ax || (ax === 'walk' && hk === 'enc');
  return `<tr><th>${name}</th>
    <td><button class="svl ${v.servo[ax] ? 'on' : 'off'}" data-a="servo:${ax}:${v.servo[ax] ? 'off' : 'on'}" title="伺服：正常是綠色 On；只有這一軸伺服異常（跳脫）才會自己變紅色 Off，清完警報再按 On">${v.servo[ax] ? 'On' : 'Off'}</button></td>
    <td class="num">${pos}</td><td class="num">${spd}</td><td><b class="code ${code !== '0' ? 'bad' : ''}">${code}</b></td>
    <td class="ops">${btns}</td><td><span class="done ${busy ? '' : 'ok'}">${busy ? '動作中' : '完成'}</span></td></tr>`;
}
function vehicleSvg(d, v) {
  const warn = d.a ? `<g transform="translate(18,92)"><path d="M28 0 L56 50 L0 50 Z" fill="#ef4444"/><text x="28" y="42" fill="#fff" font-size="34" font-weight="700" text-anchor="middle">!</text></g>` : '';
  const wifi = commOk(v) ? `<g transform="translate(125,186)" fill="none" stroke="#22c55e" stroke-width="6" stroke-linecap="round"><path d="M0 0 Q30 -26 60 0"/><path d="M12 12 Q30 -2 48 12"/><circle cx="30" cy="22" r="4" fill="#22c55e"/></g>`
    : `<g transform="translate(125,180)"><text x="30" y="22" fill="#ef4444" font-size="26" text-anchor="middle">📶✕</text></g>`;
  const gear = TRANSFERRING.includes(v.state) || (v.man && Object.keys(v.man).length) ? `<g transform="translate(232,128)"><circle r="18" fill="none" stroke="#3b82f6" stroke-width="9" stroke-dasharray="7 5"/><circle r="6" fill="#3b82f6"/></g>` : '';
  const man = v.manual ? `<text x="155" y="30" font-size="15" fill="#b45309" text-anchor="middle" font-weight="700">MANUAL</text>` : '';
  return `<svg viewBox="0 0 310 240" class="vsvg"><rect x="70" y="40" width="170" height="16" rx="5" fill="#cbd5e1" stroke="#94a3b8"/>
    <rect x="125" y="22" width="60" height="20" fill="#e2e8f0" stroke="#94a3b8"/>
    <path d="M80 56 h150 v120 q0 18 -18 18 h-114 q-18 0 -18 -18 z" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>
    <path d="M80 56 h150 v10 h-150 z" fill="#facc15"/><rect x="100" y="80" width="110" height="${16 + Math.min(70, v.hoist * 25)}" fill="#e5e7eb" stroke="#cbd5e1"/>
    <rect x="${130 + v.shift * 30}" y="${96 + Math.min(70, v.hoist * 25)}" width="50" height="8" fill="#334155"/>
    ${v.carry ? `<rect x="${133 + v.shift * 30}" y="${104 + Math.min(70, v.hoist * 25)}" width="44" height="34" rx="4" fill="#64748b"/>` : ''}
    ${man}${warn}${wifi}${gear}</svg>`;
}
// 更新既有 DOM，保留按鈕、滑鼠 hover、捲動與展開狀態。
function patchHmiNode(oldNode, fresh) {
  if (oldNode.nodeType !== fresh.nodeType || oldNode.nodeName !== fresh.nodeName ||
      (oldNode.nodeType === 1 && ['id', 'data-a', 'data-tab', 'data-hold'].some(k => oldNode.getAttribute(k) !== fresh.getAttribute(k)))) {
    oldNode.replaceWith(fresh.cloneNode(true)); return;
  }
  if (oldNode.nodeType !== 1) {
    if (oldNode.nodeValue !== fresh.nodeValue) oldNode.nodeValue = fresh.nodeValue;
    return;
  }
  const keepOpen = oldNode.tagName === 'DETAILS';
  for (const a of Array.from(oldNode.attributes)) {
    if (!(keepOpen && a.name === 'open') && !fresh.hasAttribute(a.name)) oldNode.removeAttribute(a.name);
  }
  for (const a of Array.from(fresh.attributes)) {
    if (!(keepOpen && a.name === 'open') && oldNode.getAttribute(a.name) !== a.value) oldNode.setAttribute(a.name, a.value);
  }
  patchHmiChildren(oldNode, fresh);
  if (oldNode.tagName === 'SELECT' && oldNode.value !== fresh.value) oldNode.value = fresh.value;
}
function patchHmiChildren(parent, fresh) {
  const nodes = Array.from(fresh.childNodes);
  for (let i = 0; i < nodes.length; i++) {
    if (parent.childNodes[i]) patchHmiNode(parent.childNodes[i], nodes[i]);
    else parent.appendChild(nodes[i].cloneNode(true));
  }
  while (parent.childNodes.length > nodes.length) parent.lastChild.remove();
}
function patchHmiMarkup(el, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  patchHmiChildren(el, template.content);
}
function renderHmi() {
  const el = document.getElementById('hmi'); if (!el || el.style.display === 'none' || !hmiV) return;
  if (hmiLoginOpen && el.querySelector('.hlogin') && !hmiLoginRefresh) return;
  if (!hmiLoginRefresh && (hmiHold || (document.activeElement && document.activeElement.closest('#hmi input, #hmi select')))) return;
  const v = hmiV; if (!vehicles.includes(v)) return closeHmi();
  const d = hmiData(v), a = d.a, t = Math.floor(simTime);
  const time = `${String(Math.floor(t / 3600)).padStart(2, '0')}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  const sel = `<select id="hmiSel">${vehicles.map(u => `<option ${u === v ? 'selected' : ''}>${u.id}</option>`).join('')}</select>`;
  if (!hmiAllowedTab(hmiTab)) hmiTab = 'main';
  let body = '';
  if (hmiTab === 'main') {
    body = `<div class="hmain"><div class="hbox"><h5>天車上位命令狀態</h5>${fld('上位命令 ID', d.cmd)}${fld('狀態', d.status, 'w')}${fld('步驟', d.step, 'w')}${fld('模式', d.mode, v.manual ? 'w red' : 'w red')}
      ${fld('從', v.seg.from.id + 10000)}${fld('取貨站', d.from)}${fld('移動到', d.moveTo)}${fld('放貨站', d.to)}${fld('目標貨物 ID', d.lot)}
      <h5>天車回傳狀態</h5>${fld('走行狀態', d.run, 'w')}${fld('Address', d.addr)}${fld('Section', d.sect)}${fld('Distance', d.dist)}${fld('夾爪狀態', d.claw, 'w')}${fld('山形上下手', v.handSw ? '換手中' : `前${handName(v.hf)}／後${handName(v.hr)}`, 'w')}${fld('前車／後車', (([fc, rc]) => `${fc ? '入彎' : '直線'}／${rc ? '入彎' : '直線'}`)(bogieInCurve(v)), 'w')}${fld('實際貨物 ID', d.carry)}${e84Panel(v)}</div>
      <div class="hpic">${vehicleSvg(d, v)}</div>
      <div class="hcol"><button class="estop ${v.estop ? 'on' : ''}" data-a="estop"><span>${v.estop ? '解除急停' : 'EMERGENCY STOP'}</span></button>
      ${vehicleStatusPanel(v)}<div class="hbox"><h5>天車實際運行資訊</h5>${fld('軟體版本', '教學版 1.0')}${fld('Barcode', d.barcode)}${fld('Encoder', d.enc)}${fld('X 座標', d.x)}${fld('Y 座標', d.y)}${fld('Section ID', d.sect)}${fld('Address ID', d.addr)}${fld(COMM_MODE === 'mesh' ? 'Mesh 連線' : '連線 AP', v.ap ? (COMM_MODE === 'mesh' ? `${v.ap.id}（${v.meshHops} 跳、${Math.round(v.meshLat || 0)} ms）` : v.ap.id) : '—')}</div></div></div>`;
   } else if (hmiTab === 'records') {
    body = `<div class="hrecordlayout">${hmiRecords(v)}<div class="hcol"><button class="estop ${v.estop?'on':''}" data-a="estop"><span>${v.estop?'解除急停':'EMERGENCY STOP'}</span></button><div class="hbox"><h5>天車實際運行資訊</h5>${fld('Barcode',d.barcode)}${fld('Encoder',d.enc)}${fld('Section ID',d.sect)}${fld('Address ID',d.addr)}</div></div></div>`;
  } else if (hmiTab === 'detail') {
    body = renderDetail(v, d);
  } else if (hmiTab === 'quick') {
    const ac = AXIS_OF_CODE[a && a.info.code], code = ax => ac === ax ? d.code : '0';
    const io = [['IN-08 在席檢知', !!v.carry], ['IN-07 過物檢知', false], ['IN-06 吊帶張力 1', !(a && a.info.code === 'E-203')], ['IN-05 吊帶張力 2', true], ['IN-04 吊帶張力 3', true],
      ['IN-02 夾爪閉極限', v.claw > 0.99], ['IN-03 夾爪開極限', v.claw < 0.01], ['前車入彎', bogieInCurve(v)[0]], ['後車入彎', bogieInCurve(v)[1]], ['前手上手', v.hf === 'up' && !(v.handSw && v.handSw.which !== 'r')], ['前手下手', v.hf === 'down' && !(v.handSw && v.handSw.which !== 'r')], ['後手上手', v.hr === 'up' && !(v.handSw && v.handSw.which !== 'f')], ['後手下手', v.hr === 'down' && !(v.handSw && v.handSw.which !== 'f')], ['IN-01 偏擺檢知', false], ['前防墜收合', v.guard > 0.99], ['前防墜伸出', v.guard < 0.01], ['後防墜收合', v.guard > 0.99], ['後防墜伸出', v.guard < 0.01]];
    body = `<div class="hquick"><div>
      <table class="axt"><tr><th>軸</th><th>伺服</th><th>目前位置</th><th>速度</th><th>異常碼</th><th>操作</th><th></th></tr>
      ${axisRow(v, 'walk', '走行', d.enc, f1(v.v * 1000), code('walk'), holdBtns(v, 'walk', [[1, '前進'], [-1, '後退']]))}
      ${axisRow(v, 'hoist', '捲揚', f1(-v.hoist * 1000), f1(v.man && v.man.hoist !== undefined ? 450 : 0), code('hoist'), `<button data-a="home:hoist">原點</button>` + holdBtns(v, 'hoist', [[1, '下降'], [-1, '上升']]))}
      ${axisRow(v, 'shift', '側移', f1(v.shift * 1000), f1(v.man && v.man.shift !== undefined ? 300 : 0), code('shift'), `<button data-a="home:shift">原點</button>` + holdBtns(v, 'shift', [[1, '左移'], [-1, '右移']]))}
      ${axisRow(v, 'rot', '旋轉', f1((v.rot || 0) * 1000), '0', '0', `<button data-a="jog:rot:0">原點</button>` + holdBtns(v, 'rot', [[1, '左旋'], [-1, '右旋']]))}
      ${axisRow(v, 'claw', '夾爪', v.claw > 0.99 ? '閉極限' : v.claw < 0.01 ? '開極限' : f1(-v.claw * 3000), '0', code('claw'), `<button data-a="claw:open">開極限</button><button data-a="claw:close">閉極限</button>`)}
      ${handRows(v)}
      <tr><th>防墜</th><td colspan="4" class="mut">${v.guard < 0.01 ? '伸出（托住）' : v.guard > 0.99 ? '收合' : '動作中'}</td><td class="ops"><button data-a="guard:out">伸出</button><button data-a="guard:in">收合</button></td><td></td></tr>
      <tr><td colspan="7" class="stopRow"><button data-a="stop">■ 停止所有手動動作</button></td></tr></table>
      <details class="iod"><summary>I/O 感測器</summary><div class="io">${io.map(([n, on]) => `<div class="${on ? 'on' : ''}"><span>${n}</span></div>`).join('')}</div></details></div>
      <div class="hcol">${vehicleStatusPanel(v)}${recoveryBox(v, a)}<button class="estop small ${v.estop ? 'on' : ''}" data-a="estop"><span>${v.estop ? '解除急停' : 'E-STOP'}</span></button></div></div>`;
  } else body = `<div class="hempty">教學版沒有開放這個畫面。現場異常排除請用「快速操作」。</div>`;
  const tabs = [['main', '主畫面'], ['quick', '快速操作（異常排除）'], ['detail', '詳細操作'], ['records', '系統紀錄']].filter(([k]) => hmiAllowedTab(k));
  patchHmiMarkup(el, `<div class="hwin gpcad" style="${hmiPos ? `left:${hmiPos[0]};top:${hmiPos[1]};transform:none` : ''}"><div class="hhead">
      <div class="hid">車號 <b class="no">${v.id}</b>${sel}</div>
      <div class="big ${a && !a.codeCleared ? 'alarm' : v.manual ? 'manualstate' : ''}">${a && !a.codeCleared ? '異常' : v.manual && !v.homing ? '手動待機' : d.status}</div>
      <div class="lamps">
        <div class="lamp ${v.homing ? 'blinkL' : ON_HOME(v) ? '' : 'dim'}" title="指示燈：全軸在原點時亮綠燈；歸原點中閃爍"><i></i><b>原點</b></div>
        <div class="lamp ${v.handSw ? 'blinkL man' : v.manual ? 'man' : ''}" title="指示燈：山形上手／下手（黃＝手動模式）"><i></i><b>${v.handSw ? '換手中' : handShort(v)}</b><small>山形</small></div>
        <div class="lamp ${commOk(v) ? '' : 'off'}" title="指示燈：跟控制系統連線正常時亮綠燈"><i></i><b>連線</b></div></div>
      <button class="huser ${hmiUser ? 'in' : ''}" data-a="login" title="人員登入"><span class="hav"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4.2"/><path d="M3.5 21c.8-4.6 4.2-7 8.5-7s7.7 2.4 8.5 7z"/></svg><em>${hmiUser ? '🔓' : '🔒'}</em></span><span class="hun">${hmiUser || 'No User'}</span></button><button class="hclose" id="hmiClose" title="關閉">✕</button></div>
    <div class="htool">
      <span class="tg">模式</span><button data-a="manual" ${v.manual ? 'disabled' : ''}>天車切手動</button><button data-a="auto" ${!v.manual && !a ? 'disabled' : ''}>天車切自動</button>
      <span class="sep"></span><span class="tg">派送模式</span><button data-a="offline" ${v.offline ? 'disabled' : ''}>AutoLocal</button><button data-a="online" ${v.offline || v.manual || a ? '' : 'disabled'}>AutoRemote</button>
      <button data-a="opPause" ${v.operatorPause ? 'disabled' : ''}>操作暫停</button><button data-a="opContinue" ${v.operatorPause ? '' : 'disabled'}>解除操作暫停</button>
      <button data-a="remove" ${v.installed === false ? 'disabled' : ''}>移除派送</button><button data-a="install" ${v.installed === false ? '' : 'disabled'}>安裝派送</button>
      <span class="sep"></span><button data-a="find">尋車</button><select id="hmiFoup" class="${v.homeFoup ? '' : 'unset'}" title="歸原點前要選：夾爪上有沒有 FOUP（要跟實際一樣，不一致不能歸原點）"><option value="" ${v.homeFoup ? '' : 'selected'}>FOUP：請選擇</option><option value="yes" ${v.homeFoup === 'yes' ? 'selected' : ''}>有 FOUP</option><option value="no" ${v.homeFoup === 'no' ? 'selected' : ''}>無 FOUP</option></select><button data-a="home:all">歸原點</button>
      <span class="hinfo">IP 10.0.1.${10 + vehicles.indexOf(v)}（示意）· ${time}</span></div>
    <div class="htabs">${tabs.map(([k, n]) => `<button data-tab="${k}" class="${hmiTab === k ? 'cur' : ''}">${n}</button>`).join('')}</div>
    <div class="hbody">${body}</div>
    <div class="hmsg"><span>🔔</span><div>${v.homing ? `⟳ 歸原點中（${v.homing.i + 1}／${v.homing.n}）：${v.homing.label || ''}` : hmiMsgText || (a ? `${a.info.code} ${a.info.title}` : '')}</div><button data-a="clear" class="aclr">警報清除</button></div>
    ${hmiLoginDialog()}</div>`);
}
// 事件綁在外框上（畫面每 0.25 秒重畫，按鈕會換新）；滑鼠按著或下拉選單打開時先不重畫，免得按不到
let hmiHold = false, hmiPos = null;
{
  const el = document.getElementById('hmi');
  el.addEventListener('pointerdown', () => { hmiHold = true; });
  window.addEventListener('pointerup', () => { if (hmiHold) setTimeout(() => { hmiHold = false; }, 50); });
  el.addEventListener('keydown', e => {
    if (hmiLoginOpen && e.key === 'Enter' && !e.isComposing && e.target.closest('.hlogin input')) {
      e.preventDefault(); e.stopPropagation(); hmiLoginAction('login:submit');
    }
  });
  el.addEventListener('click', e => {
    const b = e.target.closest('[data-a],[data-tab],#hmiClose'); if (!b || b.disabled) return;
    if (b.id === 'hmiClose') return closeHmi();
    if (b.dataset.tab) { if (!hmiAllowedTab(b.dataset.tab)) return; hmiTab = b.dataset.tab; hmiHold = false; return renderHmi(); }
    if (b.dataset.hold && e.detail > 0) return;                         // 真的滑鼠點：已經由按住／放開處理
    hmiHold = false; hmiAct(b.dataset.a);
  });
  // 按住寸動按鈕才動，放開（或滑鼠離開視窗）就停
  el.addEventListener('pointerdown', e => {
    const b = e.target.closest('[data-hold]'); if (!b || b.disabled || !hmiV || e.button > 0) return;
    e.preventDefault(); const [ax, dir] = b.dataset.hold.split(':'); hmiHoldStart(hmiV, ax, +dir); hmiHold = false;
  });
  const stopHold = () => { const v = hmiV; if (v && v.man && v.man.hold) { v.man.hold = null; renderHmi(); } };
  window.addEventListener('pointerup', stopHold); window.addEventListener('pointercancel', stopHold); window.addEventListener('blur', stopHold);
  // 拖曳標題列可以移動視窗（讓出畫面看天車）
  let drag = null;
  el.addEventListener('pointerdown', e => { if (e.target.closest('.hhead') && !e.target.closest('button,select')) { const w = el.querySelector('.hwin').getBoundingClientRect(); drag = [e.clientX - w.left, e.clientY - w.top]; } });
  window.addEventListener('pointermove', e => { if (!drag) return; const w = el.querySelector('.hwin'); w.style.left = (e.clientX - drag[0]) + 'px'; w.style.top = (e.clientY - drag[1]) + 'px'; w.style.transform = 'none'; hmiPos = [w.style.left, w.style.top]; });
  window.addEventListener('pointerup', () => { drag = null; });
  el.addEventListener('change', e => { if (e.target.id === 'hmiLogFilter') { hmiLogFilter = e.target.value; eventPage=0; e.target.blur(); renderHmi(); } if (e.target.id === 'hmiFoup' && hmiV) { hmiV.homeFoup = e.target.value; hmiMsg(e.target.value ? `歸原點設定：${e.target.value === 'yes' ? '有' : '無'} FOUP` : ''); e.target.blur(); renderHmi(); } if (e.target.id === 'hmiSel') { if (hmiV && hmiV.detailMove) detailStop(hmiV, '切換車輛，動作停止'); eventPage=0; hmiV = vehicles.find(u => u.id === e.target.value); hmiInit(hmiV); hmiMsgText = ''; e.target.blur(); renderHmi(); } });
}
// E84 訊號燈：天車送出的、機台送來的（教學用，照目前的取放步驟推算）
// Port 現在能不能收貨／出貨（Load Port 在 Auto、HO_AVBL ON，而且 Port 空的或貨做完了）；READY 燈本身只在交握時亮
function portReadyLamp(p, op) {
  if (!e84Port(p) || !hoAvbl(p)) return 0;
  const busy = f => ['docking', 'processing', 'undocking'].includes(f.state);   // 對接、加工、退出中都不能取
  if (op === 'pick') return p.foup && !busy(p.foup) ? 1 : 0;
  if (op === 'drop') return p.foup ? 0 : 1;
  return !p.foup || !busy(p.foup) ? 1 : 0;
}
function e84Signals(v) {
  const p = transferPort(v), atMachine = e84Port(p) && (v.state === 'e84' || TRANSFERRING.includes(v.state));
  const S = { VALID: 0, CS_0: 0, TR_REQ: 0, BUSY: 0, COMPT: 0, L_REQ: 0, U_REQ: 0, READY: 0, HO_AVBL: e84Port(p) ? +hoAvbl(p) : 0, ES: 1 };
  // READY 照 SEMI E84：交握時收到天車的 TR_REQ 才打開（待命時機台端只亮 HO_AVBL、ES、PWR）
  if (!atMachine) return { S, p: atMachine ? p : null };
  const st = v.state, req = v.op === 'pick' ? 'U_REQ' : 'L_REQ', k = v.state === 'e84' ? Math.floor(v.timer / E84_TIME * 4) : 9;
  if (st === 'guardClose') { S.READY = 0; return { S, p }; }                          // 交握已經結束（VALID、COMPT、CS_0 都關了），天車只是在放下防墜板
  if (st === 'e84end') { S.VALID = S.CS_0 = S.COMPT = 1; S.READY = v.timer < E84_END_TIME / 2 ? 1 : 0; return { S, p }; }
  if (k >= 0) S.VALID = S.CS_0 = 1;
  if (k >= 1 && S.HO_AVBL) S[req] = 1;
  if (k >= 2 && S.HO_AVBL) S.TR_REQ = 1;
  if (k >= 3 && S.HO_AVBL) S.READY = 1;
  if (st !== 'e84') { S.BUSY = v.fault ? 0 : 1; if ((st === 'raise' || st === 'shiftIn' || st === 'guardClose')) S[req] = 0; }
  return { S, p };
}
function e84Panel(v) {
  const { S, p } = e84Signals(v), lamp = (n, on, bad) => `<span class="e84l ${on ? 'on' : ''} ${bad ? 'bad' : ''}">${n}</span>`;
  if (!p) return `<h5>E84 訊號</h5><div class="mut">不在機台 Load Port 取放貨（STB 儲格不用交握）</div>`;
  return `<h5>E84 訊號（${p.name}）</h5><div class="e84g"><b>天車→機台</b>${['VALID', 'CS_0', 'TR_REQ', 'BUSY', 'COMPT'].map(n => lamp(n, S[n])).join('')}</div>
    <div class="e84g"><b>機台→天車</b>${lamp('PWR', true)}${lamp('HO_AVBL', S.HO_AVBL, !S.HO_AVBL)}${lamp('READY', S.READY)}${lamp('L_REQ', S.L_REQ)}${lamp('U_REQ', S.U_REQ)}${lamp('ES', S.ES, !S.ES)}</div>`;   // ES：訊號 ON＝沒有急停，燈平常就亮；急停時熄滅
}
// 選賦歸方式（可選）：按了只是讓旁邊提示那個流程的動作；不按也可以直接操作各軸（夾爪閉極限＝夾起來、降到 Port 上開爪＝放貨）
function cargoTip(v, a, must) {
  if (stepDone(v, a, 'homeall') || v.homing) return '';
  const rec = recRecord(v);
  const btns = v.carry
    ? `<div class="cg"><b>無貨賦歸：</b>${TRANSFERRING.includes(v.state) ? `<button data-a="cargo:port" class="${a.portDrop ? 'sel' : ''}">清貨放到機台上</button>` : ''}<button data-a="cargo:cart">清貨放到推車</button></div>${must ? '' : `<div class="cg"><b>有貨賦歸：</b><button data-a="cargo:keep" class="${a.mode === 'cargo' ? 'sel' : ''}">不清貨，貨留在車上</button></div>`}`
    : canLift(v, a) ? `<div class="cg"><b>有貨賦歸：</b><button data-a="cargo:lift">夾起來帶走</button></div><div class="cg"><b>無貨賦歸：</b><button data-a="cargo:none" class="${a.mode === 'nocargo' ? 'sel' : ''}">不夾貨</button></div>` : '';
  const flow = a.portDrop && v.carry ? `目前選擇：清貨放到 ${a.portDrop.name} → ${dropHint(v, a.portDrop)}`
    : a.mode === 'cargo' ? '目前選擇：有貨賦歸 → 夾爪確認閉極限 → 捲揚回原點把貨拉上天車 → 側移回原點 → 歸原點（選有 FOUP）→ 切上線'
    : a.mode === 'nocargo' ? '目前選擇：無貨賦歸 → 夾爪開極限 → 捲揚、側移回原點 → 歸原點（選無 FOUP）→ 切上線'
    : '可以先選一種，旁邊會提示這個流程的動作；不選也可以直接操作（夾爪閉極限＝把貨夾起來，FOUP 降到 Port 上再開爪＝放貨）';
  if (!btns && !rec && !a.mode) return '';
  return `<li class="opt">💡 選賦歸方式（可選）${rec ? `<div class="mut rr">📋 ${rec}</div>` : ''}${btns}<div class="mut rr">${flow}</div>${must ? `<div class="must">⚠ 一定要清貨（無貨賦歸）：${must}</div>` : ''}</li>`;
}
function recoveryBox(v, a) {
  if (!a) return `<div class="hbox rec"><h5>異常排除步驟</h5><p class="mut">這台車目前沒有異常。<br>想練習的話：按 EMERGENCY STOP，或在異常分頁勾「隨機自動發生」、觸發其他異常，再回來這裡排除。</p></div>`;
  if (a.autoRec) return `<div class="hbox rec"><h5>${a.info.code} 自動復歸中…</h5><div class="mut">${a.info.title}</div><p>天車正在自己重試（約 ${Math.ceil(a.autoRec.t)} 秒）。<br>成功的話會自己繼續跑；失敗才需要人工復歸。</p></div>`;
  const steps = recList(a), must = cargoMust(v, a);
  let next = true;
  return `<div class="hbox rec"><h5>人工復歸步驟：${a.info.code}</h5><div class="mut">${a.info.title}${a.noAutoRec ? '（這類異常不會自動復歸）' : a.autoRecFailed ? '（自動復歸失敗）' : ''}</div>${a.type === 'vehicle' && v.carry ? `<div class="mut">🟧 車上有貨（${v.carry.id}）：有貨賦歸，貨留在車上，切上線後繼續送</div>` : ''}<ol>${steps.map(s => {
    if (s === 'cargo') return cargoTip(v, a, must);                      // 可選：不算在步驟裡，也不擋
    const ok = stepDone(v, a, s), cur = !ok && next; if (cur) next = false;
    const extra = s === 'confirm' && !ok ? ` <button data-a="confirm">確認</button>`
      : s === 'reboot' && !ok ? (v.rebootUntil > simTime ? ` <span class="mut">重啟中…約 ${Math.ceil(v.rebootUntil - simTime)} 秒</span>` : ` <button data-a="reboot">斷電重啟</button>`)
      : s.startsWith('chk:') && !ok ? ` <button data-a="${s}">確認完成</button>`
      : s === 'claw' && !ok && a.portDrop && v.carry ? `<div class="mut rr">📦 ${dropHint(v, a.portDrop)}</div><div class="cg">${dropBtns(v, a.portDrop)}</div>`
      : s === 'claw' && !ok ? (v.carry && must ? '' : ` <button data-a="claw:${v.carry ? 'close' : 'open'}">${v.carry ? '閉極限' : '開極限'}</button>`)
      : s === 'foreign' && !ok ? ` <button data-a="foreign">${a.foreignObj ? `拿掉${a.foreignObj.foreign ? a.foreignObj.foreign.name : '異物'}` : '確認沒有異物、FOUP 擺正'}</button>`
      : s === 'push' && cur ? ` <button data-a="push">開始推車</button>`
      : s === 'hand' && !ok ? ` <button data-a="hand:need">切${handName(v.handNeed || 'up')}</button>` : '';
    const txt = s === 'claw' ? (a.portDrop && v.carry ? `清貨放到 ${a.portDrop.name}：人員操作捲揚下降，把 FOUP 放到 Port 上 → 夾爪切到「開極限」`
      : v.carry && must ? '一定要清貨：先把貨清到機台上或推車（上面的「選賦歸方式」），夾爪再切到「開極限」'
      : v.carry ? '夾爪上有貨：確認夾爪在「閉極限」（FOUP 夾牢）' : '夾爪上沒貨：夾爪切到「開極限」') : STEP_TXT[s];
    return `<li class="${ok ? 'ok' : cur ? 'cur' : ''}">${ok ? '✔' : cur ? '➜' : '・'} ${txt}${extra}</li>`;
  }).join('')}</ol></div>`;
}

;

// ===== hmi_detail.js =====
// 詳細操作：相對位移命令，位置 mm、速度 mm/s、加減速度 mm/s²。
// 旋轉軸僅監視，夾爪沿用既有開閉互鎖（不虛構馬達脈衝或電流）。
const DETAIL_AXES = ['walk', 'hoist', 'shift', 'rot', 'claw'];
const DETAIL_LIMITS = { walk: [300, 10000, 1600], hoist: [450, (H - 1.2) * 1000, 1000], shift: [300, STB_OFFSET * 2000, 800] };
function detailInit(v) {
  hmiInit(v);
  if (!v.detailParams) v.detailParams = Object.fromEntries(['walk','hoist','shift'].map(k => [k, {speed:100, distance:100, accel:200, decel:200}]));
  if (!v.detailStatus) v.detailStatus = {};
}
function detailSample(v, dt) {
  const now = {hoist:v.hoist, shift:v.shift, rot:v.rot || 0, claw:v.claw};
  v.detailVelocity = {};
  if (v.detailSample && dt > 0) for (const ax of ['hoist','shift','rot','claw']) {
    v.detailVelocity[ax] = Math.abs(now[ax] - v.detailSample[ax]) / dt * (ax === 'rot' ? 1 : ax === 'claw' ? 100 : 1000);
  }
  v.detailSample = now;
}
function detailStop(v, reason) {
  if (v.detailMove) { v.detailStatus[v.detailMove.ax] = reason; v.detailMove = null; }
}
function detailPosition(v, ax) {
  if (ax === 'walk') return ((v.odo || 0) - (v.encZero || 0)) * 1000;
  if (ax === 'hoist') return -v.hoist * 1000;
  if (ax === 'shift') return v.shift * 1000;
  return ax === 'rot' ? (v.rot || 0) : v.claw * 100;
}
function detailRead(v, ax) {
  const fields = ['speed','distance','accel','decel'], values = {}, limits = DETAIL_LIMITS[ax];
  for (const k of fields) {
    const el = document.getElementById(`dp-${ax}-${k}`), value = el ? Number(el.value) : v.detailParams[ax][k];
    const max = k === 'speed' ? limits[0] : k === 'distance' ? limits[1] : limits[2];
    if ((el && !el.value.trim()) || !Number.isFinite(value) || value <= 0 || value > max) {
      hmiMsg(`${AXIS_NAME[ax]}：${{speed:'速度',distance:'移動量',accel:'加速度',decel:'減速度'}[k]}請輸入大於 0、且不超過 ${max} 的數字`); return null;
    }
    values[k] = value;
  }
  if (Object.keys(values).some(k=>values[k]!==v.detailParams[ax][k])) eventAdd(v,'修改',`${AXIS_NAME[ax]}：${JSON.stringify(v.detailParams[ax])} → ${JSON.stringify(values)}`);
  v.detailParams[ax] = values; return values;
}
function detailAct(v, act) {
  detailInit(v);
  const [, op, ax, sign] = act.split(':');
  if (op === 'stop') { detailStop(v, '已停止'); return hmiMsg(`${AXIS_NAME[ax]}停止`); }
  if (op !== 'move' || !DETAIL_LIMITS[ax]) return;
  if (!needManual(v, ax)) return;
  if (v.homing || v.handSw || v.detailMove || Object.keys(v.man).some(k => v.man[k])) return hmiMsg('其他手動動作尚未完成，請先停止');
  const dir = Number(sign), why = holdBlock(v, ax, dir);
  if (why) return hmiMsg(why);
  const p = detailRead(v, ax); if (!p) return;
  const distance = p.distance / 1000;
  const end = ax === 'hoist' ? v.hoist + dir * distance : v.shift + dir * distance;
  if ((ax === 'hoist' && (end < 0 || end > H - 1.2)) || (ax === 'shift' && Math.abs(end) > STB_OFFSET)) return hmiMsg('移動量超出軸行程，請減少移動量');
  v.man = {}; v.manTouched = true;
  v.detailMove = {ax, dir, remaining:distance, speed:0, top:p.speed / 1000, accel:p.accel / 1000, decel:p.decel / 1000};
  v.detailStatus[ax] = '動作中';
  log(`🛠 ${v.id} 詳細操作：${AXIS_NAME[ax]}相對移動 ${dir * p.distance} mm`);
  hmiMsg(`${AXIS_NAME[ax]}執行 ${p.distance} mm 相對移動；可按該軸「停止」中止`);
}
function detailTick(v, dt) {
  const m = v.detailMove; if (!m) return;
  const a = vAlarm(v), why = !v.manual ? '已離開手動模式' : v.estop ? '緊急停止' : !v.servo[m.ax] ? '伺服 Off' : a && !a.codeCleared ? '異常停止' : holdBlock(v, m.ax, m.dir);
  if (why) { detailStop(v, why); if (v === hmiV) hmiMsg(why); return; }
  const targetSpeed = Math.min(m.top, Math.sqrt(2 * m.decel * m.remaining));
  const prev = m.speed;
  m.speed += Math.sign(targetSpeed - m.speed) * Math.min(Math.abs(targetSpeed - m.speed), (targetSpeed > m.speed ? m.accel : m.decel) * dt);
  let step = Math.min(m.remaining, (prev + m.speed) * 0.5 * dt);
  if (m.ax === 'walk' && m.dir < 0) {
    const room = manualRearRoom(v);
    if (room + 1e-9 < Math.min(m.remaining, Math.max(step, m.speed * m.speed / (2 * m.decel)))) { detailStop(v, '後方車距不足或已達倒車界限'); if (v === hmiV) hmiMsg('後方車距不足或已達倒車界限'); return; }
    step = manualReverse(v, step);
  } else if (m.ax === 'walk') {
    const {gap, lead} = leaderInfo(v, pathAhead(v, LOOK));
    // 詳細操作遇到前車即停止，不自行越過路權或推動其他車。
    if (Math.min(manualForwardRoom(v), gap - MIN_GAP - 0.05) < Math.max(step, m.speed * m.speed / (2 * m.decel))) {
      detailStop(v, '前方車距或分岔互鎖，已停止'); if (v === hmiV) hmiMsg('前方車距或分岔互鎖，詳細走行已停止'); return;
    }
    advance(v, step); v.odo += step;
    if (a && a.codeCleared) { a.jogDist = (a.jogDist || 0) + step; if (a.jogDist >= 0.3) a.jogged = true; }
  } else if (m.ax === 'hoist' && m.dir > 0 && v.hoist + step >= hoistLow(v)) {   // 碰撞邊界：夾爪／FOUP 碰到下面的東西就停
    const lim = hoistLimit(v); v.hoist = lim.low; v.hv = 0; detailStop(v, '碰到下方物體，停止'); if (v === hmiV) hmiMsg(`捲揚停止：${lim.why}`); return;
  } else { v[m.ax] += m.dir * step; if (m.ax === 'hoist') v.hv = 0; }
  m.remaining = Math.max(0, m.remaining - step);
  if (m.remaining < 1e-7) { detailStop(v, '命令完成'); if (v === hmiV) hmiMsg(`${AXIS_NAME[m.ax]}命令完成`); }
}
// 夾爪狀態（跟快速操作同一套判斷）：到極限才顯示開／閉極限，移動中顯示開爪中／閉爪中
function clawState(v, a) {
  if (v.claw > 0.99) return { text: v.carry ? '閉極限（有貨）' : '閉極限', limit: true };
  if (v.claw < 0.01) return { text: '開極限', limit: true };
  const cmd = v.man && v.man.claw;
  if (cmd !== undefined) return { text: cmd ? '閉爪中' : '開爪中', limit: false };
  if (a && a.clawUnknown && !v.homing) return { text: '狀態不明', limit: false };
  return { text: '動作中', limit: false };
}
function renderDetail(v, d) {
  detailInit(v); const a = vAlarm(v), active = v.detailMove;
  const dirs = {walk:['後退','前進'], hoist:['上升','下降'], shift:['右移','左移']};
  const axes = DETAIL_AXES.map(ax => {
    const p = v.detailParams[ax], limits = DETAIL_LIMITS[ax], busy = active && active.ax === ax;
    const param = (key, label) => `<label>${label}<input id="dp-${ax}-${key}" data-dparam="${ax}:${key}" aria-label="${AXIS_NAME[ax]}${label}" type="number" min="0.1" max="${key === 'speed' ? limits[0] : key === 'distance' ? limits[1] : limits[2]}" step="any" value="${p[key]}" ${active ? 'disabled' : ''}></label>`;
    const code = AXIS_OF_CODE[a && a.info.code] === ax ? d.code : '0';
    const speed = busy ? active.speed * 1000 : ax === 'walk' ? v.v * 1000 : (v.detailVelocity && v.detailVelocity[ax]) || 0;
    const cs = ax === 'claw' ? clawState(v, a) : null;               // 夾爪：狀態直接顯示開極限／閉極限／開爪中…（不顯示「待命」）
    const st = cs ? cs.text : busy ? '動作中' : v.detailStatus[ax] || (ax === 'rot' ? '固定軸' : '待命');
    return `<section class="detail-axis"><div class="da-title"><h5>${AXIS_NAME[ax]}</h5><button class="svl ${v.servo[ax] ? 'on' : 'off'}" data-a="servo:${ax}:${v.servo[ax] ? 'off' : 'on'}">伺服 ${v.servo[ax] ? 'On' : 'Off'}</button><span class="done ${cs ? (cs.limit ? 'ok' : '') : busy ? '' : 'ok'}">${st}</span></div>
    <div class="da-fields">${p ? param('speed','速度 (mm/s)') + param('distance','移動量 (mm)') + param('accel','加速度 (mm/s²)') + param('decel','減速度 (mm/s²)') : `<div class="da-note">${ax === 'rot' ? '本機型旋轉軸固定，僅顯示角度。' : '夾爪使用開／閉極限控制；位置以行程百分比表示。'}</div>`}
    <label>目前位置 (${ax === 'rot' ? 'rad' : ax === 'claw' ? '%' : 'mm'})<output>${f1(detailPosition(v,ax))}</output></label><label>目前速度 (${ax === 'rot' ? 'rad/s' : ax === 'claw' ? '%/s' : 'mm/s'})<output>${f1(speed)}</output></label><label>異常碼<output class="da-code ${code !== '0' ? 'bad' : ''}">${code}</output></label>${cs ? `<label>夾爪狀態<output>${cs.text}</output></label>` : ''}</div>
    <div class="da-actions">${p ? [-1,1].map(dir => `<button data-a="detail:move:${ax}:${dir}" ${active ? 'disabled' : ''}>${dirs[ax][dir > 0 ? 1 : 0]}指定量</button>`).join('') : ax === 'claw' ? '<button data-a="claw:open">開極限</button><button data-a="claw:close">閉極限</button>' : '<button disabled>旋轉固定</button>'}
    ${['hoist','shift'].includes(ax) ? `<button data-a="home:${ax}">回原點</button>` : ''}<button data-a="${busy ? 'detail:stop:' + ax : 'stop'}">停止</button></div></section>`;
  }).join('');
  const io = [['FOUP 在席', !!v.carry],['夾爪開極限',v.claw < .01],['夾爪閉極限',v.claw > .99],['捲揚原點',v.hoist < .005],['側移原點',Math.abs(v.shift)<.002],['防墜伸出',v.guard < .01],['防墜收合',v.guard > .99],['控制系統連線',commOk(v)],['緊急停止',!!v.estop]];
  return `<div class="detail-note">相對移動：輸入參數後按方向鍵，執行指定距離。手動走行支援前進及後退（後退限目前軌道段）；參數僅套用本車手動命令。位置與速度來自模擬。</div><div class="hdetail"><div>${axes}</div><aside><div class="hbox"><h5>台車目前位置</h5>${fld('Barcode',d.barcode)}${fld('Encoder',d.enc)}${fld('X 座標 (mm)',d.x)}${fld('Y 座標 (mm)',d.y)}${fld('Section ID',d.sect)}${fld('Address ID',d.addr)}</div><div class="hbox"><h5>山形上下手</h5><table class="axt">${handRows(v)}</table><h5>防墜</h5><button data-a="guard:out">伸出</button> <button data-a="guard:in">收合</button></div><div class="hbox"><h5>I/O 狀態</h5><div class="detail-io">${io.map(([n,on])=>`<div class="${on?'on':''}"><span>${n}</span><b>${on?'ON':'OFF'}</b></div>`).join('')}</div>${e84Panel(v)}</div><button class="estop ${v.estop?'on':''}" data-a="estop"><span>${v.estop?'解除急停':'EMERGENCY STOP'}</span></button>${recoveryBox(v,a)}</aside></div>`;
}
// 編輯時保留草稿，避免定時重畫吃掉輸入或失去焦點。
document.getElementById('hmi').addEventListener('input', e => {
  if (!e.target.dataset.dparam || !hmiV) return;
  const [ax,key] = e.target.dataset.dparam.split(':'); detailInit(hmiV);
  hmiV.detailParams[ax][key] = e.target.value;
});

;

// ===== ntb.js =====
// NTB 人員投取貨：只有人員取走時 FOUP 才離開系統。
let ntbInCount = 0, ntbOutCount = 0;
const ntbSelected = () => ntbs[Number(document.getElementById('ntbSelect').value) || 0];
// 選站別就好：投貨按鈕自動用該站的投貨座（M 奇數），出庫／取走自動用取貨座（M 偶數）
const ntbInPort = () => ntbSelected().ports.find(p => p.ntbDirection === 'in');
const ntbOutPort = () => ntbSelected().ports.find(p => p.ntbDirection === 'out');
const ntbBusy = p => p.reserved || !!p.e84 || jobs.some(j => j.from === p || j.to === p);
function ntbMessage(message) { document.getElementById('ntbMessage').textContent = message; }
function ntbExportEmpty(p) {
  if (p.ntbDirection !== 'out') return ntbMessage('這是投貨座；請選取貨座下出庫指令');
  if (p.foup || ntbBusy(p) || !usable(p)) return ntbMessage('這個 NTB Port 已佔用、已預約或不可用，請換一格');
  const sources = ports.filter(q => q.owner.type === 'stb' && q.foup && q.foup.empty && !q.foup.job && !q.foup.unreported && usable(q) && routeDist(q,p) < Infinity);
  sources.sort((a,b) => routeDist(a,p) - routeDist(b,p));
  if (!sources.length) return ntbMessage('目前沒有可出庫且可到達本站的空 FOUP');
  const from = sources[0], f = from.foup;
  p.gateAccess = false; p.reserved = true; f.state = 'ready';
  const job = {id:++jobSeq, from, to:p, foup:f, created:simTime, vehicle:null, pri:0};
  f.job = job; jobs.push(job);
  log(`📤 NTB 出庫 ${f.id}：${from.name} → ${p.name}`);
  ntbMessage(`已下出庫指令：${f.id} → ${p.name}，抵達並完成交握後再按「人員取走」`);
}
function ntbTick(dt) {
  for (const station of ntbs) for (const p of station.ports) {
    const open = !ntbBusy(p) && ((p.ntbDirection === 'out' && p.foup && p.foup.state === 'ntbOut') || (p.ntbDirection === 'in' && !p.foup && p.gateAccess));
    const target = open ? 1 : 0;
    p.gate += Math.sign(target-p.gate) * Math.min(Math.abs(target-p.gate), dt/2);
    p.gateMesh.position.y = -p.gate * .82;
    if (p.ntbLed) p.ntbLed.material.emissiveIntensity = p.gate >= .999 ? (p.ntbLedOn || 1.2) : 0;   // 前緣燈條：窗門全開＝綠燈
  }
  // 三色燈塔（用使用者模型時才有）：紅＝異常（站／區段封鎖、光幕被遮斷，閃爍）＞黃＝要人處理（窗門開著、FOUP 等人取走）＞綠＝自動運轉正常
  const blink = Math.sin(performance.now() / 1000 * 6) > 0;
  for (const station of ntbs) {
    if (!station.tower) continue;
    const ps = station.ports;
    const red = ps.some(p => p.owner.down || p.seg.blocked || p.curtain > simTime);
    const yellow = !red && ps.some(p => p.gate > .001 || (p.foup && p.foup.state === 'ntbOut'));
    const lit = [red && blink, yellow, !red && !yellow];
    station.tower.forEach((t, i) => { t.mat.color.copy(lit[i] ? t.on : t.off); t.mat.emissiveIntensity = lit[i] ? 1.6 : 0; });
    station.towerState = red ? 'red' : yellow ? 'yellow' : 'green';
  }
}
// 使用者的 NTB 模型：只取下面那座投取貨站（不要天車、FOUP、示意的手），縮放到台面高度＝PORT_TOP、兩格台面對準兩個 Port、前面光幕對準 LC_Z
if (NTB_GLB && THREE.GLTFLoader) new THREE.GLTFLoader().load(NTB_GLB_URL, gltf => {
  const root = gltf.scene; root.updateMatrixWorld(true);
  try { useModelFoup(gltf); } catch (e) { console.warn('模型 FOUP 套用失敗，沿用原本的 FOUP', e); }   // FOUP 也換成模型裡的外形（foup.js）
  const tpl = new THREE.Group(), box = new THREE.Box3(), c = new THREE.Vector3();
  root.traverse(o => {
    if (!o.isMesh || /hand|oht|foup|belt|shell|gripper/i.test(o.name + ' ' + (o.parent && o.parent.name))) return;
    box.setFromObject(o).getCenter(c);
    if (c.y > 0.25 || c.x < -0.14 || c.x > 0.08) return;                 // 天車和吊著的 FOUP 都在上面
    const m = o.clone();
    // 模型材質多半設成金屬（metalness 0.7~0.8），模擬場景沒有環境反射貼圖，金屬面會幾乎全黑；改成烤漆的樣子
    const src = o.material;
    if (src && src.isMeshStandardMaterial && !src.transparent && src.metalness > 0.2) {
      if (!src.userData.lit) { const lit = src.clone(); lit.metalness = 0.15; lit.roughness = Math.max(src.roughness, 0.55); src.userData.lit = lit; }
      m.material = src.userData.lit;
    }
    m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); m.castShadow = m.receiveShadow = true; tpl.add(m);
  });
  // 模型的圓柱、弧面是平面著色（每一面一個法線），看起來一條一條的；同一個點、面方向相差 40° 以內的法線取平均，圓的地方就變平滑，方塊的直角照舊
  const smoothCache = new Map();
  const smoothModel = geo => {
    if (smoothCache.has(geo)) return smoothCache.get(geo);
    const g = geo.index ? geo.toNonIndexed() : geo.clone(), p = g.attributes.position, n = g.attributes.normal, cos = Math.cos(40 * Math.PI / 180);
    const fn = [], A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), groups = new Map();
    for (let t = 0; t < p.count; t += 3) {
      A.fromBufferAttribute(p, t); B.fromBufferAttribute(p, t + 1); C.fromBufferAttribute(p, t + 2);
      let f = B.sub(A).cross(C.sub(A)).clone();
      if (f.lengthSq() < 1e-30) f = null;                                // 退化的三角形（例如車床體正中心）不算
      else { f.normalize(); if (n && f.dot(A.fromBufferAttribute(n, t)) < 0) f.negate(); }   // 跟模型原本的法線同一側（不管三角形頂點順序）
      fn.push(f, f, f);
    }
    for (let i = 0; i < p.count; i++) { const k = `${Math.round(p.getX(i) * 1e6)},${Math.round(p.getY(i) * 1e6)},${Math.round(p.getZ(i) * 1e6)}`; (groups.get(k) || groups.set(k, []).get(k)).push(i); }
    const out = new Float32Array(p.count * 3), s = new THREE.Vector3();
    for (const list of groups.values()) for (const i of list) {
      s.set(0, 0, 0); for (const j of list) if (fn[j] && (!fn[i] || fn[i].dot(fn[j]) >= cos)) s.add(fn[j]);
      if (s.lengthSq() === 0) s.set(n ? n.getX(i) : 0, n ? n.getY(i) : 1, n ? n.getZ(i) : 0);
      s.normalize(); out.set([s.x, s.y, s.z], i * 3); }
    g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
    smoothCache.set(geo, g); return g;
  };
  // EMO 緊急按鈕：模型的紅色按鈕、底座和外圍護圈面數很少，邊緣一格一格的；換成程式畫的圓滑版本（同位置、同大小、同材質）
  const emoParts = ['Mesh008', 'Mesh008_1', 'polySurface6'].map(n => tpl.children.find(m => m.name === n));
  if (emoParts.every(Boolean)) {
    const [stemM, btnM, ringM] = emoParts, EX = -0.11783, EY = 0.14847, EZ = 0.03619;   // 面板正面 z=0.03619、按鈕中心
    // 紅色蘑菇頭：側面略往外鼓、頂面微凸、邊緣圓角（繞 y 軸車出來，再轉成朝 +z）
    const head = new THREE.LatheGeometry([[0.0019, 0], [0.0019, 0.0007], [0.00245, 0.00085], [0.00266, 0.0012], [0.00268, 0.0016], [0.0026, 0.0020], [0.0023, 0.00232], [0.0015, 0.00246], [0, 0.0025]]
      .map(([r, y]) => new THREE.Vector2(r, y)), 64);
    head.rotateX(Math.PI / 2); head.translate(EX, EY, EZ);
    const stem = new THREE.CylinderGeometry(0.00205, 0.00205, 0.0008, 48); stem.rotateX(Math.PI / 2); stem.translate(EX, EY, EZ + 0.0004);
    // 外圍護圈：一整圈完整的圓環（不留缺口），斷面是外側斜、頂端圓弧、內側直下的護圈形狀，同樣用車床體做得很圓
    const ringGeo = new THREE.LatheGeometry([[0.00405, 0], [0.00405, 0.0016], [0.0042, 0.00205], [0.00445, 0.0022], [0.0047, 0.00205], [0.00488, 0.0016], [0.0050, 0.0008], [0.00505, 0]]
      .map(([r, y]) => new THREE.Vector2(r, y)), 96);
    ringGeo.rotateX(Math.PI / 2); ringGeo.translate(EX, EY, EZ);
    [[stemM, stem], [btnM, head], [ringM, ringGeo]].forEach(([m, g]) => { m.geometry = g; m.matrix.identity(); m.castShadow = false; });   // 小零件不投影：陰影貼圖解析度不夠，會在面板上拖出一條條的斜紋
  }
  tpl.children.forEach(m => { if (m.geometry && m.geometry.attributes.position) m.geometry = smoothModel(m.geometry); });
  // 光閘：拿模型左格的兩根光閘柱當樣板（左柱 Mesh025＋燈 Plane007～012、右柱 Mesh032＋燈 Plane013～018），
  //   換成「柱子底部中心＝原點、單位公尺」的幾何，放到每台機台 Load Port 的光閘位置（factory.js lcPostSpots）；
  //   指示燈換進 lcDotL／lcDotR（每個 Port 各自綠／紅），模型自己的燈全部藏起來（NTB 也改用 lcDot，被擋到時才會變紅）
  { const S = PORT_TOP / (0.113 - 0.024), byName = n => tpl.children.find(m => m.name === n);
    const plane = i => `Plane${String(i).padStart(3, '0')}`;
    const toLocal = (m, ax, dx = 0, dz = 0) => m.geometry.clone().applyMatrix4(m.matrix).translate(-ax + dx, -0.024, -0.037 + dz).scale(S, S, S);
    const sides = [[-0.084115, 'Mesh025', 7, 0.00012], [-0.014735, 'Mesh032', 13, -0.00012]].map(([ax, post, d0, dx], si) => {
      const parts = [post, post + '_1', post + '_2'].map(byName);
      if (parts.some(m => !m)) return null;
      const dots = makeBatch(); for (let i = d0; i < d0 + 6; i++) { const m = byName(plane(i)); if (m) dots.add(toLocal(m, ax, dx), 0xffffff, null, 0, 0, 0); }   // 燈往柱面外推一點點，不跟柱面疊在一起閃
      const bank = si ? lcDotR : lcDotL; bank.im.geometry.dispose(); bank.im.geometry = dots.geometry(); bank.im.material.side = THREE.DoubleSide;
      const face = si ? lcFaceR : lcFaceL; face.im.geometry = toLocal(parts[0], ax, 0, 0.00008); face.im.material.side = THREE.DoubleSide;   // 正面飾板（原本白色）改成燈條，往外推一點點不跟柱面疊在一起閃
      return parts.slice(1).map(m => ({ geo: toLocal(m, ax), material: m.material }));
    });
    ['Mesh025', 'Mesh032', 'Mesh033', 'Mesh030'].forEach(n => { const m = byName(n); if (m) m.visible = false; });   // NTB 自己四根光閘柱的白色飾板也換成燈條（lcFace）
    if (sides.every(Boolean)) buildLcPosts(sides); else buildLcPosts(lcFallback());
    for (let i = 7; i <= 30; i++) { const m = byName(plane(i)); if (m) m.visible = false; }
    const r = byName('LightSectionR'); if (r) r.visible = false; }
  // 模型座標：台面頂 y=0.113、台體底 y=0.024、兩格台面中心 x=-0.049／0.024、前面光幕 z=0.037
  const s = PORT_TOP / (0.113 - 0.024), gx = -(-0.049 + 0.024) / 2;
  ntbs.forEach(st => {
    if (!st.glbHolder) return;
    const inst = tpl.clone(); inst.scale.setScalar(s); inst.position.set(gx * s, -0.024 * s, LC_Z - 0.037 * s);
    st.glbHolder.add(inst);
    // 模型裡兩格台面前緣的燈條（Plane005＝左格、LightSection＝右格）：改成跟著窗門亮綠燈
    [['Plane005', 0], ['LightSection', 1]].forEach(([n, i]) => {
      const led = inst.children.find(m => m.name === n), p = st.ports[i];
      if (!led || !p) return;
      led.material = led.material.clone(); led.material.color.setHex(0x0f3a1c); led.material.emissive = new THREE.Color(0x22ff66); led.material.emissiveIntensity = 0;
      p.ntbLed = led; p.ntbLedOn = 2;
    });
    // 燈塔（模型裡 polySurface4 那一支）：拿掉最下面的藍燈，紅黃綠三色接上站的狀態（ntbTick 更新）
    const seg = n => inst.children.find(m => m.name === n);
    // 藍燈那一段不能直接藏起來（會在綠燈和底座之間留一段懸空），改塗成燈塔本體的黑色，當作底座的一部分
    const blue = seg('Mesh006_4');
    if (blue) { blue.material = blue.material.clone(); blue.material.color.setHex(0x0a0a0a); blue.material.emissive = new THREE.Color(0); blue.material.emissiveIntensity = 0; blue.material.metalness = 0.2; blue.material.roughness = 0.6; }
    st.tower = [['Mesh006_1', 0xcc3502], ['Mesh006_2', 0xccab04], ['Mesh006_3', 0x05ff13]].map(([n, c]) => {
      const m = seg(n); if (!m) return null;
      m.material = m.material.clone(); m.material.emissive = new THREE.Color(c);
      return { mat: m.material, on: new THREE.Color(c), off: new THREE.Color(c).multiplyScalar(0.18) };
    });
    if (st.tower.some(x => !x)) st.tower = null;
  });
}, undefined, e => { console.warn('NTB 模型載入失敗，沿用原本的樣子', e); buildLcPosts(lcFallback()); });
// 模型載不到時的光閘柱：原本的方柱（燈條 lcDot 本來就是原本燈條的外形）
function lcFallback() { const side = [{ geo: G.lcPost.clone().translate(0, 1.4225, 0), material: mat(0x2b3036) }]; return [side, side]; }
const ntbDoorText =p => p.gate >= .999 ? '窗門已降下／可投取貨' : p.gate <= .001 ? '窗門升起／封閉' : '窗門升降中';
function ntbTake(p) {
  if (p.ntbDirection !== 'out') return ntbMessage('這是投貨座；只能從取貨座取走 FOUP');
  if (ntbBusy(p)) return ntbMessage('天車已預約或正在作業，請等任務與交握結束');
  if (!p.foup || p.foup.state !== 'ntbOut') return ntbMessage('這個 Port 沒有等待人員取走的 FOUP');
  if (p.gate < .999) return ntbMessage('氣動門尚未全開，不能取貨');
  const slot = p.owner.rack.find(s => !s.foup);
  if (!slot) return ntbMessage('旁邊的 FOUP 鐵架已滿，請先將架上的 FOUP 重新投入');
  p.gateAccess = false;
  const f = p.foup; p.foup = null; f.port = null; f.state = 'rack';
  slot.foup = f; placeFoupAt(f,slot); ntbOutCount++;
  log(`🧑 ${p.name} 人員取走${f.empty ? '空' : '有貨'} FOUP ${f.id}`);
  ntbMessage(`已取走 ${f.id}，FOUP 已移出天車系統、放到 ${slot.name} 鐵架`);
}
function ntbInsert(p, empty) {
  if (p.ntbDirection !== 'in') return ntbMessage('這是取貨座；請改選投貨座投入 FOUP');
  if (p.foup || ntbBusy(p) || !usable(p)) return ntbMessage('Port 已佔用、已預約或不可用，不能投貨');
  if (p.gate < .999) return ntbMessage('氣動門尚未全開，不能投貨');
  const slot = p.owner.rack.find(s => s.foup && s.foup.empty === empty);
  if (!slot && !FB.free.length && FB.used >= FOUP_MAX) return ntbMessage('模擬 FOUP 顯示容量已滿，請先取走 FOUP');
  let f;
  if (slot) { f = slot.foup; slot.foup = null; f.port = p; f.state = 'ready'; f.job = null; f.unreported = false; delete f.outputKind; p.foup = f; placeFoupAt(f,p); }
  else f = spawnFoup(p, 'ready', empty);
  p.gateAccess = false; ntbInCount++;
  log(`🧑 ${p.name} 人員投入${empty ? '空' : '有貨'} FOUP ${f.id}`);
  ntbMessage(`已投入 ${f.id}；等待預約 STB 空儲位後派車入庫`);
}
function updateNtbUI() {
  const station = ntbSelected(); if (!station) return;
  const pin = ntbInPort(), pout = ntbOutPort();
  const lbl = { ntbOpen: `${pin.moduleId} 開門允許投貨`, ntbClose: `${pin.moduleId} 結束投貨／升門`, ntbEmpty: `${pin.moduleId} 投入空 FOUP`, ntbLoaded: `${pin.moduleId} 投入有貨 FOUP`, ntbExport: `叫空 FOUP 出庫到 ${pout.moduleId}`, ntbTake: `${pout.moduleId} 人員取走` };
  for (const id in lbl) { const b = document.getElementById(id); if (b && b.textContent !== lbl[id]) b.textContent = lbl[id]; }
  document.getElementById('ntbInfo').innerHTML = station.ports.map(p => `<div><b>${p.name}（${p.ntbDirection === 'in' ? '投貨' : '取貨'}）</b>：${p.foup ? `${p.foup.id}（${p.foup.empty ? '空盒' : '有貨'}）· ${p.foup.state === 'ntbOut' ? '等待人員取走' : p.foup.job ? '等待天車入庫' : '等待空儲位入庫'}` : p.reserved ? '天車送貨中／已預約' : '空閒'}${p.e84 ? ' · E84 交握中' : ''} · ${ntbDoorText(p)}</div>`).join('') + `<div>站旁鐵架：${station.rack.filter(s=>s.foup).length}／${station.rack.length} 格${station.rack.filter(s=>s.foup).map(s=>`<br>${s.name}：${s.foup.id}（${s.foup.empty?'空盒':'有貨'}）`).join('')}</div><div class="mut">累計投入 ${ntbInCount} 個／取走 ${ntbOutCount} 個 · 場上空 FOUP ${ports.filter(p=>p.foup && p.foup.empty).length + vehicles.filter(v=>v.carry && v.carry.empty).length} 個</div>`;
}
{
  const select = document.getElementById('ntbSelect');
  select.innerHTML = ntbs.map((s,i) => `<option value="${i}">${s.name}</option>`).join('');
  select.onchange = () => { updateNtbUI(); ntbMessage(''); }; updateNtbUI();
  document.getElementById('ntbView').onclick = () => { const s = ntbSelected(); setFollow(null); if (walkOn) exitWalk(); orbitFly(new THREE.Vector3(s.x+9,11,s.z+12), new THREE.Vector3(s.x,2,s.z)); };   // 慢慢飛過去（walk.js）
  document.getElementById('ntbOpen').onclick = () => { const p = ntbInPort(); if (p.ntbDirection !== 'in') return ntbMessage('只能在投貨座申請開門'); if (ntbBusy(p) || p.foup || !usable(p)) return ntbMessage('Port 已佔用或正在作業，不能開門投貨'); p.gateAccess = true; ntbMessage('允許投貨，窗門下降中；完全降下後再投入 FOUP'); };
  document.getElementById('ntbClose').onclick = () => { const p = ntbInPort(); p.gateAccess = false; if (p.foup && p.foup.state === 'ntbOut') return ntbMessage('這一格正在等待人員取貨，取走後會自動升門'); ntbMessage('結束投貨許可，窗門升起封閉'); };
  document.getElementById('ntbExport').onclick = () => ntbExportEmpty(ntbOutPort());
  document.getElementById('ntbTake').onclick = () => ntbTake(ntbOutPort());
  document.getElementById('ntbEmpty').onclick = () => ntbInsert(ntbInPort(),true);
  document.getElementById('ntbLoaded').onclick = () => ntbInsert(ntbInPort(),false);
}

;

// ===== ui.js =====
// ui.js — 右側控制面板、統計數字、天車列表、事件紀錄、點擊跟隨

// ================== UI ==================
const $ = id => document.getElementById(id);
let lastStock = -1;
function updateUI() {
  updateNtbUI();
  updateLifterUI();
  updateProcessUI();
  $('simTime').textContent = fmt(simTime);
  $('done').textContent = completed;
  $('tph').textContent = simTime > 60 ? Math.round(completed / (simTime / 3600)) : '–';
  $('avgWait').textContent = waitN ? (waitSum / waitN).toFixed(1) + 's' : '–';
  $('avgCycle').textContent = completed ? (cycleSum / completed).toFixed(1) + 's' : '–';
  $('queue').textContent = jobs.filter(j => !j.vehicle).length;
  $('active').textContent = jobs.filter(j => j.vehicle).length;
  $('foupTotal').textContent = ports.filter(p => p.foup).length + vehicles.filter(v => v.carry).length;
  const stbPorts = ports.filter(p => p.owner.type === 'stb'), used = stbPorts.filter(p => p.foup).length;
  $('stbUse').textContent = `${used}/${stbPorts.length} · ${(used / stbPorts.length * 100).toFixed(1)}%`;
  const waitingStorage = ports.filter(p => p.owner.type === 'machine' && p.foup && p.foup.storageWaitingSince != null && !p.foup.job);
  const emptyStbs = stbPorts.filter(p => !p.foup).length, reservedStbs = stbPorts.filter(p => !p.foup && p.reserved).length;
  const longestStorage = waitingStorage.reduce((n,p) => Math.max(n, simTime - p.foup.storageWaitingSince), 0);
  $('storageInfo').innerHTML = `實體空儲格：${emptyStbs} 格（已預約 ${reservedStbs} 格）<br>等待空儲位：<b>${waitingStorage.length}</b> 個 FOUP<br>目前最久等待：${Math.floor(longestStorage)} 秒<br>已取得儲位的平均等待：${storageWaitCount ? (storageWaitSum / storageWaitCount).toFixed(1) + ' 秒' : '—'}<br>下一台機台沒空、先送儲格：${bufferedNoTool} 次` + (waitingStorage.length ? `<details ${$('storageInfo').querySelector('details[open]') ? 'open' : ''}><summary>查看等待中的機台</summary>${waitingStorage.map(p => `<div>${p.name} · ${p.foup.id} · ${Math.floor(simTime - p.foup.storageWaitingSince)} 秒<br>${p.foup.storageWaitReason}</div>`).join('')}</details>` : '');
  $('vehTotal').textContent = vehicles.length;
  $('vehCount').textContent = vehicles.length;
  $('vehList').innerHTML = vehicles.map(v => {
    const route = v.job ? `${v.job.from.name} → ${v.job.to.name}` : '';
    const pr = v.job && v.job.pri ? `<span class="pri${v.job.pri}">【${PRI_NAME[v.job.pri]}】</span>` : '';
    return `<tr class="v${v === followed ? ' sel' : ''}" data-id="${v.id}"><td><i class="dot" style="background:${vehicleMapColor(v)}"></i>${v.id}</td>` +
      `<td>${vehicleMode(v)} · ${vehicleDiagnosis(v).title}<br>${stateText(v)}</td><td class="route" title="${route}">${pr}${route}</td><td style="text-align:right">${v.v.toFixed(1)}</td></tr>`;
  }).join('');
  renderAlarms();
  $('alarmCount').textContent = alarms.length; $('alarmBadge').textContent = alarms.length || ''; $('alarmBadge').className = alarms.length ? 'on' : '';
  renderHmi();
  const nc = vehicles.filter(v => v.noComm), ho = vehicles.filter(v => v.handover > 0).length;
  $('commBadge').textContent = COMM_MODE === 'mesh' ? '📡 通訊：天車 Mesh 網狀網路' : '📶 通訊：固定 AP＋漫遊';
  $('commBadge').className = COMM_MODE === 'mesh' ? 'mesh' : '';
  $('commInfo').innerHTML = (COMM_MODE === 'mesh'
    ? `閘道器：${gws.length - gws.filter(g => g.down).length}／${gws.length} 台正常 · 連上 ${meshStat.ok}／${vehicles.length} 台 · 平均 ${meshStat.avgHop.toFixed(1)} 跳、最多 ${meshStat.maxHop} 跳` +
      `<br>延遲：平均 ${Math.round(meshStat.avgLat)} ms、最大 ${Math.round(meshStat.maxLat)} ms（超過 ${LAT_MAX} ms 算逾時）· 最滿的閘道器 ${(() => { const g = gws.slice().sort((p, q) => (q.load || 0) - (p.load || 0))[0]; return `${g.id} ${g.load || 0}／${GW_CAP}`; })()} · 容量滿了連不上 ${apFullCount} 次`
    : `AP：${aps.length - aps.filter(a => a.down).length}／${aps.length} 台正常 · 漫遊（換 AP）${roamCount} 次` + (() => {
        const top = aps.slice().sort((p, q) => loadOf(q) - loadOf(p))[0], ld = loadOf(top);
        return `<br>最滿的 AP：${top.id} <b style="color:${ld >= AP_CAP ? '#f87171' : ld >= AP_CAP * 0.75 ? '#facc15' : 'inherit'}">${ld}／${AP_CAP}</b> · 因為 AP 滿了連不上 ${apFullCount} 次`; })()) +
    (DISPATCH_MODE === 'auto' ? `<br>自主接任務 ${autoStat.claims} 筆 · 平均 ${(autoStat.bids / Math.max(1, autoStat.claims)).toFixed(1)} 台出價 · 有競爭 ${autoStat.contested} 筆` : '') +
    `<br>通訊中斷：<b style="color:${nc.length ? '#f87171' : 'inherit'}">${nc.length} 台</b>${nc.length ? `（${nc.map(v => v.id).join('、')}）` : ''}${ho ? ` · 切換 AP 中 ${ho} 台` : ''}` +
    `<br>E84 交握完成 ${e84Count} 次`;
  const avg = ([s, n]) => n ? (s / n).toFixed(0) + 's' : '–';
  const act = [0, 1, 2].map(p => jobs.filter(j => j.pri === p).length);
  const parked = vehicles.filter(v => v.state === 'idle' && v.parked).length;
  $('priInfo').innerHTML = `<table style="width:100%;font-size:12px"><tr><td></td><td>任務中</td><td>平均等車</td><td>平均週期</td></tr>` +
    [0, 1, 2].map(p => `<tr><td class="pri${p}">${PRI_NAME[p]}</td><td>${act[p]}</td><td>${avg(waitByPri[p])}</td><td>${avg(cycleByPri[p])}</td></tr>`).join('') +
    `</table>軌道上休息的空車：${parked} 台 · 推車 ${pushCount} 次`;
  $('maintInfo').innerHTML = LIFTERS.map(L => `${L.name}（${L.bay.name}）：<b>${lifterText(L)}</b>`).join('<br>') +
    (maintQueue.length ? `<br>排隊：${maintQueue.map(v => v.id + (v.job ? '（送完貨再去）' : '')).join('、')}` : '') +
    `<br>已修好／保養 ${maintDone} 台`;
  $('log').innerHTML = logs.slice(0, 12).map(([t, m]) => `<div><span>${t}</span>${m}</div>`).join('');
  if (followed) {
    const f = followed, inMaint = f.maintReq || f.state === 'toMaint' || MAINT_STATES.includes(f.state);
    $('followState').textContent = ' · ' + stateText(f) + (f.carry ? ' · ' + f.carry.id : '') + (f.maintReq && f.state !== 'toMaint' ? ' · 排隊等保養' : '');
    $('btnOnline').textContent = f.offline ? '切 AutoRemote' : '切 AutoLocal';
    $('btnOnline').className = f.offline ? 'off' : '';
    $('btnOnline').disabled = !!(f.offline && inMaint);
    $('btnVehPm').disabled = !f.offline || !!inMaint;
  }
}
function setFollow(v) {
  followed = v;
  $('followBar').style.display = v ? 'flex' : 'none';
  if (v) $('followName').textContent = v.id;
  updateUI();
}
$('vehList').addEventListener('click', e => {
  const tr = e.target.closest('tr'); if (!tr) return;
  const v = vehicles.find(x => x.id === tr.dataset.id); setFollow(v === followed ? null : v);
});
$('btnUnfollow').onclick = () => setFollow(null);
$('btnHmi').onclick = () => { if (followed) openHmi(followed, 'main'); };
$('btnOnline').onclick = () => { if (followed) setOffline(followed, !followed.offline); updateUI(); };
$('btnVehPm').onclick = () => { if (followed) vehPm(followed); updateUI(); };
// 異常事件
document.querySelectorAll('[data-alarm]').forEach(b => b.onclick = () => {
  const t = b.dataset.alarm;
  const a = ({ curtain: raiseCurtain, hand: raiseHandFail, hodrop: raiseHoDrop, cantrec: raiseCantRecover, homid: raiseHoMid, foreign: () => raiseForeignObject(), tilt: raiseGripTilt, claw: raiseClawUnknown, norec: raiseNoRecover })[t]();
  if (a) { openAlarmCard(a); focusAlarm(a); } else if (!['transfer', 'curtain', 'hand', 'claw', 'hodrop', 'homid', 'cantrec', 'foreign', 'tilt'].includes(t)) log('現在找不到可以發生這個異常的對象');
  updateUI();
});
function setShowComm(on) { showComm = on; $('showComm').checked = on; }
$('showComm').onchange = e => setShowComm(e.target.checked);
$('btnCommInfo').onclick = () => openInfoGroup('net', COMM_MODE === 'mesh' ? 'mesh' : 'comm');   // 依目前的通訊方式先開對應的分頁
$('btnE84Info').onclick = () => openInfoCard('e84');
$('btnTravel3D').onclick = () => openHandDemo(1);   // 直接打開教學視窗的「1. 認識走行機構」（3D）
$('apCap').oninput = e => { AP_CAP = +e.target.value; $('apCapVal').textContent = AP_CAP + ' 台'; };
$('gwCap').oninput = e => { GW_CAP = +e.target.value; $('gwCapVal').textContent = GW_CAP + ' 台'; };
$('relayCap').oninput = e => { RELAY_CAP = +e.target.value; $('relayCapVal').textContent = RELAY_CAP + ' 台'; };
$('commMode').onchange = e => { setCommMode(e.target.value); setShowComm(true); updateUI(); };   // 切換時自動打開顯示，才看得出差別
$('dispMode').onchange = e => { DISPATCH_MODE = e.target.value; log(DISPATCH_MODE === 'auto' ? '🤝 派車方式切換：天車自主接任務（競標）' : '🖥 派車方式切換：中央派車（MCS 指定最近的車）'); updateUI(); };
$('btnHot').onclick = () => { insertHotLot(); updateUI(); };
$('btnPriInfo').onclick = () => openInfoGroup('traffic');
$('gfxLevel').value = GFX.pref;
const realTierRow = () => { $('realTierRow').style.display = GFX.pref === 'real' ? '' : 'none'; };
$('realTier').value = REALX.tierPref; realTierRow();
$('realTier').onchange = e => REALX.setPref(e.target.value);              // 擬真細緻度（realistic.js）
$('realLight').checked = REAL.on; applyRealLight(REAL.on);                // 寫實光影：記在這台電腦的瀏覽器裡
$('realLight').onchange = e => { applyRealLight(e.target.checked); try { localStorage.setItem('ohtRealLight', e.target.checked ? '1' : '0'); } catch (er) {} };
$('lifterSee').checked = !lifterSolid;
$('lifterSee').onchange = e => { lifterSetSolid(!e.target.checked); try { localStorage.setItem('ohtLifterSee', e.target.checked ? '1' : '0'); } catch (er) {} };
$('idleSlow').checked = IDLE.on;
$('idleSlow').onchange = e => { IDLE.on = e.target.checked; IDLE.last = performance.now(); try { localStorage.setItem('ohtIdleSlow', IDLE.on ? '1' : '0'); } catch (er) {} };
$('gfxLevel').onchange = e => {                                         // 畫質：記在這台電腦的瀏覽器裡，下次開也用同樣設定
  GFX.pref = e.target.value; try { localStorage.setItem('ohtGfx', GFX.pref); } catch (err) {} realTierRow();
  const lv = GFX.pref === 'auto' ? (GFX.weak ? 'mid' : 'high') : GFX.pref === 'real' ? 'high' : GFX.pref;
  applyGfx(lv, `🖥 畫質：${GFX.pref === 'auto' ? '自動（' + GFX_LEVELS[lv].name + '）' : REALX_NAME() || GFX_LEVELS[lv].name}`);
};
$('btnDispatchInfo').onclick = () => openInfoGroup('dispatch', DISPATCH_MODE === 'auto' ? 'auto' : 'dispatch');
$('btnDirectInfo').onclick = () => openInfoGroup('flow');
$('btnPm').onclick = () => { const v = sendPm(); if (v) setFollow(v); updateUI(); };
$('btnMaintView').onclick = () => focusMaint(LIFTERS[0]);
$('btnMaintView2').onclick = () => focusMaint(LIFTERS[1]);
$('btnMaintInfo').onclick = () => { openMaintCard(); };
$('autoAlarm').onchange = e => { autoAlarm = e.target.checked; autoAlarmT = 30; log(autoAlarm ? '開啟隨機異常' : '關閉隨機異常'); };
$('alarmList').addEventListener('click', e => {
  const btn = e.target.closest('button'), card = e.target.closest('.alarm'); if (!btn || !card) return;
  const a = alarms.find(x => x.id === +card.dataset.id); if (!a) return;
  if (btn.dataset.act === 'info') openAlarmCard(a);
  if (btn.dataset.act === 'view') focusAlarm(a);
  if (btn.dataset.act === 'clear') clearAlarm(a);
  updateUI();
});
$('alarmBanner').onclick = () => { if (alarms.length) { openAlarmCard(alarms[0]); focusAlarm(alarms[0]); } };
const REALX_NAME = () => GFX.pref === 'real' ? '擬真' : '';
// 右側面板分頁
function showPanelTab(k) {
  document.querySelectorAll('.ptabs [data-pt]').forEach(b => b.classList.toggle('cur', b.dataset.pt === k));
  document.querySelectorAll('.ptab').forEach(t => t.classList.toggle('cur', t.dataset.ptab === k));
}
document.querySelectorAll('.ptabs [data-pt]').forEach(b => b.onclick = () => showPanelTab(b.dataset.pt));
showPanelTab('ov');
// 收合面板（只留最上面一排按鈕）；直式小螢幕的面板在下面，抓上緣的橫條可以拉高、拉低
function foldPanel(on, once) {                                             // once：只有這次，不記到下次
  $('panel').classList.toggle('min', on); $('btnFold').textContent = on ? '展開' : '收合'; $('btnFold').setAttribute('aria-expanded', !on);
  if (!once) try { localStorage.setItem('ohtPanelFold', on ? '1' : '0'); } catch (er) {}
}
// 直式小螢幕：面板會擋住操作箱，打開操作箱時先收起來
['lftBox', 'lftTake'].forEach(id => $(id).addEventListener('click', () => { if (matchMedia('(max-width:720px) and (orientation:portrait)').matches) foldPanel(true, true); }));
$('btnFold').onclick = () => foldPanel(!$('panel').classList.contains('min'));
try { if (localStorage.getItem('ohtPanelFold') === '1') foldPanel(true); } catch (er) {}
{
  const g = $('sheetGrip'), p = $('panel'); let from = null;
  g.onpointerdown = e => { from = { y: e.clientY, h: p.offsetHeight }; g.setPointerCapture(e.pointerId); };
  g.onpointermove = e => {
    if (!from) return; const h = from.h + from.y - e.clientY;
    if (h < 110) { if (!p.classList.contains('min')) foldPanel(true); return; }   // 拉到底＝收合
    if (p.classList.contains('min')) foldPanel(false);
    p.style.setProperty('--sheet', Math.min(h, innerHeight * 0.88) + 'px');
  };
  g.onpointerup = g.onpointercancel = () => { from = null; };
}
$('btnPause').onclick = () => { paused = !paused; $('btnPause').textContent = paused ? '▶ 繼續' : '⏸ 暫停'; };
$('btnView').onclick = () => { setFollow(null); resetView(); };
$('speed').oninput = e => { speed = +e.target.value; $('speedVal').textContent = speed + 'x'; };
$('procTime').oninput = e => { procTime = +e.target.value; $('procVal').textContent = procTime + 's'; };
$('hoistSpd').oninput = e => { HS = +e.target.value; $('hoistVal').textContent = HS.toFixed(1); };
$('vmax').oninput = e => { VMAX = +e.target.value; $('vmaxVal').textContent = VMAX; };
$('xray').onchange = e => {           // 透視模式：軌道與車殼半透明，看得到走行部、捲揚、側移機構
  xray = e.target.checked;
  [...TRACK_XRAY_MATERIALS, VG.white, VG.offWhite, ...vehicles.map(v => v.topMat)].forEach(m => setXrayMat(m, xray));
  vehicles.forEach(setHiddenParts);
};
$('showLabels').onchange = e => { showLabels = e.target.checked; labels.forEach(l => l.visible = showLabels); };
$('btnAdd').onclick = () => {
  if (vehicles.length >= VEH_MAX) { log(`已達天車上限 ${VEH_MAX} 台`); return updateUI(); }
  // 在主幹線上找一個離所有天車最遠的位置放新車
  let best = null;
  for (let s = 0; s < MAIN_LEN; s += 1) {
    const [sg, d] = mainLoc(s), [x, z] = sg.at(d);
    const m = Math.min(Infinity, ...vehicles.map(u => { const [ux, uz] = u.seg.at(u.d); return Math.hypot(ux - x, uz - z); }));
    if (!best || m > best.m) best = { sg, d, m };
  }
  if (!best || best.m < VLEN + 2) { log('主幹線空間不足，無法加車'); return updateUI(); }
  const nv = createVehicle(best.sg, best.d); log(`新增天車 ${nv.id}`); updateUI();
};
$('btnRemove').onclick = () => {
  const ok = x => x.state === 'idle' && !x.maintReq && !x.fault;          // 排隊等維修、故障中的車不移除
  const v = vehicles.find(x => ok(x) && x !== followed) || vehicles.find(ok);
  if (!v) { log('目前沒有閒置天車可移除'); return updateUI(); }
  if (v === followed) setFollow(null);
  scene.remove(v.group); scene.remove(v.label); vehicles.splice(vehicles.indexOf(v), 1);
  const li = labels.indexOf(v.label); if (li >= 0) labels.splice(li, 1);
  log(`移除天車 ${v.id}`); updateUI();
};

// 點擊天車跟隨
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
let downXY = null;
renderer.domElement.addEventListener('pointerdown', e => { downXY = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!downXY || Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) > 5) return;
  const r = renderer.domElement.getBoundingClientRect();
  mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(mouse, camera);
  const live = pickables.filter(m => vehicles.includes(m.userData.vehicle));
  const hit = ray.intersectObjects(live, false)[0];
  if (hit) setFollow(hit.object.userData.vehicle);
});

// ---------- 說明卡：優先級與路權、休息與推車 ----------
const INFO_CARDS = {
  pri: ['🔥 優先級與路權', `
    <h4>Lot 的優先級</h4><p>每個 Lot 都有優先級：<span class="pri0">一般</span>、<span class="pri1">急件（Hot Lot）</span>、<span class="pri2">特急（Super Hot）</span>。
    這個模擬大約 12% 是急件、3% 是特急。FOUP 上的色標：<span class="pri1">橘色＝急件</span>、<span class="pri2">紅色＝特急</span>；天車名牌也會標出來。</p>
    <h4>派車順序</h4><p>有空車時先派特急、再急件、最後一般；同一級的先來先派。</p>
    <h4>路權（匯流點誰先過）</h4><p>兩條軌道匯流時，只有拿到「匯流鎖」的車能過。誰拿到鎖，比的是路權分數：</p>
    <ol><li>特急載貨</li><li>特急去取貨</li><li>急件載貨</li><li>急件去取貨</li><li>一般載貨</li><li>一般去取貨</li><li>空車（閒置、休息、去保養）</li></ol>
    <p>路權每高一級，等於多等了 ${RANK_SEC} 秒。所以急件會先過，但一般的車等久了分數會一直加，最後還是輪得到，不會永遠插不進去。
    已經煞不住、一定會開過匯流點的車例外，一律先讓它過（避免急煞）。</p>
    <h4>路權高的車可以搶鎖</h4><p>路權會影響道路使用的優先順序：鎖已經給了路權比較低的車，但那台車還沒開到等待線、還停得下來時，
    另一條支線上路權等級比較高、已經靠近匯流點的車可以把鎖搶過來，原本的車停在等待線讓它先過（紀錄會寫「V47（急件載貨）路權比較高，V31（一般去取貨）在匯流點前讓行」）。</p>
    <p>急件還是可能要等的情況：對方已經過了等待線、煞不住了；急件前面同一條軌道上有車（軌道上不能超車）；急件還停在 Port 取放貨；或對方的路權等級跟它一樣高或更高。</p>
    <ul class="impact"><li>面板上的表格可以比較各優先級的平均等車時間、搬運週期</li><li>按「插一筆特急」，把一個還沒派車的 Lot 改成特急，看它怎麼插隊</li></ul>
    <p class="mut">各廠的優先級分幾級、路權怎麼算都不一樣，這裡是通用的簡化版，實際以各廠 MCS 設定為準。</p>`],
  comm: ['📶 天車怎麼跟控制系統連線（無線 AP）', `
    <h4>架構</h4><p>天花板上沿著軌道掛著固定的無線 AP，AP 用有線網路接回天車控制系統（OCS）；OCS 再跟上層的 MCS 拿搬運命令。
    天車<b>不是</b>每台都當 AP 組 Mesh，而是一直連著附近的一台 AP。這個模擬每個區塊掛 8 台（全廠 ${aps.length} 台），每台範圍約 ${AP_RANGE} 公尺。</p>
    <h4>漫遊（換 AP）</h4><p>天車邊開邊量訊號：離目前的 AP 太遠（這裡設 ${ROAM_TH} 公尺）、而且附近有明顯比較近的 AP，就切過去，切換只要零點幾秒，不用斷線重連。
    勾「顯示無線網路」可以看到每台車連到哪一台 AP（線的顏色＝AP），地上的圓圈是每台 AP 的範圍。</p>
    <h4>AP 連線數上限</h4><p>一台 AP 同時能連的天車有限（這裡預設 ${AP_CAP} 台，可以在「系統功能」調）。滿了，新來的車只能找旁邊的 AP；旁邊也滿了或收不到，就會斷線。
    平常車子分散不會滿；但前面有車故障擋路、後面塞了一長串時，那一區的 AP 就可能被塞滿，後面的車跟著斷線。顯示無線網路時，AP 名牌會寫「連線數／上限」，範圍圈快滿變黃、滿了變紅。</p>
    <h4>收不到 AP 時（通訊中斷）</h4><p>相鄰 AP 的範圍刻意重疊，所以一台 AP 滿了或收不到，大部分車會漫遊到隔壁；隔壁也收不到的地方，天車會「通訊中斷」（頭上出現紅色記號）：</p>
    <ul class="impact"><li>手上已經收到的指令照做（路線已經在車上）</li><li>收不到新指令，派車系統不會派給它</li>
    <li>做完了回報不出去，MCS 不知道 FOUP 已經放好，那個 FOUP 的下一站也會延遲；恢復通訊後才補回報</li><li>前後車防撞靠車頭感測器，跟無線網路無關，所以不會因為斷線撞車</li></ul>
    <p class="mut">AP 數量、位置、漫遊門檻都是示意，實際以各廠網路規劃為準。</p>`],
  e84: ['🤝 E84 交握（天車 ↔ 機台 Load Port）', `
    <p><button class="primary" data-run="e84demo">▶ 播放 E84 交握動畫</button> <span class="mut">鏡頭會跟著一台天車，畫面下方顯示訊號燈和時序圖</span></p>
    <h4>為什麼要交握</h4><p>天車要把 FOUP 放到機台的 Load Port（或從上面拿走）之前，要先跟機台確認「現在可以」，不然機台正在動作時放下去會撞到。
    這套訊號的標準叫 SEMI E84，跟無線 AP 是分開的。</p>
    <h4>兩端各一顆光通訊器（PIO）</h4><p>天車和 Load Port 各裝一顆 E84 光通訊器，用紅外光對射：機台端裝在機台頂部（靠軌道那一側的邊緣）、朝上；天車端裝在夾爪單元裡面，從外面看不到。
    天車停在 Port 正上方時兩顆剛好對準。每顆有 8 個送出（OUT）、8 個接收（IN），天車的 OUT 就是機台的 IN，反之亦然。
    模擬裡 Load Port 端那顆平常亮綠燈（HO_AVBL ON），交握時閃青色，訊號每變一次就亮一下（紅外光肉眼看不到，所以不畫光束）。
    停不準、被擋到或鏡面髒了會收不到訊號，就是現場常見的交握逾時原因之一。</p>
    <h4>流程（簡化）</h4><ol><li>前提：機台送出 HO_AVBL（可以交握）＝ON，代表機台正常、Load Port 前面的光閘沒被擋到</li><li>天車：CS_0（選哪個 Port）＋ VALID（我要開始了）</li><li>機台：L_REQ（可以放）／U_REQ（可以取）</li>
    <li>天車：TR_REQ（請求搬運）</li><li>機台：READY（收到 TR_REQ、Load Port 準備好才亮）→ 天車：BUSY（開始下降、取放）</li><li>取放完、捲揚升上來：天車 BUSY 關、COMPT（完成）</li><li>機台 READY 關 → 天車 VALID、COMPT 關，交握結束</li></ol>
    <h4>現場指示燈怎麼看（機台端通訊器）</h4><p>通訊器面板左排是 <b>OUTPUTS 1～8＋GO</b>（收到的天車訊號），右排是 <b>INPUTS 1～8＋PWR</b>（機台送出的訊號：1 L_REQ、2 U_REQ、3 VA、4 READY、5 VS_0、6 VS_1、7 HO_AVBL、8 ES）。
    裝好、Load Port 空的、機台 Online 時：<b>Auto 模式</b>亮 INPUTS 7（HO_AVBL）、8（ES）和 PWR，右下角三顆直排；<b>Manual 模式</b>只亮 ES 和 PWR。READY 平常是暗的，交握收到 TR_REQ 才亮。
    ES 訊號 ON＝沒有急停，所以平常是亮的。</p>
    <p>燈號不對時：<b>只亮 PWR</b> → 查 EMO 訊號、機台門的互鎖、Robot 的互鎖；<b>不論 Auto 或 Manual 都只亮 PWR 和 ES</b> → 查 Load Port 上的安全感測器、Load Port 操控軟體和機台電腦的連線、有沒有線材鬆脫。
    模擬裡可以在「總覽 → Load Port 對接與晶圓」把某個 Load Port 切成 Manual 看燈號變化。</p>
    <h4>光閘和 HO_AVBL</h4><p>Load Port 靠走道那一側有兩根光閘柱（頂端橘色），柱子上有指示燈條：平常是<b>綠色</b>，被擋到時變<b>紅色</b>，中間有看不見的光束。取放貨過程中只要有東西擋到光閘，或機台異常，
    機台的 HO_AVBL 就會變 OFF，天車立刻停止捲揚、這次取放貨失敗（E-204），要人員確認淨空、機台復歸後，再用操作介面復歸，天車會重新交握再做一次。
    「異常」分頁的「光閘遮斷（E84 中斷）」可以示範：光束會變紅閃，操作介面主畫面的 E84 訊號燈 HO_AVBL 會變紅。</p>
    <h4>在模擬裡看</h4><ul class="impact"><li>跟隨一台天車，到機台 Load Port 時狀態會顯示 E84 每一步；Port 的燈號青色快閃＝交握中；操作介面主畫面有 E84 訊號燈</li>
    <li>STB 儲格是被動的架子，不用交握，直接放</li>
    <li>交握前 HO_AVBL 是 OFF（機台不回應），天車等 ${E84_TIMEOUT} 秒逾時就放棄：放貨改送 STB、取貨取消</li></ul>
    <p class="mut">實際的訊號時序、逾時時間（TA1～TA3 等）依 E84 規範和各廠設定為準。</p>`],
  mesh: ['📡 天車 Mesh 網狀網路', `
    <h4>跟固定 AP 有什麼不同</h4><p>固定 AP：每台天車直接連天花板上最近的 AP。<br>
    Mesh：每台天車本身也是一個無線節點，會<b>幫別台車轉送</b>訊息；訊息一跳一跳傳到「閘道器」（接有線網路的節點），再回到控制系統。
    這個模擬每個區塊掛 3 台閘道器（黃色，全廠 ${gws.length} 台），天車之間約 ${MESH_R} 公尺內能互傳，閘道器範圍約 ${GW_R} 公尺。</p>
    <h4>在畫面上看</h4><p>上面「通訊方式」選「天車 Mesh 網狀網路」，勾「顯示無線網路」：每台車拉一條線到它的「下一跳」（另一台車或閘道器），顏色代表第幾跳：綠＝1～2 跳、黃＝3 跳、橘＝4 跳、紅＝5 跳以上。</p>
    <h4>Mesh 也有容量限制</h4><p>每台閘道器最多接 ${GW_CAP} 台車（包含經過轉送進來的），每台天車最多幫 ${RELAY_CAP} 台車轉送；大家共用同一個無線頻道，
    車越擠每一跳的延遲增加越快，總延遲超過 ${LAT_MAX} ms 就逾時。所以 Mesh 不會有「AP 被塞滿」的問題，但塞車時瓶頸會換到「靠近閘道器的轉送車」和「頻道擁擠」。三個上限都可以在「系統功能」調。</p>
    <h4>優點和缺點</h4><ul class="impact"><li>需要的固定設備少，閘道器或某台車斷了會自動改走別條路（自我修復）</li>
    <li>要靠天車夠密：車少、區域偏僻時可能連不上；跳數越多延遲越大</li><li>軌道上休息的空車也能幫忙轉送</li>
    <li>可以試試：減少天車數量，看看斷線的車變多</li></ul>
    <p class="mut">範圍、閘道器數量都是示意，實際以各廠設備為準。</p>`],
  auto: ['🤝 天車自主接任務（競標）', `
    <h4>中央派車</h4><p>MCS／OCS 看全廠，把每筆任務直接指定給沿軌道最近的空車。</p>
    <h4>自主接任務</h4><p>MCS 只把任務<b>公告</b>出去。閒置的天車自己看附近（沿軌道 ${AUTO_RANGE} 公尺內）的任務，自己算路線出價；最近的車得標（急件、特急出價加分）。
    太遠的任務一開始沒人接，<b>等越久公告範圍越大</b>（每秒多 ${AUTO_GROW} 公尺），最後一定有車接。紀錄會寫「V12 自主接任務（3 台出價）」。</p>
    <h4>優點和缺點</h4><ul class="impact"><li>每台車自己決定、自己規劃路線，控制系統的負擔小；中央系統短暫有問題時比較不會全部停擺</li>
    <li>偏遠位置的任務要等公告範圍擴大才有人接，等車時間可能比較久</li>
    <li>可以切換兩種派車方式，比較面板上的「平均等車時間」和「每小時搬運量」</li></ul>
    <p class="mut">「自主接任務」需要天車連得上控制系統才看得到公告（固定 AP 或 Mesh 都可以）。範圍、加分都是示意。</p>`],
  park: ['🅿 空車在軌道上休息、推車', `
    <h4>休息</h4><p>沒有接到指令的空車，不會一直繞圈，而是在軌道上找個不擋路的地方停下來休息（狀態燈變白色＝待機，狀態顯示「軌道上休息」）。
    可以停的地方：主幹線和區塊之間的連接線上，離分岔點夠遠、離下一個匯流點也夠遠，Bay 裡面不停。</p>
    <h4>推車</h4><p>後面有車要開過休息車的位置時，休息的車會被「推」著往前開，讓出路來（狀態顯示「被後車推著前進」），讓完再找下一個地方停。
    好幾台空車停在一起時，前面那台會被後面一台一台推走。</p>
    <h4>有任務的時候</h4><p>派車一樣找沿軌道最近的空車，休息中的車直接從原地出發。</p>
    <ul class="impact"><li>空車休息：省電、減少磨耗，主幹線上也比較不擠</li><li>代價：停的車擋到後面時，後車要先慢下來等它開走</li></ul>`],
  qtime: ['⏱ Q-time（等候時間限制）', `
    <h4>Q-time 是什麼</h4><p>Q-time（Queue time）是<b>兩道製程之間最多能等多久</b>的規定。例如晶圓做完清洗後，要在 4 小時內進爐管；
    超過時間，表面可能重新氧化或沾上微粒，這批貨就可能要重工、送工程判定，甚至報廢。</p>
    <h4>對派工和搬運的影響</h4><ul>
      <li>有 Q-time 的貨，派工時通常會被提高優先順序；越接近到期越急。</li>
      <li>搬運越少繞路越好：少回一次儲位，就少等一段時間（見「機台直送」說明）。</li>
      <li>天車異常、軌道塞車，都可能讓貨超過 Q-time。所以現場異常要盡快復歸。</li></ul>
    <h4>這個模擬</h4><p>目前還沒有模擬 Q-time，只有一般、急件、特急三種優先級。</p>
    <ul class="impact"><li>超過 Q-time：可能要重工、工程判定或報廢，損失比單純延遲大很多</li></ul>`],
  dispatch: ['📋 派工與派車邏輯（這個模擬）', `
    <p class="mut">以下是這個模擬的簡化規則，用來教學；實際工廠以 MCS／RTD 的設定為準。</p>
    <h4>第一步：決定貨要去哪（產生搬運任務）</h4>
    <table class="kt"><tr><th>貨在哪裡</th><th>要去哪裡</th></tr>
      <tr><td>STB 儲位</td><td>放滿暫存時間後（最長 40 分鐘的 30%～100%），送到沿軌道最近的空機台</td></tr>
      <tr><td>機台做完</td><td>做完時抽一次決定流向、之後不改：60% 直接送下一台機台、40% 回 STB</td></tr>
      <tr><td>　└ 送機台</td><td>從最近的 12 台空機台隨機挑一台；另有 25% 機率挑全廠任何一台（多半跨區）</td></tr>
      <tr><td>　└ 回 STB</td><td>最近的空儲位；儲位滿了就留在機台 Port 上等，不改送機台</td></tr>
      <tr><td>NTB 投貨座</td><td>最近的空儲位</td></tr>
      <tr><td>空 FOUP</td><td>留在儲位，等人員下 NTB 出庫指令</td></tr></table>
    <ul><li>特急、急件比一般貨先挑目的地，避免空機台被一般貨搶光。</li>
      <li>目的地選好就先「預約」，一個空位只給一筆任務。</li>
      <li>每顆貨開場抽一次優先級：約 3% 特急、12% 急件，其他一般；空 FOUP 一律一般。</li></ul>
    <h4>第二步：派哪台車</h4><ul>
      <li><b>中央派車</b>：任務依「特急 → 急件 → 一般」排序，同級先建立的先派；每筆派給沿軌道最近的閒置天車。</li>
      <li><b>自主接任務</b>：天車自己看附近 45 公尺內的任務來搶，範圍會隨等待時間慢慢擴大。</li>
      <li>故障、下線、手動、通訊中斷、排隊等保養的車不會被派。</li></ul>
    <h4>跟真實 RTD 的差別</h4><p>這個模擬是「<b>貨挑機台</b>」：貨準備好就找最近的空機台。
    真實工廠多半是「<b>機台挑貨</b>」：機台空了，RTD 從所有在等的貨裡，依優先級、Q-time、等待時間、recipe 等規則挑一顆上機。</p>`],
  direct: ['🔀 機台直送 vs 先回儲位', `
    <p>貨在機台做完後，有兩種走法：</p><ol>
      <li><b>先回儲位</b>：機台 → STB → 下一台機台，共兩趟搬運。</li>
      <li><b>機台直送</b>（tool-to-tool）：下一站有機台空著、而且可以收貨，就直接送過去，一趟搬運。</li></ol>
    <h4>直送的好處</h4><ul>
      <li>搬運次數變少，天車負擔和軌道擁擠降低。</li>
      <li>這顆貨等待時間變短，對有 Q-time 的製程特別有幫助。</li>
      <li>少一次取放，就少一次取放貨異常的機會。</li></ul>
    <h4>很多廠還是先回儲位的原因</h4><ul>
      <li><b>派工通常是機台挑貨</b>：一律直送，等比較久或更急的 Lot 可能被插隊。</li>
      <li><b>空著不代表能收</b>：機台可能在換 recipe、等工程確認、準備 PM，或已經預約給別的貨。</li>
      <li><b>Lot 本身可能還不能走</b>：要抽檢、被 Hold，或系統上還沒完成出站和下一站的進站。</li>
      <li><b>會佔住下一台的 Load Port</b>：送過去不能馬上開始，就卡在 Port 上擋到別的貨。</li>
      <li><b>車還沒到，機台可能被搶走</b>：所以直送一定要先預約下一台的 Port。</li></ul>
    <h4>這個模擬</h4><p>目前是混合的：機台做完約 60% 直接送下一台、40% 回 STB，是隨機分配，不是看下一台有沒有空來決定。</p>`],
};
function openInfoCard(kind, onClose) {
  if (typeof openAlarm !== 'undefined' && openAlarm) closeAlarmCard();
  maintCardOpen = false;
  const [title, body] = INFO_CARDS[kind], c = $('alarmCard');
  c.innerHTML = `<div class="hd"><span>${title}</span><button id="acClose">✕</button></div>${body}`;
  c.style.display = 'block';
  c.querySelectorAll('[data-run="e84demo"]').forEach(b => b.onclick = () => { c.style.display = 'none'; startE84Demo(); });
  $('acClose').onclick = () => { c.style.display = 'none'; if (onClose) onClose(); };
}
// 說明卡合併：同一個主題的幾張卡放在一起，卡片上方用分頁切換
const INFO_GROUPS = {
  dispatch: { title: '📋 派工與派車', tabs: [['dispatch', '派工與派車邏輯'], ['auto', '中央派車 vs 自主接任務']] },
  traffic: { title: '🚦 路權與空車休息', tabs: [['pri', '優先級與路權'], ['park', '空車休息／推車']] },
  flow: { title: '🔀 搬運流向與 Q-time', tabs: [['direct', '機台直送 vs 回儲位'], ['qtime', 'Q-time 是什麼']] },
  net: { title: '📶 無線通訊', tabs: [['comm', '固定無線 AP'], ['mesh', 'Mesh 網狀網路']],
    open: () => { const prev = showComm; setShowComm(true); return () => setShowComm(prev); },   // 看說明時先打開連線顯示；關掉說明就恢復原本的設定
    extra: () => `<div class="btns"><button id="icComm">${showComm ? '隱藏' : '顯示'}無線範圍和連線</button></div>` },
};
function openInfoGroup(name, tab) {
  const G = INFO_GROUPS[name], restore = G.open ? G.open() : null;
  const show = key => {
    openInfoCard(key, restore);
    const c = $('alarmCard'), hd = c.querySelector('.hd');
    hd.firstElementChild.textContent = G.title;
    const bar = document.createElement('div'); bar.className = 'infoTabs';
    bar.innerHTML = G.tabs.map(([k, t]) => `<button data-k="${k}" class="${k === key ? 'cur' : ''}">${t}</button>`).join('');
    hd.after(bar);
    bar.querySelectorAll('button').forEach(b => b.onclick = () => { if (b.dataset.k !== key) show(b.dataset.k); });
    const t0 = INFO_CARDS[key][0]; const sub = document.createElement('div'); sub.className = 'infoSub'; sub.textContent = t0; bar.after(sub);
    if (G.extra) { c.insertAdjacentHTML('beforeend', G.extra()); const b = $('icComm'); if (b) b.onclick = () => { setShowComm(!showComm); b.textContent = (showComm ? '隱藏' : '顯示') + '無線範圍和連線'; }; }
    c.scrollTop = 0;
  };
  show(tab || G.tabs[0][0]);
}

// 只變更下一次初始化的佔用率，不在運行途中憑空增減貨物。可以直接輸入 0～100（小數一位），也可以從常用值挑。
$('stbFill').value = String(STB_INITIAL_FILL);
{
  const input = $('stbFill'), err = $('stbFillErr');
  const apply = () => {
    const raw = input.value.trim(), v = Number(raw);
    if (raw === '' || !Number.isFinite(v) || v < 0 || v > 100) {                  // 不合法就不重新開始，標出錯誤
      err.textContent = '請輸入 0～100 之間的數字'; input.classList.add('bad'); input.focus(); return;
    }
    const url = new URL(location.href); url.searchParams.set('stbFill', String(Math.round(v * 10) / 10)); location.href = url.href;
  };
  input.addEventListener('input', () => { err.textContent = ''; input.classList.remove('bad'); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
  $('applyStbFill').onclick = apply;
}

;

// ===== walk.js =====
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
//   黃光區、白光區的光色和燈具排列在 walklight.js
let walkCeil = null;
function walkCeiling() {
  if (walkCeil) return walkCeil;
  const tinted = m => { m.toneMapped = false; m.onBeforeCompile = s => {  // 天花板、燈具：也照所在的區換顏色（畫面上的顏色，不是線性空間）
    s.uniforms.ohtZone = { value: WTINT.zone }; s.uniforms.ohtWalk = { value: WTINT.on };
    s.vertexShader = 'varying vec2 vWp;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vec4 wq = vec4(transformed, 1.);\n#ifdef USE_INSTANCING\n wq = instanceMatrix * wq;\n#endif\n vWp = (modelMatrix * wq).xz;');
    s.fragmentShader = 'varying vec2 vWp;\n' + WTINT.glsl + s.fragmentShader.replace('#include <encodings_fragment>', 'gl_FragColor.rgb *= mix(vec3(1.), ' + m.userData.yel + ', ohtYellow(vWp));\n#include <encodings_fragment>');
  }; return m; };
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  g.fillStyle = '#dde2e5'; g.fillRect(0, 0, 128, 128); g.strokeStyle = '#b9c0c5'; g.lineWidth = 4; g.strokeRect(0, 0, 128, 128);   // 比燈具暗一點：天花板是被地面反射的光照亮的，燈才會看起來在發光
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(FLOOR_W / 1.2, FLOOR_D / 1.2); t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  walkCeil = new THREE.Group();
  const cm = new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide }); cm.userData.yel = 'vec3(1., .86, .43)';
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W, FLOOR_D), tinted(cm));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(0, WLIT.y + .05, FLOOR_Z); walkCeil.add(ceil);
  const lm = new THREE.MeshBasicMaterial({ color: 0xffffff }); lm.userData.yel = 'vec3(1., .9, .5)';
  const lamps = new THREE.InstancedMesh(new THREE.BoxGeometry(WLIT.w, 0.04, WLIT.d), tinted(lm), 1000), o = new THREE.Object3D(); let n = 0;
  for (let x = -FLOOR_W / 2 + WLIT.x; x < FLOOR_W / 2 - 2; x += WLIT.dx) for (let zz = FLOOR_Z - FLOOR_D / 2 + WLIT.z; zz < FLOOR_Z + FLOOR_D / 2 - 2; zz += WLIT.dz) {
    o.position.set(x, WLIT.y, zz); o.updateMatrix(); lamps.setMatrixAt(n++, o.matrix); }
  lamps.count = n; lamps.frustumCulled = false; walkCeil.add(lamps);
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

;

// ===== mtl.js =====
// mtl.js — 車輛維修區 MTL（Maintenance Lifter）觸控螢幕：裝在捲揚機控制箱正面
//   照現場三菱觸控面板（Mirle 軟體）的畫面：主畫面、人員叫車操作、手動運轉操作、操作畫面選單、MASTER／模式設定、Car ID 數字鍵盤
//   螢幕是一張畫布貼圖；人員視角走到控制箱前，用滑鼠直接點螢幕上的按鈕（離太遠點一下，會先走到螢幕前面）
//   按鈕真的會控制捲揚機：
//     自動模式＋運轉啟動（上位控制）：系統排進維修區的車照常自動進出；人員叫車 Car out／Car in 也在這個模式
//     手動模式（本地控制）：人員自己操作 ALN／HID／STP(B)、有車／無車上下定位，系統不會把車派到這台
//   機構：ALN 歸正（夾緊＝活動軌道鎖在固定軌道上）、HID 取電器（伸出＝供電）、STP(B) 擋車（跟 ALN 連動：夾緊縮回、放鬆伸出）
//   在席檢知 E／Car.E：綠燈＝沒東西，不亮＝有東西

const MTL_W = 1024, MTL_H = 720, MTL_NEAR = 1.4, MTL_SW = 0.42;   // 畫布大小；離螢幕多近才算「按得到」（公尺）；螢幕寬（公尺，照片上的大螢幕）
const MTL_FONT = '"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif';

function mtlInit(L) {
  L.mtl = { alive: true, hostMessage: '', lastSync: null, mode: 'auto', run: true, ctrlF: null, aln: 'clamp', hid: 'out', stp: 'in', mv: 0, mvTo: 0, stopped: false, load: 12,
    seq: [], busy: false, cid: '20', emo: false, alarm: false, inDone: false, msg: '', passSide: null, passT: 0, autoRepair: false,
    hs: { oReq: 0, oRep: 0, oSafe: 0, oRc: '----', oCid: '00', iReq: 0, iRep: 0, iSafe: 0, iRc: '----', iCid: '00' },
    ui: { pg: 'main', pop: null, kb: '', press: null }, dirty: true, drawT: 0 };
}
const mtlCtrl = M => M.ctrlF || (M.mode === 'auto' && M.run ? '上位控制' : '本地控制');
const mtlOnline = M => M.alive !== false && M.mode === 'auto' && M.run && !M.alarm && !M.emo && mtlCtrl(M) === '上位控制';
// 動作暫停：自動模式按了運轉停止、EMO 按下、或 EMO 復歸後還沒按異常清除
const mtlFrozen = M => M.alive === false || (M.mode === 'auto' && !M.run) || M.emo || M.alarm;
const mtlAtUp = L => L.rail <= 0.0005, mtlAtDn = L => L.rail >= 0.9995;
const mtlCar = L => L.busy && MAINT_STATES.includes(L.busy.state) ? L.busy : null;   // 台面上的車（還在路上的不算）
// 系統可以把排隊的車派到這台：上位控制、沒有動作中、台面在上面而且軌道接好
function mtlEntryReason(L) {
  const M = L.mtl;
  if (M.alive === false) return 'MTL 通訊中斷';
  if (mtlFrozen(M)) return 'MTL 停止／EMO／警報中';
  if (!mtlAtUp(L) || M.mv) return 'MTL 台面不在上定位或升降中';
  if (M.aln !== 'clamp') return 'ALN 未夾緊';
  if (M.hid !== 'out') return 'HID 取電器未伸出';
  if (M.stp !== 'in') return 'STP(B) 擋車器未縮回';
  return '';
}
const mtlEntryReady = L => !mtlEntryReason(L);
const mtlReady = L => mtlOnline(L.mtl) && !L.mtl.seq.length && !L.mtl.mv && mtlEntryReady(L);
const mtlPosMm = L => -8 - (H - liftY(L.rail)) * 1000;
function mtlSetAln(M, a) { M.aln = a; M.stp = a === 'clamp' ? 'in' : 'out'; }
function mtlMove(L, to) { const M = L.mtl; M.mvTo = to; M.mv = Math.sign(to - L.rail); M.stopped = false; }
function mtlByCid(cid) { return vehicles.find(v => +v.id.slice(1) === +cid) || null; }
// OHTC 不能把這台車派過來的原因（沒問題回傳空字串）
function mtlCantCall(v, L) {
  if (!v) return '沒有這台車';
  if (L.busy) return 'MTL 台面已經有車或已預約';
  if (v.fault || v.estop) return `${v.id} 異常中`;
  if (v.manual) return `${v.id} 是手動模式`;
  if (v.operatorPause) return `${v.id} 操作暫停中`;
  if (!commOk(v)) return `${v.id} 通訊中斷`;
  if (v.state === 'toMaint' || MAINT_STATES.includes(v.state)) return `${v.id} 已經在維修流程`;
  if (v.carry || v.state === 'toDrop' || TRANSFERRING.includes(v.state)) return `${v.id} 車上有貨／任務中`;
  return '';
}
// 把車派到這台 MTL（人員叫車）：還沒取到貨的任務取消，排隊等維修的話從排隊拿出來
function mtlDispatch(v, L) {
  if (!mtlEntryReady(L)) return false;
  if (v.state === 'toPick') cancelPick(v);
  const qi = maintQueue.indexOf(v); if (qi >= 0) maintQueue.splice(qi, 1);
  if (!setTarget(v, L)) return false;
  v.maintReq = 'call'; v.state = 'toMaint'; v.lifter = L; L.busy = v; v.parked = false;
  return true;
}
// 車開到台面上停好（simulation.js 到達捲揚機時呼叫）
function mtlArrive(v) {
  const L = v.lifter, M = L.mtl;
  if (!mtlEntryReady(L)) { v.v = 0; v.target = { seg: L.seg, d: L.d }; M.msg = `等待進車：${mtlEntryReason(L)}`; M.dirty = true; return false; }
  v.state = 'repair'; v.v = 0; v.lift = L.rail; v.mtlLowered = false;
  M.passSide = 'B'; M.passT = simTime + 0.8; M.dirty = true;
  log(`🔧 ${v.id} 開到${L.name}台面上`);
}
// 車離開台面、回到軌道
function mtlRelease(L) {
  const v = L.busy, M = L.mtl; if (!v || !mtlEntryReady(L)) return;
  v.lift = 0; v.lifter = null; L.busy = null; L.rail = 0; maintDone++;
  const why = v.maintReq; v.maintReq = null; v.mtlLowered = false;
  v.state = 'idle'; v.route = []; v.target = null; v.pushed = false; v.standby = simTime + ONLINE_STANDBY;
  M.passSide = 'F'; M.passT = simTime + 0.8; M.autoRepair = false; M.dirty = true;
  if (v.offline) log(`✔ ${v.id} 離開${L.name}回到軌道；仍是下線狀態，確認沒問題後請切上線`);
  else log(`✔ ${v.id} 離開${L.name}，回到軌道重新上線${why === 'call' ? '（人員叫車）' : ''}`);
}
// 台面上有車：放鬆 ALN → HID 縮回 → 有車下定位
function mtlLowerSteps(L, v) {
  const M = L.mtl;
  return [{ msg: `${v.id} 停到台面上（Car.E 熄滅＝有車）`, w: 0.8 },
    { do: () => mtlSetAln(M, 'loose'), msg: '自動：ALN 放鬆 → STP(B) 伸出', w: 0.9 },
    { do: () => { M.hid = 'in'; }, msg: '自動：HID 縮回', w: 0.8 },
    { msg: '自動：有車下定位', move: 1 },
    { do: () => {
      v.mtlLowered = true; M.hs.oReq = M.hs.oRep = M.hs.oSafe = 0; M.hs.oRc = '----'; M.hs.oCid = '00'; M.busy = false;
      if (v.maintReq === 'call') { M.msg = '到達下定位，可以維修'; log(`🔧 ${v.id} 降到地面（人員叫車），按「MTL Car In模式」送回軌道`); }
      else { v.timer = (v.maintReq === 'pm' ? PM_TIME : REPAIR_TIME) * (0.75 + rndA() * 0.5); M.autoRepair = true; M.msg = '到達下定位，維修中'; log(`🔧 ${v.id} 已降到地面，開始${v.maintReq === 'pm' ? '定期保養' : '維修'}`); }
    } }];
}
// 送回軌道：有車上定位 → ALN 夾緊 → HID 伸出 → 跟 OHTC 交握 → 車開走
function mtlCarInSteps(L, auto) {
  const M = L.mtl, v = L.busy;
  return [{ msg: L.rail > 0 ? '自動：有車上定位' : '', move: 0 },
    { do: () => mtlSetAln(M, 'clamp'), msg: '自動：ALN 夾緊 → STP(B) 縮回', w: 0.9 },
    { do: () => { M.hid = 'out'; }, msg: '自動：HID 伸出', w: 0.8 },
    { do: () => { M.hs.iReq = 1; M.hs.iCid = v.id.slice(1); }, msg: 'MTL Car In Data Check Request', w: 0.9 },
    { do: () => { M.hs.iRep = 1; M.hs.iRc = '0'; }, msg: 'OHTC 回覆 Car In Reply', w: 0.9 },
    { do: () => { M.hs.iSafe = 1; }, msg: 'Car In Safe Check OK，天車上線開回軌道', w: 0.6 },
    { do: () => mtlRelease(L), w: auto ? 1.5 : 0 },
    { do: () => {
      M.busy = false;
      if (auto) { M.hs.iReq = M.hs.iRep = M.hs.iSafe = 0; M.hs.iRc = '----'; M.hs.iCid = '00'; M.msg = '入車完成'; }
      else { M.inDone = true; M.msg = '車已離開台面，請按「入車完成確認」'; }
    } }];
}

// ---------- 每一步模擬 ----------
function mtlTick(dt) {
  for (const L of LIFTERS) {
    const M = L.mtl;
    if (L.busy && !vehicles.includes(L.busy)) { L.busy = null; M.seq = []; M.busy = false; M.autoRepair = false; }   // 車被移除了
    const frozen = mtlFrozen(M);                                    // 運轉停止／EMO：動作暫停
    let car = mtlCar(L);
    // 人員用天車自己的操作介面（寸動、詳細走行）把車開離台面：車已經不在台面上，MTL 放開這台車
    if (car && (car.seg !== L.seg || Math.abs(car.d - L.d) > VLEN / 2)) {
      log(`🔧 ${car.id} 由人員手動開離${L.name}台面`);
      M.seq = []; M.busy = false; mtlRelease(L); M.msg = `${car.id} 已手動開離台面（Car.E 亮綠燈＝沒車）`; car = null;
    }
    if (M.mv && !frozen) {
      L.rail = Math.min(1, Math.max(0, L.rail + M.mv * dt / LIFT_TIME));
      if ((M.mv > 0 && L.rail >= M.mvTo) || (M.mv < 0 && L.rail <= M.mvTo)) { L.rail = M.mvTo; M.mv = 0; if (!M.seq.length) M.msg = '到位'; }
    }
    M.load = M.mv && !frozen ? (car ? 48 : 22) + rndA() * 6 : car ? 35 : 12;
    if (car) { car.lift = L.rail; car.state = M.mv > 0 && !frozen ? 'maintLower' : M.mv < 0 && !frozen ? 'maintRaise' : 'repair'; }
    if (!frozen) mtlRun(L, dt);
    // 系統送來維修的車（故障／定期保養）：上位控制時自動降下去、倒數維修時間、修好自動送回
    car = mtlCar(L);                                                    // 上面的步驟可能剛把車送走
    if (car && car.maintReq !== 'call' && mtlOnline(M) && !M.seq.length && !M.mv) {
      if (!car.mtlLowered) { M.busy = 'auto'; M.seq = mtlLowerSteps(L, car); }
      else if (M.autoRepair) {
        car.timer -= dt;
        if (car.timer <= 0) { car.timer = 0; M.autoRepair = false; log(`🔧 ${car.id} ${car.maintReq === 'pm' ? '保養' : '維修'}完成，捲揚機上升`); M.busy = 'auto'; M.seq = mtlCarInSteps(L, true); }
      }
    }
  }
}
// 依序執行動作步驟：{ do, msg, w（做完等幾秒）, move（台面移到 0 上／1 下，等到位）, until（等條件成立）}
function mtlRun(L, dt) {
  const M = L.mtl;
  for (let n = 0; n < 20 && M.seq.length; n++) {
    const s = M.seq[0];
    if (s.t === undefined) {
      s.t = s.w || 0;
      if (s.msg) M.msg = s.msg;
      if (s.do) s.do();
      if (s.move !== undefined) mtlMove(L, s.move);
      M.dirty = true;
      if (M.seq[0] !== s) continue;                                    // do 裡面換掉了後面的步驟
    }
    if (s.move !== undefined) { if (M.stopped) { M.seq = []; M.busy = false; return; } if (M.mv) return; }
    if (s.until && !s.until()) return;
    if (s.t > 0) { s.t -= dt; return; }
    M.seq.shift();
  }
}

// ---------- 按鈕 ----------
function mtlAct(L, a) {
  const M = L.mtl, U = M.ui, m = t => { M.msg = t; };
  M.dirty = true;
  // EMO：按下中什麼都不能操作（只能切畫面）；旋轉復歸後要先按「異常清除」
  const nav = a === 'menu' || a === 'close' || a.startsWith('pg:') || a === 'popAuto' || a === 'popMode' || a === 'lock' || a === 'na' || a === 'alarmStop';
  if (M.alive === false && !nav) return m('MTL 通訊中斷，命令未送出');
  if (M.emo && !nav) return m('EMO 緊急停止中：先把 EMO 旋轉復歸，再按「異常清除」');
  if (M.alarm && a === 'alarmClr') { M.alarm = false; log(`✔ ${L.name} MTL 異常清除`); return m(M.mode === 'auto' ? '異常清除：按「自動運轉操作 → 運轉啟動」恢復自動運轉' : '異常清除完成'); }
  if (M.alarm && !nav) return m('異常中（EMO）：請先按「異常清除」');
  if (a === 'menu') { U.pop = U.pop === 'menu' ? null : 'menu'; return; }
  if (a === 'close') { U.pop = null; return; }
  if (a === 'popAuto') { U.pop = 'auto'; return; }
  if (a === 'popMode') { U.pop = 'mode'; return; }
  if (a === 'ctlUp') { if (!(M.mode === 'auto' && M.run)) return m('要在自動模式＋運轉啟動下才能切上位控制'); M.ctrlF = '上位控制'; return m('控制權：上位控制'); }
  if (a === 'ctlLo') { if (M.seq.length) return m('叫車流程進行中，不能切本地控制'); M.ctrlF = '本地控制'; return m('控制權：本地控制（OHTC 叫車、系統送修暫時無效）'); }
  if (a.startsWith('pg:')) { U.pg = a.slice(3); U.pop = null; return; }
  if (a === 'lock') return;
  if (a === 'na') return m('這個畫面的內容還沒做');
  if (a === 'alarmStop') return m('警報停止：蜂鳴器關閉');
  if (a === 'alarmClr') return m('異常清除');
  if (a === 'key') { U.pop = 'kb'; U.kb = ''; return; }
  if (a.startsWith('n:')) { if (U.kb.length < 3) U.kb += a.slice(2); return; }
  if (a === 'bs') { U.kb = U.kb.slice(0, -1); return; }
  if (a === 'clr') { U.kb = ''; return; }
  if (a === 'ent') { if (!U.kb) return m('請輸入車號'); M.cid = String(+U.kb).padStart(2, '0'); U.pop = null; return m(`Car ID 設為 ${M.cid}${mtlByCid(M.cid) ? `（V${M.cid}）` : '（找不到這台車）'}`); }
  if (a === 'auto') {
    if (M.seq.length || M.mv) return m('動作中不能切模式');
    if (!mtlAtUp(L) || M.aln !== 'clamp' || M.hid !== 'out') return m('切自動前，台面要在 UP、ALN 夾緊、HID 伸出');
    M.mode = 'auto'; M.ctrlF = null; if (U.pg === 'manual') U.pg = 'main'; return m('切成自動模式，再按「運轉啟動」');
  }
  if (a === 'manual') { if (M.seq.length || M.mv) return m('動作中不能切模式'); M.mode = 'manual'; M.run = false; M.ctrlF = null; return m('切成手動模式（自動切到本地控制，系統不會派車過來）'); }
  if (a === 'run') { if (M.mode !== 'auto') return m('要先切「自動模式」才能運轉啟動'); M.run = true; M.ctrlF = null; return m('運轉啟動：自動切到上位控制，可以用人員叫車'); }
  if (a === 'halt') { M.run = false; M.ctrlF = null; return m(M.seq.length || M.mv ? '運轉停止：自動動作暫停（按運轉啟動繼續）' : '運轉停止（自動切到本地控制）'); }
  const callOk = () => {
    if (!(M.mode === 'auto' && M.run)) { m('人員叫車要在「自動模式＋運轉啟動」下'); return false; }
    if (mtlCtrl(M) !== '上位控制') { m('目前是本地控制，OHTC 叫車無效（模式設定 → 上位控制）'); return false; }
    return true;
  };
  if (a === 'carOut') {
    if (!callOk()) return;
    if (M.seq.length || M.mv) return m('動作中');
    if (L.busy) return m(mtlCar(L) ? '台面上已經有車' : `${L.busy.id} 正在開過來`);
    if (!mtlEntryReady(L)) return m(mtlEntryReason(L));
    const cid = M.cid, fail = why => { M.hs.oRep = 1; M.hs.oRc = '1'; M.msg = `OHTC 回覆 Return Code 1：${why}`;
      M.seq.splice(1, Infinity, { w: 2.5 }, { do: () => { M.hs.oReq = M.hs.oRep = M.hs.oSafe = 0; M.hs.oRc = '----'; M.hs.oCid = '00'; M.busy = false; } }); };
    let v = null;
    M.busy = 'out';
    M.seq = [{ do: () => { M.hs.oReq = 1; M.hs.oCid = cid; }, msg: `MTL Car Out Request：叫 ${cid} 號車`, w: 0.9 },
      { do: () => { v = mtlByCid(cid); const why = mtlCantCall(v, L); if (why) return fail(why); M.hs.oRep = 1; M.hs.oRc = '0'; M.msg = 'OHTC 回覆 Car Out Reply'; }, w: 0.9 },
      { do: () => { if (!mtlDispatch(v, L)) return fail(mtlEntryReason(L) || '路線不通'); M.hs.oSafe = 1; M.msg = `Car Out Safe Check OK，OHTC 派 ${v.id} 開過來`; log(`🔧 ${L.name} 人員叫車：${v.id} 開往維修區`); } },
      { until: () => mtlCar(L) === v },
      { do: () => { M.seq.splice(1, Infinity, ...mtlLowerSteps(L, v)); } }];
    return;
  }
  if (a === 'cancelOut') {
    if (M.busy !== 'out') return m('沒有進行中的 Car out 命令');
    const v = L.busy; if (v && mtlCar(L)) return m('車已經進台面，不能取消');
    if (v) { v.state = 'idle'; v.maintReq = null; v.lifter = null; v.target = null; v.route = []; L.busy = null; }
    M.seq = []; M.busy = false; M.hs.oReq = M.hs.oRep = M.hs.oSafe = 0; M.hs.oRc = '----'; M.hs.oCid = '00';
    return m('已取消 Car out 命令');
  }
  if (a === 'carIn') {
    if (!callOk()) return;
    if (M.seq.length || M.mv) return m('動作中');
    if (!mtlCar(L)) return m('台面上沒有車');
    M.busy = 'in'; M.inDone = false; M.autoRepair = false; M.seq = mtlCarInSteps(L, false); return;
  }
  if (a === 'inDone') { if (!M.inDone) return m('還沒有完成入車的車'); M.inDone = false; M.hs.iReq = M.hs.iRep = M.hs.iSafe = 0; M.hs.iRc = '----'; M.hs.iCid = '00'; return m('入車完成確認'); }
  if (a === 'servoStop') { if (M.mv) { M.mv = 0; M.stopped = true; return m('伺服軸停止：升降中斷'); } return m('伺服軸停止'); }
  // 以下是手動模式的操作
  const man = () => { if (M.mode !== 'manual') { m('要先切「手動模式」（主畫面 → 自動運轉操作）'); return false; } if (M.seq.length || M.mv) { m('動作中'); return false; } return true; };
  const linked = () => mtlAtUp(L) && M.stp === 'in' && M.hid === 'out' && M.aln === 'clamp';
  if (a === 'driveIn') {
    if (!man()) return;
    if (L.busy) return m(mtlCar(L) ? '台面上已經有車' : `${L.busy.id} 正在開過來`);
    if (!linked()) return m('台面要在 UP、ALN 夾緊（STP 縮回）、HID 伸出，車才開得進來');
    const v = mtlByCid(M.cid), why = mtlCantCall(v, L); if (why) return m(`不能開進來：${why}（車號在「人員叫車操作」的 Car ID 設定）`);
    if (!mtlDispatch(v, L)) return m('路線不通');
    log(`🔧 人員把 ${v.id} 手動開往${L.name}`);
    return m(`（模擬）人員把 ${v.id} 手動開往維修區，開到台面上 Car.E 會熄滅`);
  }
  if (a === 'driveOut') {
    if (!man()) return;
    if (!mtlCar(L)) return m('台面上沒有車');
    if (!linked()) return m('台面要在 UP、ALN 夾緊（STP 縮回）、HID 伸出，車才開得出去');
    mtlRelease(L); return m('（模擬）人員把天車手動開出維修區');
  }
  if (a === 'alnC') { if (!man()) return; if (!mtlAtUp(L)) return m('MTL 不在 UP 位置，ALN 不能夾緊'); mtlSetAln(M, 'clamp'); return m('歸正 ALN 夾緊 → STP(B) 自動縮回'); }
  if (a === 'alnL') { if (!man()) return; if (L.busy && !mtlCar(L)) return m(`${L.busy.id} 正在開過來，ALN 不能放鬆`); mtlSetAln(M, 'loose'); return m('歸正 ALN 放鬆 → STP(B) 自動伸出'); }
  if (a === 'hidO') { if (!man()) return; if (!mtlAtUp(L)) return m('台面不在 UP，HID 不能伸出'); M.hid = 'out'; return m('HID 伸出'); }
  if (a === 'hidI') { if (!man()) return; if (L.busy && !mtlCar(L)) return m(`${L.busy.id} 正在開過來，HID 不能縮回`); M.hid = 'in'; return m('HID 縮回'); }
  if (a === 'stpO') { if (!man()) return; if (L.busy && !mtlCar(L)) return m(`${L.busy.id} 正在開過來，STP(B) 不能伸出`); M.stp = 'out'; return m('STP(B) 伸出'); }
  if (a === 'stpI') { if (!man()) return; if (M.aln === 'loose') return m('ALN 放鬆中，STP(B) 要擋著，不能縮回'); M.stp = 'in'; return m('STP(B) 縮回'); }
  if (['upE', 'upC', 'dnE', 'dnC'].includes(a)) {
    if (!man()) return;
    const withCar = a.endsWith('C'), car = mtlCar(L), dn = a.startsWith('dn');
    if (withCar && !car) return m('台面上沒有車，請用「無車」定位');
    if (!withCar && car) return m('台面上有車，請用「有車」定位');
    if (!withCar && L.busy) return m(`${L.busy.id} 正在開過來，台面不能動`);
    if (dn) { if (M.aln !== 'loose') return m('ALN 還夾著，先「歸正ALN 放鬆」才能降'); if (M.hid !== 'in') return m('HID 還伸著，先「HID 縮回」才能降'); if (mtlAtDn(L)) return m('已經在下定位'); }
    else if (mtlAtUp(L)) return m('已經在上定位');
    mtlMove(L, dn ? 1 : 0); return m(`${withCar ? '有車' : '無車'}${dn ? '下' : '上'}定位`);
  }
}

// ---------- 畫面（畫在畫布上，貼到 3D 螢幕）----------
const MTL_STY = { b: ['#1d6fd6', '#fff'], c: ['#4cc6e6', '#0b2a3a'], g: ['#2fcf3a', '#0a3a0a'], r: ['#e2332b', '#fff'], d: ['#5b636b', '#c9ced3'], gr: ['#5b636b', '#eee'], k: ['#111', '#ffd04a'] };
function mtlRR(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r); g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h); g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath(); }
function mtlTxt(g, s, x, y, size, color, align = 'center') {
  g.font = `${size}px ${MTL_FONT}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = 'middle';
  const ls = String(s).split('\n'), lh = size * 1.18; ls.forEach((t, i) => g.fillText(t, x, y + (i - (ls.length - 1) / 2) * lh));
}
function mtlBox(g, x, y, w, h, fill, txt, size = 18, color = '#111', align = 'center') {
  g.fillStyle = fill; g.fillRect(x, y, w, h);
  if (txt !== undefined) mtlTxt(g, txt, align === 'left' ? x + 8 : x + w / 2, y + h / 2, size, color, align);
}
function mtlBtn(D, x, y, w, h, label, sty, a, size = 20, dim) {
  const g = D.g, [bg, fg] = MTL_STY[sty || 'b'], pressed = a && D.M.ui.press === a;
  g.globalAlpha = dim ? 0.55 : 1;
  mtlRR(g, x, y, w, h, 5); g.fillStyle = bg; g.fill();
  if (pressed) { g.fillStyle = 'rgba(0,0,0,.28)'; g.fill(); }
  g.lineWidth = 2; g.strokeStyle = '#333'; g.stroke();
  mtlTxt(g, label, x + w / 2, y + h / 2 + (pressed ? 2 : 0), size, fg);
  g.globalAlpha = 1;
  if (a) D.hits.push({ x, y, w, h, a });
}
function mtlLamp(g, x, y, w, h, label, on, al) {
  g.fillStyle = al ? '#e2332b' : on ? '#2fcf3a' : '#3b4148'; g.fillRect(x, y, w, h);
  g.strokeStyle = '#333'; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, w - 2, h - 2);
  mtlTxt(g, label, x + w / 2, y + h / 2, 17, al ? '#fff' : on ? '#0a3a0a' : '#ddd');
}
function mtlDot(g, x, y, on) { g.beginPath(); g.arc(x, y, 9, 0, Math.PI * 2); g.fillStyle = on ? '#39e23f' : '#333'; g.fill(); }
// 俯視圖（照現場畫面）：HID 三組「II」在上面那條軌道、ALN 兩組在下面、STP(B) 在台面右邊；伸出＝黃、收回＝灰
function mtlDiag(D, ox, oy, s) {
  const g = D.g, M = D.M, L = D.L, ho = M.hid === 'out', ac = M.aln === 'clamp', so = M.stp === 'out';
  const YEL = '#f2c21b', GRY = '#a9b0b6', CAP = '#6b7178', GRN = '#2fcf3a', OFF = '#cfd3d6';
  const pass = simTime < M.passT ? M.passSide : null, eL = pass === 'F' ? OFF : GRN, eR = pass === 'B' ? OFF : GRN, cE = mtlCar(L) ? OFF : GRN;
  g.save(); g.translate(ox, oy); g.scale(s, s);
  const R = (x, y, w, h, c, st) => { g.fillStyle = c; g.fillRect(x, y, w, h); if (st) { g.strokeStyle = st; g.lineWidth = 1 / s * 1.5; g.strokeRect(x, y, w, h); } };
  const T = (t, x, y, c = '#111', al = 'left') => { g.font = `9px ${MTL_FONT}`; g.fillStyle = c; g.textAlign = al; g.textBaseline = 'alphabetic'; g.fillText(t, x, y); };
  const II = (x, y, Lh, col, up) => { const w = 18;
    if (!up) { R(x, y, w, 6, CAP); R(x + 3, y + 6, 4, Lh, col); R(x + 11, y + 6, 4, Lh, col); R(x, y + 6 + Lh, w, 5, col); }
    else { R(x, y - 6, w, 6, CAP); R(x + 3, y - 6 - Lh, 4, Lh, col); R(x + 11, y - 6 - Lh, 4, Lh, col); R(x, y - 11 - Lh, w, 5, col); } };
  T('E(F)', 6, 12); T('ALN(F)', 64, 12); T('HID取電器', 128, 12); T('ALN(B)', 236, 12); T('E(B)', 300, 12);
  R(60, 34, 210, 136, '#2f6fd6');
  R(6, 22, 320, 14, '#e6e8ea', '#999');
  R(10, 25, 9, 9, eL); R(24, 25, 9, 9, eL); T('P(F)', 8, 46);
  R(296, 25, 9, 9, eR); R(310, 25, 9, 9, eR); T('P(B)', 286, 46);
  R(118, 24, 12, 11, cE, '#555'); T('Car.E', 104, 48, '#fff');
  [66, 150, 238].forEach(x => II(x, 24, ho ? 12 : 3, ho ? YEL : GRY, false));
  R(125, 84, 80, 40, '#e9e3c8', '#bbb'); T('MTL', 165, 100, '#c79a00', 'center'); T('Stage', 165, 114, '#c79a00', 'center');
  T(`${Math.round(L.rail * 100)}%`, 165, 140, '#fff', 'center');
  T('STP(F)', 14, 104);
  II(296, 58, so ? 16 : 3, so ? YEL : GRY, false); II(296, 150, so ? 16 : 3, so ? YEL : GRY, true); T('STP(B)', 286, 110);
  R(6, 170, 320, 14, '#e6e8ea', '#999');
  [66, 238].forEach(x => II(x, 182, ac ? 12 : 3, ac ? YEL : GRY, true));
  T('ALN(F)', 64, 198); T('← Flow', 140, 198); T('ALN(B)', 236, 198);
  g.restore();
}
function mtlLamps(D, x, y, w) {
  const M = D.M, L = D.L, frozen = mtlFrozen(M);
  [['Swing Sensor', !M.mv || frozen], ['UP Position', mtlAtUp(L)], ['Down Position', mtlAtDn(L)], ['HID步進啟動', M.hid === 'out'], ['HID步進異常', false, false]]
    .forEach(([t, on], i) => mtlLamp(D.g, x, y + i * 56, w, 48, t, on));
}
const MTL_LEGEND = 'E=在席檢 P=凸出檢 (F)=前側 (B)=後側\n在席檢知：綠燈＝沒東西，不亮＝有東西';
function mtlPageMain(D) {
  const g = D.g, M = D.M;
  mtlDiag(D, 10, 88, 1.62);
  mtlTxt(g, MTL_LEGEND, 14, 462, 18, '#111', 'left');
  mtlLamps(D, 606, 92, 150);
  mtlBtn(D, 768, 92, 244, 84, '自動\n運轉操作', M.mode === 'auto' && M.run ? 'g' : 'b', 'popAuto', 22);
  mtlBtn(D, 768, 188, 244, 64, '模式設定', 'b', 'popMode', 22);
  mtlBtn(D, 768, 264, 244, 64, '半自動操作', 'b', 'na', 22);
  const v = D.L.busy;
  mtlBox(g, 768, 342, 244, 150, '#d6dade');
  mtlTxt(g, `目前：${M.mode === 'auto' ? '自動模式' : '手動模式'}\n${M.run ? '運轉中' : '運轉停止'}\n${mtlCtrl(M)}${M.ctrlF ? '（手動指定）' : ''}\n台面：${v ? v.id + (mtlCar(D.L) ? '' : '（開過來中）') : '無車'}`, 780, 417, 19, '#111', 'left');
}
function mtlPageCall(D) {
  const g = D.g, M = D.M, s = M.hs;
  mtlBox(g, 12, 92, 180, 36, '#d6dade', 'Car ID Keyin', 19);
  mtlBtn(D, 12, 132, 180, 74, M.cid, 'k', 'key', 42);
  ['OHTC出車', 'MTL出車', 'MTL入車'].forEach((n, i) => {
    const y = 222 + i * 118, on = (i < 2 && M.busy === 'out') || (i === 2 && M.busy === 'in');
    mtlDot(g, 24, y + 10, on); mtlTxt(g, '動作中', 40, y + 10, 17, '#111', 'left');
    mtlBtn(D, 12, y + 28, 180, 72, `${n}\n流程狀態`, 'gr', null, 18);
  });
  const table = (x, w, rows) => rows.forEach(([n, val, dot], i) => {
    const y = 166 + i * 54;
    mtlBox(g, x, y, w - 124, 50, '#d6dade', n, 17, '#111', 'left');
    mtlBox(g, x + w - 122, y, 122, 50, '#22272c');
    if (dot) mtlDot(g, x + w - 61, y + 25, val); else mtlTxt(g, val, x + w - 61, y + 25, 19, '#ffd04a');
  });
  mtlBtn(D, 206, 92, 194, 64, '取消Car out命令', 'c', 'cancelOut', 19);
  mtlBtn(D, 406, 92, 194, 64, 'MTL Car out模式', 'c', 'carOut', 19);
  table(206, 394, [['MTL Car Out Request', s.oReq, 1], ['Car NO. ID', s.oCid], ['Action Type', s.oReq ? 'Car Out' : 'Undefined'], ['Cancel', 'nothing'], ['MTL Car Out Reply', s.oRep, 1], ['OHTC Return Code', s.oRc], ['Car Out Safe Check', s.oSafe, 1]]);
  mtlBtn(D, 612, 92, 198, 64, '入車完成確認', M.inDone ? 'g' : 'c', 'inDone', 19);
  mtlBtn(D, 816, 92, 198, 64, 'MTL Car In模式', 'c', 'carIn', 19);
  table(612, 402, [['MTL Car In Data Check Request', s.iReq, 1], ['Car NO. ID', s.iCid], ['MTL Car In Reply', s.iRep, 1], ['OHTC Return Code', s.iRc], ['Car In Safe Check', s.iSafe, 1]]);
}
function mtlPageManual(D) {
  const g = D.g, M = D.M, L = D.L, car = !!mtlCar(L);
  mtlDiag(D, 8, 86, 1.44);
  [['alnC', '歸正ALN\n夾緊', M.aln === 'clamp'], ['hidO', 'HID伸出', M.hid === 'out'], ['stpO', 'STP (B)\n伸出', M.stp === 'out'],
   ['alnL', '歸正ALN\n放鬆', M.aln === 'loose'], ['hidI', 'HID縮回', M.hid === 'in'], ['stpI', 'STP (B)\n縮回', M.stp === 'in']]
    .forEach(([a, t, on], i) => mtlBtn(D, 10 + (i % 3) * 172, 392 + Math.floor(i / 3) * 68, 166, 62, t, on ? 'g' : 'c', a, 19));
  mtlBtn(D, 10, 530, 256, 60, '（模擬）人員把天車\n手動開進來', 'gr', 'driveIn', 17);
  mtlBtn(D, 272, 530, 256, 60, '（模擬）人員把天車\n手動開出去', 'gr', 'driveOut', 17);
  mtlLamps(D, 540, 92, 138);
  g.strokeStyle = '#4cc6e6'; g.lineWidth = 2; g.strokeRect(690, 90, 324, 500);
  mtlTxt(g, 'MTL 現在位置值', 702, 120, 18, '#111', 'left');
  mtlBox(g, 860, 104, 144, 34, '#111', `${mtlPosMm(L).toFixed(4)}mm`, 17, '#39e23f');
  mtlTxt(g, '電機負載', 702, 166, 18, '#111', 'left');
  mtlBox(g, 860, 150, 144, 34, '#111', `${M.load.toFixed(1)}%`, 17, '#39e23f');
  mtlBtn(D, 702, 200, 148, 78, '無車上\n定位', 'c', 'upE', 20);
  mtlBtn(D, 856, 200, 148, 78, '有車上\n定位', mtlAtUp(L) && car ? 'g' : 'c', 'upC', 20);
  mtlBtn(D, 702, 286, 148, 78, '無車下\n定位', 'c', 'dnE', 20);
  mtlBtn(D, 856, 286, 148, 78, '有車下\n定位', mtlAtDn(L) && car ? 'g' : 'c', 'dnC', 20);
  mtlBtn(D, 702, 380, 302, 84, '伺服軸\n停止', 'r', 'servoStop', 22);
  mtlTxt(g, '*The MTL is not UP position &\nthe ALN is for clamping.*\n*STP automatic extension.*', 710, 530, 15, '#111', 'left');
}
function mtlPopup(D) {
  const g = D.g, M = D.M, U = M.ui, ctrl = mtlCtrl(M);
  if (!U.pop) return;
  g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(0, 0, MTL_W, MTL_H);
  D.hits.length = 0;                                                      // 彈出視窗蓋住的按鈕都按不到
  const win = (x, y, w, h, title) => { g.fillStyle = '#b9c0c7'; g.fillRect(x, y, w, h); g.strokeStyle = '#111'; g.lineWidth = 3; g.strokeRect(x, y, w, h);
    mtlBox(g, x, y, w, 40, '#1d6fd6', title, 20, '#fff', 'left'); mtlBtn(D, x + w - 44, y + 4, 38, 32, '✕', 'd', 'close', 20); };
  if (U.pop === 'menu') {
    const au = M.mode === 'auto', x0 = 206, y0 = 150;
    g.fillStyle = '#2b5fb4'; g.fillRect(x0, y0, 612, 430); g.strokeStyle = '#111'; g.lineWidth = 3; g.strokeRect(x0, y0, 612, 430);
    const items = [['pg:manual', '手動操作', 1, U.pg === 'manual'], ['na', '操作畫面#06', 2], ['na', '伺服手動操作', 1], ['na', '操作畫面#07', 2], ['pg:call', '人員叫車操作', 0, U.pg === 'call'],
      ['na', '操作畫面#08', 2], ['na', '操作畫面#04', 2], ['na', '循環測試', 1], ['na', '操作畫面#05', 2], ['na', '[工程]維護作業', 1]];
    items.forEach(([a, t, kind, sel], i) => {
      const x = x0 + 12 + (i % 2) * 300, y = y0 + 12 + Math.floor(i / 2) * 68;
      if (kind === 1 && au) mtlBtn(D, x, y, 288, 60, t, 'd', 'lock', 21, true);          // 自動模式：只能用人員叫車操作，其他變灰按不到
      else mtlBtn(D, x, y, 288, 60, t, kind === 2 ? 'd' : sel ? 'g' : 'b', a, 21);
    });
    mtlBtn(D, x0 + 12, y0 + 360, 588, 58, '關閉', 'gr', 'close', 21);
  } else if (U.pop === 'auto') {
    const x = 352, y = 150; win(x, y, 320, 330, 'MASTER');
    mtlBtn(D, x + 14, y + 54, 292, 60, '自動模式', M.mode === 'auto' ? 'g' : 'c', 'auto', 22);
    mtlBtn(D, x + 14, y + 122, 292, 60, '手動模式', M.mode === 'manual' ? 'g' : 'c', 'manual', 22);
    mtlBtn(D, x + 14, y + 190, 292, 60, '運轉啟動', M.run ? 'g' : 'c', 'run', 22);
    mtlBtn(D, x + 14, y + 258, 292, 60, '運轉停止', U.press === 'halt' ? 'r' : 'c', 'halt', 22);   // 按住的時候才是紅色
  } else if (U.pop === 'mode') {
    const x = 352, y = 170; win(x, y, 320, 270, '模式設定');
    mtlBtn(D, x + 14, y + 54, 292, 60, '上位控制', ctrl === '上位控制' ? 'g' : 'c', 'ctlUp', 22);
    mtlBtn(D, x + 14, y + 122, 292, 60, '本地控制', ctrl === '本地控制' ? 'g' : 'c', 'ctlLo', 22);
    mtlTxt(g, '平常會自動切換：自動模式＋運轉中\n是上位控制，其他是本地控制', x + 16, y + 226, 17, '#111', 'left');
  } else if (U.pop === 'kb') {
    const x = 362, y = 110; win(x, y, 300, 470, 'Car ID');
    mtlBox(g, x + 14, y + 52, 272, 56, '#111'); mtlTxt(g, U.kb || ' ', x + 274, y + 80, 38, '#ffd04a', 'right');
    const keys = ['7', '8', '9', '4', '5', '6', '1', '2', '3', 'CLR', '0', 'BS'];
    keys.forEach((k, i) => { const bx = x + 14 + (i % 3) * 92, by = y + 120 + Math.floor(i / 3) * 66;
      mtlBtn(D, bx, by, 86, 58, k, /\d/.test(k) ? 'gr' : 'c', /\d/.test(k) ? 'n:' + k : k === 'CLR' ? 'clr' : 'bs', 26); });
    mtlBtn(D, x + 14, y + 392, 132, 62, 'ESC', 'r', 'close', 24);
    mtlBtn(D, x + 154, y + 392, 132, 62, 'ENT', 'g', 'ent', 24);
  }
}
function mtlDraw(L) {
  const M = L.mtl, S = L.vis.mtl, g = S.g, U = M.ui, D = { g, M, L, hits: [] };
  const now = new Date(), d2 = n => String(n).padStart(2, '0');
  g.fillStyle = '#a3abb4'; g.fillRect(0, 0, MTL_W, MTL_H);
  const title = { main: '主畫面', call: '人員叫車操作', manual: '手動運轉操作' }[U.pg];
  g.fillStyle = '#555'; g.fillRect(0, 0, MTL_W, 82);
  mtlBox(g, 0, 0, 62, 46, '#c8ccd0', 'ASM', 18);
  mtlBox(g, 64, 0, 150, 46, '#c8ccd0', `${now.getFullYear()}/${d2(now.getMonth() + 1)}/${d2(now.getDate())}\n${d2(now.getHours())}:${d2(now.getMinutes())}:${d2(now.getSeconds())}`, 16);
  mtlBox(g, 216, 0, 74, 46, M.alarm ? '#e2332b' : '#333', '異常\n警報', 16, M.alarm ? '#fff' : '#eee');
  mtlBox(g, 292, 0, MTL_W - 292, 46, '#1aa3e0', `${title}　${L.name}`, 26, '#fff');
  const ctrl = mtlCtrl(M);
  mtlBox(g, 0, 48, 140, 32, '#cfd8e0', 'LCS Alive', 17, '#555');
  mtlBox(g, 142, 48, 140, 32, '#333', M.mode === 'auto' ? (M.run ? '自動啟動' : '自動模式') : '手動模式', 17, '#eee');
  mtlBox(g, 284, 48, 100, 32, '#333', 'Unuse', 17, '#eee');
  mtlBox(g, 386, 48, 140, 32, ctrl === '上位控制' ? '#c9a6f0' : '#f2d64a', ctrl, 17, '#222');
  ({ main: mtlPageMain, call: mtlPageCall, manual: mtlPageManual })[U.pg](D);
  mtlBox(g, 0, 598, MTL_W, 40, '#1c1f22', M.hostMessage ? `OHTC：${M.hostMessage}｜${M.msg}` : M.msg || ' ', 20, '#ffd04a', 'left');
  g.fillStyle = '#8c949c'; g.fillRect(0, 638, MTL_W, MTL_H - 638);
  [['pg:main', '主畫面', U.pg === 'main' ? 'g' : 'b'], ['menu', '操作畫面', U.pg !== 'main' ? 'g' : 'b'], ['na', '監視畫面'], ['na', '參數設定'], ['na', '紀錄資料'], ['na', '異常訊息'], ['alarmStop', '警報停止'], ['alarmClr', '異常清除', 'r']]
    .forEach(([a, t, sty], i) => mtlBtn(D, 4 + i * 127.5, 644, 123.5, 70, t, sty || 'b', a, 20));
  mtlPopup(D);
  S.hits = D.hits; S.tex.needsUpdate = true; M.dirty = false;
}
// 每幀：鏡頭附近的螢幕每 0.15 秒重畫一次（時間、位置值、燈號），按了按鈕馬上重畫
function mtlScreens(dt) {
  for (const L of LIFTERS) {
    const M = L.mtl, S = L.vis.mtl; M.drawT -= dt;
    const near = camera.position.distanceTo(S.center) < 25;
    if (M.dirty && near || near && M.drawT <= 0) { M.drawT = 0.15; mtlDraw(L); mtlCabinet(L); }
  }
}

// 控制櫃上的 EMO：按下＝緊急停止（卡住），再按一次＝旋轉復歸（還要到螢幕按「異常清除」）
function mtlEmo(L) {
  const M = L.mtl, C = L.vis.cab; M.dirty = true;
  if (!M.emo) {
    M.emo = true; M.alarm = true; M.run = false; M.ctrlF = null; M.ui.pop = null;
    if (M.mode === 'manual' && M.mv) { M.mv = 0; M.stopped = true; }   // 手動升降：直接中斷；自動流程：暫停在原地，復歸後按運轉啟動繼續
    M.msg = 'EMO 緊急停止：所有動作停止'; log(`🛑 ${L.name} MTL 按下 EMO，緊急停止`);
  } else {
    M.emo = false; M.msg = 'EMO 已旋轉復歸，請按「異常清除」'; log(`${L.name} MTL EMO 旋轉復歸`);
  }
  C.emoG.position.z = M.emo ? 0.016 : 0;                                // 按下去卡住：蘑菇頭往櫃子裡縮
  mtlDraw(L); mtlCabinet(L);
}
// 控制櫃面板上的燈和表頭（maintenance.js 做的外觀）：綠燈＝自動運轉中、紅燈＝運轉停止／EMO（EMO 閃）；表頭顯示台面往下降了幾 mm
function mtlCabinet(L) {
  const M = L.mtl, C = L.vis.cab; if (!C) return;
  C.runLamp.emissiveIntensity = M.mode === 'auto' && M.run && !M.alarm ? 1.4 : 0.08;
  C.alarmLamp.emissiveIntensity = M.alarm ? (Math.sin(performance.now() / 160) > 0 ? 1.6 : 0.15) : M.mode === 'auto' && !M.run ? 1.2 : 0.08;
  const txt = ((H - liftY(L.rail)) * 1000).toFixed(2);
  if (txt === C.meterText) return;
  C.meterText = txt;
  const { x, c, t } = C.meter, w = c.width, h = c.height;
  x.fillStyle = '#120404'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#ff2b2b'; x.font = `bold ${Math.round(h * 0.78)}px Consolas,"Courier New",monospace`; x.textBaseline = 'middle';
  x.textAlign = 'left'; x.fillText('0', w * 0.04, h * 0.54);
  x.textAlign = 'right'; x.fillText(txt, w * 0.95, h * 0.54);
  t.needsUpdate = true;
}

// ---------- 螢幕（3D）與點擊 ----------
function mtlBuildScreen(L) {
  const LF = L.vis, cv = document.createElement('canvas'); cv.width = MTL_W; cv.height = MTL_H;
  const tex = new THREE.CanvasTexture(cv); tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(MTL_SW, MTL_SW * MTL_H / MTL_W), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  const p = LF.panel; p.material.color.setHex(0x1a1d21); p.material.emissive.setHex(0x000000);   // 原本的藍色面板變成螢幕的黑框
  scr.position.set(p.position.x, p.position.y, p.position.z - 0.0105); scr.rotation.y = Math.PI;    // 正面朝控制箱前方（-z）
  p.parent.add(scr); scr.updateMatrixWorld(true);
  scr.userData.lifter = L;
  const center = scr.getWorldPosition(new THREE.Vector3()), normal = new THREE.Vector3(0, 0, 1).applyQuaternion(scr.getWorldQuaternion(new THREE.Quaternion()));
  LF.mtl = { cv, g: cv.getContext('2d'), tex, mesh: scr, center, normal, hits: [] };
}
LIFTERS.forEach(L => { mtlInit(L); mtlBuildScreen(L); mtlDraw(L); });

// 走到螢幕正前方（人員視角），面向螢幕：從目前的鏡頭慢慢移過去（walk.js 的 walkFly）
function mtlApproach(L) {
  const S = L.vis.mtl, n = S.normal, d = 0.62;
  const dir = camera.getWorldDirection(new THREE.Vector3()), p0 = camera.position.clone();
  const yaw0 = Math.atan2(-dir.x, -dir.z), pitch0 = Math.asin(Math.max(-1, Math.min(1, dir.y)));   // 現在鏡頭的朝向（俯瞰時也一樣算）
  if (!walkOn) enterWalk();
  walkFly(p0, yaw0, pitch0, new THREE.Vector3(S.center.x + n.x * d, WALK.eye, S.center.z + n.z * d), Math.atan2(n.x, n.z), Math.atan2(S.center.y - WALK.eye, d));
  L.mtl.msg = L.mtl.msg || '點螢幕上的按鈕操作'; L.mtl.dirty = true;
}
// 「系統功能」的車輛維修區卡片：直接用人員視角站到控制箱螢幕前
document.getElementById('btnMtlWalk1').onclick = () => mtlApproach(LIFTERS[0]);
document.getElementById('btnMtlWalk2').onclick = () => mtlApproach(LIFTERS[1]);
{
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), cv = renderer.domElement;
  let held = null;
  const pick = e => {
    const r = cv.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    return ray.intersectObjects(targets, false)[0] || null;
  };
  const targets = [];                                                   // 螢幕＋EMO 蘑菇頭
  LIFTERS.forEach(L => { targets.push(L.vis.mtl.mesh); L.vis.cab.emoHit.forEach(m => { m.userData.lifter = L; m.userData.emo = true; targets.push(m); }); });
  // 用捕獲階段先攔下來：點到螢幕就不要讓視角拖曳、點選天車那些處理收到
  window.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target !== cv) return;
    const h = pick(e); if (!h) return;
    e.stopPropagation(); e.preventDefault();
    const L = h.object.userData.lifter, M = L.mtl, S = L.vis.mtl;
    if (!walkOn || h.distance > MTL_NEAR) { mtlApproach(L); return; }
    if (h.object.userData.emo) { mtlEmo(L); return; }
    const x = h.uv.x * MTL_W, y = (1 - h.uv.y) * MTL_H;
    const hit = S.hits.slice().reverse().find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    if (!hit) return;
    M.ui.press = hit.a; held = L;
    mtlAct(L, hit.a); mtlDraw(L);
  }, true);
  window.addEventListener('pointerup', e => {
    if (!held) return;
    const L = held; held = null; e.stopPropagation();
    L.mtl.ui.press = null; mtlDraw(L);
  }, true);
}

;

// ===== mtl_admin.js =====
// OHTC 電腦端維修梯管理。所有狀態與動作沿用 L.mtl，不另外建立一套設備狀態。
function mtlHostRecord(L, action, message) {
  const list = L.mtl.hostHistory || (L.mtl.hostHistory = []);
  list.unshift({ time: fmt(simTime), action, message }); list.length = Math.min(list.length, 30);
}
function mtlHostAction(L, action, value) {
  const M = L.mtl;
  const done = (ok, message) => { mtlHostRecord(L, action, message); return { ok, message }; };
  if (M.alive === false) return done(false, 'MTL 通訊中斷，命令未送出');
  if (action === 'sync') {
    M.lastSync = Date.now(); M.dirty = true;
    return done(true, 'MTL 時間已與本機電腦同步（模擬時鐘共用本機時間）');
  }
  if (action === 'message') {
    const text = String(value || '').trim();
    if (!text || text.length > 32) return done(false, '請輸入 1～32 字的訊息');
    M.hostMessage = text; M.dirty = true;
    return done(true, '訊息已下載到機櫃觸控面板');
  }
  if (action === 'resetHandshake') {
    if (M.seq.length || M.mv || L.busy || M.busy || M.autoRepair || M.inDone) return done(false, '台面有車、已預約或流程尚未完成，不能重設交握');
    if (M.emo || M.alarm) return done(false, '先排除 EMO／警報，再重設交握');
    for (const key of Object.keys(M.hs)) M.hs[key] = key.endsWith('Rc') ? '----' : key.endsWith('Cid') ? '00' : 0;
    M.dirty = true;
    return done(true, '交握已重設；台面位置、車輛、模式與機構位置均保留');
  }
  if (action === 'alarmReset') {
    mtlAct(L, 'alarmClr');
    return done(!M.alarm && !M.emo, M.msg);
  }
  if (!['carOut', 'cancelOut', 'carIn', 'inDone'].includes(action)) return done(false, '不支援的管理命令');
  if (action === 'carOut') {
    if (M.seq.length || M.mv || L.busy || M.busy) return done(false, 'MTL 已預約、有車或動作中');
    if (!mtlOnline(M)) return done(false, '請先在機櫃設定自動模式、運轉啟動與上位控制');
    const why = mtlEntryReason(L); if (why) return done(false, why);
    const cid = String(value || '').replace(/^V/i, '');
    if (!/^\d+$/.test(cid)) return done(false, '請選擇有效車號');
    const carWhy = mtlCantCall(mtlByCid(cid), L); if (carWhy) return done(false, carWhy);
    M.cid = String(+cid).padStart(2, '0');
  }
  const before = { seq: M.seq, busy: M.busy, inDone: M.inDone };
  mtlAct(L, action);
  const ok = action === 'carOut' || action === 'carIn' ? M.seq !== before.seq && M.seq.length > 0
    : action === 'cancelOut' ? before.busy === 'out' && !M.busy
    : before.inDone && !M.inDone;
  return done(!!ok, ok && action === 'carOut' ? `已送出 ${M.cid} 號車 Car Out，等待交握與派車` : M.msg || '命令未執行');
}
function mtlHostStatus(L) {
  const M = L.mtl, car = mtlCar(L), incoming = L.busy && !car;
  return {
    alive: M.alive !== false, car: car ? car.id : '無', incoming: incoming ? L.busy.id : '無',
    hasCar: !!car, mode: M.mode === 'auto' ? 'Auto' : 'Manual', control: mtlCtrl(M),
    moving: mtlFrozen(M) ? '停止／互鎖' : M.mv > 0 ? '下降中' : M.mv < 0 ? '上升中' : '停止',
    position: mtlAtUp(L) ? 'Upper' : mtlAtDn(L) ? 'Lower' : '中途',
    inPosition: mtlAtUp(L) || mtlAtDn(L), encoder: mtlPosMm(L), entry: mtlEntryReason(L),
    stopped: mtlFrozen(M) || M.stopped, phase: M.msg || '待命',
  };
}
const mtlEscape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let mtlAdminOpen = false, mtlAdminIndex = 0, mtlAdminTimer = 0, mtlAdminLast = '';
function mtlAdminLifter() { return LIFTERS[mtlAdminIndex] || LIFTERS[0]; }
function openMtlAdmin() {
  const el = document.getElementById('mtlAdmin');
  el.hidden = false; mtlAdminOpen = true; mtlAdminLast = '';
  const select = document.getElementById('mtlHostVehicle'), old = select.value;
  select.innerHTML = vehicles.map(v => `<option value="${mtlEscape(v.id.slice(1))}">${mtlEscape(v.id)}${v.carry ? '（有貨）' : v.manual ? '（手動）' : ''}</option>`).join('');
  select.value = old || mtlAdminLifter().mtl.cid;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
  mtlAdminRender(); document.getElementById('mtlAdminClose').focus();
}
function closeMtlAdmin() { mtlAdminOpen = false; document.getElementById('mtlAdmin').hidden = true; document.getElementById('btnMtlAdmin').focus(); }
function mtlAdminRender() {
  if (!mtlAdminOpen) return;
  const L = mtlAdminLifter(), M = L.mtl, S = mtlHostStatus(L), e = mtlEscape;
  const fields = [
    ['Alive（模擬連線）', S.alive ? '正常' : '中斷'], ['Current Car ID', S.car], ['在途／預約車', S.incoming],
    ['Has VH（在席）', S.hasCar ? '有車' : '無車'], ['Mode', S.mode], ['控制權', S.control],
    ['Location', S.position], ['Moving Status', S.moving], ['Encoder（示意 mm）', S.encoder.toFixed(2)],
    ['In Position', S.inPosition ? '到位' : '未到位'], ['Stop Signal', S.stopped ? 'ON' : 'OFF'],
    ['ALN／HID／STP(B)', `${M.aln === 'clamp' ? '夾緊' : '放鬆'}／${M.hid === 'out' ? '伸出' : '縮回'}／${M.stp === 'out' ? '伸出' : '縮回'}`],
    ['EMO／警報', `${M.emo ? '按下' : '解除'}／${M.alarm ? '異常' : '正常'}`], ['機櫃 Car ID', M.cid],
    ['進車條件', S.entry || '就緒'], ['最後對時', M.lastSync ? new Date(M.lastSync).toLocaleString('zh-TW') : '尚未對時'],
  ];
  const signature = JSON.stringify([fields, M.hs, M.hostMessage, S.phase, M.hostHistory]);
  if (signature !== mtlAdminLast) {
    mtlAdminLast = signature;
    document.getElementById('mtlHostStatus').innerHTML = fields.map(([key, value]) => `<div><dt>${e(key)}</dt><dd>${e(value)}</dd></div>`).join('');
    document.getElementById('mtlHostPhase').textContent = S.phase;
    document.getElementById('mtlHostMessageNow').textContent = M.hostMessage || '尚未下載訊息';
    const rows = [['Car Out', 'o'], ['Car In', 'i']];
    document.getElementById('mtlHostHandshake').innerHTML = rows.map(([name, k]) => `<tr><th>${name}</th>${['Req','Rep','Safe','Rc','Cid'].map(key => `<td>${e(M.hs[k + key])}</td>`).join('')}</tr>`).join('');
    document.getElementById('mtlHostHistory').innerHTML = (M.hostHistory || []).map(r => `<li><time>${e(r.time)}</time> ${e(r.action)}：${e(r.message)}</li>`).join('') || '<li>尚無電腦端操作</li>';
  }
  const idle = S.alive && !L.busy && !M.busy && !M.seq.length && !M.mv;
  document.querySelector('#mtlAdmin [data-mtl-host="carOut"]').disabled = !idle || !mtlOnline(M) || !!S.entry;
  document.querySelector('#mtlAdmin [data-mtl-host="carIn"]').disabled = !S.hasCar || !mtlOnline(M) || !!M.seq.length || !!M.mv;
  document.querySelector('#mtlAdmin [data-mtl-host="cancelOut"]').disabled = M.busy !== 'out' || S.hasCar;
  document.querySelector('#mtlAdmin [data-mtl-host="inDone"]').disabled = !M.inDone;
  document.querySelector('#mtlAdmin [data-mtl-host="resetHandshake"]').disabled = !idle || !!M.autoRepair || !!M.inDone || M.emo || M.alarm;
}
function mtlAdminTick(dt) {
  if (!mtlAdminOpen) return;
  mtlAdminTimer -= dt; if (mtlAdminTimer > 0) return;
  mtlAdminTimer = .2; mtlAdminRender();
}
{
  const root = document.createElement('div'); root.id = 'mtlAdmin'; root.hidden = true;
  root.innerHTML = `<section class="mtlHostWindow" role="dialog" aria-modal="true" aria-labelledby="mtlHostTitle">
    <header><div><h2 id="mtlHostTitle">OHTC・MTL 管理</h2><p>電腦端操作與機櫃共用設備狀態</p></div><button id="mtlAdminClose" aria-label="關閉 MTL 管理">✕</button></header>
    <div class="mtlHostBody"><div class="mtlHostTools"><label>維修升降機<select id="mtlHostLifter">${LIFTERS.map((L, i) => `<option value="${i}">${mtlEscape(L.name)}</option>`).join('')}</select></label>
    <label>Car Out 車號<select id="mtlHostVehicle"></select></label><button data-mtl-host="carOut">Car Out・送入維修梯</button><button data-mtl-host="cancelOut">取消 Car Out</button><button data-mtl-host="carIn">Car In・送回運行線</button><button data-mtl-host="inDone">入車完成確認</button></div>
    <p class="mtlHostNote">叫車需機櫃為 Auto＋運轉啟動＋上位控制。可在此監看與叫車；現場機構操作仍在機櫃面板進行。</p>
    <p id="mtlHostFeedback" role="status" aria-live="polite">選擇 MTL 與車號開始操作。</p>
    <div class="mtlHostColumns"><section><h3>Lift Info・即時狀態</h3><dl id="mtlHostStatus"></dl></section>
    <section><h3>流程與交握</h3><p id="mtlHostPhase"></p><div class="mtlHostTable"><table><thead><tr><th>方向</th><th>Request</th><th>Reply</th><th>Safe</th><th>Return Code</th><th>Car ID</th></tr></thead><tbody id="mtlHostHandshake"></tbody></table></div>
    <div class="mtlHostTools"><button data-mtl-host="sync">MTL 時間同步</button><button data-mtl-host="alarmReset">警報重設</button><button data-mtl-host="resetHandshake">Reset All Handshake</button></div>
    <label class="mtlHostMessage">下載至機櫃的訊息<input id="mtlHostMessageInput" maxlength="32" placeholder="輸入 1～32 字"><button data-mtl-host="message">訊息下載</button></label><p>機櫃目前訊息：<span id="mtlHostMessageNow"></span></p>
    <p class="mtlHostNote">重設交握僅能在無車、無預約且流程完成時執行；不會移動台面或清除車輛。警報重設不能解除實體 EMO。</p>
    <div class="mtlHostTools"><button data-mtl-host="view">查看維修區</button><button data-mtl-host="cabinet">前往機櫃面板</button></div>
    <h3>電腦端操作紀錄</h3><ol id="mtlHostHistory"></ol></section></div></div></section>`;
  document.body.appendChild(root);
  document.getElementById('btnMtlAdmin').onclick = openMtlAdmin;
  document.getElementById('mtlAdminClose').onclick = closeMtlAdmin;
  document.getElementById('mtlHostLifter').onchange = event => {
    mtlAdminIndex = Number(event.target.value); mtlAdminLast = '';
    document.getElementById('mtlHostFeedback').textContent = '已切換 MTL；操作會作用於目前選擇的升降機。';
    document.getElementById('mtlHostMessageInput').value = ''; mtlAdminRender();
  };
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-mtl-host]'); if (!button || button.disabled) return;
    const action = button.dataset.mtlHost, L = mtlAdminLifter();
    if (action === 'view' || action === 'cabinet') { closeMtlAdmin(); if (action === 'view') focusMaint(L); else mtlApproach(L); return; }
    const value = action === 'carOut' ? document.getElementById('mtlHostVehicle').value : document.getElementById('mtlHostMessageInput').value;
    const result = mtlHostAction(L, action, value), feedback = document.getElementById('mtlHostFeedback');
    feedback.textContent = result.message; feedback.className = result.ok ? 'success' : 'failure';
    mtlAdminRender();
  });
  root.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); closeMtlAdmin(); }
    if (event.key === 'Tab') {
      const focusable = [...root.querySelectorAll('button:not(:disabled),select:not(:disabled),input:not(:disabled)')];
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });
}

;

// ===== lifter_hmi.js =====
// lifter_hmi.js — 跨樓層 Lifter 每層操作箱的觸控面板（照操作手冊的畫面架構）
//   開機畫面 → MAIN MENU → AUTO OPERATION／AUTO READY STATUS／MANUAL OPERATION [LIFTER]／[LOADER]／TEST OPERATION／
//   MAINTENANCE（TEACHING、SERVO ON/OFF、ORIGIN RETURN、SPEED SET）／ERROR DISPLAY（履歷、伺服異常）／MONITOR（運轉監視、實績、動作時間、I/O、I/L）
//   螢幕裝在每層 3D 操作箱上（CSS3D 貼上去）：點操作箱，相機走到操作箱前，直接點螢幕；操作箱上的紅色按鈕是 EMO
//   按鈕真的會動到 3D 裡的 Lifter：
//     AUTO：START／STOP 就是播放／暫停自動流程
//     MANUAL：面板拿一份自己的狀態（車廂、門、叉子、FOUP）取代流程，按鈕直接動它；切回 AUTO 按 START 時
//       狀態跟流程一樣就接著跑，不一樣（而且各軸在原點、門都關好）就從頭開始新的循環
//   主模擬（index.html）也用這個檔：人員視角走到 LFT01 的操作箱前操作，動的是主模擬那座 Lifter 和裡面的 FOUP；
//     L.embed＝主模擬，介面由 lifter3d.js 的嵌入模式提供（座標都是 Lifter 的區域座標）
(function () {
  const L = window.LIFTER; if (!L || !window.THREE || !THREE.CSS3DRenderer) return;
  const FL = L.FLOORS, Y_MM = 1550, Z_MM = 90, FH_MM = 5000;
  const $ = id => document.getElementById(id);

  // ---------- 樣式 ----------
  const css = document.createElement('style');
  css.textContent = `
#lhmi{position:absolute;right:12px;bottom:12px;width:min(470px,calc(100% - 24px));background:rgba(17,22,28,.9);border:1px solid #2c3640;border-radius:10px;padding:9px 12px 10px;box-sizing:border-box;
  display:none;user-select:none;-webkit-user-select:none}
#lhmi .bt{display:flex;align-items:center;gap:5px;margin-bottom:6px;font-size:13px;color:#c9d2da;flex-wrap:wrap}
#lhmi .bt b{font-size:14px;color:#e6e9ec;margin-right:4px}
#lhmi .ft{padding:2px 7px;font-size:12px}
#lhmi .x{margin-left:auto;padding:2px 9px}
#lhmi .bd{display:flex;gap:10px;align-items:flex-start}
#lhCss{position:absolute;left:0;top:0;pointer-events:none}
#lhScr{pointer-events:auto;width:536px;height:400px;background:#dde4e8;color:#111;border:7px solid #0d1013;border-radius:4px;box-sizing:border-box;padding:6px;position:relative;
  font-family:Consolas,"Microsoft JhengHei",monospace;font-size:12px;display:flex;flex-direction:column;gap:5px;overflow:hidden;touch-action:none}
#lhScr .hd{display:flex;gap:5px;height:38px;flex:none}
#lhScr .clk{border:1px solid #333;background:#fff;padding:0 6px;display:flex;align-items:center;font-size:14px}
#lhScr .ttl{flex:1;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:17px;text-align:center;line-height:1.05;border-bottom:2px solid #333}
#lhScr .k,#lhScr .lp,#lhScr .v,#lhScr .bl0{display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.12;box-sizing:border-box;border-radius:3px;padding:2px;position:relative;min-height:30px}
#lhScr .k{border:2px outset #f2f5f6;background:#c4ccd1;cursor:pointer}
#lhScr .k.dn{border-style:inset;filter:brightness(.9)}
#lhScr .k.on{background:#f2d24b}
#lhScr .k.ng{color:#888}
#lhScr .lp{border:1px solid #555;background:#a3abb0}
#lhScr .lp.on{background:#73e06c}
#lhScr .lp.er.on{background:#ff5d4d;color:#fff}
#lhScr .on.bl,#lhScr .bl{animation:hbl .6s steps(1) infinite}
@keyframes hbl{50%{background:#c4ccd1}}
#lhScr .v{border:1px solid #333;background:#fff;justify-content:flex-end;padding:2px 6px;font-size:13px}
#lhScr .bl0{border:1px solid #888;background:#cfd6da}
#lhScr .g{border:1px solid #333;position:relative;padding:11px 5px 5px;border-radius:2px}
#lhScr .g>.gt{position:absolute;top:-8px;left:50%;transform:translateX(-50%);background:#dde4e8;padding:0 5px;font-size:11px;white-space:nowrap}
#lhScr .pb{position:absolute;left:0;bottom:0;height:4px;background:#1d8a4a}
#lhScr .note{font-size:11px;border:1px solid #333;background:#fff;padding:3px 5px}
#lhScr .row{display:grid;gap:5px}
#lhScr .pop{position:absolute;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center}
#lhScr .pop>div{background:#dde4e8;border:2px solid #222;padding:12px;width:260px;display:flex;flex-direction:column;gap:8px}
#lhScr .tb{width:100%;border-collapse:collapse;font-size:12px}
#lhScr .tb td,#lhScr .tb th{border:1px solid #555;padding:2px 4px;height:24px;background:#fff}
#lhScr .tb th{background:#c8d0d5;font-weight:normal}
#lhScr .lst{border:1px solid #333;background:#fff;flex:1;font-size:12px;overflow:hidden}
#lhScr .lst div{border-bottom:1px solid #ccc;padding:2px 5px;height:18px;white-space:nowrap}
#lhmi .side{display:flex;flex-direction:column;align-items:center;gap:3px;width:54px;font-size:11px;color:#c9d2da;flex:none}
#lhEmo{width:36px;height:36px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#ff7a6a,#b40d0d 70%);border:4px solid #e8c21c;cursor:pointer;box-sizing:content-box}
#lhEmo.dn{transform:scale(.9);filter:brightness(.7)}
#lhmi .msg{color:#f5c66a;font-size:13px;min-height:19px;line-height:1.45}
#lhmi .far{color:#9fd77a;font-size:13px;line-height:1.45}
#lhmi .hlp{color:#8a96a3;font-size:12px;line-height:1.45}
#lhMode{position:absolute;left:50%;top:52px;transform:translateX(-50%);background:#4a3a12;color:#f5c66a;border:1px solid #8a6a20;border-radius:6px;padding:4px 12px;font-size:13px;display:none}
#lhmi.emb{position:fixed;right:auto;left:12px;bottom:46px;width:min(470px,calc(100% - 360px));min-width:300px;z-index:20}
#lhmi.emb.hand{bottom:auto;top:98px;width:300px;min-width:0}
#lhmi.emb.hand .hlp{display:none}
#lhmi.emb button.on{background:#2f5d8a;border-color:#4b87c2}
#lhmi.emb .bt .ft[data-f]{display:none}
#lhCss.emb{overflow:hidden}
#lhScr,#lhScr *{box-sizing:border-box}
#lhMode.emb{position:fixed;top:14px;z-index:20}
`;
  document.head.appendChild(css);

  // ---------- 狀態 ----------
  const H = {
    open: false, f: 6, pg: 'opening', pop: null, mode: 'auto', test: false, opF: null,
    ms: null, go: {}, q: [], press: null, cont: {},                 // 手動狀態、正在動的軸（目標、速度）、排程動作、按住的按鈕
    err: [], hist: [], shist: [], buzStop: false, emo: {}, serr: {}, hpos: 0, spos: 0,
    servo: { Y: 1, Z: 1, U: 1 }, org: {}, il: false, jogHi: false,
    teach: FL.reduce((o, f) => Object.assign(o, { [f]: Y_MM }), {}),
    spd: { Y: { nl: 800, ld: 600, max: 1000, jh: 300, jl: 50 }, Z: { nl: 70, ld: 60, max: 100, jh: 30, jl: 5 } }, spdAx: 'Y', fld: 'nl', kb: '',
    data: [[5, 9], [0, 0], [0, 0], [0, 0], [0, 0]], tCyc: 'CYCLE', tXfer: false, tRun: false, tStop: false, tCount: 0, tTime: 0,
    cur: { fm: 0, um: 0, rm: 0, dm: 0, y: 0, z: 0, ya: 0, za: 0 }, lastT: 0,
    st: { mv: {}, n: {}, last: {}, move: 0, moveT: 0, xfer: 0 }, prev: null,
    msg: '', msgT: 0, clock: 0, last: null, lastR: null
  };
  FL.forEach(f => { H.emo[f] = false; }); H.en = false;
  const msg = m => { H.msg = m; H.msgT = H.clock; };
  const cur = () => H.ms || H.last;
  const clone = s => JSON.parse(JSON.stringify(s));
  const cfOf = s => Math.abs(s.cage - Math.round(s.cage)) < 0.003 ? Math.round(s.cage) : null;
  const posTxt = s => { const c = cfOf(s); return c ? c + 'F' : Math.floor(s.cage) + 'F-' + Math.ceil(s.cage) + 'F'; };
  const errOn = () => H.err.length > 0;
  const now = () => H.clock;
  const pad = (n, w) => String(n).padStart(w || 2, '0');
  const hms = s => { s = Math.floor(s); return Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60); };
  const stamp = () => { const d = new Date(); return pad(d.getFullYear() % 100) + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };

  // ---------- 軸的值 ----------
  const get = (s, k) => k === 'cage' ? s.cage : k === 'cd' ? s.cd : k === 'fy' ? s.fy : k === 'fz' ? s.fz : s.fd[+k.slice(2)];
  const set = (s, k, v) => { if (k === 'cage') s.cage = v; else if (k === 'cd') s.cd = v; else if (k === 'fy') s.fy = v; else if (k === 'fz') s.fz = v; else s.fd[+k.slice(2)] = v; };
  const AX = { cage: 'U', fy: 'Y', fz: 'Z' };
  function rate(k, s, jog) {
    if (k === 'cage') return 0.6;                                   // 樓層／秒
    if (k === 'fy' || k === 'fz') {
      const a = H.spd[k === 'fy' ? 'Y' : 'Z'], mm = k === 'fy' ? Y_MM : Z_MM;
      const v = jog ? (H.jogHi ? a.jh : a.jl) : (s.foup.m === 'fork' ? a.ld : a.nl);
      return v / mm;
    }
    return 1 / 1.6;                                                  // 門
  }
  const moving = k => !!H.go[k] || !!H.cont[k];
  const anyMove = () => Object.keys(H.go).length > 0 || Object.keys(H.cont).length > 0 || H.q.length > 0;

  // ---------- 互鎖（不能動回傳原因） ----------
  function needManual() {
    if (H.mode !== 'manual') return 'AUTO MODE 中不能手動操作，先在 MAIN MENU 按 MANUAL MODE';
    if (errOn()) return '異常中，先排除原因再到 ERROR DISPLAY 按 ERROR RESET';
    if (H.opF !== H.f) return H.opF ? `${H.opF}F 的操作箱正在使用（OPERATION SW），這層不能操作` : '先按 OPERATION SW 取得這一層的操作權';
    return enNg();
  }
  // EN-SW（操作箱背面的三段式致能開關）：握在中段才能操作按鈕
  const enNg = () => H.en ? '' : '操作箱背面的 EN-SW（致能開關）沒有握在中段：先按右下角的 EN-SW（或點 3D 操作箱背面的黑色開關）';
  const servoNg = a => H.servo[a] ? '' : `${a === 'U' ? 'U/D' : a}-AXIS 伺服是 OFF，先到 SERVO ON/OFF 打開`;
  const lbFoup = (s, f) => s.foup.m === 'cv' && s.foup.f === f && Math.abs(s.foup.z) < 0.05 && Math.abs(s.foup.x - L.HAND_X) < 0.3;
  function ngCage(s) {
    return servoNg('U') || (s.fy > 0.002 ? '叉子還沒縮回（LD_Y REV），車廂不能升降' : s.cd > 0.002 ? '車廂門沒關，不能升降' :
      FL.some(f => s.fd[f] > 0.002) ? '樓層門沒關，不能升降' : '');
  }
  function ngY(s, fwd, jog) {
    const cf = cfOf(s);
    if (servoNg('Y')) return servoNg('Y');
    if (!fwd) return '';
    if (!cf) return '車廂沒有停在樓層位置，叉子不能伸出';
    if (s.cd < 0.998 || s.fd[cf] < 0.998) return `車廂門和 ${cf}F 樓層門都要全開，叉子才能伸出`;
    if (!jog && !H.il) return '輸送帶 I/L 沒有許可：手動伸叉到輸送帶要先按 CV IL Free';
    if (s.foup.m === 'fork' && s.fz < 0.998) return '叉子上有 FOUP，要先 LD_Z UP 才能伸出';
    if (s.foup.m === 'fork' && lbFoup(s, cf)) return `${cf}F 的 LD 上已經有 FOUP`;
    if (lbFoup(s, cf) && s.fz > 0.002) return `${cf}F 的 LD 上有 FOUP，叉子要在低位（LD_Z DOWN）才能伸到下面`;
    return '';
  }
  function ngZ(s) {
    if (servoNg('Z')) return servoNg('Z');
    if (s.fy > 0.002 && Math.abs(s.fy - H.teach[cfOf(s) || 6] / Y_MM) > 0.004 && s.fy < 0.95) return '叉子伸到一半，不能升降';
    return '';
  }
  function ngDoor(s, k, open) {
    const cf = cfOf(s);
    if (k === 'cd') {
      if (!cf) return '車廂沒有停在樓層位置，車廂門不能開關';
      if (!open && s.fy > 0.002) return '叉子還沒縮回，不能關門';
      return '';
    }
    const f = +k.slice(2);
    if (open && cf !== f) return `車廂不在 ${f}F，${f}F 樓層門不能開`;
    if (!open && s.fy > 0.002 && cf === f) return '叉子還沒縮回，不能關門';
    return '';
  }

  // ---------- 動作 ----------
  function start(k, to, jog) {
    const s = H.ms; delete H.cont[k];
    H.go[k] = { to, r: rate(k, s, jog), t0: now() };
    // Z 軸上升時叉子在 LD 上的 FOUP 正下方：FOUP 跟著叉子一起抬起來
    if (k === 'fz' && to > get(s, 'fz')) pickCheck(s);
  }
  function pickCheck(s) {
    const cf = cfOf(s);
    if (cf && s.fy > 0.95 && s.foup.m === 'cv' && s.foup.f === cf && Math.abs(s.foup.z) < 0.05 && Math.abs(s.foup.x - s.fy * L.HAND_X) < 0.06) s.foup = { m: 'fork' };
  }
  function placeCheck(s) {
    const cf = cfOf(s);
    if (cf && s.fy > 0.95 && s.foup.m === 'fork' && s.fz < 0.002) s.foup = { m: 'cv', f: cf, x: s.fy * L.HAND_X, z: 0 };
  }
  function stopAll() { H.go = {}; H.cont = {}; H.q = []; H.tRun = false; H.org = {}; }
  function raise(code, text, ax) {
    if (H.err.some(e => e.code === code)) return;
    H.err.push({ code, text, ax });
    H.hist.unshift({ t: stamp(), code, text }); if (H.hist.length > 100) H.hist.pop();
    if (ax) { H.serr[ax] = { e: code === 'E011' ? 16 : 0, w: 0 }; H.shist.unshift({ t: stamp(), ax, e: 16, w: 0 }); if (H.shist.length > 100) H.shist.pop(); }
    H.buzStop = false; stopAll(); if (L.play) L.setPlay(false);
    msg(`異常 ${code}：${text}`);
  }
  // 排程動作（測試運轉、原點復歸用）：每一步是 {k:目標…} 或 {fn}
  function runQ(dt) {
    if (!H.q.length || Object.keys(H.go).length) return;
    const st = H.q.shift();
    if (st.fn) return st.fn();
    Object.keys(st).forEach(k => start(k, st[k]));
  }

  function tick(dt) {
    const s = H.ms; if (!s) return;
    // 按住才動的按鈕
    Object.keys(H.cont).forEach(k => {
      const c = H.cont[k], v = get(s, k), lo = k === 'cage' ? FL[0] : 0, hi = k === 'cage' ? FL[FL.length - 1] : k === 'fy' ? 1.05 : 1;
      set(s, k, Math.min(hi, Math.max(lo, v + c.dir * rate(k, s, c.jog) * dt)));
      if (k === 'fz' && c.dir > 0) pickCheck(s);
      if (k === 'fz' && c.dir < 0 && get(s, k) <= 0) placeCheck(s);
    });
    Object.keys(H.go).forEach(k => {
      const g = H.go[k], v = get(s, k), d = g.to - v, st = g.r * dt;
      if (Math.abs(d) <= st) {
        set(s, k, g.to); delete H.go[k];
        if (k === 'fz' && g.to === 0) placeCheck(s);
      } else set(s, k, v + Math.sign(d) * st);
    });
    runQ(dt);
    // 測試運轉：一輪做完，CONTINUE 就再排一輪
    if (H.tRun) {
      H.tTime += dt;
      if (!H.q.length && !Object.keys(H.go).length) {
        if (H.tCyc === 'CONTINUE' && !H.tStop) buildTest(); else { H.tRun = false; msg('測試運轉結束'); }
      }
    }
  }

  // ---------- 切換模式、自動啟動 ----------
  function sameAsFlow(a, b) {
    const n = (x, y) => Math.abs(x - y) < 0.002;
    if (!n(a.cage, b.cage) || !n(a.cd, b.cd) || !n(a.fy, b.fy) || !n(a.fz, b.fz) || FL.some(f => !n(a.fd[f], b.fd[f]))) return false;
    if (a.foup.m !== b.foup.m) return false;
    return a.foup.m !== 'cv' || (a.foup.f === b.foup.f && n(a.foup.x, b.foup.x) && n(a.foup.z, b.foup.z));
  }
  const homeOk = s => cfOf(s) && s.cd < 0.002 && FL.every(f => s.fd[f] < 0.002) && s.fy < 0.002 && s.foup.m !== 'fork';
  const flowNow = () => L.flowNow ? L.flowNow() : L.state(Math.min(L.t, L.tot - 0.001)).s;
  function readyWhy() {
    if (H.mode !== 'auto') return 'MANUAL 模式不能自動運轉，先在 MAIN MENU 按 AUTO MODE';
    if (errOn()) return '異常中，先到 ERROR DISPLAY 排除';
    if (['Y', 'Z', 'U'].some(a => !H.servo[a])) return '有伺服是 OFF';
    if (H.ms && !sameAsFlow(H.ms, flowNow()) && !homeOk(H.ms))
      return H.ms.foup.m === 'fork' ? '車廂裡的叉子上還有 FOUP：手動操作後要先把 FOUP 放回輸送帶' : 'AUTO READY 沒亮：車廂要停在樓層、門全關、叉子回原點（按 READY STATE 看）';
    return '';
  }
  function startAuto() {
    const why = readyWhy(); if (why) { msg('不能啟動：' + why); if (L.play) L.setPlay(false); return false; }
    if (H.ms) {
      if (sameAsFlow(H.ms, flowNow())) msg('自動運轉從停下來的地方繼續');
      else if (L.adopt) msg('自動運轉啟動：' + L.adopt(H.ms));          // 主模擬：依 FOUP 現在的位置接著做
      else { L.C0 = cfOf(H.ms); L.t = 0; msg(`手動操作後狀態跟流程不一樣：從頭開始新的循環（車廂從 ${L.C0}F 出發）`); }
      H.ms = null;
    } else msg('自動運轉啟動');
    L.setPlay(true); return true;
  }
  function toManual() {
    if (H.mode === 'manual') return;
    if (L.play) return msg('自動運轉中不能切手動：先在 AUTO OPERATION 按 STOP');
    H.mode = 'manual'; if (!H.ms) H.ms = clone(H.last);
    msg('切到 MANUAL MODE：自動流程暫停，Lifter 由操作箱手動操作');
  }
  function toAuto() {
    if (H.mode === 'auto') return;
    if (anyMove()) return msg('還有軸在動，等動作結束再切 AUTO');
    H.mode = 'auto'; H.test = false; H.opF = null; H.il = false;
    msg('切到 AUTO MODE：到 AUTO OPERATION 按 START 開始自動運轉');
  }

  // ---------- 測試運轉 ----------
  function buildTest() {
    const rows = H.data.filter(([a, b]) => a && b && a !== b);
    rows.forEach(([a, b]) => {
      [a, b].forEach(fl => {
        H.q.push({ cage: fl });
        if (H.tXfer) H.q.push({ cd: 1, ['fd' + fl]: 1 }, { fy: H.teach[fl] / Y_MM }, { fy: 0 }, { cd: 0, ['fd' + fl]: 0 });
      });
      H.q.push({ fn: () => { H.tCount++; } });
    });
  }
  function testStart() {
    const s = H.ms;
    if (H.mode !== 'manual' || !H.test) return msg('先切 MANUAL MODE，再按 TEST MODE');
    if (errOn()) return msg('異常中不能測試');
    if (enNg()) return msg(enNg());
    if (H.tRun) return;
    if (!H.data.some(([a, b]) => a && b && a !== b)) return msg('先設定 DATA 的 From ⇒ To（點格子切換樓層）');
    const ng = ngCage(s); if (ng) return msg('不能測試：' + ng);
    if (s.foup.m === 'fork') return msg('叉子上有 FOUP，測試前先放回輸送帶');
    H.tRun = true; H.tStop = false; buildTest(); msg('測試運轉開始');
  }

  // ---------- 按鈕 ----------
  const HOLD = { tStart: 2, tClear: 3, write: 3, entY: 2, entZ: 2, entU: 2 };
  const CONT = { cUp: ['cage', 1], cDn: ['cage', -1], jYf: ['fy', 1, 1], jYr: ['fy', -1, 1], jZu: ['fz', 1, 1], jZd: ['fz', -1, 1] };
  const PARENT = { ready: 'auto', loader: 'man', teach: 'maint', servo: 'maint', origin: 'maint', spdsel: 'maint', spd: 'spdsel', ehist: 'err', serr: 'err', sehist: 'serr',
    arm: 'mon', arr: 'mon', mt: 'mon', mc: 'mt', io: 'mon', il: 'mon' };
  function go2(pg) { H.pg = pg; H.pop = null; }
  function act(k) {
    const s = cur(), ms = H.ms;
    if (k === 'MAIN') return go2('main');
    if (k === 'BACK') return go2(PARENT[H.pg] || 'main');
    if (k.startsWith('pg:')) return go2(k.slice(3));
    switch (k) {
      case 'open': return go2('main');
      case 'MENU': return go2('opening');                             // MAIN MENU 右上角：回到開機畫面
      case 'mAuto': return toAuto();
      case 'mMan': return toManual();
      case 'mMaint': H.pop = 'maint'; return;
      case 'popMaint': return go2('maint');
      case 'popX': H.pop = null; return;
      // AUTO OPERATION
      case 'aStart': return startAuto();
      case 'aStop': if (L.play) { L.setPlay(false); msg('自動運轉停止'); } return;
      // MANUAL [LIFTER]
      case 'opSw':
        if (H.mode !== 'manual') return msg('AUTO MODE 中不能取得操作權');
        if (H.opF && H.opF !== H.f) return msg(`${H.opF}F 正在使用，先到 ${H.opF}F 的操作箱放開 OPERATION SW`);
        if (anyMove()) return msg('動作中不能切換操作權');
        H.opF = H.opF === H.f ? null : H.f;
        return msg(H.opF ? `${H.f}F 取得操作權，其他樓層不能操作` : '放開操作權');
      case 'cOpen': case 'cClose': case 'fOpen': case 'fClose': {
        const why = needManual() || (H.test ? 'TEST MODE 中不能手動操作' : ''); if (why) return msg(why);
        const dk = k[0] === 'c' ? 'cd' : 'fd' + H.f, open = k.endsWith('Open');
        const ng = ngDoor(ms, dk, open); if (ng) return msg(ng);
        return start(dk, open ? 1 : 0);
      }
      // MANUAL [LOADER]
      case 'yF': case 'yR': case 'zU': case 'zD': {
        const why = needManual() || (H.test ? 'TEST MODE 中不能手動操作' : ''); if (why) return msg(why);
        if (k[0] === 'y') {
          const fwd = k === 'yF', ng = ngY(ms, fwd); if (ng) return msg(ng);
          return start('fy', fwd ? H.teach[cfOf(ms)] / Y_MM : 0);
        }
        const ng = ngZ(ms); if (ng) return msg(ng);
        return start('fz', k === 'zU' ? 1 : 0);
      }
      case 'ilFree':
        if (H.mode !== 'manual') return msg('AUTO MODE 中不能解除互鎖');
        H.il = !H.il; return msg(H.il ? 'CV IL Free：解除輸送帶互鎖，可以手動把叉子伸到輸送帶' : '恢復輸送帶互鎖');
      // TEST
      case 'tMode':
        if (H.mode !== 'manual') return msg('TEST MODE 只能在 MANUAL MODE 使用');
        if (H.tRun) return msg('測試運轉中，先按 STOP');
        H.test = !H.test; return msg(H.test ? 'TEST MODE：可以做 Lifter 單機循環測試' : '離開 TEST MODE');
      case 'tXfer': H.tXfer = !H.tXfer; return;
      case 'tCyc': H.tCyc = H.tCyc === 'CYCLE' ? 'CONTINUE' : 'CYCLE'; return;
      case 'tStart': return testStart();
      case 'tStop': if (H.tRun) { H.tStop = true; msg('這一輪做完後停止'); } return;
      case 'tClear': H.tCount = 0; H.tTime = 0; return msg('清除測試次數、時間');
      // MAINTENANCE
      case 'jHi': H.jogHi = true; return;
      case 'jLo': H.jogHi = false; return;
      case 'write': {
        const why = needManual(); if (why) return msg(why);
        const cf = cfOf(ms); if (!cf) return msg('車廂沒有停在樓層位置');
        H.teach[cf] = Math.round(ms.fy * Y_MM * 10) / 10; return msg(`寫入 ${cf}F 的 Y 軸教導位置 ${H.teach[cf].toFixed(1)} mm`);
      }
      case 'entY': case 'entZ': case 'entU': {
        const why = needManual(); if (why) return msg(why);
        const a = k.slice(3), ng = servoNg(a); if (ng) return msg(ng);
        if (a === 'U') { const n2 = ngCage(ms); if (n2) return msg('不能回原點：' + n2); }
        if (a === 'Z' && ngZ(ms)) return msg(ngZ(ms));
        const key = a === 'Y' ? 'fy' : a === 'Z' ? 'fz' : 'cage', to = a === 'U' ? FL[0] : 0;
        H.org[a] = true; H.q.push({ [key]: to }, { fn: () => { H.org[a] = false; msg(`${a === 'U' ? 'U/D' : a}-AXIS 原點復歸完成`); } });
        return msg(`${a === 'U' ? 'U/D' : a}-AXIS 原點復歸中`);
      }
      case 'eBuz': H.buzStop = true; return;
      case 'eReset': {
        const left = H.err.filter(e => (e.code === 'E001' && H.emo[e.f]) || (e.ax && !H.servo[e.ax]));
        const n = H.err.length - left.length;
        H.err = left; if (!left.length) { H.serr = {}; }
        return msg(left.length ? `還有 ${left.length} 個異常的原因沒排除（${left[0].text}）` : n ? '異常解除' : '沒有異常');
      }
      case 'hTop': H.hpos = 0; return;
      case 'hEnd': H.hpos = Math.max(0, H.hist.length - 8); return;
      case 'hU10': H.hpos = Math.max(0, H.hpos - 10); return;
      case 'hD10': H.hpos = Math.max(0, Math.min(H.hist.length - 8, H.hpos + 10)); return;
      case 'hU': H.hpos = Math.max(0, H.hpos - 1); return;
      case 'hD': H.hpos = Math.max(0, Math.min(H.hist.length - 8, H.hpos + 1)); return;
      case 'sTop': H.spos = 0; return;
      case 'sEnd': H.spos = Math.max(0, H.shist.length - 8); return;
      case 'sU10': H.spos = Math.max(0, H.spos - 10); return;
      case 'sD10': H.spos = Math.max(0, Math.min(H.shist.length - 8, H.spos + 10)); return;
      case 'sU': H.spos = Math.max(0, H.spos - 1); return;
      case 'sD': H.spos = Math.max(0, Math.min(H.shist.length - 8, H.spos + 1)); return;
      case 'spY': H.spdAx = 'Y'; H.fld = 'nl'; H.kb = ''; return go2('spd');
      case 'spZ': H.spdAx = 'Z'; H.fld = 'nl'; H.kb = ''; return go2('spd');
      case 'nENT': {
        const a = H.spd[H.spdAx], v = parseFloat(H.kb);
        if (isNaN(v)) return; if (v < 0 || v > a.max) { H.kb = ''; return msg(`超出範圍（0 ～ Max SPD ${a.max}）`); }
        a[H.fld] = v; H.kb = ''; return msg('設定完成');
      }
      case 'nCL': H.kb = ''; return;
      case 'nUp': case 'nDn': { const o = ['nl', 'ld', 'jh', 'jl'], i = o.indexOf(H.fld); H.fld = o[(i + (k === 'nUp' ? 3 : 1)) % 4]; H.kb = ''; return; }
    }
    if (k.startsWith('fld:')) { H.fld = k.slice(4); H.kb = ''; return; }
    if (k.startsWith('n:')) { if (H.kb.length < 6) H.kb += k.slice(2); return; }
    if (k.startsWith('sv:')) {                                        // sv:Y:1
      const [, a, v] = k.split(':');
      if (H.mode !== 'manual' && v === '0') return msg('AUTO MODE 中不能關伺服');
      if (enNg()) return msg(enNg());
      if (v === '0' && moving(a === 'Y' ? 'fy' : a === 'Z' ? 'fz' : 'cage')) {
        H.servo[a] = 0; return raise('E011', `${a === 'U' ? 'U/D' : a}-AXIS SERVO OFF WHILE MOVING`, a);
      }
      H.servo[a] = +v; return;
    }
    if (k.startsWith('d:')) {                                         // d:row:col
      const [, r, c] = k.split(':').map(Number), o = [0].concat(FL), i = o.indexOf(H.data[r][c]);
      H.data[r][c] = o[(i + 1) % o.length]; return;
    }
  }
  function press(k) {
    audio();
    H.press = { k, t0: now(), fired: false };
    if (HOLD[k]) return;
    if (CONT[k]) {
      const [ax, dir, jog] = CONT[k], ms = H.ms;
      const why = needManual() || (H.test ? 'TEST MODE 中不能手動操作' : ''); if (why) { H.press = null; return msg(why); }
      const ng = ax === 'cage' ? ngCage(ms) : ax === 'fy' ? ngY(ms, dir > 0, true) : ngZ(ms);
      if (ng) { H.press = null; return msg(ng); }
      delete H.go[ax]; H.cont[ax] = { dir, jog: !!jog };
      return;
    }
    act(k);
  }
  function release() {
    const p = H.press; H.press = null; if (!p) return;
    if (CONT[p.k]) {
      const ax = CONT[p.k][0]; delete H.cont[ax];
      if (ax === 'cage' && H.ms) {                                    // 放開時離樓層很近就自動平層
        const r = Math.round(H.ms.cage); if (Math.abs(H.ms.cage - r) < 0.12) start('cage', r);
      }
    } else if (HOLD[p.k] && !p.fired) msg(`要按住 ${HOLD[p.k]} 秒`);
  }

  // ---------- 統計（MONITOR 用）：看顯示的狀態每一軸什麼時候開始動、停下來 ----------
  const SKEYS = ['cage', 'cd', 'fy', 'fz'].concat(FL.map(f => 'fd' + f));
  function stats(s, dt) {
    const p = H.prev, S = H.st;
    if (p) {
      SKEYS.forEach(k => {
        const a = get(p, k), b = get(s, k), d = b - a, m = S.mv[k];
        if (Math.abs(d) > 1e-6 && Math.abs(d) < 0.5) {
          if (!m) S.mv[k] = { t0: now(), dir: d > 0 ? 1 : -1 };
          if (k === 'cage') S.moveT += dt;
        } else if (m) {
          const key = k + (m.dir > 0 ? '+' : '-');
          S.last[key] = now() - m.t0; S.n[key] = (S.n[key] || 0) + 1; delete S.mv[k];
          if (k === 'cage') S.move++;
          if (k === 'fy' || k === 'fz') H.lastT = S.last[key];
        }
      });
      if (p.foup.m === 'fork' && s.foup.m === 'cv') S.xfer++;
      // 移載機電流（%）：動作中依有無負載給一個值
      const ld = s.foup.m === 'fork', c = H.cur, j = () => Math.random() * 3;
      const dy = s.fy - p.fy, dz = s.fz - p.fz;
      c.y = Math.abs(dy) > 1e-6 ? (ld ? 42 : 28) + j() : 0; c.z = Math.abs(dz) > 1e-6 ? (ld ? 55 : 31) + j() : 0;
      if (dy > 1e-6) c.fm = Math.max(c.fm, c.y); if (dy < -1e-6) c.rm = Math.max(c.rm, c.y);
      if (dz > 1e-6) c.um = Math.max(c.um, c.z); if (dz < -1e-6) c.dm = Math.max(c.dm, c.z);
      c.ya = c.y ? c.ya * 0.9 + c.y * 0.1 : c.ya; c.za = c.z ? c.za * 0.9 + c.z * 0.1 : c.za;
    }
    H.prev = clone(s);
  }

  // ---------- 蜂鳴器 ----------
  let ac = null, beepT = 0;
  function audio() { try { if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); } catch (e) { ac = null; } }
  function beep() {
    if (!ac || ac.state !== 'running') return;
    const o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.value = 2400; g.gain.value = 0.025;
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.18);
  }

  // ---------- 畫面 ----------
  const pbw = k => { const p = H.press; return p && p.k === k && HOLD[k] && !p.fired ? `<i class="pb" style="width:${Math.min(100, (now() - p.t0) / HOLD[k] * 100)}%"></i>` : ''; };
  const K = (k, t, cls, st) => `<div class="k ${cls || ''}${H.press && H.press.k === k ? ' dn' : ''}" data-k="${k}" style="${st || ''}">${t}${pbw(k)}</div>`;
  const P = (t, on, cls, st) => `<div class="lp ${on ? 'on ' : ''}${cls || ''}" style="${st || ''}">${t}</div>`;
  const V = (t, st) => `<div class="v" style="${st || ''}">${t}</div>`;
  const B0 = st => `<div class="bl0" style="${st || ''}"></div>`;
  const G = (t, inner, st) => `<div class="g" style="${st || ''}"><span class="gt">${t}</span>${inner}</div>`;
  const R = (cols, inner, st) => `<div class="row" style="grid-template-columns:${cols};${st || ''}">${inner}</div>`;
  const clk = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const HD = (t, right) => `<div class="hd"><div class="clk">${clk()}</div><div class="ttl">${t}</div>${right ? K(right, right, '', 'width:62px') : ''}</div>`;
  const AME = () => P('AUTO', H.mode === 'auto') + P('MANU', H.mode === 'manual') + P('ERROR', errOn(), 'er');
  const lit = (k, v) => moving(k) ? 'on bl' : v ? 'on' : '';

  const HELP = {
    opening: '開機畫面：碰一下螢幕進入 MAIN MENU',
    main: '切換 AUTO／MANUAL 模式，選擇要看的畫面；TEST OPERATION 只有 MANUAL MODE 才會出現；MAINTENANCE 會先跳出確認視窗；右上角 MENU 回到開機畫面',
    auto: '啟動／停止自動運轉：AUTO READY 亮才能 START；不亮時按 READY STATE 看哪個條件沒成立',
    ready: '自動啟動條件：AUTOMODE、NO ERROR 與各位置燈全亮；MAINTENANCE KS、OVER RUN RETURN、ON CAGE 開關要在 OFF',
    man: '手動操作車廂：先按 OPERATION SW 取得這一層的操作權（其他樓層就不能操作）；CAGE UP／DOWN 按住才會動',
    loader: '手動操作移載叉：LD_Y 伸縮、LD_Z 升降；手動把叉子伸到輸送帶要先按 CV IL Free 解除互鎖。CURRENT 是馬達電流',
    test: 'Lifter 單機循環測試：點 DATA 的格子設定 From ⇒ To，START 按住 2 秒啟動，STOP 做完這一輪停，CLEAR 按住 3 秒清除。TRANSFER 亮：每到一層加做開門＋空叉伸縮（推測）',
    maint: '移載機保養：教導、伺服 ON/OFF、原點復歸、速度設定（要在 MANUAL MODE 並取得操作權）',
    teach: '教導：JOG 按住移動叉子，到位置後 WRITE 按住 3 秒，存成這一層的 Y 軸位置',
    servo: '各軸伺服 ON/OFF：OFF＝馬達放開；動作中關掉會發生伺服異常',
    origin: 'ENT 按住 2 秒，該軸回原點（回原點中閃爍、完成熄滅）',
    spdsel: '選擇要設定速度的軸',
    spd: '點數值欄位，用數字鍵輸入後按 ENT，不能超過 Max SPD',
    err: '目前發生的異常；BUZZER STOP 停蜂鳴器，ERROR RESET 解除（原因沒排除就清不掉）',
    ehist: '異常履歷，最多 100 筆，最新的在最上面',
    serr: '各軸伺服馬達的異常／警告編號', sehist: '伺服異常履歷，最多 100 筆',
    mon: '選擇要監視的畫面',
    arm: '自動運轉監視：From 載貨樓層、To 卸貨樓層、Move 移動指令樓層，Main／Load／UnLd 是程式步序',
    arr: 'Lifter 運轉實績：移動次數、移動時間、搬送次數（開啟網頁後累計）',
    mt: '各裝置最近一次的動作時間', mc: '各裝置累計的動作次數',
    io: '輸入點位 ON/OFF（點位名稱是示意）', il: 'Lifter 和輸送帶之間的 I/L 交握訊號'
  };

  function page() {
    const s = cur(), cf = cfOf(s), f = H.f;
    switch (H.pg) {
      case 'opening': return `<div data-k="open" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;cursor:pointer;border:1px solid #333;background:#fff">
        <div style="font-size:34px;font-weight:bold;letter-spacing:2px">Clean Lifter</div><div style="width:60%;border-top:2px solid #333"></div><div style="font-size:15px">${f}F OPERATION BOX</div></div>`;
      case 'main': return HD('MAIN MENU', 'MENU') + R('repeat(4,1fr)', K('mAuto', 'AUTO<br>MODE', H.mode === 'auto' ? 'on' : '') + K('mMan', 'MANUAL<br>MODE', H.mode === 'manual' ? 'on' : '') +
          P('TEST<br>MODE', H.test) + P('ON THE<br>CAGE', false), 'height:44px') +
        G('SCREEN CHANGE', R('1fr 1fr', K('pg:auto', 'AUTO OPERATION') + K('pg:err', 'ERROR DISPLAY') + K('pg:man', 'MANUAL OPERATION') + K('pg:mon', 'MONITOR') +
          (H.mode === 'manual' ? K('pg:test', 'TEST OPERATION') : B0()) + B0() + B0() + K('mMaint', 'MAINTENANCE'), 'grid-auto-rows:42px'), 'flex:1') +
        (H.pop === 'maint' ? `<div class="pop"><div><b style="text-align:center">MAINTENANCE</b>${K('popMaint', 'LOADER MAINTENANCE', '', 'height:40px')}${K('popX', 'CANCEL', '', 'height:34px')}</div></div>` : '');
      case 'auto': {
        const ready = !readyWhy(), org = s.fy < 0.002 && (s.fz < 0.002 || s.fz > 0.998), hp = s.fy > 0.002 && !L.play && H.mode === 'auto';
        const doors = s.cd < 0.002 && FL.every(x => s.fd[x] < 0.002);
        return HD('AUTO OPERATION', 'MAIN') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:5px">` +
          R('1fr 1fr', P('AUTO READY', ready) + V(posTxt(s), 'justify-content:center;font-size:16px') + P('ALL DOOR<br>CLOSE', doors) + P('CAGE LOADER<br>ORIGIN', org) +
            B0() + P('HP RETURN<br>REQUEST', hp, hp ? 'bl' : '') + K('aStart', 'START', L.play ? 'on' : '') + K('aStop', 'STOP', L.play ? '' : 'on'), 'grid-auto-rows:46px') +
          `<div class="note">※Please confirm the start condition when it is not possible to start.</div></div>` +
          `<div style="display:flex;flex-direction:column;gap:5px">${AME()}<div style="flex:1"></div>${K('pg:ready', 'READY<br>STATE', '', 'height:46px')}</div>`, 'flex:1');
      }
      case 'ready': {
        const pl = (t, on) => P('○ ' + t, on, '', 'justify-content:flex-start;padding-left:8px;min-height:26px');
        return HD('AUTO READY STATUS', 'BACK') + R('1fr 1fr',
          G('MODE/SWITCH', `<div style="display:flex;flex-direction:column;gap:4px">${pl('AUTOMODE', H.mode === 'auto')}${pl('MAINTENANCE KS (OFF=OK)', true)}${pl('OVER RUN RETURN (OFF=OK)', true)}${pl('ON CAGE SW (OFF=OK)', true)}${pl('NO ERROR', !errOn())}</div>`) +
          G('POSITION', `<div style="display:flex;flex-direction:column;gap:4px">${pl('CAGE U/D H.P', !!cf)}${pl('LOADER H.P', s.fy < 0.002)}${pl('CAGE DOOR CLOSE', s.cd < 0.002)}` +
            FL.map(x => pl(x + 'FL DOOR CLOSE', s.fd[x] < 0.002)).join('') + '</div>'), 'flex:1;align-items:start');
      }
      case 'man': {
        const st = H.mode === 'auto' ? 'AUTO MODE' : H.test ? 'TEST MODE' : H.opF === f ? `${f}F MANUAL OK` : H.opF ? `${H.opF}F USING` : 'MANUAL<br>SELECT OK!';
        const up = H.cont.cage && H.cont.cage.dir > 0 || (H.go.cage && H.go.cage.to > s.cage), dn = H.cont.cage && H.cont.cage.dir < 0 || (H.go.cage && H.go.cage.to < s.cage);
        const fk = 'fd' + f;
        return HD('MANUAL OPERATION<br>[LIFTER]', 'MAIN') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:5px">` +
          R('1fr 1fr', V(cf ? cf + 'F POSITION' : posTxt(s), 'justify-content:center;font-size:14px') + V(st, 'justify-content:center;font-weight:bold') + B0() + K('opSw', 'OPERATION SW', H.opF === f ? 'on' : ''), 'grid-auto-rows:42px') +
          R('repeat(3,1fr) 16px 1.2fr', K('cUp', 'CAGE<br>UP', up ? 'on bl' : '') + K('cOpen', 'CAGE<br>OPEN', H.go.cd && H.go.cd.to === 1 ? 'on bl' : s.cd > 0.998 ? 'on' : '') +
            K('fOpen', 'FLOOR<br>OPEN', H.go[fk] && H.go[fk].to === 1 ? 'on bl' : s.fd[f] > 0.998 ? 'on' : '') + '<div></div>' + K('pg:loader', 'LOADER<br>SELECT', '', 'grid-row:span 2') +
            K('cDn', 'CAGE<br>DOWN', dn ? 'on bl' : '') + K('cClose', 'CAGE<br>CLOSE', H.go.cd && H.go.cd.to === 0 ? 'on bl' : s.cd < 0.002 ? 'on' : '') +
            K('fClose', 'FLOOR<br>CLOSE', H.go[fk] && H.go[fk].to === 0 ? 'on bl' : s.fd[f] < 0.002 ? 'on' : '') + '<div></div>', 'grid-auto-rows:52px;margin-top:8px') +
          `</div><div style="display:flex;flex-direction:column;gap:5px">${AME()}</div>`, 'flex:1');
      }
      case 'loader': {
        const c = H.cur, yT = H.teach[cf || 6] / Y_MM, f1 = v => v.toFixed(1);
        const yF = H.go.fy ? (H.go.fy.to > s.fy ? 'on bl' : '') : Math.abs(s.fy - yT) < 0.004 ? 'on' : '';
        const yR = H.go.fy ? (H.go.fy.to < s.fy ? 'on bl' : '') : s.fy < 0.002 ? 'on' : '';
        const zU = H.go.fz ? (H.go.fz.to > s.fz ? 'on bl' : '') : s.fz > 0.998 ? 'on' : '';
        const zD = H.go.fz ? (H.go.fz.to < s.fz ? 'on bl' : '') : s.fz < 0.002 ? 'on' : '';
        return HD('MANUAL OPERATION<br>[LOADER]', 'BACK') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:6px">` +
          `<div class="note" style="font-size:12px;line-height:1.6">` +
          `<div style="display:flex;justify-content:space-between"><span>Max ${f1(c.fm)}% / ${f1(c.um)}%</span><span>TIME ${H.lastT.toFixed(2)} s</span></div>` +
          `<div>Ave ${f1(c.y)}% / ${f1(c.z)}% &nbsp;CURRENT</div><div>Min ${f1(c.rm)}% / ${f1(c.dm)}%</div></div>` +
          R('1fr 1fr', K('yF', 'LD_Y<br>FWD', yF) + K('zU', 'LD_Z<br>UP', zU) + K('yR', 'LD_Y<br>REV', yR) + K('zD', 'LD_Z<br>DOWN', zD), 'grid-auto-rows:62px;padding:0 30px;gap:14px 40px') +
          `</div><div style="display:flex;flex-direction:column;gap:5px">${AME()}<div style="flex:1"></div>${K('ilFree', 'CV<br>IL Free', H.il ? 'on' : '', 'height:46px')}</div>`, 'flex:1');
      }
      case 'test': {
        const fl = v => v ? v + 'F' : '—';
        const rows = H.data.map((d, i) => R('1fr 1fr 22px 1fr', P(`DATA(${i + 1})`, false, '', 'min-height:24px') + K(`d:${i}:0`, fl(d[0]), '', 'min-height:24px') +
          '<div style="text-align:center;align-self:center">⇒</div>' + K(`d:${i}:1`, fl(d[1]), '', 'min-height:24px'))).join('');
        return HD('TEST OPERATION', 'MAIN') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:4px">` +
          R('repeat(3,1fr)', K('tMode', 'TEST MODE', H.test ? 'on' : '') + K('tXfer', 'TRANSFER', H.tXfer ? 'on' : '') + K('tCyc', H.tCyc, ''), 'height:34px') + rows +
          R('repeat(3,1fr)', K('tStart', 'START', H.tRun ? 'on' : '') + K('tStop', 'STOP', H.test && !H.tRun ? 'on' : H.tStop && H.tRun ? 'on bl' : '') + K('tClear', 'CLEAR'), 'height:34px') +
          `<div class="note" style="display:flex;justify-content:space-between;font-size:13px"><span>COUNT ${H.tCount}</span><span>TIME ${hms(H.tTime)}</span></div>` +
          `</div><div style="display:flex;flex-direction:column;gap:5px">${AME()}</div>`, 'flex:1');
      }
      case 'maint': return HD('MAINTENANCE', 'MAIN') + R('1fr 1fr',
        G('OPERATION', `<div style="display:flex;flex-direction:column;gap:8px">${K('pg:teach', 'TEACHING', '', 'height:42px')}${K('pg:servo', 'SERVO ON/OFF', '', 'height:42px')}${K('pg:origin', 'ORIGIN RETURN', '', 'height:42px')}</div>`) +
        G('PARAMETER SET', `<div style="display:flex;flex-direction:column;gap:8px">${B0('height:42px')}${K('pg:spdsel', 'SPEED SET', '', 'height:42px')}${B0('height:42px')}</div>`), 'flex:1;align-items:start;gap:14px;margin-top:10px');
      case 'teach': {
        const jy = H.cont.fy && H.cont.fy.jog, jz = H.cont.fz && H.cont.fz.jog;
        return HD('TEACHING', 'BACK') + R('1fr 1fr 1fr 1fr 1fr', K('jHi', 'JOG<br>HIGH', H.jogHi ? 'on' : '') + K('jLo', 'JOG<br>LOW', H.jogHi ? '' : 'on') + B0() +
            V(cf ? cf + 'F' : '—', 'justify-content:center') + K('write', 'WRITE'), 'height:44px') +
          R('1fr 1fr', `<div style="display:flex;flex-direction:column;gap:3px">${P('Y-AXIS[mm]', false, '', 'min-height:22px')}${V((cf ? H.teach[cf] : 0).toFixed(3))}</div>` + B0()) +
          G('PRESENT VALUE', R('1fr 1fr', V('Y ' + (s.fy * Y_MM).toFixed(3)) + V('Z ' + (s.fz * Z_MM).toFixed(3)))) +
          R('repeat(4,1fr)', K('jYf', 'JOG Y<br>FWD', jy && H.cont.fy.dir > 0 ? 'on' : '') + K('jYr', 'JOG Y<br>REV', jy && H.cont.fy.dir < 0 ? 'on' : '') +
            K('jZu', 'JOG Z<br>UP', jz && H.cont.fz.dir > 0 ? 'on' : '') + K('jZd', 'JOG Z<br>DOWN', jz && H.cont.fz.dir < 0 ? 'on' : ''), 'height:50px;margin-top:auto');
      }
      case 'servo': {
        const row = (n, a, k) => { const mv = moving(k); const pc = !H.servo[a] ? 0 : mv ? (a === 'U' ? 58 : a === 'Y' ? H.cur.y : H.cur.z) : (a === 'U' ? 21 : 6) + (s.foup.m === 'fork' ? 4 : 0);
          return `<tr><th>${n}</th><td style="text-align:right">${pc.toFixed(1)} %</td><td>${K(`sv:${a}:1`, 'ON', H.servo[a] ? 'on' : '')}</td><td>${K(`sv:${a}:0`, 'OFF', H.servo[a] ? '' : 'on')}</td></tr>`; };
        return HD('SERVO ON/OFF', 'BACK') + `<table class="tb" style="margin-top:8px"><tr><th></th><th>SERVO<br>CURRENT</th><th colspan="2">SERVO<br>ON/OFF SW</th></tr>` +
          row('Y-AXIS', 'Y', 'fy') + row('Z-AXIS', 'Z', 'fz') + row('U/D-AXIS', 'U', 'cage') + '</table>';
      }
      case 'origin': {
        const row = (n, a, v, at0) => `<tr><th>${n}</th><td style="text-align:right">${v.toFixed(4)}</td><td style="text-align:right">${(H.org[a] === false || at0 ? 2.35 : 0).toFixed(4)}</td>` +
          `<td>${P(a === 'Y' ? 'XA7' : '', at0, '', 'min-height:22px')}</td><td>${K('ent' + a, 'ENT', H.org[a] ? 'on bl' : '')}</td></tr>`;
        return HD('ORIGIN RETURN', 'BACK') + `<table class="tb" style="margin-top:8px"><tr><th></th><th>PRESENT<br>VALUE</th><th>AFTER THE<br>DOG ON</th><th>ORIGIN<br>SENSOR</th><th>RTN<br>SW</th></tr>` +
          row('Y-AXIS', 'Y', s.fy * Y_MM, s.fy < 0.002) + row('Z-AXIS', 'Z', s.fz * Z_MM, s.fz < 0.002) + row('U/D-AXIS', 'U', (s.cage - FL[0]) * FH_MM, Math.abs(s.cage - FL[0]) < 0.003) + '</table>';
      }
      case 'spdsel': return HD('SPEED SET SELECT', 'BACK') + `<div style="display:flex;flex-direction:column;gap:10px;padding:16px 90px">${K('spY', '[Y-AXIS : SLIDE]', '', 'height:46px')}${K('spZ', '[Z-AXIS : LIFT]', '', 'height:46px')}</div>`;
      case 'spd': {
        const a = H.spd[H.spdAx], fv = (k, n) => R('64px 1fr 40px', `<span style="align-self:center">${n}</span>` +
          K('fld:' + k, (H.fld === k && H.kb ? H.kb : a[k].toFixed(1)), H.fld === k ? 'on' : '', 'justify-content:flex-end;background:' + (H.fld === k ? '#fff7c2' : '#fff')) + '<span style="align-self:center">mm/s</span>');
        const kp = ['nUp', 'nDn', 'n:7', 'n:8', 'n:9', 'n:4', 'n:5', 'n:6', 'n:1', 'n:2', 'n:3', 'n:0', 'n:.', 'nCL', 'nENT'];
        const kl = { nUp: '▲', nDn: '▼', nCL: 'CL', nENT: 'ENT' };
        return HD(`SERVO SPEED SET<br>[${H.spdAx === 'Y' ? 'Y-AXIS : SLIDE' : 'Z-AXIS : LIFT'}]`, 'BACK') + R('1fr 170px',
          `<div style="display:flex;flex-direction:column;gap:6px">` + G('Positioning Speed', `<div style="display:flex;flex-direction:column;gap:4px">${fv('nl', 'No Load')}${fv('ld', 'Load')}` +
            R('64px 1fr 40px', `<span style="align-self:center">Max SPD</span>${V(a.max.toFixed(1))}<span style="align-self:center">mm/s</span>`) + '</div>') +
          G('JOG Speed', `<div style="display:flex;flex-direction:column;gap:4px">${fv('jh', 'JOG Hi')}${fv('jl', 'JOG Lo')}</div>`) + '</div>' +
          R('repeat(3,1fr)', kp.map(k => K(k, kl[k] || k.slice(2), '', 'background:#3a4148;color:#fff;min-height:34px')).join(''), 'align-content:start'), 'flex:1');
      }
      case 'err': {
        const lines = H.err.map(e => `<div>${e.code}　${e.text}</div>`).concat(Array(Math.max(0, 8 - H.err.length)).fill('<div></div>')).join('');
        const sv = Object.keys(H.serr).length > 0;
        return HD('ERROR DISPLAY', 'MAIN') + `<div class="lst">${lines}</div>` + R('1fr 1fr 1fr 1fr 1fr', K('pg:ehist', 'ERROR<br>HISTORY') + K('pg:serr', 'SERVO<br>ERROR', sv ? 'on bl' : '') + B0() +
          K('eBuz', 'BUZZER<br>STOP', errOn() && !H.buzStop ? 'on bl' : '') + K('eReset', 'ERROR<br>RESET'), 'height:44px');
      }
      case 'ehist': case 'sehist': {
        const e = H.pg === 'ehist', list = e ? H.hist : H.shist, pos = e ? H.hpos : H.spos, p = e ? 'h' : 's';
        const lines = Array.from({ length: 8 }, (_, i) => { const x = list[pos + i]; if (!x) return '<div></div>';
          return `<div>${pad(pos + i + 1, 3)} ${x.t}　${e ? x.code + ' ' + x.text : (x.ax === 'U' ? 'U/D' : x.ax) + '-AXIS　Err: ' + x.e + '　War: ' + x.w}</div>`; }).join('');
        return HD(e ? 'ERROR HISTORY' : 'SERVO ERROR<br>HISTORY', 'BACK') +
          R('repeat(3,44px) 1fr repeat(3,44px)', K(p + 'Top', '⤒') + K(p + 'U10', '⇈') + K(p + 'U', '▲') + '<div></div>' + K(p + 'D', '▼') + K(p + 'D10', '⇊') + K(p + 'End', '⤓'), 'height:32px') +
          `<div class="lst">${lines}</div>`;
      }
      case 'serr': {
        const row = (n, a) => `<tr><th rowspan="2">${n}</th><td>Err No.</td><td style="text-align:right">${H.serr[a] ? H.serr[a].e : 0}</td></tr><tr><td>War No.</td><td style="text-align:right">${H.serr[a] ? H.serr[a].w : 0}</td></tr>`;
        return HD('SERVO ERROR DISPLAY', 'BACK') + `<table class="tb">${row('Y-AXIS', 'Y')}${row('Z-AXIS', 'Z')}${row('U/D-AXIS', 'U')}</table>` +
          K('pg:sehist', 'SERVO ERROR HISTORY', '', 'height:36px;margin-top:auto');
      }
      case 'mon': return HD('MONITOR SELECT', 'MAIN') + R('1fr 1fr',
        G('DATA MONITOR', `<div style="display:flex;flex-direction:column;gap:8px">${K('pg:arm', 'AUTO RUN<br>MONITOR', '', 'height:44px')}${K('pg:arr', 'AUTO RUN<br>RESULTS', '', 'height:44px')}${K('pg:mt', 'EQUIPMENT<br>MOVE TIME/COUNT', '', 'height:44px')}</div>`) +
        G('SIGNAL MONITOR', `<div style="display:flex;flex-direction:column;gap:8px">${K('pg:io', 'I/O DEVICE<br>MONITOR', '', 'height:44px')}${K('pg:il', 'I/L MONITOR', '', 'height:44px')}${B0('height:44px')}</div>`), 'flex:1;align-items:start;gap:14px;margin-top:10px');
      case 'arm': {
        const r = H.lastR, run = !H.ms, i = r ? r.idx : 0, fl = v => run && v ? v + 'F' : '—';
        const X = L.monitor ? L.monitor() : { from: FLOW.from, to: FLOW.to, move: FLOW.move[i], main: i + 1, load: i >= FLOW.l0 && i <= FLOW.l1 ? i - FLOW.l0 + 1 : 0, unld: i >= FLOW.u0 && i <= FLOW.u1 ? i - FLOW.u0 + 1 : 0, cycle: L.tot };
        const fF = fl(X.from), tF = fl(X.to), mv = fl(X.move), ld = run ? X.load : 0, ud = run ? X.unld : 0;
        const top = FL[FL.length - 1], hh = 250 / FL.length, cy = (top - s.cage) * hh;
        const shaft = FL.slice().reverse().map(x => `<div style="height:${hh}px;border-bottom:1px solid #999;display:flex;align-items:center;padding-left:4px;box-sizing:border-box">${x}F</div>`).join('');
        return HD('AUTO RUN MONITOR', 'MAIN') + R('130px 1fr 80px',
          `<div style="display:flex;flex-direction:column;gap:3px">` + G('MEMORY', R('48px 1fr', `<span>From</span>${V(fF)}<span>To</span>${V(tF)}<span>Move</span>${V(mv)}`, 'align-items:center')) +
          G('STEP DATA', R('48px 1fr', `<span>Main</span>${V(run ? X.main : 0)}<span>Load</span>${V(ld)}<span>UnLd</span>${V(ud)}`, 'align-items:center')) + '</div>' +
          `<div style="position:relative;border:1px solid #333;background:#fff;height:252px">${shaft}<div style="position:absolute;left:46px;right:14px;top:${cy + 3}px;height:${hh - 6}px;background:${s.foup.m === 'fork' ? '#f2a33a' : '#7fb6e6'};border:2px solid #234;box-sizing:border-box;display:flex;align-items:center;justify-content:center;font-size:11px">CAGE${s.foup.m === 'fork' ? ' (FOUP)' : ''}</div></div>` +
          `<div style="display:flex;flex-direction:column;justify-content:flex-end;gap:3px"><span>1CYCLE</span>${V(X.cycle.toFixed(1))}</div>`, 'flex:1');
      }
      case 'arr': return HD('AUTO RUN RESULTS', 'BACK') + `<table class="tb" style="margin-top:14px;font-size:14px"><tr><th>MOVE COUNT</th><td style="text-align:right">${H.st.move} 回</td></tr>` +
        `<tr><th>MOVE TIME</th><td style="text-align:right">${hms(H.st.moveT)}</td></tr><tr><th>TRANSFER COUNT</th><td style="text-align:right">${H.st.xfer} 回</td></tr></table>`;
      case 'mt': case 'mc': {
        const t = H.pg === 'mt', v = k => t ? (H.st.last[k] != null ? H.st.last[k].toFixed(2) + ' s' : '—') : (H.st.n[k] || 0) + ' 回';
        const cell = (n, k) => `<tr><th>${n}</th><td style="text-align:right">${v(k)}</td></tr>`;
        return HD(t ? 'MOVE TIME' : 'MOVE COUNT', 'BACK') + R('1fr 1fr 1fr',
          `<table class="tb"><tr><th colspan="2">LOADER</th></tr>${cell('Y FWD', 'fy+')}${cell('Y REV', 'fy-')}${cell('Z UP', 'fz+')}${cell('Z DOWN', 'fz-')}</table>` +
          `<table class="tb"><tr><th colspan="2">DOOR</th></tr>${cell('CAGE OPEN', 'cd+')}${cell('CAGE CLOSE', 'cd-')}${FL.map(x => cell(x + 'F OPEN', 'fd' + x + '+') + cell(x + 'F CLOSE', 'fd' + x + '-')).join('')}</table>` +
          `<table class="tb"><tr><th colspan="2">UP/DOWN</th></tr>${cell('CAGE UP', 'cage+')}${cell('CAGE DOWN', 'cage-')}</table>`, 'align-items:start;font-size:11px;overflow:hidden;flex:1') +
          (t ? K('pg:mc', 'MOVE COUNT', '', 'height:30px') : '');
      }
      case 'io': {
        const X = [['X00', '5F POSITION', cf === 5], ['X01', '6F POSITION', cf === 6], ['X02', '7F POSITION', cf === 7], ['X03', '8F POSITION', cf === 8], ['X04', '9F POSITION', cf === 9],
          ['X05', 'CAGE DOOR OPEN END', s.cd > 0.998], ['X06', 'CAGE DOOR CLOSE END', s.cd < 0.002], ['X07', 'ALL FL DOOR CLOSE', FL.every(x => s.fd[x] < 0.002)],
          ['X08', 'LD_Y HOME', s.fy < 0.002], ['X09', 'LD_Y FWD END', s.fy > 0.95], ['X0A', 'LD_Z UP END', s.fz > 0.998], ['X0B', 'LD_Z DOWN END', s.fz < 0.002],
          ['X0C', 'FOUP ON FORK', s.foup.m === 'fork'], ['X0D', 'EMO (NC)', !FL.some(x => H.emo[x])], ['X0E', 'MAINTENANCE KS', false], ['X0F', 'OVER RUN SW', false]];
        return HD('I/O MONITOR<br>[X00～X0F]', 'BACK') + R('1fr 1fr', X.map(([a, n, on]) => P(`${a}　${n}`, on, '', 'justify-content:flex-start;padding-left:8px;min-height:26px')).join(''), 'gap:4px');
      }
      case 'il': {
        const on = !H.ms && H.lastR ? (H.lastR.il || L.S[H.lastR.idx].il || []) : [];
        return HD('I/L MONITOR', 'BACK') + R('1fr 1fr', L.SIG.map(n => P(n, on.includes(n), '', 'min-height:34px')).join(''), 'gap:8px;margin-top:10px');
      }
    }
    return '';
  }

  // 自動流程裡 From／To／Move 和 Load／UnLd 步序（從流程的步驟算出來）
  const FLOW = (() => {
    const end = i => L.state(L.starts[i] + L.S[i].d - 0.0005).s, n = L.S.length, o = { move: [] };
    const cages = L.S.map((_, i) => end(i).cage), m = L.S.map((_, i) => end(i).foup.m);
    // Move：這一步開始時車廂所在樓層之後，下一個要去的樓層（沒有要動就是目前樓層）
    for (let i = 0; i < n; i++) {
      const c0 = i ? cages[i - 1] : L.state(0).s.cage; let j = i;
      while (j < n && Math.abs(cages[j] - c0) < 1e-3) j++;
      o.move[i] = Math.round(j < n ? cages[j] : c0);
    }
    const pick = m.indexOf('fork'); o.from = pick >= 0 ? Math.round(cages[pick]) : 0;
    const drop = m.findIndex((x, i) => i > pick && x === 'cv'); o.to = drop >= 0 ? Math.round(cages[drop]) : 0;
    const il = i => L.S[i].il || [];
    o.l0 = L.S.findIndex((_, i) => il(i).includes('Load req')); o.l1 = L.S.findIndex((_, i) => i > o.l0 && il(i).includes('Access Comp'));
    o.u0 = L.S.findIndex((_, i) => il(i).includes('UnLoad req')); o.u1 = L.S.findIndex((_, i) => i > o.u0 && il(i).includes('Access Comp'));
    return o;
  })();

  // ---------- DOM ----------
  const box = document.createElement('div'); box.id = 'lhmi';
  box.innerHTML = `<div class="bt"><b id="lhTitle"></b>${FL.map(x => `<button class="ft" data-f="${x}">${x}F</button>`).join('')}<button id="lhBack" class="ft">回到操作箱前</button>${L.take ? '<button id="lhTake" class="ft"></button><button id="lhNear" class="ft"></button>' : ''}<button class="x" id="lhX" title="離開操作箱">✕</button></div>
    <div class="bd"><div class="side"><div id="lhEmo" title="EMO（再按一次＝旋轉復歸）；3D 操作箱上的紅色按鈕也可以按"></div><span>EMO</span><span id="lhEmoS" style="color:#f08a7a;text-align:center"></span></div>
    <div class="side" style="width:64px"><button id="lhEn" style="width:60px;padding:6px 2px;font-size:12px;line-height:1.25">EN-SW<br>OFF</button><span style="color:#8a96a3;text-align:center">背面致能開關</span></div>
    <div style="flex:1"><div class="far" id="lhFar"></div><div class="msg" id="lhMsg"></div><div class="hlp" id="lhHelp"></div></div></div>`;
  if (L.embed) box.classList.add('emb');
  document.body.appendChild(box);
  const banner = document.createElement('div'); banner.id = 'lhMode'; if (L.embed) banner.classList.add('emb'); document.body.appendChild(banner);
  // 觸控螢幕本體：HTML 用 CSS3D 貼在 3D 操作箱的螢幕位置，跟著相機透視；直接用滑鼠點螢幕上的按鈕
  const scr = document.createElement('div'); scr.id = 'lhScr';
  const cssR = new THREE.CSS3DRenderer(), cssScene = new THREE.Scene(), scrObj = new THREE.CSS3DObject(scr);
  cssR.domElement.id = 'lhCss'; if (L.embed) cssR.domElement.classList.add('emb'); L.canvas.after(cssR.domElement);
  scrObj.rotation.y = Math.PI / 2;                                  // 螢幕面朝 +x（車廂門口那一側）
  // CSS 那一層用放大 1000 倍的座標（公尺 → 公釐）：元素縮放接近 1，Chrome 點擊判定才準
  const KS = 1000, cssCam = new THREE.PerspectiveCamera();
  scrObj.scale.setScalar(L.opScreen(6).w / 536 * KS); scrObj.visible = false; cssScene.add(scrObj);
  const scrPos = new THREE.Vector3();
  const Q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
  let scrW = L.opScreen(6).w;
  function place() {                                                // 主模擬的操作箱可以拿起來（L.scrAt）：位置、朝向、大小都跟著手
    const o = L.scrAt ? L.scrAt() : L.opScreen(H.f); scrW = o.w; scrObj.quaternion.copy(o.q || Q0);
    scrPos.set(0, 0, 0.003 * o.w / L.opScreen(H.f).w).applyQuaternion(scrObj.quaternion); scrPos.x += o.x; scrPos.y += o.y; scrPos.z += o.z;
    scrObj.position.copy(scrPos).multiplyScalar(KS); scrObj.scale.setScalar(scrW / 536 * KS);
  }
  function cssRender() {
    const c = L.camera; cssCam.fov = c.fov; cssCam.aspect = c.aspect; cssCam.near = c.near * KS; cssCam.far = c.far * KS; cssCam.updateProjectionMatrix();
    cssCam.position.copy(c.position).multiplyScalar(KS); cssCam.quaternion.copy(c.quaternion); cssCam.updateMatrixWorld();
    cssR.render(cssScene, cssCam);
  }
  const openBtn = document.createElement('button'); openBtn.id = 'vHmi'; openBtn.textContent = '操作箱面板';
  if (!L.embed) $('top').appendChild(openBtn);
  // 走到操作箱前面：相機飛到螢幕正前方約 0.6 m
  function walkTo() { if (L.approach) return L.approach(); const o = L.opScreen(H.f); L.fly(new THREE.Vector3(o.x + 0.64, o.y + 0.07, o.z - 0.01), new THREE.Vector3(o.x, o.y + 0.02, o.z - 0.01), 1.4); }
  function show(f) {
    if (f && f !== H.f) { H.f = f; H.pg = 'opening'; H.pop = null; if (H.en) setEn(false); }
    H.open = true; box.style.display = 'block'; openBtn.classList.add('on'); place(); walkTo(); render(true);
  }
  function hide() { if (L.held) { L.putBack(true); if (L.tether) L.tether(false); handUi(); } H.open = false; box.style.display = 'none'; banner.style.display = 'none'; scrObj.visible = false; cssRender(); openBtn.classList.remove('on'); release(); L.canvas.style.cursor = ''; if (H.en) setEn(false); if (!L.embed) $('vAll').click(); }
  openBtn.onclick = () => H.open ? hide() : show();
  $('lhX').onclick = hide;
  $('lhBack').onclick = walkTo;
  box.querySelectorAll('.ft[data-f]').forEach(b => b.onclick = () => show(+b.dataset.f));
  function emo(f) {
    audio(); H.emo[f] = !H.emo[f];
    if (H.emo[f]) raise('E001', `EMO STOP (${f}F OPERATION BOX)`); else msg(`${f}F EMO 復歸：到 ERROR DISPLAY 按 ERROR RESET`);
    H.err.forEach(e => { if (e.code === 'E001' && e.f == null) e.f = f; });
    emoMesh(); render(true);
  }
  // 3D 操作箱上的 EMO 按下時壓進去、變暗
  function emoMesh() {
    L.opBoxes.forEach(o => {
      const f = o.userData.opBox;
      if (o.userData.emo) { o.position.z = o.userData.z0 - (H.emo[f] ? 0.01 : 0); o.material.color.setHex(H.emo[f] ? 0x801010 : 0xd02020); }
      if (o.userData.ensw) { const on = H.en && f === H.f; o.material.emissive.setHex(on ? 0x2aa84a : 0x000000); o.position.z = o.userData.z0 + (on ? 0.004 : 0); }
    });
  }
  L.opBoxes.forEach(o => { if (o.userData.emo || o.userData.ensw) { o.material = o.material.clone(); o.userData.z0 = o.position.z; } });
  $('lhEmo').onclick = () => emo(H.f);
  // EN-SW：放開（OFF）時正在動的軸立刻停
  function setEn(v) {
    H.en = v;
    if (!v && anyMove()) { stopAll(); msg('EN-SW 放開：動作停止'); }
    else msg(v ? 'EN-SW ON（握在中段）：可以操作按鈕' : 'EN-SW OFF');
    emoMesh(); render(true);
  }
  $('lhEn').onclick = () => { audio(); setEn(!H.en); };
  L.hmiPress = k => { press(k); release(); render(true); return H.msg; };     // 測試用：照名稱按螢幕上的按鈕
  // 點螢幕：Chrome 在 CSS3D 透視裡的點擊判定不可靠，所以自己算——滑鼠射線打到螢幕平面，換算成畫面上的像素，找那裡的按鈕
  scr.style.pointerEvents = 'none';
  const SW = 536, SHt = 400;
  function scrHit(e) {
    if (!H.open || !scrObj.visible) return null;
    const r = L.canvas.getBoundingClientRect();
    mp.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(mp, L.camera);
    const qi = scrObj.quaternion.clone().invert(), o = ray.ray.origin.sub(scrPos).applyQuaternion(qi), d = ray.ray.direction.applyQuaternion(qi); if (d.z >= 0) return null;   // 換到螢幕自己的座標：+x 右、+y 上、+z 朝外
    const t = -o.z / d.z, px = scrW / SW;
    const u = (o.x + d.x * t) / px + SW / 2, v = -(o.y + d.y * t) / px + SHt / 2;
    if (u < 0 || v < 0 || u > SW || v > SHt) return null;
    const x = u - scr.clientLeft, y = v - scr.clientTop; let best = null, ba = 1e9;
    scr.querySelectorAll('[data-k]').forEach(el => {
      let ex = 0, ey = 0, p = el; while (p && p !== scr) { ex += p.offsetLeft; ey += p.offsetTop; p = p.offsetParent; }
      const w = el.offsetWidth, h = el.offsetHeight;
      if (x >= ex && x <= ex + w && y >= ey && y <= ey + h && w * h < ba) { ba = w * h; best = el.dataset.k; }
    });
    return best || '';                                                  // ''：點在螢幕上但不是按鈕
  }
  // 用 capture 先攔下來：點在螢幕上就不讓 OrbitControls 轉視角
  window.addEventListener('pointerdown', e => {
    if (e.target !== L.canvas || e.button !== 0) return;
    const k = scrHit(e);
    if (k === null) {                                                   // 主模擬：點操作箱也在這裡先攔下來，不然會同時拖曳視角、點到後面的天車
      if (L.embed && boxClick(e)) { mine = true; e.stopPropagation(); e.preventDefault(); }
      return;
    }
    mine = !!L.embed; e.stopPropagation(); e.preventDefault();
    if (k) { press(k); render(true); }
  }, true);
  L.canvas.addEventListener('pointermove', e => { if (!H.open || grab) return; const k = scrHit(e); L.canvas.style.cursor = k ? 'pointer' : ''; });
  let grab = null, mine = false;                                    // grab：正抓著手上的操作箱拖；mine：這次按下是面板的，放開時也不要傳給後面（不然可能選到後面的天車）
  window.addEventListener('pointermove', e => {
    if (!grab) return;
    if (!L.held) { grab = null; return; }
    const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
    if (!grab.moved && Math.hypot(dx, dy) < 5) return;
    const h = L.canvas.getBoundingClientRect().height; grab.moved = true;
    L.holdDrag(true, dx / h, -dy / h); L.canvas.style.cursor = 'grabbing';
  });
  function drop(tap) { if (!grab) return; const g = grab; grab = null; if (!L.held) return; L.holdDrag(false); L.canvas.style.cursor = ''; if (tap && !g.moved) setNear(!L.holdNear); }
  window.addEventListener('pointerup', e => {
    if (H.press) { release(); render(true); }
    drop(true); if (mine) { mine = false; e.stopPropagation(); }
  }, true);
  ['blur', 'pointercancel'].forEach(t => window.addEventListener(t, () => { release(); drop(false); mine = false; }));
  function fit() { cssR.setSize(window.innerWidth, window.innerHeight); }
  window.addEventListener('resize', fit); fit();

  // 3D 裡點操作箱：走到那一層的操作箱前；點紅色 EMO 就是按 EMO
  const ray = new THREE.Raycaster(), mp = new THREE.Vector2(); let down = null;
  function boxClick(e) {
    if (L.embed && !L.held && L.camera.position.x < L.opScreen(H.f).x) return false;   // 從井道後面看過去的不算
    const r = L.canvas.getBoundingClientRect();
    mp.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(mp, L.pickCam || L.camera);
    const hit = ray.intersectObjects(L.opBoxes, false)[0]; if (!hit) return false;
    const f = hit.object.userData.opBox, near = H.open && f === H.f && (!L.embed || scrObj.visible);
    if (hit.object.userData.emo && near) emo(f);
    else if (hit.object.userData.ensw && near) setEn(!H.en);
    else if (L.held) { if (hit.object.userData.dock) { if (hit.distance > 1.6) return false; putBack(); } else grab = { x: e.clientX, y: e.clientY, moved: false }; }   // 手持：抓著外殼拖＝移動，點一下＝舉近／放低；點掛架＝掛回去
    else if (L.take && near) take();                                    // 站在前面點外殼＝拿起來
    else if (L.take && !L.active()) take();                             // 俯瞰視角點操作箱＝直接拿在手上
    else show(f);
    return true;
  }
  if (!L.embed) {
    L.canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    L.canvas.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; down = null;
      boxClick(e);
    });
  }
  // 拿起來／掛回去（只有主模擬的人員視角）
  function handUi() {
    if (!L.take) return; const h = L.held; box.classList.toggle('hand', h);
    $('lhTake').textContent = h ? '掛回座上' : '✋ 拿起來'; $('lhTake').classList.toggle('on', h);
    $('lhNear').style.display = h ? '' : 'none'; $('lhNear').textContent = L.holdNear ? '放低' : '舉近看'; $('lhBack').style.display = h ? 'none' : '';
  }
  function setNear(v) { L.holdNear = v; handUi(); }
  let foot = false;                                                 // 手持時：上一張畫面是不是人員視角
  function take() {
    if (!H.open) { H.open = true; box.style.display = 'block'; openBtn.classList.add('on'); place(); }
    if (L.active() && !scrObj.visible) { msg('離操作箱太遠：先走到操作箱前再拿'); walkTo(); return render(true); }
    L.take(); foot = L.active(); L.tether(foot); msg('拿起操作箱：可以邊看邊操作'); handUi(); render(true);
  }
  function putBack() { release(); if (H.en) setEn(false); L.putBack(); if (L.tether) L.tether(false); msg('操作箱掛回座上'); handUi(); if (!L.active()) return hide(); walkTo(); render(true); }
  if (L.take) { $('lhTake').onclick = () => L.held ? putBack() : take(); $('lhNear').onclick = () => setNear(!L.holdNear); handUi(); }
  L.openBox = show; L.closeBox = hide; L.takeBox = take;
  L.info = () => ({ open: H.open, mode: H.mode, err: H.err.length ? H.err[0].code + ' ' + H.err[0].text : '' });   // 「系統功能」卡片顯示用
  // 每一幀畫完 3D 之後畫螢幕：離太遠或從背面看就不顯示（CSS3D 不會被別的東西擋住）
  L.post = () => {
    if (H.open && L.active && !L.active() && !L.held) hide();         // 主模擬：離開人員視角就收起來（拿在手上的話繼續拿著）
    if (L.held && foot !== L.active()) { foot = !foot; L.tether(foot); if (foot && L.tooFar()) walkTo(); }   // 俯瞰 ⇄ 人員視角：站到地上時離操作箱太遠（電纜拉不到）就走到它前面
    if (!H.open) { if (scrObj.visible) { scrObj.visible = false; cssRender(); } return; }
    if (L.scrAt) place();
    const cam = L.camera.position, d = cam.distanceTo(scrPos), front = cam.x > scrPos.x + 0.05;
    scrObj.visible = !!L.held || d < (L.seeDist || 2.6) && front;
    $('lhFar').textContent = scrObj.visible ? (L.note ? L.note() : '') || (L.held ? (L.active() ? '手持中：W/A/S/D 走動、拖曳畫面轉頭；' : '手持中（俯瞰）：照常轉視角、縮放；') + '抓著外殼可以隨意移動，點一下舉近／放低' : '') : '離操作箱太遠，看不到螢幕：按「回到操作箱前」或在 3D 裡點操作箱';
    cssRender();
  };

  let lastHtml = '', rt = 0;
  function render(force) {
    if (!H.open) return;
    if (!force && H.clock - rt < 0.08) return; rt = H.clock;
    const html = page(); if (html !== lastHtml) { scr.innerHTML = html; lastHtml = html; }
    $('lhTitle').textContent = `${H.f}F 操作箱`;
    box.querySelectorAll('.ft[data-f]').forEach(b => b.classList.toggle('on', +b.dataset.f === H.f));
    $('lhEmo').classList.toggle('dn', H.emo[H.f]);
    $('lhEmoS').textContent = H.emo[H.f] ? '按下中' : '';
    $('lhEn').innerHTML = 'EN-SW<br>' + (H.en ? 'ON' : 'OFF'); $('lhEn').classList.toggle('on', H.en);
    $('lhMsg').textContent = H.clock - H.msgT < 8 ? H.msg : '';
    $('lhHelp').textContent = HELP[H.pg] || '';
  }

  // ---------- 每一幀（lifter3d.js 的 loop 呼叫） ----------
  L.hook = (r, dt, rt = dt) => {                                      // rt：實際經過的時間（主模擬有加速、暫停，按住幾秒、蜂鳴器要用實際時間）
    H.clock += rt; H.last = r.s; H.lastR = r;
    // 底下的「播放」按鈕也算 START：手動模式／異常中不能播
    if (L.play && (H.mode !== 'auto' || errOn() || H.ms)) {
      if (H.mode !== 'auto' || errOn()) { L.setPlay(false); msg(H.mode !== 'auto' ? 'MANUAL MODE 中不能自動運轉：先在操作箱面板切回 AUTO MODE' : '異常中不能運轉：先到 ERROR DISPLAY 排除'); if (!H.open) show(); }
      else if (!startAuto() && !H.open) show();
    }
    // 按住幾秒才算的按鈕
    const p = H.press;
    if (p && HOLD[p.k] && !p.fired && now() - p.t0 >= HOLD[p.k]) { p.fired = true; act(p.k); }
    tick(dt);
    stats(cur(), dt);
    if (errOn() && !H.buzStop && (H.open || !L.embed) && H.clock - beepT > 0.5) { beepT = H.clock; beep(); }
    banner.style.display = H.ms ? 'block' : 'none';
    banner.textContent = H.mode === 'manual' ? `MANUAL MODE${H.test ? '（TEST）' : ''}：自動流程暫停，Lifter 由操作箱面板操作` : '面板操作後的狀態：到 AUTO OPERATION 按 START 繼續';
    if (errOn()) { banner.style.display = 'block'; banner.textContent = `異常 ${H.err[0].code}：${H.err[0].text}（操作箱面板 ERROR DISPLAY）`; }
    if (L.embed && !H.open) banner.style.display = 'none';
    render(false);
    if (H.ms) { r.s = H.ms; return true; }
    return false;
  };
})();

;

// ===== tour.js =====
// tour.js — 自動導覽：一步一步示範每個功能。要按的地方會框起來、旁邊有說明，
//   「自動播放」時會有一個假滑鼠移過去按，新人自己打開就能看，不用有人在旁邊教。
//   每一章是一串步驟：{ t 標題, x 說明, el 要框起來的東西, pre 進入這步時先做的事, act 要示範按的動作, wait 等到條件成立才往下 }

// ---------- 小工具 ----------
const $t = s => document.querySelector(s);
const tourV = () => TOUR.ctx.v;
function followPick(filter, key = u => Math.hypot(u.group.position.x, u.group.position.z)) {
  const v = vehicles.filter(u => !u.fault && !u.manual && !u.offline && !u.maintReq && filter(u)).sort((a, b) => key(a) - key(b))[0]
    || vehicles.find(u => !u.fault && !u.manual);
  TOUR.ctx.v = v; setFollow(v); return v;
}
function closeCards() { if (openAlarm) closeAlarmCard(); if (maintCardOpen) closeMaintCard(); const c = $t('#alarmCard'); if (c) c.style.display = 'none'; }
const HMI_SEL = { manual: '[data-a="manual"]', clear: '.aclr', 'servo:walk': '[data-a="servo:walk:on"]', 'servo:hoist': '[data-a="servo:hoist:on"]',
  'jog:walk': '[data-hold="walk:1"]', claw: '[data-a="claw:open"]', 'home:hoist': '[data-a="home:hoist"]', 'home:shift': '[data-a="home:shift"]',
  confirm: '.rec [data-a="confirm"]', release: '.estop', auto: '[data-a="auto"]',
  cargo: '.rec [data-a^="cargo:"]', homeall: '[data-a="home:all"]', online: '[data-a="online"]', hand: '.rec [data-a="hand:need"]', foreign: '.rec [data-a="foreign"]', reboot: '.rec [data-a="reboot"]',
  'chk:wheel': '.rec [data-a="chk:wheel"]', 'chk:cover': '.rec [data-a="chk:cover"]', 'chk:bumper': '.rec [data-a="chk:bumper"]' };
const HMI_WHY = {
  manual: '異常排除一定先切「手動」：天車就不會被系統自動叫走，人員才能安全操作。', clear: '按畫面下方紅色的「警報清除」：清掉異常碼，天車同時切成手動，人員才能安全操作各軸（異常碼不清，伺服、各軸都不能動）。',
  'servo:walk': '馬達過載時走行伺服會跳脫（Off），清完警報要再把走行「伺服 On」。', 'servo:hoist': '吊帶異常時捲揚伺服跳脫了，要先把捲揚「伺服 On」，捲揚才能動。',
  'jog:walk': '讀不到條碼，天車不知道自己在哪。手動往前「寸動」一小段，讓讀碼器重新讀到條碼。', claw: '夾爪依賦歸方式切換：無貨賦歸切到「開極限」，有貨賦歸確認在「閉極限」（FOUP 夾牢）。選了「清貨放到機台上」的話，要人員自己操作：防墜收合 → 捲揚下降到放貨位置（FOUP 坐到 Port 上）→ 夾爪開極限，之後再捲揚回原點。',
  'home:hoist': '捲揚「原點」：把吊帶和夾爪收回車上。', 'home:shift': '側移「原點」：把滑台收回車子正中間。', confirm: '先確認前方軌道上沒有人員、工具或掉落物，再往下做。',
  release: '把緊急停止解除。',
  cargo: '選賦歸方式：先看紀錄——要上機的貨（放貨）就清貨放到機台上、無貨賦歸；要夾走的貨（取貨）就有貨賦歸，把貨帶走。這裡示範第一個選項。',
  homeall: '按「歸原點」：所有機構依序做一次原點校正，等「原點成功」。', online: '原點成功後「切上線」：天車恢復自動、重新接任務。',
  'chk:wheel': '到現場檢查走行輪：有沒有磨損、卡異物，軌道面有沒有油污或掉落物。', 'chk:cover': '確認天車外殼／維修蓋蓋好、鎖扣扣好。', 'chk:bumper': '檢查碰撞感測器（保險桿）有沒有被撞到，讓它復位；確認車和貨沒有受損。',
  foreign: '到 Port 旁檢查 FOUP 上方，拿掉手機、筆等異物。',
  hand: '手動切換到需要的手：轉彎切下手、直行切上手（前、後車都不在彎道內才能換）。', auto: '最後「切自動」：系統檢查步驟都完成、各軸都在原點，天車就恢復運行（取放貨會重新做一次）。',
};
// 夾爪那一步：清貨放到機台上時要依序 防墜收合 → 捲揚下降到放貨位置 → 夾爪開極限，示範時照排除步驟上的按鈕一個一個按
function tourClawAct() {
  const v = tourV(), a = vAlarm(v);
  if (a && v.carry && !a.portDrop && cargoMust(v, a)) {                    // 一定要清貨：選賦歸方式是可選的，導覽在這裡幫忙選清貨
    const q = transferPort(v);
    hmiAct(q && TRANSFERRING.includes(v.state) && !q.foup ? 'cargo:port' : 'cargo:cart');
  }
  if (!a || !a.portDrop || !v.carry) return hmiAct(v.carry ? 'claw:close' : 'claw:open');
  const tick = () => {
    const v = tourV(), a = v && vAlarm(v); if (!TOUR.on || !a || !a.portDrop || !v.carry) return;
    if (!(v.man && Object.keys(v.man).some(k => v.man[k]))) { const b = $t('.rec li.cur .cg button'); if (b) hmiAct(b.dataset.a); }
    setTimeout(tick, 500);
  };
  tick();
}
// 異常排除：依異常碼產生步驟（每一步都用操作介面上的按鈕）
function recoverySteps() {
  const a = vAlarm(tourV()); if (!a) return [];
  const out = [];
  for (const s of recList(a).filter(s => s === 'online' || !stepDone(tourV(), a, s))) {
    if (s === 'homeall' && bogieInCurve(tourV()).some(Boolean)) out.push({   // 停在彎道裡：先寸動移出彎道，才能歸原點、切上線
      t: '排除：走行寸動，把車移出彎道', x: '前車或後車在彎道內時不能歸原點、也不能切上線。按住「前進」寸動，直到前車、後車都顯示「直線」再放開。', el: '[data-hold="walk:1"]',
      act: { fn: () => { const v = tourV(); if (v.man) v.man.jog = 4; } },
      wait: () => { const v = tourV(), out = !bogieInCurve(v).some(Boolean); if (v.man) v.man.jog = out ? 0 : Math.max(v.man.jog || 0, 1); return out; } });
    if (s === 'homeall') out.push({ t: '排除：選有／無 FOUP', x: '按「歸原點」之前，要先在它左邊的下拉選單選「有 FOUP」或「無 FOUP」。要跟夾爪上實際一樣：有貨賦歸選有 FOUP，清完貨（無貨賦歸）選無 FOUP。選錯會被擋下來，不能歸原點。', el: '#hmiFoup',
      act: { fn: () => { const v = tourV(); v.homeFoup = v.carry ? 'yes' : 'no'; renderHmi(); } }, wait: () => { const v = tourV(); return v.homeFoup === (v.carry ? 'yes' : 'no'); } });
    out.push({ t: `排除：${STEP_TXT[s]}`, x: HMI_WHY[s], el: s === 'claw' ? '.rec li.cur button' : HMI_SEL[s],
      act: s === 'claw' ? { fn: tourClawAct } : true, wait: () => s === 'online' ? !vAlarm(tourV()) && !tourV().manual : stepDone(tourV(), a, s) && !(tourV().man && Object.keys(tourV().man).length) && !tourV().homing });
  }
  return out;
}

function hmiIntroSteps() { return [
  {t:'異常主畫面', x:'先確認車號、異常狀態及下方警報訊息。', pre:()=>{hmiUser=''; openHmi(tourV(),'main');}, el:'#hmi .big'},
  {t:'人員登入', x:'點右上角人員登入圖示。', el:'[data-a="login"]', act:true, wait:()=>hmiLoginOpen},
  {t:'輸入教學帳號密碼', x:'帳號 CIM，密碼 CIM。輸入後按登入，或使用示範。', el:'.hlogin', act:{fn:()=>{document.getElementById('hmiAccount').value='CIM'; document.getElementById('hmiPassword').value='CIM'; hmiLoginAction('login:submit');}}, manualAllowed:true, wait:()=>!!hmiUser},
  {t:'查看系統紀錄（選用）', x:'可點系統紀錄追查原始 Alarm 與後續 Warning，也可以直接下一步。', el:'[data-tab="records"]', demoOptional:true},
  {t:'警報紀錄', x:'若已開啟系統紀錄，可查看起始及結束時間。此步驟不是復歸互鎖。', el:()=>hmiTab==='records'?$t('.hrecords'):$t('[data-tab="records"]')},
  {t:'快速操作', x:'接續原本的異常排除流程。', el:'[data-tab="quick"]', act:true, wait:()=>hmiTab==='quick'}
]; }
// ---------- 章節 ----------
const CHAPTERS = [
  { name: '1. 認識畫面', steps: [
    { t: '歡迎', x: '這是一座晶圓廠的天車（OHT）搬運模擬：天花板上有四個區塊的單向軌道，天車在上面跑，把 FOUP 在機台的 Load Port 和天花板的儲格（STB）之間搬來搬去。<br>滑鼠左鍵拖曳可以旋轉、右鍵平移、滾輪縮放。', pre: () => { closeCards(); setFollow(null); resetView(); } },
    { t: '統計數字', x: '右邊最上面是最重要的四個數字：模擬時間、每小時搬運量、平均等車時間（FOUP 好了到天車來取要等多久）、目前有幾個異常。下面分成幾個分頁：總覽（更多數字、天車清單、紀錄）、設定、異常、系統功能、燈號／說明。', el: '.stats' },
    { t: '模擬速度', x: '模擬速度可以調快調慢。導覽時先設成 3 倍，看得比較清楚。', el: () => $t('#speed').closest('.row'), act: { fn: () => { const s = $t('#speed'); s.value = 3; s.dispatchEvent(new Event('input')); } } },
    { t: '透視', x: '勾「透視」可以看到車殼裡面：上面的走行輪組（在軌道裡面跑）、捲揚的捲筒。再按一次就關掉。', el: () => $t('#xray').closest('label'), act: true },
    { t: '天車清單', x: '下面是每台天車的狀態清單，點一台就會「跟隨」它，鏡頭會一直跟著那台車。我們挑一台正要去機台取貨的車。', el: () => $t('#vehList').closest('div'),
      pre: () => { if ($t('#xray').checked) $t('#xray').click(); },
      act: { fn: () => followPick(u => u.state === 'toPick' && u.job.from.owner.type === 'machine' && distToTarget(u) > 12, distToTarget) } },   // 挑快到的，不用等太久
    { t: '跟隨列', x: '跟隨時上方會出現這一列：目前狀態、切下線、送保養、操作介面、取消跟隨。', el: '#followBar' },
    { t: '等它開到機台…', x: '天車沿著單向軌道開到機台的 Load Port 上方。注意：進 Bay 前在分岔點、出 Bay 在匯流點，都會跟其他車協調誰先走。', el: '#followBar',
      wait: () => tourV() && ['e84', 'guardOpen', 'shiftOut', 'lower', 'grip'].includes(tourV().state) },
    { t: 'E84 交握', x: '停好以後，天車先跟機台做 <b>E84 交握</b>：天車送 VALID → 機台回 U_REQ（可以取）→ 天車 TR_REQ → 機台 READY。Port 的燈會青色快閃。確認好了才開始動作。', el: '#followBar',
      wait: () => tourV() && ['lower', 'grip', 'raise'].includes(tourV().state) },
    { t: '取貨動作', x: '空車時防墜板本來就是收合的 → 捲揚放下吊帶和夾爪 → 夾爪夾住 FOUP → 捲揚收回 → 防墜板伸出擋住（車子行駛中 FOUP 不會掉）。FOUP 不會旋轉，取放都保持同一個方向。', el: '#followBar',
      wait: () => tourV() && tourV().state === 'toDrop' },
    { t: '送去下一站', x: '取到貨了，現在開去下一站（另一台機台，或天花板的 STB 儲格暫放）。這一章結束，可以從選單選下一章。', el: '#followBar' },
  ] },
  { name: '2. 天車故障：用操作介面排除', steps: [
    { t: '天車故障停車', x: '我們跟隨一台正在開的天車，然後讓它發生「馬達過載（E-101）」。', pre: () => { closeCards(); closeHmi(); followPick(u => (u.state === 'toPick' || u.state === 'toDrop') && u.v > 0.5); },
      el: '#alarmList',
      act: { fn: () => { const v = tourV(); const a = raiseAlarm('vehicle', ALARM_INFO.vehicle.find(i => i.code === 'E-101'), v, `天車 ${v.id}（${v.seg.name}）`, { autoFail: true }); v.fault = a; TOUR.ctx.a = a; openAlarmCard(a); } } },
    { t: '先自動復歸', x: '天車發生異常後，會先自己「自動復歸」：重試幾秒，成功就自己繼續跑，不用人處理。這次我們讓它失敗，看看人工復歸怎麼做。', el: '#alarmCard',
      wait: () => TOUR.ctx.a && TOUR.ctx.a.autoRecFailed },
    { t: '自動復歸失敗', x: '自動復歸失敗，說明卡會顯示紅字。這時才需要人到現場處理。說明卡上有異常碼、發生了什麼、影響、處理步驟；後面的車會在它後面排隊。', el: '#alarmCard' },
    { t: '開操作介面', x: '到現場要用天車的操作介面處理。按「開操作介面（現場排除）」。', el: '#acHmi', act: true },
    { gen: hmiIntroSteps },
    { t: '快速操作畫面', x: '最上面大字是天車狀態（異常停止）。左邊是五個軸：走行、捲揚、側移、旋轉、夾爪，每一軸有伺服、位置、速度、異常碼。走行的異常碼紅色在閃，伺服也跳成 Off 了。', el: '.hquick .axt' },
    { t: '排除步驟', x: '右邊是這個異常碼的排除步驟，現在該做的那一步會亮黃色。照著做就好；按錯順序，下面的訊息列會提醒你。', el: '.rec' },
    { gen: recoverySteps },
    { t: '完成！', x: '天車恢復運行了。<br>你也可以自己試：在異常分頁勾「隨機自動發生」，等異常出現後開操作介面，故意按錯順序看看會出現什麼提示。', el: '#followBar', pre: () => setTimeout(closeHmi, 1500) },
  ] },
  { name: '3. 取放貨異常', steps: [
    { t: '取放貨異常', x: '這次讓「下一台開始夾取或放貨的天車」發生取放貨異常（夾爪、吊帶這類問題）。等一下就會有一台車停在半空中。', pre: () => { closeCards(); closeHmi(); setFollow(null); },
      el: '#alarmList', act: { fn: () => { pendingTransferFault = { autoFail: true }; log('下一台開始夾取／放貨的天車會發生取放貨異常'); } },
      wait: () => alarms.some(a => a.type === 'transfer' && a.autoRecFailed) },
    { t: '找到那台車', x: '異常發生了，而且自動復歸失敗。吊帶和夾爪停在下面，可能還夾著 FOUP。我們直接開它的操作介面。', pre: () => { const a = alarms.find(a => a.type === 'transfer' && a.autoRecFailed) || alarms.find(a => a.type === 'transfer'); if (!a) return; TOUR.ctx.v = a.target; setFollow(a.target); openHmi(a.target, 'main'); }, el: '#hmi .big' },
    { gen: hmiIntroSteps },
    { gen: recoverySteps },
    { t: '完成！', x: '吊帶收回、歸原點成功、切上線以後，天車會把這次取放貨從頭重新做一次（如果貨被清到推車或機台上，這筆搬運就取消，由系統重新安排）。<br>互鎖：有貨又不在放貨位置時按「夾爪開」會被擋下來，因為 FOUP 會掉下去。', el: '#followBar', pre: () => setTimeout(closeHmi, 1500) },
  ] },
  { name: '4. 優先級與路權', steps: [
    { t: 'Lot 的優先級', x: '每個 Lot 有優先級：一般、急件、特急。這個表格比較各級的平均等車時間；FOUP 色標橘色是急件、紅色是特急。', pre: () => { closeCards(); closeHmi(); setFollow(null); }, el: '.priBox' },
    { t: '插一筆特急', x: '按「插一筆特急」，把一個還沒派車的 Lot 改成特急。', el: '#btnHot', act: { fn: () => { TOUR.ctx.hot = insertHotLot(); } } },
    { t: '派車', x: '有空車時，系統會先派特急。等它被派到車…', el: '.priBox', wait: () => TOUR.ctx.hot && TOUR.ctx.hot.job && TOUR.ctx.hot.job.vehicle },
    { t: '跟隨特急的車', x: '天車名牌上會標「特急」。在匯流點，特急載貨的車路權最大，其他車要讓它先過；但等很久的一般車分數也會一直加，不會永遠插不進去。', pre: () => { const h = TOUR.ctx.hot; TOUR.ctx.v = h && h.job && h.job.vehicle; if (TOUR.ctx.v) setFollow(TOUR.ctx.v); }, el: '#followBar' },
    { t: '路權規則', x: '「說明」裡有完整的路權排序和規則。', el: '#btnPriInfo', act: true },
    { t: '空車休息、推車', x: '沒接到指令的空車會停在軌道上休息，後面有車要過才會被「推」著往前開。「路權與空車休息」說明卡的第二頁有完整說明。這章結束。', el: '#btnPriInfo', act: { fn: () => openInfoGroup('traffic', 'park') } },
  ] },
  { name: '5. 下線與保養（捲揚機）', steps: [
    { t: '挑一台空車', x: '跟隨一台沒有任務的空車。', pre: () => { closeCards(); closeHmi(); followPick(u => u.state === 'idle' && !u.job); }, el: '#followBar' },
    { t: '切下線', x: '按「切下線」：天車不再接新任務（手上有任務會先做完），LED 變暗白色。', el: '#btnOnline', act: true, wait: () => tourV().offline },
    { t: '下保養指令', x: '下線的車才能按「送保養」。它會排進維修區，去離它最近、空著的捲揚機。', el: '#btnVehPm', act: true, wait: () => tourV().state === 'toMaint' || MAINT_STATES.includes(tourV().state) },
    { t: '前往維修區…', x: '天車開到維修 Bay，停在捲揚機那一段活動軌道上。（這段先把模擬加速到 6 倍）', el: '#followBar', pre: () => { const s = $t('#speed'); s.value = 6; s.dispatchEvent(new Event('input')); }, wait: () => MAINT_STATES.includes(tourV().state) },
    { t: '捲揚機下降', x: '捲揚機用兩側的齒形皮帶，把<b>天車連同那一段軌道</b>一起慢慢放到地面（頂上黃燈閃）。這時那段軌道是斷的，所以一台捲揚機一次只能修一台。', el: '#followBar', wait: () => tourV().state === 'repair' },
    { t: '地面維修', x: '天車降到地面，人員站在地上就能檢修（頭上的牌子在倒數）。修好以後捲揚機會升回去，把軌道接回去。', el: () => $t('#maintInfo').closest('.maintBox'), wait: () => tourV().state === 'idle' && !tourV().lift },
    { t: '切上線', x: '保養完回到軌道，但還是「下線」狀態，要人員確認沒問題再「切上線」，才會開始接任務。', el: '#btnOnline', act: true, pre: () => { const s = $t('#speed'); s.value = 3; s.dispatchEvent(new Event('input')); }, wait: () => !tourV().offline },
    { t: '完成！', x: '這台車回到線上接任務了。這章結束。', el: '#followBar' },
  ] },
  { name: '6. 無線 AP 與漫遊', steps: [
    { t: '顯示無線網路', x: '勾「顯示無線網路」：地上的圓圈是天花板每台 AP 的訊號範圍，每台天車拉一條線到它連著的 AP（線的顏色＝哪一台 AP）。', pre: () => { closeCards(); closeHmi(); setFollow(null); resetView(); }, el: () => $t('#showComm').closest('label'), act: { fn: () => { if (!$t('#showComm').checked) $t('#showComm').click(); } } },
    { t: '漫遊（換 AP）', x: '天車不是互相組 Mesh，而是連附近的固定 AP。開遠了、旁邊有更近的 AP，就切過去（漫遊），只要零點幾秒。面板上有累計的漫遊次數。這章結束，全部導覽也都看完了！', el: '.commBox' },
  ] },
];

// ---------- 導覽引擎 ----------
const TOUR = { on: false, ch: null, steps: [], i: -1, auto: false, actDone: true, acting: false, readyAt: 0, enterAt: 0, ctx: {}, saved: null };
const tourUI = (() => {
  const hl = document.createElement('div'); hl.id = 'tourHl'; document.body.appendChild(hl);
  const bub = document.createElement('div'); bub.id = 'tourBub'; document.body.appendChild(bub);
  const cur = document.createElement('div'); cur.id = 'tourCur';
  cur.innerHTML = '<svg viewBox="0 0 24 24" width="28" height="28"><path d="M3 2 L3 20 L8 15 L11.5 22 L14.5 20.6 L11 13.8 L18 13.8 Z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  document.body.appendChild(cur);
  const btn = document.createElement('button'); btn.id = 'tourBtn'; btn.textContent = '🎓 導覽'; document.body.appendChild(btn);
  const menu = document.createElement('div'); menu.id = 'tourMenu'; document.body.appendChild(menu);
  btn.onclick = () => { menu.style.display = menu.style.display === 'block' ? 'none' : 'block'; renderMenu(); };
  return { hl, bub, cur, btn, menu };
})();
function renderMenu() {
  tourUI.menu.innerHTML = `<div class="tm-h">🎓 自動導覽：選一章開始</div>${CHAPTERS.map((c, i) => `<button data-ch="${i}">${c.name}</button>`).join('')}
    <label><input type="checkbox" id="tourAutoChk" ${TOUR.auto ? 'checked' : ''}> 自動播放（假滑鼠自己按）</label>`;
  tourUI.menu.querySelectorAll('[data-ch]').forEach(b => b.onclick = () => { TOUR.auto = $t('#tourAutoChk').checked; tourUI.menu.style.display = 'none'; tourStart(+b.dataset.ch); });
}
function tourStart(ci) {
  if (!TOUR.on) TOUR.saved = { autoAlarm, speed };
  autoAlarm = false; const aa = $t('#autoAlarm'); if (aa) aa.checked = false;
  if (paused) $t('#btnPause').click();
  const s = $t('#speed'); s.value = 3; s.dispatchEvent(new Event('input'));
  TOUR.on = true; TOUR.ch = ci; TOUR.steps = CHAPTERS[ci].steps.slice(); TOUR.i = -1; TOUR.ctx = {};
  tourNext();
}
function tourEnd() {
  TOUR.on = false; tourUI.hl.style.display = tourUI.bub.style.display = tourUI.cur.style.display = 'none';
  if (TOUR.saved) { const s = $t('#speed'); s.value = TOUR.saved.speed; s.dispatchEvent(new Event('input')); }
}
function tourNext() {
  TOUR.i++;
  while (TOUR.i < TOUR.steps.length && TOUR.steps[TOUR.i].gen) {           // 動態步驟（異常排除依異常碼產生）
    const g = TOUR.steps[TOUR.i].gen(); TOUR.steps.splice(TOUR.i, 1, ...g);
  }
  if (TOUR.i >= TOUR.steps.length) { tourChapterDone(); return; }
  const st = TOUR.steps[TOUR.i];
  try { st.pre && st.pre(TOUR.ctx); } catch (e) { console.warn(e); }
  TOUR.actDone = !st.act; TOUR.acting = false; TOUR.enterAt = performance.now(); TOUR.readyAt = 0;
  setTimeout(() => {
    const el = tourEl(st); if (!el) return;
    const tab = el.closest('[data-ptab]'); if (tab) showPanelTab(tab.dataset.ptab);   // 要按的東西在別的分頁：先切過去
    if (el.closest('#panel')) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, 50);
  renderBubble();
}
function tourChapterDone() {
  const nx = TOUR.ch + 1 < CHAPTERS.length ? TOUR.ch + 1 : null;
  tourUI.hl.style.display = 'none'; tourUI.cur.style.display = 'none';
  const b = tourUI.bub; b.style.display = 'block'; b.style.left = '50%'; b.style.top = '18%'; b.style.transform = 'translateX(-50%)';
  b.innerHTML = `<div class="tb-h">✔ ${CHAPTERS[TOUR.ch].name} 完成</div><div class="tb-x">${nx !== null ? `下一章：${CHAPTERS[nx].name}` : '全部章節都看完了！之後可以自己動手操作看看。'}</div>
    <div class="tb-b">${nx !== null ? `<button id="tbNextCh" class="pri">繼續下一章</button>` : ''}<button id="tbMenu">章節選單</button><button id="tbEnd">結束導覽</button></div>`;
  if (nx !== null) $t('#tbNextCh').onclick = () => tourStart(nx);
  $t('#tbMenu').onclick = () => { tourEnd(); tourUI.menu.style.display = 'block'; renderMenu(); };
  $t('#tbEnd').onclick = tourEnd;
  if (TOUR.auto && nx !== null) TOUR.autoNextCh = setTimeout(() => { if (TOUR.on && TOUR.i >= TOUR.steps.length) tourStart(nx); }, 5000);
}
function tourEl(st) { if (!st || !st.el) return null; try { return typeof st.el === 'function' ? st.el() : $t(st.el); } catch (e) { return null; } }
const tourCanNext = st => (TOUR.actDone || (st.manualAllowed && hmiUser)) && (!st.wait || st.wait(TOUR.ctx));
function renderBubble() {
  const st = TOUR.steps[TOUR.i]; if (!st) return;
  const b = tourUI.bub; b.style.display = 'block'; b.style.transform = 'none';
  const n = TOUR.steps.filter(s => !s.gen).length;
  b.innerHTML = `<div class="tb-h"><span>${CHAPTERS[TOUR.ch].name}</span><span class="tb-n">${TOUR.i + 1}／${n}</span></div>
    <div class="tb-t">${st.t}</div><div class="tb-x">${st.x || ''}</div><div class="tb-w" id="tbWait"></div>
    <div class="tb-b">${st.act ? '<button id="tbDo">👆 示範這一步</button>' : ''}<button id="tbNext" class="pri">下一步 ▶</button>
    <label><input type="checkbox" id="tbAuto" ${TOUR.auto ? 'checked' : ''}>自動播放</label><button id="tbEnd">結束</button></div>`;
  if (st.act) $t('#tbDo').onclick = () => tourDoAct();
  $t('#tbNext').onclick = () => { if (tourCanNext(st)) tourNext(); };
  $t('#tbAuto').onchange = e => { TOUR.auto = e.target.checked; };
  $t('#tbEnd').onclick = tourEnd;
}
// 示範按：假滑鼠移過去 → 點一下 → 真的執行
function tourDoAct() {
  const st = TOUR.steps[TOUR.i]; if (!st || !st.act || TOUR.actDone || TOUR.acting) return;
  TOUR.acting = true;
  const el = tourEl(st), c = tourUI.cur;
  const r = el ? el.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
  c.style.display = 'block';
  requestAnimationFrame(() => { c.style.left = (r.left + r.width / 2) + 'px'; c.style.top = (r.top + r.height / 2) + 'px'; });
  setTimeout(() => {
    c.classList.add('click'); setTimeout(() => c.classList.remove('click'), 350);
    const cur = TOUR.steps[TOUR.i]; if (cur !== st) return;
    { const e3 = tourEl(st), tab = e3 && e3.closest('[data-ptab]'); if (tab) showPanelTab(tab.dataset.ptab); }
    try { if (st.act.fn) st.act.fn(TOUR.ctx); else { const e2 = tourEl(st); if (e2) e2.click(); } } catch (e) { console.warn(e); }
    TOUR.actDone = true; TOUR.acting = false;
  }, 900);
}
// 使用者自己按到被框起來的按鈕，也算完成這一步（有自訂動作的步驟改成執行導覽的版本）
document.addEventListener('click', e => {
  if (!TOUR.on) return; const st = TOUR.steps[TOUR.i]; if (!st || !st.act || TOUR.actDone) return;
  const el = tourEl(st); if (!el || !el.contains(e.target)) return;
  if (st.manualAllowed) return;
  if (st.act.fn) { e.preventDefault(); e.stopPropagation(); st.act.fn(TOUR.ctx); }
  TOUR.actDone = true;
}, true);
// 每幀：框框和說明跟著目標走；自動播放時到時間就自己按、自己下一步
function tourFrame() {
  requestAnimationFrame(tourFrame);
  if (!TOUR.on || TOUR.i < 0 || TOUR.i >= TOUR.steps.length) return;
  const st = TOUR.steps[TOUR.i], el = tourEl(st), hl = tourUI.hl, b = tourUI.bub;
  if (el && el.getClientRects().length) {
    const r = el.getBoundingClientRect();
    Object.assign(hl.style, { display: 'block', left: (r.left - 6) + 'px', top: (r.top - 6) + 'px', width: (r.width + 12) + 'px', height: (r.height + 12) + 'px' });
    const bw = b.offsetWidth, bh = b.offsetHeight;
    let x = r.left - bw - 18, y = r.top + r.height / 2 - bh / 2;
    if (x < 10) x = r.right + 18;
    if (x + bw > innerWidth - 10) { x = Math.min(Math.max(10, r.left), innerWidth - bw - 10); y = r.bottom + 14; if (y + bh > innerHeight - 10) y = r.top - bh - 14; }
    b.style.left = x + 'px'; b.style.top = Math.max(10, Math.min(innerHeight - bh - 10, y)) + 'px';
  } else { hl.style.display = 'none'; b.style.left = '50%'; b.style.top = '14%'; b.style.transform = 'translateX(-50%)'; }
  const ok = tourCanNext(st), w = $t('#tbWait'), nb = $t('#tbNext');
  if (nb) nb.disabled = !ok;
  if (w) w.textContent = !TOUR.actDone ? (TOUR.auto ? '' : '👉 自己按框起來的地方，或按「示範這一步」') : ok ? '' : '⏳ 等待中…（模擬進行中，稍等一下）';
  if (TOUR.auto) {
    if (st.demoOptional && hmiTab !== 'records') { $t('[data-tab=records]')?.click(); }
    const now = performance.now();
    if (!TOUR.actDone && !TOUR.acting && now - TOUR.enterAt > 1500 + (st.x || '').length * 25) tourDoAct();
    if (ok) { if (!TOUR.readyAt) TOUR.readyAt = now; if (now - TOUR.readyAt > (st.act ? 1500 : 2200 + (st.x || '').length * 35)) tourNext(); }
  }
}
tourFrame();

;

// ===== bench.js =====
// bench.js — 比較實驗：把「通訊方式 × 派車方式」四種組合，用同一組亂數（種子）、同一個情境各跑一次，最後出一張比較表
//
//   做法：每種組合開一個看不到的小視窗（iframe，網址加 ?bench=1&...），裡面不畫 3D、全速快轉，
//   跑完把結果傳回來。一次跑一種（瀏覽器同一個分頁只能用一顆 CPU），跑的時候主畫面會先暫停。
//   前 15 分鐘（模擬時間）是暖機，不算進結果。

const BENCH_WARMUP = 900;
const BENCH_SCENARIOS = {
  normal: { name: '正常運作', desc: '目前的設定（56 台車、加工時間 1500 秒）' },
  fewer: { name: '天車較少', desc: '只有 36 台車：車不夠用，派車方式的差別會比較明顯' },
  peak: { name: '任務尖峰', desc: '加工時間縮短成 600 秒：搬運需求大增' },
  jam: { name: '天車故障擋路', desc: '每 20 分鐘有一台在主幹線上行駛的車故障（自動復歸失敗），擋路 10 分鐘，後面塞車' },
};
const BENCH_COMBOS = [['ap', 'central', '固定 AP＋中央派車'], ['ap', 'auto', '固定 AP＋自主接任務'], ['mesh', 'central', 'Mesh＋中央派車'], ['mesh', 'auto', 'Mesh＋自主接任務']];

// ================== 背景執行的那一邊（iframe 裡）==================
let benchWaits = null, benchLost = 0;
function benchRun() {
  const P = BENCH, post = m => parent.postMessage(Object.assign({ benchId: P.id }, m), '*');
  // 情境設定
  if (P.scen === 'fewer') for (let i = 0; i < 20; i++) document.getElementById('btnRemove').click();
  if (P.scen === 'peak') procTime = 600;
  setCommMode(P.comm); DISPATCH_MODE = P.disp;
  autoAlarm = P.alarms; autoAlarmT = 60;
  const END = BENCH_WARMUP + P.hours * 3600, dt = 0.04;
  let dispT = 0, measuring = false, c0 = 0, w0 = null, cyc0 = null;
  const M = { lostSec: 0, faultSec: 0, alarms: {}, maxWait: 0, stuckSec: 0 };
  const alarmSeen = new Set();
  function step() {
    simTime += dt; stepPorts(dt); ntbTick(dt); lifterTick(dt); stepVehicles(dt); commTick(dt); hmiTick(dt); alarmTick(dt);
    dispT += dt; if (dispT >= 0.5) { dispT = 0; dispatch(); }
    // 情境事件
    if (P.scen === 'jam' && simTime % 1200 < dt && simTime > 1) {
      const v = vehicles.filter(u => !u.fault && u.seg.kind === 'main' && u.v > 1).sort((a, b) => rndA() - 0.5)[0];
      if (v) { const a = raiseAlarm('vehicle', ALARM_INFO.vehicle[0], v, `天車 ${v.id}（${v.seg.name}）`, { autoFail: true }); v.fault = a; a.autoClearAt = simTime + 600; }
    }
    if (!measuring && simTime >= BENCH_WARMUP) {
      measuring = true; c0 = completed; M.full0 = apFullCount; w0 = waitByPri.map(x => [...x]); cyc0 = cycleByPri.map(x => [...x]); benchWaits = []; benchLost = 0;
    }
    if (measuring) {
      for (const v of vehicles) { if (v.noComm) M.lostSec += dt; if (v.fault) M.faultSec += dt; }
      for (const a of alarms) if (!alarmSeen.has(a)) { alarmSeen.add(a); M.alarms[a.type] = (M.alarms[a.type] || 0) + 1; }
    }
  }
  function chunk() {
    const t0 = performance.now();
    while (simTime < END && performance.now() - t0 < 40) for (let i = 0; i < 200 && simTime < END; i++) step();
    if (simTime < END) { post({ progress: simTime / END }); setTimeout(chunk, 0); return; }
    // 結果
    const hrs = P.hours, sum = (A, B) => A.reduce((s, x, i) => s + x[0] - B[i][0], 0), cnt = (A, B) => A.reduce((s, x, i) => s + x[1] - B[i][1], 0);
    const pri = [0, 1, 2].map(i => { const n = waitByPri[i][1] - w0[i][1]; return n ? (waitByPri[i][0] - w0[i][0]) / n : null; });
    const ws = benchWaits.slice().sort((a, b) => a - b);
    post({ done: true, result: {
      tph: (completed - c0) / hrs, wait: sum(waitByPri, w0) / Math.max(1, cnt(waitByPri, w0)), waitPri: pri,
      p95: ws.length ? ws[Math.floor(ws.length * 0.95)] : 0, maxWait: ws.length ? ws[ws.length - 1] : 0,
      cycle: sum(cycleByPri, cyc0) / Math.max(1, cnt(cycleByPri, cyc0)), backlog: jobs.filter(j => !j.vehicle).length,
      lostEvents: benchLost, lostMin: M.lostSec / 60, faultMin: M.faultSec / 60, alarms: M.alarms,
      vehicles: vehicles.length, fullLost: apFullCount - M.full0,
    } });
  }
  post({ progress: 0 }); setTimeout(chunk, 0);
}

// ================== 主畫面那一邊：設定、依序執行、比較表 ==================
let benchState = null;
function benchStart() {
  if (benchState) return;
  const $b = id => document.getElementById(id);
  const opt = { scen: $b('bScen').value, hours: +$b('bHours').value, seed: +$b('bSeed').value || 1, alarms: $b('bAlarms').checked };
  const combos = BENCH_COMBOS.filter((c, i) => $b('bCombo' + i).checked);
  if (!combos.length) return;
  const wasPaused = paused; if (!paused) $b('btnPause').click();                 // 主畫面先暫停，讓比較跑快一點
  benchState = { opt, combos, i: 0, results: [], wasPaused, t0: performance.now() };
  $b('bStart').disabled = true; benchNext();
}
function benchNext() {
  const S = benchState, $b = id => document.getElementById(id);
  if (S.i >= S.combos.length) return benchFinish();
  const [comm, disp] = S.combos[S.i], id = 'b' + Date.now();
  S.cur = id;
  const q = new URLSearchParams({ bench: 1, id, seed: S.opt.seed, comm, disp, hours: S.opt.hours, scen: S.opt.scen, alarms: S.opt.alarms ? 1 : 0 });
  if (URLP.has('dev')) q.set('dev', '1');                                       // 主畫面讀原始檔時，背景也讀原始檔（不然會跑到舊的合併檔）
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;width:2px;height:2px;left:0;bottom:0;border:0;opacity:0.01;pointer-events:none';   // 留在畫面內（太遠或隱藏的話，有些瀏覽器會把它的計時器放慢）
  f.src = location.href.split('?')[0].split('#')[0] + '?' + q; document.body.appendChild(f); S.frame = f;
  benchProgress(0);
}
function benchProgress(p) {
  const S = benchState; if (!S) return;
  const el = document.getElementById('bProg'), n = S.combos.length;
  const total = (S.i + p) / n, sec = (performance.now() - S.t0) / 1000, eta = total > 0.02 ? sec / total - sec : null;
  el.innerHTML = `<div class="bbar"><i style="width:${(total * 100).toFixed(1)}%"></i></div>正在跑：${S.combos[S.i][2]}（${S.i + 1}／${n}）· ${Math.round(p * 100)}%` + (eta ? ` · 約再 ${Math.ceil(eta / 60)} 分鐘` : '');
}
window.addEventListener('message', e => {
  const S = benchState, m = e.data; if (!S || !m || m.benchId !== S.cur) return;
  if (m.progress !== undefined) benchProgress(m.progress);
  if (m.done) {
    S.results.push({ name: S.combos[S.i][2], r: m.result }); S.frame.remove(); S.i++;
    benchNext();
  }
});
function benchCancel() {
  const S = benchState; if (!S) return;
  if (S.frame) S.frame.remove();
  document.getElementById('bProg').textContent = '已取消';
  document.getElementById('bStart').disabled = false;
  if (!S.wasPaused && paused) document.getElementById('btnPause').click();
  benchState = null;
}
function benchFinish() {
  const S = benchState; benchState = null;
  document.getElementById('bStart').disabled = false;
  document.getElementById('bProg').textContent = `完成（花了 ${Math.round((performance.now() - S.t0) / 1000)} 秒）`;
  if (!S.wasPaused && paused) document.getElementById('btnPause').click();
  benchLast = S; benchShow(S);
}
let benchLast = null;
function benchShow(S) {
  const R = S.results, f0 = x => x == null ? '–' : Math.round(x), f1 = x => x == null ? '–' : x.toFixed(1);
  // 每一列：[名稱, 取值, 格式, 越大越好?]
  const rows = [
    ['每小時搬運量', r => r.tph, f0, true], ['平均等車（秒）', r => r.wait, f0, false], ['95% 的任務等車在幾秒內', r => r.p95, f0, false],
    ['最久等車（秒）', r => r.maxWait, f0, false], ['一般 Lot 等車', r => r.waitPri[0], f0, false], ['急件等車', r => r.waitPri[1], f0, false],
    ['特急等車', r => r.waitPri[2], f0, false], ['平均搬運週期（秒）', r => r.cycle, f0, false], ['結束時還沒派車的任務', r => r.backlog, f0, false],
    ['通訊中斷（次）', r => r.lostEvents, f0, false], ['其中因容量滿了（次）', r => r.fullLost, f0, false], ['通訊中斷（車·分鐘）', r => r.lostMin, f1, false], ['異常停車（車·分鐘）', r => r.faultMin, f1, false],
    ['異常發生（件）', r => Object.values(r.alarms).reduce((a, b) => a + b, 0), f0, false],
  ];
  const sc = BENCH_SCENARIOS[S.opt.scen];
  let h = `<div class="hd"><span>📊 比較結果：${sc.name}</span><button id="acClose">✕</button></div>
    <div class="mut">${sc.desc} · 每種組合跑 ${S.opt.hours} 小時（不含 15 分鐘暖機）· 種子 ${S.opt.seed}${S.opt.alarms ? ' · 有隨機異常' : ''}</div>
    <div style="overflow:auto"><table class="btab"><tr><th></th>${R.map(x => `<th>${x.name}</th>`).join('')}</tr>`;
  for (const [label, get, fmt, big] of rows) {
    const vals = R.map(x => get(x.r)), ok = vals.filter(v => v != null);
    const best = ok.length ? (big ? Math.max(...ok) : Math.min(...ok)) : null, worst = ok.length ? (big ? Math.min(...ok) : Math.max(...ok)) : null;
    h += `<tr><td>${label}</td>${vals.map(v => `<td class="${v != null && ok.length > 1 && best !== worst ? (v === best ? 'best' : v === worst ? 'worst' : '') : ''}">${fmt(v)}</td>`).join('')}</tr>`;
  }
  h += `</table></div><p class="mut">綠色＝這一列最好、紅色＝最差。同一個種子、同一個情境，任務和異常盡量相同，但車子的動作不同後，後面發生的事還是會慢慢不一樣，所以差幾 % 以內可以當作差不多。
    想確認結果穩不穩定，可以換幾個種子再跑。</p>
    <div class="btns"><button id="bCsv">複製成表格（可貼到 Excel）</button></div>`;
  const c = document.getElementById('alarmCard'); if (openAlarm) closeAlarmCard(); maintCardOpen = false;
  c.innerHTML = h; c.style.display = 'block'; c.classList.add('wide');
  document.getElementById('acClose').onclick = () => { c.style.display = 'none'; c.classList.remove('wide'); };
  document.getElementById('bCsv').onclick = () => {
    const lines = [['項目', ...R.map(x => x.name)].join('\t'), ...rows.map(([label, get, fmt]) => [label, ...R.map(x => fmt(get(x.r)))].join('\t'))];
    navigator.clipboard && navigator.clipboard.writeText(lines.join('\n')).then(() => { document.getElementById('bCsv').textContent = '已複製 ✔'; });
  };
}
if (!BENCH) {
  const $b = id => document.getElementById(id);
  $b('bStart').onclick = benchStart;
  $b('bCancel').onclick = benchCancel;
  $b('bShow').onclick = () => benchLast && benchShow(benchLast);
  $b('bSeed').value = Math.floor(Math.random() * 9000) + 1000;
  $b('bScen').onchange = () => { $b('bScenDesc').textContent = BENCH_SCENARIOS[$b('bScen').value].desc; };
  $b('bScen').onchange();
}

;

// ===== handdemo.js =====
// handdemo.js — 看軌道教學：軌道構造（抬頭看）、山形機構上手／下手、分岔怎麼判斷、換手時機、合流三角凸塊、換錯會怎樣、練習題
// 獨立的 2D 教學視窗（不影響模擬）。畫面用 SVG，每一步有自己的動畫（t：0→1）。
const HD_COL = { rail: '#d4a017', roller: '#fb923c', up: '#2dd4bf', down: '#fb7185', mid: '#facc15', track: '#475569', body: '#cbd5e1',
  path: '#a78bfa', zone: 'rgba(250,204,21,.16)', zoneLine: '#facc15', stop: '#ef4444', wedge: '#94a3b8', txt: '#e2e8f0', mut: '#94a3b8' };
let HD = null;   // { ch, step, t, playing, last, raf, quiz }

// ---------- 幾何小工具 ----------
function hdBez(p0, p1, p2, p3, n = 36) {
  const o = [];
  for (let i = 0; i <= n; i++) { const t = i / n, u = 1 - t;
    o.push([u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0], u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1]]); }
  return o;
}
function hdPoly(pts) { const L = [0]; for (let i = 1; i < pts.length; i++) L.push(L[i-1] + Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1])); return { pts, L, len: L[L.length-1] }; }
function hdAt(P, s) {
  s = Math.max(0, Math.min(P.len, s)); let i = 1; while (i < P.L.length - 1 && P.L[i] < s) i++;
  const a = P.pts[i-1], b = P.pts[i], k = (s - P.L[i-1]) / ((P.L[i] - P.L[i-1]) || 1);
  return { x: a[0] + (b[0]-a[0]) * k, y: a[1] + (b[1]-a[1]) * k, ang: Math.atan2(b[1]-a[1], b[0]-a[0]) };
}
function hdSAtX(P, x) { for (let s = 0; s <= P.len; s += 1) if (hdAt(P, s).x >= x) return s; return P.len; }
function hdOffset(pts, d) {   // 沿法線平移（彎軌偏支線側）
  return pts.map((p, i) => { const a = pts[Math.max(0, i-1)], b = pts[Math.min(pts.length-1, i+1)], l = Math.hypot(b[0]-a[0], b[1]-a[1]) || 1;
    return [p[0] - (b[1]-a[1]) / l * d, p[1] + (b[0]-a[0]) / l * d]; });
}
const hdD = pts => 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
const hdE = (t) => t < 0 ? 0 : t > 1 ? 1 : t < .5 ? 2*t*t : 1 - Math.pow(-2*t + 2, 2) / 2;
const hdSeg = (t, a, b) => hdE((t - a) / (b - a));
const hdLerp = (a, b, k) => a + (b - a) * k;
const hdHandTxt = h => h < 0.15 ? '上手' : h > 0.85 ? '下手' : '換手中';
const hdHandCol = h => h < 0.15 ? HD_COL.up : h > 0.85 ? HD_COL.down : HD_COL.mid;

// ---------- 場景：分岔（俯視） ----------
const HD_Y0 = 150, HD_GS = 268, HD_DIV = 330, HD_LAST = 256;
function hdDivGeo(f) {
  const Y = HD_Y0 - f * 55;
  const br = hdBez([HD_DIV, Y], [420, Y], [468, Y + f*36], [496, Y + f*150]);
  const straight = hdPoly([[-90, Y], [760, Y]]);
  const turn = hdPoly([[-90, Y], [HD_DIV, Y], ...br.slice(1), [506, Y + f*240]]);
  const guide = [[HD_GS, Y + f*9], [HD_DIV, Y + f*9], ...hdOffset(br, f*9).slice(1)];
  return { f, Y, br, straight, turn, guide };
}
// ---------- 場景：合流（俯視） ----------
const HD_MERGE = 410;
function hdMerGeo(f) {
  const Y = HD_Y0 - f * 60;
  const br = hdBez([120, Y + f*150], [175, Y + f*70], [300, Y], [HD_MERGE, Y]);
  const route = hdPoly([[95, Y + f*230], ...br, [760, Y]]);
  const main = hdPoly([[-90, Y], [760, Y]]);
  const k = Math.round(br.length * 0.5), guide = [...hdOffset(br.slice(k), f*9), [460, Y + f*9]];
  const sW = 92;   // 三角凸塊在 route 上的位置
  return { f, Y, br, route, main, guide, sW };
}

// 畫一台俯視的天車：前輪組在 s，後輪組在 s-44；h=0 上手（兩導輪併在中間）、1 下手（分到兩邊）
function hdVeh(P, s, hf, hr, opt = {}) {
  // 俯視（照現場人員畫的示意圖）：車身兩側是走行輪；每組走行部有 2×2 顆換手輪，
  // 上手時集中在中間（彎軌內側）、下手時分到車身兩邊（支線側那排在彎軌外側）。彎軌掛在車頂上方，車身畫半透明看得到。
  const F = hdAt(P, s), R = hdAt(P, s - 44);
  let o = `<line x1="${R.x}" y1="${R.y}" x2="${F.x}" y2="${F.y}" stroke="#4472c4" stroke-width="22" stroke-linecap="butt" opacity=".55"/>`;
  const ext = 7, ux = (F.x - R.x) / 44, uy = (F.y - R.y) / 44;
  o += `<line x1="${R.x - ux*ext}" y1="${R.y - uy*ext}" x2="${F.x + ux*ext}" y2="${F.y + uy*ext}" stroke="#4472c4" stroke-width="22" opacity=".55"/>`;
  for (const [B, h, nm] of [[F, hf, '前'], [R, hr, '後']]) {
    const tx = Math.cos(B.ang), ty = Math.sin(B.ang), nx = -ty, ny = tx, c = hdHandCol(h), deg = B.ang * 180 / Math.PI;
    for (const sg of [-1, 1]) o += `<rect x="${(B.x + nx*16.5*sg - 5).toFixed(1)}" y="${(B.y + ny*16.5*sg - 1.8).toFixed(1)}" width="10" height="3.6" rx="1" fill="#f8fafc" stroke="#0b1220" stroke-width=".8" transform="rotate(${deg.toFixed(1)} ${(B.x + nx*16.5*sg).toFixed(1)} ${(B.y + ny*16.5*sg).toFixed(1)})"/>`;
    const d = hdLerp(3, 13, h);
    for (const sg of [-1, 1]) for (const a of [-3, 3]) o += `<circle cx="${(B.x + nx*d*sg + tx*a).toFixed(1)}" cy="${(B.y + ny*d*sg + ty*a).toFixed(1)}" r="2.7" fill="#f8fafc" stroke="${c}" stroke-width="1.2"/>`;
    o += `<text x="${(B.x - nx*27).toFixed(1)}" y="${(B.y - ny*27 + 4).toFixed(1)}" fill="${c}" font-size="11" font-weight="700" text-anchor="middle">${nm}</text>`;
  }
  if (opt.alarm) o += `<g><rect x="${F.x - 56}" y="${F.y + 20}" width="112" height="22" rx="4" fill="${HD_COL.stop}"/><text x="${F.x}" y="${F.y + 35}" fill="#fff" font-size="12" text-anchor="middle" font-weight="700">${opt.alarm}</text></g>`;
  if (opt.noSwitch) { const f = opt.f || 1, yy = R.y + f * 34 - 10; o += `<g><rect x="${R.x - 120}" y="${yy}" width="80" height="20" rx="4" fill="${HD_COL.stop}"/><text x="${R.x - 80}" y="${yy + 14}" fill="#fff" font-size="11.5" text-anchor="middle">不能換手 ✕</text></g>`; }
  return o;
}
function hdLbl(x, y, t, c = HD_COL.mut, a = 'start', sz = 12) { return `<text x="${x}" y="${y}" fill="${c}" font-size="${sz}" text-anchor="${a}">${t}</text>`; }

function hdDrawDiv(st) {
  const G = hdDivGeo(st.f || 1), f = G.f, Y = G.Y;
  let o = '';
  if (st.zone) o += `<rect x="108" y="${Y - 34}" width="${HD_LAST - 108}" height="68" rx="6" fill="${HD_COL.zone}" stroke="${HD_COL.zoneLine}" stroke-dasharray="5 4"/>`
    + `<line x1="${HD_LAST}" y1="${Y - 44}" x2="${HD_LAST}" y2="${Y + 44}" stroke="${HD_COL.stop}" stroke-width="2"/>`
    + hdLbl(182, Y - (f > 0 ? 42 : -54), '換手區', HD_COL.zoneLine, 'middle', 13) + hdLbl(HD_LAST, Y - (f > 0 ? 52 : -64), '最後換手點', HD_COL.stop, 'middle');
  o += `<path d="${hdD([[-10, Y], [660, Y]])}" stroke="${HD_COL.track}" stroke-width="32" fill="none"/>`;
  o += `<path d="${hdD(G.br)}" stroke="${HD_COL.track}" stroke-width="32" fill="none"/>`;
  o += `<path d="${hdD(G.guide)}" stroke="${HD_COL.rail}" stroke-width="${st.hiGuide ? 5 : 3.5}" fill="none" stroke-linecap="round"/>`;
  if (st.hiGuide) o += `<circle cx="${HD_GS}" cy="${Y + f*9}" r="7" fill="none" stroke="${HD_COL.rail}" stroke-width="2"/>`
    + hdLbl(HD_GS - 6, Y + f*(f > 0 ? 70 : 62), '彎軌起點（分岔點前一小段）', HD_COL.rail, 'end')
    + hdLbl(420, Y + f*(f > 0 ? 120 : 112), '彎軌：偏支線那一側', HD_COL.rail, 'end');
  o += `<circle cx="${HD_DIV}" cy="${Y}" r="4" fill="#fff"/>` + hdLbl(HD_DIV - 8, Y - f*24 + (f > 0 ? 0 : 8), '分岔點', '#fff', 'end');
  o += hdLbl(630, Y - f*24 + (f > 0 ? 0 : 8), '主線（直行）', HD_COL.mut, 'end') + hdLbl(535, Y + f*(f > 0 ? 140 : 132), '支線', HD_COL.mut);
  if (st.dest) { const P = st.dest === 'turn' ? G.turn : G.straight, e = st.dest === 'turn' ? hdAt(G.turn, hdSAtX(G.turn, 482)) : { x: 600, y: Y };
    o += `<path d="${hdD(P.pts.filter(p => p[0] > 30 && p[0] < 610))}" stroke="${HD_COL.path}" stroke-width="2" stroke-dasharray="6 5" fill="none"/>`
      + `<g><rect x="${e.x - 34}" y="${e.y + (st.dest === 'turn' ? f*0 - 11 : -40)}" width="68" height="22" rx="11" fill="${HD_COL.path}"/>${hdLbl(e.x, e.y + (st.dest === 'turn' ? 4 : -25), '目的地', '#1e1b4b', 'middle')}</g>`; }
  if (st.veh) { const P = st.route === 'turn' ? G.turn : G.straight; o += hdVeh(P, st.s, st.hf, st.hr, { alarm: st.alarm, noSwitch: st.noSwitch, f }); }
  if (st.both) {   // 判斷步驟：兩台車同時示範
    o += hdVeh(G.turn, st.s, 1, 1) + hdVeh(G.straight, st.s, 0, 0);
    o += hdLbl(500, Y - f*30 + (f > 0 ? 0 : 10), '上手 → 不跟彎軌，直行', HD_COL.up, 'end', 14) + hdLbl(370, Y + f*(f > 0 ? 120 : 112), '下手 → 跟著彎軌（支線）', HD_COL.down, 'end', 14);
  }
  return o;
}
function hdDrawMer(st) {
  const G = hdMerGeo(st.f || 1), f = G.f, Y = G.Y;
  let o = '';
  if (st.zone) o += `<rect x="470" y="${Y - 34}" width="130" height="68" rx="6" fill="${HD_COL.zone}" stroke="${HD_COL.zoneLine}" stroke-dasharray="5 4"/>`
    + hdLbl(535, Y - f*44 + (f > 0 ? 0 : 10), st.zoneTxt || '換手區（看下一個分岔）', HD_COL.zoneLine, 'middle');
  o += `<path d="${hdD([[-10, Y], [660, Y]])}" stroke="${HD_COL.track}" stroke-width="32" fill="none"/>`;
  o += `<path d="${hdD([[95, Y + f*230], ...G.br])}" stroke="${HD_COL.track}" stroke-width="32" fill="none"/>`;
  o += `<path d="${hdD(G.guide)}" stroke="${HD_COL.rail}" stroke-width="3.5" fill="none" stroke-linecap="round"/>`;
  const W = hdAt(G.route, G.sW), ca = Math.cos(W.ang), sa = Math.sin(W.ang), nx = -sa, ny = ca;
  const tip = [W.x - ca*12, W.y - sa*12], b1 = [W.x + ca*12 + nx*13, W.y + sa*12 + ny*13], b2 = [W.x + ca*12 - nx*13, W.y + sa*12 - ny*13];
  o += `<polygon points="${[tip, b1, b2].map(p => p.map(v => v.toFixed(1)).join(',')).join(' ')}" fill="${HD_COL.wedge}" stroke="#e2e8f0" stroke-width="${st.hiWedge ? 2 : .8}"/>`;
  o += hdLbl(W.x + (f > 0 ? 24 : 26), W.y + f*(f > 0 ? 6 : 0) + 4, '三角凸塊（尖角朝來車）', st.hiWedge ? '#fff' : HD_COL.mut);
  o += `<circle cx="${HD_MERGE}" cy="${Y}" r="4" fill="#fff"/>` + hdLbl(HD_MERGE, Y - f*26 + (f > 0 ? 0 : 8), '合流點', '#fff', 'middle');
  o += hdLbl(24, Y - f*24 + (f > 0 ? 0 : 8), '主線 →', HD_COL.mut) + hdLbl(100, Y + f*(f > 0 ? 112 : 104), '支線來車 →', HD_COL.mut, 'end');
  if (st.veh) o += hdVeh(G.route, st.s, st.hf, st.hr, { names: true });
  if (st.mainVeh) o += hdVeh(G.main, st.ms, 0, 0, { names: true });
  return o;
}

// ---------- 場景：橫切面（順著行進方向看） ----------
// h：0 上手、1 下手；go：0→1 顯示被帶進支線／直行的提示（彎軌固定不動）；side：支線在右(1)或左(-1)；wedge：三角凸塊的切面寬度；stuck：換手卡在一半
function hdDrawCs(st) {
  // 橫切面（順著行進方向往前看），照現場人員畫的示意圖：
  // 倒 U 型軌道槽、下緣往內翻；走行輪立在下緣上、下導輪卡在縫的兩邊；車頂山形兩側各有一組換手輪（從前面看是扁的，輪子水平放）。
  // 上手：換手輪往內、往上靠攏，在彎軌內側；下手：往外、往下分開，支線側那顆貼在彎軌外側。
  const cx = 320, side = st.side || 1, h = st.h, go = st.go || 0, K = 215;   // 彎軌固定在軌道裡不會動；go 0→1 只用來慢慢顯示「被帶進支線／直行」的提示
  const X = x => cx + x * K, Y = y => 40 + (.84 - y) * K, W = w => w * K, f = v => v.toFixed(1);
  const R = (x0, y0, x1, y1, fill, ex = '') => `<rect x="${f(X(Math.min(x0, x1)))}" y="${f(Y(Math.max(y0, y1)))}" width="${f(W(Math.abs(x1 - x0)))}" height="${f(W(Math.abs(y1 - y0)))}" fill="${fill}" ${ex}/>`;
  const P = (pts, fill, ex = '') => `<polygon points="${pts.map(([x, y]) => f(X(x)) + ',' + f(Y(y))).join(' ')}" fill="${fill}" ${ex}/>`;
  const BLUE = '#4472c4', WH = '#f8fafc', OUT = 'stroke="#0b1220" stroke-width="2"', GUIDE = '#ed7d31';
  const veh = 0;
  const railX = X(side * .2425);                                        // 彎軌中心（0.215～0.27），固定
  const wx = hdLerp(.12, .355, h), wy = hdLerp(.658, .534, h);          // 換手輪中心
  const hand = st.stuck ? HD_COL.stop : WH;
  let o = `<text x="${cx - 120}" y="28" fill="${HD_COL.mut}" font-size="12" text-anchor="middle">${side > 0 ? '直行側' : '支線側'}</text><text x="${cx + 120}" y="28" fill="${HD_COL.mut}" font-size="12" text-anchor="middle">${side > 0 ? '支線側' : '直行側'}</text>`;
  // 軌道槽
  o += `<g transform="translate(${f(veh)},0)">` + P([[-.62, .84], [.62, .84], [.62, -.1], [.335, -.1], [.335, 0], [.55, 0], [.55, .73], [-.55, .73], [-.55, 0], [-.335, 0], [-.335, -.1], [-.62, -.1]], BLUE, 'stroke="#2f528f" stroke-width="1"') + `</g>`;
  // 彎軌：從槽頂往下掛，偏支線側
  o += `<rect x="${f(railX - W(.0275))}" y="${f(Y(.73))}" width="${f(W(.055))}" height="${f(W(.24))}" fill="${GUIDE}" stroke="#ae5a21" stroke-width=".8"/>`;
  if (st.wedge) o += `<rect x="${f(cx + veh - st.wedge / 2)}" y="${f(Y(.73))}" width="${f(st.wedge)}" height="${f(W(.24))}" fill="${HD_COL.wedge}" stroke="#e2e8f0" stroke-width="1"/>`;
  o += `<g transform="translate(${f(veh)},0)">`;
  // 下面吊著天車本體
  o += `<rect x="${cx - 16}" y="${f(Y(-.1))}" width="32" height="${f(250 - Y(-.1))}" fill="#334155"/><rect x="${cx - 74}" y="250" width="148" height="28" rx="6" fill="#334155" stroke="#64748b"/><text x="${cx}" y="268" fill="${HD_COL.mut}" font-size="12" text-anchor="middle">天車本體</text>`;
  // 換手輪的立柱（先畫，車體蓋在下半段上）
  for (const sg of [-1, 1]) o += R(sg * wx - .04, wy - .03, sg * wx + .04, .36, BLUE);
  // 車體：下半方、上面山形
  o += `<path d="M${f(X(-.376))} ${f(Y(.39))} L${f(X(-.09))} ${f(Y(.607))} L${f(X(.09))} ${f(Y(.607))} L${f(X(.376))} ${f(Y(.39))} L${f(X(.376))} ${f(Y(.05))} Q${f(X(.376))} ${f(Y(.0))} ${f(X(.326))} ${f(Y(.0))} L${f(X(-.326))} ${f(Y(.0))} Q${f(X(-.376))} ${f(Y(.0))} ${f(X(-.376))} ${f(Y(.05))} Z" fill="${BLUE}"/>`;
  o += `<text x="${cx}" y="${f(Y(.5) + 4)}" fill="#e0e7ff" font-size="12" text-anchor="middle">山形機構</text>`;
  o += `<circle cx="${cx}" cy="${f(Y(.24))}" r="${f(W(.14))}" fill="#000"/>`;
  // 走行輪（立在下緣上）、下導輪（卡在縫的兩邊）、換手輪
  for (const sg of [-1, 1]) {
    o += R(sg * .384, .005, sg * .494, .48, WH, `rx="6" ${OUT}`);
    o += R(sg * .06, -.11, sg * .33, 0, WH, `rx="6" ${OUT}`);
    o += R(sg * wx - .085, wy - .03, sg * wx + .085, wy + .03, hand, `rx="4" ${OUT}`);
  }
  o += `</g>`;
  o += `<text x="${cx}" y="296" fill="${hdHandCol(h)}" font-size="15" font-weight="700" text-anchor="middle">${st.stuck ? '換手卡在一半 ✕' : hdHandTxt(h)}</text>`;
  if (st.labels) {
    o += hdLbl(railX + side * 14, f(Y(.62)), '彎軌', GUIDE, side > 0 ? 'start' : 'end')
      + hdLbl(cx - 160, 78, '換手輪（導輪）', HD_COL.roller, 'end') + `<line x1="${cx - 156}" y1="74" x2="${f(X(-wx - .085) - 2)}" y2="${f(Y(wy))}" stroke="${HD_COL.mut}" stroke-dasharray="3 3"/>`
      + hdLbl(cx - 160, 172, '走行輪', HD_COL.mut, 'end') + `<line x1="${cx - 156}" y1="168" x2="${f(X(-.494) - 2)}" y2="${f(Y(.24))}" stroke="${HD_COL.mut}" stroke-dasharray="3 3"/>`
      + hdLbl(cx - 160, 244, '下導輪', HD_COL.mut, 'end') + `<line x1="${cx - 156}" y1="240" x2="${f(X(-.2))}" y2="${f(Y(-.055))}" stroke="${HD_COL.mut}" stroke-dasharray="3 3"/>`
      + hdLbl(cx + 160, 214, '軌道槽（倒 U 型）', HD_COL.mut);
  }
  if (st.wedge) o += hdLbl(cx, 40, '三角凸塊的切面（越往前越寬）', '#e2e8f0', 'middle');
  if (go > 0) {
    const op = `opacity="${Math.min(1, go * 1.6).toFixed(2)}"`, ax = cx + side * 190;
    if (st.stuck) o += `<g ${op}><circle cx="${f(X(side * .245))}" cy="${f(Y(wy))}" r="13" fill="none" stroke="${HD_COL.stop}" stroke-width="3"/><text x="${ax}" y="150" fill="${HD_COL.stop}" font-size="14" font-weight="700" text-anchor="middle">撞到彎軌 ✕</text></g>`;
    else if (h > .85) o += `<g ${op}><circle cx="${f(X(side * .27))}" cy="${f(Y(wy))}" r="9" fill="none" stroke="${HD_COL.path}" stroke-width="2.5"/><text x="${ax}" y="146" fill="${HD_COL.path}" font-size="22" text-anchor="middle">${side > 0 ? '➜' : '⬅'}</text><text x="${ax}" y="168" fill="${HD_COL.path}" font-size="12" text-anchor="middle">貼著彎軌外側</text><text x="${ax}" y="184" fill="${HD_COL.path}" font-size="12" text-anchor="middle">被帶進支線</text></g>`;
    else if (h < .15) o += `<g ${op}><text x="${ax}" y="148" fill="${HD_COL.up}" font-size="22" text-anchor="middle">⊙</text><text x="${ax}" y="168" fill="${HD_COL.up}" font-size="12" text-anchor="middle">碰不到彎軌</text><text x="${ax}" y="184" fill="${HD_COL.up}" font-size="12" text-anchor="middle">繼續直行</text></g>`;
  }
  return o;
}

// ---------- 場景：軌道構造示意圖（照現場照片畫的示意，不放照片） ----------
// v：'under' 抬頭看直軌＋彎道（裝好的樣子）、'section' 直軌橫切面、'branch' 抬頭看分岔／合流
const HD_AL = '#cfd5db', HD_AL2 = '#a9b1b9', HD_COVER = '#eceae4', HD_SLOT = '#0b1220';
function hdRailStrip(x0, x1, y, w) {           // 抬頭看的一段直軌：兩根鋁擠型＋中間的縫
  const h = w / 2 - 5;
  let o = `<rect x="${x0}" y="${y - w/2}" width="${x1 - x0}" height="${h}" fill="${HD_AL}" stroke="#7b8590"/>`
    + `<rect x="${x0}" y="${y + 5}" width="${x1 - x0}" height="${h}" fill="${HD_AL}" stroke="#7b8590"/>`
    + `<rect x="${x0}" y="${y - 5}" width="${x1 - x0}" height="10" fill="${HD_SLOT}"/>`;
  for (const k of [-1, 1]) for (const d of [.3, .62]) o += `<line x1="${x0}" y1="${y + k*(5 + h*d)}" x2="${x1}" y2="${y + k*(5 + h*d)}" stroke="${HD_AL2}" stroke-width="1.2"/>`;  // 擠型上的溝
  return o;
}
function hdJoint(x, y, w) {                     // 接板：跨在兩根擠型的接縫上，一排螺絲
  let o = `<rect x="${x - 9}" y="${y - w/2 - 3}" width="18" height="${w + 6}" rx="2" fill="#b8c0c8" stroke="#6b7580"/>`;
  for (const k of [-1, 1]) for (const d of [.25, .55, .85]) o += `<circle cx="${x}" cy="${y + k*(5 + (w/2 - 5)*d)}" r="2.2" fill="#4b5563"/>`;
  return o;
}
function hdHanger(x, y) {                       // 吊桿（從下往上看是一個點）＋中間的圓柱（緩衝／調整長度）
  return `<rect x="${x - 7}" y="${y - 14}" width="14" height="28" rx="6" fill="#9aa3ab" stroke="#5b6470"/><circle cx="${x}" cy="${y}" r="3.5" fill="#374151"/>`;
}
function hdDrawLook(st) {
  let o = '';
  if (st.v === 'section') {                     // 直軌橫切面（順著行進方向看）
    const cx = 320, top = 66, bot = 206;
    o += `<rect x="${cx - 4}" y="6" width="8" height="46" fill="#9aa3ab"/><rect x="${cx - 11}" y="18" width="22" height="20" rx="4" fill="#b8c0c8" stroke="#5b6470"/>`;
    o += hdLbl(cx + 18, 26, '吊桿（往上接天花板）', HD_COL.mut) + hdLbl(cx + 18, 42, '中間的圓柱：緩衝／調整長度', HD_COL.mut);
    o += `<rect x="${cx - 170}" y="52" width="340" height="12" rx="2" fill="#b8c0c8" stroke="#6b7580"/>` + hdLbl(cx - 178, 62, '橫向支架', HD_COL.mut, 'end');
    for (const k of [-1, 1]) {                   // 左右兩根 C 型鋁擠型，開口朝內：外牆＋上緣＋往內翻的下緣（走行輪踩這裡）
      const xo = cx + k*150, T = 10;
      const wall = k > 0 ? [xo - T, xo] : [xo, xo + T];
      o += `<rect x="${wall[0]}" y="${top}" width="${T}" height="${bot - top + T}" fill="${HD_AL}" stroke="#6b7580"/>`;
      o += `<rect x="${Math.min(xo, cx + k*3)}" y="${top}" width="${Math.abs(xo - cx) - 3}" height="${T}" fill="${HD_AL}" stroke="#6b7580"/>`;
      o += `<rect x="${Math.min(xo, cx + k*16)}" y="${bot}" width="${Math.abs(xo - cx) - 16}" height="${T}" fill="${HD_AL}" stroke="#6b7580"/>`;
      o += `<rect x="${k > 0 ? xo : xo - 9}" y="${top - 4}" width="9" height="${bot - top + 18}" rx="4" fill="${HD_COVER}" stroke="#9ca3af"/>`;   // 外蓋
      o += `<circle cx="${cx + k*92}" cy="${bot - 15}" r="15" fill="#1e293b" stroke="#94a3b8" stroke-width="2"/>`;   // 走行輪
    }
    o += `<rect x="${cx - 14}" y="${top + 10}" width="28" height="14" fill="${HD_COL.rail}"/>` + hdLbl(cx, top + 40, '彎軌（只在分岔／合流段，偏支線側）', HD_COL.rail, 'middle', 11);
    o += `<rect x="${cx - 100}" y="${bot - 26}" width="200" height="18" rx="4" fill="#334155" stroke="#64748b"/>`;   // 走行部（在槽裡）
    o += `<rect x="${cx - 10}" y="${bot - 8}" width="20" height="60" fill="#334155"/><rect x="${cx - 80}" y="${bot + 52}" width="160" height="30" rx="6" fill="#334155" stroke="#64748b"/>`;
    o += hdLbl(cx, bot + 72, '天車本體（從中間的縫吊下來）', HD_COL.mut, 'middle');
    o += hdLbl(cx - 175, 120, '鋁擠型（左）', HD_COL.txt, 'end') + hdLbl(cx + 175, 120, '鋁擠型（右）', HD_COL.txt)
      + hdLbl(cx + 175, 196, '走行輪踩在往內翻的下緣', HD_COL.mut) + hdLbl(cx - 175, 160, '外蓋', HD_COL.mut, 'end') + hdLbl(cx - 175, 176, '（裝好後看到的白色外殼）', HD_COL.mut, 'end')
      + hdLbl(cx + 24, bot + 30, '← 中間的縫', '#93c5fd', 'start', 11);
    return o;
  }
  if (st.v === 'under') {                       // 抬頭看：左邊直軌（還沒裝外蓋，看得到兩根擠型），右邊接彎道（裝好外蓋的樣子）
    const y = 150, w = 62;
    o += hdRailStrip(20, 380, y, w);
    for (const x of [120, 260]) o += hdJoint(x, y, w);
    for (const x of [70, 330]) o += hdHanger(x, y - w/2 - 22) + hdHanger(x, y + w/2 + 22);
    const R = 150, c = [380, y + R];                                     // 彎道：圓心在下方，往下彎
    const arc = (r) => `M380 ${c[1] - r} A${r} ${r} 0 0 1 ${380 + r} ${c[1]}`;
    o += `<path d="${arc(R)}" stroke="${HD_COVER}" stroke-width="${w + 18}" fill="none"/>`;
    o += `<path d="${arc(R)}" stroke="#d6d3ca" stroke-width="${w + 18}" fill="none" stroke-dasharray="1 30" opacity=".6"/>`;
    o += `<path d="${arc(R)}" stroke="${HD_SLOT}" stroke-width="12" fill="none"/>`;
    o += `<path d="${arc(R - 13)}" stroke="${HD_COL.rail}" stroke-width="3" fill="none" stroke-dasharray="5 4" opacity=".85"/>`;
    o += hdLbl(200, 40, '直軌（拆掉外蓋）：兩根鋁擠型，中間一條縫', HD_COL.txt, 'middle', 13);
    o += hdLbl(120, y + w/2 + 52, '接板＋螺絲（兩段軌道的接縫）', HD_COL.mut, 'middle') + hdLbl(70, y - w/2 - 42, '吊桿', HD_COL.mut, 'middle');
    o += hdLbl(560, 60, '彎道（裝好的樣子）', HD_COL.txt, 'middle', 13) + hdLbl(560, 78, '一整塊白色外蓋，看不到擠型', HD_COL.mut, 'middle');
    o += hdLbl(20, 272, '虛線＝彎軌（分岔／合流的彎道才有）：在槽裡，從下面看不到', HD_COL.rail, 'start', 11) + hdLbl(20, 290, '中間的縫在彎道一樣連續', '#93c5fd', 'start', 11);
    return o;
  }
  // branch：抬頭看分岔（左右跟俯視圖相反）
  const y = 110, w = 46;
  o += hdRailStrip(10, 630, y, w);
  const br = hdBez([250, y], [330, y], [380, y + 30], [400, y + 175]);
  o += `<path d="${hdD(br)}" stroke="${HD_COVER}" stroke-width="${w + 12}" fill="none"/><path d="${hdD(br)}" stroke="${HD_SLOT}" stroke-width="10" fill="none"/>`;
  o += hdRailStrip(250, 420, y, w).replace(/fill="#cfd5db"/g, `fill="${HD_COVER}"`);   // 分岔段整塊外蓋
  const g = [[170, y + 9], [250, y + 9], ...hdOffset(br, 9).slice(1)];
  o += `<path d="${hdD(g)}" stroke="${HD_COL.rail}" stroke-width="3.5" fill="none" stroke-dasharray="5 4"/>`;
  o += `<circle cx="170" cy="${y + 9}" r="6" fill="none" stroke="${HD_COL.rail}" stroke-width="2"/>`;
  o += hdLbl(170, y + 52, '彎軌起點（分岔點前一小段）', HD_COL.rail, 'middle', 11) + hdLbl(250, y - 34, '分岔點', '#fff', 'middle');
  o += hdLbl(360, y + 170, '支線', HD_COL.mut, 'end') + hdLbl(625, y - 34, '主線', HD_COL.mut, 'end');
  o += hdLbl(320, 34, '抬頭看時，左右會跟教學裡的俯視圖相反（像照鏡子）', '#fde68a', 'middle', 12);
  o += hdLbl(560, y + 60, '分岔／合流段：一整塊外蓋', HD_COL.mut, 'middle', 11);
  return o;
}

// ---------- 教學內容 ----------
const HD_CH = [
  { name: '0. 認識軌道', steps: [
    { scene: 'look', dur: 0.1, t: '抬頭看直軌', x: '直軌不是一整塊槽，而是<b>左右兩根鋁擠型</b>，中間留一條縫，天車從縫裡吊下來。<br>兩段軌道接在一起的地方有<b>接板和一排螺絲</b>；軌道兩側用吊桿吊在天花板上，吊桿中間有一段圓柱（緩衝／調整長度）。<br>裝好後擠型外面會蓋上白色外蓋，平常抬頭只看得到外蓋。', st: () => ({ v: 'under' }) },
    { scene: 'look', dur: 0.1, t: '直軌橫切面', x: '兩根擠型的開口朝內，底部往內翻的邊是<b>走行輪</b>踩的地方。<br>天車頂部的走行機構在槽裡；分岔、合流段的槽裡多一條<b>彎軌</b>，偏在支線那一側。<br>（下一章用 3D 模型講走行機構和上手／下手。）', st: () => ({ v: 'section' }) },
    { scene: 'look', dur: 0.1, t: '彎道', x: '彎道是<b>一整塊</b>做好的彎道件，裝好後是一整片白色外蓋，看不到擠型。<br>中間的縫一樣連續；如果是分岔、合流的彎道，彎軌在槽裡面，從下面看不到。<br><a data-hd="ch:1" class="hdlink">▶ 到「1. 認識走行機構」用 3D 看導軌和走行部（可以旋轉）</a>', st: () => ({ v: 'under' }) },
    { scene: 'look', dur: 0.1, t: '抬頭看分岔', x: '分岔段：主線直直往前，支線從旁邊彎出去；彎軌在<b>分岔點前一小段</b>就開始，偏支線那一側。<br><b>注意</b>：站在地上抬頭看時，左右會跟教學裡的俯視圖<b>相反</b>。判斷時看「支線往哪邊彎出去」，不要死記左右。', st: () => ({ v: 'branch' }) },
  ] },
  { name: '1. 認識走行機構', td3d: true, steps: [
    { dur: 0.1, t: '走行部長什麼樣子', x: '這是天車頂部的<b>走行部</b>，前後各一組，跟全廠模擬裡是同一個 3D 模型；透明的是軌道和彎軌。<br>每組有：<b>走行輪</b>（兩側的大輪，踩在軌道下緣，由中間的馬達帶動）、<b>下導輪</b>（卡在軌道縫的兩邊）、<b>山形座</b>和兩側的<b>斜軌</b>、左右各一座<b>換手輪座</b>（每座兩顆換手輪，前後兩組共八顆）。<br>可以拖曳旋轉、滾輪縮放看細節。', td: () => ({ view: 'iso', hand: 1, route: 'turn', progress: .17, status: '走行部（上手），還沒進導軌' }) },
    { dur: 0.1, t: '上手', x: '換成<b>正視</b>，順著行進方向看。<br><b class="up">上手</b>：兩邊的換手輪座沿斜軌滑到<b>內、上方</b>，換手輪靠中間、位置高，在彎軌的<b>內側</b>。', td: () => ({ view: 'front', hand: 1, route: 'turn', progress: .17, status: '上手：換手輪靠中間、位置高' }) },
    { dur: 2.4, t: '切成下手', x: '換手時，左右輪座同步沿斜軌往<b>外、下方</b>滑。<br><b class="down">下手</b>：換手輪分到兩邊、位置低，彎軌那一側的輪子落在彎軌<b>外側</b>。<br>前、後兩組要一起換好。', td: t => ({ view: 'front', hand: 1 - hdSeg(t, .1, .9), route: 'turn', progress: .17, status: t < .9 ? '換手中：輪座沿斜軌往外、往下滑' : '下手：換手輪分到兩邊、位置低' }) },
    { dur: 10, t: '下手 → 跟著彎軌走', x: '<b class="down">下手</b>開進分岔：彎軌那側的換手輪貼著彎軌外側滾，前後走行部被彎軌帶著轉向，走<b>彎軌那條路</b>（這裡是支線）。', td: t => ({ view: 'iso', hand: 0, route: 'turn', progress: .17 + .83 * hdSeg(t, 0, 1) }) },
    { dur: 10, t: '上手 → 走另一條', x: '<b class="up">上手</b>：換手輪在彎軌內側，彎軌彎開也帶不走它，走<b>另一條路</b>（這裡直行）。<br>哪個手走哪條路要看該分岔的彎軌設計，第 2 章會講怎麼判斷。', td: t => ({ view: 'iso', hand: 1, route: 'straight', progress: .17 + .83 * hdSeg(t, 0, 1) }) },
    { t: '自己操作看看', x: '上面出現了播放控制列，可以自己操作。<br>選分岔路線後按「播放路線」：天車在進導軌<b>之前</b>先把前後八顆換手輪同步切好，要<b class="down">跟著彎軌進支線走下手</b>、<b class="up">直行不跟彎軌走上手</b>（這個分岔的彎軌在支線側），然後沿導軌通過分岔。<br>可以拖進度條停在任何位置，切「正視／俯視／側視」看導輪跟導軌的相對位置；拖曳旋轉、滾輪縮放。<br><span style="color:#94a3b8">傳動與尺寸是示意，不是製造圖。</span>' },
  ] },
  { name: '2. 進導軌會往哪走', steps: [
    { scene: 'div', dur: 0.1, t: '先找彎軌', x: '天車開進分岔會往哪走，是由<b>彎軌</b>和<b>換手輪的位置</b>決定的，不是天車自己轉方向盤。<br>第一步：找彎軌。它掛在槽頂、偏一側，在分岔點<b>前一小段</b>就開始，順著其中一條路彎過去（這個分岔是往支線彎）。', st: () => ({ hiGuide: true }) },
    { scene: 'div', dur: 5, t: '下手 → 跟著彎軌走', x: '第二步：看前、後換手輪是上手還是下手。<br><b class="down">下手</b>：換手輪分到車身兩邊，彎軌那側的輪子落在彎軌<b>外側</b>。開進去後輪子貼著彎軌滾，整台車被帶著走 → 走<b>彎軌那條路</b>（這裡是支線）。', st: t => ({ hiGuide: true, veh: true, route: 'turn', s: hdLerp(60, 700, hdSeg(t, 0, 1)), hf: 1, hr: 1 }) },
    { scene: 'div', dur: 5, t: '上手 → 走另一條', x: '<b class="up">上手</b>：換手輪集中在中間，在彎軌<b>內側</b>。彎軌彎開也碰不到輪子，彎軌帶不走它 → 走<b>另一條路</b>（這裡是主線直行）。', st: t => ({ hiGuide: true, veh: true, route: 'straight', s: hdLerp(60, 780, hdSeg(t, 0, 1)), hf: 0, hr: 0 }) },
    { scene: 'div', dur: 5, t: '彎軌在另一邊也一樣', x: '支線往左或往右分，彎軌就在那一側，判斷方法一樣：<b class="down">下手</b>跟著彎軌走，<b class="up">上手</b>走另一條。', st: t => ({ f: -1, veh: true, route: 'turn', s: hdLerp(60, 700, hdSeg(t, 0, 1)), hf: 1, hr: 1 }) },
    { scene: 'div', dur: 5, t: '判斷步驟', x: '<ol><li>找彎軌：在哪一側、往哪條路彎</li><li>看前後換手輪：上手還是下手</li><li><b class="down">下手</b>＝跟著彎軌走；<b class="up">上手</b>＝走另一條</li></ol>一直一彎的分岔彎軌在支線側，所以下手進支線、上手直行；<b>T 字路口</b>等形式要看現場的彎軌設計，上手也可能是轉彎。<br>派車時反過來：先決定要走哪條，再在進導軌前換好手（下一章）。', st: t => ({ both: true, s: hdLerp(60, 560, hdSeg(t, 0, 1)) }) },
  ] },
  { name: '3. 換手的時機', steps: [
    { scene: 'div', dur: 0.1, t: '換手區', x: '換手要在<b>彎軌起點之前</b>完成，而且<b>前、後兩組輪子都還在直線段</b>。<br>黃色是換手區，紅線是最後換手點：過了紅線，導輪就要碰到彎軌了。', st: () => ({ zone: true, hiGuide: true, veh: true, route: 'turn', s: 150, hf: 0, hr: 0 }) },
    { scene: 'div', dur: 6, t: '在換手區換好', x: '這台車要進支線，目前是上手。開進換手區後，前、後輪組一起換成下手，換好了才通過最後換手點。', st: t => { const k = hdSeg(t, .25, .45); return { zone: true, dest: 'turn', veh: true, route: 'turn', s: t < .25 ? hdLerp(150, 250, hdE(t / .25)) : t < .45 ? 250 : hdLerp(250, 700, hdSeg(t, .45, 1)), hf: k, hr: k }; } },
    { scene: 'div', dur: 6, t: '前後手同步，先後通過導軌', x: '前輪組先碰到彎軌，後輪組隔一個車身才到。兩組的山形都要在<b>前輪組</b>到最後換手點之前換好；只換好一組也算換手失敗。', st: t => ({ zone: true, hiGuide: true, veh: true, route: 'turn', s: hdLerp(240, 420, hdSeg(t, 0, 1)), hf: 1, hr: 1 }) },
    { scene: 'div', dur: 0.1, t: '彎道內不能換手', x: '前車或後車在彎道裡時，導輪正卡著彎軌，<b>不能換手</b>，也不能歸原點、切上線。<br>現場排除時，要先把車寸動到直線段（操作介面上「前車／後車：直線」）再換。', st: () => ({ veh: true, route: 'turn', s: 482, hf: 1, hr: 1, noSwitch: true }) },
  ] },
  { name: '4. 合流：三角凸塊', steps: [
    { scene: 'mer', dur: 3, t: '支線來車', x: '從支線要合流回主線的車，合流前的槽裡有一個<b>三角形凸塊</b>，尖角朝著來車。<br>這台車現在是<b class="up">上手</b>。', st: t => ({ hiWedge: true, veh: true, s: hdLerp(40, 76, hdSeg(t, 0, 1)), hf: 0, hr: 0 }) },
    { scene: 'cs', dur: 3.5, t: '凸塊把山形切開', x: '天車往前走，凸塊越來越寬，尖角從兩個併在一起的導輪<b>中間插進去</b>，把它們往兩邊撐開——上手被<b>強制切成下手</b>。<br>這是機構硬切的，不是天車自己換手。', st: t => { const w = 150 * hdSeg(t, .05, .9); return { wedge: w, h: Math.max(0, Math.min(1, (w / 2 - 7.5) / 50.5)) }; } },
    { scene: 'mer', dur: 5, t: '下手吃彎軌 → 合流', x: '變成<b class="down">下手</b>後，導輪吃到彎軌外側，被導引順著彎道合流進主線。', st: t => { const s = hdLerp(76, 470, hdSeg(t, 0, 1)), k = (x) => Math.max(0, Math.min(1, (x - 84) / 16)); return { veh: true, s, hf: k(s), hr: k(s - 44) }; } },
    { scene: 'mer', dur: 6, t: '合流後看下一個分岔', x: '合流後在主線直線段，看<b>下一個分岔</b>決定：下一個要直行就<b class="up">換回上手</b>；要轉彎就<b class="down">保持下手</b>。<br>這裡示範下一個要直行。', st: t => { const s = hdLerp(470, 800, hdSeg(t, 0, 1)), k = 1 - hdSeg(t, .25, .45); return { zone: true, zoneTxt: '下一個直行 → 換回上手', veh: true, s: t > .25 && t < .45 ? 560 : t <= .25 ? hdLerp(470, 560, hdE(t / .25)) : hdLerp(560, 800, hdSeg(t, .45, 1)), hf: k, hr: k }; } },
    { scene: 'mer', dur: 5, t: '主線來車不受影響', x: '三角凸塊只在<b>支線</b>的槽裡。主線直行過來的車碰不到它，維持原本的手（這台是上手）。', st: t => ({ mainVeh: true, ms: hdLerp(60, 800, hdSeg(t, 0, 1)) }) },
  ] },
  { name: '5. 換錯會怎樣', steps: [
    { scene: 'div', dur: 4, t: '沒換好就停車', x: '天車到最後換手點前會確認山形位置。該進支線卻還是<b class="up">上手</b>（或只換好一組），就會停在彎軌前報 <b>E-105 換手失敗</b>，不會硬闖。', st: t => { const s = hdLerp(60, 286, hdSeg(t, 0, .8)); return { zone: true, dest: 'turn', veh: true, route: 'turn', s, hf: 0, hr: 0, alarm: t > .82 ? 'E-105 換手失敗' : '' }; } },
    { scene: 'cs', dur: 3, t: '卡在一半最危險', x: '如果換手輪停在中間，剛好落在彎軌的位置：往前走會撞上彎軌，或被帶到錯的路線。所以換手沒到位一定要停車。', st: t => ({ h: .5, stuck: true, go: hdSeg(t, .1, .9) }) },
    { scene: 'div', dur: 0.1, t: '現場怎麼排除', x: '<ol><li>操作介面「警報清除」，天車切手動</li><li>看「前手／後手」目前是上手還是下手</li><li>確認前車、後車都在<b>直線</b>（不在彎道內）</li><li>手動換到需要的手（這裡要下手）</li><li>選有／無 FOUP → 歸原點 → 切上線</li></ol>', st: () => ({ zone: true, veh: true, route: 'turn', s: 286, hf: 0, hr: 0, alarm: 'E-105 換手失敗' }) },
  ] },
  { name: '6. 練習題', quiz: true, steps: [] },
];

// ---------- 練習題 ----------
function hdQuizNew() {
  const f = Math.random() < .5 ? 1 : -1, kind = ['pred', 'pred', 'div', 'wedge', 'after', 'curve'][Math.floor(Math.random() * 6)];
  if (kind === 'pred') { const h = Math.random() < .5 ? 1 : 0;
    return { kind, f, h, q: `這台天車前、後都是<b>${h ? '下手' : '上手'}</b>，開進前面的彎軌後會走哪條？（彎軌在支線側）`, opts: ['主線（直行）', '支線'], ans: h,
      why: h ? '下手時換手輪在彎軌外側，被彎軌帶著走，走彎軌那條：支線。' : '上手時換手輪在彎軌內側，彎軌帶不走它，走另一條：主線直行。' }; }
  if (kind === 'div') { const dest = Math.random() < .5 ? 'turn' : 'straight';
    return { kind, f, dest, q: `這台天車要${dest === 'turn' ? '<b>進支線</b>' : '<b>直行</b>'}（看紫色虛線和「目的地」）。到換手區要切成？`, opts: ['上手', '下手'], ans: dest === 'turn' ? 1 : 0,
      why: dest === 'turn' ? '這個分岔的彎軌在支線側，要進支線就跟著彎軌走，用下手：換手輪貼在彎軌外側，被帶進支線。' : '直行不跟彎軌走，用上手：換手輪在彎軌內側，彎軌彎開碰不到。' }; }
  if (kind === 'wedge') return { kind, f, q: '支線來的天車現在是<b>上手</b>，經過合流前的三角凸塊後會？', opts: ['變成下手', '維持上手', '停車報警'], ans: 0,
    why: '三角凸塊的尖角從兩個導輪中間插進去，把它們撐開，上手被強制切成下手。' };
  if (kind === 'after') { const nx = Math.random() < .5 ? 'turn' : 'straight';
    return { kind, f, nx, q: `天車剛從支線合流進主線（現在是下手）。下一個分岔要<b>${nx === 'turn' ? '轉彎' : '直行'}</b>，天車要？`, opts: ['換回上手', '保持下手'], ans: nx === 'turn' ? 1 : 0,
      why: nx === 'turn' ? '下一個分岔要跟著彎軌進支線，就保持下手。' : '下一個分岔要直行、不跟彎軌，在直線段換回上手。' }; }
  return { kind, f, q: '天車的<b>前輪組已經在彎道裡</b>，發現手不對，可以現在換手嗎？', opts: ['可以，馬上換', '不行，先寸動到直線段再換'], ans: 1,
    why: '彎道內導輪卡著彎軌，不能換手。要先把前、後車都移到直線段。' };
}
function hdQuizState(q, t) {
  if (!q) return { scene: 'div', st: { hiGuide: true } };
  const done = q.picked != null, ok = done && q.picked === q.ans;
  if (q.kind === 'pred') { const route = q.h ? 'turn' : 'straight';
    return { scene: 'div', st: { f: q.f, hiGuide: !done, veh: true, route, s: done ? hdLerp(150, route === 'turn' ? 700 : 760, hdSeg(t, 0, 1)) : 150, hf: q.h, hr: q.h } }; }
  if (q.kind === 'div') {
    if (!done) return { scene: 'div', st: { f: q.f, zone: true, dest: q.dest, veh: true, route: q.dest, s: 150, hf: 0, hr: 0 } };
    const want = q.dest === 'turn' ? 1 : 0, chose = q.picked === 1 ? 1 : 0, k = hdSeg(t, .2, .35) * chose;
    if (!ok && q.dest === 'turn') return { scene: 'div', st: { f: q.f, zone: true, dest: q.dest, veh: true, route: 'turn', s: hdLerp(150, 286, hdSeg(t, 0, .7)), hf: 0, hr: 0, alarm: t > .72 ? 'E-105 換手失敗' : '' } };
    if (!ok) return { scene: 'div', st: { f: q.f, zone: true, dest: q.dest, veh: true, route: 'turn', s: t < .2 ? hdLerp(150, 230, hdE(t / .2)) : t < .35 ? 230 : hdLerp(230, 700, hdSeg(t, .35, 1)), hf: k, hr: k, alarm: t > .7 ? '走錯路：進了支線' : '' } };
    return { scene: 'div', st: { f: q.f, zone: true, dest: q.dest, veh: true, route: q.dest, s: t < .2 ? hdLerp(150, 230, hdE(t / .2)) : t < .35 ? 230 : hdLerp(230, 760, hdSeg(t, .35, 1)), hf: want * hdSeg(t, .2, .35), hr: want * hdSeg(t, .2, .35) } };
  }
  if (q.kind === 'wedge') { const s = done ? hdLerp(40, 470, hdSeg(t, 0, 1)) : 50, k = x => Math.max(0, Math.min(1, (x - 84) / 16));
    return { scene: 'mer', st: { f: q.f, hiWedge: true, veh: true, s, hf: k(s), hr: k(s - 44) } }; }
  if (q.kind === 'after') { const keep = q.nx === 'turn', s = done ? hdLerp(470, 800, hdSeg(t, 0, 1)) : 470, k = keep ? 1 : 1 - hdSeg(t, .3, .5);
    return { scene: 'mer', st: { f: q.f, zone: true, zoneTxt: q.nx === 'turn' ? '下一個要轉彎' : '下一個要直行', veh: true, s, hf: k, hr: k } }; }
  return { scene: 'div', st: { f: q.f, veh: true, route: 'turn', s: 482, hf: 0, hr: 0, noSwitch: done } };
}

// ---------- 視窗 ----------
function openHandDemo(ch = 0) {
  let el = document.getElementById('handDemo');
  if (!el) {
    el = document.createElement('div'); el.id = 'handDemo'; document.body.appendChild(el);
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-hd]'); if (!b) return;
      const a = b.dataset.hd;
      if (a === 'close') return closeHandDemo();
      if (a.startsWith('ch:')) return hdGo(+a.slice(3), 0);
      if (a === 'prev') return hdGo(HD.ch, HD.step - 1);
      if (a === 'next') return HD.step + 1 < HD_CH[HD.ch].steps.length ? hdGo(HD.ch, HD.step + 1) : HD.ch + 1 < HD_CH.length && hdGo(HD.ch + 1, 0);
      if (a === 'replay') { const C = HD_CH[HD.ch]; if (C.td3d && !(C.steps[HD.step] || {}).td) return; if (HD.td) HD.td.set({ resetUser: true }); HD.t = 0; HD.playing = true; return; }
      if (a.startsWith('ans:')) { const q = HD.quiz; if (!q || q.picked != null) return; q.picked = +a.slice(4); HD.score[1]++; if (q.picked === q.ans) HD.score[0]++; HD.t = 0; HD.playing = true; return hdPanel(); }
      if (a === 'newq') { HD.quiz = hdQuizNew(); HD.t = 0; HD.playing = false; return hdPanel(); }
    });
  }
  if (HD) { cancelAnimationFrame(HD.raf); hd3dSet(false); }   // 視窗已經開著又按一次：先收掉舊的 3D
  HD = { ch: 0, step: 0, t: 0, playing: true, last: 0, raf: 0, quiz: null, score: [0, 0], td: null };
  el.style.display = 'flex';
  el.innerHTML = `<div class="hdwin"><div class="hdhd"><span>看軌道：山形機構 上手／下手</span><button data-hd="close" title="關閉">✕</button></div>
    <div class="hdtabs">${HD_CH.map((c, i) => `<button data-hd="ch:${i}">${c.name}</button>`).join('')}</div>
    <div class="hdbd"><svg id="hdSvg" viewBox="0 0 640 300"></svg><div class="hdside" id="hdSide"></div></div></div>`;
  hdGo(ch, 0);
  HD.last = performance.now(); HD.raf = requestAnimationFrame(hdLoop);
}
function closeHandDemo() { const el = document.getElementById('handDemo'); if (el) el.style.display = 'none'; if (HD) { cancelAnimationFrame(HD.raf); hd3dSet(false); } HD = null; }
// 3D 章：把 SVG 換成 createTravelDemo（traveldemo.js）；離開這章就釋放 WebGL
function hd3dSet(on) {
  const svg = document.getElementById('hdSvg'); if (!svg || !HD) return;
  if (!on) { if (HD.td) { HD.td.dispose(); HD.td = null; } const b = document.getElementById('hd3d'); if (b) b.remove(); svg.style.display = ''; return; }
  if (HD.td) return;
  svg.style.display = 'none';
  const box = document.createElement('div'); box.id = 'hd3d'; svg.after(box);
  if (typeof createTravelDemo === 'function' && typeof OHTTravelModel !== 'undefined') HD.td = createTravelDemo(box, { controls: false });
  else box.textContent = '3D 模型沒有載入（缺 travel_mechanism.js／traveldemo.js）';
}
// 3D 章節：有 td(t) 的步驟由教學帶（藏控制列、自動控制視角與上下手）；沒有的步驟讓使用者自己操作
function hd3dStep() { const S = HD_CH[HD.ch].steps[HD.step]; if (!HD.td || !S) return; HD.td.controls(!S.td); if (S.td) HD.td.set(S.td(HD.t)); }
function hdGo(ch, step) {
  const C = HD_CH[ch]; if (!C) return;
  HD.ch = ch; HD.step = Math.max(0, Math.min(step, Math.max(0, C.steps.length - 1))); HD.t = 0; HD.playing = !C.td3d || !!(C.steps[HD.step] || {}).td;
  hd3dSet(!!C.td3d); if (HD.td) HD.td.set({ resetUser: true }); if (HD.td && C.td3d && !(C.steps[HD.step] || {}).td) HD.td.set({ hand: null, progress: 0, view: 'iso' }); hd3dStep();
  if (C.quiz && !HD.quiz) HD.quiz = hdQuizNew();
  document.querySelectorAll('#handDemo .hdtabs button').forEach((b, i) => b.classList.toggle('cur', i === ch));
  hdPanel(); hdRender();
}
function hdPanel() {
  const C = HD_CH[HD.ch], side = document.getElementById('hdSide'); if (!side) return;
  const lamp = `<div class="hdlamps" id="hdLamps"></div>`;
  if (C.quiz) {
    const q = HD.quiz, done = q.picked != null;
    side.innerHTML = `<div class="hdt">練習題 <span class="hdsc">答對 ${HD.score[0]}／${HD.score[1]}</span></div><div class="hdx">${q.q}</div>
      <div class="hdopts">${q.opts.map((o, i) => `<button data-hd="ans:${i}" class="${done ? (i === q.ans ? 'ok' : i === q.picked ? 'ng' : '') : ''}" ${done ? 'disabled' : ''}>${o}</button>`).join('')}</div>
      ${done ? `<div class="hdres ${q.picked === q.ans ? 'ok' : 'ng'}">${q.picked === q.ans ? '✔ 答對了！' : '✘ 不對喔。'}${q.why}</div>` : ''}
      ${lamp}<div class="hdctl"><button data-hd="replay" ${done ? '' : 'disabled'}>↻ 重播</button><button data-hd="newq" class="pri">下一題 ▶</button></div>`;
    return;
  }
  const S = C.steps[HD.step];
  side.innerHTML = `<div class="hdt">${S.t}</div><div class="hdx">${S.x}</div>${lamp}
    <div class="hddots">${C.steps.map((s, i) => `<i class="${i === HD.step ? 'cur' : i < HD.step ? 'done' : ''}"></i>`).join('')}<span>${HD.step + 1}／${C.steps.length}</span></div>
    <div class="hdctl"><button data-hd="prev" ${HD.step === 0 ? 'disabled' : ''}>◀ 上一步</button>${C.td3d && !S.td ? '' : '<button data-hd="replay">↻ 重播</button>'}
    <button data-hd="next" class="pri" ${HD.step + 1 >= C.steps.length && HD.ch + 1 >= HD_CH.length ? 'disabled' : ''}>${HD.step + 1 >= C.steps.length ? '下一章 ▶' : '下一步 ▶'}</button></div>`;
}
function hdCur() {
  const C = HD_CH[HD.ch];
  if (C.quiz) { const r = hdQuizState(HD.quiz, HD.t); return { scene: r.scene, st: r.st, dur: 5 }; }
  const S = C.steps[HD.step]; if (C.td3d) return { dur: S.dur || .1 };
  return { scene: S.scene, st: S.st(HD.t), dur: S.dur };
}
function hdRender() {
  const svg = document.getElementById('hdSvg'); if (!svg || !HD || HD_CH[HD.ch].td3d) return;
  const { scene, st } = hdCur();
  svg.innerHTML = scene === 'cs' ? hdDrawCs(st) : scene === 'mer' ? hdDrawMer(st) : scene === 'look' ? hdDrawLook(st) : hdDrawDiv(st);
  const L = document.getElementById('hdLamps');
  if (L) { const hs = scene === 'look' ? [] : scene === 'cs' ? [['山形', st.h]] : (st.veh ? [['前手', st.hf], ['後手', st.hr]] : st.mainVeh ? [['前手', 0], ['後手', 0]] : []);
    L.innerHTML = hs.map(([n, h]) => `<span><i style="background:${hdHandCol(h)};box-shadow:0 0 8px ${hdHandCol(h)}"></i>${n}：${st.stuck ? '卡住' : hdHandTxt(h)}</span>`).join(''); }
}
function hdLoop(now) {
  if (!HD) return;
  const dt = Math.min(0.1, (now - HD.last) / 1000); HD.last = now;
  if (HD.playing) { const { dur } = hdCur(); HD.t = Math.min(1, HD.t + dt / dur); if (HD.t >= 1) HD.playing = false; if (HD_CH[HD.ch].td3d) hd3dStep(); else hdRender(); }
  HD.raf = requestAnimationFrame(hdLoop);
}

;

// ===== traveldemo.js =====
// traveldemo.js — 走行與分岔 3D 示範（嵌在「看軌道」教學視窗的「1. 認識走行機構」）
// createTravelDemo(root)：在 root 裡放控制列＋3D 畫面，回傳 { dispose }。
// 只在畫面有變化時才畫（不跑常駐迴圈），離開這一章／關掉視窗就 dispose() 釋放 WebGL，不會多吃 GPU。
// 走行機構模型：有載入 travel_detail.js 就用精細版（只在演示用），沒有就用全廠共用的 travel_mechanism.js 簡化版；軌道與導軌位置是示意，不是製造尺寸。
function createTravelDemo(root, opts = {}) {
  // opts.controls === false：不顯示播放控制列（給教學章節用 set() 一步步帶），只留上手／下手燈號
  const T = THREE;
  root.classList.add('td3d');
  root.innerHTML = `<div class="tdctl">
      <label>分岔路線 <select data-td="route"><option value="turn">走彎軌那條（支線）· 下手</option><option value="straight">不跟彎軌（直行）· 上手</option></select></label>
      <button data-td="play" class="pri">▶ 播放路線</button>
      <label class="tdprog">進度 <input data-td="prog" type="range" min="0" max="1000" value="0"></label>
      <label>視角 <select data-td="view"><option value="iso">立體</option><option value="front">正視</option><option value="top">俯視</option><option value="side">側視</option></select></label>
      <label><input data-td="rail" type="checkbox" checked> 透明軌道</label>
      <span class="tdhand"><i data-hand="1" title="點一下切換成上手">上手</i><i data-hand="0" title="點一下切換成下手">下手</i><i data-body title="顯示／隱藏走行部下面吊著的車廂">車廂</i></span>
    </div>
    <div class="tdcanvas" role="img" aria-label="走行部與山形換手機構的 3D 示意，可拖曳旋轉、右鍵平移、滾輪縮放"></div>
    <div class="tdfoot"><span class="tdstatus" aria-live="polite"></span><span class="tdmut">左鍵旋轉 · 右鍵平移 · 滾輪縮放 · 雙擊回中心 · 模型與全廠共用 · 傳動與尺寸為示意</span></div>`;
  const $ = k => root.querySelector(`[data-td="${k}"]`), host = root.querySelector('.tdcanvas'), status = root.querySelector('.tdstatus');

  // ---------- 場景 ----------
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(36, 1, .01, 50);
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.outputEncoding = T.sRGBEncoding; host.append(renderer.domElement);
  scene.add(new T.HemisphereLight(0xffffff, 0x646464, .85));
  const key = new T.DirectionalLight(0xffffff, 1); key.position.set(3, 5, 4); scene.add(key);
  const back = new T.DirectionalLight(0xffffff, .6); back.position.set(-3, 2, -3); scene.add(back);
  const metal = new T.MeshStandardMaterial({ color: 0xaab2ba, metalness: .4, roughness: .5 });
  const railMat = new T.MeshStandardMaterial({ color: 0xb7c9d4, transparent: true, opacity: .16, depthWrite: false, side: T.DoubleSide });
  const own = [metal, railMat];   // 自己建的材質／幾何，dispose 時一起釋放（走行機構模型的幾何是共用的，不在這裡釋放）

  // 演示用精細版走行模組（travel_detail.js）；沒載入就退回全廠用的簡化版。
  // 精細版：前面那組轉 180°，兩組的電控面互相朝內；連接座比較長，車廂要多往下 0.10 m
  const TM = typeof OHTTravelDetail !== 'undefined' ? OHTTravelDetail : OHTTravelModel, detail = TM !== OHTTravelModel;
  const units = [TM.create(.42, -1), TM.create(-.42)];   // 前、後兩組走行部
  units.forEach(u => scene.add(u));
  const box = (parent, w, h, d, material, x = 0, y = 0, z = 0) => { const g = new T.BoxGeometry(w, h, d), m = new T.Mesh(g, material); own.push(g); m.position.set(x, y, z); parent.add(m); return m; };

  let p = 1, yaw = .70, pitch = .48, distance = 2.5, focusZ = 0, focusX = 0, drag = null, dead = false;
  const pan = new T.Vector3();                                           // 平移：看的中心點從走行部移開多少（右鍵／Shift 拖曳）
  const setPose = () => { for (const u of units) TM.setHand(u, p); };
  function render() {
    if (dead || !renderer.domElement.isConnected) return;
    const fy = showBody ? -.45 : .30, dist = distance * (showBody ? 1.8 : 1);   // 有車廂時鏡頭拉遠、看的位置往下
    const tx = focusX + pan.x, ty = fy + pan.y, tz = focusZ + pan.z;
    camera.position.set(tx + Math.sin(yaw) * Math.cos(pitch) * dist, ty + Math.sin(pitch) * dist, tz + Math.cos(yaw) * Math.cos(pitch) * dist);
    camera.lookAt(tx, ty, tz); renderer.render(scene, camera);
  }

  // ---------- 軌道：轉彎路線（直線接 R=2 的 90° 彎）＋直行路線，同一個開放的槽 ----------
  const turnRail = new T.Group(); scene.add(turnRail);
  const R = 2, path = (s, curved = true) => !curved || s <= 0 ? { x: 0, z: s, a: 0 } : s < R * Math.PI / 2 ? { x: R - R * Math.cos(s / R), z: R * Math.sin(s / R), a: s / R } : { x: R + s - R * Math.PI / 2, z: R, a: Math.PI / 2 };
  // 軌道斷面（跟全廠模擬 track.js 同一個，這裡用「斷面單位」＝世界尺寸 ÷ 0.52、高度再平移）：
  //   外寬 ±0.31 m、頂 0.302、內壁 ±0.287、天花板 0.284、底部內翻邊 -0.12～-0.15、中間的縫 ±0.174（下導輪貼著縫邊）
  const U = v => v / .52, Y = y => (y + .122) / .52;
  const RAW = [[-.31, .302], [.31, .302], [.31, -.15], [.174, -.15], [.174, -.12], [.287, -.12], [.287, .284], [-.287, .284], [-.287, -.12], [-.174, -.12], [-.174, -.15], [-.31, -.15]].map(([x, y]) => [U(x), Y(y)]);
  const BOT = Y(-.11);                                                   // 這個高度以下算底板
  const sub = (p, q, n) => Array.from({ length: n }, (_, i) => [p[0] + (q[0] - p[0]) * i / n, p[1] + (q[1] - p[1]) * i / n]);
  const profile = RAW.flatMap((p, k) => { const q = RAW[(k + 1) % RAW.length]; return p[1] < BOT && q[1] < BOT ? sub(p, q, Math.max(1, Math.ceil(Math.abs(q[0] - p[0]) / .08))) : [p]; });
  // 另一條路線的中心線離 (x, z)（斷面單位）多遠：轉彎路線只看直線；直行路線只看彎出去的那段（s > 0，前面那段兩條重疊、只畫一次）
  const otherDist = (x, z, curved) => {
    if (curved) return z >= -3 && z <= 5.2 ? Math.abs(x) : 99;
    if (z < 0) return 99;                                                 // 分岔點以前兩條是同一段（用有限的大數，三角形才切得開；Infinity 會算出 NaN、那一格就破洞）
    let m = 99;
    if (x <= R && z >= 0) m = Math.min(m, Math.abs(Math.hypot(x - R, z) - R));
    if (x >= R) m = Math.min(m, Math.abs(z - R));
    return m;
  };
  // 照全廠的做法：彎道和交會段是白色板件、直軌是鋁擠型；交會處兩條合成一片（聯集）——
  //   轉彎路線在直軌的範圍裡（離直軌中心 < 0.31）整個讓給直軌畫；直軌的側壁落在轉彎路線的板件裡就讓開，底板讓出轉彎路線的縫（吊臂要從這裡過）。
  // 不是整片面「留或丟」（板件很寬，整片丟會切出一階一階的鋸齒），而是算出每個頂點離另一條路線多遠，沿著交界線把三角形精確切開。
  const FINE = .05;                                                     // 斷面每條邊切細到這麼寬，交界線才切得準
  const fineProf = prof => prof.flatMap((p, k) => { const q = prof[(k + 1) % prof.length]; return sub(p, q, Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / FINE))); });
  // 三角形依每個頂點的值 f 切開，只留 f ≥ 0 的部分
  const clipTri = (pts, fs, out) => {
    if (fs.every(f => f >= 0)) { out.push(...pts[0], ...pts[1], ...pts[2]); return; }
    if (fs.every(f => f < 0)) return;
    const poly = [];
    for (let i = 0; i < 3; i++) {
      const a = pts[i], b = pts[(i + 1) % 3], fa = fs[i], fb = fs[(i + 1) % 3];
      if (fa >= 0) poly.push(a);
      if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
    }
    for (let i = 1; i + 1 < poly.length; i++) out.push(...poly[0], ...poly[i], ...poly[i + 1]);
  };
  function sweep(prof, mat, curved = true, startDistance = -3, endDistance = 5.2, cut = false) {
    const verts = [];
    if (cut) prof = fineProf(prof);
    const ring = s => { const q = path(s, curved); return prof.map(([x, y]) => [(q.x + x * Math.cos(q.a)) * .52, y * .52 - .122, (q.z - x * Math.sin(q.a)) * .52]); };
    const dist = v => otherDist(v[0] / .52, v[2] / .52, curved);
    // 這條邊要讓開的門檻（離另一條路線中心線小於這個就不畫）
    const limit = (i, j) => {
      if (curved) return U(.31);                                          // 轉彎路線：直軌範圍裡全部讓給直軌
      const vertical = Math.abs(prof[i][1] - prof[j][1]) > Math.abs(prof[i][0] - prof[j][0]), bottom = prof[i][1] < BOT && prof[j][1] < BOT;
      if (vertical) return prof[i][0] > 0 ? U(.315) : U(.30);            // 直軌靠彎出去那一側的側壁：跟轉彎路線的側壁重疊就讓給它（不然一開始那一小段兩層疊在一起）
      if (bottom) return U(.18);                                          // 底板：讓出轉彎路線的縫
      return -Infinity;                                                   // 頂板、天花板照畫
    };
    // 格數取整、平均切：最後一格一定落在終點上（用固定 0.04 一格往前加，最後會停在終點前面，兩段接頭處就留一條縫）
    const steps = Math.max(1, Math.ceil((endDistance - startDistance) / .04 - 1e-6)), at = [];
    for (let k = 1; k <= steps; k++) at.push(startDistance + (endDistance - startDistance) * k / steps);
    if (cut && startDistance < 0 && endDistance > 0 && !at.some(v => Math.abs(v) < 1e-6)) at.push(0);   // 分岔點剛好放一圈：直軌的側壁從這裡開始讓給轉彎路線，不會早讓一格留縫
    at.sort((a, b) => a - b);
    let prev = ring(startDistance), prevD = cut ? prev.map(dist) : null;
    for (const sNext of at) {
      const next = ring(sNext), nextD = cut ? next.map(dist) : null;
      for (let i = 0; i < prof.length; i++) {
        const j = (i + 1) % prof.length;
        if (!cut) { verts.push(...prev[i], ...next[j], ...prev[j], ...prev[i], ...next[i], ...next[j]); continue; }
        const L = limit(i, j);
        clipTri([prev[i], next[j], prev[j]], [prevD[i] - L, nextD[j] - L, prevD[j] - L], verts);
        clipTri([prev[i], next[i], next[j]], [prevD[i] - L, nextD[i] - L, nextD[j] - L], verts);
      }
      prev = next; prevD = nextD;
    }
    const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3)); geo.computeVertexNormals();
    own.push(geo); turnRail.add(new T.Mesh(geo, mat));
  }
  const railLook = (color, opacity) => { const m = new T.MeshStandardMaterial({ color, roughness: .55, metalness: .25, transparent: true, opacity, depthWrite: false, side: T.DoubleSide }); own.push(m); return m; };
  const whiteMat = railLook(0xf1eee6, .24), aluMat = railLook(0xd3d9de, .24);   // 同樣透明度，接頭處才不會一段亮一段暗
  // 直行路線在交會段（離彎出去那條不到 1 m 的地方，前面再多 1 m）用白色板件，其他是鋁擠型
  let J = 0; for (let z = 0; z < 5.2; z += .02) { if (otherDist(0, z, false) > U(1.0)) { J = z + U(.3); break; } }
  const L0 = -U(1.0);
  sweep(profile, aluMat, false, -3, L0); sweep(profile, whiteMat, false, L0, J, true); sweep(profile, aluMat, false, J, 5.2);
  sweep(profile, whiteMat, true, .0001, 5.2, true);                       // 轉彎路線：從分岔點開始（前面跟直行那條是同一段）
  void railMat;
  // 導軌：只標示位置（斷面沒實測）
  const guideMat = metal.clone(); guideMat.transparent = true; guideMat.opacity = .32; guideMat.side = T.DoubleSide; own.push(guideMat);
  sweep([[.257, .78], [.302, .78], [.302, .54], [.257, .54]], guideMat, true, -.40, 1.36);
  sweep([[.248, .78], [.266, .78], [.266, .67], [.248, .67]], guideMat, false, -.40, 1.36);
  box(turnRail, .12 * .52, .025 * .52, .20 * .52, guideMat, .225 * .52, .79 * .52 - .122, -.30 * .52);
  const LINK_Y = detail ? -.42 : -.32, BODY_Y = detail ? -.10 : -.06;
  const bodyLink = box(scene, .23, .06, 1.2, metal, 0, LINK_Y, 0);   // 前後走行部之間的車身連桿（示意；顯示車廂時藏起來）
  // 車廂：在全廠模擬裡（有 vehicle.js 的外殼模型）才做得出來，跟全廠的天車用同一份幾何和材質（不在這裡釋放）
  const canBody = typeof VG !== 'undefined' && typeof MODEL !== 'undefined' && typeof END_X !== 'undefined';
  let showBody = false, bodyG = null;
  function buildBody() {
    const g = new T.Group(), add = (m, x, y, z) => { m.position.set(x, y, z); g.add(m); return m; };
    const capMat = new T.MeshStandardMaterial({ color: 0xf3f4f2, roughness: .45 }); own.push(capMat);
    add(new T.Mesh(VG.capGeo, capMat), 0, 0, 0);
    [1, -1].forEach(k => {
      for (const [geo, m] of [[VG.visorGeo, VG.visorMat], [VG.endPanel, VG.white], [VG.trimGeo, VG.trimMat]]) { const o = add(new T.Mesh(geo, m), k * END_X, 0, 0); if (k < 0) o.rotation.y = Math.PI; }
    });
    const rail = new T.BoxGeometry(2 * (END_X - END_T / 2) + .04, .04, .05), stage = new T.BoxGeometry(1.12, .05, .92); own.push(rail, stage);
    [-1, 1].forEach(k => add(new T.Mesh(rail, VG.gray), 0, BODY_BOT + .02, k * .47));     // 底部連接框
    add(new T.Mesh(stage, VG.gray), 0, -.26, 0);                                            // 側移固定節（貼齊車頂板，原本 -.265 懸空 5 mm）
    add(new T.Mesh(MODEL.near.shift, MODEL.mat), 0, UNIT_DY, 0);                            // 側移＋捲揚單元
    const grip = add(new T.Group(), 0, GRIP_REST, 0); grip.add(new T.Mesh(MODEL.near.grip, MODEL.mat));
    for (const k of [-1, 1]) { const f = new T.Mesh(VG.clawGeo, VG.clawMat); if (k < 0) f.rotation.y = Math.PI; grip.add(f); }
    if (detail) travelRoofParts(g, { own });
    scene.add(g); return g;
  }
  // ---------- 路線播放 ----------
  let progress = 0, playing = false, last = 0, curvedRoute = true, raf = 0, handOverride = null, statusOverride = null, curView = 'iso', userHand = false, handRaf = 0;
  const prog = $('prog'), play = $('play');
  function pose() {
    const q = progress, change = Math.max(0, Math.min(1, (q - .04) / .11));
    p = handOverride != null ? handOverride : curvedRoute ? 1 - change : change; setPose();
    const target = p > .5 ? 1 : 0;
    root.querySelectorAll('[data-hand]').forEach(b => b.classList.toggle('on', Number(b.dataset.hand) === target));
    const center = q < .20 ? -1.6 : -1.6 + (q - .20) / .80 * 6.0;
    const front = path(center + .42 / .52, curvedRoute), rear = path(center - .42 / .52, curvedRoute);
    [front, rear].forEach((v, i) => {
      units[i].position.set(v.x * .52, 0, v.z * .52); units[i].rotation.y = v.a - Math.PI / 2;
      // 換手輪只有碰到導軌才轉：這台走行部在導軌範圍裡，而且手跟這條路線的導軌對得上
      //（下手走彎路 → 貼著彎導軌外側；上手直行 → 貼著直導軌內側），導軌在 +側
      const s = center + (i ? -1 : 1) * .42 / .52, inGuide = s > -.40 && s < 1.36;
      const touch = inGuide && (curvedRoute ? p < .5 : p > .5);
      TM.roll(units[i], center * .52, side => touch && side > 0);
    });
    focusX = (front.x + rear.x) * .26; focusZ = (front.z + rear.z) * .26;
    const dx = front.x - rear.x, dz = front.z - rear.z;
    bodyLink.position.set(focusX, LINK_Y, focusZ); bodyLink.scale.z = Math.hypot(dx, dz) * .52 / 1.2; bodyLink.rotation.y = Math.atan2(dx, dz);
    bodyLink.visible = !showBody;
    const bodyYaw = Math.atan2(-dz, dx);
    units.forEach(u => { let r = bodyYaw - u.rotation.y; r = Math.atan2(Math.sin(r), Math.cos(r)); TM.mountYaw(u, r); });   // 回轉軸承以下固定在車身上：轉回車身方向
    if (bodyG) { bodyG.visible = showBody; bodyG.position.set(focusX, BODY_Y, focusZ); bodyG.rotation.y = bodyYaw; }   // 車廂跟著前後走行部中點、朝行進方向
    const hand = curvedRoute ? '下手' : '上手';
    status.textContent = q < .04 ? '依下一個分岔路線，準備切換至' + hand : q < .15 ? '前後八顆換手輪同步切換至' + hand : q < .20 ? hand + '已完成，尚未進入導軌'
      : center + .60 <= 0 ? hand + '保持到位，進入分岔導軌'
      : curvedRoute ? (center - .60 < R * Math.PI / 2 ? '選擇彎路：維持下手，前後走行部沿彎導軌轉向' : '離開分岔：維持下手，不自動復位')
      : '選擇直路：維持上手，沿直導軌通過分岔';
    if (statusOverride != null) status.textContent = statusOverride;
    render();
  }
  const setPlay = on => { playing = on; play.textContent = on ? '⏸ 暫停' : progress >= 1 ? '↻ 重播路線' : progress > 0 ? '▶ 繼續播放' : '▶ 播放路線'; };
  function tick(now) {
    raf = 0; if (!playing || dead) return;
    progress = Math.min(1, progress + (now - last) / 22000); last = now; prog.value = Math.round(progress * 1000); pose();
    if (progress < 1) raf = requestAnimationFrame(tick); else setPlay(false);
  }
  play.onclick = () => { if (!playing && progress >= 1) progress = 0; setPlay(!playing); last = performance.now(); if (playing && !raf) raf = requestAnimationFrame(tick); };
  $('route').onchange = e => { curvedRoute = e.target.value === 'turn'; progress = 0; prog.value = 0; handOverride = null; userHand = false; statusOverride = null; setPlay(false); pose(); };
  // 點右上角的「上手／下手」直接切換：換手輪座沿斜軌滑過去（0.8 秒）。
  // 已經進導軌（前後走行部在分岔裡）就不能換手；自由操作時，切換手也一起換路線（這個分岔：下手跟彎軌進支線、上手直行）
  const controlsOn = () => $('route').style.display !== 'none';
  const bodyBtn = root.querySelector('[data-body]');
  if (!canBody) bodyBtn.style.display = 'none';
  bodyBtn.onclick = () => { showBody = !showBody; if (showBody && !bodyG) bodyG = buildBody(); bodyBtn.classList.toggle('on', showBody); pose(); };
  root.querySelectorAll('.tdhand i[data-hand]').forEach(b => b.onclick = () => {
    const to = Number(b.dataset.hand), center = progress < .20 ? -1.6 : -1.6 + (progress - .20) / .80 * 6.0;
    if (center + .42 / .52 > -.40) { statusOverride = '已經進入導軌，不能換手（要在進導軌前換好）'; pose(); return; }
    if (playing) setPlay(false);
    if (controlsOn()) { curvedRoute = to === 0; $('route').value = curvedRoute ? 'turn' : 'straight'; }
    userHand = true; statusOverride = to ? '切換成上手：換手輪座沿斜軌往內、往上滑' : '切換成下手：換手輪座沿斜軌往外、往下滑';
    const from = p, t0 = performance.now(); if (handRaf) cancelAnimationFrame(handRaf);
    const step = now => { handRaf = 0; if (dead) return; const u = Math.min(1, (now - t0) / 800), e = u * u * (3 - 2 * u); handOverride = from + (to - from) * e; pose();
      if (u < 1) handRaf = requestAnimationFrame(step); else { statusOverride = to ? '上手：換手輪靠中間、位置高（在彎軌內側）' : '下手：換手輪分到兩邊、位置低（彎軌那側貼在彎軌外側）'; pose(); } };
    handRaf = requestAnimationFrame(step);
  });
  prog.oninput = () => { progress = Number(prog.value) / 1000; setPlay(false); pose(); };
  const setView = v => { curView = v; $('view').value = v; pan.set(0, 0, 0); [yaw, pitch, distance] = v === 'front' ? [0, 0, 1.4] : v === 'top' ? [0, Math.PI / 2 - .001, 2.6] : v === 'side' ? [Math.PI / 2, 0, 2.2] : [.7, .48, 2.5]; };
  $('view').onchange = e => { setView(e.target.value); render(); };
  $('rail').onchange = e => { turnRail.visible = e.target.checked; render(); };

  // ---------- 滑鼠：左鍵拖曳旋轉、右鍵（或 Shift＋左鍵）拖曳平移、滾輪縮放、雙擊回到走行部 ----------
  // 觸控：一指旋轉、兩指平移＋捏合縮放
  const touches = new Map();
  const panBy = (dx, dy) => {
    const dist = distance * (showBody ? 1.8 : 1), k = 2 * Math.tan(camera.fov * Math.PI / 360) * dist / Math.max(1, host.clientHeight);
    camera.updateMatrixWorld();
    const right = new T.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new T.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    pan.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
  };
  host.oncontextmenu = e => e.preventDefault();
  host.onpointerdown = e => {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.button === 1 || e.shiftKey };
    host.setPointerCapture(e.pointerId);
  };
  host.onpointermove = e => {
    if (!drag) return;
    const last = touches.get(e.pointerId);
    if (touches.size >= 2 && last) {                                   // 兩指：平移＋縮放
      const pts = [...touches.values()], d0 = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const now = [...touches.values()], d1 = Math.hypot(now[0].x - now[1].x, now[0].y - now[1].y);
      panBy((e.clientX - last.x) / 2, (e.clientY - last.y) / 2);
      if (d0 > 0 && d1 > 0) distance = Math.min(7, Math.max(.35, distance * d0 / d1));
      render(); return;
    }
    if (last) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (drag.pan) panBy(dx, dy);
    else { yaw -= dx * .008; pitch = Math.max(-1.55, Math.min(1.55, pitch + dy * .008)); }
    drag.x = e.clientX; drag.y = e.clientY; render();
  };
  host.onpointerup = host.onpointercancel = e => { touches.delete(e.pointerId); if (!touches.size) drag = null; };
  host.ondblclick = () => { pan.set(0, 0, 0); render(); };
  const onWheel = e => { e.preventDefault(); distance = Math.min(7, Math.max(.35, distance * Math.exp(e.deltaY * .001))); render(); };
  host.addEventListener('wheel', onWheel, { passive: false });
  const ro = new ResizeObserver(() => { const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); render(); });
  ro.observe(host);

  const showControls = on => { if (!on && playing) setPlay(false); root.querySelectorAll('.tdctl > :not(.tdhand)').forEach(e => e.style.display = on ? '' : 'none'); };
  showControls(opts.controls !== false);
  pose();
  return {
    controls: showControls,
    // 教學章節用：{ view, hand(1 上手～0 下手，null＝照路線自動), route('turn'|'straight'), progress(0～1), status }
    set(o = {}) {
      if (dead) return;
      if (o.view && o.view !== curView) setView(o.view);
      if (o.resetUser) { userHand = false; if (handRaf) { cancelAnimationFrame(handRaf); handRaf = 0; } }
      if (userHand) { pose(); return; }      // 使用者自己點了上手／下手：這一步裡不再被教學蓋掉
      if ('hand' in o) handOverride = o.hand;
      if (o.route) { curvedRoute = o.route === 'turn'; $('route').value = o.route; }
      if (o.progress != null) { progress = o.progress; prog.value = Math.round(progress * 1000); }
      statusOverride = o.status != null ? o.status : null;
      pose();
    },
    dispose() {
      if (dead) return; dead = true; playing = false; if (raf) cancelAnimationFrame(raf);
      ro.disconnect(); host.removeEventListener('wheel', onWheel);
      for (const o of own) o.dispose();
      renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    },
  };
}

;

// ===== e84demo.js =====
// e84demo.js — E84 交握動畫：挑一台正要到機台 Load Port 取放貨的天車，鏡頭跟著它，
//   畫面下方顯示 E84 訊號燈、訊號時序圖和每一步說明；交握那幾步自動放慢，讓人看得清楚。
//   訊號一律從 e84Signals(v)（hmi.js）讀，跟操作介面的 E84 燈號是同一套。

// 兩端 PIO 各 8 個送出（OUT）通道；天車的 OUT 就是機台的 IN，反之亦然。通道順序依 E84 訊號表，實際接腳依廠牌設備為準
const E84_DEMO_SIG = {
  active: [['VALID', '這次交握有效（天車要開始了）'], ['CS_0', '選擇 Load Port（第 1 組）'], ['CS_1', '選擇載台 1（OHT 一般只用 CS_0）'], ['AM_AVBL', '天車可以交握（多用在 AGV）'],
    ['TR_REQ', '請求搬送'], ['BUSY', '天車正在取放（機台不可動作）'], ['COMPT', '搬送完成'], ['CONT', '連續搬送（同一次交握接著做下一筆）']],
  passive: [['L_REQ', '可以放貨（Port 是空的）'], ['U_REQ', '可以取貨（貨在 Port 上）'], ['VA', '天車到站（多用在 AGV，OHT 不用）'], ['READY', '機台準備好，天車可以動作'],
    ['VS_0', '被動端車輛的載台 0（OHT 不用）'], ['VS_1', '被動端車輛的載台 1（OHT 不用）'], ['HO_AVBL', '可以交握（機台正常、光閘沒被擋）'], ['ES', '緊急停止：訊號 ON＝沒有急停，所以平常是亮的；EMO、門互鎖時熄滅']],
};
const E84_DEMO_USED = new Set(['VALID', 'CS_0', 'TR_REQ', 'BUSY', 'COMPT', 'L_REQ', 'U_REQ', 'READY', 'HO_AVBL', 'ES']);
const E84_DEMO_STEPS = [
  ['天車前往機台 Load Port', '天車接到搬運命令，正開往機台的 Load Port。開始交握前，機台端通訊器要先是待命的燈號：Load Port 在 Auto 模式時，INPUTS 的 7（HO_AVBL）、8（ES）和 PWR 三顆亮著，其他都暗（READY 也是暗的）。只亮 ES、PWR 代表 Load Port 在 Manual；只亮 PWR 代表 EMO、門或 Robot 互鎖有問題，天車到了也不能取放。'],
  ['確認 HO_AVBL', 'HO_AVBL＝機台告訴天車「現在可以交握」。機台異常或 Load Port 前的光閘被擋到時是 OFF，天車只能等，等到逾時就放棄這次取放。'],
  ['天車：CS_0 ＋ VALID', '天車送出 CS_0（選擇這個 Port）和 VALID（這次交握有效，我要開始了）。'],
  ['機台：L_REQ／U_REQ', '機台回覆：放貨時送 L_REQ（Port 是空的，可以放）；取貨時送 U_REQ（貨在 Port 上，可以取）。'],
  ['天車：TR_REQ', '天車送出 TR_REQ：請求開始搬送。'],
  ['機台：READY', '機台收到 TR_REQ、確認 Load Port 準備好，送出 READY（INPUTS 4 亮起來）：天車可以開始動作。'],
  ['天車：BUSY（取放動作）', '天車送出 BUSY 後開始動作：防墜板收回（放貨時車上有貨，防墜是伸出托住的；取貨時空車，防墜本來就收合）→ 捲揚下降 → 夾爪放開（放貨）或夾住（取貨）。BUSY 期間機台不能動 Load Port。'],
  ['機台：L_REQ／U_REQ 關', '機台的在席感測器確認 FOUP 已經放上（或已經被取走），把 L_REQ／U_REQ 關掉。天車捲揚上升。'],
  ['天車：BUSY、TR_REQ 關 → COMPT', '捲揚回到原點：天車關掉 BUSY 和 TR_REQ，送出 COMPT（搬送完成）。'],
  ['機台：READY 關', '機台收到 COMPT，確認完成，把 READY 關掉。機台端通訊器回到待命燈號（HO_AVBL、ES、PWR）。'],
  ['天車：VALID、COMPT、CS_0 關', '天車關掉 VALID、COMPT、CS_0，這次交握結束。取貨的話防墜板揮出托住 FOUP；放貨後車上沒貨，防墜維持收合。天車離開去做下一件事。'],
];
// 每一步的模擬速度：交握訊號那幾步很快（實際不到 1 秒），放很慢；取放動作用一般速度
const E84_DEMO_SPEED = [2, 0.5, 0.12, 0.12, 0.12, 0.12, 0.8, 0.8, 0.15, 0.15, 0.6];

let e84Demo = null;     // { v, port, op, step, samples:[{S,step}], prevSpeed, prevFollow, done }

function e84DemoPort(v) {
  if (!v.job) return null;
  if (v.state === 'toPick' || (v.op === 'pick' && TRANSFERRING.includes(v.state))) return v.job.from;
  if (v.state === 'toDrop' || (v.op === 'drop' && TRANSFERRING.includes(v.state))) return v.job.to;
  return null;
}
function e84DemoPick() {
  let best = null, bd = Infinity;
  for (const v of vehicles) {
    if (v.fault || v.manual || v.offline || v.noComm || !(v.state === 'toPick' || v.state === 'toDrop')) continue;
    const p = e84DemoPort(v); if (!p || p.owner.type !== 'machine' || !hoAvbl(p)) continue;
    const f = frameAt(p.seg, p.d), d = Math.hypot(v.group.position.x - f.x, v.group.position.z - f.z);
    const score = d < 8 ? 1000 + d : d;                         // 太近的看不到接近過程，排後面
    if (score < bd) { bd = score; best = v; }
  }
  return best;
}
function e84DemoStepOf(v, S) {
  const st = v.state;
  if (st === 'toPick' || st === 'toDrop') return 0;
  if (st === 'e84') return !S.HO_AVBL ? 1 : 2 + Math.min(3, Math.floor(v.timer / E84_TIME * 4));   // READY 現場是提早亮的，所以照交握進度判斷
  if (st === 'e84end') return S.READY ? 8 : 9;
  if (st === 'raise' || st === 'shiftIn') return 7;
  if (st === 'guardClose') return 10;
  return 6;
}
function e84DemoSetSpeed(x) {
  speed = x;
  const sv = document.getElementById('speedVal'); if (sv) sv.textContent = `${x}x（動畫）`;
}
function startE84Demo() {
  if (e84Demo) stopE84Demo(true);
  e84Demo = { v: null, port: null, op: null, step: -1, samples: [], prevSpeed: speed, prevFollow: followed, done: false, waitT: 0, note: '' };
  if (paused && typeof $ === 'function' && $('btnPause')) $('btnPause').click();
  e84DemoBuild();
  e84DemoAttach(e84DemoPick());
}
function e84DemoAttach(v) {
  const D = e84Demo; if (!D) return;
  if (!v) { D.note = '正在等一台天車接到機台的取放貨任務…'; e84DemoRender(); return; }
  D.v = v; D.port = e84DemoPort(v); D.op = v.state === 'toPick' ? 'pick' : 'drop'; D.step = -1; D.samples = []; D.done = false; D.note = '';
  setFollow(v);
  // 鏡頭慢慢拉近到天車斜後上方（walk.js 的 orbitFly，飛的途中一路追著車）
  v.group.getWorldPosition(tmp); tmp.y -= 1.5;
  const off = new THREE.Vector3(6, 3.2, 6);
  orbitFly(tmp.clone().add(off), tmp.clone(), v, off);
  e84DemoRender();
}
function stopE84Demo(silent) {
  const D = e84Demo; if (!D) return;
  e84Demo = null;
  speed = D.prevSpeed; const s = document.getElementById('speed'); if (s) s.value = speed;
  const sv = document.getElementById('speedVal'); if (sv) sv.textContent = speed + 'x';
  if (!silent) setFollow(D.prevFollow && vehicles.includes(D.prevFollow) ? D.prevFollow : null);
  const el = document.getElementById('e84Demo'); if (el) el.style.display = 'none';
}
// 每一幀（main.js）呼叫
function e84DemoTick() {
  const D = e84Demo; if (!D) return;
  if (!D.v) {                                                     // 還在等適合的車
    D.waitT += 1; if (D.waitT % 30 === 0) e84DemoAttach(e84DemoPick());
    e84DemoSetSpeed(4); return;
  }
  if (D.done) return;
  const v = D.v;
  if (v.fault || v.manual || v.offline) { D.note = '這台天車發生異常／被切手動，動畫中止。可以按「換一台再看」。'; D.done = true; e84DemoFinish(); return; }
  const p = e84DemoPort(v);
  if (D.step >= 6 && !TRANSFERRING.includes(v.state)) { D.step = 10; D.done = true; e84DemoFinish(); return; }   // 交握結束、天車離開
  if (p !== D.port) {
    if (D.step <= 0) { D.port = p; if (!p || p.owner.type !== 'machine') { e84DemoAttach(e84DemoPick()); return; } }   // 任務被改掉：換一台
    else { D.note = '交握中斷（機台逾時或任務取消）。'; D.done = true; e84DemoFinish(); return; }
  }
  const { S } = e84Signals(v), step = e84DemoStepOf(v, S);
  if (step < D.step && D.step >= 2 && step <= 1) { D.note = '交握被中斷（HO_AVBL 變 OFF），天車重新等待。'; }
  D.step = step;
  if (step >= 1) D.samples.push({ S: Object.assign({}, S), step });
  if (D.samples.length > 4000) D.samples.splice(0, D.samples.length - 4000);
  e84DemoSetSpeed(E84_DEMO_SPEED[step]);
  e84DemoRender();
}
function e84DemoFinish() {
  const D = e84Demo; if (!D) return;
  speed = D.prevSpeed; const s = document.getElementById('speed'); if (s) s.value = speed;
  const sv = document.getElementById('speedVal'); if (sv) sv.textContent = speed + 'x';
  e84DemoRender();
}

// ---------- 畫面 ----------
function e84DemoBuild() {
  let el = document.getElementById('e84Demo');
  if (!el) {
    el = document.createElement('div'); el.id = 'e84Demo'; document.body.appendChild(el);
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-e84d]'); if (!b) return;
      if (b.dataset.e84d === 'close') stopE84Demo();
      if (b.dataset.e84d === 'again' && e84Demo) { e84Demo.v = null; e84Demo.waitT = 0; e84DemoAttach(e84DemoPick()); }
    });
  }
  el.style.display = 'block';
}
function e84DemoRender() {
  const D = e84Demo, el = document.getElementById('e84Demo'); if (!D || !el) return;
  // 交握結束後天車已經離開（換了任務），燈號停在最後一刻；不然會讀到下一個 Port 的訊號（HO_AVBL 誤顯示 OFF）
  const v = D.v, S = D.done && D.samples.length ? D.samples[D.samples.length - 1].S : v ? e84Signals(v).S : {}, step = Math.max(0, D.step);
  const reqOn = n => (D.op === 'pick' ? n !== 'L_REQ' : n !== 'U_REQ');          // 這次用得到的 REQ
  // 兩顆 PIO 畫成實際 E84 光通訊器（Optical Transceiver）的面板：黑色方形外殼，左排 OUTPUTS 1～8＋GO、右排 INPUTS 1～8＋PWR，
  //   燈號亮在編號方框裡（紅點）。接腳照 DB-25 表：機台端 INPUTS 是機台送出的訊號（L_REQ…ES）、OUTPUTS 是收到的天車訊號（VALID…CONT）；
  //   天車端剛好相反。GO＝兩顆對準、光通訊建立；PWR＝通訊器有電。ES 訊號 ON＝沒有急停，所以平常是亮的
  const used = n => E84_DEMO_USED.has(n) && (n === 'L_REQ' || n === 'U_REQ' ? reqOn(n) : true);
  const go = !!(v && !D.done && e84Signals(v).p);                          // 天車停在 Port 上方、兩顆對準
  const ledOn = n => n === 'GO' ? go : n === 'PWR' ? true : !!(v && S[n]);
  const tipOf = n => ((E84_DEMO_SIG.active.concat(E84_DEMO_SIG.passive).find(x => x[0] === n) || [])[1] || '') + (E84_DEMO_USED.has(n) ? '' : '（這個模擬沒有用到）');
  const device = (title, outs, ins, isEq, uid) => {
    const box = (x, y, num, on, tip, w = 15) => `<g><title>${tip}</title><rect x="${x}" y="${y}" width="${w}" height="12" rx="1" fill="#0b0c0e" stroke="#e5e7eb" stroke-width=".9"/>`
      + (on ? `<circle cx="${x + w / 2}" cy="${y + 6}" r="3.6" fill="#ff2a2a" filter="url(#gl${uid})"/>` : `<text x="${x + w / 2}" y="${y + 9}" class="bn">${num}</text>`) + '</g>';
    const rowY = i => 48 + i * 16;
    const rows = outs.map(([o], i) => {
      const y = rowY(i), n2 = ins[i][0], oOn = ledOn(o), iOn = ledOn(n2);
      return box(97, y, i + 1, oOn, `OUTPUTS ${i + 1}：${o}，${tipOf(o)}`) + box(166, y, i + 1, iOn, `INPUTS ${i + 1}：${n2}，${tipOf(n2)}`)
        + `<text x="66" y="${y + 9}" class="nm l ${oOn ? 'on' : ''} ${used(o) ? '' : 'un'}"><title>${tipOf(o)}</title>${o}</text>`
        + `<text x="216" y="${y + 9}" class="nm ${iOn ? 'on' : ''} ${used(n2) ? '' : 'un'}"><title>${tipOf(n2)}</title>${n2}</text>`;
    }).join('');
    const gy = rowY(8) + 6;
    const extra = box(97, gy, 'GO', ledOn('GO'), 'GO：兩顆通訊器對準、光通訊建立', 19) + box(164, gy, 'PWR', true, 'PWR：通訊器有電', 21)
      + `<text x="66" y="${gy + 9}" class="nm l ${go ? 'on' : ''}">GO</text><text x="216" y="${gy + 9}" class="nm on">PWR</text>`;
    const svg = `<svg viewBox="0 0 282 232" class="pio-svg" role="img" aria-label="${title}">
      <defs><linearGradient id="bg${uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a2d32"/><stop offset="1" stop-color="#111214"/></linearGradient>
        <filter id="gl${uid}" x="-150%" y="-150%" width="400%" height="400%"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
      <rect x="74" y="14" width="134" height="208" rx="9" fill="url(#bg${uid})" stroke="#000" stroke-width="1.4"/>
      ${[[80, 20], [202, 20], [80, 216], [202, 216]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.6" fill="#050506" stroke="#3a3d42"/>`).join('')}
      <text x="141" y="34" class="ttl">E84 OPTICAL TRANSCEIVER</text>
      <text x="117" y="112" class="vt" transform="rotate(90 117 112)">OUTPUTS</text>
      <text x="153" y="112" class="vt" transform="rotate(90 153 112)">INPUTS</text>
      ${rows}${extra}
    </svg>`;
    // 機台端：照現場文件的判讀方式提示（Load Port 空的、在 Online 時）
    const ho = ledOn('HO_AVBL'), es = ledOn('ES');
    const hint = isEq ? `<div class="pio-3t">${ho && es ? 'HO_AVBL、ES、PWR 都亮：Auto 模式正常' : es ? '只亮 ES、PWR：Load Port 在 Manual（不是的話：查 LP 安全感測器、連線、線材）' : '只亮 PWR：查 EMO、機台門互鎖、Robot 互鎖'}</div>` : '';
    return `<div class="pio-dev2"><div class="pio-hd">${title}</div>${svg}${hint}</div>`;
  };
  const R = D.op === 'pick' ? 'U_REQ' : 'L_REQ';
  const ladder = [['r', 'VALID、CS_0 ON', 2], ['l', `${R} ON`, 3], ['r', 'TR_REQ ON', 4], ['l', 'READY ON', 5], ['r', 'BUSY ON', 6],
    ['a', D.op === 'pick' ? '捲揚下降、夾取 FOUP' : '捲揚下降、FOUP 放置', 6], ['l', `${R} OFF`, 7], ['r', 'BUSY、TR_REQ OFF・COMPT ON', 8], ['l', 'READY OFF', 9], ['r', 'VALID、CS_0、COMPT OFF', 10]]
    .map(([d, t, s]) => `<div class="lr ${d} ${s < step || (D.done && step >= 10) ? 'done' : s === step ? 'cur' : ''}"><span>${t}</span>${d === 'a' ? '' : '<b></b>'}</div>`).join('');
  const head = v ? `${v.id} → ${D.port ? D.port.name : '—'}（${D.op === 'pick' ? '取貨' : '放貨'}）` : '尋找天車中…';
  const [title, text] = E84_DEMO_STEPS[step];
  const html = `<div class="hd"><span>🤝 E84 交握動畫｜${head}</span>
      <span class="sp">${D.done ? '' : `模擬速度 ${speed}x`}</span>
      <button data-e84d="again">換一台再看</button><button data-e84d="close">✕ 結束</button></div>
    <div class="bd">
      <div class="col">${device('天車端（主動端 Active）', E84_DEMO_SIG.passive, E84_DEMO_SIG.active, false, 'a')}</div>
      <div class="col">${device('機台端（被動端 Passive）', E84_DEMO_SIG.active, E84_DEMO_SIG.passive, true, 'p')}</div>
      <div class="col wide">
        <div class="now"><b>${D.done && step >= 10 ? '✔ 交握完成' : step === 1 ? `等待：${title}` : `第 ${step === 0 ? 1 : step} 步：${title}`}</b><p>${D.note || text}</p></div>
        <canvas width="460" height="150"></canvas>
        <div class="mut pn">兩顆通訊器用紅外光對射。機台端：INPUTS 是機台自己送出的訊號、OUTPUTS 是收到的天車訊號；天車端剛好相反。方框裡紅點亮＝訊號 ON（ES 平常就亮）；GO＝兩顆對準、PWR＝有電。灰字的通道 OHT 用不到。</div>
      </div>
      <div class="steps ladder"><div class="lh"><span>OHT 天車</span><span>Load Port</span></div>${ladder}</div>
    </div>`;
  // 只換文字區，canvas 保留（避免閃爍）
  if (!el.dataset.built) { el.innerHTML = html; el.dataset.built = '1'; }
  else {
    const tmpEl = document.createElement('div'); tmpEl.innerHTML = html;
    el.querySelector('.hd').replaceWith(tmpEl.querySelector('.hd'));
    const cols = el.querySelectorAll('.bd > .col'), ncols = tmpEl.querySelectorAll('.bd > .col');
    cols[0].replaceWith(ncols[0]); cols[1].replaceWith(ncols[1]);
    el.querySelector('.now').replaceWith(tmpEl.querySelector('.now'));
    el.querySelector('.steps').replaceWith(tmpEl.querySelector('.steps'));
  }
  e84DemoWave(el.querySelector('canvas'));
}
// 訊號時序圖：橫軸是播放順序（放慢的步驟自然拉得比較寬），每條訊號一列
function e84DemoWave(cv) {
  const D = e84Demo; if (!cv || !D) return;
  if (cv.clientWidth && cv.width !== Math.round(cv.clientWidth)) cv.width = Math.round(cv.clientWidth);   // 依實際寬度畫，避免拉伸模糊
  const cx = cv.getContext('2d'), W = cv.width, Hc = cv.height;
  const rows = ['CS_0', 'VALID', D.op === 'pick' ? 'U_REQ' : 'L_REQ', 'TR_REQ', 'READY', 'BUSY', 'COMPT', 'HO_AVBL'];
  const act = new Set(['CS_0', 'VALID', 'TR_REQ', 'BUSY', 'COMPT']);
  const LW = 62, rh = (Hc - 8) / rows.length, n = D.samples.length;
  cx.clearRect(0, 0, W, Hc);
  cx.font = '10px ui-monospace, monospace'; cx.textBaseline = 'middle';
  rows.forEach((r, i) => {
    const y0 = 4 + i * rh;
    cx.fillStyle = act.has(r) ? '#38bdf8' : '#fbbf24'; cx.fillText(r, 2, y0 + rh / 2);
    cx.strokeStyle = 'rgba(148,163,184,.25)'; cx.beginPath(); cx.moveTo(LW, y0 + rh - 1); cx.lineTo(W, y0 + rh - 1); cx.stroke();
    if (!n) return;
    cx.strokeStyle = act.has(r) ? '#38bdf8' : '#fbbf24'; cx.lineWidth = 1.6; cx.beginPath();
    for (let k = 0; k < n; k++) {
      const x = LW + (W - LW - 4) * (k / Math.max(1, n - 1)), on = D.samples[k].S[r];
      const y = on ? y0 + 3 : y0 + rh - 3;
      if (k === 0) cx.moveTo(x, y); else {
        const prevOn = D.samples[k - 1].S[r]; if (prevOn !== on) cx.lineTo(x, prevOn ? y0 + 3 : y0 + rh - 3);
        cx.lineTo(x, y);
      }
    }
    cx.stroke(); cx.lineWidth = 1;
  });
}

// ---------- 3D：機台端 PIO 的燈號（每幀，main.js 呼叫） ----------
//   Load Port 端：綠＝HO_AVBL ON 待命、紅閃＝OFF；交握中青色閃，訊號一變就亮一下
//   天車端 PIO 在夾爪單元裡面看不到，也不畫兩顆之間的光束
function pioVisuals(t) {
  const blink = 0.5 + 0.5 * Math.sin(t * 16);
  for (const p of ports) if (p.pioLed) {
    const ok = hoAvbl(p); setLed(p.pioLed, ok ? C.green : C.red, ok ? 0.55 : 0.3 + 1.2 * blink);
    if (p.pio3) { setLed(p.pio3[0], C.red, 1.3); setLed(p.pio3[1], C.red, ok ? 1.3 : 0); setLed(p.pio3[2], C.red, 0); }   // READY：交握時收到 TR_REQ 才亮（下面天車迴圈設定）
  }
  for (const v of vehicles) {
    let on = false;
    if (v.job && v.state !== 'guardClose' && TRANSFERRING.includes(v.state)) {
      const p = transferPort(v);
      if (p && p.pioLed) {
        const { S } = e84Signals(v);
        if (S.VALID || S.CS_0) {
          on = true;
          const key = Object.values(S).join('');
          if (key !== v.pioKey) { v.pioKey = key; v.pioFlash = 1; }
          v.pioFlash = Math.max(0, (v.pioFlash || 0) - 0.035);
          setLed(p.pioLed, C.cyan, 0.7 + 0.5 * blink + 1.6 * v.pioFlash);
          if (p.pio3) setLed(p.pio3[2], C.red, S.READY ? 1.3 : 0);
        }
      }
    }
    if (!on) v.pioKey = null;
  }
}

;

// ===== event_log.js =====
// Per-vehicle in-memory event journal. Only transitions are recorded.
const EVENT_TYPES = ['全部','警報','命令','走行','機構','PIO','操作','通訊','修改'];
const EVENT_LIMIT = 5000, EVENT_PAGE = 100;
let eventSeq = 0, eventQuery = '', eventPage = 0, eventFrom = '', eventTo = '';
const eventPrevious = new WeakMap();
function eventAdd(v, type, message, extra = {}) {
  if (!v) return;
  const rows = v.eventJournal || (v.eventJournal = []);
  const row = {seq:++eventSeq, time:simTime, type, message, ...extra};
  rows.push(row); if (rows.length > EVENT_LIMIT) rows.splice(0, rows.length-EVENT_LIMIT);
  return row;
}
function eventSample(v) {
  const j = v.job, p = eventPrevious.get(v), sig = e84Signals(v), m = v.man || {};
  const active = k => m[k] !== undefined && (k !== 'jog' || m[k] > 0);
  const n = {job:j?.id, route:j ? `${j.foup.id}：${j.from.name} → ${j.to.name}`:'', state:v.state, moving:v.v > .05, carry:v.carry?.id, mode:!!v.manual, offline:!!v.offline, estop:!!v.estop, ap:v.ap?.id || v.nextAp?.id || '', lost:!!v.noComm, port:sig.p?.name || '', signals:sig.S, home:!!v.homing, hold:m.hold ? `${m.hold.ax}:${m.hold.dir}`:'', detail:v.detailMove ? `${v.detailMove.ax}:${v.detailMove.dir}`:'', hand:v.handSw ? `${v.handSw.which}:${v.handSw.to}`:'', servo:{...v.servo}, axes:Object.fromEntries(['hoist','shift','claw','guard','jog'].map(k=>[k,active(k)?m[k]:null]))};
  // Jog remaining distance changes continuously: record only start/stop.
  n.axes.jog = n.axes.jog !== null ? true : null;
  eventPrevious.set(v,n);
  if (!p) {eventAdd(v,'操作','模擬車輛初始化'); return;}
  const add=(t,s)=>eventAdd(v,t,s);
  if(n.job!==p.job){if(p.job!=null)add('命令',`命令 ${p.job} 結束或取消：${p.route}`); if(n.job!=null)add('命令',`接收命令 ${n.job}：${n.route}`);}
  else if(n.route!==p.route && n.job!=null)add('命令',`命令 ${n.job} 改派：${n.route}`);
  if(n.state!==p.state)add(['idle','toPick','toDrop','toMaint'].includes(n.state)?'走行':n.state.startsWith('e84')?'PIO':'機構',`${STATE_TXT[p.state]||p.state} → ${STATE_TXT[n.state]||n.state}`);
  if(n.moving!==p.moving)add('走行',n.moving?'開始走行':'停止走行');
  if(n.carry!==p.carry)add('機構',n.carry?`FOUP 在席：${n.carry}`:`FOUP 離席：${p.carry}`);
  for(const [k,a,b] of [['mode','手動','自動'],['offline','下線','上線'],['estop','緊急停止','解除急停'],['home','開始全軸歸原點','全軸歸原點程序結束']])if(n[k]!==p[k])add('操作',n[k]?a:b);
  if(n.lost!==p.lost)add('通訊',n.lost?'通訊中斷':'恢復通訊');
  if(n.ap!==p.ap && n.ap)add('通訊',`AP／閘道器：${p.ap||'無'} → ${n.ap}`);
  if(n.port!==p.port)add('PIO',n.port?`開始監控 ${n.port}`:`結束監控 ${p.port}`);
  for(const [k,val] of Object.entries(n.signals))if((n.port||p.port)&&val!==p.signals[k])add('PIO',`${n.port||p.port} ${k} ${val?'ON':'OFF'}`);
  for(const k of ['hold','detail','hand'])if(n[k]!==p[k])add('機構',`${({hold:'寸動',detail:'相對移動',hand:'山形換手'})[k]} ${n[k]?'開始 '+n[k]:'結束 '+p[k]}`);
  for(const k of Object.keys(n.axes))if(n.axes[k]!==p.axes[k])add('機構',`${AXIS_NAME[k]||({guard:'防墜',jog:'走行寸動'})[k]||k} ${n.axes[k]===null?'動作結束':'目標 '+n.axes[k]}`);
  for(const k of Object.keys(n.servo))if(n.servo[k]!==p.servo[k])add('操作',`${AXIS_NAME[k]||k} 伺服 ${n.servo[k]?'ON':'OFF'}`);
}
// 效能：每個計算小步驟都會呼叫。車子不在取放貨／E84 時，先用一串簡單的「狀態指紋」比對，
// 沒變就跳過（不讀 E84 訊號、不建立物件）；有變或正在取放貨才做完整比對。記錄內容和原本一樣。
function eventKey(v){
  const j=v.job, m=v.man||{}, s=v.servo||{}, d=v.detailMove, h=v.handSw;
  return (j?j.id+'>'+j.foup.id+j.from.name+j.to.name:'')+'|'+v.state+'|'+(v.v>.05?1:0)+'|'+(v.carry?v.carry.id:'')+'|'+(v.manual?1:0)+(v.offline?1:0)+(v.estop?1:0)+(v.noComm?1:0)+(v.homing?1:0)
    +'|'+((v.ap&&v.ap.id)||(v.nextAp&&v.nextAp.id)||'')+'|'+(m.hold?m.hold.ax+m.hold.dir:'')+'|'+(d?d.ax+d.dir:'')+'|'+(h?h.which+h.to:'')
    +'|'+(s.walk?1:0)+(s.hoist?1:0)+(s.shift?1:0)+(s.rot?1:0)+(s.claw?1:0)+'|'+m.hoist+','+m.shift+','+m.claw+','+m.guard+','+(m.jog?1:0);
}
function eventTick(){
  for(const v of vehicles){
    const p=eventPrevious.get(v), busy=!p||p.port||v.state==='e84'||v.state==='e84end'||TRANSFERRING.includes(v.state);
    if(!busy){const k=eventKey(v); if(k===v.evKey)continue; v.evKey=k;} else v.evKey=null;
    eventSample(v);
  }
}
function eventEscape(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function eventTime(s){if(!s)return null; const a=s.split(':'); return a.length===3&&a.every(x=>/^\d+$/.test(x))&&+a[1]<60&&+a[2]<60?+a[0]*3600+ +a[1]*60+ +a[2]:null;}
function eventFiltered(v){const q=eventQuery.toLowerCase(), from=eventTime(eventFrom), to=eventTime(eventTo);return (v.eventJournal||[]).filter(r=>(hmiLogFilter==='all'||r.type===hmiLogFilter||r.level===hmiLogFilter)&&(!q||`${r.message} ${r.type} ${r.level||''}`.toLowerCase().includes(q))&&(from===null||r.time>=from)&&(to===null||r.time<to+1)).reverse();}
function eventExport(v, csv){const rows=eventFiltered(v).reverse(), quote=x=>'"'+String(x??'').replace(/"/g,'""')+'"'; const table=[['車號','模擬時間','類型','等級','內容','結束時間'],...rows.map(r=>[v.id,fmt(r.time),r.type,r.level||'',r.message,r.end==null?'':fmt(r.end)])];const body=csv?'\uFEFF'+table.map(r=>r.map(quote).join(',')).join('\r\n'):table.map(r=>r.join('\t')).join('\n');const url=URL.createObjectURL(new Blob([body],{type:csv?'text/csv;charset=utf-8':'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`${v.id}-events.${csv?'csv':'log'}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}

;

// ===== main.js =====
// main.js — 每幀的視覺更新（燈號）與主迴圈

// ================== 視覺更新 ==================
const C = { red: new THREE.Color(0xef4444), off: new THREE.Color(0x000000), green: new THREE.Color(0x22c55e), amber: new THREE.Color(0xf59e0b), blue: new THREE.Color(0x3b82f6), cyan: new THREE.Color(0x22d3ee), purple: new THREE.Color(0xa855f7), white: new THREE.Color(0xe5e7eb) };
function setLed(m, c, k) { m.emissive.copy(c); m.emissiveIntensity = k; }
function updateVisuals(t) {
  const pulse = 0.55 + 0.45 * Math.sin(t * 6);
  for (const p of ports) {
    const f = p.foup;
    if (p.lcLeds) {                                                          // 光閘燈條：平常綠、被遮斷紅（閃）
      const blocked = p.curtain > simTime;
      for (const l of p.lcLeds) setLed(l, blocked ? C.red : C.green, blocked ? 1.6 * pulse + 0.4 : 0.9);
    }
    if (p.owner.down || p.seg.blocked) setLed(p.ledMat, C.red, 1.4 * pulse);     // 機台當機／區段封鎖：紅燈閃
    else if (p.e84) setLed(p.ledMat, C.cyan, 1.8 * (0.5 + 0.5 * Math.sin(t * 14)));   // E84 交握中：青燈快閃
    else if (p.reserved && !f) setLed(p.ledMat, C.blue, 1.2);
    else if (!f) setLed(p.ledMat, C.off, 0);
    else if (['docking','processing','undocking'].includes(f.state)) setLed(p.ledMat, C.green, 1.1);
    else if (f.state === 'ready' || f.state === 'lifterWait') setLed(p.ledMat, C.amber, 1.4 * pulse);
    else if (f.state === 'ntbOut') setLed(p.ledMat, C.amber, 1.4 * pulse);
    else if (f.state === 'lifterOut') setLed(p.ledMat, C.cyan, 1.1);                 // 放上 Lifter LD：等輸送段接走
    else if (f.state === 'buffered') setLed(p.ledMat, C.purple, 1.2);
    else setLed(p.ledMat, C.off, 0);
  }
  ledBanks.forEach(b => b.sync());                                   // 合併後的指示燈寫回顏色
  for (const m of machines) {
    const run = m.ports.some(p => p.foup && ['docking','processing','undocking'].includes(p.foup.state));
    const wait = m.ports.some(p => p.foup && p.foup.state === 'ready');
    if (m.down) { m.lights[0].emissiveIntensity = 1.8 * pulse; m.lights[1].emissiveIntensity = m.lights[2].emissiveIntensity = 0.05; continue; }  // 當機：紅燈閃
    m.lights[2].emissiveIntensity = run ? 1.6 : 0.05;
    m.lights[1].emissiveIntensity = wait ? 1.6 * pulse : 0.05;
    m.lights[0].emissiveIntensity = (!run && !wait) ? 0.9 : 0.05;
  }
  const cam = camera.position;
  if (xray) {                                                          // 透視：離鏡頭最近的幾台（和跟隨中的車）走行部用精細版
    const near = vehicles.map(v => [v === followed ? -1 : cam.distanceTo(v.group.position), v]).filter(q => q[0] < FINE_TRAVEL.dist).sort((a, b) => a[0] - b[0]).slice(0, FINE_TRAVEL.max);
    for (const v of vehicles) v.fineNear = false;
    for (const q of near) q[1].fineNear = true;
  }
  vehicles.forEach((v, i) => {
    // 近的畫完整細節，遠的只畫簡化外形（被跟隨的車和透視模式一律完整）
    const near = xray || v === followed || cam.distanceTo(v.group.position) < GFX.lod;
    placeVehicle(v, near); v.group.visible = near;
    const lamp = vehicleLamp(v, t);
    const ledC = C[lamp.color], ledK = lamp.intensity;
    const lt = v.id + (v.job && v.job.pri ? ' ' + PRI_NAME[v.job.pri] : '');   // 名牌：載急件／特急的車標出來
    if (v.labelText !== lt) { v.labelText = lt; v.label.userData.draw(lt); }
    if (near) {
      v.topMat.emissiveIntensity = v === followed ? 0.45 : 0;
      setLed(v.ledMat, ledC, ledK);
      VP.hide(i);
    } else {
      VP.set(i, v);
      VP.led.setColorAt(i, VP.c.copy(ledC).multiplyScalar(Math.min(1.2, 0.3 + ledK * 0.55)));
    }
  });
  VP.finish(vehicles.length);
  updateFoupInstances();
  updateMaintVisuals(t);
  curtainTick(t);
  updateCommVisuals(t);
}
// 機台名牌：只在鏡頭附近顯示（每 0.3 秒判斷一次）
let labelT = 0;
function updateLabelLod(dt) {
  labelT += dt; if (labelT < 0.3) return; labelT = 0;
  const cam = camera.position;
  for (const l of machineLabels) l.visible = showLabels && cam.distanceTo(l.userData.wp) < 55;
}


// ================== 主迴圈 ==================
const clock = new THREE.Clock();
let uiT = 0, dispT = 0;
const tmp = new THREE.Vector3();
// 畫質：限制每秒畫面數、陰影更新頻率、量 FPS（「自動」太慢時往下降一級）
let gfxFrame = 0, gfxLast = 0, fpsN = 0, fpsT = 0, fpsLow = 0;
// 閒置時降速：15 秒沒有滑鼠、鍵盤、觸控 → 模擬執行中每秒 20 張、暫停中每秒 5 張；一有操作馬上恢復
function idleFps(now) {
  if (!IDLE.on || now - IDLE.last < IDLE.ms) return 0;
  if (GFX.pref === 'high' || GFX.pref === 'real') return 0;   // 自己選「高」「擬真」：不限制 FPS（上限就是螢幕的更新率）
  if (walkOn || TOUR.on || e84Demo) return 0;          // 導覽、人員視角、E84 動畫時不降
  return paused ? 5 : 20;
}
function gfxTick(now) {
  const L = GFX_LEVELS[GFX.level], cap = Math.min(L.fps || 999, idleFps(now) || 999);
  const iv = cap < 999 ? 1000 / cap : 0;
  if (iv && now - gfxLast < iv - 2) return false;                          // 省電最多 30 FPS；閒置時再往下降
  gfxLast = iv ? Math.max(gfxLast + iv, now - iv) : now;                   // 用固定間隔往前推，平均剛好是上限（不會因為螢幕更新率對不齊掉成一半）
  gfxFrame++; if (!fpsT) fpsT = now;
  const every = REALX.on ? REAL_TIERS[REALX.tier].every : L.every;
  renderer.shadowMap.needsUpdate = every > 0 && gfxFrame % every === 0;
  if (renderer.shadowMap.needsUpdate) fitShadow();
  fpsN++; if (now - fpsT >= 1000) {
    GFX.fps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now;
    const el = document.getElementById('gfxFps'); if (el) el.textContent = `${GFX.fps} FPS（${REALX.on ? '擬真・' + REAL_TIERS[REALX.tier].name : GFX_LEVELS[GFX.level].name}${idleFps(now) ? '・閒置' : ''}）`;
    if (!idleFps(now) && REALX.on) REALX.tune(now, GFX.fps);                // 擬真的細緻度：依實際速度調整（realistic.js）
    // 自動：開場 5 秒後，連續 4 秒低於 25 FPS 就降一級（只降不升，避免一直跳）
    if (GFX.pref === 'auto' && now > 5000 && GFX.level !== 'low' && !document.hidden && !idleFps(now) && GFX.fps < 25) {   // 閒置降速時不算卡
      if (++fpsLow >= 4) { fpsLow = 0; const nx = GFX.level === 'high' ? 'mid' : 'low'; applyGfx(nx, `🖥 畫面太卡（${GFX.fps} FPS），畫質自動降為「${GFX_LEVELS[nx].name}」`); }
    } else fpsLow = 0;
  }
  return true;
}
function loop(now) {
  requestAnimationFrame(loop);
  if (!gfxTick(now || performance.now())) return;
  const t0 = performance.now(), dt = Math.min(clock.getDelta(), 0.1);
  if (!paused) {
    const sd = dt * speed, n = Math.max(1, Math.ceil(sd / 0.04)), h = sd / n;
    for (let i = 0; i < n; i++) {
      simTime += h; stepPorts(h); ntbTick(h); lifterTick(h); stepVehicles(h); commTick(h); hmiTick(h); eventTick();
      dispT += h; if (dispT >= 0.5) { dispT = 0; dispatch(); }
    }
  }
  lifterFrame(paused ? 0 : dt * speed, dt);                        // Lifter 操作箱的按鈕、手動操作（lifter_station.js）
  if (e84Demo) e84DemoTick();
  pioVisuals(clock.elapsedTime);                                   // 機台端 E84 PIO 燈號（要在 updateVisuals 前，燈號一起寫回）
  updateVisuals(clock.elapsedTime);
  mtlAdminTick(dt);
  mtlScreens(dt);                                                       // 維修區控制箱的 MTL 觸控螢幕
  alarmTick(paused ? 0 : dt * speed);
  updateLabelLod(dt);
  lifterLod(dt);                                                        // 跨樓層 Lifter：遠的時候不畫細節（lifter_station.js）
  walkLight(dt);                                                        // 人員視角的黃光區、白光區（walk.js）
  if (walkOn) walkTick(dt);                                             // 人員視角：自己控制鏡頭
  else {
    if (orbitAnim) orbitFlyTick(dt);                                    // 從人員視角回俯瞰：慢慢飛回去（walk.js）
    if (followed && !(orbitAnim && orbitAnim.track)) {                  // 飛過去的途中由動畫負責跟車
      followed.group.getWorldPosition(tmp); tmp.y -= 1.5;
      tmp.sub(controls.target); controls.target.add(tmp); camera.position.add(tmp);
    }
    controls.update();
  }
  if (window.LIFTER && LIFTER.pre) LIFTER.pre(dt);                       // 拿在手上的 Lifter 操作箱跟著鏡頭（要在鏡頭動完之後）
  if (REALX.on) REALX.render(); else renderer.render(scene, camera); WTINT.on[0] = 0;   // 分區光色只用在主畫面，教學等其他畫面不套；擬真畫質多了後製（realistic.js）
  if (window.LIFTER && LIFTER.post) LIFTER.post();                      // Lifter 操作箱的觸控螢幕（CSS3D，疊在 3D 畫面上）
  uiT += dt; if (uiT > 0.25) { uiT = 0; updateUI(); }
  REALX.cpu += (performance.now() - t0 - REALX.cpu) * .1;
}
eventTick();
log('模擬開始：' + vehicles.length + ' 台天車上線');
if (BENCH) benchRun(); else { applyGfx(GFX.level, GFX.pref === 'auto' && GFX.weak ? `🖥 偵測到內建顯示卡，畫質自動用「${GFX_LEVELS[GFX.level].name}」（可在「控制」分頁調整）` : ''); updateUI(); requestAnimationFrame(loop); }

;
