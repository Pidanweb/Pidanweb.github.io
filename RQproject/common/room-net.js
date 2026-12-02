// =====================================================================
//  変身ルーム（Chat）の通信まわり（room-net.js）  ※ ES module
//
//  ゴーグル（Chat.html）と PC のルームhub（setup/room_hub.html）の両方が読む。
//    ・約束事（番号ごとの色、最大人数、PeerJS の名前）
//    ・VRM を 64KB ずつに分けて送る / 受け取って組み立てる
//    ・受け取った VRM を端末の中（IndexedDB）に取っておく（2回目からは送らない）
//    ・ゴーグル側の接続（RoomClient）：参加・自動の再接続・VRM の預け入れと取り寄せ
//
//  使い方（ゴーグル側）:
//    import { RoomClient } from './common/room-net.js';
//    const rc = new RoomClient({ code:'123456', name:'ピダン', client:'goggle' });
//    rc.on('room', m => …); rc.on('henshin', m => …); rc.connect();
//
//  PeerJS は <script src="https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js"> で先に読んでおく。
//  接続先のサーバーは既定で PeerJS の無料サーバー。URL に ?peer=ホスト:ポート を付けると自前のサーバーへ。
//  通信の中身（t の一覧）は設計図「通信の約束事」と同じ。
// =====================================================================

export const PROTO = 1;
export const MAX_PLAYERS = 4;
export const CHUNK = 64 * 1024;
export const COLORS = { 1: '#ff4d5e', 2: '#4da3ff', 3: '#ffd35a', 4: '#5ee08a' };
export const COLOR_NAMES = { 1: '赤', 2: '青', 3: '黄', 4: '緑' };
export const STATE_JP = { idle: '通常', scan: 'カード探索', standby: '変身待機', listen: '変身受付', henshin: '変身中', done: '変身済み', cancel: 'キャンセル' };
export const SITE = 'A';                       // 今は1か所だけ。遠隔参加を足すときに場所ごとに変える
export const KEEP_OFFLINE_MS = 30 * 60 * 1000; // 切れても番号と状態をこの時間残す
export const peerName = code => 'rqchat-' + code;
export const sleep = ms => new Promise(r => setTimeout(r, ms));

// PeerJS の接続先サーバー（?peer=host:port/path か localStorage の rqchat_peer）。無ければ PeerJS の無料サーバー
export function peerOptions() {
  let s = null;
  try { s = new URLSearchParams(location.search).get('peer') || localStorage.getItem('rqchat_peer'); } catch (e) {}
  if (!s) return {};
  const m = String(s).match(/^(https?:\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/);
  if (!m) return {};
  const secure = m[1] ? m[1] === 'https://' : (m[3] ? m[3] === '443' : location.protocol === 'https:');
  return { host: m[2], port: m[3] ? +m[3] : (secure ? 443 : 80), path: m[4] || '/', secure };
}

export async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, '0')).join('');
}

// PeerJS の binary 形式では Uint8Array が ArrayBuffer で届くことがある。どちらでも Uint8Array にそろえる
export const asU8 = d => d instanceof Uint8Array ? d : d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d || []);

// 大きなデータを 64KB ずつ送る。送信待ちがたまったら待つ（スマホのメモリを食いつぶさないため）
export async function sendChunks(conn, head, buf, onProgress) {
  const u = new Uint8Array(buf), n = Math.max(1, Math.ceil(u.length / CHUNK));
  for (let i = 0; i < n; i++) {
    while (conn.open && ((conn.bufferSize || 0) > 8 || (conn.dataChannel && conn.dataChannel.bufferedAmount > 2e6))) await sleep(15);
    if (!conn.open) throw new Error('接続が切れました');
    conn.send({ ...head, i, n, d: u.slice(i * CHUNK, (i + 1) * CHUNK) });
    if (onProgress) onProgress((i + 1) / n);
  }
}
// 切れ端を集めて、そろったら ArrayBuffer を返す
export class ChunkCollector {
  constructor() { this.m = new Map(); }
  add(msg) {
    let e = this.m.get(msg.hash);
    if (!e || e.n !== msg.n) { e = { n: msg.n, got: 0, parts: new Array(msg.n) }; this.m.set(msg.hash, e); }
    if (!e.parts[msg.i]) { e.parts[msg.i] = asU8(msg.d); e.got++; }
    if (e.got < e.n) return { done: false, progress: e.got / e.n };
    this.m.delete(msg.hash);
    const len = e.parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(len);
    let o = 0; for (const p of e.parts) { out.set(p, o); o += p.length; }
    return { done: true, buf: out.buffer, progress: 1 };
  }
}

