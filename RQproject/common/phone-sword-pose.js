// =====================================================================
//  剣の見た目を、手に持つスマホの向きに合わせる（phone-sword-pose.js）
//  ゴーグル（頭のスマホ）＋ スマホコントローラー（手のスマホ）の時に、画面の剣を実際の手の動きどおりに動かす。
//  斬る・パリィ・ソードスキルの判定は今までどおり phone-sword.js。こちらは「見た目」だけ。
//  実験ページ sord/sord_assassin.html と同じ考え方。
//
//    const liveSw = RQPhoneSwordPose.create({ headQ: () => headQuat(tmpQ) });   // headQ: 頭のスマホの向き（H_YAW・部屋モードの補正をかける前）
//    liveSw.feed(m)                     // 手のスマホの {t:'pm'}（m.o = deviceorientation の alpha/beta/gamma）
//    liveSw.alignForward()              // 向き合わせ：剣の先を正面（見ている方向）に向けている時に呼ぶ
//    if (liveSw.ready() && liveSw.pose(dt, pos, quat)){ sword.position.copy(pos); sword.quaternion.copy(quat); }   // pos / quat はカメラから見た値（剣はカメラの子）
//    liveSw.setArm(m) / setSide(m)      // 腕の長さ・肩の左右の位置（m）。このスマホに保存
//
//  しくみ
//   ・剣の向き … 手のスマホの向き。上下の傾き・ひねりは重力が基準なので2台でそろっている。
//                左右の向き（方位）だけはスマホごとに基準が違うので、alignForward で1回そろえる
//   ・剣の位置 … 肩を支点に、剣の向きへ腕の長さ（既定 60cm）離した点を握りにする。肩は目の右下で、体の向き（頭の左右の向きにゆっくりついていく）
//   ・遅れ対策 … 届いた向きを「回っている速さ ×（届いてからの時間 ＋ 先読み）」だけ先へ回して表示
//   ・頭のスマホの「正面合わせ前」の向き（headQ）を基準に計算するので、ゲーム側の正面合わせ（H_YAW）や部屋モードの回転が変わっても剣はずれない
//  剣のモデルは「握り＝原点・+Y＝切っ先・Z＝刃の平らな面（スマホの画面の向き）」の前提。
//  sord_slime / sord_boss / sord_demo の剣は大きく作って遠くに置いてあるので、scale（既定 .25）で実寸（刃 約0.9m）に縮める。
// =====================================================================
(function(root){
  const DEF = { arm:.6, side:.17, shY:-.2, shZ:.03, pred:40, scale:.25, fresh:400, maxPred:.15 };
  const KEY = { arm:'rq_swpose_arm', side:'rq_swpose_side' };
  const num = (k, lo, hi, d) => { try { const v = parseFloat(localStorage.getItem(k)); return v >= lo && v <= hi ? v : d; } catch (e){ return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (e){} };
  const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  const yawOf = v => Math.atan2(-v.x, -v.z);

  function create(opt){
    const THREE = root.THREE;
    const P = Object.assign({}, DEF, opt || {});
    P.arm = num(KEY.arm, .3, .9, P.arm); P.side = num(KEY.side, -.2, .4, P.side);
    const D2R = Math.PI/180, R2D = 180/Math.PI;
    const Y = new THREE.Vector3(0, 1, 0);
    const Q1 = new THREE.Quaternion(-Math.sqrt(.5), 0, 0, Math.sqrt(.5));   // 端末の座標 → three.js（DeviceOrientationControls と同じ）
    const _e = new THREE.Euler(), _dq = new THREE.Quaternion(), _wv = new THREE.Vector3(), _qy = new THREE.Quaternion(),
          _qp = new THREE.Quaternion(), _qd = new THREE.Quaternion(), _qh = new THREE.Quaternion(), _qhi = new THREE.Quaternion(),
          _ax = new THREE.Vector3(), _d = new THREE.Vector3(), _f = new THREE.Vector3(), _p = new THREE.Vector3();
    const S = { q:null, ts:0, arr:0, w:new THREE.Vector3(), key:'', yaw:0, ok:false, body:null, liveK:0 };

    function devQuat(o, out){ _e.set(o[1]*D2R, o[0]*D2R, -o[2]*D2R, 'YXZ'); return out.setFromEuler(_e).multiply(Q1); }
    const now = () => performance.now();

    // 手のスマホのセンサー値（{t:'pm'}）。向きが更新された時だけ使う
    function feed(m){
      if (!m || !m.o || m.o[0] == null || m.o[1] == null || m.o[2] == null) return;
      const key = m.o.join();
      if (key === S.key){ S.arr = now(); S.w.multiplyScalar(.5); return; }   // 向きが同じ（静止）：届いていることだけ記録し、回る速さは弱める
      S.key = key;
      const q = devQuat(m.o, new THREE.Quaternion());
      // 回る速さ（前回の向きとの差から。ジャイロの軸の対応が端末で違う問題を避けられる）
      if (S.q && m.ts > S.ts){
        const dt = (m.ts - S.ts)/1000;
        if (dt < .1){
          _dq.copy(S.q).invert().multiply(q); if (_dq.w < 0){ _dq.x = -_dq.x; _dq.y = -_dq.y; _dq.z = -_dq.z; _dq.w = -_dq.w; }
          const ang = 2*Math.acos(Math.min(1, _dq.w)), s = Math.sqrt(Math.max(0, 1 - _dq.w*_dq.w));
          if (s > 1e-6) _wv.set(_dq.x/s, _dq.y/s, _dq.z/s).multiplyScalar(ang/dt); else _wv.set(0, 0, 0);
          S.w.lerp(_wv, .5);
        } else S.w.set(0, 0, 0);
      }
      S.q = q; S.ts = m.ts; S.arr = now();
    }
    const fresh = () => !!S.q && now() - S.arr < P.fresh;
    const ready = () => fresh() && S.ok;
    // 頭のスマホの向き（取れなければ null）
    function head(){ try { const q = P.headQ && P.headQ(); return q ? _qh.copy(q) : null; } catch (e){ return null; } }
    // 剣の向き（頭のスマホの基準の座標）。pred 秒だけ先へ回す
    function swordQ(out, pred){
      out.copy(S.q);
      const wl = S.w.length();
      if (pred > 0 && wl > 1e-4) out.multiply(_qd.setFromAxisAngle(_ax.copy(S.w).divideScalar(wl), wl*pred));
      return out.premultiply(_qy.setFromAxisAngle(Y, S.yaw));
    }

    // 向き合わせ：剣の先の左右の向きを、頭の正面にそろえる。剣が真上・真下に近い時は合わせられない（false）
    function alignForward(){
      if (!fresh()) return false;
      const h = head(); if (!h) return false;
      _f.set(0, 0, -1).applyQuaternion(h);
      if (Math.hypot(_f.x, _f.z) < .2) return false;
      swordQ(_qp, 0); _d.set(0, 1, 0).applyQuaternion(_qp);
      if (Math.abs(_d.y) > .85) return false;
      S.yaw += angDiff(yawOf(_f), yawOf(_d)); S.ok = true; S.body = yawOf(_f);
      return true;
    }

    // カメラ（頭）から見た剣の位置 pos と向き quat。データが古い・向き合わせ前は false
    function pose(dt, pos, quat){
      if (!ready()) return false;
      const h = head(); if (!h) return false;
      _f.set(0, 0, -1).applyQuaternion(h);
      const hy = yawOf(_f);
      if (S.body == null) S.body = hy;
      if (Math.hypot(_f.x, _f.z) > .2) S.body += angDiff(hy, S.body)*Math.min(1, (dt || 0)*2);   // 体の向きは頭の左右の向きにゆっくりついていく
      const pred = Math.min(P.maxPred, Math.min(.1, (now() - S.arr)/1000) + P.pred/1000);
      swordQ(_qp, pred);
      // 握りの位置（目からの差）＝ 肩 ＋ 剣の向き × 腕の長さ
      _p.set(P.side, P.shY, P.shZ).applyAxisAngle(Y, S.body);
      _d.set(0, 1, 0).applyQuaternion(_qp);
      _p.addScaledVector(_d, P.arm);
      _qhi.copy(h).invert();
      pos.copy(_p).applyQuaternion(_qhi);
      quat.copy(_qhi).multiply(_qp);
      return true;
    }

    function setArm(v){ P.arm = Math.max(.3, Math.min(.9, Math.round(v*100)/100)); save(KEY.arm, P.arm); return P.arm; }
    function setSide(v){ P.side = Math.max(-.2, Math.min(.4, Math.round(v*100)/100)); save(KEY.side, P.side); return P.side; }
    function reset(){ S.ok = false; S.q = null; S.key = ''; S.w.set(0, 0, 0); S.body = null; }
    return { S, P, feed, fresh, ready, alignForward, pose, setArm, setSide, reset };
  }
  root.RQPhoneSwordPose = { create, DEF };
})(typeof window !== 'undefined' ? window : globalThis);
