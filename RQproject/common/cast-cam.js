// =====================================================================
//  撮影の画面（cast-cam.js）  ※ ES module。setup/hub.html の「📹 画面」が使う
//  PC のカメラの実写に、変身したプレイヤーのアバターを重ねて描く（最大4人）。
//  カメラを開く・全身認識・「誰がどのプレイヤーか」は hub がやり、ここは描くだけ。
//
//  ・重ね方は Chat.html と同じ部品（avatar-overlay.js の Stage / AvatarRig / measurePerson）
//  ・違うのは次の3つ
//      CastStage … 画面全体ではなく、置いた箱（canvas の親）の大きさで描く。カメラを切り替えられる
//      CastRig   … 後ろ向き・横向きにも対応（Chat は正面から左右約69度まで）
//      合わせ方 … 胴の中心だけでなく、肩・腰・ひざ・足首の全部がなるべく重なる位置と大きさを計算する
//
//  使い方:
//    const cast = createCastCam({ canvas, overlay, getVideo:() => video要素, getPlayers });
//      getPlayers() → [{ key, color, label, vrm:{ hash, buf } | null, on:変身中か, age:変身からのms, person:{ L2, LW } | null }]
//    cast.start(); … cast.stop();
// =====================================================================
import { THREE, Stage, AvatarRig, measurePerson } from './avatar-overlay.js';

const LATE_MASK_MS = 3000;    // 変身からこの時間以内なら演出を見せる（Chat と同じ）
const AV0 = { L: 1.15, SW: 0.3, T: 0.45 };
const UP = new THREE.Vector3(0, 1, 0);
const JOINTS = [['leftUpperArm', 11, 1.5], ['rightUpperArm', 12, 1.5], ['leftUpperLeg', 23, 1.5], ['rightUpperLeg', 24, 1.5],
  ['leftLowerLeg', 25, 0.7], ['rightLowerLeg', 26, 0.7], ['leftFoot', 27, 0.7], ['rightFoot', 28, 0.7]];   // 骨の名前, MediaPipe の番号, 重み
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/* =================== 箱の大きさで描く Stage =================== */
class CastStage extends Stage {
  size() { const b = this.renderer.domElement.parentElement; return [Math.max(2, b.clientWidth), Math.max(2, b.clientHeight)]; }
  resize() {
    const [W, H] = this.size(), r = Math.min(devicePixelRatio, 2);
    this.renderer.setSize(W, H, false);
    this.ov.width = W * r; this.ov.height = H * r; this.og.setTransform(r, 0, 0, r, 0, 0); this.dpr = r;
  }
  eyes() { const [w, h] = this.size(); return [{ x: 0, y: 0, w, h, e: 0, clip: null }]; }
  render(draw2D) {
    const [W, H] = this.size(), r = this.renderer, g = this.og;
    r.setViewport(0, 0, W, H); r.setClearColor(0x000000, 1); r.clear(); r.render(this.scene, this.camera);
    g.clearRect(0, 0, W, H); if (draw2D) draw2D(g);
  }
  setVideo(v, tex) { this.video = v; this.U.uVideo.value = tex; }
}

