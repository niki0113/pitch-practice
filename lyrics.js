// 歌詞の全文を読みがなに直し、行ごとに音符の並びへ割り当てる
(function (global) {
  'use strict';

  // ---- 読みがな ----
  let tokenizerP = null;
  /** kuromoji（形態素解析）を必要になったときだけ読み込む。辞書は初回に約 18 MB */
  function loadTokenizer(base) {
    if (tokenizerP) return tokenizerP;
    base = base || 'vendor/kuromoji/';
    tokenizerP = new Promise((resolve, reject) => {
      const go = () => global.kuromoji.builder({ dicPath: base + 'dict/' })
        .build((err, tk) => (err ? reject(err) : resolve(tk)));
      if (global.kuromoji) { go(); return; }
      const sc = document.createElement('script');
      sc.src = base + 'kuromoji.js';
      sc.onload = go;
      sc.onerror = () => reject(new Error('読みがなの辞書を読み込めませんでした'));
      document.head.appendChild(sc);
    });
    tokenizerP.catch(() => { tokenizerP = null; });
    return tokenizerP;
  }

  const kata2hira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  const ATTACH = 'ゃゅょぁぃぅぇぉゎっ';         // 前の文字と同じ音符で歌う小さい文字
  const KANA = /^[ぁ-ゖァ-ーー]+$/;

  /** 英単語の音節数の目安（母音のまとまりの数） */
  function englishSyllables(w) {
    const g = w.toLowerCase().replace(/e$/, '').match(/[aeiouy]+/g);
    return Math.max(1, g ? g.length : 1);
  }

  /**
   * 一行の歌詞を、音符に割り当てる単位（ひらがな一拍、拗音と促音は前に付ける）の列にする
   * @returns {string[]}
   */
  function lineToUnits(line, tk) {
    const units = [];
    const pushKana = (kana) => {
      for (const ch of kata2hira(kana)) {
        if (units.length && ATTACH.includes(ch)) units[units.length - 1] += ch;
        else units.push(ch);
      }
    };
    const tokens = tk ? tk.tokenize(line) : [{ surface_form: line }];
    for (const t of tokens) {
      const sf = t.surface_form;
      if (/^[\s、。，．,.!！?？「」『』（）()・…〜~"'“”‘’\-–—/]+$/.test(sf)) continue;
      if (KANA.test(sf)) { pushKana(sf); continue; }
      if (/^[A-Za-z']+$/.test(sf)) {       // 英単語は音節の数だけ、同じ単語を分けて割り当てる
        const n = englishSyllables(sf);
        for (let i = 0; i < n; i++) units.push(i === 0 ? sf : '');
        continue;
      }
      if (t.reading && t.reading !== '*') { pushKana(t.reading); continue; }
      for (const ch of sf) if (!/\s/.test(ch)) units.push(ch); // 読めない文字は一文字一音
    }
    return units;
  }

  // ---- 行と音符の対応づけ ----
  /**
   * 歌詞の各行を、音符の連続した区間に割り当てる（動的計画法）。
   * 行の拍数と区間の音符数の差、区間の境目に休符がないこと、区間の中に長い休符があることを損失として、
   * 合計が最小になる割り当てを選ぶ。どの行にも割り当てない音符（前奏の雑音やコーラス）も許す。
   * @param {Array<{start:number,end:number}>} notes
   * @param {string[][]} lines 各行の単位列
   * @returns {Array<{i0:number,i1:number}>} 各行に割り当てた音符の範囲（i1 は含む）
   */
  function alignLines(notes, lines) {
    const N = notes.length, K = lines.length;
    const gapBefore = notes.map((n, i) => (i === 0 ? 9 : n.start - notes[i - 1].end));
    const edge = (i) => (i <= 0 || i >= N ? 0 : Math.max(0, 1 - gapBefore[i] / 0.35)); // 休符のないところで区切るほど損
    const SKIP = 0.6, EDGE = 2.5, INNER = 3;
    const INF = 1e18;
    // cost[k][i]: k 行目までを、音符 i 個目までに割り当てた最小損失
    const cost = Array.from({ length: K + 1 }, () => new Float64Array(N + 1).fill(INF));
    const from = Array.from({ length: K + 1 }, () => new Int32Array(N + 1).fill(-1));
    const kind = Array.from({ length: K + 1 }, () => new Int8Array(N + 1));
    cost[0][0] = 0;
    // 長い休符の累積（区間の中の長い休符を数えるため）
    const bigGapCum = new Float64Array(N + 1);
    for (let i = 1; i < N; i++) bigGapCum[i + 1] = bigGapCum[i] + (gapBefore[i] > 0.6 ? 1 : 0);
    for (let k = 0; k <= K; k++) {
      for (let i = 0; i <= N; i++) {
        const c = cost[k][i];
        if (c >= INF) continue;
        if (i < N && c + SKIP < cost[k][i + 1]) { cost[k][i + 1] = c + SKIP; from[k][i + 1] = i; kind[k][i + 1] = 0; }
        if (k === K) continue;
        const m = Math.max(1, lines[k].length);
        const maxLen = Math.min(N - i, Math.ceil(m * 2.5) + 6);
        for (let len = 1; len <= maxLen; len++) {
          const j = i + len;
          const inner = bigGapCum[j] - bigGapCum[i + 1 > j ? j : i + 1];
          const d = Math.abs(m - len) / Math.sqrt(m);
          const v = c + d * 1.5 + (edge(i) + edge(j)) * EDGE + inner * INNER;
          if (v < cost[k + 1][j]) { cost[k + 1][j] = v; from[k + 1][j] = i; kind[k + 1][j] = 1; }
        }
      }
    }
    // 末尾の音符は余ってもよいので、最後の行まで割り当てた中で最小のところから戻る
    let bestI = 0, best = INF;
    for (let i = 0; i <= N; i++) { const v = cost[K][i] + (N - i) * SKIP; if (v < best) { best = v; bestI = i; } }
    const out = new Array(K);
    let k = K, i = bestI;
    while (k > 0 || i > 0) {
      const f = from[k][i];
      if (f < 0) break;
      if (kind[k][i] === 1) { out[k - 1] = { i0: f, i1: i - 1 }; k--; }
      i = f;
    }
    return out;
  }

  /** 区間の音符に単位を配る。数が合わないときは、比率に応じて余りをまとめたり、空きの音符を作ったりする */
  function distribute(units, count) {
    const out = new Array(count).fill('');
    const m = units.length;
    if (!m) return out;
    if (m >= count) {
      for (let j = 0; j < count; j++) out[j] = units.slice(Math.floor(j * m / count), Math.floor((j + 1) * m / count)).join('');
    } else {
      for (let k = 0; k < m; k++) out[Math.floor(k * count / m)] = units[k];
    }
    return out;
  }

  /**
   * 歌詞の全文を音符に割り当てる
   * @returns {{lyrics:string[], brk:boolean[], lines:number, matched:number}} 音符ごとの歌詞と、行の始まりの印
   */
  function assignLyrics(notes, text, tk) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length);
    const units = lines.map((l) => lineToUnits(l, tk)).filter((u) => u.length);
    const lyr = new Array(notes.length).fill(''), brk = new Array(notes.length).fill(false);
    const al = alignLines(notes, units);
    let matched = 0;
    al.forEach((r, k) => {
      if (!r) return;
      matched++;
      const d = distribute(units[k], r.i1 - r.i0 + 1);
      for (let j = r.i0; j <= r.i1; j++) lyr[j] = d[j - r.i0];
      brk[r.i0] = true;
    });
    return { lyrics: lyr, brk, lines: units.length, matched };
  }

  const api = { loadTokenizer, lineToUnits, alignLines, distribute, assignLyrics, kata2hira };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Lyrics = api;
})(this);
