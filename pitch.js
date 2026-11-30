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
   * @returns {{freq:number, clarity:number}|null}
   */
  function detectPitchYIN(buf, sampleRate, opt) {
    opt = opt || {};
    const minFreq = opt.minFreq || 60;
    const maxFreq = opt.maxFreq || 1500;
    const threshold = opt.threshold || 0.12;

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

  const api = { detectPitchYIN, rmsDb };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Pitch = api;
})(this);
