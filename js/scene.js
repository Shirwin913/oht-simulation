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