/* =================== 全方向に向ける AvatarRig =================== */
// 体の向き（腰の左右の線）を先に測り、正面向きに直した骨を元の計算に渡してから、アバター全体をその向きへ回す
class CastRig extends AvatarRig {
  constructor(stage, opt) { super(stage, opt); this.yaw = null; this.flip = 0; this.base = new THREE.Quaternion(); }
  async load(buf) { await super.load(buf); this.base.copy(this.vrm.scene.quaternion); this.yaw = null; return this; }
  poseFrom(LW, mirror, fs) {
    if (!this.vrm) return;
    const s = this.vrm.scene, turn = () => { s.quaternion.setFromAxisAngle(UP, this.yaw || 0).multiply(this.base); s.updateMatrixWorld(true); };
    const ok = (a, b) => LW && (LW[a].visibility ?? 0) > 0.5 && (LW[b].visibility ?? 0) > 0.5;
    let P = null;
    if (ok(11, 12)) {
      P = LW;
      if (mirror) P = LW.map((_, i) => { const q = LW[i >= 11 ? (i % 2 ? i + 1 : i - 1) : i]; return { x: -q.x, y: q.y, z: q.z, visibility: q.visibility }; });
      const [r, l] = ok(23, 24) ? [24, 23] : [12, 11];
      const yaw = Math.atan2(P[l].z - P[r].z, P[l].x - P[r].x);   // 0 = カメラの方を向いている
      if (this.yaw === null) this.yaw = yaw;
      const d = wrap(yaw - this.yaw);
      // 前後を1〜2コマだけ取り違えることがあるので、急に大きく回ったときは続いた場合だけ信じる
      if (Math.abs(d) > 1.9 && ++this.flip < 6) return;
      this.flip = 0;
      this.yaw = wrap(this.yaw + d * (1 - Math.pow(0.6, fs)));
      const c = Math.cos(yaw), n = Math.sin(yaw);
      P = P.map(q => ({ x: q.x * c + q.z * n, y: q.y, z: -q.x * n + q.z * c, visibility: q.visibility }));
    }
    s.quaternion.copy(this.base); s.updateMatrixWorld(true);
    this.applyPose(P, false, fs);
    turn();
  }
  // 今のポーズのアバターを、映っている人の関節になるべく重ねる位置・大きさ（measurePerson と同じ形で返す）。
  // 画面の点 = 中心 + 倍率 × アバターの関節（胴の中心から見た位置）として、ずれの合計がいちばん小さい中心と倍率を解く
  fit(L2, rough) {
    const st = this.stage, o = this.torsoMid(new THREE.Vector3()); if (!o || !rough) return rough;
    const v = new THREE.Vector3(), Q = [];
    for (const [name, i, w] of JOINTS) {
      const k = st.mirror ? (i % 2 ? i + 1 : i - 1) : i, q = L2[k];
      if ((q.visibility ?? 0) < 0.6 || q.x < 0 || q.x > 1 || q.y < 0 || q.y > 1 || !this.bone(name, v)) continue;
      const p = st.toView(q.x, q.y); Q.push([v.x - o.x, -(v.y - o.y), p.x, p.y, w]);
    }
    if (Q.length < 4) return rough;
    let W = 0, ax = 0, ay = 0, px = 0, py = 0;
    for (const q of Q) { W += q[4]; ax += q[0] * q[4]; ay += q[1] * q[4]; px += q[2] * q[4]; py += q[3] * q[4]; }
    ax /= W; ay /= W; px /= W; py /= W;
    let n = 0, d = 0;
    for (const q of Q) { n += q[4] * ((q[0] - ax) * (q[2] - px) + (q[1] - ay) * (q[3] - py)); d += q[4] * ((q[0] - ax) ** 2 + (q[1] - ay) ** 2); }
    if (d < 1e-4) return rough;
    const r = rough.S / this.AV.L, s = Math.min(r * 1.2, Math.max(r * 0.7, n / d));   // px / m。おおよその値から大きく外れたら抑える
    return { sx: px - s * ax, sy: py - s * ay, S: s * this.AV.L, x: rough.x };
  }
}

