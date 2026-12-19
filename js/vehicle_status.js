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
