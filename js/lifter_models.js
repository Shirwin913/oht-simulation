// lifter_models.js — 給 lifter.html 用：直接沿用主模擬的天車、FOUP 模型（不另外畫一份）
//   主模擬的 scene.js / foup.js / vehicle.js 載入時會建整個工廠場景，不能整支載進來，
//   所以把需要的那幾段（合併幾何工具、FOUP 幾何 FG、天車幾何 VG / MODEL、幾個尺寸常數）切出來執行，
//   之後主模擬改了模型，這裡也會跟著變。
//   需要先載入：three.js、vehicle_model.js、travel_mechanism.js
window.LifterModels = (function () {
  'use strict';
  // http 開：直接讀主模擬最新的原始碼；直接雙擊開（file://）不能 fetch，改用打包好的 lifter_models_src.js
  const get = f => location.protocol === 'file:'
    ? (window.LIFTER_SRC && LIFTER_SRC[f] ? Promise.resolve(LIFTER_SRC[f]) : Promise.reject(new Error('找不到 js/lifter_models_src.js，請先執行 build_lifter_src.ps1')))
    : fetch('js/' + f + '?t=' + Date.now()).then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.text(); });
  // 從 from 那一行切到 to 那一行之前（找不到就報錯，提醒主程式改過結構）
  const cut = (src, name, from, to) => {
    const a = from ? src.indexOf(from) : 0, b = src.indexOf(to);
    if (a < 0 || b < 0 || b <= a) throw new Error('lifter_models：' + name + ' 找不到切割位置');
    return src.slice(a, b);
  };
  const run = code => { const s = document.createElement('script'); s.textContent = code; document.head.appendChild(s); };

  const api = { K: 0.56 };   // 主模擬的天車、FOUP 比實物大一些；縮到 FOUP 寬約 0.39 m，配合這頁的 Lifter 尺寸
  api.ready = Promise.all(['config.js', 'scene.js', 'foup.js', 'vehicle.js'].map(get)).then(([cfg, sc, fp, vh]) => {
    const consts = ['DRUM_R', 'FOUP_OFF', 'UNIT_DY', 'GRIP_REST'].map(n => {
      const m = cfg.match(new RegExp('^const ' + n + ' = .*$', 'm'));
      if (!m) throw new Error('lifter_models：config.js 找不到 ' + n);
      return m[0];
    }).join('\n');
    run([
      // 主模擬 renderer 的替身：foup.js 只用來查貼圖最大異向過濾
      'const renderer = { capabilities: { getMaxAnisotropy: () => 8 } };',
      'const mat = (color, o = {}) => new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.55, metalness: 0.15 }, o));',
      consts,
      cut(sc, 'scene.js', 'const _e = new THREE.Euler()', 'const ledBanks'),
      cut(fp, 'foup.js', null, 'const portRot'),
      cut(vh, 'vehicle.js', null, 'function createVehicle('),
    ].join('\n'));
    if (typeof VG === 'undefined' || typeof FG === 'undefined') throw new Error('lifter_models：模型沒有載入成功');
    Object.assign(api, { GRIP_REST, FOUP_OFF, UNIT_DY });
  });

  // ---------- 天車：照 vehicle.js createVehicle 的外形（主模擬座標：+x 車頭、y 向上、原點在軌道） ----------
  api.makeOHT = function () {
    const g = new THREE.Group();
    const add = (m, x, y, z) => { m.position.set(x, y, z); g.add(m); m.castShadow = true; return m; };
    const bx = (w, h, d, m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    const bogies = [0.42, -0.42].map(ox => { const b = OHTTravelModel.create(ox); b.position.x = ox; g.add(b); return b; });
    const Mm = MODEL.meta;
    add(new THREE.Mesh(VG.capGeo, VG.white), 0, 0, 0);
    const ledMat = new THREE.MeshStandardMaterial({ color: 0x0a2a12, emissive: 0x39ff6a, emissiveIntensity: 1.3 });
    [1, -1].forEach(k => {
      const pd = add(new THREE.Mesh(VG.visorGeo, VG.visorMat), k * END_X, 0, 0);
      const led = add(new THREE.Mesh(VG.visorLedGeo, ledMat), k * END_X, 0, 0);
      if (k < 0) { pd.rotation.y = Math.PI; led.rotation.y = Math.PI; }
      const end = add(new THREE.Mesh(VG.endPanel, VG.white), k * END_X, 0, 0); if (k < 0) end.rotation.y = Math.PI;
      const tr = add(new THREE.Mesh(VG.trimGeo, VG.trimMat), k * END_X, 0, 0); if (k < 0) tr.rotation.y = Math.PI;
      [-1, 1].forEach(sz => {                                         // 四個斜角面上的花紋
        const n = [k / Math.SQRT2, sz / Math.SQRT2], cx = END_T / 2 - END_CHAMFER / 2, cz = BODY_W / 2 - END_CHAMFER / 2;
        const d = add(new THREE.Mesh(VG.patGeo, VG.patMat), k * (END_X + cx) + n[0] * 0.004, -0.8, sz * cz + n[1] * 0.004);
        d.rotation.y = Math.atan2(n[0], n[1]);
      });
    });
    [-1, 1].forEach(k => add(bx(2 * (END_X - END_T / 2) + 0.04, 0.04, 0.05, VG.gray), 0, BODY_BOT + 0.02, k * 0.47));
    const OX = END_X + END_T / 2;
    add(new THREE.Mesh(MODEL.near.sensor, MODEL.mat), OX - Mm.sensorBack + 0.003, BODY_BOT - Mm.sensorBottom, 0);
    const plateMat = idPlateMat('V06', '#7f77dd'), plateGeo = new THREE.PlaneGeometry(0.34, 0.19);
    add(new THREE.Mesh(plateGeo, plateMat), OX + 0.006, -0.65, 0).rotation.y = Math.PI / 2;
    add(new THREE.Mesh(plateGeo, plateMat), -OX - 0.006, -0.65, 0).rotation.y = -Math.PI / 2;
    const flapTop = VISOR_TOP - VISOR_H, VX = -OX - 0.02, VA = Math.PI / 4, VGAP = 0.06;   // 車尾反光片
    [-1, 1].forEach(s => { add(new THREE.Mesh(VG.flapGeo, VG.reflMat), VX - Math.sin(VA) * 0.05, flapTop - 0.085, s * (VGAP / 2 + Math.cos(VA) * 0.05)).rotation.y = -s * VA; });
    add(bx(1.12, 0.05, 0.92, VG.gray), 0, -0.265, 0);                   // 側移固定節
    const stageMats = [0xc3c9cf, 0xaeb5bc].map(c => mat(c, { metalness: 0.6, roughness: 0.35 }));
    [[1.08, -0.305], [1.04, -0.345]].forEach(([w, y], i) => {
      const st = add(bx(w, 0.04, 0.88 - i * 0.02, stageMats[i]), 0, y, 0);
      [-1, 1].forEach(k => { const lip = bx(0.02, 0.06, 0.88 - i * 0.02, VG.gray); lip.position.x = k * w / 2; st.add(lip); });
    });
    add(new THREE.Mesh(MODEL.near.shift, MODEL.mat), 0, UNIT_DY, 0);   // 側移＋捲揚單元
    const gripper = new THREE.Group(); g.add(gripper);
    gripper.add(Object.assign(new THREE.Mesh(MODEL.near.grip, MODEL.mat), { castShadow: true }));
    const fingers = [-1, 1].map(k => {
      const f = new THREE.Mesh(VG.clawGeo, VG.clawMat); if (k < 0) f.rotation.y = Math.PI;
      f.userData.k = k; gripper.add(f); return f;
    });
    const beltMat = mat(0xd3d7db, { roughness: 0.6 });
    const belts = Mm.belts.map(([x, z]) => add(new THREE.Mesh(new THREE.BoxGeometry(0.045, 1, 0.008), beltMat), x, 0, z));
    // 防墜板：收起時藏在外殼底部，載貨行走時揮出托住 FOUP 底座
    const guardY = GRIP_REST - FOUP_OFF + GUARD_BASE_MID - GUARD_ROLL_Y, guards = [];
    [-1, 1].forEach(k => [-1, 1].forEach(sz => {
      const pv = new THREE.Group(); pv.position.set(k * (END_X - END_T / 2), guardY, sz * (GUARD_Z + 0.008)); g.add(pv);
      const arm = new THREE.Mesh(VG.guardGeo, VG.guardMat); arm.rotation.y = k > 0 ? Math.PI : 0; pv.add(arm);
      pv.userData = { open: -sz * k * Math.PI / 2, k, sz }; guards.push(pv);
    }));
    const stops = guards.map(pv => guardContact(pv, 0));
    return {
      group: g,
      // gy：夾爪底面高度（主模擬座標）；claw 0 開 1 合；guard 0 揮出 1 收起
      set(gy, claw, guard) {
        gripper.position.y = gy;
        const top = Mm.beltTop + UNIT_DY, bot = gy + Mm.beltGrip, len = Math.max(0.01, top - bot);
        belts.forEach(b => { b.scale.y = len; b.position.y = (top + bot) / 2; });
        fingers.forEach(f => f.position.z = f.userData.k * (CLAW_Z + CLAW_OPEN * (1 - claw)));
        guards.forEach((pv, i) => pv.rotation.y = stops[i] + (pv.userData.open - stops[i]) * guard);
      },
      roll(dist) { bogies.forEach(b => OHTTravelModel.roll(b, dist, null)); },
    };
  };

  // ---------- FOUP：照 foup.js 的 FG（原點在底部中心、+x 是門） ----------
  api.makeFOUP = function () {
    const g = new THREE.Group();
    const add = (geo, m, x, y, z, ry) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.rotation.y = ry || 0; g.add(o); return o; };
    add(FG.solidHi, FG.solidMat, 0, 0, 0).castShadow = true;
    add(FG.details, FG.solidMat, 0, 0, 0);
    add(FG.wafer, FG.waferMat, 0.02, 0.34, 0);
    add(FG.labelGeo, FG.label, 0.3495, 0.335, 0, Math.PI / 2);
    add(FG.tagGeo, mat(0xffffff, { roughness: 0.5 }), -0.20, 0.608, 0);
    add(FG.doorTrim, FG.solidMat, 0, 0, 0);
    add(new THREE.BoxGeometry(0.026, 0.52, 0.60), FG.doorMat, 0.335, 0.335, 0).renderOrder = 2;
    add(FG.shellAll, FG.shellMat, 0, 0, 0).renderOrder = 2;          // 半透明外殼最後畫
    return g;
  };
  return api;
})();