/* =================== 本体 =================== */
export function createCastCam({ canvas, overlay, getVideo, getPlayers, onStatus = () => {}, sweepS = 1.0 }) {
  const stage = new CastStage({ canvas, overlay, video: getVideo() });
  const texs = new Map(), figs = new Map();   // 映像 → テクスチャ、プレイヤー → { rig, hash, want, err, masked }
  const opt = { size: 1.15, always: false, bones: false, names: false };
  let running = false, raf = 0, cur = null;
  new ResizeObserver(() => stage.resize()).observe(canvas.parentElement);

  function setVideo(v) {   // カメラが切り替わったら、その場でアバターの位置を取り直す
    let t = texs.get(v); if (!t) { t = new THREE.VideoTexture(v); t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; texs.set(v, t); }
    cur = v; stage.setVideo(v, t); resetTracks();
  }
  function resetTracks() { for (const f of figs.values()) resetFig(f); }
  function resetFig(f) { f.rig.trk.has = false; f.rig.yaw = null; }

  function sync(list) {
    for (const [k, f] of figs) if (!list.some(p => p.key === k)) { f.rig.dispose(); figs.delete(k); }
    for (const p of list) {
      let f = figs.get(p.key);
      if (!f) figs.set(p.key, f = { rig: new CastRig(stage, { color: p.color, sweepS }), hash: null, want: null, err: '', masked: false });
      if (p.vrm && p.vrm.hash !== f.want) {
        const h = f.want = p.vrm.hash; f.err = '';
        f.rig.load(p.vrm.buf).then(() => { if (figs.get(p.key) === f) f.hash = h; else f.rig.dispose(); }).catch(e => { f.err = 'VRMを読み込めません: ' + (e.message || e); });
      }
      if (!p.on) f.masked = false;
      else if (!f.masked && f.rig.vrm) { if (p.age != null && p.age < LATE_MASK_MS) f.rig.startMask(); f.masked = true; }
    }
  }

  let tPrev = 0, fpsN = 0, fpsT = 0;
  const LINKS = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28]];
  function frame() {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const now = performance.now(), dt = Math.min(0.1, Math.max(0.001, (now - tPrev) / 1000)); tPrev = now;
    const v = getVideo(); if (v !== cur) setVideo(v);
    stage.updateView();
    const list = getPlayers(); sync(list);
    for (const p of list) {
      const { rig } = figs.get(p.key), on = p.on || opt.always, q = p.person;
      if (rig.vrm) {
        rig.poseFrom(q ? q.LW : null, stage.mirror, dt * 60);
        rig.place(dt, on && q ? rig.fit(q.L2, measurePerson(stage, q.L2, q.LW, rig.AV)) : null, opt.size);
      }
      rig.update(dt, on);
    }
    stage.render(g => {
      for (const p of list) {
        const { rig } = figs.get(p.key), q = p.person; rig.draw2D(g);
        if (!q) continue;
        if (opt.bones) {
          g.strokeStyle = p.color; g.lineWidth = 3; g.beginPath();
          for (const [a, b] of LINKS) { const A = stage.toView(q.L2[a].x, q.L2[a].y), B = stage.toView(q.L2[b].x, q.L2[b].y); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); }
          g.stroke();
        }
        if (opt.names) {
          const h = stage.toView(q.L2[0].x, q.L2[0].y), a = stage.toView((q.L2[11].x + q.L2[12].x) / 2, (q.L2[11].y + q.L2[12].y) / 2);
          const y = Math.max(24, h.y - Math.abs(a.y - h.y) * 1.5);
          g.font = 'bold 16px sans-serif'; g.textAlign = 'center'; g.lineWidth = 4; g.strokeStyle = '#000c'; g.fillStyle = p.color; g.strokeText(p.label, h.x, y); g.fillText(p.label, h.x, y); g.textAlign = 'left';
        }
      }
    });
    fpsN++;
    if (now - fpsT > 500) {
      const fig = p => figs.get(p.key);
      onStatus({ fps: fpsN * 1000 / (now - fpsT), video: stage.hasVideo(), list: list.map(p => ({ label: p.label, on: p.on || opt.always, seen: !!p.person, vrm: !!fig(p).rig.vrm, loading: !!(fig(p).want && fig(p).want !== fig(p).hash && !fig(p).err), err: fig(p).err })) });
      fpsN = 0; fpsT = now;
    }
  }
  function start() { if (running) return; running = true; stage.resize(); tPrev = fpsT = performance.now(); raf = requestAnimationFrame(frame); }
  function stop() { running = false; cancelAnimationFrame(raf); }
  return { start, stop, opt, stage, figs, resetTracks,
    replay(key) { const f = figs.get(key); if (f && f.rig.vrm) f.rig.startMask(); },
    get running() { return running; }, set mirror(b) { stage.mirror = b; resetTracks(); } };
}
