// =====================================================================
//  hub の参加者まわり（hub-room.js）  ※ ES module。setup/hub.html が使う
//
//  ひとつのコード（PeerJS の名前は rqgun-コード）で、次の全部を受け付ける。
//    role:'chat'  … Chat.html（変身ルーム）
//    role:'file'  … Chat.html の VRM 専用の通信路
//    role:'ctrl'  … 手に持つスマホ（phone_ctrl.html）→ onCtrl へ渡す
//    role:'game' / 何も無し … goggle.html（タイトル・ロビー）と、各ゲームのゴーグル版
//  スマホ1台 = プレイヤー1人（番号1〜4）。スマホごとの番号札 pid（routes.js / room-net.js が付ける）で見分けるので、
//  Chat → ロビー → ゲーム と移動しても同じ番号のまま。変身の状態と VRM も引き継ぐ。
//  pid の無い古いページは、まとめて1台として扱う（前の hub と同じで、新しくつないだほうが残る）。
//
//  slots[1..4] = { id, name, token, kind:'chat'|'game', client, conn, online, offAt, state, henshinAt, vrm, view, … }
// =====================================================================
import { PROTO, MAX_PLAYERS, COLORS, COLOR_NAMES, SITE, KEEP_OFFLINE_MS, peerName, peerOptions, sendChunks, ChunkCollector, vrmCache, routeOf } from './room-net.js';

const SILENT_MS = 20000;   // Chat から何も届かないまま この時間がたったら切断とみなす
const GRACE_MS = 8000;     // ページの移動中は、この時間まで「いる」ことにする（番号と体の対応が外れないように）
const CODE_KEY = 'rqgun_hub_code';

