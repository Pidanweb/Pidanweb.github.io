// =====================================================================
//  変身の判定（hensin-core.js）  ※ ES module
//  Hensin.html で確かめた流れを、どのページからでも使える部品にしたもの。
//
//    idle(通常) ─リモコンの合図(arm)→ scan(カード探索・最大6秒)
//      ─カード(ArUco 4x4 の ID1)を1秒見続ける→ standby(待機音×3) → listen(「変身」受付5秒)
//      → standby(待機音×3) → listen(受付5秒) → 言わなければ cancel → idle
//      listen 中に「変身」→ henshin(1秒) → done(変身済み)
//    done ─リモコンの合図(arm)→ rscan(解除カード探索・最大6秒) ─解除カード(ID10)を1秒→ idle（見つからなければ done に戻る）
//    どの状態からでも reset() で idle
//
//  カードのID（ArUco 4x4、OpenCV DICT_4X4_50 と同じ並び）
//    1〜4 = 変身カード（1番赤・2番青・3番黄・4番緑）。今はどれでも変身できる（CARD_MATCH_PLAYER で自分の番号だけにできる）
//    10   = 変身解除カード
//    5〜9, 11〜 = 予備（フォームチェンジなど）
//
//  カードは自分のゴーグルの30〜40cm前にかざす想定（近いので低い解像度で十分）。
//  カードの探索は scan の間だけ動かす（ふだんはスマホを軽くしておく）。
//
//  使い方:
//    import { createHensin } from './common/hensin-core.js';
//    const H = createHensin({ video, onChange:(state, info) => …, onHenshin:() => … });
//    毎フレーム H.update();   リモコンのⒶで H.arm();   解除で H.reset();
// =====================================================================

export const HENSIN_CFG = {
  HENSHIN_IDS: [1, 2, 3, 4],   // 変身カードのマーカーID
  RELEASE_ID: 10,              // 変身解除カードのマーカーID
  CARD_MATCH_PLAYER: false,    // true にすると自分の番号のカードでしか変身できない（opt.playerId() を使う）
  SCAN_S: 6,           // 合図からカードを探す時間(秒)
  CARD_HOLD_MS: 1000,  // この時間見え続けたら待機へ
  CARD_GAP_MS: 350,    // この時間以内の見失いは「見え続けている」とみなす
  BEEP_N: 3,           // 1セットの待機音の回数
  BEEP_GAP_MIN: 1.0,   // 待機音の間隔(秒)。音声ファイルが長ければその長さに合わせる
  LISTEN_S: 5,         // 受付時間(秒)
  ROUNDS: 2,           // 待機音×3＋受付 を何セットまで
  HENSHIN_S: 1.0,      // 変身演出の長さ(秒)。見ている側のマスクの下り時間と同じ
  ARUCO_BASE: 'https://cdn.jsdelivr.net/npm/js-aruco2@2.0.0/src/',
};

