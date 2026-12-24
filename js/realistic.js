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
