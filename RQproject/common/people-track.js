// =====================================================================
//  カメラに映った人と、プレイヤー番号の対応づけ（people-track.js）  ※ ES module
//  setup/hub.html がカメラ1台につき1つ作る。
//
//  決め方：
//    ・直前にいた場所に近い人を、同じプレイヤーとして追いかける
//    ・床の位置（キャリブレーション済みの時）が分かれば、もう1台のカメラで見えている位置とも照らし合わせる
//    ・まだ決まっていない人は、映像の左から順に、番号の若いプレイヤーへ割り当てる（1人だけの時は、いちばん大きく映っている人）
//    ・取り違えたら swap(a, b) で入れ替える（hub の「⇄ 体を入れ替え」）
//
//  人（person）= { L2, LW, x, y, S, floor:{x,z}|null, … }   x・y は 0〜1、S は体の大きさ
// =====================================================================
export const KEEP_ONE = 400, KEEP_MANY = 1500;   // 見失ってからこの時間(ms)は、別の人に割り当てない

// ランドマーク → 人。肩も腰も見えなければ null
export function personOf(L2, LW, aspect) {
  const vis = i => L2[i].visibility ?? 1, sh = vis(11) > .4 && vis(12) > .4, hp = vis(23) > .4 && vis(24) > .4;
  if (!sh && !hp) return null;
  const mid = (a, b) => [(L2[a].x + L2[b].x) / 2, (L2[a].y + L2[b].y) / 2];
  const a = mid(11, 12), b = mid(23, 24), w = Math.abs(L2[11].x - L2[12].x) * aspect;   // 大きさは「映像の高さ」を1とした長さ
  const S = Math.max(.02, w * 1.4, sh && hp ? Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]) : 0);
  const c = sh && hp ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : sh ? a : b;
  return { L2, LW, x: c[0], y: c[1], S, floor: null };
}

export class PeopleTracker {
  constructor() { this.m = new Map(); this.last = null; this.gap = 0; }   // m: プレイヤー番号 → { person, t }　gap: 認識の間隔(ms)
  // 今映っている人。認識が遅いPCでも点滅しないよう、間隔に合わせて少し長めに残す
  get(id, now, ms = Math.max(KEEP_ONE, Math.min(3000, this.gap * 2.5))) { const e = this.m.get(id); return e && now - e.t < ms ? e.person : null; }
  clear() { this.m.clear(); }
  swap(a, b) { const A = this.m.get(a), B = this.m.get(b); this.m.delete(a); this.m.delete(b); if (B) this.m.set(a, B); if (A) this.m.set(b, A); }

  // people … 今の映像に映っている人たち　ids … 今いるプレイヤー番号（小さい順）　floorOf(id) … 最近の床の位置 | null
  update(people, ids, now, floorOf = () => null) {
    if (this.last !== null) this.gap += (Math.min(3000, now - this.last) - this.gap) * .3; this.last = now;
    for (const id of [...this.m.keys()]) if (!ids.includes(id)) this.m.delete(id);
    const keep = Math.max(ids.length === 1 ? KEEP_ONE : KEEP_MANY, this.gap * 2.5), live = id => { const e = this.m.get(id); return e && now - e.t < keep ? e.person : null; };
    const pairs = [], freeP = new Set(people), freeI = new Set(ids);
    for (const id of ids) {
      const e = live(id), f = floorOf(id);
      for (const p of people) {
        const image = e ? (Math.abs(p.x - e.x) + .3 * Math.abs(Math.log(p.S / e.S))) / .3 : null;
        const floor = f && p.floor ? Math.hypot(p.floor.x - f.x, p.floor.z - f.z) / .9 : null;
        const cost = image === null ? floor : floor === null ? image : image * .6 + Math.min(1.5, floor) * .4;
        if (cost !== null && cost < 1) pairs.push([cost, id, p]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const set = (id, p) => { this.m.set(id, { person: p, t: now }); freeP.delete(p); freeI.delete(id); };
    for (const [, id, p] of pairs) if (freeI.has(id) && freeP.has(p)) set(id, p);
    const wait = [...freeI].filter(id => !live(id));   // 見失ったばかりの番号は、もう少し待つ
    if (!wait.length || !freeP.size) return;
    const list = [...freeP].sort((a, b) => b.S - a.S).slice(0, wait.length).sort((a, b) => a.x - b.x);
    list.forEach((p, i) => {
      const id = wait[i], f = floorOf(id);
      if (ids.length > 1 && f && p.floor && Math.hypot(p.floor.x - f.x, p.floor.z - f.z) > 1.5) return;   // もう1台には、別の場所にいるのが見えている
      set(id, p);
    });
  }
}
