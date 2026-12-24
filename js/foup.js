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
