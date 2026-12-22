// lifter_hmi.js — 跨樓層 Lifter 每層操作箱的觸控面板（照操作手冊的畫面架構）
//   開機畫面 → MAIN MENU → AUTO OPERATION／AUTO READY STATUS／MANUAL OPERATION [LIFTER]／[LOADER]／TEST OPERATION／
//   MAINTENANCE（TEACHING、SERVO ON/OFF、ORIGIN RETURN、SPEED SET）／ERROR DISPLAY（履歷、伺服異常）／MONITOR（運轉監視、實績、動作時間、I/O、I/L）
//   螢幕裝在每層 3D 操作箱上（CSS3D 貼上去）：點操作箱，相機走到操作箱前，直接點螢幕；操作箱上的紅色按鈕是 EMO
//   按鈕真的會動到 3D 裡的 Lifter：
//     AUTO：START／STOP 就是播放／暫停自動流程
//     MANUAL：面板拿一份自己的狀態（車廂、門、叉子、FOUP）取代流程，按鈕直接動它；切回 AUTO 按 START 時
//       狀態跟流程一樣就接著跑，不一樣（而且各軸在原點、門都關好）就從頭開始新的循環
//   主模擬（index.html）也用這個檔：人員視角走到 LFT01 的操作箱前操作，動的是主模擬那座 Lifter 和裡面的 FOUP；
//     L.embed＝主模擬，介面由 lifter3d.js 的嵌入模式提供（座標都是 Lifter 的區域座標）
(function () {
  const L = window.LIFTER; if (!L || !window.THREE || !THREE.CSS3DRenderer) return;
  const FL = L.FLOORS, Y_MM = 1550, Z_MM = 90, FH_MM = 5000;
  const $ = id => document.getElementById(id);

  // ---------- 樣式 ----------
  const css = document.createElement('style');
  css.textContent = `
#lhmi{position:absolute;right:12px;bottom:12px;width:min(470px,calc(100% - 24px));background:rgba(17,22,28,.9);border:1px solid #2c3640;border-radius:10px;padding:9px 12px 10px;box-sizing:border-box;
  display:none;user-select:none;-webkit-user-select:none}
#lhmi .bt{display:flex;align-items:center;gap:5px;margin-bottom:6px;font-size:13px;color:#c9d2da;flex-wrap:wrap}
#lhmi .bt b{font-size:14px;color:#e6e9ec;margin-right:4px}
#lhmi .ft{padding:2px 7px;font-size:12px}
#lhmi .x{margin-left:auto;padding:2px 9px}
#lhmi .bd{display:flex;gap:10px;align-items:flex-start}
#lhCss{position:absolute;left:0;top:0;pointer-events:none}
#lhScr{pointer-events:auto;width:536px;height:400px;background:#dde4e8;color:#111;border:7px solid #0d1013;border-radius:4px;box-sizing:border-box;padding:6px;position:relative;
  font-family:Consolas,"Microsoft JhengHei",monospace;font-size:12px;display:flex;flex-direction:column;gap:5px;overflow:hidden;touch-action:none}
#lhScr .hd{display:flex;gap:5px;height:38px;flex:none}
#lhScr .clk{border:1px solid #333;background:#fff;padding:0 6px;display:flex;align-items:center;font-size:14px}
#lhScr .ttl{flex:1;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:17px;text-align:center;line-height:1.05;border-bottom:2px solid #333}
#lhScr .k,#lhScr .lp,#lhScr .v,#lhScr .bl0{display:flex;align-items:center;justify-content:center;text-align:center;line-height:1.12;box-sizing:border-box;border-radius:3px;padding:2px;position:relative;min-height:30px}
#lhScr .k{border:2px outset #f2f5f6;background:#c4ccd1;cursor:pointer}
#lhScr .k.dn{border-style:inset;filter:brightness(.9)}
#lhScr .k.on{background:#f2d24b}
#lhScr .k.ng{color:#888}
#lhScr .lp{border:1px solid #555;background:#a3abb0}
#lhScr .lp.on{background:#73e06c}
#lhScr .lp.er.on{background:#ff5d4d;color:#fff}
#lhScr .on.bl,#lhScr .bl{animation:hbl .6s steps(1) infinite}
@keyframes hbl{50%{background:#c4ccd1}}
#lhScr .v{border:1px solid #333;background:#fff;justify-content:flex-end;padding:2px 6px;font-size:13px}
#lhScr .bl0{border:1px solid #888;background:#cfd6da}
#lhScr .g{border:1px solid #333;position:relative;padding:11px 5px 5px;border-radius:2px}
#lhScr .g>.gt{position:absolute;top:-8px;left:50%;transform:translateX(-50%);background:#dde4e8;padding:0 5px;font-size:11px;white-space:nowrap}
#lhScr .pb{position:absolute;left:0;bottom:0;height:4px;background:#1d8a4a}
#lhScr .note{font-size:11px;border:1px solid #333;background:#fff;padding:3px 5px}
#lhScr .row{display:grid;gap:5px}
#lhScr .pop{position:absolute;inset:0;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center}
#lhScr .pop>div{background:#dde4e8;border:2px solid #222;padding:12px;width:260px;display:flex;flex-direction:column;gap:8px}
#lhScr .tb{width:100%;border-collapse:collapse;font-size:12px}
#lhScr .tb td,#lhScr .tb th{border:1px solid #555;padding:2px 4px;height:24px;background:#fff}
#lhScr .tb th{background:#c8d0d5;font-weight:normal}
#lhScr .lst{border:1px solid #333;background:#fff;flex:1;font-size:12px;overflow:hidden}
#lhScr .lst div{border-bottom:1px solid #ccc;padding:2px 5px;height:18px;white-space:nowrap}
#lhmi .side{display:flex;flex-direction:column;align-items:center;gap:3px;width:54px;font-size:11px;color:#c9d2da;flex:none}
#lhEmo{width:36px;height:36px;border-radius:50%;background:radial-gradient(circle at 40% 35%,#ff7a6a,#b40d0d 70%);border:4px solid #e8c21c;cursor:pointer;box-sizing:content-box}
#lhEmo.dn{transform:scale(.9);filter:brightness(.7)}
#lhmi .msg{color:#f5c66a;font-size:13px;min-height:19px;line-height:1.45}
#lhmi .far{color:#9fd77a;font-size:13px;line-height:1.45}
#lhmi .hlp{color:#8a96a3;font-size:12px;line-height:1.45}
#lhMode{position:absolute;left:50%;top:52px;transform:translateX(-50%);background:#4a3a12;color:#f5c66a;border:1px solid #8a6a20;border-radius:6px;padding:4px 12px;font-size:13px;display:none}
#lhmi.emb{position:fixed;right:auto;left:12px;bottom:46px;width:min(470px,calc(100% - 360px));min-width:300px;z-index:20}
#lhmi.emb.hand{bottom:auto;top:98px;width:300px;min-width:0}
#lhmi.emb.hand .hlp{display:none}
#lhmi.emb button.on{background:#2f5d8a;border-color:#4b87c2}
#lhmi.emb .bt .ft[data-f]{display:none}
#lhCss.emb{overflow:hidden}
#lhScr,#lhScr *{box-sizing:border-box}
#lhMode.emb{position:fixed;top:14px;z-index:20}
`;
  document.head.appendChild(css);

  // ---------- 狀態 ----------
  const H = {
    open: false, f: 6, pg: 'opening', pop: null, mode: 'auto', test: false, opF: null,
    ms: null, go: {}, q: [], press: null, cont: {},                 // 手動狀態、正在動的軸（目標、速度）、排程動作、按住的按鈕
    err: [], hist: [], shist: [], buzStop: false, emo: {}, serr: {}, hpos: 0, spos: 0,
    servo: { Y: 1, Z: 1, U: 1 }, org: {}, il: false, jogHi: false,
    teach: FL.reduce((o, f) => Object.assign(o, { [f]: Y_MM }), {}),
    spd: { Y: { nl: 800, ld: 600, max: 1000, jh: 300, jl: 50 }, Z: { nl: 70, ld: 60, max: 100, jh: 30, jl: 5 } }, spdAx: 'Y', fld: 'nl', kb: '',
    data: [[5, 9], [0, 0], [0, 0], [0, 0], [0, 0]], tCyc: 'CYCLE', tXfer: false, tRun: false, tStop: false, tCount: 0, tTime: 0,
    cur: { fm: 0, um: 0, rm: 0, dm: 0, y: 0, z: 0, ya: 0, za: 0 }, lastT: 0,
    st: { mv: {}, n: {}, last: {}, move: 0, moveT: 0, xfer: 0 }, prev: null,
    msg: '', msgT: 0, clock: 0, last: null, lastR: null
  };
  FL.forEach(f => { H.emo[f] = false; }); H.en = false;
  const msg = m => { H.msg = m; H.msgT = H.clock; };
  const cur = () => H.ms || H.last;
  const clone = s => JSON.parse(JSON.stringify(s));
  const cfOf = s => Math.abs(s.cage - Math.round(s.cage)) < 0.003 ? Math.round(s.cage) : null;
  const posTxt = s => { const c = cfOf(s); return c ? c + 'F' : Math.floor(s.cage) + 'F-' + Math.ceil(s.cage) + 'F'; };
  const errOn = () => H.err.length > 0;
  const now = () => H.clock;
  const pad = (n, w) => String(n).padStart(w || 2, '0');
  const hms = s => { s = Math.floor(s); return Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60); };
  const stamp = () => { const d = new Date(); return pad(d.getFullYear() % 100) + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };

  // ---------- 軸的值 ----------
  const get = (s, k) => k === 'cage' ? s.cage : k === 'cd' ? s.cd : k === 'fy' ? s.fy : k === 'fz' ? s.fz : s.fd[+k.slice(2)];
  const set = (s, k, v) => { if (k === 'cage') s.cage = v; else if (k === 'cd') s.cd = v; else if (k === 'fy') s.fy = v; else if (k === 'fz') s.fz = v; else s.fd[+k.slice(2)] = v; };
  const AX = { cage: 'U', fy: 'Y', fz: 'Z' };
  function rate(k, s, jog) {
    if (k === 'cage') return 0.6;                                   // 樓層／秒
    if (k === 'fy' || k === 'fz') {
      const a = H.spd[k === 'fy' ? 'Y' : 'Z'], mm = k === 'fy' ? Y_MM : Z_MM;
      const v = jog ? (H.jogHi ? a.jh : a.jl) : (s.foup.m === 'fork' ? a.ld : a.nl);
      return v / mm;
    }
    return 1 / 1.6;                                                  // 門
  }
  const moving = k => !!H.go[k] || !!H.cont[k];
  const anyMove = () => Object.keys(H.go).length > 0 || Object.keys(H.cont).length > 0 || H.q.length > 0;

  // ---------- 互鎖（不能動回傳原因） ----------
  function needManual() {
    if (H.mode !== 'manual') return 'AUTO MODE 中不能手動操作，先在 MAIN MENU 按 MANUAL MODE';
    if (errOn()) return '異常中，先排除原因再到 ERROR DISPLAY 按 ERROR RESET';
    if (H.opF !== H.f) return H.opF ? `${H.opF}F 的操作箱正在使用（OPERATION SW），這層不能操作` : '先按 OPERATION SW 取得這一層的操作權';
    return enNg();
  }
  // EN-SW（操作箱背面的三段式致能開關）：握在中段才能操作按鈕
  const enNg = () => H.en ? '' : '操作箱背面的 EN-SW（致能開關）沒有握在中段：先按右下角的 EN-SW（或點 3D 操作箱背面的黑色開關）';
  const servoNg = a => H.servo[a] ? '' : `${a === 'U' ? 'U/D' : a}-AXIS 伺服是 OFF，先到 SERVO ON/OFF 打開`;
  const lbFoup = (s, f) => s.foup.m === 'cv' && s.foup.f === f && Math.abs(s.foup.z) < 0.05 && Math.abs(s.foup.x - L.HAND_X) < 0.3;
  function ngCage(s) {
    return servoNg('U') || (s.fy > 0.002 ? '叉子還沒縮回（LD_Y REV），車廂不能升降' : s.cd > 0.002 ? '車廂門沒關，不能升降' :
      FL.some(f => s.fd[f] > 0.002) ? '樓層門沒關，不能升降' : '');
  }
  function ngY(s, fwd, jog) {
    const cf = cfOf(s);
    if (servoNg('Y')) return servoNg('Y');
    if (!fwd) return '';
    if (!cf) return '車廂沒有停在樓層位置，叉子不能伸出';
    if (s.cd < 0.998 || s.fd[cf] < 0.998) return `車廂門和 ${cf}F 樓層門都要全開，叉子才能伸出`;
    if (!jog && !H.il) return '輸送帶 I/L 沒有許可：手動伸叉到輸送帶要先按 CV IL Free';
    if (s.foup.m === 'fork' && s.fz < 0.998) return '叉子上有 FOUP，要先 LD_Z UP 才能伸出';
    if (s.foup.m === 'fork' && lbFoup(s, cf)) return `${cf}F 的 LD 上已經有 FOUP`;
    if (lbFoup(s, cf) && s.fz > 0.002) return `${cf}F 的 LD 上有 FOUP，叉子要在低位（LD_Z DOWN）才能伸到下面`;
    return '';
  }
  function ngZ(s) {
    if (servoNg('Z')) return servoNg('Z');
    if (s.fy > 0.002 && Math.abs(s.fy - H.teach[cfOf(s) || 6] / Y_MM) > 0.004 && s.fy < 0.95) return '叉子伸到一半，不能升降';
    return '';
  }
  function ngDoor(s, k, open) {
    const cf = cfOf(s);
    if (k === 'cd') {
      if (!cf) return '車廂沒有停在樓層位置，車廂門不能開關';
      if (!open && s.fy > 0.002) return '叉子還沒縮回，不能關門';
      return '';
    }
    const f = +k.slice(2);
    if (open && cf !== f) return `車廂不在 ${f}F，${f}F 樓層門不能開`;
    if (!open && s.fy > 0.002 && cf === f) return '叉子還沒縮回，不能關門';
    return '';
  }

  // ---------- 動作 ----------
  function start(k, to, jog) {
    const s = H.ms; delete H.cont[k];
    H.go[k] = { to, r: rate(k, s, jog), t0: now() };
    // Z 軸上升時叉子在 LD 上的 FOUP 正下方：FOUP 跟著叉子一起抬起來
    if (k === 'fz' && to > get(s, 'fz')) pickCheck(s);
  }
  function pickCheck(s) {
    const cf = cfOf(s);
    if (cf && s.fy > 0.95 && s.foup.m === 'cv' && s.foup.f === cf && Math.abs(s.foup.z) < 0.05 && Math.abs(s.foup.x - s.fy * L.HAND_X) < 0.06) s.foup = { m: 'fork' };
  }
  function placeCheck(s) {
    const cf = cfOf(s);
    if (cf && s.fy > 0.95 && s.foup.m === 'fork' && s.fz < 0.002) s.foup = { m: 'cv', f: cf, x: s.fy * L.HAND_X, z: 0 };
  }
  function stopAll() { H.go = {}; H.cont = {}; H.q = []; H.tRun = false; H.org = {}; }
  function raise(code, text, ax) {
    if (H.err.some(e => e.code === code)) return;
    H.err.push({ code, text, ax });
    H.hist.unshift({ t: stamp(), code, text }); if (H.hist.length > 100) H.hist.pop();
    if (ax) { H.serr[ax] = { e: code === 'E011' ? 16 : 0, w: 0 }; H.shist.unshift({ t: stamp(), ax, e: 16, w: 0 }); if (H.shist.length > 100) H.shist.pop(); }
    H.buzStop = false; stopAll(); if (L.play) L.setPlay(false);
    msg(`異常 ${code}：${text}`);
  }
  // 排程動作（測試運轉、原點復歸用）：每一步是 {k:目標…} 或 {fn}
  function runQ(dt) {
    if (!H.q.length || Object.keys(H.go).length) return;
    const st = H.q.shift();
    if (st.fn) return st.fn();
    Object.keys(st).forEach(k => start(k, st[k]));
  }

  function tick(dt) {
    const s = H.ms; if (!s) return;
    // 按住才動的按鈕
    Object.keys(H.cont).forEach(k => {
      const c = H.cont[k], v = get(s, k), lo = k === 'cage' ? FL[0] : 0, hi = k === 'cage' ? FL[FL.length - 1] : k === 'fy' ? 1.05 : 1;
      set(s, k, Math.min(hi, Math.max(lo, v + c.dir * rate(k, s, c.jog) * dt)));
      if (k === 'fz' && c.dir > 0) pickCheck(s);
      if (k === 'fz' && c.dir < 0 && get(s, k) <= 0) placeCheck(s);
    });
    Object.keys(H.go).forEach(k => {
      const g = H.go[k], v = get(s, k), d = g.to - v, st = g.r * dt;
      if (Math.abs(d) <= st) {
        set(s, k, g.to); delete H.go[k];
        if (k === 'fz' && g.to === 0) placeCheck(s);
      } else set(s, k, v + Math.sign(d) * st);
    });
    runQ(dt);
    // 測試運轉：一輪做完，CONTINUE 就再排一輪
    if (H.tRun) {
      H.tTime += dt;
      if (!H.q.length && !Object.keys(H.go).length) {
        if (H.tCyc === 'CONTINUE' && !H.tStop) buildTest(); else { H.tRun = false; msg('測試運轉結束'); }
      }
    }
  }

  // ---------- 切換模式、自動啟動 ----------
  function sameAsFlow(a, b) {
    const n = (x, y) => Math.abs(x - y) < 0.002;
    if (!n(a.cage, b.cage) || !n(a.cd, b.cd) || !n(a.fy, b.fy) || !n(a.fz, b.fz) || FL.some(f => !n(a.fd[f], b.fd[f]))) return false;
    if (a.foup.m !== b.foup.m) return false;
    return a.foup.m !== 'cv' || (a.foup.f === b.foup.f && n(a.foup.x, b.foup.x) && n(a.foup.z, b.foup.z));
  }
  const homeOk = s => cfOf(s) && s.cd < 0.002 && FL.every(f => s.fd[f] < 0.002) && s.fy < 0.002 && s.foup.m !== 'fork';
  const flowNow = () => L.flowNow ? L.flowNow() : L.state(Math.min(L.t, L.tot - 0.001)).s;
  function readyWhy() {
    if (H.mode !== 'auto') return 'MANUAL 模式不能自動運轉，先在 MAIN MENU 按 AUTO MODE';
    if (errOn()) return '異常中，先到 ERROR DISPLAY 排除';
    if (['Y', 'Z', 'U'].some(a => !H.servo[a])) return '有伺服是 OFF';
    if (H.ms && !sameAsFlow(H.ms, flowNow()) && !homeOk(H.ms))
      return H.ms.foup.m === 'fork' ? '車廂裡的叉子上還有 FOUP：手動操作後要先把 FOUP 放回輸送帶' : 'AUTO READY 沒亮：車廂要停在樓層、門全關、叉子回原點（按 READY STATE 看）';
    return '';
  }
  function startAuto() {
    const why = readyWhy(); if (why) { msg('不能啟動：' + why); if (L.play) L.setPlay(false); return false; }
    if (H.ms) {
      if (sameAsFlow(H.ms, flowNow())) msg('自動運轉從停下來的地方繼續');
      else if (L.adopt) msg('自動運轉啟動：' + L.adopt(H.ms));          // 主模擬：依 FOUP 現在的位置接著做
      else { L.C0 = cfOf(H.ms); L.t = 0; msg(`手動操作後狀態跟流程不一樣：從頭開始新的循環（車廂從 ${L.C0}F 出發）`); }
      H.ms = null;
    } else msg('自動運轉啟動');
    L.setPlay(true); return true;
  }
  function toManual() {
    if (H.mode === 'manual') return;
    if (L.play) return msg('自動運轉中不能切手動：先在 AUTO OPERATION 按 STOP');
    H.mode = 'manual'; if (!H.ms) H.ms = clone(H.last);
    msg('切到 MANUAL MODE：自動流程暫停，Lifter 由操作箱手動操作');
  }
  function toAuto() {
    if (H.mode === 'auto') return;
    if (anyMove()) return msg('還有軸在動，等動作結束再切 AUTO');
    H.mode = 'auto'; H.test = false; H.opF = null; H.il = false;
    msg('切到 AUTO MODE：到 AUTO OPERATION 按 START 開始自動運轉');
  }

  // ---------- 測試運轉 ----------
  function buildTest() {
    const rows = H.data.filter(([a, b]) => a && b && a !== b);
    rows.forEach(([a, b]) => {
      [a, b].forEach(fl => {
        H.q.push({ cage: fl });
        if (H.tXfer) H.q.push({ cd: 1, ['fd' + fl]: 1 }, { fy: H.teach[fl] / Y_MM }, { fy: 0 }, { cd: 0, ['fd' + fl]: 0 });
      });
      H.q.push({ fn: () => { H.tCount++; } });
    });
  }
  function testStart() {
    const s = H.ms;
    if (H.mode !== 'manual' || !H.test) return msg('先切 MANUAL MODE，再按 TEST MODE');
    if (errOn()) return msg('異常中不能測試');
    if (enNg()) return msg(enNg());
    if (H.tRun) return;
    if (!H.data.some(([a, b]) => a && b && a !== b)) return msg('先設定 DATA 的 From ⇒ To（點格子切換樓層）');
    const ng = ngCage(s); if (ng) return msg('不能測試：' + ng);
    if (s.foup.m === 'fork') return msg('叉子上有 FOUP，測試前先放回輸送帶');
    H.tRun = true; H.tStop = false; buildTest(); msg('測試運轉開始');
  }

  // ---------- 按鈕 ----------
  const HOLD = { tStart: 2, tClear: 3, write: 3, entY: 2, entZ: 2, entU: 2 };
  const CONT = { cUp: ['cage', 1], cDn: ['cage', -1], jYf: ['fy', 1, 1], jYr: ['fy', -1, 1], jZu: ['fz', 1, 1], jZd: ['fz', -1, 1] };
  const PARENT = { ready: 'auto', loader: 'man', teach: 'maint', servo: 'maint', origin: 'maint', spdsel: 'maint', spd: 'spdsel', ehist: 'err', serr: 'err', sehist: 'serr',
    arm: 'mon', arr: 'mon', mt: 'mon', mc: 'mt', io: 'mon', il: 'mon' };
  function go2(pg) { H.pg = pg; H.pop = null; }
  function act(k) {
    const s = cur(), ms = H.ms;
    if (k === 'MAIN') return go2('main');
    if (k === 'BACK') return go2(PARENT[H.pg] || 'main');
    if (k.startsWith('pg:')) return go2(k.slice(3));
    switch (k) {
      case 'open': return go2('main');
      case 'MENU': return go2('opening');                             // MAIN MENU 右上角：回到開機畫面
      case 'mAuto': return toAuto();
      case 'mMan': return toManual();
      case 'mMaint': H.pop = 'maint'; return;
      case 'popMaint': return go2('maint');
      case 'popX': H.pop = null; return;
      // AUTO OPERATION
      case 'aStart': return startAuto();
      case 'aStop': if (L.play) { L.setPlay(false); msg('自動運轉停止'); } return;
      // MANUAL [LIFTER]
      case 'opSw':
        if (H.mode !== 'manual') return msg('AUTO MODE 中不能取得操作權');
        if (H.opF && H.opF !== H.f) return msg(`${H.opF}F 正在使用，先到 ${H.opF}F 的操作箱放開 OPERATION SW`);
        if (anyMove()) return msg('動作中不能切換操作權');
        H.opF = H.opF === H.f ? null : H.f;
        return msg(H.opF ? `${H.f}F 取得操作權，其他樓層不能操作` : '放開操作權');
      case 'cOpen': case 'cClose': case 'fOpen': case 'fClose': {
        const why = needManual() || (H.test ? 'TEST MODE 中不能手動操作' : ''); if (why) return msg(why);
        const dk = k[0] === 'c' ? 'cd' : 'fd' + H.f, open = k.endsWith('Open');
        const ng = ngDoor(ms, dk, open); if (ng) return msg(ng);
        return start(dk, open ? 1 : 0);
      }
      // MANUAL [LOADER]
      case 'yF': case 'yR': case 'zU': case 'zD': {
        const why = needManual() || (H.test ? 'TEST MODE 中不能手動操作' : ''); if (why) return msg(why);
        if (k[0] === 'y') {
          const fwd = k === 'yF', ng = ngY(ms, fwd); if (ng) return msg(ng);
          return start('fy', fwd ? H.teach[cfOf(ms)] / Y_MM : 0);
        }
        const ng = ngZ(ms); if (ng) return msg(ng);
        return start('fz', k === 'zU' ? 1 : 0);
      }
      case 'ilFree':
        if (H.mode !== 'manual') return msg('AUTO MODE 中不能解除互鎖');
        H.il = !H.il; return msg(H.il ? 'CV IL Free：解除輸送帶互鎖，可以手動把叉子伸到輸送帶' : '恢復輸送帶互鎖');
      // TEST
      case 'tMode':
        if (H.mode !== 'manual') return msg('TEST MODE 只能在 MANUAL MODE 使用');
        if (H.tRun) return msg('測試運轉中，先按 STOP');
        H.test = !H.test; return msg(H.test ? 'TEST MODE：可以做 Lifter 單機循環測試' : '離開 TEST MODE');
      case 'tXfer': H.tXfer = !H.tXfer; return;
      case 'tCyc': H.tCyc = H.tCyc === 'CYCLE' ? 'CONTINUE' : 'CYCLE'; return;
      case 'tStart': return testStart();
      case 'tStop': if (H.tRun) { H.tStop = true; msg('這一輪做完後停止'); } return;
      case 'tClear': H.tCount = 0; H.tTime = 0; return msg('清除測試次數、時間');
      // MAINTENANCE
      case 'jHi': H.jogHi = true; return;
      case 'jLo': H.jogHi = false; return;
      case 'write': {
        const why = needManual(); if (why) return msg(why);
        const cf = cfOf(ms); if (!cf) return msg('車廂沒有停在樓層位置');
        H.teach[cf] = Math.round(ms.fy * Y_MM * 10) / 10; return msg(`寫入 ${cf}F 的 Y 軸教導位置 ${H.teach[cf].toFixed(1)} mm`);
      }
      case 'entY': case 'entZ': case 'entU': {
        const why = needManual(); if (why) return msg(why);
        const a = k.slice(3), ng = servoNg(a); if (ng) return msg(ng);
        if (a === 'U') { const n2 = ngCage(ms); if (n2) return msg('不能回原點：' + n2); }
        if (a === 'Z' && ngZ(ms)) return msg(ngZ(ms));
        const key = a === 'Y' ? 'fy' : a === 'Z' ? 'fz' : 'cage', to = a === 'U' ? FL[0] : 0;
        H.org[a] = true; H.q.push({ [key]: to }, { fn: () => { H.org[a] = false; msg(`${a === 'U' ? 'U/D' : a}-AXIS 原點復歸完成`); } });
        return msg(`${a === 'U' ? 'U/D' : a}-AXIS 原點復歸中`);
      }
      case 'eBuz': H.buzStop = true; return;
      case 'eReset': {
        const left = H.err.filter(e => (e.code === 'E001' && H.emo[e.f]) || (e.ax && !H.servo[e.ax]));
        const n = H.err.length - left.length;
        H.err = left; if (!left.length) { H.serr = {}; }
        return msg(left.length ? `還有 ${left.length} 個異常的原因沒排除（${left[0].text}）` : n ? '異常解除' : '沒有異常');
      }
      case 'hTop': H.hpos = 0; return;
      case 'hEnd': H.hpos = Math.max(0, H.hist.length - 8); return;
      case 'hU10': H.hpos = Math.max(0, H.hpos - 10); return;
      case 'hD10': H.hpos = Math.max(0, Math.min(H.hist.length - 8, H.hpos + 10)); return;
      case 'hU': H.hpos = Math.max(0, H.hpos - 1); return;
      case 'hD': H.hpos = Math.max(0, Math.min(H.hist.length - 8, H.hpos + 1)); return;
      case 'sTop': H.spos = 0; return;
      case 'sEnd': H.spos = Math.max(0, H.shist.length - 8); return;
      case 'sU10': H.spos = Math.max(0, H.spos - 10); return;
      case 'sD10': H.spos = Math.max(0, Math.min(H.shist.length - 8, H.spos + 10)); return;
      case 'sU': H.spos = Math.max(0, H.spos - 1); return;
      case 'sD': H.spos = Math.max(0, Math.min(H.shist.length - 8, H.spos + 1)); return;
      case 'spY': H.spdAx = 'Y'; H.fld = 'nl'; H.kb = ''; return go2('spd');
      case 'spZ': H.spdAx = 'Z'; H.fld = 'nl'; H.kb = ''; return go2('spd');
      case 'nENT': {
        const a = H.spd[H.spdAx], v = parseFloat(H.kb);
        if (isNaN(v)) return; if (v < 0 || v > a.max) { H.kb = ''; return msg(`超出範圍（0 ～ Max SPD ${a.max}）`); }
        a[H.fld] = v; H.kb = ''; return msg('設定完成');
      }
      case 'nCL': H.kb = ''; return;
      case 'nUp': case 'nDn': { const o = ['nl', 'ld', 'jh', 'jl'], i = o.indexOf(H.fld); H.fld = o[(i + (k === 'nUp' ? 3 : 1)) % 4]; H.kb = ''; return; }
    }
    if (k.startsWith('fld:')) { H.fld = k.slice(4); H.kb = ''; return; }
    if (k.startsWith('n:')) { if (H.kb.length < 6) H.kb += k.slice(2); return; }
    if (k.startsWith('sv:')) {                                        // sv:Y:1
      const [, a, v] = k.split(':');
      if (H.mode !== 'manual' && v === '0') return msg('AUTO MODE 中不能關伺服');
      if (enNg()) return msg(enNg());
      if (v === '0' && moving(a === 'Y' ? 'fy' : a === 'Z' ? 'fz' : 'cage')) {
        H.servo[a] = 0; return raise('E011', `${a === 'U' ? 'U/D' : a}-AXIS SERVO OFF WHILE MOVING`, a);
      }
      H.servo[a] = +v; return;
    }
    if (k.startsWith('d:')) {                                         // d:row:col
      const [, r, c] = k.split(':').map(Number), o = [0].concat(FL), i = o.indexOf(H.data[r][c]);
      H.data[r][c] = o[(i + 1) % o.length]; return;
    }
  }
  function press(k) {
    audio();
    H.press = { k, t0: now(), fired: false };
    if (HOLD[k]) return;
    if (CONT[k]) {
      const [ax, dir, jog] = CONT[k], ms = H.ms;
      const why = needManual() || (H.test ? 'TEST MODE 中不能手動操作' : ''); if (why) { H.press = null; return msg(why); }
      const ng = ax === 'cage' ? ngCage(ms) : ax === 'fy' ? ngY(ms, dir > 0, true) : ngZ(ms);
      if (ng) { H.press = null; return msg(ng); }
      delete H.go[ax]; H.cont[ax] = { dir, jog: !!jog };
      return;
    }
    act(k);
  }
  function release() {
    const p = H.press; H.press = null; if (!p) return;
    if (CONT[p.k]) {
      const ax = CONT[p.k][0]; delete H.cont[ax];
      if (ax === 'cage' && H.ms) {                                    // 放開時離樓層很近就自動平層
        const r = Math.round(H.ms.cage); if (Math.abs(H.ms.cage - r) < 0.12) start('cage', r);
      }
    } else if (HOLD[p.k] && !p.fired) msg(`要按住 ${HOLD[p.k]} 秒`);
  }

  // ---------- 統計（MONITOR 用）：看顯示的狀態每一軸什麼時候開始動、停下來 ----------
  const SKEYS = ['cage', 'cd', 'fy', 'fz'].concat(FL.map(f => 'fd' + f));
  function stats(s, dt) {
    const p = H.prev, S = H.st;
    if (p) {
      SKEYS.forEach(k => {
        const a = get(p, k), b = get(s, k), d = b - a, m = S.mv[k];
        if (Math.abs(d) > 1e-6 && Math.abs(d) < 0.5) {
          if (!m) S.mv[k] = { t0: now(), dir: d > 0 ? 1 : -1 };
          if (k === 'cage') S.moveT += dt;
        } else if (m) {
          const key = k + (m.dir > 0 ? '+' : '-');
          S.last[key] = now() - m.t0; S.n[key] = (S.n[key] || 0) + 1; delete S.mv[k];
          if (k === 'cage') S.move++;
          if (k === 'fy' || k === 'fz') H.lastT = S.last[key];
        }
      });
      if (p.foup.m === 'fork' && s.foup.m === 'cv') S.xfer++;
      // 移載機電流（%）：動作中依有無負載給一個值
      const ld = s.foup.m === 'fork', c = H.cur, j = () => Math.random() * 3;
      const dy = s.fy - p.fy, dz = s.fz - p.fz;
      c.y = Math.abs(dy) > 1e-6 ? (ld ? 42 : 28) + j() : 0; c.z = Math.abs(dz) > 1e-6 ? (ld ? 55 : 31) + j() : 0;
      if (dy > 1e-6) c.fm = Math.max(c.fm, c.y); if (dy < -1e-6) c.rm = Math.max(c.rm, c.y);
      if (dz > 1e-6) c.um = Math.max(c.um, c.z); if (dz < -1e-6) c.dm = Math.max(c.dm, c.z);
      c.ya = c.y ? c.ya * 0.9 + c.y * 0.1 : c.ya; c.za = c.z ? c.za * 0.9 + c.z * 0.1 : c.za;
    }
    H.prev = clone(s);
  }

  // ---------- 蜂鳴器 ----------
  let ac = null, beepT = 0;
  function audio() { try { if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); } catch (e) { ac = null; } }
  function beep() {
    if (!ac || ac.state !== 'running') return;
    const o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.value = 2400; g.gain.value = 0.025;
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.18);
  }

  // ---------- 畫面 ----------
  const pbw = k => { const p = H.press; return p && p.k === k && HOLD[k] && !p.fired ? `<i class="pb" style="width:${Math.min(100, (now() - p.t0) / HOLD[k] * 100)}%"></i>` : ''; };
  const K = (k, t, cls, st) => `<div class="k ${cls || ''}${H.press && H.press.k === k ? ' dn' : ''}" data-k="${k}" style="${st || ''}">${t}${pbw(k)}</div>`;
  const P = (t, on, cls, st) => `<div class="lp ${on ? 'on ' : ''}${cls || ''}" style="${st || ''}">${t}</div>`;
  const V = (t, st) => `<div class="v" style="${st || ''}">${t}</div>`;
  const B0 = st => `<div class="bl0" style="${st || ''}"></div>`;
  const G = (t, inner, st) => `<div class="g" style="${st || ''}"><span class="gt">${t}</span>${inner}</div>`;
  const R = (cols, inner, st) => `<div class="row" style="grid-template-columns:${cols};${st || ''}">${inner}</div>`;
  const clk = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const HD = (t, right) => `<div class="hd"><div class="clk">${clk()}</div><div class="ttl">${t}</div>${right ? K(right, right, '', 'width:62px') : ''}</div>`;
  const AME = () => P('AUTO', H.mode === 'auto') + P('MANU', H.mode === 'manual') + P('ERROR', errOn(), 'er');
  const lit = (k, v) => moving(k) ? 'on bl' : v ? 'on' : '';

  const HELP = {
    opening: '開機畫面：碰一下螢幕進入 MAIN MENU',
    main: '切換 AUTO／MANUAL 模式，選擇要看的畫面；TEST OPERATION 只有 MANUAL MODE 才會出現；MAINTENANCE 會先跳出確認視窗；右上角 MENU 回到開機畫面',
    auto: '啟動／停止自動運轉：AUTO READY 亮才能 START；不亮時按 READY STATE 看哪個條件沒成立',
    ready: '自動啟動條件：AUTOMODE、NO ERROR 與各位置燈全亮；MAINTENANCE KS、OVER RUN RETURN、ON CAGE 開關要在 OFF',
    man: '手動操作車廂：先按 OPERATION SW 取得這一層的操作權（其他樓層就不能操作）；CAGE UP／DOWN 按住才會動',
    loader: '手動操作移載叉：LD_Y 伸縮、LD_Z 升降；手動把叉子伸到輸送帶要先按 CV IL Free 解除互鎖。CURRENT 是馬達電流',
    test: 'Lifter 單機循環測試：點 DATA 的格子設定 From ⇒ To，START 按住 2 秒啟動，STOP 做完這一輪停，CLEAR 按住 3 秒清除。TRANSFER 亮：每到一層加做開門＋空叉伸縮（推測）',
    maint: '移載機保養：教導、伺服 ON/OFF、原點復歸、速度設定（要在 MANUAL MODE 並取得操作權）',
    teach: '教導：JOG 按住移動叉子，到位置後 WRITE 按住 3 秒，存成這一層的 Y 軸位置',
    servo: '各軸伺服 ON/OFF：OFF＝馬達放開；動作中關掉會發生伺服異常',
    origin: 'ENT 按住 2 秒，該軸回原點（回原點中閃爍、完成熄滅）',
    spdsel: '選擇要設定速度的軸',
    spd: '點數值欄位，用數字鍵輸入後按 ENT，不能超過 Max SPD',
    err: '目前發生的異常；BUZZER STOP 停蜂鳴器，ERROR RESET 解除（原因沒排除就清不掉）',
    ehist: '異常履歷，最多 100 筆，最新的在最上面',
    serr: '各軸伺服馬達的異常／警告編號', sehist: '伺服異常履歷，最多 100 筆',
    mon: '選擇要監視的畫面',
    arm: '自動運轉監視：From 載貨樓層、To 卸貨樓層、Move 移動指令樓層，Main／Load／UnLd 是程式步序',
    arr: 'Lifter 運轉實績：移動次數、移動時間、搬送次數（開啟網頁後累計）',
    mt: '各裝置最近一次的動作時間', mc: '各裝置累計的動作次數',
    io: '輸入點位 ON/OFF（點位名稱是示意）', il: 'Lifter 和輸送帶之間的 I/L 交握訊號'
  };

  function page() {
    const s = cur(), cf = cfOf(s), f = H.f;
    switch (H.pg) {
      case 'opening': return `<div data-k="open" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;cursor:pointer;border:1px solid #333;background:#fff">
        <div style="font-size:34px;font-weight:bold;letter-spacing:2px">Clean Lifter</div><div style="width:60%;border-top:2px solid #333"></div><div style="font-size:15px">${f}F OPERATION BOX</div></div>`;
      case 'main': return HD('MAIN MENU', 'MENU') + R('repeat(4,1fr)', K('mAuto', 'AUTO<br>MODE', H.mode === 'auto' ? 'on' : '') + K('mMan', 'MANUAL<br>MODE', H.mode === 'manual' ? 'on' : '') +
          P('TEST<br>MODE', H.test) + P('ON THE<br>CAGE', false), 'height:44px') +
        G('SCREEN CHANGE', R('1fr 1fr', K('pg:auto', 'AUTO OPERATION') + K('pg:err', 'ERROR DISPLAY') + K('pg:man', 'MANUAL OPERATION') + K('pg:mon', 'MONITOR') +
          (H.mode === 'manual' ? K('pg:test', 'TEST OPERATION') : B0()) + B0() + B0() + K('mMaint', 'MAINTENANCE'), 'grid-auto-rows:42px'), 'flex:1') +
        (H.pop === 'maint' ? `<div class="pop"><div><b style="text-align:center">MAINTENANCE</b>${K('popMaint', 'LOADER MAINTENANCE', '', 'height:40px')}${K('popX', 'CANCEL', '', 'height:34px')}</div></div>` : '');
      case 'auto': {
        const ready = !readyWhy(), org = s.fy < 0.002 && (s.fz < 0.002 || s.fz > 0.998), hp = s.fy > 0.002 && !L.play && H.mode === 'auto';
        const doors = s.cd < 0.002 && FL.every(x => s.fd[x] < 0.002);
        return HD('AUTO OPERATION', 'MAIN') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:5px">` +
          R('1fr 1fr', P('AUTO READY', ready) + V(posTxt(s), 'justify-content:center;font-size:16px') + P('ALL DOOR<br>CLOSE', doors) + P('CAGE LOADER<br>ORIGIN', org) +
            B0() + P('HP RETURN<br>REQUEST', hp, hp ? 'bl' : '') + K('aStart', 'START', L.play ? 'on' : '') + K('aStop', 'STOP', L.play ? '' : 'on'), 'grid-auto-rows:46px') +
          `<div class="note">※Please confirm the start condition when it is not possible to start.</div></div>` +
          `<div style="display:flex;flex-direction:column;gap:5px">${AME()}<div style="flex:1"></div>${K('pg:ready', 'READY<br>STATE', '', 'height:46px')}</div>`, 'flex:1');
      }
      case 'ready': {
        const pl = (t, on) => P('○ ' + t, on, '', 'justify-content:flex-start;padding-left:8px;min-height:26px');
        return HD('AUTO READY STATUS', 'BACK') + R('1fr 1fr',
          G('MODE/SWITCH', `<div style="display:flex;flex-direction:column;gap:4px">${pl('AUTOMODE', H.mode === 'auto')}${pl('MAINTENANCE KS (OFF=OK)', true)}${pl('OVER RUN RETURN (OFF=OK)', true)}${pl('ON CAGE SW (OFF=OK)', true)}${pl('NO ERROR', !errOn())}</div>`) +
          G('POSITION', `<div style="display:flex;flex-direction:column;gap:4px">${pl('CAGE U/D H.P', !!cf)}${pl('LOADER H.P', s.fy < 0.002)}${pl('CAGE DOOR CLOSE', s.cd < 0.002)}` +
            FL.map(x => pl(x + 'FL DOOR CLOSE', s.fd[x] < 0.002)).join('') + '</div>'), 'flex:1;align-items:start');
      }
      case 'man': {
        const st = H.mode === 'auto' ? 'AUTO MODE' : H.test ? 'TEST MODE' : H.opF === f ? `${f}F MANUAL OK` : H.opF ? `${H.opF}F USING` : 'MANUAL<br>SELECT OK!';
        const up = H.cont.cage && H.cont.cage.dir > 0 || (H.go.cage && H.go.cage.to > s.cage), dn = H.cont.cage && H.cont.cage.dir < 0 || (H.go.cage && H.go.cage.to < s.cage);
        const fk = 'fd' + f;
        return HD('MANUAL OPERATION<br>[LIFTER]', 'MAIN') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:5px">` +
          R('1fr 1fr', V(cf ? cf + 'F POSITION' : posTxt(s), 'justify-content:center;font-size:14px') + V(st, 'justify-content:center;font-weight:bold') + B0() + K('opSw', 'OPERATION SW', H.opF === f ? 'on' : ''), 'grid-auto-rows:42px') +
          R('repeat(3,1fr) 16px 1.2fr', K('cUp', 'CAGE<br>UP', up ? 'on bl' : '') + K('cOpen', 'CAGE<br>OPEN', H.go.cd && H.go.cd.to === 1 ? 'on bl' : s.cd > 0.998 ? 'on' : '') +
            K('fOpen', 'FLOOR<br>OPEN', H.go[fk] && H.go[fk].to === 1 ? 'on bl' : s.fd[f] > 0.998 ? 'on' : '') + '<div></div>' + K('pg:loader', 'LOADER<br>SELECT', '', 'grid-row:span 2') +
            K('cDn', 'CAGE<br>DOWN', dn ? 'on bl' : '') + K('cClose', 'CAGE<br>CLOSE', H.go.cd && H.go.cd.to === 0 ? 'on bl' : s.cd < 0.002 ? 'on' : '') +
            K('fClose', 'FLOOR<br>CLOSE', H.go[fk] && H.go[fk].to === 0 ? 'on bl' : s.fd[f] < 0.002 ? 'on' : '') + '<div></div>', 'grid-auto-rows:52px;margin-top:8px') +
          `</div><div style="display:flex;flex-direction:column;gap:5px">${AME()}</div>`, 'flex:1');
      }
      case 'loader': {
        const c = H.cur, yT = H.teach[cf || 6] / Y_MM, f1 = v => v.toFixed(1);
        const yF = H.go.fy ? (H.go.fy.to > s.fy ? 'on bl' : '') : Math.abs(s.fy - yT) < 0.004 ? 'on' : '';
        const yR = H.go.fy ? (H.go.fy.to < s.fy ? 'on bl' : '') : s.fy < 0.002 ? 'on' : '';
        const zU = H.go.fz ? (H.go.fz.to > s.fz ? 'on bl' : '') : s.fz > 0.998 ? 'on' : '';
        const zD = H.go.fz ? (H.go.fz.to < s.fz ? 'on bl' : '') : s.fz < 0.002 ? 'on' : '';
        return HD('MANUAL OPERATION<br>[LOADER]', 'BACK') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:6px">` +
          `<div class="note" style="font-size:12px;line-height:1.6">` +
          `<div style="display:flex;justify-content:space-between"><span>Max ${f1(c.fm)}% / ${f1(c.um)}%</span><span>TIME ${H.lastT.toFixed(2)} s</span></div>` +
          `<div>Ave ${f1(c.y)}% / ${f1(c.z)}% &nbsp;CURRENT</div><div>Min ${f1(c.rm)}% / ${f1(c.dm)}%</div></div>` +
          R('1fr 1fr', K('yF', 'LD_Y<br>FWD', yF) + K('zU', 'LD_Z<br>UP', zU) + K('yR', 'LD_Y<br>REV', yR) + K('zD', 'LD_Z<br>DOWN', zD), 'grid-auto-rows:62px;padding:0 30px;gap:14px 40px') +
          `</div><div style="display:flex;flex-direction:column;gap:5px">${AME()}<div style="flex:1"></div>${K('ilFree', 'CV<br>IL Free', H.il ? 'on' : '', 'height:46px')}</div>`, 'flex:1');
      }
      case 'test': {
        const fl = v => v ? v + 'F' : '—';
        const rows = H.data.map((d, i) => R('1fr 1fr 22px 1fr', P(`DATA(${i + 1})`, false, '', 'min-height:24px') + K(`d:${i}:0`, fl(d[0]), '', 'min-height:24px') +
          '<div style="text-align:center;align-self:center">⇒</div>' + K(`d:${i}:1`, fl(d[1]), '', 'min-height:24px'))).join('');
        return HD('TEST OPERATION', 'MAIN') + R('1fr 70px', `<div style="display:flex;flex-direction:column;gap:4px">` +
          R('repeat(3,1fr)', K('tMode', 'TEST MODE', H.test ? 'on' : '') + K('tXfer', 'TRANSFER', H.tXfer ? 'on' : '') + K('tCyc', H.tCyc, ''), 'height:34px') + rows +
          R('repeat(3,1fr)', K('tStart', 'START', H.tRun ? 'on' : '') + K('tStop', 'STOP', H.test && !H.tRun ? 'on' : H.tStop && H.tRun ? 'on bl' : '') + K('tClear', 'CLEAR'), 'height:34px') +
          `<div class="note" style="display:flex;justify-content:space-between;font-size:13px"><span>COUNT ${H.tCount}</span><span>TIME ${hms(H.tTime)}</span></div>` +
          `</div><div style="display:flex;flex-direction:column;gap:5px">${AME()}</div>`, 'flex:1');
      }
      case 'maint': return HD('MAINTENANCE', 'MAIN') + R('1fr 1fr',
        G('OPERATION', `<div style="display:flex;flex-direction:column;gap:8px">${K('pg:teach', 'TEACHING', '', 'height:42px')}${K('pg:servo', 'SERVO ON/OFF', '', 'height:42px')}${K('pg:origin', 'ORIGIN RETURN', '', 'height:42px')}</div>`) +
        G('PARAMETER SET', `<div style="display:flex;flex-direction:column;gap:8px">${B0('height:42px')}${K('pg:spdsel', 'SPEED SET', '', 'height:42px')}${B0('height:42px')}</div>`), 'flex:1;align-items:start;gap:14px;margin-top:10px');
      case 'teach': {
        const jy = H.cont.fy && H.cont.fy.jog, jz = H.cont.fz && H.cont.fz.jog;
        return HD('TEACHING', 'BACK') + R('1fr 1fr 1fr 1fr 1fr', K('jHi', 'JOG<br>HIGH', H.jogHi ? 'on' : '') + K('jLo', 'JOG<br>LOW', H.jogHi ? '' : 'on') + B0() +
            V(cf ? cf + 'F' : '—', 'justify-content:center') + K('write', 'WRITE'), 'height:44px') +
          R('1fr 1fr', `<div style="display:flex;flex-direction:column;gap:3px">${P('Y-AXIS[mm]', false, '', 'min-height:22px')}${V((cf ? H.teach[cf] : 0).toFixed(3))}</div>` + B0()) +
          G('PRESENT VALUE', R('1fr 1fr', V('Y ' + (s.fy * Y_MM).toFixed(3)) + V('Z ' + (s.fz * Z_MM).toFixed(3)))) +
          R('repeat(4,1fr)', K('jYf', 'JOG Y<br>FWD', jy && H.cont.fy.dir > 0 ? 'on' : '') + K('jYr', 'JOG Y<br>REV', jy && H.cont.fy.dir < 0 ? 'on' : '') +
            K('jZu', 'JOG Z<br>UP', jz && H.cont.fz.dir > 0 ? 'on' : '') + K('jZd', 'JOG Z<br>DOWN', jz && H.cont.fz.dir < 0 ? 'on' : ''), 'height:50px;margin-top:auto');
      }
      case 'servo': {
        const row = (n, a, k) => { const mv = moving(k); const pc = !H.servo[a] ? 0 : mv ? (a === 'U' ? 58 : a === 'Y' ? H.cur.y : H.cur.z) : (a === 'U' ? 21 : 6) + (s.foup.m === 'fork' ? 4 : 0);
          return `<tr><th>${n}</th><td style="text-align:right">${pc.toFixed(1)} %</td><td>${K(`sv:${a}:1`, 'ON', H.servo[a] ? 'on' : '')}</td><td>${K(`sv:${a}:0`, 'OFF', H.servo[a] ? '' : 'on')}</td></tr>`; };
        return HD('SERVO ON/OFF', 'BACK') + `<table class="tb" style="margin-top:8px"><tr><th></th><th>SERVO<br>CURRENT</th><th colspan="2">SERVO<br>ON/OFF SW</th></tr>` +
          row('Y-AXIS', 'Y', 'fy') + row('Z-AXIS', 'Z', 'fz') + row('U/D-AXIS', 'U', 'cage') + '</table>';
      }
      case 'origin': {
        const row = (n, a, v, at0) => `<tr><th>${n}</th><td style="text-align:right">${v.toFixed(4)}</td><td style="text-align:right">${(H.org[a] === false || at0 ? 2.35 : 0).toFixed(4)}</td>` +
          `<td>${P(a === 'Y' ? 'XA7' : '', at0, '', 'min-height:22px')}</td><td>${K('ent' + a, 'ENT', H.org[a] ? 'on bl' : '')}</td></tr>`;
        return HD('ORIGIN RETURN', 'BACK') + `<table class="tb" style="margin-top:8px"><tr><th></th><th>PRESENT<br>VALUE</th><th>AFTER THE<br>DOG ON</th><th>ORIGIN<br>SENSOR</th><th>RTN<br>SW</th></tr>` +
          row('Y-AXIS', 'Y', s.fy * Y_MM, s.fy < 0.002) + row('Z-AXIS', 'Z', s.fz * Z_MM, s.fz < 0.002) + row('U/D-AXIS', 'U', (s.cage - FL[0]) * FH_MM, Math.abs(s.cage - FL[0]) < 0.003) + '</table>';
      }
      case 'spdsel': return HD('SPEED SET SELECT', 'BACK') + `<div style="display:flex;flex-direction:column;gap:10px;padding:16px 90px">${K('spY', '[Y-AXIS : SLIDE]', '', 'height:46px')}${K('spZ', '[Z-AXIS : LIFT]', '', 'height:46px')}</div>`;
      case 'spd': {
        const a = H.spd[H.spdAx], fv = (k, n) => R('64px 1fr 40px', `<span style="align-self:center">${n}</span>` +
          K('fld:' + k, (H.fld === k && H.kb ? H.kb : a[k].toFixed(1)), H.fld === k ? 'on' : '', 'justify-content:flex-end;background:' + (H.fld === k ? '#fff7c2' : '#fff')) + '<span style="align-self:center">mm/s</span>');
        const kp = ['nUp', 'nDn', 'n:7', 'n:8', 'n:9', 'n:4', 'n:5', 'n:6', 'n:1', 'n:2', 'n:3', 'n:0', 'n:.', 'nCL', 'nENT'];
        const kl = { nUp: '▲', nDn: '▼', nCL: 'CL', nENT: 'ENT' };
        return HD(`SERVO SPEED SET<br>[${H.spdAx === 'Y' ? 'Y-AXIS : SLIDE' : 'Z-AXIS : LIFT'}]`, 'BACK') + R('1fr 170px',
          `<div style="display:flex;flex-direction:column;gap:6px">` + G('Positioning Speed', `<div style="display:flex;flex-direction:column;gap:4px">${fv('nl', 'No Load')}${fv('ld', 'Load')}` +
            R('64px 1fr 40px', `<span style="align-self:center">Max SPD</span>${V(a.max.toFixed(1))}<span style="align-self:center">mm/s</span>`) + '</div>') +
          G('JOG Speed', `<div style="display:flex;flex-direction:column;gap:4px">${fv('jh', 'JOG Hi')}${fv('jl', 'JOG Lo')}</div>`) + '</div>' +
          R('repeat(3,1fr)', kp.map(k => K(k, kl[k] || k.slice(2), '', 'background:#3a4148;color:#fff;min-height:34px')).join(''), 'align-content:start'), 'flex:1');
      }
      case 'err': {
        const lines = H.err.map(e => `<div>${e.code}　${e.text}</div>`).concat(Array(Math.max(0, 8 - H.err.length)).fill('<div></div>')).join('');
        const sv = Object.keys(H.serr).length > 0;
        return HD('ERROR DISPLAY', 'MAIN') + `<div class="lst">${lines}</div>` + R('1fr 1fr 1fr 1fr 1fr', K('pg:ehist', 'ERROR<br>HISTORY') + K('pg:serr', 'SERVO<br>ERROR', sv ? 'on bl' : '') + B0() +
          K('eBuz', 'BUZZER<br>STOP', errOn() && !H.buzStop ? 'on bl' : '') + K('eReset', 'ERROR<br>RESET'), 'height:44px');
      }
      case 'ehist': case 'sehist': {
        const e = H.pg === 'ehist', list = e ? H.hist : H.shist, pos = e ? H.hpos : H.spos, p = e ? 'h' : 's';
        const lines = Array.from({ length: 8 }, (_, i) => { const x = list[pos + i]; if (!x) return '<div></div>';
          return `<div>${pad(pos + i + 1, 3)} ${x.t}　${e ? x.code + ' ' + x.text : (x.ax === 'U' ? 'U/D' : x.ax) + '-AXIS　Err: ' + x.e + '　War: ' + x.w}</div>`; }).join('');
        return HD(e ? 'ERROR HISTORY' : 'SERVO ERROR<br>HISTORY', 'BACK') +
          R('repeat(3,44px) 1fr repeat(3,44px)', K(p + 'Top', '⤒') + K(p + 'U10', '⇈') + K(p + 'U', '▲') + '<div></div>' + K(p + 'D', '▼') + K(p + 'D10', '⇊') + K(p + 'End', '⤓'), 'height:32px') +
          `<div class="lst">${lines}</div>`;
      }
      case 'serr': {
        const row = (n, a) => `<tr><th rowspan="2">${n}</th><td>Err No.</td><td style="text-align:right">${H.serr[a] ? H.serr[a].e : 0}</td></tr><tr><td>War No.</td><td style="text-align:right">${H.serr[a] ? H.serr[a].w : 0}</td></tr>`;
        return HD('SERVO ERROR DISPLAY', 'BACK') + `<table class="tb">${row('Y-AXIS', 'Y')}${row('Z-AXIS', 'Z')}${row('U/D-AXIS', 'U')}</table>` +
          K('pg:sehist', 'SERVO ERROR HISTORY', '', 'height:36px;margin-top:auto');
      }
      case 'mon': return HD('MONITOR SELECT', 'MAIN') + R('1fr 1fr',
        G('DATA MONITOR', `<div style="display:flex;flex-direction:column;gap:8px">${K('pg:arm', 'AUTO RUN<br>MONITOR', '', 'height:44px')}${K('pg:arr', 'AUTO RUN<br>RESULTS', '', 'height:44px')}${K('pg:mt', 'EQUIPMENT<br>MOVE TIME/COUNT', '', 'height:44px')}</div>`) +
        G('SIGNAL MONITOR', `<div style="display:flex;flex-direction:column;gap:8px">${K('pg:io', 'I/O DEVICE<br>MONITOR', '', 'height:44px')}${K('pg:il', 'I/L MONITOR', '', 'height:44px')}${B0('height:44px')}</div>`), 'flex:1;align-items:start;gap:14px;margin-top:10px');
      case 'arm': {
        const r = H.lastR, run = !H.ms, i = r ? r.idx : 0, fl = v => run && v ? v + 'F' : '—';
        const X = L.monitor ? L.monitor() : { from: FLOW.from, to: FLOW.to, move: FLOW.move[i], main: i + 1, load: i >= FLOW.l0 && i <= FLOW.l1 ? i - FLOW.l0 + 1 : 0, unld: i >= FLOW.u0 && i <= FLOW.u1 ? i - FLOW.u0 + 1 : 0, cycle: L.tot };
        const fF = fl(X.from), tF = fl(X.to), mv = fl(X.move), ld = run ? X.load : 0, ud = run ? X.unld : 0;
        const top = FL[FL.length - 1], hh = 250 / FL.length, cy = (top - s.cage) * hh;
        const shaft = FL.slice().reverse().map(x => `<div style="height:${hh}px;border-bottom:1px solid #999;display:flex;align-items:center;padding-left:4px;box-sizing:border-box">${x}F</div>`).join('');
        return HD('AUTO RUN MONITOR', 'MAIN') + R('130px 1fr 80px',
          `<div style="display:flex;flex-direction:column;gap:3px">` + G('MEMORY', R('48px 1fr', `<span>From</span>${V(fF)}<span>To</span>${V(tF)}<span>Move</span>${V(mv)}`, 'align-items:center')) +
          G('STEP DATA', R('48px 1fr', `<span>Main</span>${V(run ? X.main : 0)}<span>Load</span>${V(ld)}<span>UnLd</span>${V(ud)}`, 'align-items:center')) + '</div>' +
          `<div style="position:relative;border:1px solid #333;background:#fff;height:252px">${shaft}<div style="position:absolute;left:46px;right:14px;top:${cy + 3}px;height:${hh - 6}px;background:${s.foup.m === 'fork' ? '#f2a33a' : '#7fb6e6'};border:2px solid #234;box-sizing:border-box;display:flex;align-items:center;justify-content:center;font-size:11px">CAGE${s.foup.m === 'fork' ? ' (FOUP)' : ''}</div></div>` +
          `<div style="display:flex;flex-direction:column;justify-content:flex-end;gap:3px"><span>1CYCLE</span>${V(X.cycle.toFixed(1))}</div>`, 'flex:1');
      }
      case 'arr': return HD('AUTO RUN RESULTS', 'BACK') + `<table class="tb" style="margin-top:14px;font-size:14px"><tr><th>MOVE COUNT</th><td style="text-align:right">${H.st.move} 回</td></tr>` +
        `<tr><th>MOVE TIME</th><td style="text-align:right">${hms(H.st.moveT)}</td></tr><tr><th>TRANSFER COUNT</th><td style="text-align:right">${H.st.xfer} 回</td></tr></table>`;
      case 'mt': case 'mc': {
        const t = H.pg === 'mt', v = k => t ? (H.st.last[k] != null ? H.st.last[k].toFixed(2) + ' s' : '—') : (H.st.n[k] || 0) + ' 回';
        const cell = (n, k) => `<tr><th>${n}</th><td style="text-align:right">${v(k)}</td></tr>`;
        return HD(t ? 'MOVE TIME' : 'MOVE COUNT', 'BACK') + R('1fr 1fr 1fr',
          `<table class="tb"><tr><th colspan="2">LOADER</th></tr>${cell('Y FWD', 'fy+')}${cell('Y REV', 'fy-')}${cell('Z UP', 'fz+')}${cell('Z DOWN', 'fz-')}</table>` +
          `<table class="tb"><tr><th colspan="2">DOOR</th></tr>${cell('CAGE OPEN', 'cd+')}${cell('CAGE CLOSE', 'cd-')}${FL.map(x => cell(x + 'F OPEN', 'fd' + x + '+') + cell(x + 'F CLOSE', 'fd' + x + '-')).join('')}</table>` +
          `<table class="tb"><tr><th colspan="2">UP/DOWN</th></tr>${cell('CAGE UP', 'cage+')}${cell('CAGE DOWN', 'cage-')}</table>`, 'align-items:start;font-size:11px;overflow:hidden;flex:1') +
          (t ? K('pg:mc', 'MOVE COUNT', '', 'height:30px') : '');
      }
      case 'io': {
        const X = [['X00', '5F POSITION', cf === 5], ['X01', '6F POSITION', cf === 6], ['X02', '7F POSITION', cf === 7], ['X03', '8F POSITION', cf === 8], ['X04', '9F POSITION', cf === 9],
          ['X05', 'CAGE DOOR OPEN END', s.cd > 0.998], ['X06', 'CAGE DOOR CLOSE END', s.cd < 0.002], ['X07', 'ALL FL DOOR CLOSE', FL.every(x => s.fd[x] < 0.002)],
          ['X08', 'LD_Y HOME', s.fy < 0.002], ['X09', 'LD_Y FWD END', s.fy > 0.95], ['X0A', 'LD_Z UP END', s.fz > 0.998], ['X0B', 'LD_Z DOWN END', s.fz < 0.002],
          ['X0C', 'FOUP ON FORK', s.foup.m === 'fork'], ['X0D', 'EMO (NC)', !FL.some(x => H.emo[x])], ['X0E', 'MAINTENANCE KS', false], ['X0F', 'OVER RUN SW', false]];
        return HD('I/O MONITOR<br>[X00～X0F]', 'BACK') + R('1fr 1fr', X.map(([a, n, on]) => P(`${a}　${n}`, on, '', 'justify-content:flex-start;padding-left:8px;min-height:26px')).join(''), 'gap:4px');
      }
      case 'il': {
        const on = !H.ms && H.lastR ? (H.lastR.il || L.S[H.lastR.idx].il || []) : [];
        return HD('I/L MONITOR', 'BACK') + R('1fr 1fr', L.SIG.map(n => P(n, on.includes(n), '', 'min-height:34px')).join(''), 'gap:8px;margin-top:10px');
      }
    }
    return '';
  }

  // 自動流程裡 From／To／Move 和 Load／UnLd 步序（從流程的步驟算出來）
  const FLOW = (() => {
    const end = i => L.state(L.starts[i] + L.S[i].d - 0.0005).s, n = L.S.length, o = { move: [] };
    const cages = L.S.map((_, i) => end(i).cage), m = L.S.map((_, i) => end(i).foup.m);
    // Move：這一步開始時車廂所在樓層之後，下一個要去的樓層（沒有要動就是目前樓層）
    for (let i = 0; i < n; i++) {
      const c0 = i ? cages[i - 1] : L.state(0).s.cage; let j = i;
      while (j < n && Math.abs(cages[j] - c0) < 1e-3) j++;
      o.move[i] = Math.round(j < n ? cages[j] : c0);
    }
    const pick = m.indexOf('fork'); o.from = pick >= 0 ? Math.round(cages[pick]) : 0;
    const drop = m.findIndex((x, i) => i > pick && x === 'cv'); o.to = drop >= 0 ? Math.round(cages[drop]) : 0;
    const il = i => L.S[i].il || [];
    o.l0 = L.S.findIndex((_, i) => il(i).includes('Load req')); o.l1 = L.S.findIndex((_, i) => i > o.l0 && il(i).includes('Access Comp'));
    o.u0 = L.S.findIndex((_, i) => il(i).includes('UnLoad req')); o.u1 = L.S.findIndex((_, i) => i > o.u0 && il(i).includes('Access Comp'));
    return o;
  })();

  // ---------- DOM ----------
  const box = document.createElement('div'); box.id = 'lhmi';
  box.innerHTML = `<div class="bt"><b id="lhTitle"></b>${FL.map(x => `<button class="ft" data-f="${x}">${x}F</button>`).join('')}<button id="lhBack" class="ft">回到操作箱前</button>${L.take ? '<button id="lhTake" class="ft"></button><button id="lhNear" class="ft"></button>' : ''}<button class="x" id="lhX" title="離開操作箱">✕</button></div>
    <div class="bd"><div class="side"><div id="lhEmo" title="EMO（再按一次＝旋轉復歸）；3D 操作箱上的紅色按鈕也可以按"></div><span>EMO</span><span id="lhEmoS" style="color:#f08a7a;text-align:center"></span></div>
    <div class="side" style="width:64px"><button id="lhEn" style="width:60px;padding:6px 2px;font-size:12px;line-height:1.25">EN-SW<br>OFF</button><span style="color:#8a96a3;text-align:center">背面致能開關</span></div>
    <div style="flex:1"><div class="far" id="lhFar"></div><div class="msg" id="lhMsg"></div><div class="hlp" id="lhHelp"></div></div></div>`;
  if (L.embed) box.classList.add('emb');
  document.body.appendChild(box);
  const banner = document.createElement('div'); banner.id = 'lhMode'; if (L.embed) banner.classList.add('emb'); document.body.appendChild(banner);
  // 觸控螢幕本體：HTML 用 CSS3D 貼在 3D 操作箱的螢幕位置，跟著相機透視；直接用滑鼠點螢幕上的按鈕
  const scr = document.createElement('div'); scr.id = 'lhScr';
  const cssR = new THREE.CSS3DRenderer(), cssScene = new THREE.Scene(), scrObj = new THREE.CSS3DObject(scr);
  cssR.domElement.id = 'lhCss'; if (L.embed) cssR.domElement.classList.add('emb'); L.canvas.after(cssR.domElement);
  scrObj.rotation.y = Math.PI / 2;                                  // 螢幕面朝 +x（車廂門口那一側）
  // CSS 那一層用放大 1000 倍的座標（公尺 → 公釐）：元素縮放接近 1，Chrome 點擊判定才準
  const KS = 1000, cssCam = new THREE.PerspectiveCamera();
  scrObj.scale.setScalar(L.opScreen(6).w / 536 * KS); scrObj.visible = false; cssScene.add(scrObj);
  const scrPos = new THREE.Vector3();
  const Q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
  let scrW = L.opScreen(6).w;
  function place() {                                                // 主模擬的操作箱可以拿起來（L.scrAt）：位置、朝向、大小都跟著手
    const o = L.scrAt ? L.scrAt() : L.opScreen(H.f); scrW = o.w; scrObj.quaternion.copy(o.q || Q0);
    scrPos.set(0, 0, 0.003 * o.w / L.opScreen(H.f).w).applyQuaternion(scrObj.quaternion); scrPos.x += o.x; scrPos.y += o.y; scrPos.z += o.z;
    scrObj.position.copy(scrPos).multiplyScalar(KS); scrObj.scale.setScalar(scrW / 536 * KS);
  }
  function cssRender() {
    const c = L.camera; cssCam.fov = c.fov; cssCam.aspect = c.aspect; cssCam.near = c.near * KS; cssCam.far = c.far * KS; cssCam.updateProjectionMatrix();
    cssCam.position.copy(c.position).multiplyScalar(KS); cssCam.quaternion.copy(c.quaternion); cssCam.updateMatrixWorld();
    cssR.render(cssScene, cssCam);
  }
  const openBtn = document.createElement('button'); openBtn.id = 'vHmi'; openBtn.textContent = '操作箱面板';
  if (!L.embed) $('top').appendChild(openBtn);
  // 走到操作箱前面：相機飛到螢幕正前方約 0.6 m
  function walkTo() { if (L.approach) return L.approach(); const o = L.opScreen(H.f); L.fly(new THREE.Vector3(o.x + 0.64, o.y + 0.07, o.z - 0.01), new THREE.Vector3(o.x, o.y + 0.02, o.z - 0.01), 1.4); }
  function show(f) {
    if (f && f !== H.f) { H.f = f; H.pg = 'opening'; H.pop = null; if (H.en) setEn(false); }
    H.open = true; box.style.display = 'block'; openBtn.classList.add('on'); place(); walkTo(); render(true);
  }
  function hide() { if (L.held) { L.putBack(true); if (L.tether) L.tether(false); handUi(); } H.open = false; box.style.display = 'none'; banner.style.display = 'none'; scrObj.visible = false; cssRender(); openBtn.classList.remove('on'); release(); L.canvas.style.cursor = ''; if (H.en) setEn(false); if (!L.embed) $('vAll').click(); }
  openBtn.onclick = () => H.open ? hide() : show();
  $('lhX').onclick = hide;
  $('lhBack').onclick = walkTo;
  box.querySelectorAll('.ft[data-f]').forEach(b => b.onclick = () => show(+b.dataset.f));
  function emo(f) {
    audio(); H.emo[f] = !H.emo[f];
    if (H.emo[f]) raise('E001', `EMO STOP (${f}F OPERATION BOX)`); else msg(`${f}F EMO 復歸：到 ERROR DISPLAY 按 ERROR RESET`);
    H.err.forEach(e => { if (e.code === 'E001' && e.f == null) e.f = f; });
    emoMesh(); render(true);
  }
  // 3D 操作箱上的 EMO 按下時壓進去、變暗
  function emoMesh() {
    L.opBoxes.forEach(o => {
      const f = o.userData.opBox;
      if (o.userData.emo) { o.position.z = o.userData.z0 - (H.emo[f] ? 0.01 : 0); o.material.color.setHex(H.emo[f] ? 0x801010 : 0xd02020); }
      if (o.userData.ensw) { const on = H.en && f === H.f; o.material.emissive.setHex(on ? 0x2aa84a : 0x000000); o.position.z = o.userData.z0 + (on ? 0.004 : 0); }
    });
  }
  L.opBoxes.forEach(o => { if (o.userData.emo || o.userData.ensw) { o.material = o.material.clone(); o.userData.z0 = o.position.z; } });
  $('lhEmo').onclick = () => emo(H.f);
  // EN-SW：放開（OFF）時正在動的軸立刻停
  function setEn(v) {
    H.en = v;
    if (!v && anyMove()) { stopAll(); msg('EN-SW 放開：動作停止'); }
    else msg(v ? 'EN-SW ON（握在中段）：可以操作按鈕' : 'EN-SW OFF');
    emoMesh(); render(true);
  }
  $('lhEn').onclick = () => { audio(); setEn(!H.en); };
  L.hmiPress = k => { press(k); release(); render(true); return H.msg; };     // 測試用：照名稱按螢幕上的按鈕
  // 點螢幕：Chrome 在 CSS3D 透視裡的點擊判定不可靠，所以自己算——滑鼠射線打到螢幕平面，換算成畫面上的像素，找那裡的按鈕
  scr.style.pointerEvents = 'none';
  const SW = 536, SHt = 400;
  function scrHit(e) {
    if (!H.open || !scrObj.visible) return null;
    const r = L.canvas.getBoundingClientRect();
    mp.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(mp, L.camera);
    const qi = scrObj.quaternion.clone().invert(), o = ray.ray.origin.sub(scrPos).applyQuaternion(qi), d = ray.ray.direction.applyQuaternion(qi); if (d.z >= 0) return null;   // 換到螢幕自己的座標：+x 右、+y 上、+z 朝外
    const t = -o.z / d.z, px = scrW / SW;
    const u = (o.x + d.x * t) / px + SW / 2, v = -(o.y + d.y * t) / px + SHt / 2;
    if (u < 0 || v < 0 || u > SW || v > SHt) return null;
    const x = u - scr.clientLeft, y = v - scr.clientTop; let best = null, ba = 1e9;
    scr.querySelectorAll('[data-k]').forEach(el => {
      let ex = 0, ey = 0, p = el; while (p && p !== scr) { ex += p.offsetLeft; ey += p.offsetTop; p = p.offsetParent; }
      const w = el.offsetWidth, h = el.offsetHeight;
      if (x >= ex && x <= ex + w && y >= ey && y <= ey + h && w * h < ba) { ba = w * h; best = el.dataset.k; }
    });
    return best || '';                                                  // ''：點在螢幕上但不是按鈕
  }
  // 用 capture 先攔下來：點在螢幕上就不讓 OrbitControls 轉視角
  window.addEventListener('pointerdown', e => {
    if (e.target !== L.canvas || e.button !== 0) return;
    const k = scrHit(e);
    if (k === null) {                                                   // 主模擬：點操作箱也在這裡先攔下來，不然會同時拖曳視角、點到後面的天車
      if (L.embed && boxClick(e)) { mine = true; e.stopPropagation(); e.preventDefault(); }
      return;
    }
    mine = !!L.embed; e.stopPropagation(); e.preventDefault();
    if (k) { press(k); render(true); }
  }, true);
  L.canvas.addEventListener('pointermove', e => { if (!H.open || grab) return; const k = scrHit(e); L.canvas.style.cursor = k ? 'pointer' : ''; });
  let grab = null, mine = false;                                    // grab：正抓著手上的操作箱拖；mine：這次按下是面板的，放開時也不要傳給後面（不然可能選到後面的天車）
  window.addEventListener('pointermove', e => {
    if (!grab) return;
    if (!L.held) { grab = null; return; }
    const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
    if (!grab.moved && Math.hypot(dx, dy) < 5) return;
    const h = L.canvas.getBoundingClientRect().height; grab.moved = true;
    L.holdDrag(true, dx / h, -dy / h); L.canvas.style.cursor = 'grabbing';
  });
  function drop(tap) { if (!grab) return; const g = grab; grab = null; if (!L.held) return; L.holdDrag(false); L.canvas.style.cursor = ''; if (tap && !g.moved) setNear(!L.holdNear); }
  window.addEventListener('pointerup', e => {
    if (H.press) { release(); render(true); }
    drop(true); if (mine) { mine = false; e.stopPropagation(); }
  }, true);
  ['blur', 'pointercancel'].forEach(t => window.addEventListener(t, () => { release(); drop(false); mine = false; }));
  function fit() { cssR.setSize(window.innerWidth, window.innerHeight); }
  window.addEventListener('resize', fit); fit();

  // 3D 裡點操作箱：走到那一層的操作箱前；點紅色 EMO 就是按 EMO
  const ray = new THREE.Raycaster(), mp = new THREE.Vector2(); let down = null;
  function boxClick(e) {
    if (L.embed && !L.held && L.camera.position.x < L.opScreen(H.f).x) return false;   // 從井道後面看過去的不算
    const r = L.canvas.getBoundingClientRect();
    mp.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
    ray.setFromCamera(mp, L.pickCam || L.camera);
    const hit = ray.intersectObjects(L.opBoxes, false)[0]; if (!hit) return false;
    const f = hit.object.userData.opBox, near = H.open && f === H.f && (!L.embed || scrObj.visible);
    if (hit.object.userData.emo && near) emo(f);
    else if (hit.object.userData.ensw && near) setEn(!H.en);
    else if (L.held) { if (hit.object.userData.dock) { if (hit.distance > 1.6) return false; putBack(); } else grab = { x: e.clientX, y: e.clientY, moved: false }; }   // 手持：抓著外殼拖＝移動，點一下＝舉近／放低；點掛架＝掛回去
    else if (L.take && near) take();                                    // 站在前面點外殼＝拿起來
    else if (L.take && !L.active()) take();                             // 俯瞰視角點操作箱＝直接拿在手上
    else show(f);
    return true;
  }
  if (!L.embed) {
    L.canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    L.canvas.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; down = null;
      boxClick(e);
    });
  }
  // 拿起來／掛回去（只有主模擬的人員視角）
  function handUi() {
    if (!L.take) return; const h = L.held; box.classList.toggle('hand', h);
    $('lhTake').textContent = h ? '掛回座上' : '✋ 拿起來'; $('lhTake').classList.toggle('on', h);
    $('lhNear').style.display = h ? '' : 'none'; $('lhNear').textContent = L.holdNear ? '放低' : '舉近看'; $('lhBack').style.display = h ? 'none' : '';
  }
  function setNear(v) { L.holdNear = v; handUi(); }
  let foot = false;                                                 // 手持時：上一張畫面是不是人員視角
  function take() {
    if (!H.open) { H.open = true; box.style.display = 'block'; openBtn.classList.add('on'); place(); }
    if (L.active() && !scrObj.visible) { msg('離操作箱太遠：先走到操作箱前再拿'); walkTo(); return render(true); }
    L.take(); foot = L.active(); L.tether(foot); msg('拿起操作箱：可以邊看邊操作'); handUi(); render(true);
  }
  function putBack() { release(); if (H.en) setEn(false); L.putBack(); if (L.tether) L.tether(false); msg('操作箱掛回座上'); handUi(); if (!L.active()) return hide(); walkTo(); render(true); }
  if (L.take) { $('lhTake').onclick = () => L.held ? putBack() : take(); $('lhNear').onclick = () => setNear(!L.holdNear); handUi(); }
  L.openBox = show; L.closeBox = hide; L.takeBox = take;
  L.info = () => ({ open: H.open, mode: H.mode, err: H.err.length ? H.err[0].code + ' ' + H.err[0].text : '' });   // 「系統功能」卡片顯示用
  // 每一幀畫完 3D 之後畫螢幕：離太遠或從背面看就不顯示（CSS3D 不會被別的東西擋住）
  L.post = () => {
    if (H.open && L.active && !L.active() && !L.held) hide();         // 主模擬：離開人員視角就收起來（拿在手上的話繼續拿著）
    if (L.held && foot !== L.active()) { foot = !foot; L.tether(foot); if (foot && L.tooFar()) walkTo(); }   // 俯瞰 ⇄ 人員視角：站到地上時離操作箱太遠（電纜拉不到）就走到它前面
    if (!H.open) { if (scrObj.visible) { scrObj.visible = false; cssRender(); } return; }
    if (L.scrAt) place();
    const cam = L.camera.position, d = cam.distanceTo(scrPos), front = cam.x > scrPos.x + 0.05;
    scrObj.visible = !!L.held || d < (L.seeDist || 2.6) && front;
    $('lhFar').textContent = scrObj.visible ? (L.note ? L.note() : '') || (L.held ? (L.active() ? '手持中：W/A/S/D 走動、拖曳畫面轉頭；' : '手持中（俯瞰）：照常轉視角、縮放；') + '抓著外殼可以隨意移動，點一下舉近／放低' : '') : '離操作箱太遠，看不到螢幕：按「回到操作箱前」或在 3D 裡點操作箱';
    cssRender();
  };

  let lastHtml = '', rt = 0;
  function render(force) {
    if (!H.open) return;
    if (!force && H.clock - rt < 0.08) return; rt = H.clock;
    const html = page(); if (html !== lastHtml) { scr.innerHTML = html; lastHtml = html; }
    $('lhTitle').textContent = `${H.f}F 操作箱`;
    box.querySelectorAll('.ft[data-f]').forEach(b => b.classList.toggle('on', +b.dataset.f === H.f));
    $('lhEmo').classList.toggle('dn', H.emo[H.f]);
    $('lhEmoS').textContent = H.emo[H.f] ? '按下中' : '';
    $('lhEn').innerHTML = 'EN-SW<br>' + (H.en ? 'ON' : 'OFF'); $('lhEn').classList.toggle('on', H.en);
    $('lhMsg').textContent = H.clock - H.msgT < 8 ? H.msg : '';
    $('lhHelp').textContent = HELP[H.pg] || '';
  }

  // ---------- 每一幀（lifter3d.js 的 loop 呼叫） ----------
  L.hook = (r, dt, rt = dt) => {                                      // rt：實際經過的時間（主模擬有加速、暫停，按住幾秒、蜂鳴器要用實際時間）
    H.clock += rt; H.last = r.s; H.lastR = r;
    // 底下的「播放」按鈕也算 START：手動模式／異常中不能播
    if (L.play && (H.mode !== 'auto' || errOn() || H.ms)) {
      if (H.mode !== 'auto' || errOn()) { L.setPlay(false); msg(H.mode !== 'auto' ? 'MANUAL MODE 中不能自動運轉：先在操作箱面板切回 AUTO MODE' : '異常中不能運轉：先到 ERROR DISPLAY 排除'); if (!H.open) show(); }
      else if (!startAuto() && !H.open) show();
    }
    // 按住幾秒才算的按鈕
    const p = H.press;
    if (p && HOLD[p.k] && !p.fired && now() - p.t0 >= HOLD[p.k]) { p.fired = true; act(p.k); }
    tick(dt);
    stats(cur(), dt);
    if (errOn() && !H.buzStop && (H.open || !L.embed) && H.clock - beepT > 0.5) { beepT = H.clock; beep(); }
    banner.style.display = H.ms ? 'block' : 'none';
    banner.textContent = H.mode === 'manual' ? `MANUAL MODE${H.test ? '（TEST）' : ''}：自動流程暫停，Lifter 由操作箱面板操作` : '面板操作後的狀態：到 AUTO OPERATION 按 START 繼續';
    if (errOn()) { banner.style.display = 'block'; banner.textContent = `異常 ${H.err[0].code}：${H.err[0].text}（操作箱面板 ERROR DISPLAY）`; }
    if (L.embed && !H.open) banner.style.display = 'none';
    render(false);
    if (H.ms) { r.s = H.ms; return true; }
    return false;
  };
})();