/* ---------- 音（合成音。ファイルで差し替えできる） ---------- */
let ac = null;
export function audio() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
function tone(t, f0, f1, dur, type = 'square', vol = 0.12) {
  const a = audio(), o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
}
function noise(t, dur, f0, f1, vol = 0.25) {
  const a = audio(), n = Math.floor(a.sampleRate * dur), b = a.createBuffer(1, n, a.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = b; f.type = 'bandpass'; f.Q.value = 1.2; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(a.destination); s.start(t); s.stop(t + dur);
}
const snd = { standby: null, henshin: null };
function playBuf(buf) { const a = audio(), s = a.createBufferSource(); s.buffer = buf; s.connect(a.destination); s.start(); }
export const SFX = {
  arm() { const t = audio().currentTime; tone(t, 880, 880, 0.06, 'square', 0.06); tone(t + 0.08, 1320, 1320, 0.08, 'square', 0.06); },
  standby() {
    if (snd.standby) return playBuf(snd.standby);
    const t = audio().currentTime;
    [988, 1319, 1760].forEach((f, i) => tone(t + i * 0.07, f, f, 0.07, 'square', 0.08));
    tone(t + 0.22, 1319, 1319, 0.35, 'square', 0.09);
  },
  listen() { const t = audio().currentTime; tone(t, 660, 990, 0.12, 'sine', 0.12); },
  henshin() {
    if (snd.henshin) return playBuf(snd.henshin);
    const t = audio().currentTime;
    noise(t, 0.9, 300, 6000, 0.3);
    [262, 330, 392, 523].forEach(f => tone(t + 0.15, f, f, 1.3, 'sawtooth', 0.05));
    tone(t + 0.9, 140, 50, 0.5, 'sine', 0.5);
  },
  other() { const t = audio().currentTime; noise(t, 0.6, 500, 4000, 0.12); tone(t + 0.1, 523, 784, 0.5, 'triangle', 0.06); },   // 他の人の変身（控えめ）
  cancel() { const t = audio().currentTime; tone(t, 660, 220, 0.5, 'triangle', 0.15); },
  release() { const t = audio().currentTime; noise(t, 0.7, 5000, 300, 0.25); [523, 392, 330, 262].forEach((f, i) => tone(t + i * 0.09, f, f, 0.18, 'square', 0.06)); },
  tick() { const t = audio().currentTime; tone(t, 1760, 1760, 0.04, 'square', 0.05); },
};
export async function loadSound(key, src) {
  try {
    const ab = typeof src === 'string' ? await (await fetch(src)).arrayBuffer() : await src.arrayBuffer();
    snd[key] = await audio().decodeAudioData(ab);
    return true;
  } catch (e) { return false; }
}
// ページと同じ場所の sounds/hensin_standby.mp3, sounds/hensin.mp3 があれば使う
export function tryDefaultSounds(base = 'sounds/') {
  for (const [k, f] of [['standby', 'hensin_standby.mp3'], ['henshin', 'hensin.mp3']])
    fetch(base + f, { method: 'HEAD' }).then(r => { if (r.ok) loadSound(k, base + f); }).catch(() => {});
}

/* ---------- 「変身」の判定（RQ_index の「ハロー・ニューワールド」と同じやり方） ---------- */
const TARGET = 'ヘンシン';
const kata = s => s.replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60));
function normH(s) {
  return kata(String(s).toLowerCase())
    .replace(/[\s、。,.!！?？・ー〜~'"「」『』\-]/g, '')
    .replace(/hen+s?h?in+|henshi/g, 'ヘンシン')
    .replace(/変身|返信|変心|変針|偏心|変信|辺心/g, 'ヘンシン');
}
function lev(a, b) {
  const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
export function isHenshin(raw) {
  const s = normH(raw); if (!s) return false;
  if (s.includes(TARGET)) return true;
  for (let L = TARGET.length - 1; L <= TARGET.length + 1; L++)
    for (let i = 0; i + L <= s.length; i++) if (lev(s.substr(i, L), TARGET) <= 1) return true;
  return false;
}

/* ---------- 本体 ---------- */
export function createHensin(opt) {
  const C = { ...HENSIN_CFG, ...(opt.cfg || {}) };
  const video = opt.video;
  const cardRes = opt.cardRes || (() => 640);
  const alwaysScan = opt.alwaysScan || (() => false);
  const onChange = opt.onChange || (() => {});
  const onHenshin = opt.onHenshin || (() => {});
  const onRelease = opt.onRelease || (() => {});
  const playerId = opt.playerId || (() => null);
  const nowS = () => performance.now() / 1000;
  const hasVideo = () => video && video.readyState >= 2 && video.videoWidth > 0;

  const H = {
    state: 'idle', t0: nowS(), round: 1, beeps: 0, heard: '', msg: '',
    card: { ready: false, err: '', busy: false, seenAt: -1e9, holdStart: null, corners: null, id: null, ms: 0, n: 0, rate: 0, rateT: 0 },
  };
  const card = H.card;
  function set(s, msg = '') {
    H.state = s; H.t0 = nowS(); H.msg = msg;
    onChange(s, H);
  }

  // ---- カード認識（Worker。画面が止まらないように） ----
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  const B = C.ARUCO_BASE.startsWith('http') ? C.ARUCO_BASE : new URL(C.ARUCO_BASE, location.href).href;
  const src = `
    try {
      importScripts('${B}cv.js', '${B}aruco.js', '${B}dictionaries/aruco_4x4_1000.js');
      AR.DICTIONARIES.RQ_4X4_50 = { nBits: 16, tau: null, codeList: AR.DICTIONARIES.ARUCO_4X4_1000.codeList.slice(0, 50) };
      var det = new AR.Detector({ dictionaryName: 'RQ_4X4_50', maxHammingDistance: 2 });
      postMessage({ ready: true });
    } catch (e) { postMessage({ err: String(e && e.message || e) }); }
    onmessage = function (e) {
      var w = e.data.w, h = e.data.h, t = performance.now();
      var ms = det.detect({ width: w, height: h, data: new Uint8ClampedArray(e.data.buf) });
      postMessage({ ms: ms.map(function (m) { return { id: m.id, c: m.corners.map(function (p) { return [p.x / w, p.y / h]; }) }; }), t: performance.now() - t }, []);
    };`;
  const worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
  worker.onerror = e => { card.err = 'カード認識を読み込めません'; console.warn(e); };
  worker.onmessage = e => {
    const m = e.data;
    if (m.ready) { card.ready = true; return; }
    if (m.err) { card.err = 'カード認識エラー: ' + m.err; return; }
    card.busy = false; card.ms = m.t; card.n++;
    const want = id => H.state === 'rscan' ? id === C.RELEASE_ID
      : C.HENSHIN_IDS.includes(id) && (!C.CARD_MATCH_PLAYER || playerId() == null || id === playerId());
    const f = m.ms.find(x => want(x.id));
    if (!f) return;
    const now = performance.now();
    card.corners = f.c; card.seenAt = now; card.id = f.id;
    if ((H.state === 'scan' || H.state === 'rscan') && card.holdStart === null) { card.holdStart = now; SFX.tick(); }
  };
  function cardStep() {
    if (!card.ready || card.busy || !hasVideo()) return;
    if (H.state !== 'scan' && H.state !== 'rscan') return;
    const w = Math.min(cardRes(), video.videoWidth), h = Math.round(w * video.videoHeight / video.videoWidth);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    cx.drawImage(video, 0, 0, w, h);
    const img = cx.getImageData(0, 0, w, h);
    card.busy = true;
    worker.postMessage({ w, h, buf: img.data.buffer }, [img.data.buffer]);
  }
  H.cardProgress = () => card.holdStart === null ? 0 : Math.min(1, (performance.now() - card.holdStart) / C.CARD_HOLD_MS);
  H.cardVisible = () => card.corners && performance.now() - card.seenAt < C.CARD_GAP_MS;

  // ---- 音声認識 ----
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  H.srOK = !!SR;
  let rec = null, recOn = false, recWant = false;
  const stale = new Set();   // 受付時間の外で聞こえた「変身」は、その結果が確定前で流れてきても受け付けない
  function recStart() {
    if (!SR || recOn || !recWant) return;
    stale.clear();
    rec = new SR(); rec.lang = 'ja-JP'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 5;
    rec.onresult = e => {
      let last = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        let hit = false;
        for (let k = 0; k < r.length; k++) if (isHenshin(r[k].transcript)) { hit = true; break; }
        if (hit) { if (H.state === 'listen' && !stale.has(i)) { H.heard = '「' + r[0].transcript + '」'; return startHenshin(); } if (H.state !== 'listen') stale.add(i); }
        last = r[0].transcript;
      }
      if (last) H.heard = '「' + last + '」';
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') H.heard = 'マイクが許可されていません';
      else if (e.error === 'network') H.heard = '音声認識サーバーに接続できません';
      else if (e.error === 'audio-capture') H.heard = 'マイクが見つからないか、他のアプリが使用中です';
      else if (e.error !== 'no-speech' && e.error !== 'aborted') H.heard = '認識エラー: ' + e.error;
    };
    rec.onend = () => { recOn = false; if (recWant) setTimeout(recStart, 80); };
    try { rec.start(); recOn = true; } catch (e) {}
  }
  const recBegin = () => { recWant = true; H.heard = ''; recStart(); };
  const recEnd = () => { recWant = false; if (rec && recOn) { try { rec.abort(); } catch (e) {} } };

  // ---- 状態の切り替え ----
  const beepGap = () => Math.max(C.BEEP_GAP_MIN, snd.standby ? snd.standby.duration + 0.15 : 0);
  H.arm = () => {   // リモコンの合図。通常なら変身カード、変身済みなら解除カードを探す
    audio();
    if (H.state !== 'idle' && H.state !== 'done') return false;
    card.holdStart = null; card.corners = null;
    set(H.state === 'done' ? 'rscan' : 'scan'); SFX.arm();
    return true;
  };
  function release() { recEnd(); card.holdStart = null; SFX.release(); set('idle', '変身解除'); onRelease(); }
  function startStandby() {
    card.holdStart = null;
    H.round = 1; H.beeps = 0; set('standby');
    recBegin();   // 待機音のあいだに認識を立ち上げておく
  }
  function startHenshin() { recEnd(); set('henshin'); SFX.henshin(); onHenshin(); }
  function cancel(msg) { recEnd(); set('cancel', msg); SFX.cancel(); }
  H.reset = () => { recEnd(); card.holdStart = null; set('idle'); };
  H.debugCard = () => { audio(); if (H.state === 'idle' || H.state === 'done') H.arm(); if (H.state === 'scan') startStandby(); else if (H.state === 'rscan') release(); };
  H.debugHenshin = () => { audio(); if (H.state === 'standby' || H.state === 'listen') startHenshin(); };
  H.voice = t => { H.heard = t; if (H.state === 'listen' && isHenshin(t)) startHenshin(); };   // テスト用
  H.listenLeft = () => H.state === 'listen' ? Math.max(0, C.LISTEN_S - (nowS() - H.t0)) : 0;
  H.scanLeft = () => H.state === 'scan' || H.state === 'rscan' ? Math.max(0, C.SCAN_S - (nowS() - H.t0)) : 0;

  H.update = () => {
    const now = performance.now(), t = nowS() - H.t0;
    if (alwaysScan() && H.state === 'idle') { card.holdStart = null; set('scan'); }
    cardStep();
    if (now - card.seenAt > C.CARD_GAP_MS) { card.holdStart = null; card.corners = null; }
    if (now - card.rateT > 1000) { card.rate = card.n; card.n = 0; card.rateT = now; }
    switch (H.state) {
      case 'scan':
        if (card.holdStart !== null && now - card.holdStart >= C.CARD_HOLD_MS) startStandby();
        else if (!alwaysScan() && t >= C.SCAN_S) cancel('カードが見つかりませんでした');
        break;
      case 'standby': {
        const gap = beepGap();
        while (H.beeps < C.BEEP_N && t >= H.beeps * gap) { SFX.standby(); H.beeps++; }
        if (t >= C.BEEP_N * gap) { set('listen'); SFX.listen(); }
        break;
      }
      case 'listen':
        if (t >= C.LISTEN_S) {
          if (H.round < C.ROUNDS) { H.round++; H.beeps = 0; set('standby'); }
          else cancel('変身キャンセル');
        }
        break;
      case 'rscan':
        if (card.holdStart !== null && now - card.holdStart >= C.CARD_HOLD_MS) release();
        else if (t >= C.SCAN_S) { SFX.cancel(); set('done', '解除カードが見つかりませんでした'); }
        break;
      case 'henshin': if (t >= C.HENSHIN_S) set('done'); break;
      case 'cancel': if (t >= 1.5) set('idle'); break;
    }
  };
  H.destroy = () => { recEnd(); try { worker.terminate(); } catch (e) {} };
  return H;
}
