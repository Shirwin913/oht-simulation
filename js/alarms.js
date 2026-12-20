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
const hoAvbl = p => !!p && (p.owner.type === 'machine' || p.owner.type === 'ntb') && !p.owner.down && p.lpMode !== 'manual' && !(p.curtain > simTime) && !(p.hoOff > simTime) && (p.owner.type !== 'machine' || ((p.dock || 0) <= .001 && !(p.foup && p.foup.doorOpen > .001))) && (p.owner.type !== 'ntb' || p.gate <= 0.001);   // 機台給的 HO_AVBL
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
