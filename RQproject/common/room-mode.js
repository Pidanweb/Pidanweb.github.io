// =====================================================================
//  部屋モード（room-mode.js）… ゴーグルのゲーム全部（剣士・ガンナー・練習）で共通
//
//  PC の setup/hub.html が決めた「ボスの位置・大きさ」と「PCのカメラで見た足の位置」を使って、
//  現実の部屋の床にボスを立たせる。ボスの位置と大きさは hub だけで決める（ゲームごとの設定はしない）。
//
//  hub から届くもの（ゲームの relayData から RQRoom.msg(m) に渡す）
//    {t:'cal', ok, O:{x,z} 立ち位置, C:{x,z} ボスの足元, eye 目の高さ, cid, bossH ボスの高さ m}
//    {t:'feet', ok, x, z} 今の足の位置（床座標）
//  hub へ送るもの
//    {t:'bossSet', x, z} … 📍 ボスを置く（照準の先の床）。hub が保存して、cal で全部のゲームに配り直す
//    {t:'bossReset'}     … キャリブレーションの位置に戻す
//
//  ページが用意しておくもの（グローバル）:
//    THREE, scene, camera, head, P{x,z}, B{x,z}, R（let：ボスの半径）, HOVER（let：ボスの待機位置 Z）,
//    state, floor, gridTex, canvasTex, FONT, relay{conn}, popCam（なくてもよい）, menuOn（なくてもよい）
//  ページから呼ぶもの:
//    relayData の中:   if (window.RQRoom && RQRoom.msg(m)) return;
//    PCとの接続が切れた: RQRoom.lost()
//    毎フレーム（プレイヤーの移動のあと・カメラを置く前）: RQRoom.step(dt)
//    headRecenter の中: const rr = RQRoom.recenter(H_E); → rr.psi を正面の向きに、rr.msg を表示
//    headApply の中（向きを入れたあと）: if (RQRoom.applyCam(sh)) …（部屋モードの時はカメラの位置・向きをここで決める）
//    ゲームを始める所（startGame など）の最初: if (window.RQRoom && RQRoom.gate()) return;
//      … 向き合わせがまだなら、その Ⓐ を「向き合わせ」に使ってスタートしない（もう一度 Ⓐ でスタート）
//
//  向き合わせについて：スマホのジャイロは「どれだけ回ったか」しか分からず、部屋のどちらを向いているかは分からない。
//  ゴーグル開始時（と、PCとつながって最初の cal）の自動の正面合わせは「いま PC のカメラの方を向いている」と仮に決めるだけなので、
//  別の方を向いて始めると部屋全体（ボス・床・PCカメラの印）がその分回ってしまう。
//  そこで自動の合わせは「仮」とし、PCのカメラの方を向いて Ⓐ / − / メニューの向き合わせ を押すまでスタートさせない（視界の上に案内を出す）
//  あると使う設定（ガンナーの設定画面にある。無ければ既定値）:
//    #xrAlign（− で合わせる方向 cam/boss）, #xrEye（床の高さの補正 cm）, #xrGrid（床グリッド）, #xrOrb（周回モード）, #roomStat
// =====================================================================
(function(){
  if (typeof THREE === 'undefined' || typeof camera === 'undefined' || typeof P === 'undefined' || typeof B === 'undefined') return;
  const $e = id => document.getElementById(id);
  const opt = (id, def) => { const e = $e(id); return !e ? def : e.type === 'checkbox' ? e.checked : e.value; };
  const pop = (t, c, a, b) => { try { popCam(t, c, a, b); } catch (e){} };
  const stat = t => { const e = $e('roomStat'); if (e) e.textContent = t; };
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e){ return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e){} };
  const isMenu = () => { try { return !!menuOn; } catch (e){ return false; } };
  const conn = () => { try { return relay.conn && relay.conn.open ? relay.conn : null; } catch (e){ return null; } };
  const send = m => { const c = conn(); if (!c) return false; try { c.send(m); return true; } catch (e){ return false; } };
  const D_MIN = 1;          // ボスの体の表面から立ち位置まで、最低これだけ離す（体当たりがすぐ当たらないように）
  const HOVER0 = -8.5;      // 部屋モードでない時のボスの待機位置
  const ORB_TAU = 1.2;      // 周回モード：回り込んだ方向へ戦う向きが付いてくる速さ（秒）
  const EYE_ADJ_KEY = 'rqgun_eyeadj', EYE_MEAS_KEY = 'rqgun_eye_meas';

  const room = { on:false, C:null, O:null, calO:null, D:8.5, yaw:0, Ox:0, Oz:0, eye:1.58, eye0:1.58,
    feetF:null, feetT:-1e9, src:'', gx:undefined, gz:undefined, bossH:null, last:null, aligned:false };
  const feet = () => room.feetF && performance.now() - room.feetT < 500 ? room.feetF : null;
  const eyeAdj = () => { const e = $e('xrEye'); return (e ? +e.value : +(lsGet(EYE_ADJ_KEY) || 0))/100; };
  function setG(yaw){ room.yaw = yaw; room.Ox = room.C.x + room.D*Math.sin(yaw); room.Oz = room.C.z + room.D*Math.cos(yaw); }
  // 床座標 → ゲーム座標（ゲームは「立ち位置が原点・ボスが -Z」）
  function toG(p){ const c = Math.cos(room.yaw), s = Math.sin(room.yaw), dx = p.x - room.Ox, dz = p.z - room.Oz; return { x:c*dx - s*dz, z:s*dx + c*dz }; }
  // ゲーム座標 → 床座標
  function toF(gx, gz){ const c = Math.cos(room.yaw), s = Math.sin(room.yaw); return { x:room.Ox + c*gx + s*gz, z:room.Oz - s*gx + c*gz }; }

  // ---- 床グリッドと「PCカメラ」の印 ----
  const pcMark = new THREE.Group(); scene.add(pcMark); pcMark.visible = false;
  pcMark.add(new THREE.Mesh(new THREE.RingGeometry(.22, .3, 32), new THREE.MeshBasicMaterial({ color:0xffd35a, transparent:true, opacity:.9, depthWrite:false, side:THREE.DoubleSide })));
  pcMark.children[0].rotation.x = -Math.PI/2; pcMark.children[0].position.y = .02;
  { const t = canvasTex(256, 64, (x, w, h) => { x.fillStyle = '#ffd35a'; x.font = 'bold 40px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('PCカメラ', w/2, h/2); });
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map:t, transparent:true, depthWrite:false })); sp.scale.set(.8, .2, 1); sp.position.y = .35; pcMark.add(sp); }
  floor.rotation.order = 'YXZ';
  const F0 = { px:floor.position.x, py:floor.position.y, pz:floor.position.z, rx:gridTex.repeat.x, ry:gridTex.repeat.y };
  function floorReset(){ gridTex.repeat.set(F0.rx, F0.ry); floor.position.set(F0.px, F0.py, F0.pz); floor.rotation.set(-Math.PI/2, 0, 0); pcMark.visible = false; }

  // ---- hub のキャリブレーション（ボスの位置・大きさ・立ち位置）----
  function cal(m){
    if (!m.ok){ room.on = false; HOVER = HOVER0; floorReset(); stat('部屋モード: OFF（' + (m.msg || 'PC側でキャリブレーションが未設定') + '）'); return; }
    room.last = m; room.calO = m.O;
    if (m.bossH >= .4){ room.bossH = +m.bossH; R = m.bossH/2; }   // ボスの大きさは hub で決める
    const O = m.O, dx = m.C.x - O.x, dz = m.C.z - O.z, d = Math.hypot(dx, dz) || 1;
    room.D = Math.max(R + D_MIN, d);   // 近すぎる時は、ゲーム上の待機距離だけ広げる（ボスは指定した位置のまま）
    room.C = { x:m.C.x, z:m.C.z }; room.O = O;
    room.eye0 = m.eye || 1.58;
    try { const e = JSON.parse(lsGet(EYE_MEAS_KEY) || 'null'); if (e && Math.hypot(e.Ox - O.x, e.Oz - O.z) < .05) room.eye0 = e.h; } catch (er){}
    room.eye = room.eye0 + eyeAdj();
    HOVER = -room.D; setG(Math.atan2(-dx, -dz));
    if (!room.on) head.need0 = true;   // 最初の1回だけ向きを合わせる（途中でボスの位置が変わっても合わせ直さない）
    room.on = true;
    gridTex.repeat.set(20, 40);   // 1マス = 1m
    stat(`部屋モード: ON ✅ ボスは立ち位置から ${d.toFixed(1)}m 先・高さ ${(R*2).toFixed(1)}m（hubで設定）`);
  }

  // ---- 周回モード：ボスの周りを回り込むと、戦う向き（ゲームの -Z）が付いてくる ----
  function orbit(dt){
    const f = feet(); if (!f) return;
    if (state === 'play' && (B.s === 'wind' || B.s === 'charge')) return;   // 突進の最中は向きを変えない
    const px = f.x - room.C.x, pz = f.z - room.C.z; if (Math.hypot(px, pz) < .6) return;
    let d = Math.atan2(px, pz) - room.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > 1e-4) setG(room.yaw + d*(1 - Math.exp(-dt/ORB_TAU)));
  }

  // ---- 毎フレーム ----
  function step(dt){
    linkStep();
    if (!room.on){ floor.visible = !head.on || opt('xrGrid', true); return; }
    room.eye = room.eye0 + eyeAdj();
    if (opt('xrOrb', true)) orbit(dt);
    const f = feet();
    if (f){
      const g = toG(f), k = Math.min(1, dt*15);
      if (room.gx === undefined){ room.gx = g.x; room.gz = g.z; }
      room.gx += (g.x - room.gx)*k; room.gz += (g.z - room.gz)*k;   // 目の位置（制限しない＝近づけばそのまま大きく見える）
      P.x = Math.max(-6, Math.min(6, room.gx));
      P.z = Math.max(HOVER + R + .6, Math.min(4, room.gz));   // ゲームの判定用だけ、ボスの体の外に制限
    } else if (room.gx === undefined){ room.gx = P.x; room.gz = P.z || 0; }
    // 床グリッドとPCカメラの印は「部屋に固定」（ゲーム座標が回っても動かない）
    const gc = toG(room.C), gp = toG({ x:0, z:0 });
    floor.position.set(gc.x, 0, gc.z); floor.rotation.set(-Math.PI/2, -room.yaw, 0);
    pcMark.position.set(gp.x, 0, gp.z);
    floor.visible = opt('xrGrid', true) || !head.on; pcMark.visible = opt('xrGrid', true) && head.on;
    const r = $e('roomStat'); if (r) r.dataset.feet = f ? '1' : '0';
  }

  // ---- 正面合わせ（−）：PCのメインカメラの真下の床（または ボス）の方向に合わせる ----
  //   e: 今の頭の向き（YXZ のオイラー角）。戻り値 psi = 床座標でのその方向の角度、msg = 表示する言葉
  //   PCカメラの真下を照準で指している時は、見下ろす角度とPCが測った距離から「目の高さ」も決める
  function recenter(e, auto){
    const r = recenter0(e, auto);
    if (room.gateMsg){ room.gateMsg = false; r.msg = '向きOK！ もう一度 Ⓐ でスタート' + (r.ok ? '（床も合わせました）' : ''); r.ok = true; }   // スタート前の Ⓐ で合わせた時は、表示を1つにまとめる
    return r;
  }
  function recenter0(e, auto){
    if (!room.on) return { psi:0, msg:'正面を合わせました' };
    room.aligned = !auto;   // 自動（ゴーグル開始時など）は「PCのカメラの方を向いている」と仮に決めただけ。手で押した時だけ確定
    const f = feet() || room.O, toCam = opt('xrAlign', 'cam') === 'cam';
    const dx = toCam ? -f.x : room.C.x - f.x, dz = toCam ? -f.z : room.C.z - f.z;
    const psi = Math.atan2(-dx, -dz), what = toCam ? 'PCのメインカメラ' : 'ボス';
    const f0 = feet();
    if (toCam && f0 && !auto){
      const dist = Math.hypot(f0.x, f0.z), down = -e.x;   // YXZ の x = 上下の角度（下向きが負）
      if (dist > .8 && down > 12*Math.PI/180){
        const h = dist*Math.tan(down);
        if (h > .8 && h < 2.2){
          room.eye0 = h; const ey = $e('xrEye'); if (ey){ ey.value = 0; const v = $e('xrEyeV'); if (v) v.textContent = 0; } lsSet(EYE_ADJ_KEY, '0');
          room.eye = h; lsSet(EYE_MEAS_KEY, JSON.stringify({ h, Ox:room.calO ? room.calO.x : 0, Oz:room.calO ? room.calO.z : 0 }));
          return { psi, msg:`向きと床を合わせました（目の高さ ${h.toFixed(2)}m）`, ok:true };
        }
      }
    }
    return { psi, msg:what + 'の方向に合わせました' + (toCam ? '（床も合わせるには三脚の足元を照準で指して）' : '') };
  }
  // ---- カメラ（頭）の位置と向き：向きは床座標 → ゲーム座標に回し、位置は足の位置・目の高さ ----
  const _q = new THREE.Quaternion(), _y = new THREE.Vector3(0, 1, 0);
  function applyCam(sh){
    if (!room.on) return false;
    sh = sh || 0;
    camera.quaternion.premultiply(_q.setFromAxisAngle(_y, -room.yaw));
    camera.position.set((room.gx ?? P.x) + sh*.3, room.eye + sh*.2, room.gz ?? (P.z || 0));
    return true;
  }

  // ---- 📍 ボスを置く：照準（画面の中央）が指している床の点 → hub に送る（hub が保存して全部のゲームに配る）----
  function place(){
    if (!room.on){ pop('先にPCとつないで部屋モードに', '#ff4d5e', .6, 1.5); return; }
    const d = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), o = camera.position;
    if (d.y > -.05){ pop('床を見下ろして押してください', '#ff4d5e', .6, 1.5); return; }
    const t = -o.y/d.y; if (t > 15){ pop('遠すぎます（15m以内の床に）', '#ff4d5e', .6, 1.5); return; }
    const C = toF(o.x + d.x*t, o.z + d.z*t);
    if (!send({ t:'bossSet', x:C.x, z:C.z })){ pop('PCとつながっていません', '#ff4d5e', .6, 1.5); return; }
    cal(Object.assign({}, room.last, { C }));   // hub から返ってくるまでの間も、すぐその場所に
    B.x = 0; B.z = HOVER;
    pop('ボスをここに置きました（hubに保存）', '#5fe07a', .7, 1.4);
  }
  function reset(){
    if (!send({ t:'bossReset' })){ pop('PCとつながっていません', '#ff4d5e', .6, 1.5); return; }
    pop('ボスの位置をキャリブレーションに戻しました', '#7ae7ff', .6, 1.5);
  }

  // ---- ゴーグル中の「PCとのつながり」表示（視界の上の方に小さく、いつも出す）----
  // PC中継 / 部屋モード / PCのカメラに足が見えているか / ボスの体の表面までの距離（近いほどボスは大きく見える）
  const linkS = new THREE.Sprite(new THREE.SpriteMaterial({ transparent:true, depthTest:false, depthWrite:false }));
  linkS.position.set(0, 1.2, -3); linkS.scale.set(2, .25, 1); linkS.renderOrder = 40; linkS.visible = false; camera.add(linkS);
  let linkStr = '', linkT = 0;
  function linkStep(){
    const now = performance.now(); if (now - linkT < 250) return; linkT = now;   // 1秒に4回まで
    linkS.visible = !!head.on && !isMenu();
    if (!linkS.visible) return;
    let t, col;
    if (!conn()){ t = '📡 PC中継: 未接続（ボスは前方 ' + (-HOVER).toFixed(1) + 'm）'; col = '#ff4d5e'; }
    else if (!room.on){ t = '📡 PC中継 ✔　部屋モード OFF（ボスは前方 ' + (-HOVER).toFixed(1) + 'm）'; col = '#a8b4c0'; }
    else if (!room.aligned){
      t = '🧭 ' + (opt('xrAlign', 'cam') === 'cam' ? 'PCのカメラ' : 'ボスの場所') + 'を向いて Ⓐ で向き合わせ';
      col = '#ffd35a';
    }
    else {
      const f = feet(), cx = room.gx ?? P.x, cz = room.gz ?? (P.z || 0), d = Math.hypot(B.x - cx, B.z - cz) - R;
      const ds = d < 0 ? 'ボスの体の中にいます' : 'ボスまで ' + (Math.round(d*2)/2).toFixed(1) + 'm';
      t = f ? '📷 足 ✔ 見えている　' + ds : '📷 足 ✖ PCのカメラに足が映っていません';
      col = !f ? '#ff4d5e' : d < 1 ? '#ffd35a' : '#5ee08a';
    }
    if (t + col === linkStr) return; linkStr = t + col;
    if (linkS.material.map) linkS.material.map.dispose();
    linkS.material.map = canvasTex(1024, 128, (x, w, h) => {
      x.font = `bold 52px ${FONT}`; const tw = Math.min(w - 8, x.measureText(t).width + 48);
      x.fillStyle = 'rgba(0,0,0,.6)'; x.fillRect((w - tw)/2, 8, tw, h - 16);
      x.strokeStyle = col; x.lineWidth = 4; x.strokeRect((w - tw)/2, 8, tw, h - 16);
      x.fillStyle = col; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(t, w/2, h/2, w - 40);
    });
    linkS.material.needsUpdate = true;
  }

  function msg(m){
    if (!m) return false;
    if (m.t === 'cal'){ cal(m); return true; }
    if (m.t === 'feet'){ if (m.ok){ room.feetF = { x:m.x, z:m.z }; room.feetT = performance.now(); room.src = m.src || ''; } return true; }
    return false;
  }
  function lost(){ if (room.on) cal({ ok:false, msg:'PCとの接続が切れました' }); }

  // ---- スタートの前の向き合わせ（ゲームの startGame などの最初で呼ぶ）----
  //   向き合わせがまだ（自動の仮合わせのまま）なら、この操作で向きを合わせて true（＝今回はスタートしない）を返す
  //   PC のカメラに足が映っていない時は知らせる（スタートは止めない）
  function gate(){
    let gog = false; try { gog = !!head.on; } catch (e){}
    if (!room.on || !gog) return false;
    if (!room.aligned){
      if (typeof window.headRecenter === 'function'){ room.gateMsg = true; window.headRecenter(); room.gateMsg = false; }
      else pop('向きOK！ もう一度 Ⓐ でスタート', '#5fe07a', .7, 2);
      room.aligned = true;
      return true;
    }
    if (!feet()) pop('⚠ PCのカメラに足が映っていません', '#ff4d5e', .6, 2.2);
    return false;
  }

  window.RQRoom = {
    msg, lost, step, recenter, applyCam, place, reset, feet, toG, toF, gate,
    get on(){ return room.on; }, get aligned(){ return room.aligned; }, get yaw(){ return room.yaw; }, get eye(){ return room.eye; }, S:room,
  };
})();
