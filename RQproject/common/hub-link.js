// =====================================================================
//  タイトル・ロビーを「ふつうに」スマホで開いた時に、PC の hub（setup/hub.html）へ自動でつなぐ（hub-link.js）
//  <script src="common/routes.js"></script> の後に読み込む。
//
//  RQ.link … ページから使う窓口。ゴーグルモードの中なら RQ.gog（goggle.html の接続）そのもの、
//            ふつうに開いた時は、ここで作る同じ形の窓口：
//              wii / wiiOn() / onwii / onmsg / send(m) / pcVoice()
//            hub を使わない時（PCで開いていて、コードの指定も無い）は null
//  ・コードは rqgun_code（ゴーグルモード・Chat・ゲームと共通）。?code=123456 で開くと、それを保存して使う（hub のQRコード用）
//  ・右下に小さな札を出す。押すとコードを入れ直せる
//  ・番号札 RQ.pid() を付けるので、ページを移っても hub では同じプレイヤーのまま
// =====================================================================
(function(){
  if (!window.RQ) return;
  const six = v => String(v || '').replace(/\D/g, '').slice(0, 6);
  const q = six(new URLSearchParams(location.search).get('code')); if (q.length === 6) RQ.ls.set('rqgun_code', q);
  if (RQ.gog){ RQ.link = RQ.gog; return; }
  const phone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!phone && q.length !== 6){ RQ.link = null; return; }

  let peer = null, conn = null, wiiOn = false, voiceCap = false, timer = 0, my = 0, badge = null;
  const isOpen = () => !!(conn && conn.open);
  const link = RQ.link = {
    wii: {   // 本物のWiiリモコン（WebHID）と同じ形に見える「仮想のWiiリモコン」
      opened:true, vendorId:0x057e, productId:0x0306, productName:'Wii Remote (PC中継)', oninputreport:null, open:async () => {}, close:async () => {},
      sendReport: async (id, d) => { link.send({ t:'out', id, d:Array.from(d) }); } },
    wiiOn: () => wiiOn, onwii:null, onmsg:null,
    send: m => { if (!isOpen()) return false; conn.send(m); return true; },
    pcVoice: () => isOpen() && voiceCap,
    connect,
  };
  function say(t, col){
    if (!badge) return; badge.textContent = t; badge.style.color = badge.style.borderColor = col;
  }
  function setWii(on){ if (wiiOn === on) return; wiiOn = on; try { link.onwii && link.onwii(on); } catch (e){ console.error(e); } show(); }
  const show = () => isOpen() && say(`hub ${six(RQ.ls.get('rqgun_code'))} ✓ ${wiiOn ? 'リモコンOK' : 'リモコン待ち'}`, wiiOn ? '#5fe07a' : '#ffd35a');
  function onData(m){
    if (!m) return;
    if (m.t === 'in'){ const h = link.wii.oninputreport; if (h) h({ reportId:m.id, data:new DataView(new Uint8Array(m.d).buffer), timeStamp:performance.now(), device:link.wii }); }
    else if (m.t === 'wii') setWii(!!m.on);
    else { if (m.t === 'voiceCap') voiceCap = !!m.ok; try { link.onmsg && link.onmsg(m); } catch (e){ console.error(e); } }
  }
  function close(){ my++; clearTimeout(timer); try { conn && conn.close(); } catch (e){} try { peer && peer.destroy(); } catch (e){} conn = peer = null; voiceCap = false; }
  function lib(){   // PeerJS は、つなぐ時に初めて読み込む
    return window.Peer ? Promise.resolve() : new Promise((ok, ng) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js'; s.onload = ok; s.onerror = () => ng(new Error('PeerJS')); document.head.appendChild(s); });
  }
  async function connect(){
    const code = six(RQ.ls.get('rqgun_code')); close(); const me = my;
    if (code.length !== 6){ setWii(false); say('📡 hubにつなぐ（コード）', '#7ae7ff'); return; }
    say(`hub ${code} 接続中…`, '#ffd35a');
    const later = t => { if (me !== my) return; close(); setWii(false); say(t, '#ff8a96'); timer = setTimeout(connect, 3000); };
    try { await lib(); } catch (e){ later('hub：ネット接続を確認'); return; }
    if (me !== my) return;
    const p = peer = new Peer();
    timer = setTimeout(() => later(`hub ${code} 応答なし（押して変更）`), 15000);
    p.on('open', () => {
      if (me !== my) return;
      const c = conn = p.connect('rqgun-' + code, { reliable:true, serialization:'json', metadata:{ role:'game', pid:RQ.pid() } });
      c.on('open', () => { if (me !== my) return; clearTimeout(timer); c.send({ t:'hi' }); show(); });
      c.on('data', m => { if (me === my) onData(m); });
      c.on('close', () => later('hubが切れました（つなぎ直します）'));
      c.on('error', () => later('hub：通信エラー（つなぎ直します）'));
    });
    p.on('error', e => later(e.type === 'peer-unavailable' ? `hub ${code} が見つかりません（押して変更）` : 'hub：' + (e.type || e.message)));
  }
  function ask(){
    const v = prompt('PCの setup/hub.html に出ている6桁のコード', six(RQ.ls.get('rqgun_code'))); if (v === null) return;
    const c = six(v); if (c.length !== 6){ alert('6桁の数字を入れてください'); return; } RQ.ls.set('rqgun_code', c); connect();
  }
  addEventListener('DOMContentLoaded', () => {
    badge = document.createElement('button'); badge.id = 'hubLink'; badge.type = 'button';
    badge.style.cssText = 'position:fixed;right:max(8px,env(safe-area-inset-right));bottom:max(8px,env(safe-area-inset-bottom));z-index:95;padding:6px 10px;border:1px solid;border-radius:8px;background:rgba(2,12,16,.85);font:600 12px sans-serif;cursor:pointer';
    for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click']) badge.addEventListener(ev, e => e.stopPropagation());   // 後ろの画面（起動ゲートなど）を押したことにしない
    badge.addEventListener('click', ask); document.body.appendChild(badge); connect();
  });
  addEventListener('pagehide', close);   // 次のページの接続とぶつからないように、先に切る
  addEventListener('pageshow', e => { if (e.persisted) connect(); });
})();
