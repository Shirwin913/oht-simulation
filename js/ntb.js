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
}, undefined, e => console.warn('NTB 模型載入失敗，沿用原本的樣子', e));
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
