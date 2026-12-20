// =====================================================================
//  剣のキャリブレーション窓（sword-calib.js）
//  ボス登場の演出（boss-intro.js）で、スライムが咆哮した後・戦闘開始の前に出す。
//    ① 「キャリブレーションを開始します」
//    ② 「剣を静止してください」（Wiiリモコンのジャイロのゼロ点を測る。進み具合のバー付き）
//    ③ 「キャリブレーション完了」
//    ④ 「剣を振ってこのウィンドウを破壊してください」→ 振るとパネルが砕けて BATTLE START
//  全画面ではなく、HOMEメニューと同じようにカメラの前の板として出すので、外の映像（カメラ・ボス）は見えたまま。
//  ゴーグルの2画面でも左右どちらの目にも見える。
//
//  Wiiリモコンがつながっていない時は「Wiiリモコンをつないでください」で待つ（剣士はマウスでは戦わない）。
//  ジャイロ（MotionPlus）がないWiiリモコンの時は ②③ を飛ばして ④ だけ。
//  スマホコントローラーで遊ぶ時（ゲーム側の window.RQ_PHONE）は ② が「スマホを画面を上にして水平に持ってください」になる
//  （水平で静止したら、その向きを基準にする。④ はスマホで振って砕く）。
//  ゴーグル＋スマホの時は、水平の後に「剣の位置合わせ」（common/phone-sword-pose.js。画面の剣を手のスマホの向きどおりに動かす）：
//    手のスマホに十字キーのある画面を出して、↑↓ 腕の長さ（肩から握りまで。既定 60cm）/ ←→ 肩の左右の位置 / 剣の先を正面に向けて Ⓐ で決定（向きも合わせる）
//    ゲーム側で使うもの：window.RQ_SWPOSE（剣の見た目）/ RQ_CALIB_KEY(k)（ボタンを先に渡す）/ RQ_PHONE_PAD（true の間は十字キーの画面）
//
//  ゲーム本体の <script> と boss-intro.js より後ろで読み込む：<script src="../common/sword-calib.js"></script>
//  使うもの：THREE / camera / wii / ctl / calStart / stillUpd / actx / vol / shake / wiiRumble
// =====================================================================
(function(){
  if (typeof THREE === 'undefined' || typeof camera === 'undefined' || typeof wii === 'undefined' || typeof calStart !== 'function') return;

  const T_INTRO = 1.4, T_DONE = 1.3, T_ARM = .45, T_BREAK = 1.0, T_WAIT_MP = 4.0;   // 秒
  const C = { on:false, ph:'', t0:0, done:null, frags:[], drawn:'', mpWait:0 };
  const now = () => performance.now()/1000;
  const PHN = () => (window.RQ_PHONE && RQ_PHONE.active()) ? RQ_PHONE : null;   // スマホコントローラーで遊んでいる時
  const useWii = () => !!wii.dev || !!PHN();
  const T_FLAT = .8;   // 水平に静止してほしい秒数
  // 剣の見た目をスマホの向きに合わせる時（ゴーグル＋スマホ）。その時だけ「剣の位置合わせ」をする
  const SWP = () => (window.RQ_SWPOSE && PHN() && typeof head !== 'undefined' && head.on) ? RQ_SWPOSE : null;

  // ---------- 音 ----------
  const ac = () => { try { actx = actx || new AudioContext(); if (actx.state === 'suspended') actx.resume(); return actx; } catch (e){ return null; } };
  const V = () => (typeof vol === 'number' ? vol : .8);
  function tone(f, at, dur, peak, type = 'sine'){
    const a = ac(); if (!a) return; const t = a.currentTime + at, o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.value = f; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak*V(), t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + .05);
  }
  const SND = {
    open(){ tone(880, 0, .12, .12); tone(1320, .07, .18, .1); },                          // ピポッ
    ok(){ tone(988, 0, .14, .16, 'triangle'); tone(1319, .1, .14, .16, 'triangle'); tone(1976, .2, .4, .12, 'triangle'); },
    glass(){   // ガシャーン
      const a = ac(); if (!a) return; const t = a.currentTime, n = a.createBuffer(1, a.sampleRate*.8, a.sampleRate), d = n.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random()*2 - 1)*Math.pow(1 - i/d.length, 3);
      const s = a.createBufferSource(), b = a.createBiquadFilter(), g = a.createGain(); s.buffer = n; b.type = 'highpass'; b.frequency.value = 2200;
      g.gain.value = .5*V(); s.connect(b); b.connect(g); g.connect(a.destination); s.start(t);
      tone(90, 0, .3, .35);   // ドン
      for (let i = 0; i < 9; i++) tone(2400 + Math.random()*3600, .02 + Math.random()*.35, .25 + Math.random()*.3, .05);   // チリチリ
    },
  };

  // ---------- 表示（キャンバスに描いて、カメラの前の板に貼る。HOMEメニューより少し小さい窓）----------
  const PW = 1.9, PH = 1.07, PZ = -2.6;
  const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 576;
  const cx = cv.getContext('2d'), tex = new THREE.CanvasTexture(cv);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map:tex, transparent:true, depthTest:false, depthWrite:false }));
  board.position.set(0, .05, PZ); board.renderOrder = 998; board.frustumCulled = false; board.visible = false; camera.add(board);

  function draw(main, sub, col, pct, slash){
    const W = cv.width, H = cv.height;
    cx.clearRect(0, 0, W, H);
    cx.fillStyle = 'rgba(4,12,22,.82)'; cx.strokeStyle = col; cx.lineWidth = 6;
    cx.beginPath(); cx.roundRect ? cx.roundRect(8, 8, W - 16, H - 16, 36) : cx.rect(8, 8, W - 16, H - 16); cx.fill(); cx.stroke();
    cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.fillStyle = '#ffd35a'; cx.font = 'bold 34px sans-serif'; cx.fillText('⚔ SWORD CALIBRATION', W/2, 64);
    cx.fillStyle = 'rgba(122,231,255,.35)'; cx.fillRect(60, 100, W - 120, 3);
    const L = main.split('\n'), fs = L.some(l => l.length > 12) ? 56 : 70, y0 = H/2 + 6 - (L.length - 1)*fs*.6 - (pct != null ? 30 : 0);
    cx.shadowColor = col; cx.shadowBlur = 16; cx.fillStyle = '#ffffff'; cx.font = `900 ${fs}px sans-serif`;
    L.forEach((l, i) => cx.fillText(l, W/2, y0 + i*fs*1.2)); cx.shadowBlur = 0;
    if (pct != null){
      const bx = 140, by = H/2 + 70, bw = W - 280, bh = 30;
      cx.fillStyle = 'rgba(255,255,255,.12)'; cx.fillRect(bx, by, bw, bh);
      cx.fillStyle = col; cx.fillRect(bx, by, bw*Math.max(0, Math.min(1, pct/100)), bh);
      cx.strokeStyle = 'rgba(255,255,255,.4)'; cx.lineWidth = 2; cx.strokeRect(bx, by, bw, bh);
    }
    if (sub){ cx.fillStyle = '#9fb4c8'; cx.font = '30px sans-serif'; cx.fillText(sub, W/2, H - 58); }
    if (slash){   // 斬られた跡（砕ける直前の1枚）
      cx.save(); cx.strokeStyle = '#ffffff'; cx.shadowColor = '#7ae7ff'; cx.shadowBlur = 30; cx.lineWidth = 14; cx.lineCap = 'round';
      cx.beginPath(); cx.moveTo(W*.08, H*.12); cx.lineTo(W*.92, H*.88); cx.stroke(); cx.restore();
    }
    tex.needsUpdate = true;
  }
  // 同じ内容なら描き直さない（毎フレーム呼ぶので）
  function show(main, sub, col, pct){ const k = [main, sub, col, pct].join('|'); if (k === C.drawn) return; C.drawn = k; draw(main, sub, col, pct); }

  // ---------- 砕ける ----------
  function shatter(){
    if (C.ph === 'break') return;
    C.ph = 'break'; C.t0 = now(); C.drawn = '';
    draw('', '', '#ffffff', null, true);
    board.visible = false;
    const NX = 8, NY = 5, fw = PW/NX, fh = PH/NY;
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++){
      const g = new THREE.PlaneGeometry(fw*.98, fh*.98), uv = g.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, (i + uv.getX(k))/NX, (j + uv.getY(k))/NY);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map:tex, transparent:true, depthTest:false, depthWrite:false, side:THREE.DoubleSide }));
      const x = -PW/2 + fw*(i + .5), y = -PH/2 + fh*(j + .5) + board.position.y;
      m.position.set(x, y, PZ); m.renderOrder = 998; m.frustumCulled = false; camera.add(m);
      const dx = x + (Math.random() - .5)*.3, dy = y - board.position.y + (Math.random() - .5)*.3, l = Math.hypot(dx, dy) || 1, sp = 1.6 + Math.random()*2.2;
      m.userData = { vx:dx/l*sp, vy:dy/l*sp + 1.2, vz:.6 + Math.random()*1.4, rx:(Math.random() - .5)*14, ry:(Math.random() - .5)*14, rz:(Math.random() - .5)*10 };
      C.frags.push(m);
    }
    SND.glass();
    try { shake = Math.max(typeof shake === 'number' ? shake : 0, .45); } catch (e){}
    try { wiiRumble(220); } catch (e){}
  }
  function clearFrags(){ for (const m of C.frags){ camera.remove(m); m.geometry.dispose(); m.material.dispose(); } C.frags.length = 0; }

  // ---------- 進行 ----------
  function go(ph){ C.ph = ph; C.t0 = now(); C.drawn = ''; C.warn = 0; window.RQ_PHONE_PAD = ph === 'arm'; }   // 剣の位置合わせの間は手のスマホに十字キーの画面
  function afterIntro(){
    if (!useWii()){ go('nowii'); return; }
    if (PHN()){ go('flat'); return; }
    const m = wii.mp;
    if (m.ok){ calStart(); go('still'); return; }
    if (m.state === 'none'){ go('swing'); return; }   // ジャイロなし
    go('wait');
  }
  let last = 0;
  function tick(){
    if (!C.on) return;
    requestAnimationFrame(tick);
    const t = now(), el = t - C.t0, m = wii.mp, dt = Math.min(.05, t - (last || t)); last = t;
    if (C.ph !== 'break'){ board.visible = true; const s = el < .18 && C.ph === 'intro' ? .6 + .4*el/.18 : 1; board.scale.setScalar(C.ph === 'swing' ? s*(1 + .015*Math.sin(t*9)) : C.ph === 'arm' ? .7 : s); board.position.y = C.ph === 'arm' ? .5 : .05; }
    switch (C.ph){
      case 'intro':
        show('キャリブレーションを\n開始します', '', '#7ae7ff');
        if (el >= T_INTRO) afterIntro(); break;
      case 'nowii':   // Wiiリモコンがつながるまで待つ
        show('Wiiリモコンか\nスマホをつないでください', '右上の 🎮 Wii接続 / スマホコントローラーはPCの中継ページへ', '#ffb35a');
        if (useWii()) afterIntro(); break;
      case 'wait':   // Wiiリモコンのジャイロがまだ準備中
        show('剣を準備中…', 'Wiiリモコンのジャイロを確認しています', '#7ae7ff');
        if (!useWii()){ go('nowii'); break; }
        if (m.ok){ calStart(); go('still'); break; }
        if (m.state === 'none' || el >= T_WAIT_MP) go('swing'); break;
      case 'still':
        if (!useWii()){ go('nowii'); break; }
        if (!m.ok){ go('wait'); break; }
        if (m.calibrated){ SND.ok(); try { wiiRumble(120); } catch (e){} go('done'); break; }
        if (!m.cal) calStart();   // ほかの所で止められた時の保険
        show('剣を静止してください', m.calPct > 0 ? 'そのまま…' : 'Wiiリモコンを動かさずに持ってください', '#7ae7ff', m.calPct || 0); break;
      case 'flat': {   // スマホ: 画面を上にして水平に静止
        const ph = PHN(); if (!ph){ go('nowii'); break; }
        const d = ph.flatDur();
        if (d >= T_FLAT){
          ph.fixFlat(); SND.ok(); try { wiiRumble(120); } catch (e){}
          const sp = SWP(); go(sp && sp.alignForward() ? 'arm' : 'done'); break;   // 水平に持った向き＝正面として剣の向きを合わせ、剣の位置合わせへ
        }
        show('スマホを画面を上にして\n水平に持ってください', d > 0 ? 'そのまま…' : '剣を構えるように、動かさずに', '#7ae7ff', Math.round(d/T_FLAT*100)); break;
      }
      case 'arm': {   // 剣の位置合わせ（ゴーグル＋スマホ）
        const sp = SWP(); if (!sp){ go('done'); break; }
        const cm = v => Math.round(v*100), side = cm(sp.P.side), w = C.warn && t - C.warn < 1.5;
        show(`腕の長さ ${cm(sp.P.arm)}cm（↑↓）\n左右 ${side > 0 ? '右' : side < 0 ? '左' : ''}${Math.abs(side)}cm（←→）`,
          w ? '剣の先を前（正面）に向けて Ⓐ を押してください' : '剣の先を正面に向けて Ⓐ で決定', w ? '#ffb35a' : '#7ae7ff'); break;
      }
      case 'done':
        show('✔ キャリブレーション完了', '', '#5fe07a');
        if (el >= T_DONE) go('swing'); break;
      case 'swing':
        if (!useWii()){ go('nowii'); break; }
        if (PHN() && el >= T_ARM && PHN().swingAt > (C.t0 + T_ARM)*1000){ shatter(); break; }   // スマホで振った
        show('剣を振って\nこのウィンドウを破壊してください', '', '#ffb35a'); break;
      case 'break':
        for (const f of C.frags){ const u = f.userData; u.vy -= 6*dt; f.position.x += u.vx*dt; f.position.y += u.vy*dt; f.position.z += u.vz*dt;
          f.rotation.x += u.rx*dt; f.rotation.y += u.ry*dt; f.rotation.z += u.rz*dt; f.material.opacity = Math.max(0, 1 - el/T_BREAK); }
        if (el >= T_BREAK){ const d = C.done; stop(); if (d) d(); }
        break;
    }
  }
  function stop(){ C.on = false; C.ph = ''; board.visible = false; clearFrags(); window.RQ_PHONE_PAD = false; }
  // 手のスマホのボタン（ゲームの phoneBtn から先に呼ばれる）。剣の位置合わせの間は ↑↓←→ と Ⓐ をここで使う（true = 使った）
  window.RQ_CALIB_KEY = k => {
    const sp = SWP(); if (!C.on || C.ph !== 'arm' || !sp || k === 'home') return false;
    if (k === 'up') sp.setArm(sp.P.arm + .05); else if (k === 'down') sp.setArm(sp.P.arm - .05);
    else if (k === 'right') sp.setSide(sp.P.side + .02); else if (k === 'left') sp.setSide(sp.P.side - .02);
    else if (k === 'a'){ if (sp.alignForward()){ SND.ok(); try { wiiRumble(120); } catch (e){} go('done'); } else C.warn = now(); }
    C.drawn = ''; return true;
  };

  // 振りの検出：通常攻撃と同じ「加速度の大きさがWii振り感度を超えた」で砕く（ジャイロなしでも使える）
  if (typeof stillUpd === 'function'){
    const orig = stillUpd;
    stillUpd = function(x, y, z, a, t){
      if (C.on && C.ph === 'swing' && now() - C.t0 >= T_ARM && useWii() && a > wii.th) shatter();
      return orig.apply(this, arguments);
    };
  }

  // boss-intro.js から呼ばれる
  window.RQ_PRE_BATTLE = done => {
    stop(); C.on = true; C.done = done; last = 0; go('intro'); SND.open(); requestAnimationFrame(tick);
    return {
      tap(){},   // スタート（クリック / Ⓐ / ＋）では砕けない。剣を振って砕く
      stop,
    };
  };
})();
