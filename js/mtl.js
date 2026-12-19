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