// ---- 端末の中の保存場所（IndexedDB）。VRM はハッシュで、自分の設定は 'me' で ----
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('rqchat', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('vrm'); r.result.createObjectStore('me'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbDo(store, mode, fn) {
  try {
    const db = await idb();
    return await new Promise(res => { const q = fn(db.transaction(store, mode).objectStore(store)); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); });
  } catch (e) { return null; }
}
export const vrmCache = {
  get: hash => idbDo('vrm', 'readonly', s => s.get(hash)),            // → { buf, name } | null
  put: (hash, buf, name) => idbDo('vrm', 'readwrite', s => s.put({ buf, name, t: Date.now() }, hash)),
};
export const meStore = {
  get: key => idbDo('me', 'readonly', s => s.get(key)),
  put: (key, v) => idbDo('me', 'readwrite', s => s.put(v, key)),
};

// ---- ゴーグル側の接続 ----
export class RoomClient {
  constructor({ code, name, client = 'goggle' }) {
    this.code = String(code || '').replace(/\D/g, '');
    this.name = name || 'プレイヤー';
    this.client = client;
    this.peer = null; this.conn = null;
    this.id = null; this.color = null; this.players = []; this.ready = false;
    this.vrm = null;            // 自分の変身後VRM { hash, size, name, buf }
    this.handlers = {};
    this.want = false; this.retryT = 0;
    this.gets = new Map();      // 取り寄せ中の VRM: hash → { resolve, reject, onProgress }
    this.col = new ChunkCollector();
    this.uploading = false;
  }
  on(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); return this; }
  emit(t, m) { for (const f of this.handlers[t] || []) try { f(m); } catch (e) { console.warn(e); } }
  tokenKey() { return 'rqchat_tok_' + this.code; }
  send(m) { if (this.conn && this.conn.open) { try { this.conn.send(m); return true; } catch (e) {} } return false; }

  async setVrm(buf, name) {
    const hash = await sha256(buf);
    this.vrm = { hash, size: buf.byteLength, name, buf };
    await vrmCache.put(hash, buf, name);
    if (this.ready) this.send({ t: 'avatar', vrm: { hash, size: buf.byteLength, name } });
    return hash;
  }

  connect() {
    if (typeof Peer === 'undefined') { this.emit('status', { ok: false, msg: 'PeerJS を読み込めませんでした（ネット接続を確認）' }); return; }
    if (this.code.length !== 6) { this.emit('status', { ok: false, msg: '6桁のルームコードを入れてください' }); return; }
    this.want = true; this.open();
  }
  close() {
    this.want = false; clearTimeout(this.retryT);
    try { this.conn && this.conn.close(); } catch (e) {} try { this.peer && this.peer.destroy(); } catch (e) {}
    this.conn = this.peer = null; this.ready = false;
  }
  retry(msg) {
    this.ready = false;
    this.emit('status', { ok: false, msg: msg + '（2秒後にもう一度つなぎます）' });
    clearTimeout(this.retryT);
    if (this.want) this.retryT = setTimeout(() => this.open(), 2000);
  }
  open() {
    try { this.conn && this.conn.close(); } catch (e) {} try { this.peer && this.peer.destroy(); } catch (e) {}
    this.emit('status', { ok: false, msg: '接続中…' });
    const peer = this.peer = new Peer(peerOptions());
    peer.on('open', () => {
      const c = this.conn = peer.connect(peerName(this.code), { reliable: true, metadata: { role: 'chat' } });
      c.on('open', () => {
        let token = null; try { token = localStorage.getItem(this.tokenKey()); } catch (e) {}
        const v = this.vrm;
        c.send({ t: 'join', proto: PROTO, name: this.name, token, client: this.client, vrm: v ? { hash: v.hash, size: v.size, name: v.name } : null });
      });
      c.on('data', m => this.onData(m));
      c.on('close', () => { if (this.conn === c) this.retry('hub との接続が切れました'); });
      c.on('error', e => this.emit('status', { ok: false, msg: '通信エラー ' + (e.type || e.message) }));
    });
    peer.on('error', e => {
      if (e.type === 'peer-unavailable') this.retry('ルームが見つかりません（PCで room_hub を開いていますか？）');
      else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error' || e.type === 'socket-closed') this.retry('接続用サーバーにつながりません');
      else this.emit('status', { ok: false, msg: 'エラー: ' + (e.type || e.message) });
    });
  }
  async onData(m) {
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'welcome':
        this.id = m.id; this.color = m.color; this.ready = true;
        try { localStorage.setItem(this.tokenKey(), m.token); } catch (e) {}
        this.emit('status', { ok: true, msg: `参加しました（${m.id}番・${COLOR_NAMES[m.id]}）` });
        this.emit('welcome', m);
        if (m.needVrm && this.vrm) this.uploadVrm();
        break;
      case 'full': this.want = false; this.emit('status', { ok: false, msg: 'ルームが満員です（最大' + MAX_PLAYERS + '人）' }); break;
      case 'needVrm': if (this.vrm && this.vrm.hash === m.hash) this.uploadVrm(); break;
      case 'room': this.players = m.players || []; this.emit('room', m); break;
      case 'vrmData': {
        const g = this.gets.get(m.hash), r = this.col.add(m);
        if (g && g.onProgress) g.onProgress(r.progress);
        if (r.done) { await vrmCache.put(m.hash, r.buf, m.name || ''); this.gets.delete(m.hash); if (g) g.resolve(r.buf); }
        break;
      }
      case 'vrmMissing': { const g = this.gets.get(m.hash); if (g) { this.gets.delete(m.hash); g.reject(new Error('hub にまだ届いていません')); } break; }
      default: this.emit(m.t, m);   // henshin / reset / in / wii / idmap など
    }
  }
  async uploadVrm() {
    if (this.uploading || !this.vrm) return;
    this.uploading = true;
    const v = this.vrm;
    try {
      this.emit('upload', { progress: 0 });
      await sendChunks(this.conn, { t: 'vrmPut', hash: v.hash, size: v.size, name: v.name }, v.buf, p => this.emit('upload', { progress: p }));
    } catch (e) { this.emit('upload', { error: e.message }); }
    this.uploading = false;
  }
  // 他の人の VRM：端末の中にあればそれを、無ければ hub から取り寄せる
  async getVrm(hash, onProgress) {
    const c = await vrmCache.get(hash);
    if (c && c.buf) return c.buf;
    if (this.gets.has(hash)) return new Promise((resolve, reject) => { const g = this.gets.get(hash), r0 = g.resolve, j0 = g.reject; g.resolve = b => { r0(b); resolve(b); }; g.reject = e => { j0(e); reject(e); }; });
    return new Promise((resolve, reject) => {
      this.gets.set(hash, { resolve, reject, onProgress });
      if (!this.send({ t: 'vrmGet', hash })) { this.gets.delete(hash); reject(new Error('hub に未接続')); }
    });
  }
}

// Wii リモコンの生データ（hub が中継する {t:'in'}）からボタンを読む。ボタンが入っているレポートだけ値を返す
export const WII = { LEFT: 0x0100, RIGHT: 0x0200, DOWN: 0x0400, UP: 0x0800, PLUS: 0x1000, TWO: 0x0001, ONE: 0x0002, B: 0x0004, A: 0x0008, MINUS: 0x0010, HOME: 0x0080 };
export function wiiButtons(m) {
  const id = m.id, d = m.d;
  if (!d || d.length < 2 || id < 0x20 || id > 0x3f || id === 0x3d) return null;
  return ((d[0] & 0x1f) << 8) | (d[1] & 0x9f);
}
