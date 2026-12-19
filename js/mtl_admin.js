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