export function createRoom({ log = () => {}, onStatus = () => {}, onCode = () => {}, onChange = () => {}, onJoin = () => {}, onGame = () => {}, onCtrl = () => {} }) {
  const slots = {}, vrms = new Map(), col = new ChunkCollector();   // vrms: hash → { buf, name }
  const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
  const list = () => Object.values(slots).sort((a, b) => a.id - b.id);
  const isOpen = p => !!(p && p.online && p.conn && p.conn.open);
  const send = (id, m) => { const p = slots[id]; if (!isOpen(p)) return false; try { p.conn.send(m); return true; } catch (e) { return false; } };
  const each = (kind, m, exceptId) => { for (const p of list()) if (p.kind === kind && p.id !== exceptId) send(p.id, m); };
  const active = () => { const now = performance.now(); return list().filter(p => p.online || now - p.offAt < GRACE_MS).map(p => p.id); };

  const pub = p => ({ id: p.id, name: p.name, color: COLORS[p.id], site: SITE, client: p.client, online: p.online, state: p.state,
    age: p.henshinAt ? Math.round(performance.now() - p.henshinAt) : null,
    vrm: p.vrm ? { hash: p.vrm.hash, size: p.vrm.size, name: p.vrm.name, have: vrms.has(p.vrm.hash) } : null });
  let roomT = 0;
  function push() { clearTimeout(roomT); roomT = setTimeout(() => { each('chat', { t: 'room', players: list().map(pub) }); onChange(); }, 30); }   // 続けて起きた変化は1回にまとめる

  function freeSlot(token) {
    const now = performance.now();
    for (const p of list()) if (token && p.token === token) return p.id;                 // 同じ端末
    for (let i = 1; i <= MAX_PLAYERS; i++) if (!slots[i]) return i;
    const off = list().filter(p => !p.online).sort((a, b) => a.offAt - b.offAt);
    return (off.find(p => now - p.offAt > KEEP_OFFLINE_MS) || off[0] || { id: 0 }).id;   // 空きが無ければ、いちばん長く切れている枠
  }
  // 接続を番号に結びつける。同じ端末なら、変身の状態やVRMはそのまま
  function seat(c, token, kind, add) {
    const id = freeSlot(token); if (!id) return null;
    const old = slots[id], same = !!(old && token && old.token === token), was = old && old.conn;
    const p = slots[id] = same ? old : { id, token: token || newToken(), state: 'idle', henshinAt: null, vrm: null, name: '' };
    Object.assign(p, { kind, conn: c, online: true, offAt: 0, lastAt: performance.now(), route: null }, add);
    if (!p.name) p.name = 'プレイヤー' + id;
    if (was && was !== c) try { was.close(); } catch (e) {}
    return { p, same };
  }

  /* ---------- PeerJS ---------- */
  let peer = null, code = null, keepUntil = 0;   // keepUntil … この時刻までは、前と同じコードを取り戻すまで待つ
  const newCode = () => String(Math.floor(100000 + Math.random() * 900000)), save = () => { try { localStorage.setItem(CODE_KEY, code); } catch (e) {} };
  function start(force) {
    try { code = force ? null : localStorage.getItem(CODE_KEY); } catch (e) {}
    if (!code) { code = newCode(); keepUntil = 0; } else if (!keepUntil) keepUntil = performance.now() + 60000;
    if (peer) try { peer.destroy(); } catch (e) {}
    onStatus('接続用サーバーにつないでいます…', 'wait');
    const me = peer = new Peer(peerName(code), peerOptions());
    me.on('open', () => { keepUntil = 0; save(); onCode(code); onStatus('待機中（スマホの接続を待っています）', 'ok'); });
    me.on('error', e => {
      if (e.type === 'unavailable-id') {
        // このページを開き直した直後は、PeerJS のサーバーに前の接続がしばらく残っていて「使用中」になる。
        // すぐ新しいコードに変えると、スマホ（特にゴーグル）は古いコードを探し続けてつながらないので、1分までは同じコードで待つ
        if (me !== peer) return;
        if (keepUntil && performance.now() < keepUntil) { onCode(code); onStatus(`前のコード ${code} を取り戻しています…（開き直した直後は少しかかります）`, 'wait'); setTimeout(() => { if (me === peer) start(false); }, 2000); return; }
        code = newCode(); save(); keepUntil = 0; log('前のコードが使えないので、新しいコードにしました。スマホにも新しいコードを入れてください', '#ffd35a'); setTimeout(() => start(false), 300); return;
      }
      onStatus('エラー: ' + (e.type || e.message), 'ng'); log('PeerJSエラー: ' + (e.type || e.message), '#ff6b7a');
    });
    me.on('disconnected', () => { if (me !== peer) return; onStatus('再接続中…', 'ng'); setTimeout(() => { if (me === peer && !me.destroyed) try { me.reconnect(); } catch (e) {} }, 1000); });
    me.on('connection', c => {
      const md = c.metadata || {};
      c.on('error', e => log('通信エラー ' + (e.type || e.message), '#ff6b7a'));
      if (md.role === 'ctrl') { onCtrl(c); return; }
      if (md.role === 'file') { c.on('data', m => onFile(c, m)); c.on('close', () => { const p = byToken(md.token); if (p && p.fconn === c) p.fconn = null; }); return; }
      c.on('close', () => onClose(c));
      if (md.role === 'chat') { c.on('data', m => onChat(c, m)); return; }
      const hello = () => {
        const s = seat(c, md.pid || 'legacy', 'game', { client: 'game' });
        if (!s) { log('満員のため接続を断りました', '#ffd35a'); c.close(); return; }
        log(`${s.p.id}番（${COLOR_NAMES[s.p.id]}）${s.p.name} がゲーム側で接続しました`, COLORS[s.p.id]); onJoin(s.p); push();
      };
      c.on('data', m => { const p = slotOf(c); if (!p || !m) return; p.lastAt = performance.now(); onGame(p, m); });
      if (c.open) hello(); else c.on('open', hello);
    });
  }
  const slotOf = c => list().find(p => p.conn === c), byToken = t => list().find(p => t && p.token === t);
  function onClose(c) {
    const p = slotOf(c); if (!p) return;
    p.online = false; p.offAt = performance.now(); p.conn = null; log(`${p.id}番 ${p.name} が切断しました`, '#ffd35a'); push();
  }
  setInterval(() => {
    const now = performance.now();
    for (const p of list()) if (p.online && p.kind === 'chat' && now - p.lastAt > SILENT_MS) { const c = p.conn; log(`${p.id}番 ${p.name} から20秒応答がないので切断扱いにします`, '#ffd35a'); onClose(c); try { c.close(); } catch (e) {} }
  }, 2000);
  setInterval(async () => { for (const p of list()) if (isOpen(p)) { const r = await routeOf(p.conn); if (r) p.route = r; } }, 3000);

  /* ---------- VRM ---------- */
  const giveVrm = (c, h) => {
    const v = vrms.get(h); if (!v) { c.send({ t: 'vrmMissing', hash: h }); return; }
    sendChunks(c, { t: 'vrmData', hash: h, name: v.name }, v.buf).catch(e => log('VRMの送信に失敗: ' + e.message, '#ff6b7a'));
  };
  function onFile(c, m) {
    if (!m || typeof m !== 'object') return;
    const p = byToken(c.metadata.token); if (!p) return;
    p.fconn = c;
    if (m.t === 'vrmPut') receiveVrm(p, m); else if (m.t === 'vrmGet') giveVrm(c, m.hash);
  }
  function receiveVrm(p, m) {
    if (vrms.has(m.hash)) { if (m.i === m.n - 1 || p.sentDoneFor !== m.hash) { p.sentDoneFor = m.hash; send(p.id, { t: 'vrmProg', hash: m.hash, p: 1 }); } return; }
    const r = col.add(m), now = performance.now(); p.upload = r.progress; p.upAt = now;
    if (r.done || r.progress - (p.upSent || 0) >= 0.02 || now - (p.upSentAt || 0) > 500) { p.upSent = r.progress; p.upSentAt = now; send(p.id, { t: 'vrmProg', hash: m.hash, p: r.progress }); }
    if (!r.done) return;
    vrms.set(m.hash, { buf: r.buf, name: m.name }); vrmCache.put(m.hash, r.buf, m.name); p.upload = null; p.upSent = 0;
    log(`${p.id}番のVRMを受け取りました（${m.name}, ${(r.buf.byteLength / 1048576).toFixed(1)}MB）`); push();
  }
  async function haveVrm(p) {   // hub に無ければ、このPCに保存してある分を探す
    const v = p.vrm; if (!v || vrms.has(v.hash)) return true;
    const c = await vrmCache.get(v.hash); if (c && c.buf) { vrms.set(v.hash, { buf: c.buf, name: c.name || v.name }); return true; }
    return false;
  }

  /* ---------- Chat から届くもの ---------- */
  async function onChat(c, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join') {
      if (m.proto !== PROTO) log(`通信の版が違います（相手 ${m.proto} / hub ${PROTO}）`, '#ffd35a');
      const s = seat(c, (c.metadata && c.metadata.pid) || m.token || newToken(), 'chat', { name: String(m.name || 'プレイヤー').slice(0, 12), client: m.client || 'goggle' });
      if (!s) { c.send({ t: 'full' }); log('満員のため参加を断りました: ' + (m.name || ''), '#ffd35a'); setTimeout(() => c.close(), 500); return; }
      const p = s.p; if (m.vrm) p.vrm = m.vrm;
      const need = !!m.vrm && !(await haveVrm(p)); if (p.conn !== c) return;
      c.send({ t: 'welcome', id: p.id, token: p.token, color: COLORS[p.id], room: { code, site: SITE }, needVrm: need, state: p.state });
      log(`${p.id}番（${COLOR_NAMES[p.id]}）${p.name} が Chat に${s.same ? 'つなぎ直しました' : '参加しました'}`, COLORS[p.id]); onJoin(p); push(); return;
    }
    const p = slotOf(c); if (!p) return;
    p.lastAt = performance.now();
    if (m.t === 'state') {
      const s = String(m.s || 'idle'); if (s === p.state) return;
      const prev = p.state; p.state = s;
      if (s === 'henshin') { p.henshinAt = performance.now(); each('chat', { t: 'henshin', id: p.id }, p.id); log(`${p.id}番 ${p.name} が変身！`, COLORS[p.id]); }
      else if (s === 'idle') { if (prev === 'done' || prev === 'henshin') log(`${p.id}番 ${p.name} が変身を解除`); p.henshinAt = null; }
      push();
    } else if (m.t === 'avatar') { p.vrm = m.vrm || null; if (!(await haveVrm(p))) send(p.id, { t: 'needVrm', hash: p.vrm.hash }); push(); }
    else if (m.t === 'vrmPut') receiveVrm(p, m);
    else if (m.t === 'vrmGet') giveVrm(c, m.hash);
    else if (m.t === 'view') p.view = { yaw: m.yaw, people: m.people || [], t: performance.now() };
  }

  /* ---------- hub からの操作 ---------- */
  function reset(id) {
    const p = slots[id]; if (!p) return;
    if (p.kind === 'chat' && isOpen(p)) send(id, { t: 'reset' }); else { p.state = 'idle'; p.henshinAt = null; push(); }
    log(`${id}番 の変身を解除しました（hub から）`);
  }
  function kick(id) { const p = slots[id]; if (!p) return; const c = p.conn; delete slots[id]; try { c && c.close(); } catch (e) {} log(`${id}番 を外しました`); push(); }

  return { slots, vrms, list, active, isOpen, send, each, start, reset, kick, push, get code() { return code; } };
}
