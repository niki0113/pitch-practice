// ボーカルだけの音源から、元の歌声の音程の線（一定間隔ごとの音の高さ）を作る
(function (global) {
  'use strict';
  const P = (typeof module !== 'undefined' && module.exports) ? require('./pitch.js') : global.Pitch;

  const TARGET_SR = 11025;   // 解析用に間引いたサンプリング周波数（歌声の基本周波数には十分）
  const WIN = 768;           // 解析窓（約 70 ms）
  const HOP_SEC = 0.02;      // 線の点の間隔 [秒]
  const OCT_CTX_SEC = 1.0;   // オクターブの誤りを判定するときに見る前後の範囲 [秒]
  const JUMP = 1.5;          // 隣の点とこれ以上（半音）跳んだら、別の区間とみなす
  const MIN_RUN = 3;         // これより短く途切れずに続く有声区間は雑音として捨てる（60 ms）

  const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

  /**
   * @param {Float32Array} mono  モノラルの波形
   * @param {number} sr          サンプリング周波数
   * @param {(p:number)=>void} [onProgress]  0..1 の進み具合
   * @returns {Promise<{t0:number, hop:number, data:Float32Array}>}
   *   i 番目の点の時刻は t0 + i * hop 秒。data は A4=440Hz 基準の音の高さ（半音単位の実数）で、声がなければ NaN
   */
  async function extractContour(mono, sr, onProgress) {
    // 1. 高い成分を落としてから間引く（かすれた声の息の成分を除くと、周期性が見えやすくなる）
    const f = Math.max(1, Math.round(sr / TARGET_SR)), sr2 = sr / f, n2 = Math.floor(mono.length / f);
    const lp = P.lowpass(mono, sr, P.VOICE.lowpassHz);
    const x = new Float32Array(n2);
    for (let i = 0; i < n2; i++) x[i] = lp[i * f];

    // 2. 各フレームの音量と音の高さ
    const hop = Math.round(sr2 * HOP_SEC), frames = Math.max(0, Math.floor((n2 - WIN) / hop) + 1);
    const db = new Float32Array(frames), raw = new Float32Array(frames).fill(NaN);
    let peak = -Infinity;
    for (let i = 0; i < frames; i++) {
      db[i] = P.rmsDb(x.subarray(i * hop, i * hop + WIN));
      if (db[i] > peak) peak = db[i];
    }
    const gate = Math.max(-55, peak - 35);
    for (let i = 0; i < frames; i++) {
      if (db[i] >= gate) {
        const r = P.detectPitchYIN(x.subarray(i * hop, i * hop + WIN), sr2,
          { minFreq: 70, maxFreq: 1200, threshold: P.VOICE.threshold, fallback: P.VOICE.fallback });
        if (r && r.clarity > P.VOICE.minClarity) raw[i] = 69 + 12 * Math.log2(r.freq / 440);
      }
      if (i % 250 === 0) { if (onProgress) onProgress(i / frames); await new Promise((res) => setTimeout(res, 0)); }
    }

    // 3. 中央値フィルタ（隣り合う 5 点）で、一瞬の推定誤りを消す
    const out = new Float32Array(frames).fill(NaN);
    for (let i = 0; i < frames; i++) {
      if (isNaN(raw[i])) continue;
      const w = [];
      for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < frames && !isNaN(raw[j])) w.push(raw[j]);
      out[i] = median(w);
    }

    // 4. オクターブの誤りを、なめらかに続く区間ごとに直す。
    //    声が重なるサビなどでは、周期の 2 倍や半分を拾い、0.2〜0.5 秒ほど丸ごと 1 オクターブずれることがある。
    //    区間の中央値を、前後 1 秒にある他の区間の音（長さで重み付け）の中央値と比べ、約 1 オクターブ離れていれば寄せ、
    //    なお大きく離れた短い区間は誤りとして捨てる
    const runs = [];
    for (let i = 0; i < frames;) {
      if (isNaN(out[i])) { i++; continue; }
      let j = i + 1;
      while (j < frames && !isNaN(out[j]) && Math.abs(out[j] - out[j - 1]) < JUMP) j++;
      runs.push({ i0: i, i1: j - 1, m: median(Array.from(out.subarray(i, j))) });
      i = j;
    }
    // まず、曲全体の中心の高さから 10 半音より離れた区間は、1 オクターブ寄せたほうが近ければ寄せる
    const allVals = [];
    for (const R of runs) for (let k = R.i0; k <= R.i1; k++) allVals.push(R.m);
    const G = allVals.length ? median(allVals) : 60;
    for (const R of runs) {
      const d = R.m - G;
      if (Math.abs(d) > 10 && Math.abs(d - 12 * Math.sign(d)) < Math.abs(d)) {
        const sh = -12 * Math.sign(d);
        R.m += sh;
        for (let k = R.i0; k <= R.i1; k++) out[k] += sh;
      }
    }
    const ctxF = Math.round(OCT_CTX_SEC / HOP_SEC);
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 0; r < runs.length; r++) {
        const R = runs[r], c = (R.i0 + R.i1) / 2, vals = [];
        for (let q = r - 1; q >= 0 && runs[q].i1 >= c - ctxF; q--) for (let k = runs[q].i0; k <= runs[q].i1; k++) vals.push(runs[q].m);
        for (let q = r + 1; q < runs.length && runs[q].i0 <= c + ctxF; q++) for (let k = runs[q].i0; k <= runs[q].i1; k++) vals.push(runs[q].m);
        if (!vals.length) continue;
        const d = R.m - median(vals);
        const long = (R.i1 - R.i0 + 1) * HOP_SEC >= 1.0;   // 長く安定して続く区間は正しいとみなして動かさない
        const sh = !long && Math.abs(Math.abs(d) - 12) < 2.5 ? -12 * Math.sign(d) : 0;
        if (sh) { R.m += sh; for (let k = R.i0; k <= R.i1; k++) out[k] += sh; }
        else if (pass === 1 && Math.abs(d) > 9 && (R.i1 - R.i0 + 1) * HOP_SEC < 0.3) {
          for (let k = R.i0; k <= R.i1; k++) out[k] = NaN;
          R.m = NaN;
        }
      }
      for (let r = runs.length - 1; r >= 0; r--) if (isNaN(runs[r].m)) runs.splice(r, 1);
    }

    // 5. ごく短い有声区間（息や子音の雑音）を捨てる
    for (let i = 0; i < frames;) {
      if (isNaN(out[i])) { i++; continue; }
      let j = i;
      while (j < frames && !isNaN(out[j])) j++;
      if (j - i < MIN_RUN) for (let k = i; k < j; k++) out[k] = NaN;
      i = j;
    }
    if (onProgress) onProgress(1);
    return { t0: WIN / 2 / sr2, hop: hop / sr2, data: out };
  }

  /**
   * 音程の線を、声のあるまとまり（フレーズ）に区切る。gap 秒より長い無声で区切り、
   * maxLen 秒より長いまとまりは、中で一番長い無声のところで分ける。minLen 秒未満のまとまりは捨てる
   */
  function phrasesOf(c, gap = 0.3, maxLen = 7, minLen = 0.3) {
    const voiced = (i) => i >= 0 && i < c.data.length && !isNaN(c.data[i]);
    const gapF = Math.round(gap / c.hop);
    const segs = [];
    let s = -1, last = -1;
    for (let i = 0; i <= c.data.length; i++) {
      if (voiced(i)) { if (s < 0) s = i; last = i; continue; }
      if (s >= 0 && (i === c.data.length || i - last > gapF)) { segs.push([s, last]); s = -1; }
    }
    const out = [];
    const split = (a, b) => {
      if ((b - a + 1) * c.hop > maxLen) {
        // 一番長い無声の切れ目を探す
        let best = -1, bestLen = 0;
        for (let i = a; i <= b;) {
          if (voiced(i)) { i++; continue; }
          let j = i;
          while (j <= b && !voiced(j)) j++;
          if (j - i > bestLen) { bestLen = j - i; best = i; }
          i = j;
        }
        if (best > a && bestLen >= 2) {
          let e = best - 1, n = best + bestLen;
          split(a, e); split(n, b);
          return;
        }
      }
      const start = c.t0 + a * c.hop, end = c.t0 + (b + 1) * c.hop;
      if (end - start >= minLen) out.push({ start, end });
    };
    for (const [a, b] of segs) split(a, b);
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

  const api = { extractContour, phrasesOf, toMono };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Melody = api;
})(this);
