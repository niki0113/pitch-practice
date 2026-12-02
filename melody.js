// ボーカルだけの音源から、歌のメロディ（音符の列）を自動で作る
(function (global) {
  'use strict';
  const P = (typeof module !== 'undefined' && module.exports) ? require('./pitch.js') : global.Pitch;

  const TARGET_SR = 11025;   // 解析用に間引いたサンプリング周波数（歌声の基本周波数には十分）
  const WIN = 768;           // 解析窓（約 70 ms）
  const HOP_SEC = 0.02;      // 解析間隔
  const SWITCH = 0.8;        // 今の音からこれ以上（半音）離れた状態が続いたら、次の音とみなす
  const SWITCH_FRAMES = 3;   // その状態がこのフレーム数（60 ms）続いたら切り替える
  const GAP_FRAMES = 5;      // 無声がこのフレーム数（100 ms）続いたら音を切る（子音や推定の短い途切れはつなぐ）
  const MIN_NOTE = 0.09;     // これより短い音は捨てる [秒]
  const GLIDE_SPREAD = 1.2;  // 音の中で高さがこれ以上（半音）動き、
  const GLIDE_MAX = 0.3;     // 長さがこれより短ければ、音のつなぎとして捨てる [秒]
  const OUTLIER_SEMI = 7;    // 前後の音からこれより離れていて、
  const OUTLIER_MAX = 0.3;   // 長さがこれより短ければ、誤りとして捨てる [秒]
  const DIP_DB = 9;          // 音の途中でこれ以上音量が落ち込んだら、別の音として分ける [dB]

  const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

  /**
   * @param {Float32Array} mono  モノラルの波形
   * @param {number} sr          サンプリング周波数
   * @param {(p:number)=>void} [onProgress]  0..1 の進み具合
   * @returns {Promise<Array<{midi:number,start:number,end:number}>>} midi は A4=440Hz 基準の整数
   */
  async function extractMelody(mono, sr, onProgress) {
    // 1. 高い成分を落としてから間引く（かすれた声の息の成分を除くと、周期性が見えやすくなる）
    const f = Math.max(1, Math.round(sr / TARGET_SR)), sr2 = sr / f, n2 = Math.floor(mono.length / f);
    const lp = P.lowpass(mono, sr, P.VOICE.lowpassHz);
    const x = new Float32Array(n2);
    for (let i = 0; i < n2; i++) x[i] = lp[i * f];

    // 2. 各フレームの音量と基本周波数
    const hop = Math.round(sr2 * HOP_SEC), frames = Math.max(0, Math.floor((n2 - WIN) / hop) + 1);
    const db = new Float32Array(frames), sdb = new Float32Array(frames), raw = new Array(frames).fill(null);
    let peak = -Infinity;
    for (let i = 0; i < frames; i++) {
      db[i] = P.rmsDb(x.subarray(i * hop, i * hop + WIN));
      // 同じ高さの音が続くときの区切り（子音での音量の落ち込み）を見るための、短い窓の音量
      const c = i * hop + WIN / 2;
      sdb[i] = P.rmsDb(x.subarray(Math.max(0, c - 128), c + 128));
      if (db[i] > peak) peak = db[i];
    }
    const gate = Math.max(-55, peak - 35);
    for (let i = 0; i < frames; i++) {
      if (db[i] >= gate) {
        const r = P.detectPitchYIN(x.subarray(i * hop, i * hop + WIN), sr2,
          { minFreq: 70, maxFreq: 1200, threshold: P.VOICE.threshold, fallback: P.VOICE.fallback });
        if (r && r.clarity > P.VOICE.minClarity) raw[i] = 69 + 12 * Math.log2(r.freq / 440);
      }
      if (i % 250 === 0) { if (onProgress) onProgress(i / frames); await new Promise((r) => setTimeout(r, 0)); }
    }

    // 3. 中央値フィルタ（有声フレームどうしで、一瞬のオクターブ誤りを消す）
    const m = raw.map((v, i) => {
      if (v === null) return null;
      const w = [];
      for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < frames && raw[j] !== null) w.push(raw[j]);
      return median(w);
    });

    // 4. 音符に区切る（今の音からの離れ方にヒステリシスを持たせ、ビブラートで細切れにならないようにする）
    const tOf = (i) => (i * hop + WIN / 2) / sr2;
    const segs = [];
    let cur = null, away = [], gap = 0;
    const close = () => { if (cur) segs.push(cur); cur = null; away = []; };
    for (let i = 0; i < frames; i++) {
      const v = m[i];
      if (v === null) {
        if (cur && ++gap >= GAP_FRAMES) close();
        continue;
      }
      gap = 0;
      if (!cur) { cur = { i0: i, i1: i, vals: [v], ref: Math.round(v) }; continue; }
      if (Math.abs(v - cur.ref) >= SWITCH) {
        away.push({ i, v });
        if (away.length >= SWITCH_FRAMES) {
          const nv = away.map((a) => a.v);
          segs.push(cur);
          cur = { i0: away[0].i, i1: i, vals: nv, ref: Math.round(median(nv)) };
          away = [];
        }
        continue;
      }
      for (const a of away) { cur.vals.push(a.v); } // 一時的に離れただけなら今の音に含める
      away = [];
      cur.vals.push(v);
      cur.i1 = i;
      cur.ref = Math.round(median(cur.vals));
    }
    close();

    // 5. 音の高さを確定し、短すぎる音を捨て、同じ高さで隙間なく続く音をつなぐ
    // 音の高さが大きく動き続けている短い区間（語尾の落とし、しゃくり上げ）は、音符ではなく音のつなぎとして捨てる
    const spread = (v) => { const s = v.slice().sort((a, b) => a - b); return s[Math.floor(s.length * 0.9)] - s[Math.floor(s.length * 0.1)]; };
    let notes = segs.map((s) => ({ midi: Math.round(median(s.vals)), start: tOf(s.i0) - HOP_SEC / 2, end: tOf(s.i1) + HOP_SEC / 2, spread: spread(s.vals) }))
      .filter((n) => n.end - n.start >= MIN_NOTE && !(n.spread > GLIDE_SPREAD && n.end - n.start < GLIDE_MAX));
    // 前後の音（1 秒以内）がどちらも約 1 オクターブ離れている音は、オクターブを誤って推定したとみなして寄せる
    // （声が重なるサビなどで、周期の 2 倍を拾って 1 オクターブ下に出ることがある）
    const nearBy = (i) => [notes[i - 1], notes[i + 1]].filter((o) => o && Math.min(Math.abs(o.start - notes[i].end), Math.abs(notes[i].start - o.end)) < 1);
    notes.forEach((n, i) => {
      const nb = nearBy(i);
      if (!nb.length) return;
      const ds = nb.map((o) => o.midi - n.midi);
      if (ds.every((d) => d >= 10 && d <= 14)) n.midi += 12;
      else if (ds.every((d) => d <= -10 && d >= -14)) n.midi -= 12;
    });
    // 前後の音（1 秒以内）のどちらからも大きく離れた短い音は、推定の誤りとして捨てる
    notes = notes.filter((n, i) => {
      if (n.end - n.start >= OUTLIER_MAX) return true;
      const near = [notes[i - 1], notes[i + 1]].filter((o) => o && Math.min(Math.abs(o.start - n.end), Math.abs(n.start - o.end)) < 1);
      return !near.length || near.some((o) => Math.abs(o.midi - n.midi) <= OUTLIER_SEMI);
    }).map(({ midi, start, end }) => ({ midi, start, end }));
    const merged = [];
    for (const n of notes) {
      const p = merged[merged.length - 1];
      if (p && p.midi === n.midi && n.start - p.end < 0.07) p.end = n.end;
      else merged.push(n);
    }
    // 6. 一つの音の途中で音量が大きく落ち込んでいたら、そこで二つに分ける（同じ高さの音の連続）
    const minF = Math.ceil(MIN_NOTE / HOP_SEC);
    const fOf = (t) => Math.round((t * sr2 - WIN / 2) / hop);
    const out = [];
    const split = (n) => {
      const i0 = Math.max(0, fOf(n.start)), i1 = Math.min(frames - 1, fOf(n.end));
      let best = -1, depth = DIP_DB;
      for (let k = i0 + minF; k <= i1 - minF; k++) {
        if (sdb[k] > sdb[k - 1] || sdb[k] > sdb[k + 1]) continue;
        let a = -Infinity, b = -Infinity;
        for (let j = i0; j < k; j++) a = Math.max(a, sdb[j]);
        for (let j = k + 1; j <= i1; j++) b = Math.max(b, sdb[j]);
        const d = Math.min(a, b) - sdb[k];
        if (d > depth) { depth = d; best = k; }
      }
      if (best < 0) { out.push(n); return; }
      const t = tOf(best);
      split({ midi: n.midi, start: n.start, end: t - HOP_SEC });
      split({ midi: n.midi, start: t + HOP_SEC, end: n.end });
    };
    merged.forEach(split);
    if (onProgress) onProgress(1);
    return out;
  }

  /** AudioBuffer をモノラルの Float32Array にする */
  function toMono(buffer) {
    const n = buffer.length, out = new Float32Array(n);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] += d[i] / buffer.numberOfChannels;
    }
    return out;
  }

  // ---- 歌詞を音符に割り当てる ----
  const ATTACH = 'ゃゅょぁぃぅぇぉゎっャュョァィゥェォヮッ'; // 前の文字と同じ音符で歌う小さい文字
  /**
   * 歌詞を、音符に割り当てる単位に分ける。かなと漢字は一文字ずつ（拗音と促音は前の文字に付ける）、
   * 英単語はひとまとまり、空白と句読点は無視する。
   */
  function splitLyric(text) {
    const u = [];
    for (const tok of (text || '').match(/[A-Za-z0-9']+|\S/gu) || []) {
      if (/^[、。，．,.!！?？「」『』（）()・]$/.test(tok)) continue;
      if (u.length && ATTACH.includes(tok)) u[u.length - 1] += tok;
      else u.push(tok);
    }
    return u;
  }

  const api = { extractMelody, toMono, splitLyric };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Melody = api;
})(this);
