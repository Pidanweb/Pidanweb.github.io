// =====================================================================
//  カメラ映像の上にアバターを重ねる（avatar-overlay.js）  ※ ES module
//  live.html / Hensin.html と同じAR合成：映像を背景に描き、映った人の位置・大きさにVRMを重ねる。
//  人物の切り抜きはしない（アバターを少し大きくして生身を覆う）。
//
//  Stage     … 描画の土台。背景映像、通常表示 / ゴーグル（左右2画面）、2Dの重ね描き
//  AvatarRig … 1人分のVRM。ポーズで動かす、人の位置に置く、頭の上からマスクして現れる演出
//  measurePerson … MediaPipe Pose の結果から「胴の中心の画面位置と、体の大きさ」を出す
//
//  使うページで importmap に three / three/addons/ / @pixiv/three-vrm を書いておく。
//  ゴーグル表示は common/goggle-lens.js（rqLensRect / rqEyeView / rqLens）を先に読んでおく。
// =====================================================================
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

export { THREE };
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3(), _e = new THREE.Vector3();

/* =================== Stage =================== */
export class Stage {
  constructor({ canvas, overlay, video, hfovDeg = 62 }) {
    this.video = video; this.hfov = hfovDeg * Math.PI / 180;
    this.mode = 'normal';      // 'normal' | 'goggle'
    this.mirror = false;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.localClippingEnabled = true;
    r.autoClear = false;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.03, 60);
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.0));
    const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(1, 2, 3); this.scene.add(dl);
    const tex = new THREE.VideoTexture(video); tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    this.U = { uVideo: { value: tex }, uCrop: { value: new THREE.Vector2(1, 1) }, uMirror: { value: 0 }, uHasVideo: { value: 0 } };
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.U, depthTest: false, depthWrite: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.99, 1.0); }`,
      fragmentShader: `
        uniform sampler2D uVideo; uniform vec2 uCrop; uniform float uMirror, uHasVideo; varying vec2 vUv;
        void main(){
          if (uHasVideo < 0.5) { gl_FragColor = vec4(mix(vec3(0.0, 0.04, 0.06), vec3(0.02, 0.12, 0.16), vUv.y), 1.0); return; }
          vec2 uv = vec2(0.5 + (vUv.x - 0.5) * uCrop.x, 0.5 + (vUv.y - 0.5) * uCrop.y);
          if (uMirror > 0.5) uv.x = 1.0 - uv.x;
          gl_FragColor = vec4(texture2D(uVideo, uv).rgb, 1.0);
        }`
    }));
    bg.frustumCulled = false; bg.renderOrder = -1000; this.scene.add(bg);
    this.ov = overlay; this.og = overlay.getContext('2d');
    this.crop = { cx: 1, cy: 1 };
    this.vw = innerWidth; this.vh = innerHeight;   // 片目（通常表示なら画面全体）の大きさ
    addEventListener('resize', () => this.resize()); this.resize();
  }
  hasVideo() { const v = this.video; return v.readyState >= 2 && v.videoWidth > 0; }
  resize() {
    const W = innerWidth, H = innerHeight;
    this.renderer.setSize(W, H, false);
    const r = Math.min(devicePixelRatio, 2); this.ov.width = W * r; this.ov.height = H * r; this.og.setTransform(r, 0, 0, r, 0, 0); this.dpr = r;
  }
  eyes() {   // 片目ごとの描画範囲 [{x, y, w, h, e}]（画面のピクセル、左上原点）
    const W = innerWidth, H = innerHeight;
    if (this.mode !== 'goggle' || typeof rqLensRect !== 'function') return [{ x: 0, y: 0, w: W, h: H, e: 0, clip: null }];
    const vh = H, vw = Math.min(W / 2, H * 1.2);
    return rqLensRect().map((c, i) => ({ x: c.cx - vw / 2, y: (H - vh) / 2, w: vw, h: vh, e: i ? 1 : -1, clip: [i ? W / 2 : 0, 0, W / 2, H] }));
  }
  // 映像の切り取り方と画角を、片目の縦横比に合わせる
  updateView() {
    const v = this.video, eye = this.eyes()[0]; this.vw = eye.w; this.vh = eye.h;
    const sa = eye.w / eye.h;
    let fov = 30;
    if (this.hasVideo()) {
      const va = v.videoWidth / v.videoHeight;
      this.crop.cx = Math.min(1, sa / va); this.crop.cy = Math.min(1, va / sa);
      const vfov = 2 * Math.atan(Math.tan(this.hfov / 2) / va);
      fov = 2 * Math.atan(Math.tan(vfov / 2) * this.crop.cy) * 180 / Math.PI;
    } else this.crop.cx = this.crop.cy = 1;
    this.U.uCrop.value.set(this.crop.cx, this.crop.cy); this.U.uHasVideo.value = this.hasVideo() ? 1 : 0; this.U.uMirror.value = this.mirror ? 1 : 0;
    if (Math.abs(fov - this.camera.fov) > 1e-4 || Math.abs(this.camera.aspect - sa) > 1e-4) { this.camera.fov = fov; this.camera.aspect = sa; this.camera.updateProjectionMatrix(); }
  }
  // 映像の正規化座標 → 片目の画面のピクセル
  toView(x, y) { return { x: (0.5 + ((this.mirror ? 1 - x : x) - 0.5) / this.crop.cx) * this.vw, y: (0.5 + (y - 0.5) / this.crop.cy) * this.vh }; }
  pxScale() { return this.vw / (this.crop.cx * this.video.videoWidth); }   // 映像1pxが片目の画面で何pxか
  // 片目の画面の点 (sx, sy) と奥行き d → ワールド座標（カメラは原点で -Z を向く）
  unproject(sx, sy, d, out) {
    const tn = Math.tan(this.camera.fov * Math.PI / 360);
    return out.set((sx / this.vw * 2 - 1) * tn * this.camera.aspect * d, (1 - sy / this.vh * 2) * tn * d, -d);
  }
  project(v) { const p = _e.copy(v).project(this.camera); return { x: (p.x + 1) / 2 * this.vw, y: (1 - p.y) / 2 * this.vh }; }
  render(draw2D) {
    const r = this.renderer, W = innerWidth, H = innerHeight, eyes = this.eyes();
    if (typeof rqLens === 'function') rqLens(this.mode === 'goggle');
    r.setScissorTest(false); r.setViewport(0, 0, W, H); r.setClearColor(0x000000, 1); r.clear();
    if (eyes.length === 1) { r.render(this.scene, this.camera); }
    else {
      r.setScissorTest(true);
      for (const e of eyes) { if (typeof rqEyeView === 'function') rqEyeView(r, e.e, W, H, e.w, e.h); r.render(this.scene, this.camera); }
      r.setScissorTest(false);
    }
    const g = this.og; g.clearRect(0, 0, W, H);
    for (const e of eyes) {
      g.save();
      if (e.clip) { g.beginPath(); g.rect(...e.clip); g.clip(); }
      g.translate(e.x, e.y);
      if (draw2D) draw2D(g, e.w, e.h, e);
      g.restore();
    }
  }
}

/* =================== 人の位置・大きさ =================== */
const cosOf = v => Math.hypot(v.x, v.y) / Math.max(1e-6, v.length());
// L2 = 画面上の33点、LW = 3Dの33点（MediaPipe Pose）。AV = アバターの寸法。返り値の S = 肩〜足首の長さ（片目の画面px）
export function measurePerson(stage, L2, LW, AV) {
  const v = stage.video, vw = v.videoWidth, vh = v.videoHeight;
  if (!L2 || !LW || !vw) return null;
  const vis = (i, t) => (L2[i].visibility ?? 0) > t;
  const inV = i => L2[i].x > 0.01 && L2[i].x < 0.99 && L2[i].y > 0.01 && L2[i].y < 0.99;
  if (!vis(11, 0.5) || !vis(12, 0.5)) return null;
  const px = i => new THREE.Vector2(L2[i].x * vw, L2[i].y * vh);
  const mid = (a, b) => px(a).add(px(b)).multiplyScalar(0.5);
  const wv = i => new THREE.Vector3(LW[i].x, LW[i].y, LW[i].z);
  const shM = mid(11, 12), sw = px(11).distanceTo(px(12)), swC = cosOf(wv(12).sub(wv(11)));
  const hipsOK = vis(23, 0.5) && vis(24, 0.5) && inV(23) && inV(24);
  const hpM = hipsOK ? mid(23, 24) : null;
  const torso = hipsOK ? shM.distanceTo(hpM) : 0;
  const tC = hipsOK ? cosOf(wv(23).add(wv(24)).sub(wv(11)).sub(wv(12))) : 1;
  const ksw = AV.SW / AV.L, kt = AV.T / AV.L;
  let sum = sw / Math.max(0.55, swC) / ksw, wsum = 1;
  if (hipsOK) { sum += 1.3 * torso / Math.max(0.6, tC) / kt; wsum += 1.3; }
  const Sv = sum / wsum;
  const c = hipsOK ? shM.clone().add(hpM).multiplyScalar(0.5) : shM.clone().add(new THREE.Vector2(0, Sv * kt / 2));   // 胴の中心
  const s = stage.toView(c.x / vw, c.y / vh);
  return { sx: s.x, sy: s.y, S: Sv * stage.pxScale(), x: c.x / vw };
}

/* =================== AvatarRig（1人分のVRM） =================== */
const loader = new GLTFLoader();
loader.register(p => new VRMLoaderPlugin(p));
const X = new THREE.Vector3(1, 0, 0), NX = new THREE.Vector3(-1, 0, 0), DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0);
const ease = x => x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
let ringTex = null;
function makeRingTex() {
  const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d');
  g.translate(256, 256); g.strokeStyle = g.fillStyle = '#fff'; g.shadowColor = '#fff'; g.shadowBlur = 14;
  for (const [r, w] of [[244, 8], [222, 3], [180, 5]]) { g.lineWidth = w; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke(); }
  for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI * 2; g.save(); g.rotate(a); g.fillRect(-2, -212, 4, i % 4 ? 8 : 18); g.restore(); }
  return new THREE.CanvasTexture(c);
}

export class AvatarRig {
  constructor(stage, { color = '#7ae7ff', sweepS = 1.0 } = {}) {
    this.stage = stage; this.vrm = null; this.AV = { L: 1.15, SW: 0.3, T: 0.45 };
    this.sweepS = sweepS;
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e4);   // 「高さ h より上」だけ描く。constant = -h
    if (!ringTex) ringTex = makeRingTex();
    this.ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
      map: ringTex, color: new THREE.Color(color), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.visible = false; this.ring.renderOrder = 5; stage.scene.add(this.ring);
    this.color = color;
    this.trk = { has: false, sx: 0, sy: 0, logS: 0 };
    this.body = { cx: 0, cz: -3, y0: -1, y1: 0.5, rad: 0.4, ok: false };
    this.mask = null;     // 演出中なら { t0 }
    this.sweepH = null;   // 演出中の切断面の高さ（2Dの走査線用）
    this.placed = false;
  }
  load(buf) {
    return new Promise((res, rej) => loader.parse(buf, '', g => {
      const vrm = g.userData.vrm; if (!vrm) return rej(new Error('VRMではないファイルです'));
      this.dispose(true);
      VRMUtils.removeUnnecessaryVertices(g.scene); VRMUtils.combineSkeletons?.(g.scene); VRMUtils.rotateVRM0(vrm);
      vrm.scene.traverse(o => {   // 全材質に切断面を付けておく（演出中の付け外しは描画プログラムの作り直しで一瞬止まるため）
        if (!o.isMesh) return; o.frustumCulled = false;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) { m.clippingPlanes = [this.plane]; m.needsUpdate = true; }
      });
      this.vrm = vrm; vrm.scene.visible = false; this.stage.scene.add(vrm.scene);
      this.measure(); res(this);
    }, rej));
  }
  dispose(keepRing) {
    if (this.vrm) { this.stage.scene.remove(this.vrm.scene); VRMUtils.deepDispose(this.vrm.scene); this.vrm = null; }
    if (!keepRing) { this.stage.scene.remove(this.ring); this.ring.material.dispose(); this.ring.geometry.dispose(); }
  }
  bone(n, out) { const b = this.vrm?.humanoid.getNormalizedBoneNode(n); return b ? b.getWorldPosition(out) : null; }
  shoulderMid(out) { const l = this.bone('leftUpperArm', _a), r = this.bone('rightUpperArm', _b); return l && r ? out.copy(l).add(r).multiplyScalar(0.5) : null; }
  hipMid(out) { const l = this.bone('leftUpperLeg', _a), r = this.bone('rightUpperLeg', _b); return l && r ? out.copy(l).add(r).multiplyScalar(0.5) : null; }
  torsoMid(out) { const s = this.shoulderMid(_d); if (!s) return null; const h = this.hipMid(_e); return h ? out.copy(s).add(h).multiplyScalar(0.5) : out.copy(s); }
  measure() {
    const v = this.vrm; v.scene.position.set(0, 0, 0); v.scene.updateMatrixWorld(true);
    const g = n => this.bone(n, new THREE.Vector3());
    const la = g('leftUpperArm'), ra = g('rightUpperArm'), ll = g('leftUpperLeg'), rl = g('rightUpperLeg'), lf = g('leftFoot'), rf = g('rightFoot');
    if (!(la && ra && ll && rl && lf && rf)) return;
    const sh = la.clone().add(ra).multiplyScalar(0.5);
    this.AV.SW = la.distanceTo(ra);
    this.AV.L = sh.distanceTo(lf.clone().add(rf).multiplyScalar(0.5));
    this.AV.T = sh.distanceTo(ll.clone().add(rl).multiplyScalar(0.5));
  }

  // ---- ポーズ → ボーン（live.html と同じ計算）。LW = 3Dの33点、mirror = 鏡写しか、fs = 60fps基準のフレーム倍率 ----
  applyPose(LW, mirror, fs) {
    const vrm = this.vrm; if (!vrm) return;
    const kAdj = k => 1 - Math.pow(1 - k, fs);
    const lm = i => LW[mirror && i >= 11 ? (i % 2 ? i + 1 : i - 1) : i];
    const visOK = (t, ...ids) => ids.every(i => (lm(i).visibility ?? 0) > t);
    const V = new THREE.Vector3();
    const dirOf = (a, b) => V.set((lm(b).x - lm(a).x) * (mirror ? -1 : 1), -(lm(b).y - lm(a).y), -(lm(b).z - lm(a).z)).normalize().clone();
    const restQ = () => vrm.scene.getWorldQuaternion(new THREE.Quaternion());
    const setWorldRot = (name, Qw, k = 0.5) => {
      k = kAdj(k); const n = vrm.humanoid.getNormalizedBoneNode(name); if (!n) return;
      const pW = n.parent.getWorldQuaternion(new THREE.Quaternion());
      n.quaternion.slerp(pW.invert().multiply(Qw).multiply(restQ()), k); n.updateMatrixWorld(true);
    };
    const setDir = (name, rest, dir, k = 0.5) => setWorldRot(name, new THREE.Quaternion().setFromUnitVectors(rest, dir), k);
    const setRot = (name, q, k = 0.5) => {
      k = kAdj(k); const n = vrm.humanoid.getNormalizedBoneNode(name); if (!n) return;
      const R0 = restQ(); n.quaternion.slerp(R0.clone().invert().multiply(q).multiply(R0), k); n.updateMatrixWorld(true);
    };
    const I = () => new THREE.Quaternion();
    const armDown = side => {
      const s = side === 'left' ? 1 : -1, rest = side === 'left' ? X : NX, d = new THREE.Vector3(s * 0.18, -1, 0).normalize();
      setDir(side + 'UpperArm', rest, d, 0.15); setDir(side + 'LowerArm', rest, d, 0.15);
    };
    const resetLegs = k => { for (const s of ['left', 'right']) { setRot(s + 'UpperLeg', I(), k); setRot(s + 'LowerLeg', I(), k); } };
    if (!LW || !visOK(0.5, 11, 12)) { setRot('hips', I(), 0.1); setRot('spine', I(), 0.1); armDown('left'); armDown('right'); resetLegs(0.1); return; }
    const full = visOK(0.5, 23, 24);
    if (full) {
      const hv = dirOf(24, 23), yaw = THREE.MathUtils.clamp(Math.atan2(-hv.z, hv.x), -1.2, 1.2);
      const hipsQ = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
      setRot('hips', hipsQ, 0.4);
      const mid = (a, b) => ({ x: (lm(a).x + lm(b).x) / 2, y: (lm(a).y + lm(b).y) / 2, z: (lm(a).z + lm(b).z) / 2 });
      const sh = mid(11, 12), hp = mid(23, 24), mx = mirror ? -1 : 1;
      const torso = new THREE.Vector3((sh.x - hp.x) * mx, -(sh.y - hp.y), -(sh.z - hp.z)).normalize();
      setRot('spine', hipsQ.clone().invert().multiply(new THREE.Quaternion().setFromUnitVectors(UP, torso)), 0.4);
    } else {
      const sv = dirOf(12, 11);
      const yaw = THREE.MathUtils.clamp(Math.atan2(-sv.z, sv.x), -1.2, 1.2), roll = THREE.MathUtils.clamp(Math.atan2(sv.y, Math.hypot(sv.x, sv.z)), -0.5, 0.5);
      setRot('hips', I(), 0.2);
      setRot('spine', I().slerp(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, roll, 'YXZ')), 0.7), 0.4);
    }
    for (const [side, s_, el, wr] of [['left', 11, 13, 15], ['right', 12, 14, 16]]) {
      const rest = side === 'left' ? X : NX;
      if (visOK(0.4, s_, el)) setDir(side + 'UpperArm', rest, dirOf(s_, el)); else armDown(side);
      if (visOK(0.4, el, wr)) setDir(side + 'LowerArm', rest, dirOf(el, wr));
    }
    if (!full) { resetLegs(0.2); return; }
    for (const [side, hi, kn, an] of [['left', 23, 25, 27], ['right', 24, 26, 28]]) {
      if (visOK(0.7, hi, kn, an)) { setDir(side + 'UpperLeg', DOWN, dirOf(hi, kn)); setDir(side + 'LowerLeg', DOWN, dirOf(kn, an)); }
      else { setRot(side + 'UpperLeg', I(), .1); setRot(side + 'LowerLeg', I(), .1); }
    }
  }

  // ---- 人の位置に置く。tgt = measurePerson の結果（null なら置かない）、size = 大きめにする倍率 ----
  place(dt, tgt, size) {
    const vrm = this.vrm; this.placed = false; if (!vrm) return false;
    if (!tgt) { this.trk.has = false; return false; }
    const t = this.trk;
    if (!t.has) { t.sx = tgt.sx; t.sy = tgt.sy; t.logS = Math.log(tgt.S); t.has = true; vrm.springBoneManager?.reset?.(); }
    else {
      const kp = 1 - Math.exp(-dt * 14), ks = 1 - Math.exp(-dt * 7);
      t.sx += (tgt.sx - t.sx) * kp; t.sy += (tgt.sy - t.sy) * kp; t.logS += (Math.log(tgt.S) - t.logS) * ks;
    }
    const S = Math.exp(t.logS) * size;
    const tn = Math.tan(this.stage.camera.fov * Math.PI / 360);
    const d = Math.max(0.2, this.AV.L * this.stage.vh / (2 * tn * S));
    const target = this.stage.unproject(t.sx, t.sy, d, _c);
    vrm.scene.updateMatrixWorld(true);
    const cur = this.torsoMid(_b.set(0, 0, 0)); if (!cur) return false;
    vrm.scene.position.add(target.sub(cur)); vrm.scene.updateMatrixWorld(true);
    this.placed = true; return true;
  }
  updateBody() {
    const sh = this.shoulderMid(_c); if (!sh) return;
    const lf = this.bone('leftFoot', _a), rf = this.bone('rightFoot', _b), hd = this.bone('head', _d);
    const b = this.body; b.cx = sh.x; b.cz = sh.z;
    b.y0 = lf && rf ? Math.min(lf.y, rf.y) - 0.08 : sh.y - this.AV.L - 0.08;
    b.y1 = hd ? hd.y + 0.25 : sh.y + 0.45;
    b.rad = this.AV.SW * 1.4 + 0.1; b.ok = true;
  }
  startMask() { this.mask = { t0: performance.now() / 1000 }; }
  // 毎フレーム。show = 変身済み（または演出中）で表示したいか
  update(dt, show) {
    const vrm = this.vrm; if (!vrm) return;
    vrm.update(dt); this.updateBody();
    const vis = show && this.placed;
    vrm.scene.visible = vis;
    this.sweepH = null;
    if (this.mask) {
      const t = performance.now() / 1000 - this.mask.t0, p = Math.min(1, t / this.sweepS), b = this.body;
      if (vis && b.ok) {
        const h = b.y1 + (b.y0 - b.y1) * ease(p);
        this.plane.constant = p < 1 ? -h : 1e4; this.sweepH = p < 1 ? h : null;
        this.ring.visible = true; this.ring.position.set(b.cx, p < 1 ? h : b.y0, b.cz); this.ring.scale.setScalar(b.rad * 2);
        this.ring.rotation.z += 0.08;
        this.ring.material.opacity = (p < 1 ? Math.min(1, t * 6) : Math.max(0, 1 - (t - this.sweepS) * 3)) * 0.95;
      } else { this.plane.constant = 1e4; this.ring.visible = false; }
      if (t > this.sweepS + 0.4) { this.mask = null; this.ring.visible = false; this.plane.constant = 1e4; }
    } else { this.plane.constant = 1e4; this.ring.visible = false; }
  }
  // 2D：演出中の走査線（切断面の高さに、体の幅だけ光る線）
  draw2D(g) {
    if (this.sweepH === null || !this.body.ok) return;
    const b = this.body, L = this.stage.project(_a.set(b.cx - b.rad, this.sweepH, b.cz)), R = this.stage.project(_b.set(b.cx + b.rad, this.sweepH, b.cz));
    const gr = g.createLinearGradient(L.x, 0, R.x, 0);
    gr.addColorStop(0, 'rgba(122,231,255,0)'); gr.addColorStop(0.2, 'rgba(200,250,255,1)'); gr.addColorStop(0.8, 'rgba(200,250,255,1)'); gr.addColorStop(1, 'rgba(122,231,255,0)');
    g.fillStyle = gr; g.shadowColor = this.color; g.shadowBlur = 24; g.fillRect(L.x, L.y - 3, R.x - L.x, 6); g.shadowBlur = 0;
  }
}
