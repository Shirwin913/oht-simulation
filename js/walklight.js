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
