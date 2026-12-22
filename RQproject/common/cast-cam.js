// =====================================================================
//  撮影カメラ（cast-cam.js）  ※ ES module
//  PC のカメラの実写に、変身したプレイヤーのアバターを重ねて映す。setup/room_hub.html が使う。
//
//  ・重ね方は Chat.html と同じ部品（avatar-overlay.js の Stage / AvatarRig / measurePerson）
//  ・違うのは次の4つ
//      CastStage … 画面全体ではなく、置いた箱（canvas の親）の大きさで描く。カメラ2台を切り替える
//      CastRig   … 後ろ向き・横向きにも対応（Chat は正面から左右約69度まで）
//      合わせ方 … 胴の中心だけでなく、肩・腰・ひざ・足首の全部がなるべく重なる位置と大きさを計算する
//      人の選び方 … 直前にいた場所に近い人を追いかける（後ろを人が通っても移りにくい）
//  ・今は1人用。2人目を足すときは、figures を増やして人の割り当てを足す
//
//  使い方:
//    const cast = createCastCam({ canvas, overlay, videos:[v1, v2], getPlayer });
//      getPlayer() → { key, color, vrm:{ hash, buf } | null, on:変身中か, age:変身からのms } | null
//    await cast.open(0, deviceId); cast.use(0); cast.start(); … cast.stop();
// =====================================================================
import { THREE, Stage, AvatarRig, measurePerson } from './avatar-overlay.js';

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const SWEEP_S = 1.0;          // 変身の演出（頭の上から現れる）の秒数。Chat の HENSIN_CFG.HENSHIN_S の代わりに opt.sweepS で渡せる
const LATE_MASK_MS = 3000;    // 変身からこの時間以内なら演出を見せる（Chat と同じ）
const LOST_MS = 400;          // 見失ってもこの時間はアバターを残す（一瞬の見失いで点滅しないように）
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
export function createCastCam({ canvas, overlay, videos, getPlayer, onStatus = () => {}, sweepS = SWEEP_S }) {
  const stage = new CastStage({ canvas, overlay, video: videos[0] });
  const texs = videos.map(v => { const t = new THREE.VideoTexture(v); t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; return t; });
  const streams = videos.map(() => null), openSeq = videos.map(() => 0);
  const opt = { size: 1.15, always: false, bones: false };
  let cur = 0, running = false, raf = 0;
  stage.setVideo(videos[0], texs[0]);
  const ro = new ResizeObserver(() => stage.resize()); ro.observe(canvas.parentElement);

  /* ---- カメラ ---- */
  async function open(k, id) {
    const my = ++openSeq[k];
    close(k, true);
    if (!id) return null;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('https か localhost で開いていないためカメラを使えません');
    let s = null, err = null;
    for (const size of [{ width: { ideal: 1280 }, height: { ideal: 720 } }, {}]) {
      const dev = id === 'any' ? {} : { deviceId: { exact: id } };
      try { s = await navigator.mediaDevices.getUserMedia({ video: { ...dev, ...size, frameRate: { ideal: 30 } }, audio: false }); break; }
      catch (e) { err = e; if (e.name === 'NotAllowedError') break; }
    }
    if (!s) throw err;
    if (my !== openSeq[k]) { s.getTracks().forEach(t => t.stop()); return null; }   // その間に選び直された
    streams[k] = s; videos[k].srcObject = s; videos[k].muted = true;
    await videos[k].play().catch(() => {});
    return s.getVideoTracks()[0].getSettings();
  }
  function close(k, keepSeq) {
    if (!keepSeq) openSeq[k]++;
    streams[k]?.getTracks().forEach(t => t.stop()); streams[k] = null; videos[k].srcObject = null;
  }
  function use(k) {
    if (!videos[k]) return;
    cur = k; stage.setVideo(videos[k], texs[k]); lastVT = -1; res = null; person = null; rig && resetTrack();
  }

  /* ---- 全身認識 ---- */
  let pose = null, poseP = null, poseErr = '', lastVT = -1, res = null, poseMs = 0;
  function initPose() {
    return poseP || (poseP = (async () => {
      const mp = await import(MP + '/vision_bundle.mjs'), fs = await mp.FilesetResolver.forVisionTasks(MP + '/wasm');
      const o = d => ({ baseOptions: { modelAssetPath: MODEL, delegate: d }, runningMode: 'VIDEO', numPoses: 2 });
      try { pose = await mp.PoseLandmarker.createFromOptions(fs, o('GPU')); } catch (e) { console.warn(e); pose = await mp.PoseLandmarker.createFromOptions(fs, o('CPU')); }
      poseErr = '';
    })().catch(e => { console.warn(e); poseErr = '全身認識を読み込めません（ネット接続を確認して、もう一度「撮影を始める」）'; poseP = null; }));
  }

  /* ---- アバター（1人分） ---- */
  let rig = null, rigKey = null, hash = null, want = null, loadErr = '', masked = false, person = null, seenAt = -1e9;
  function resetTrack() { rig.trk.has = false; rig.yaw = null; }
  function syncPlayer(p) {
    const key = p ? p.key : null;
    if (key !== rigKey) { rig?.dispose(); rig = p ? new CastRig(stage, { color: p.color, sweepS }) : null; rigKey = key; hash = want = null; loadErr = ''; masked = false; person = null; }
    if (!rig) return;
    if (p.vrm && p.vrm.hash !== want) {
      const h = want = p.vrm.hash, r = rig; loadErr = '';
      r.load(p.vrm.buf).then(() => { if (rig === r) hash = h; else r.dispose(); }).catch(e => { if (rig === r) loadErr = 'VRMを読み込めません: ' + (e.message || e); });
    }
    if (!p.on) masked = false;
    else if (!masked && rig.vrm) { if (p.age != null && p.age < LATE_MASK_MS) rig.startMask(); masked = true; }
  }
  // 誰を追うか：直前にいた場所の近くに映っている人。いなければ、いちばん大きく映っている人
  function pick(now) {
    const list = [];
    (res?.landmarks || []).forEach((L2, i) => { const LW = res.worldLandmarks?.[i], m = LW && measurePerson(stage, L2, LW, AV0); if (m) list.push({ L2, LW, m }); });
    if (!list.length) return null;
    list.sort((a, b) => b.m.S - a.m.S);
    if (person && now - seenAt < 1500) {
      const dist = q => Math.abs(q.m.x - person.m.x) + 0.3 * Math.abs(Math.log(q.m.S / person.m.S)), near = [...list].sort((a, b) => dist(a) - dist(b))[0];
      return dist(near) < 0.3 ? near : (now - seenAt < LOST_MS ? null : list[0]);
    }
    return list[0];
  }

  /* ---- 毎フレーム ---- */
  let tPrev = 0, fpsN = 0, fpsT = 0, fps = 0;
  const LINKS = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28]];
  function frame(t) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const now = performance.now(), dt = Math.min(0.1, Math.max(0.001, (now - tPrev) / 1000)); tPrev = now;
    stage.updateView();
    const v = stage.video, p = getPlayer();
    syncPlayer(p);
    if (pose && stage.hasVideo() && v.currentTime !== lastVT) {
      lastVT = v.currentTime; const t0 = performance.now();
      try { res = pose.detectForVideo(v, t0); } catch (e) { res = null; }
      poseMs += (performance.now() - t0 - poseMs) * 0.1;
      const q = pick(now); if (q) { person = q; seenAt = now; }
    }
    const seen = person && now - seenAt < LOST_MS, on = !!p && (p.on || opt.always);
    if (rig) {
      if (rig.vrm) {
        rig.poseFrom(seen ? person.LW : null, stage.mirror, dt * 60);
        rig.place(dt, on && seen ? rig.fit(person.L2, measurePerson(stage, person.L2, person.LW, rig.AV)) : null, opt.size);
      }
      rig.update(dt, on);
    }
    stage.render(g => {
      if (rig) rig.draw2D(g);
      if (opt.bones && seen) {
        g.strokeStyle = '#5ee08a'; g.lineWidth = 3; g.beginPath();
        for (const [a, b] of LINKS) { const A = stage.toView(person.L2[a].x, person.L2[a].y), B = stage.toView(person.L2[b].x, person.L2[b].y); g.moveTo(A.x, A.y); g.lineTo(B.x, B.y); }
        g.stroke();
        if (rig && rig.placed) { g.fillStyle = '#ff9a3c'; const v = new THREE.Vector3(); for (const [n] of JOINTS) if (rig.bone(n, v)) { const q = stage.project(v); g.beginPath(); g.arc(q.x, q.y, 5, 0, 7); g.fill(); } }   // 橙 = アバターの関節
      }
    });
    fpsN++;
    if (now - fpsT > 500) {
      fps = fpsN * 1000 / (now - fpsT); fpsN = 0; fpsT = now;
      onStatus({ fps, poseMs, cam: cur, video: stage.hasVideo(), poseReady: !!pose, err: poseErr || loadErr, player: !!p, vrm: !!(rig && rig.vrm), vrmWait: !!p && !p.vrm, loading: !!(want && want !== hash && !loadErr), seen: !!seen, on });
    }
  }
  function start() { if (running) return; running = true; stage.resize(); initPose(); tPrev = fpsT = performance.now(); raf = requestAnimationFrame(frame); }
  function stop() { running = false; cancelAnimationFrame(raf); videos.forEach((_, k) => close(k)); person = null; res = null; }

  return { open, close, use, start, stop, opt, stage,
    get cam() { return cur; }, get running() { return running; }, get rig() { return rig; }, get person() { return person; },
    set mirror(b) { stage.mirror = b; rig && resetTrack(); }, _setPose(x) { pose = x; poseP = Promise.resolve(); } };   // _setPose は試験用
}
