// =====================================================================
//  勝利のジングル（victory.js）
//  ボスを倒して VICTORY が出る時に鳴らす、3フレーズ・約3秒の短いファンファーレ（オリジナル）。
//    rqVictoryJingle();
//  ゲームの AudioContext（actx）と効果音の音量（vol）があればそれを使う。
// =====================================================================
(function(){
  const N = n => 440*Math.pow(2, (n - 69)/12);   // MIDIノート番号 → 周波数
  // [ノート, 開始(拍), 長さ(拍)]  テンポ 150（1拍 = 0.4秒）
  const LEAD = [
    [72, 0, .25], [76, .25, .25], [79, .5, .25], [84, .75, 1.0],                      // ① ド ミ ソ ドー（上がる）
    [81, 2, .3], [79, 2.33, .3], [77, 2.66, .3], [76, 3, .3], [74, 3.33, .6],         // ② ラ ソ ファ ミ レー（下りて溜める）
    [76, 4.25, .25], [79, 4.5, .25], [84, 4.75, 2.25],                               // ③ ミ ソ ドーーー（決める）
  ];
  const HARM = [[67, .75, 1.0], [72, 3.33, .6], [71, 3.33, .6], [76, 4.75, 2.25], [79, 4.75, 2.25]];
  const BASS = [[48, 0, 1.75], [41, 2, 1], [43, 3, 1.1], [48, 4.25, 2.75]];
  const BEAT = .4;

  window.rqVictoryJingle = function(){
    let a;
    try { a = (typeof actx !== 'undefined' && actx) || (window.__rqVicCtx = window.__rqVicCtx || new AudioContext()); if (a.state === 'suspended') a.resume(); } catch (e){ return; }
    const V = (typeof vol === 'number' ? vol : .8), t0 = a.currentTime + .05;
    const out = a.createGain(); out.gain.value = .9*V; out.connect(a.destination);
    const note = (n, b, d, type, peak, cut) => {
      const t = t0 + b*BEAT, dur = d*BEAT, o = a.createOscillator(), g = a.createGain();
      o.type = type; o.frequency.value = N(n);
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + .015);
      g.gain.setValueAtTime(peak*.8, t + Math.max(.02, dur - .08)); g.gain.exponentialRampToValueAtTime(.0001, t + dur + .12);
      if (cut){ const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; o.connect(f); f.connect(g); } else o.connect(g);
      g.connect(out); o.start(t); o.stop(t + dur + .15);
    };
    for (const [n, b, d] of LEAD){ note(n, b, d, 'square', .09, 3200); note(n + 12, b, d, 'triangle', .04); }
    for (const [n, b, d] of HARM) note(n, b, d, 'triangle', .07);
    for (const [n, b, d] of BASS) note(n, b, d, 'sawtooth', .07, 700);
    // 最後の和音にきらきら
    for (let i = 0; i < 6; i++) note(96 + [0, 4, 7, 12, 7, 4][i], 4.75 + i*.12, .3, 'sine', .03);
  };
})();
