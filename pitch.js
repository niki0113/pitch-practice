// YIN 法による基本周波数推定
// de Cheveigné & Kawahara (2002) "YIN, a fundamental frequency estimator for speech and music"
(function (global) {
  'use strict';

  /**
   * @param {Float32Array} buf  時間領域の信号
   * @param {number} sampleRate サンプリング周波数 [Hz]
   * @param {object} [opt]
   * @param {number} [opt.minFreq=60]    検出する最低周波数 [Hz]
   * @param {number} [opt.maxFreq=1500]  検出する最高周波数 [Hz]
   * @param {number} [opt.threshold=0.12] 累積平均正規化差分関数のしきい値
   * @param {number} [opt.fallback=0] しきい値を下回る谷がないとき、最も深い谷がこの値より浅ければ採用する
   *   （息の混じった声やかすれた声は周期性が弱く、しきい値だけでは取りこぼすため）
   * @returns {{freq:number, clarity:number}|null}
   */
  function detectPitchYIN(buf, sampleRate, opt) {
    opt = opt || {};
    const minFreq = opt.minFreq || 60;
    const maxFreq = opt.maxFreq || 1500;
    const threshold = opt.threshold || 0.12;
    const fallback = opt.fallback || 0;

    const tauMin = Math.max(2, Math.floor(sampleRate / maxFreq));
    const tauMax = Math.min(Math.floor(sampleRate / minFreq), Math.floor(buf.length / 2));
    const W = buf.length - tauMax; // 積分窓の長さ
    if (W <= 0) return null;

    // 差分関数 d(tau)
    const d = new Float32Array(tauMax + 1);
    for (let tau = 1; tau <= tauMax; tau++) {
      let sum = 0;
      for (let i = 0; i < W; i++) {
        const diff = buf[i] - buf[i + tau];
        sum += diff * diff;
      }
      d[tau] = sum;
    }

    // 累積平均正規化差分関数 d'(tau)
    const cmnd = new Float32Array(tauMax + 1);
    cmnd[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
      running += d[tau];
      cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }

    // しきい値を下回る最初の谷を探す
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (cmnd[t] < threshold) {
        while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0 && fallback > 0) {
      // 一番深い谷をそのまま選ぶと、周期の 2 倍（1 オクターブ下）の谷を選びやすい。
      // 深さが一番深い谷に近い谷のうち、周期の短いもの（高い音）を選ぶ
      let best = 1;
      for (let t = tauMin; t <= tauMax; t++) if (cmnd[t] < best) best = cmnd[t];
      if (best <= fallback) {
        const lim = best + 0.1;
        for (let t = tauMin + 1; t < tauMax; t++) {
          if (cmnd[t] <= lim && cmnd[t] <= cmnd[t - 1] && cmnd[t] <= cmnd[t + 1]) { tau = t; break; }
        }
      }
    }
    if (tau < 0) return null;

    // 放物線補間で谷の位置を精密化
    let betterTau = tau;
    if (tau > 1 && tau < tauMax) {
      const s0 = cmnd[tau - 1], s1 = cmnd[tau], s2 = cmnd[tau + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (denom !== 0) betterTau = tau + (s2 - s0) / denom;
    }

    return { freq: sampleRate / betterTau, clarity: 1 - cmnd[tau] };
  }

  /** 二乗平均平方根を dBFS で返す */
  function rmsDb(buf) {
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    const rms = Math.sqrt(s / buf.length);
    return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  }

  /** 2 次の低域通過フィルタを 2 段重ねた 4 次バターワース特性で、信号の高い成分を落とす */
  function lowpass(sig, sr, fc) {
    let y = sig;
    for (const q of [0.5412, 1.3066]) {
      const w = 2 * Math.PI * fc / sr, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
      const b0 = (1 - c) / 2 / a0, b1 = (1 - c) / a0, a1 = -2 * c / a0, a2 = (1 - al) / a0;
      const out = new Float32Array(y.length);
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < y.length; i++) {
        const xi = y[i], v = b0 * xi + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = xi; y2 = y1; y1 = v; out[i] = v;
      }
      y = out;
    }
    return y;
  }

  // 歌声向けの推定設定（実際の歌声で、取りこぼしが少なく、隣の推定値とのつながりもよかった値）
  const VOICE = { threshold: 0.15, fallback: 0.4, minClarity: 0.55, lowpassHz: 1500 };

  const api = { detectPitchYIN, rmsDb, lowpass, VOICE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Pitch = api;
})(this);
