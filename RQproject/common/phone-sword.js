// =====================================================================
//  スマホを剣にする判定（phone-sword.js）
//  手に持つスマホ（setup/phone_ctrl.html）のセンサー値 {ts, a, la, g} を1件ずつ feed() に渡すと、
//  Wiiリモコンの判定と同じ形の「出来事」を返す。ゲーム側は Wii と同じ処理（attack / parry / skStroke / cast）に流すだけでよい。
//
//    const ps = RQPhoneSword.create();
//    for (const ev of ps.feed(m)) { ev.t === 'attack' / 'parry' / 'stroke'(ev.r) / 'zan' / 'exReady' / 'still' }
//
//  使っている考え方（2026-12-04 の測定データで決めた値）
//   ・上向き u … 重力込みの加速度 a から重力抜きの la を引いた「重力」を正規化（端末の姿勢推定がそのまま使える）
//   ・切っ先 tip … スマホの上端（+y）。tip = u の y 成分（+1=切っ先が真上 / −1=真下 / 0=水平）
//   ・角速度 … 端末によって alpha/beta/gamma と x/y/z の対応が違う（Android Chrome は alpha=x）。
//              「角速度から予想した重力の動き」と「実際の重力の動き」を比べて、動いている間に自動で決める
//   ・縦横 … 角速度を「上向きまわり（=横に振る）」と「水平軸まわり（=縦に振る）」に分ける（Wii と同じ）
//   ・パリィ … 振りの一番強い所で切っ先が上に向かって動いていれば振り上げ（Bボタンなし）
//              A（ガード）を押している間は斬りが出ないので、軽い振り上げで即パリィ（Wii の「B＋振り上げ」に当たる操作）
//
//  ブラウザでもNode（測定CSVでの検証）でも動くよう、DOM は使わない。
// =====================================================================
(function(root){
  const DEF = {
    onL:12, onW:250,              // 振りの開始: 重力抜き加速度 m/s² / 角速度 deg/s のどちらかを超えた
    offL:8, offW:150, hold:150,    // 両方これ未満が hold ms 続いたら振り終わり
    maxSw:2500, pre:120,           // 1回の振りの最長 ms（一回転は遅いので Wii より長め）/ 開始前に含める ms
    hitL:28, rearmL:14, rearmK:.5, rearmMs:80, cd:430,   // 斬る/パリィを決める強さ・次の判定を受け付ける条件
    parRate:3, parFall:3, parHold:110, parMax:450, parTipEnd:.6, pendMax:150, parRise:.35,   // パリィ: 山で切っ先が上がる速さ rad/s → 頂点後 parHold ms 下がらない
    gHitL:14, gParRate:1.5, gParRise:.15,   // A（ガード）を押しながらのパリィ: 振りかぶりと間違える心配がないので、弱い山・小さな上がりでよく、頂点を待たずに出す
    // 技の種類（Wii の gyFinish と同じ考え方。値はスマホの測定から）
    minPk:330, rB:.30, rA:.30,
    // 一回転: 横回り |∫| ≥ spin°（ゆっくり長く回した時は spinLong°）。振りの始めと終わりの遅い所は測れないので、実際の一周より少なめの値にしている
    // （横斬りは大きくても 180° くらいなので、300° でも間違えない）。ゆっくり回すと角速度・加速度が小さいので、それぞれ spinPk / spinL まで下げて見る
    spin:300, spinLong:260, spinDur:1.0, spinRatio:.5, spinL:10, spinPk:220,
    heavyV:50, heavyH:40,          // 重い斬り（縦強振 / 横強振）: 加速度の最大 m/s²。練習モードで確かめた値（前は 70 / 78）
    chMin:.8, chL:35,              // ストラッシュ: 右→左の横斬りの前に chMin 秒以上止めていたら、少し弱くても横重にする
    // 突き: 切っ先の向きの回転が小さく（< thrustRot°。手首のひねり＝切っ先の軸まわりの回転は数えない）、切っ先が上がらず、加速度が大きく、さらに次のどちらか
    //  ・切っ先の方向（スマホの上の端）へ押し出す加速度が、加速度の最大の thrustFwd 倍以上（横斬りの加速度は手元向きと横向きなので、ここで分かれる）
    //  ・回転が遅い（角速度の最大 < thrustPk）… 重力を抜いた加速度が取れないスマホ用の予備
    // 手首を返しながら突くと角速度は 400〜800°/s 出るので、角速度だけでは突きと横斬りを分けられない
    thrustRot:150, thrustTip:.5, thrustL:40, thrustFwd:.6, thrustPk:380,
    exTip:.55,                     // 聖剣: 振り下ろす前の静止で切っ先がこれより上（スマホは頭上の構えが少し傾くため Wii の .7 より甘め）
    // 静止（溜め・聖剣）と構え
    stillL:2, stillW:60, stillGap:250, preGap:800,
    // 斬鉄剣: 切っ先を下に向けて上下（上下方向の加速度が ±zanA を交互に）
    zanA:10, zanN:4, zanWin:3500, zanStep:1200, zanTipMax:.45, zanTipMean:-.25,
    exHold:1.0,
  };
  const poseOf = tip => tip > .7 ? 'up' : tip < -.7 ? 'down' : Math.abs(tip) < .5 ? 'flat' : 'mid';
  const R2D = 180/Math.PI;
  const dot = (p, q) => p[0]*q[0] + p[1]*q[1] + p[2]*q[2];
  const cross = (p, q) => [p[1]*q[2] - p[2]*q[1], p[2]*q[0] - p[0]*q[2], p[0]*q[1] - p[1]*q[0]];
  const mag = p => Math.hypot(p[0], p[1], p[2]);
  // 角速度 (alpha, beta, gamma) → 端末の (x, y, z)。0: Android Chrome 型 / 1: 仕様どおり（iPhone）
  const MAPS = [g => [g[0], g[1], g[2]], g => [g[1], g[2], g[0]]];

  function create(opt){
    const P = Object.assign({}, DEF, opt || {});
    // iPhone か（手に持つスマホの端末。ゲームを動かしている端末とは別なので、分かる時は opt.ios で渡す）
    const isIOS = P.ios != null ? !!P.ios : typeof navigator !== 'undefined' && /iP(hone|ad|od)/.test(navigator.userAgent || '');
    const S = {
      P, sign:isIOS ? -1 : 1, signFixed:false,        // iPhone は重力込み加速度の向きが逆（水平の確認で確定）
      map:isIOS ? 1 : 0, mapScore:[0, 0], mapN:0, mapFixed:false,
      lastTs:null, u:null, uPrev:null, tip:0, pose:'flat', L:0, W:0, wv:0, wh:0, up:0,
      ring:[], sw:null,
      lastHit:-1e9, armed:true, lowT:null,
      still:{ on:false, t0:0, t1:0, dur:0, pose:'flat', last:null, fired:false, ts:0, tn:0 },
      zan:{ sg:0, n:0, t0:0, last:0, cd:0, tmax:-1 },
      guard:false,                                    // ゲーム側が A を押している間 true にする（その間の振りは斬らない）
    };

    // 「水平に持ってください」の確認: 画面を上にして静止しているか。ok になった時に重力の向きを確定する
    function flatCheck(m){
      if (!m || !m.a) return { ok:false, why:'nodata' };
      const a = m.a, la = m.la || [0, 0, 0], G = [a[0] - la[0], a[1] - la[1], a[2] - la[2]], gm = mag(G);
      const still = mag(la) < P.stillL && S.W < P.stillW;
      const flat = gm > 7 && Math.abs(G[2])/gm > .9;
      return { ok:still && flat, still, flat, sign:G[2] >= 0 ? 1 : -1 };
    }
    function fixSign(sg){ if (sg !== S.sign){ S.ug = null; S.gl = null; } S.sign = sg; S.signFixed = true; }

    function feed(m){
      const ev = [];
      if (!m || !m.a || !m.g) return ev;
      const ts = m.ts, s = S.sign;
      const a = [m.a[0]*s, m.a[1]*s, m.a[2]*s], la = m.la ? [m.la[0]*s, m.la[1]*s, m.la[2]*s] : null;
      const dt = S.lastTs == null ? 0 : Math.min(.05, Math.max(0, (ts - S.lastTs)/1000)); S.lastTs = ts;
      // 上向き
      let G;
      if (la) G = [a[0] - la[0], a[1] - la[1], a[2] - la[2]];
      else { const k = .1; S.gl = S.gl ? S.gl.map((v, i) => v + (a[i] - v)*k) : a.slice(); G = S.gl; }
      const gm = mag(G) || 1, u = [G[0]/gm, G[1]/gm, G[2]/gm];
      const L = la ? mag(la) : Math.abs(mag(a) - 9.81);
      const up = la ? dot(la, u) : mag(a) - 9.81;
      // 角速度の軸の対応を自動で決める（重力が動いている時だけ比べる）
      if (!S.mapFixed && S.u && dt > 0){
        const fd = [(u[0] - S.u[0])/dt, (u[1] - S.u[1])/dt, (u[2] - S.u[2])/dt], fm = mag(fd);
        if (fm > .5){
          for (let k = 0; k < 2; k++){
            const w = MAPS[k](m.g).map(v => v/R2D), p = cross(w, S.u), pm = mag(p);   // 予想: du/dt = −ω×u = u×ω
            if (pm > 1e-6) S.mapScore[k] += -dot(p, fd)/(pm*fm);
          }
          S.mapN++;
          if (S.mapN >= 25){ const k = S.mapScore[0] >= S.mapScore[1] ? 0 : 1; if (k !== S.map){ S.map = k; S.ug = null; } if (Math.abs(S.mapScore[0] - S.mapScore[1]) > 12) S.mapFixed = true; }
        }
      }
      const w = MAPS[S.map](m.g);   // deg/s
      // 上向きをジャイロで追う（端末の重力推定は速い振りの最中に遅れるため）。静かな時は端末の重力へ寄せる
      const W = mag(w);
      if (!S.ug || dt === 0) S.ug = u.slice();
      else {
        const r = w.map(v => v/R2D), c = cross(S.ug, r);   // du/dt = u×ω
        let n = [S.ug[0] + c[0]*dt, S.ug[1] + c[1]*dt, S.ug[2] + c[2]*dt];
        const k = L < 2 && W < 60 ? .08 : .004;
        n = [n[0] + k*(u[0] - n[0]), n[1] + k*(u[1] - n[1]), n[2] + k*(u[2] - n[2])];
        const nl = mag(n) || 1; S.ug = [n[0]/nl, n[1]/nl, n[2]/nl];
      }
      const ug = S.ug, wv = dot(w, ug), wh = Math.hypot(w[0] - wv*ug[0], w[1] - wv*ug[1], w[2] - wv*ug[2]);
      const tip = ug[1], rate0 = dt > 0 && S.tipPrev != null ? (tip - S.tipPrev)/dt : 0;
      S.rate = S.rate == null ? rate0 : S.rate + (rate0 - S.rate)*.5; S.tipPrev = tip;
      const rate = S.rate;
      (S.tipHist = S.tipHist || []).push(tip); if (S.tipHist.length > 6) S.tipHist.shift();   // 約100ms前の切っ先
      S.u = u; S.tip = tip; S.pose = poseOf(tip); S.L = L; S.W = W; S.wv = wv; S.wh = wh; S.up = la ? dot(la, ug) : up;

      stillUpd(ts, L, W, ev);
      zanDetect(ts, S.up, ev);

      // ---- 斬る / パリィ ----
      // 加速度の山（hitL 以上）ごとに1回。山で切っ先が上がっていれば「パリィ候補」→ 頂点の後も切っ先が下がらなければパリィ。
      // すぐ振り下ろしたら（縦斬りの振りかぶり）候補を捨てて、次の山（振り下ろし）で斬る
      if (!S.armed){
        if (L < Math.max(P.rearmL, P.rearmK*(S.lastPk || 0))){ if (S.lowT == null) S.lowT = ts; if (ts - S.lowT >= P.rearmMs) S.armed = true; }   // 続けて振る時は下がりきらないので、前の山の半分くらいまで下がればよい
        else S.lowT = null;
      }
      if (S.par){
        const q = S.par;
        if (rate <= -P.parFall){ if (P.debug) ev.push({ t:'dbg', m:`パリィ候補→取消 rate${rate.toFixed(1)}` }); S.par = null; S.armed = true; S.lowT = null; flushStroke(ev, null); }   // 振りかぶりだった
        else {
          if (q.top == null && rate < 1) q.top = ts;
          if ((q.top != null && ts - q.top >= P.parHold) || ts - q.ts > P.parMax){
            S.par = null; S.lastHit = ts;
            if (S.guard) flushStroke(ev, null);
            else if (tip < P.parTipEnd){ ev.push({ t:'attack', rate:q.rate, L:q.pk, tip }); if (S.sw) S.sw.hit = S.sw.hit || 'attack'; flushStroke(ev, null); }   // 上がりきらなかった → 普通の斬り
            else { ev.push({ t:'parry', rate:q.rate, L:q.pk, tip }); flushStroke(ev, 'parry'); }
          }
        }
      }
      if (!S.par && S.armed && L >= (S.guard ? P.gHitL : P.hitL) && ts - S.lastHit >= P.cd && !S.pend) S.pend ={ ts, pk:L, rate, tip0:(S.tipHist && S.tipHist[0]) != null ? S.tipHist[0] : tip };
      if (S.pend){
        const q = S.pend;
        if (L > q.pk) q.pk = L;
        if (rate > q.rate) q.rate = rate;     // 振り上げは途中から速くなるので、山までの間の一番速い上がり方を見る
        if (L < q.pk*.85 || ts - q.ts > P.pendMax){
          S.pend = null; S.armed = false; S.lowT = null; S.lastPk = q.pk;
          if (P.debug) ev.push({ t:'dbg', m:`山 L${q.pk.toFixed(0)} rate${q.rate.toFixed(1)} tip${q.tip0.toFixed(2)}→${tip.toFixed(2)}` });
          if (S.guard){   // A を押している間：斬りは出さない。切っ先が上がっていれば、その場でパリィ
            S.lastHit = ts;
            if (q.rate >= P.gParRate && tip - q.tip0 >= P.gParRise){ ev.push({ t:'parry', rate:q.rate, L:q.pk, tip, guard:true }); if (S.sw) S.sw.hit = 'parry'; }
          }
          else if (q.rate >= P.parRate && tip - q.tip0 >= P.parRise && tip > -.6) S.par = { ts, pk:q.pk, rate:q.rate, top:null };
          else { S.lastHit = ts; ev.push({ t:'attack', rate:q.rate, L:q.pk, tip }); if (S.sw) S.sw.hit = S.sw.hit || 'attack'; }
        }
      }

      // ---- 1回の振り（技の種類を決める）----
      const smp = { ts, wv, wh, L, W, tip, fw:la ? la[1] : 0, wt:Math.hypot(w[0], w[2]), gd:!!S.guard };   // fw: 切っ先の方向（端末の +y）への加速度 / wt: 切っ先の向きが変わる回転（ひねり＝y 軸まわりを除く）
      if (!S.sw){
        S.ring.push(smp); while (S.ring.length && ts - S.ring[0].ts > P.pre) S.ring.shift();
        if (L >= P.onL || W >= P.onW){
          const o = S.sw = { t0:S.ring[0].ts, iv:0, ih:0, pv:0, ph:0, pa:0, pw:0, last:null, lastHigh:ts, gPk:false, gn:0, n:0,
                             pre:preCharge(S.ring[0].ts), tip0:S.ring[0].tip, tipMin:1, tipMax:-1, hit:null, pf:0, it:0 };
          for (const r of S.ring) integ(o, r);
          S.ring.length = 0;
        }
      } else {
        const o = S.sw; integ(o, smp);
        if (L >= P.offL || W >= P.offW) o.lastHigh = ts;
        if (ts - o.lastHigh >= P.hold || ts - o.t0 > P.maxSw){
          S.sw = null; const r = finish(o, ts);
          if (S.par) S.held = r; else ev.push({ t:'stroke', r });   // パリィか決まるまで技の判定を待たせる
        }
      }
      return ev;
    }
    function flushStroke(ev, hit){
      if (S.sw && hit) S.sw.hit = hit;
      if (S.held){ const r = S.held; S.held = null; if (hit) r.hit = hit; ev.push({ t:'stroke', r }); }
    }
    function integ(o, s){
      if (o.last){ const dt = Math.min(.05, (s.ts - o.last.ts)/1000); if (dt > 0){ o.iv += s.wv*dt; o.ih += s.wh*dt; o.it += s.wt*dt; } }
      if (Math.abs(s.wv) > Math.abs(o.pv)) o.pv = s.wv;
      if (s.wh > o.ph) o.ph = s.wh;
      if (s.L > o.pa){ o.pa = s.L; o.gPk = s.gd; }   // 一番強く振った瞬間に A を押していたか
      o.n++; if (s.gd) o.gn++;
      if (s.fw > o.pf) o.pf = s.fw;
      if (s.W > o.pw) o.pw = s.W;
      if (s.tip < o.tipMin) o.tipMin = s.tip; if (s.tip > o.tipMax) o.tipMax = s.tip;
      o.last = s;
    }
    // Wii の gyFinish と同じ r を作る（kind: 回転 / 突 / 小 / 横重 / 横 / 縦重 / 縦）
    function finish(o, tEnd){
      const pk = o.pw, aiv = Math.abs(o.iv), tot = aiv + o.ih, ratio = tot > 0 ? aiv/tot : 0, dur = (tEnd - o.t0)/1000;
      const RL = o.iv > 0, pre = o.pre;
      const r = { t0:o.t0, t1:tEnd, pk, ratio, iv:o.iv, ih:o.ih, dur, pa:o.pa, rot:tot, kind:'', pre:null,
                  down:o.tip0 < -.5 || (o.tipMax < P.zanTipMax && o.tipMin < -.6),   // 切っ先が下のまま（斬鉄剣の構え）は技にしない
                  dirLR:RL ? 'RL' : 'LR', hit:o.hit, guard:o.gPk || o.gn >= o.n*.5,   // ガード中の振り＝「一番強く振った瞬間に A」か「振りの半分以上 A」。一瞬触れただけでは捨てない
                   tipMin:o.tipMin, tipMax:o.tipMax, fwd:o.pf, tipRot:o.it, phone:true };
      const charged = pre && pre.pose !== 'down' && pre.dur >= P.chMin;
      // 順番は Wii の skKind と同じ：回転 → 突き（回転が小さい動きなので「小」より先に見る）→ 小 → 横 / 縦
      // （前は「小」→「突き」の順で、突きの角速度に上限がなかったので、本物の突きは「小」に、普通の横斬りが「突き」になっていた）
      if (o.pa >= P.spinL && pk >= P.spinPk && ratio >= P.spinRatio && (aiv >= P.spin || (aiv >= P.spinLong && dur >= P.spinDur))) r.kind = '回転';
      else if (o.it < P.thrustRot && o.tipMax < P.thrustTip && o.pa >= P.thrustL && (o.pf >= P.thrustFwd*o.pa || pk < P.thrustPk)) r.kind = '突';
      else if (o.pa < P.hitL || pk < P.minPk) r.kind = '小';
      else if (ratio >= P.rB) r.kind = o.pa >= P.heavyH || (RL && charged && o.pa >= P.chL) ? '横重' : '横';
      else r.kind = o.pa >= P.heavyV ? '縦重' : '縦';
      // ゲーム側（skStroke）は Wii と同じ「直前の静止 {pose, dur}」を見る。スマホは構えの傾きがばらつくので、続く振りの向きで読み替える
      if (pre){
        const horiz = r.kind === '横' || r.kind === '横重';
        if (!horiz && r.kind !== '突' && pre.tip >= P.exTip) r.pre = { pose:'up', dur:pre.dur };          // 頭上で静止 → 振り下ろし（聖剣）
        else if (horiz && RL && pre.pose !== 'down') r.pre = { pose:'flat', dur:pre.dur };              // 構えて溜め → 右→左（ストラッシュ）
        else r.pre = { pose:pre.pose === 'up' ? 'mid' : pre.pose, dur:pre.dur };
      }
      return r;
    }
    // 静止（|la| と |ω| が小さい）。姿勢が変わったら数え直し。120ms以内の揺れは許す
    function stillUpd(ts, L, W, ev){
      const s = S.still, calm = L < P.stillL && W < P.stillW, p = S.pose;
      if (calm){
        if (!s.on || (p !== s.pose && (p === 'down' || s.pose === 'down'))){ s.on = true; s.t0 = ts; s.pose = p; s.fired = false; s.ts = 0; s.tn = 0; }
        s.pose = p; s.ts += S.tip; s.tn++; s.t1 = ts; s.dur = (ts - s.t0)/1000;
      } else if (s.on && ts - s.t1 > P.stillGap){ s.on = false; s.last = { t0:s.t0, t1:s.t1, pose:s.pose, tip:s.tn ? s.ts/s.tn : S.tip }; s.dur = 0; }
      if (s.on && s.pose === 'up' && s.dur >= P.exHold && !s.fired){ s.fired = true; ev.push({ t:'exReady' }); }
    }
    function preCharge(t){
      const s = S.still, g = s.on ? { t0:s.t0, t1:s.t1, pose:s.pose, tip:s.tn ? s.ts/s.tn : S.tip } : s.last;
      if (!g || t - g.t1 > P.preGap) return null;
      return { pose:g.pose, dur:(g.t1 - g.t0)/1000, tip:g.tip };
    }
    // 斬鉄剣: 上下方向の加速度が ±zanA を交互に zanN 回（1回の間隔 zanStep ms 以内・全体 zanWin ms 以内）。
    // その間ずっと切っ先が zanTipMax より上がらない（=頭上へ振りかぶる縦斬りとは別）
    function zanDetect(ts, up, ev){
      const Z = S.zan, tp = S.u ? S.u[1] : S.tip;   // 切っ先の向きは端末の重力推定で見る（ゆっくりした平均なので遅れは問題にならず、ずれがたまらない）
      if (Z.n){ if (tp > Z.tmax) Z.tmax = tp; Z.ts += tp; Z.tc++; }
      const sg = up > P.zanA ? 1 : up < -P.zanA ? -1 : 0;
      if (!sg || sg === Z.sg) return;
      if (ts - Z.last > P.zanStep || !Z.n){ Z.n = 0; Z.t0 = ts; Z.tmax = tp; Z.ts = 0; Z.tc = 0; }
      Z.sg = sg; Z.n++; Z.last = ts;
      if (Z.tmax > P.zanTipMax){ Z.n = 1; Z.t0 = ts; Z.tmax = tp; Z.ts = 0; Z.tc = 0; return; }   // 切っ先が上がった → ここから数え直し
      const low = Z.tc ? Z.ts/Z.tc < P.zanTipMean : tp < P.zanTipMean;   // 平均して切っ先が下向き（突きは水平なので除外）
      if (Z.n >= P.zanN && low && ts - Z.t0 < P.zanWin && ts > Z.cd){ Z.n = 0; Z.sg = 0; Z.cd = ts + 3000; ev.push({ t:'zan' }); }
    }
    function reset(){ S.sw = null; S.ring.length = 0; S.pend = null; S.par = null; S.held = null; S.armed = true; S.zan.n = 0; S.zan.sg = 0; }
    return { S, P, feed, flatCheck, fixSign, preCharge, reset, poseOf };
  }
  root.RQPhoneSword = { create, DEF, poseOf };
  if (typeof module !== 'undefined') module.exports = root.RQPhoneSword;
})(typeof window !== 'undefined' ? window : globalThis);
