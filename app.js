(function () {
  'use strict';

  const NOTE_EN = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const NOTE_JA = ['ド', 'ド♯', 'レ', 'レ♯', 'ミ', 'ファ', 'ファ♯', 'ソ', 'ソ♯', 'ラ', 'ラ♯', 'シ'];
  const BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
  const KEY_W = 72;            // 左端の鍵盤の幅 [CSS px]
  const IN_TUNE = 10;          // この範囲なら「合っている」[cent]
  const CLOSE = 25;            // この範囲なら「惜しい」[cent]

  const $ = (id) => document.getElementById(id);
  const ui = {
    start: $('startBtn'), note: $('noteName'), sub: $('noteSub'), needle: $('needle'), cents: $('centsText'),
    canvas: $('graph'), hint: $('hint'), naming: $('naming'), a4: $('a4'), gate: $('gate'), gateVal: $('gateVal'),
    span: $('span'), window: $('window'), windowVal: $('windowVal'), follow: $('follow'),
    levelFill: $('levelFill'), levelGate: $('levelGate'),
  };
  const g = ui.canvas.getContext('2d');

  // ---- 設定（localStorage に保存。使えない環境では既定値のまま） ----
  const settings = { naming: 'ja', a4: 440, gate: -50, span: 20, window: 8, follow: true, pType: 'long', rangeLo: 57, rangeHi: 69, hold: 2, refAll: false, pReg: 'custom', pFocus: 'all', ranges: {}, refVol: 1, mode: 'free' };
  try { Object.assign(settings, JSON.parse(localStorage.getItem('pitch-practice') || '{}')); } catch (e) { /* 無視 */ }
  function save() { try { localStorage.setItem('pitch-practice', JSON.stringify(settings)); } catch (e) { /* 無視 */ } }
  ui.naming.value = settings.naming; ui.a4.value = settings.a4; ui.gate.value = settings.gate;
  ui.span.value = settings.span; ui.window.value = settings.window; ui.follow.checked = settings.follow;
  function syncLabels() {
    ui.gateVal.textContent = settings.gate + ' dB';
    ui.windowVal.textContent = settings.window + ' 秒';
    ui.levelGate.style.left = ((settings.gate + 80) / 80 * 100) + '%';
  }
  syncLabels();
  ui.naming.onchange = () => { settings.naming = ui.naming.value; save(); };
  ui.a4.onchange = () => {
    const v = Number(ui.a4.value);
    if (v >= 400 && v <= 480) settings.a4 = v; else ui.a4.value = settings.a4;
    save();
  };
  ui.gate.oninput = () => { settings.gate = Number(ui.gate.value); syncLabels(); save(); };
  ui.span.oninput = () => { settings.span = Number(ui.span.value); save(); };
  ui.window.oninput = () => { settings.window = Number(ui.window.value); syncLabels(); save(); };
  ui.follow.onchange = () => { settings.follow = ui.follow.checked; save(); };
  const refVolEl = $('refVol');
  const syncRefVol = () => { $('refVolVal').textContent = Math.round(settings.refVol * 100) + '%'; };
  refVolEl.value = settings.refVol; syncRefVol();
  refVolEl.oninput = () => {
    settings.refVol = Number(refVolEl.value); save(); syncRefVol();
    if (toneMaster) toneMaster.gain.value = settings.refVol;
  };

  // ---- 音名の換算 ----
  const freqToMidi = (f) => 69 + 12 * Math.log2(f / settings.a4);
  const midiToFreq = (m) => settings.a4 * Math.pow(2, (m - 69) / 12);
  const pc = (m) => ((m % 12) + 12) % 12;
  const octave = (m) => Math.floor(m / 12) - 1;
  // カラオケ／ボイトレ表記：A から G# までを一つの区切りとし、hiA = A4 (440 Hz)、mid2C = C4（中央のド）
  const KARAOKE_PREFIX = ['lowlowlow', 'lowlow', 'low', 'mid1', 'mid2', 'hi', 'hihi', 'hihihi'];
  const NOTE_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  function karaoke(m) {
    const i = Math.max(0, Math.min(KARAOKE_PREFIX.length - 1, Math.floor((m - 9) / 12)));
    return KARAOKE_PREFIX[i] + NOTE_SHARP[pc(m)];
  }
  function names(m) {
    const ja = NOTE_JA[pc(m)], en = NOTE_EN[pc(m)] + octave(m);
    if (settings.naming === 'karaoke') return [karaoke(m), en + '（' + ja + '）'];
    return settings.naming === 'ja' ? [ja, en] : [en, ja];
  }
  function keyLabel(m) {
    if (settings.naming === 'karaoke') return karaoke(m);
    return (settings.naming === 'ja' ? NOTE_JA[pc(m)] : NOTE_EN[pc(m)]) + octave(m);
  }
  function centsColor(c) {
    const a = Math.abs(c);
    return a <= IN_TUNE ? '#3ddc97' : a <= CLOSE ? '#f5c451' : '#ff6b6b';
  }

  // ---- 音声入力 ----
  let inputNode = null, audio = null, analyser = null, buf = null, stream = null, demoOsc = null, running = false;

  async function start() {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    ensureTone(); // ボタン操作の中で音の出口を作っておく（iPhone では操作外で作った音が鳴らないことがある）
    await audio.resume();
    analyser = audio.createAnalyser();
    analyser.fftSize = audio.sampleRate > 50000 ? 4096 : 2048;
    buf = new Float32Array(analyser.fftSize);
    // 息の成分など高い音を落として、かすれた声でも音程を取りやすくする（4 次バターワース。Web Audio の Q は dB で指定）
    inputNode = audio.createBiquadFilter();
    const lp2 = audio.createBiquadFilter();
    for (const [f, qLin] of [[inputNode, 0.5412], [lp2, 1.3066]]) {
      f.type = 'lowpass'; f.frequency.value = Pitch.VOICE.lowpassHz; f.Q.value = 20 * Math.log10(qLin);
    }
    inputNode.connect(lp2).connect(analyser);

    if (new URLSearchParams(location.search).has('demo')) {
      // ?demo：マイクの代わりにビブラート付きの合成音で動作確認する
      demoOsc = audio.createOscillator();
      demoOsc.type = 'sawtooth';
      const lfo = audio.createOscillator(), depth = audio.createGain();
      lfo.frequency.value = 5.5; depth.gain.value = 4;
      lfo.connect(depth).connect(demoOsc.frequency); lfo.start();
      const t = audio.currentTime;
      [220, 247, 262, 294, 330, 294, 262, 247].forEach((f, i) => demoOsc.frequency.setValueAtTime(f * (1 + (i % 3 - 1) * 0.008), t + i * 0.9));
      const amp = audio.createGain(); amp.gain.value = 0.2;
      demoOsc.connect(amp).connect(inputNode);
      demoOsc.start();
    } else {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        alert('このブラウザではマイクを使えません。HTTPS で開いているか確認してください。');
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      audio.createMediaStreamSource(stream).connect(inputNode);
    }
    running = true;
    lastT = null;
    ui.start.textContent = '停止';
    ui.start.classList.add('stop');
    ui.hint.style.display = 'none';
  }

  function stop() {
    running = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (demoOsc) demoOsc.stop();
    stream = null; demoOsc = null;
    recent.length = 0; current = null;
    if (practice) endPractice(false);
    ui.start.textContent = 'マイクを開始';
    ui.start.classList.remove('stop');
    showNone();
    if (stats.all.t > 0) document.getElementById('stats').open = true;
  }

  ui.start.onclick = async () => {
    try { running ? stop() : await start(); }
    catch (e) {
      console.error(e);
      alert('マイクを開始できませんでした：' + (e.name === 'NotAllowedError' ? 'マイクの使用が許可されていません。' : e.message));
    }
  };

  // ---- 基準音（鍵盤タップ） ----
  let refTone = null; // { midi, until }
  // 基準音は、鳴らし続けている発振器の音量を上げ下げして出す。
  // 毎回新しい発振器を作る方式だと、iPhone の Safari ではボタン操作の外（自動で次の音へ進んだとき）に鳴らないことがある。
  let toneOsc = null, toneGain = null, toneMaster = null;
  function ensureTone() {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (toneOsc) return;
    toneOsc = audio.createOscillator();
    toneOsc.type = 'triangle';
    toneGain = audio.createGain();
    toneGain.gain.value = 0;
    toneMaster = audio.createGain();
    toneMaster.gain.value = settings.refVol;
    toneOsc.connect(toneGain).connect(toneMaster).connect(audio.destination);
    toneOsc.start();
  }
  function playRef(midi) {
    ensureTone();
    if (audio.state !== 'running') audio.resume();
    const t = audio.currentTime, dur = 1.2, gn = toneGain.gain;
    toneOsc.frequency.setValueAtTime(midiToFreq(midi), t);
    gn.cancelScheduledValues(t);
    gn.setValueAtTime(0, t);
    gn.linearRampToValueAtTime(0.3, t + 0.02);
    gn.setValueAtTime(0.3, t + dur - 0.25);
    gn.linearRampToValueAtTime(0, t + dur);
    refTone = { midi, until: performance.now() + dur * 1000 };
  }
  // 画面に触れるたびに、止まっていた音声処理を再開する
  document.addEventListener('pointerdown', () => { if (audio && audio.state !== 'running') audio.resume(); }, true);
  ui.canvas.addEventListener('pointerdown', (ev) => {
    const r = ui.canvas.getBoundingClientRect();
    if (ev.clientX - r.left > KEY_W) return;
    playRef(Math.round(yToMidi(ev.clientY - r.top)));
  });

  // ---- 推定値の平滑化と履歴 ----
  const recent = [];             // 直近の推定値（中央値フィルタ用）
  const history = [];            // { t, midi|null }
  let current = null;            // 表示中の音高（midi の実数）
  let shown = null;              // 数値表示用にさらに平滑化した音高（ビブラートで針が暴れないように）
  let lastVoiced = 0;
  let viewCenter = 57;           // 縦軸の中心（A3）

  function median(a) { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }

  function analyse(now) {
    analyser.getFloatTimeDomainData(buf);
    const db = Pitch.rmsDb(buf);
    ui.levelFill.style.width = Math.max(0, Math.min(100, (db + 80) / 80 * 100)) + '%';

    if (practice && practice.phase === 'listen') {
      // 基準音をマイクが拾わないよう、鳴っているあいだは解析しない
      recent.length = 0; current = null; lastT = now;
      history.push({ t: now, midi: null });
      return;
    }

    let midi = null;
    if (db > settings.gate) {
      const r = Pitch.detectPitchYIN(buf, audio.sampleRate,
        { minFreq: 60, maxFreq: 1500, threshold: Pitch.VOICE.threshold, fallback: Pitch.VOICE.fallback });
      if (r && r.clarity > Pitch.VOICE.minClarity) midi = freqToMidi(r.freq);
    }

    if (midi !== null) {
      // 直前の値から大きく跳んだら履歴を捨てて新しい音として扱う
      if (recent.length && Math.abs(midi - recent[recent.length - 1]) > 1.5) recent.length = 0;
      if (recent.length === 0) { segStart = now; maBuf.length = 0; } // 新しい音の出だし
      recent.push(midi);
      if (recent.length > 5) recent.shift();
      current = median(recent);
      lastVoiced = now;
    } else if (now - lastVoiced > 120) {
      recent.length = 0;
      current = null;
    }
    history.push({ t: now, midi: midi === null ? null : current });
    accumulate(now, midi === null ? null : current);
    practiceStep(now);
    measureStep(now);
    songScoreStep(now);
  }

  // ---- 傾向の集計 ----
  // 出だし（音が始まってから ONSET_MS まで）はそのままの値で、
  // 伸ばしている部分はビブラートを均すため直近 200 ms の平均で、最寄りの半音からのずれを測る。
  const ONSET_MS = 300;
  let segStart = 0, lastT = null, statsDirty = true;
  const maBuf = [];
  const newAcc = () => ({ t: 0, sum: 0, in10: 0, in25: 0 });
  let stats = { all: newAcc(), onset: newAcc(), sustain: newAcc(), notes: {} };
  function add(a, c, dt) {
    a.t += dt; a.sum += c * dt;
    if (Math.abs(c) <= IN_TUNE) a.in10 += dt;
    if (Math.abs(c) <= CLOSE) a.in25 += dt;
  }
  function accumulate(now, m) {
    const dt = lastT === null ? 0 : Math.min(50, now - lastT);
    lastT = now;
    if (m === null || dt === 0) return;
    maBuf.push({ t: now, m });
    while (maBuf.length && maBuf[0].t < now - 200) maBuf.shift();
    const onset = now - segStart < ONSET_MS;
    const v = onset ? m : maBuf.reduce((a, p) => a + p.m, 0) / maBuf.length;
    const n = Math.round(v), c = (v - n) * 100;
    add(stats.all, c, dt);
    add(onset ? stats.onset : stats.sustain, c, dt);
    add(stats.notes[n] || (stats.notes[n] = newAcc()), c, dt);
    statsDirty = true;
  }

  const pct = (a, k) => a.t > 0 ? Math.round(a[k] / a.t * 100) + '%' : '–';
  function meanParts(a) {
    const m = Math.round(a.sum / a.t);
    return [(m > 0 ? '+' : '') + m + ' セント', m > 5 ? 'やや高め' : m < -5 ? 'やや低め' : 'ほぼ中央'];
  }
  function meanText(a) {
    if (a.t <= 0) return '–';
    const [v, t] = meanParts(a);
    return v + '（' + t + '）';
  }
  function renderStats() {
    if (!statsDirty) return;
    statsDirty = false;
    const a = stats.all;
    $('statsTime').textContent = a.t > 0 ? '（声を出していた時間 ' + (a.t / 1000).toFixed(1) + ' 秒）' : '';
    $('sIn10').textContent = pct(a, 'in10');
    $('sIn25').textContent = pct(a, 'in25');
    if (a.t > 0) { const [v, t] = meanParts(a); $('sMean').innerHTML = v.replace(' セント', '<span class="u">セント</span>') + '<div class="tend">' + t + '</div>'; }
    else $('sMean').textContent = '–';
    $('sOnset').textContent = stats.onset.t > 0 ? '±25 セント以内 ' + pct(stats.onset, 'in25') + '\n平均 ' + meanParts(stats.onset)[0] : '–';
    $('sSustain').textContent = stats.sustain.t > 0 ? '±25 セント以内 ' + pct(stats.sustain, 'in25') + '\n平均 ' + meanParts(stats.sustain)[0] : '–';

    const rows = Object.keys(stats.notes).map(Number).filter((n) => stats.notes[n].t >= 500).sort((x, y) => y - x);
    const box = $('sNotes');
    box.innerHTML = '';
    if (!rows.length) { box.innerHTML = '<div class="empty">0.5 秒以上出した音がまだありません</div>'; return; }
    for (const n of rows) {
      const acc = stats.notes[n];
      const mean = Math.max(-50, Math.min(50, acc.sum / acc.t));
      const row = document.createElement('div');
      row.className = 'nrow';
      const bar = mean >= 0
        ? 'left:50%;width:' + (mean / 100 * 100) + '%'
        : 'left:' + (50 + mean / 100 * 100) + '%;width:' + (-mean / 100 * 100) + '%';
      row.innerHTML = '<span class="nlabel">' + keyLabel(n) + '</span>' +
        '<span class="ntrack"><span class="ncenter"></span><span class="nbar" style="' + bar + ';background:' + centsColor(mean) + '"></span></span>' +
        '<span class="nval">' + (mean > 0 ? '+' : '') + Math.round(mean) + '</span>' +
        '<span class="npct">' + pct(acc, 'in25') + '</span>';
      box.appendChild(row);
    }
  }
  $('statsReset').onclick = () => {
    stats = { all: newAcc(), onset: newAcc(), sustain: newAcc(), notes: {} };
    statsDirty = true; renderStats();
  };
  ui.naming.addEventListener('change', () => { statsDirty = true; });

  // ---- 表示 ----
  function showNone() {
    ui.note.textContent = '–';
    ui.note.style.color = '';
    ui.sub.innerHTML = '&nbsp;';
    ui.cents.innerHTML = '&nbsp;';
    ui.needle.style.opacity = 0;
  }

  function showReadout() {
    if (current === null) { shown = null; showNone(); return; }
    shown = shown === null || Math.abs(current - shown) > 0.7 ? current : shown + (current - shown) * 0.2;
    const n = Math.round(shown);
    const tg = practiceTarget() ?? songGuideNow(shown);
    const c = (shown - (tg === null ? n : tg)) * 100;
    const [main, alt] = names(n);
    const col = centsColor(c);
    ui.note.textContent = main;
    ui.note.classList.toggle('long', main.length > 4);
    ui.note.style.color = col;
    ui.sub.textContent = alt + '　' + midiToFreq(shown).toFixed(1) + ' Hz';
    ui.needle.style.opacity = 1;
    ui.needle.style.left = (50 + Math.max(-50, Math.min(50, c))) + '%';
    ui.needle.style.background = col;
    const r = Math.round(c);
    if (Math.abs(r) > 50) {
      const semi = Math.round(Math.abs(c) / 100);
      ui.cents.textContent = '目標より約 ' + semi + ' 半音' + (r > 0 ? '高い' : '低い');
      ui.cents.style.color = col;
      return;
    }
    ui.cents.textContent = Math.abs(r) <= IN_TUNE ? (r === 0 ? '±0' : (r > 0 ? '+' : '') + r) + ' セント　ぴったり'
      : (r > 0 ? '+' + r + ' セント　少し高い' : r + ' セント　少し低い');
    ui.cents.style.color = col;
  }

  let W = 0, H = 0, dpr = 1;
  function resize() {
    dpr = window.devicePixelRatio || 1;
    const r = ui.canvas.getBoundingClientRect();
    W = r.width; H = r.height;
    ui.canvas.width = Math.round(W * dpr);
    ui.canvas.height = Math.round(H * dpr);
  }
  window.addEventListener('resize', resize);
  if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(document.querySelector('.graph-wrap'));
  resize();

  const pxPerSemi = () => H / settings.span;
  const midiToY = (m) => H / 2 - (m - viewCenter) * pxPerSemi();
  const yToMidi = (y) => viewCenter + (H / 2 - y) / pxPerSemi();

  function drawGraph(now) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const ps = pxPerSemi();
    const lo = Math.floor(yToMidi(H)) - 1, hi = Math.ceil(yToMidi(0)) + 1;
    const curNote = current === null ? null : Math.round(current);
    const refOn = refTone && now < refTone.until;
    const tgt = practiceTarget(true);

    // 音名ごとの帯と中心線
    for (let m = lo; m <= hi; m++) {
      const y = midiToY(m);
      if (BLACK[pc(m)]) { g.fillStyle = 'rgba(0,0,0,.18)'; g.fillRect(KEY_W, y - ps / 2, W - KEY_W, ps); }
      if (m === curNote || (refOn && m === refTone.midi)) {
        g.fillStyle = 'rgba(106,168,255,.10)'; g.fillRect(KEY_W, y - ps / 2, W - KEY_W, ps);
      }
      if (m === tgt) {
        g.fillStyle = 'rgba(61,220,151,.16)'; g.fillRect(KEY_W, y - ps / 2, W - KEY_W, ps);
        g.strokeStyle = 'rgba(61,220,151,.55)'; g.lineWidth = 1;
        g.strokeRect(KEY_W + .5, Math.round(y - ps / 2) + .5, W - KEY_W - 1, Math.round(ps));
        g.fillStyle = 'rgba(61,220,151,.9)'; g.font = '600 11px system-ui, sans-serif';
        g.textAlign = 'left'; g.textBaseline = 'bottom';
        g.fillText('目標', KEY_W + 6, y - ps / 2 - 2);
      }
      g.strokeStyle = pc(m) === 0 ? 'rgba(255,255,255,.22)' : 'rgba(255,255,255,.07)';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(KEY_W, Math.round(y) + .5); g.lineTo(W, Math.round(y) + .5); g.stroke();
    }

    const plotW = W - KEY_W - 8;
    const sec = settings.window;
    const tMin = now - sec * 1000;
    while (history.length && history[0].t < tMin - 500) history.shift();
    if (songView()) {
      ui.hint.style.display = 'none';
      drawSongLayer(now, plotW);
      drawKeyboard(lo, hi, ps, curNote, refOn);
      return;
    }

    // 時間の目盛（1 秒ごと）
    g.strokeStyle = 'rgba(255,255,255,.04)';
    for (let s = 1; s < sec; s++) {
      const x = KEY_W + plotW - s / sec * plotW;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
    }

    // 音高の軌跡（ずれの大きさで色分け）
    g.lineWidth = 3; g.lineCap = 'round';
    let prev = null;
    for (const p of history) {
      if (p.t < tMin || p.midi === null) { prev = null; continue; }
      const x = KEY_W + plotW - (now - p.t) / (sec * 1000) * plotW;
      const y = midiToY(p.midi);
      if (prev && Math.abs(p.midi - prev.midi) < 1.2 && p.t - prev.t < 150) {
        g.strokeStyle = centsColor((p.midi - Math.round(p.midi)) * 100);
        g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(x, y); g.stroke();
      }
      prev = { x, y, midi: p.midi, t: p.t };
    }
    if (current !== null) {
      g.fillStyle = centsColor((current - Math.round(current)) * 100);
      g.beginPath(); g.arc(KEY_W + plotW, midiToY(current), 6, 0, Math.PI * 2); g.fill();
    }
    drawKeyboard(lo, hi, ps, curNote, refOn);
  }

  // 左端の鍵盤
  function drawKeyboard(lo, hi, ps, curNote, refOn) {
    g.fillStyle = '#e9ebf2'; g.fillRect(0, 0, KEY_W, H);
    for (let m = lo; m <= hi; m++) {
      const y = midiToY(m);
      const active = m === curNote || (refOn && m === refTone.midi);
      if (BLACK[pc(m)]) {
        g.fillStyle = active ? '#3f6fbf' : '#23262f';
        g.fillRect(0, y - ps / 2, KEY_W * 0.62, ps);
      } else {
        if (active) { g.fillStyle = '#9cc3ff'; g.fillRect(0, y - ps / 2, KEY_W, ps); }
        if (pc(m) === 0 || pc(m) === 5) {
          g.strokeStyle = '#b5b9c6'; g.beginPath();
          g.moveTo(0, Math.round(y + ps / 2) + .5); g.lineTo(KEY_W, Math.round(y + ps / 2) + .5); g.stroke();
        }
      }
      if ((pc(m) === 0 || m === curNote || (settings.naming === 'karaoke' && pc(m) === 9)) && ps >= 9) {
        g.fillStyle = BLACK[pc(m)] ? '#ffffff' : '#333846';
        g.font = '600 ' + Math.min(12, ps * 0.8) + 'px system-ui, sans-serif';
        g.textAlign = 'right'; g.textBaseline = 'middle';
        g.fillText(keyLabel(m), KEY_W - 4, y);
      }
    }
    g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(KEY_W - 1, 0, 1, H);
  }

  // ---- 出題練習 ----
  const INTERVAL_NAME = { 4: '長3度', 5: '完全4度', 7: '完全5度', 12: 'オクターブ' };
  const pui = {
    box: document.querySelector('.practice'), type: $('pType'), start: $('pStart'), status: $('pStatus'),
    result: $('pResult'), lo: $('rangeLo'), hi: $('rangeHi'), hold: $('hold'),
  };
  let practice = null;   // { type, targets, idx, phase: 'listen'|'sing'|'gap', phaseUntil, attempt, results }
  let lastStatus = '';

  function populateRange() {
    for (const [sel, key] of [[pui.lo, 'rangeLo'], [pui.hi, 'rangeHi']]) {
      sel.innerHTML = '';
      for (let m = 40; m <= 84; m++) {
        const o = document.createElement('option');
        o.value = m;
        o.textContent = settings.naming === 'en' ? keyLabel(m) : keyLabel(m) + '（' + NOTE_EN[pc(m)] + octave(m) + '）';
        sel.appendChild(o);
      }
      sel.value = settings[key];
    }
  }
  populateRange();
  ui.naming.addEventListener('change', populateRange);
  pui.type.value = settings.pType;
  pui.hold.value = String(settings.hold);
  const DESC = {
    long: '基準音を聞いてから、同じ音を伸ばします。5 音。',
    interval: '1 音目は基準音のあと、2 音目は基準音なしで、3 度、4 度、5 度、オクターブ上か下へ跳びます。5 組。',
    scale: '最初の音だけ基準音を聞き、ドレミファソファミレドを上り下りします。最後にどれだけずれたかが分かります。',
  };
  const showDesc = () => { $('pDesc').textContent = DESC[pui.type.value]; };
  showDesc();
  pui.type.onchange = () => { settings.pType = pui.type.value; save(); showDesc(); };
  pui.hold.onchange = () => { settings.hold = Number(pui.hold.value); save(); };
  pui.lo.onchange = () => { settings.rangeLo = Number(pui.lo.value); save(); };
  pui.hi.onchange = () => { settings.rangeHi = Number(pui.hi.value); save(); };

  const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  function practiceRange() {
    const r = settings.pReg !== 'custom' && settings.ranges[settings.pReg];
    return r ? r : [settings.rangeLo, settings.rangeHi];
  }
  // 重点的に練習する範囲。音域全体からはみ出す部分は削り、空になったら null を返す
  const FOCUS_SPAN = 5; // 上のほう、下のほうは端から 6 音
  function focusZone(lo, hi) {
    let z = [lo, hi];
    if (settings.pFocus === 'top') z = [hi - FOCUS_SPAN, hi];
    else if (settings.pFocus === 'bottom') z = [lo, lo + FOCUS_SPAN];
    else if (settings.pFocus === 'break' && settings.ranges.chest) {
      const c = settings.ranges.chest[1];   // 地声の上限の前後 3 半音
      z = [c - 3, c + 3];
    }
    z = [Math.max(lo, z[0]), Math.min(hi, z[1])];
    return z[0] <= z[1] ? z : null;
  }

  // 各練習の「要の音」（ロングトーンはその音、跳躍は跳んだ先、音階は頂点か出発点）が重点範囲に入るように選ぶ
  function buildTargets(type) {
    const [lo, hi] = practiceRange(), t = [];
    const z = focusZone(lo, hi) || [lo, hi];
    const inZ = (m) => m >= z[0] && m <= z[1];
    const pick = (gen, ok) => { let v; for (let i = 0; i < 300; i++) { v = gen(); if (ok(v)) return v; } return v; };
    if (type === 'long') {
      let prev = null;
      for (let i = 0; i < 5; i++) {
        const m = pick(() => rnd(z[0], z[1]), (m) => m !== prev || z[0] === z[1]);
        prev = m;
        t.push({ midi: m, ref: true });
      }
    } else if (type === 'interval') {
      const iv = [4, 5, 7, 12].filter((s) => s <= hi - lo);
      for (let i = 0; i < 5; i++) {
        const [base, to, s, up] = pick(() => {
          const s = iv[rnd(0, iv.length - 1)], up = Math.random() < 0.5;
          const base = up ? rnd(lo, hi - s) : rnd(lo + s, hi);
          return [base, up ? base + s : base - s, s, up];
        }, (v) => inZ(v[1]));
        t.push({ midi: base, ref: true });
        t.push({ midi: to, ref: settings.refAll, label: INTERVAL_NAME[s] + (up ? '上' : '下') });
      }
    } else {
      const base = pick(() => rnd(lo, hi - 7), (b) => settings.pFocus === 'bottom' ? inZ(b) : inZ(b + 7));
      [0, 2, 4, 5, 7, 5, 4, 2, 0].forEach((o, i) => t.push({ midi: base + o, ref: i === 0 || settings.refAll }));
    }
    return t;
  }

  /** 練習中の目標音（midi）。withListen が真なら基準音を聞いている間も返す */
  function practiceTarget(withListen) {
    if (!practice || practice.idx >= practice.targets.length) return null;
    if (practice.phase === 'sing' || (withListen && practice.phase === 'listen')) return practice.targets[practice.idx].midi;
    return null;
  }

  async function startPractice() {
    const [lo, hi] = practiceRange(), need = { long: 1, interval: 4, scale: 7 }[settings.pType];
    if (hi - lo < need) {
      alert('この練習には ' + need + ' 半音以上の音域が必要です（今は ' + keyLabel(lo) + ' から ' + keyLabel(hi) + '）。' +
        '声区か練習の種類を変えるか、設定の音域を広げてください。');
      return;
    }
    if (measure) endMeasure();
    if (!running) { await start(); if (!running) return; }
    practice = { type: settings.pType, targets: buildTargets(settings.pType), idx: 0, results: [], attempt: null };
    pui.start.textContent = 'やめる';
    pui.start.classList.add('stop');
    pui.box.classList.add('active');
    pui.result.innerHTML = '';
    beginTarget(performance.now());
  }
  function endPractice(completed) {
    const p = practice;
    practice = null;
    pui.start.textContent = '練習を始める';
    pui.start.classList.remove('stop');
    pui.box.classList.remove('active');
    lastStatus = '';
    pui.status.textContent = completed ? 'おつかれさまでした。結果は下のとおりです。' : '';
    if (p && p.results.length) renderPracticeResult(p, completed);
  }
  pui.start.onclick = async () => {
    try { practice ? endPractice(false) : await startPractice(); }
    catch (e) { console.error(e); alert('練習を開始できませんでした：' + e.message); }
  };
  $('pReplay').onclick = () => {
    const t = practice && practice.targets[practice.idx];
    if (!t) return;
    playRef(t.midi);
    practice.phase = 'listen';
    practice.phaseUntil = performance.now() + 1400;
    practice.attempt = null;
  };

  function beginTarget(now) {
    const t = practice.targets[practice.idx];
    practice.attempt = null;
    if (t.ref) { playRef(t.midi); practice.phase = 'listen'; practice.phaseUntil = now + 1400; }
    else practice.phase = 'sing';
  }

  function practiceTick(now) {
    if (!practice) return;
    if (practice.phase === 'listen' && now >= practice.phaseUntil) practice.phase = 'sing';
    if (practice.phase === 'gap' && now >= practice.phaseUntil) {
      if (practice.idx < practice.targets.length) beginTarget(now);
      else { endPractice(true); return; }
    }
    renderStatus();
  }

  // 目標の ±1 半音以内で声が出ている時間を数え、設定の長さに達したら一音ぶんを採点する
  function practiceStep(now) {
    if (!practice || practice.phase !== 'sing') return;
    const t = practice.targets[practice.idx];
    const near = current !== null && Math.abs(current - t.midi) <= 1;
    if (near) {
      if (!practice.attempt) practice.attempt = { start: now, last: now, voiced: 0, frames: [] };
      const a = practice.attempt;
      a.voiced += Math.min(50, now - a.last);
      a.last = now;
      a.frames.push({ t: now - a.start, c: (current - t.midi) * 100 });
      if (a.voiced >= settings.hold * 1000) finishTarget(now);
    } else if (practice.attempt && now - practice.attempt.last > 500) {
      practice.attempt = null; // 途切れたら最初から
    }
  }

  function finishTarget(now) {
    const t = practice.targets[practice.idx], fr = practice.attempt.frames;
    const ma = fr.map((f, i) => {
      let sum = 0, n = 0;
      for (let j = i; j >= 0 && fr[j].t > f.t - 200; j--) { sum += fr[j].c; n++; }
      return { t: f.t, c: sum / n };
    });
    const sus = ma.filter((f) => f.t >= ONSET_MS), ons = fr.filter((f) => f.t < ONSET_MS);
    const mean = (a) => a.length ? a.reduce((x, f) => x + f.c, 0) / a.length : 0;
    const within = (a, l) => a.length ? a.filter((f) => Math.abs(f.c) <= l).length / a.length : 0;
    const hit = fr.find((f) => Math.abs(f.c) <= CLOSE);
    practice.results.push(Object.assign({}, t, {
      onset: mean(ons), mean: mean(sus), in25: within(sus, CLOSE), settle: hit ? hit.t : null,
    }));
    practice.idx++;
    practice.phase = 'gap';
    practice.phaseUntil = now + 700;
    practice.attempt = null;
    renderPracticeResult(practice, false);
  }

  function renderStatus() {
    const p = practice, t = p.targets[Math.min(p.idx, p.targets.length - 1)];
    const head = '<span class="pcount">' + Math.min(p.idx + 1, p.targets.length) + ' / ' + p.targets.length + '</span>';
    let html;
    if (p.phase === 'listen') html = head + '基準音を聞いてください：<b>' + keyLabel(t.midi) + '</b>';
    else if (p.phase === 'gap') html = head + 'OK';
    else {
      const what = t.ref ? '' : (t.label ? '（' + t.label + '、基準音なし）' : '（基準音なし）');
      const prog = p.attempt ? Math.min(1, p.attempt.voiced / (settings.hold * 1000)) : 0;
      const reg = settings.pReg !== 'custom' && settings.ranges[settings.pReg] ? REG_NAME[settings.pReg] + 'で' : '';
      html = head + '<b>' + keyLabel(t.midi) + '</b>' + what + ' を' + reg + ' ' + settings.hold + ' 秒伸ばしてください' +
        '<div class="pbar"><div style="width:' + Math.round(prog * 100) + '%"></div></div>';
    }
    if (html !== lastStatus) { pui.status.innerHTML = html; lastStatus = html; }
  }

  const sc = (v) => (Math.round(v) > 0 ? '+' : '') + Math.round(v);
  function renderPracticeResult(p, completed) {
    const r = p.results;
    let html = '<table class="ptable"><thead><tr><th>目標</th><th>出だし</th><th>伸ばし</th><th>±25内</th><th>合うまで</th></tr></thead><tbody>';
    for (const x of r) {
      html += '<tr><td>' + keyLabel(x.midi) + (x.ref ? '' : '<span class="noref">基準音なし</span>') + '</td>' +
        '<td>' + sc(x.onset) + '</td>' +
        '<td style="color:' + centsColor(x.mean) + '">' + sc(x.mean) + '</td>' +
        '<td>' + Math.round(x.in25 * 100) + '%</td>' +
        '<td>' + (x.settle === null ? '–' : (x.settle / 1000).toFixed(1) + ' 秒') + '</td></tr>';
    }
    html += '</tbody></table><p class="punit">数値の単位はセント。出だしは最初の 0.3 秒、伸ばしはそれ以降の平均です。</p>';

    if (completed) {
      const absMean = (a) => a.reduce((x, y) => x + Math.abs(y.mean), 0) / a.length;
      const lines = ['伸ばしている部分のずれは、平均 ' + Math.round(absMean(r)) + ' セントでした（向きを含めた平均は ' +
        sc(r.reduce((x, y) => x + y.mean, 0) / r.length) + ' セント）。'];
      const withRef = r.filter((x) => x.ref), noRef = r.filter((x) => !x.ref);
      if (withRef.length && noRef.length) {
        lines.push('基準音を聞いた直後の音は平均 ' + Math.round(absMean(withRef)) + ' セント、自分で取った音は平均 ' +
          Math.round(absMean(noRef)) + ' セントずれていました。');
      }
      if (p.type === 'scale') {
        const d = r[r.length - 1].mean - r[0].mean;
        lines.push('最後の音は、最初の音より ' + Math.abs(Math.round(d)) + ' セント' + (d < 0 ? '低く' : '高く') + 'なりました' +
          (Math.abs(d) <= 15 ? '（ほとんどずれていません）。' : '。アカペラで歌ううちに全体がずれていく大きさの目安です。'));
      }
      html = '<div class="psummary">' + lines.map((l) => '<p>' + l + '</p>').join('') + '</div>' + html;
    }
    pui.result.innerHTML = html;
  }

  // ?demo のときだけ、自動テスト用に内部状態を覗けるようにする
  if (new URLSearchParams(location.search).has('demo')) window.__pp = { get practice() { return practice; }, get osc() { return demoOsc; }, get toneGain() { return toneGain; }, get input() { return inputNode; }, get audio() { return audio; }, get song() { return song; }, get sp() { return sp; }, songClock: () => songClock() };

  // ---- 声区ごとの音域測定 ----
  const REG_NAME = { chest: '地声', mix: 'ミックス', head: '裏声' };
  const HOLD_MEASURE = 400;  // この長さ安定して出せた音を「出せた」とみなす [ms]
  const pReg = $('pReg'), pFocus = $('pFocus'), refAll = $('refAll');
  let measure = null;        // { reg, note, since, got: Set }

  function syncPracticeRange() {
    for (const o of pReg.options) {
      if (o.value === 'custom') continue;
      const r = settings.ranges[o.value];
      o.disabled = !r;
      o.textContent = REG_NAME[o.value] + (r ? '' : '（未測定）');
    }
    if (settings.pReg !== 'custom' && !settings.ranges[settings.pReg]) settings.pReg = 'custom';
    pReg.value = settings.pReg;
    const fb = pFocus.querySelector('option[value=break]');
    fb.disabled = !settings.ranges.chest;
    fb.textContent = '地声との切り替わり付近' + (settings.ranges.chest ? '' : '（地声が未測定）');
    if (settings.pFocus === 'break' && !settings.ranges.chest) settings.pFocus = 'all';
    pFocus.value = settings.pFocus;
    const [lo, hi] = practiceRange(), z = focusZone(lo, hi);
    let txt = keyLabel(lo) + ' 〜 ' + keyLabel(hi);
    if (settings.pFocus !== 'all') txt += z ? '　重点 ' + keyLabel(z[0]) + ' 〜 ' + keyLabel(z[1]) : '　重点の範囲が音域の外です';
    $('pRange').textContent = txt;
  }
  pFocus.onchange = () => { settings.pFocus = pFocus.value; save(); syncPracticeRange(); };
  pReg.onchange = () => { settings.pReg = pReg.value; save(); syncPracticeRange(); };
  refAll.checked = settings.refAll;
  refAll.onchange = () => { settings.refAll = refAll.checked; save(); };
  pui.lo.addEventListener('change', syncPracticeRange);
  pui.hi.addEventListener('change', syncPracticeRange);
  ui.naming.addEventListener('change', () => { syncPracticeRange(); renderRangeRows(); });

  const TRACK_LO = 36, TRACK_HI = 88; // 音域の棒の左端と右端（C2 から E6）
  function renderRangeRows() {
    const box = $('rangeRows');
    box.innerHTML = '';
    for (const reg of ['chest', 'mix', 'head']) {
      const live = measure && measure.reg === reg;
      let r = settings.ranges[reg];
      if (live) r = measure.got.size ? [Math.min(...measure.got), Math.max(...measure.got)] : null;
      const row = document.createElement('div');
      row.className = 'rrow' + (live ? ' live' : '');
      const span = TRACK_HI - TRACK_LO;
      const bar = r ? '<span class="rbar" style="left:' + ((r[0] - TRACK_LO) / span * 100) + '%;width:' +
        (Math.max(0.6, (r[1] - r[0] + 1) / span * 100)) + '%"></span>' : '';
      row.innerHTML = '<span class="rname">' + REG_NAME[reg] + '</span>' +
        '<span class="rtext">' + (r ? keyLabel(r[0]) + ' 〜 ' + keyLabel(r[1]) + '（' + (r[1] - r[0]) + ' 半音）' : (live ? '測定中' : '未測定')) + '</span>' +
        '<button class="sub-btn" data-reg="' + reg + '">' + (live ? '終了' : '測る') + '</button>' +
        '<span class="rtrack">' + bar + '</span>';
      box.appendChild(row);
    }
    box.querySelectorAll('button').forEach((b) => {
      b.onclick = async () => {
        const reg = b.dataset.reg;
        if (measure && measure.reg === reg) { endMeasure(); return; }
        if (measure) endMeasure();
        await startMeasure(reg);
      };
    });
  }

  async function startMeasure(reg) {
    if (practice) endPractice(false);
    if (!running) { await start(); if (!running) return; }
    measure = { reg, note: null, since: 0, got: new Set() };
    $('mStatus').textContent = REG_NAME[reg] + 'で、低い音から一音ずつ上がってください。';
    renderRangeRows();
  }
  function endMeasure() {
    const m = measure;
    measure = null;
    if (m && m.got.size) {
      settings.ranges[m.reg] = [Math.min(...m.got), Math.max(...m.got)];
      save();
      $('mStatus').textContent = REG_NAME[m.reg] + 'の音域を記録しました。練習欄の「声区」で選ぶと、この音域で出題されます。';
    } else if (m) {
      $('mStatus').textContent = '安定して出せた音がなかったため、記録していません。';
    }
    renderRangeRows();
    syncPracticeRange();
  }

  function measureStep(now) {
    if (!measure) return;
    if (current === null) { measure.note = null; return; }
    const n = Math.round(current);
    if (n !== measure.note) { measure.note = n; measure.since = now; return; }
    if (now - measure.since >= HOLD_MEASURE && !measure.got.has(n)) {
      measure.got.add(n);
      renderRangeRows();
    }
  }

  renderRangeRows();
  syncPracticeRange();

  // ---- 曲で練習（元の歌声の音程の線との比較） ----
  const sui = {
    box: $('songBox'), info: $('songInfo'), play: $('songPlay'), pos: $('songPos'), time: $('songTimeTxt'),
    oct: $('octFree'), tol: $('songTol'), backVol: $('backVol'), vocalVol: $('vocalVol'),
    lat: $('latency'), latVal: $('latencyVal'), result: $('songResult'),
    lyricText: $('lyricPaste'), lyricView: $('lyricView'),
  };
  const SS = Object.assign({ octFree: true, tol: 50, backVol: 0.8, vocalVol: 0, latency: null, lastId: null }, settings.song || {});
  settings.song = SS;

  // song: { id, name, contour:{t0,hop,data}, phrases:[{start,end,score}], vocal, backing, lyricsFull, lines:[{text,t}] }
  let song = null;
  let sp = { playing: false, pos: 0, ctxStart: 0, from: 0, srcs: [], backGain: null, vocalGain: null, stopAt: null };
  let lastSongT = null;

  const fmt = (s) => { s = Math.max(0, s); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
  const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function autoLatency() {
    if (!audio || !analyser) return 80;
    const out = ((audio.baseLatency || 0) + (audio.outputLatency || 0)) * 1000;
    const win = analyser.fftSize / 2 / audio.sampleRate * 1000;
    return Math.round((out + win + 20) / 10) * 10;
  }
  const latencySec = () => (SS.latency === null ? autoLatency() : SS.latency) / 1000;
  const songTime = () => sp.playing ? audio.currentTime - sp.ctxStart + sp.from : sp.pos;
  const songClock = () => songTime() - (sp.playing ? latencySec() : 0); // 歌っている声が対応する曲の時刻
  function songLength() {
    if (!song) return 0;
    return Math.max(song.vocal ? song.vocal.duration : 0, song.backing ? song.backing.duration : 0,
      song.contour ? song.contour.t0 + song.contour.data.length * song.contour.hop : 0);
  }
  /** 時刻 t の、元の歌声の音の高さ（なければ NaN） */
  function refAt(t) {
    const c = song && song.contour;
    if (!c) return NaN;
    const i = Math.round((t - c.t0) / c.hop);
    return i >= 0 && i < c.data.length ? c.data[i] : NaN;
  }

  // -- 設定 --
  function syncSongControls() {
    sui.oct.checked = SS.octFree; sui.tol.value = SS.tol;
    sui.backVol.value = SS.backVol; sui.vocalVol.value = SS.vocalVol;
    $('backVolVal').textContent = Math.round(SS.backVol * 100) + '%';
    $('vocalVolVal').textContent = Math.round(SS.vocalVol * 100) + '%';
    const lat = SS.latency === null ? autoLatency() : SS.latency;
    sui.lat.value = lat;
    sui.latVal.textContent = lat + ' ms' + (SS.latency === null ? '（自動）' : '');
  }
  syncSongControls();
  sui.oct.onchange = () => { SS.octFree = sui.oct.checked; save(); };
  sui.tol.onchange = () => { SS.tol = Number(sui.tol.value); save(); };
  // 音量は再生中でもすぐ反映する
  sui.backVol.oninput = () => { SS.backVol = Number(sui.backVol.value); save(); syncSongControls(); if (sp.backGain) sp.backGain.gain.value = SS.backVol; };
  sui.vocalVol.oninput = () => { SS.vocalVol = Number(sui.vocalVol.value); save(); syncSongControls(); if (sp.vocalGain) sp.vocalGain.gain.value = SS.vocalVol; };
  sui.lat.oninput = () => { SS.latency = Number(sui.lat.value); save(); syncSongControls(); };

  // -- 曲の保存と読み込み --
  const lib = {
    sel: $('songSel'), del: $('songDel'), rebuild: $('songRebuild'), add: $('addSong'), name: $('newName'),
    vocal: $('vocalFile'), back: $('backFile'), make: $('makeSong'), status: $('makeStatus'), lyrBox: $('lyricBox'),
  };
  let libLoaded = false, saveTimer = null;

  async function decodeBlob(b) {
    if (!b) return null;
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    return audio.decodeAudioData(await b.arrayBuffer());
  }
  async function makeContour(vbuf, say) {
    return Melody.extractContour(Melody.toMono(vbuf), vbuf.sampleRate, (p) => say('お手本の線を作成中… ' + Math.round(p * 100) + '%'));
  }

  function setSong(rec, buf) {
    if (sp.playing) songStop(false);
    song = {
      id: rec.id, name: rec.name, contour: rec.contour, vocal: buf.vocal || null, backing: buf.backing || null,
      lyricsFull: rec.lyricsFull || '',
    };
    song.phrases = Melody.phrasesOf(song.contour).map((p) => Object.assign(p, { score: null }));
    buildLines();
    sui.lyricText.value = song.lyricsFull;
    sp.pos = 0;
    sui.result.innerHTML = '';
    renderSongInfo();
    renderLyricView();
    // 曲の音域に合わせて縦軸を寄せる
    const v = Array.from(song.contour.data).filter((x) => !isNaN(x)).sort((a, b) => a - b);
    if (v.length) viewCenter = v[v.length >> 1];
    SS.lastId = rec.id;
    save();
  }

  async function saveCurrent() {
    if (!song || !song.id) return;
    const rec = await SongStore.get(song.id);
    if (!rec) return;
    rec.lyricsFull = song.lyricsFull;
    await SongStore.put(rec);
  }

  async function refreshLibrary(selectId) {
    let list = [];
    try { list = await SongStore.list(); } catch (e) { console.error(e); }
    lib.sel.innerHTML = '<option value="">曲を選んでください</option>';
    for (const s of list) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = s.name + (s.hasBacking ? '' : '（伴奏なし）');
      lib.sel.appendChild(o);
    }
    lib.sel.value = selectId && [...lib.sel.options].some((x) => x.value === selectId) ? selectId : '';
    lib.del.disabled = lib.rebuild.disabled = !lib.sel.value;
  }

  async function loadSongById(id) {
    lib.del.disabled = lib.rebuild.disabled = !id;
    if (!id) return;
    const say = (t) => { sui.info.textContent = t; };
    say('読み込み中…');
    try {
      const rec = await SongStore.get(id);
      if (!rec) throw new Error('保存した曲が見つかりません');
      if (!rec.vocal) throw new Error('この曲には歌声の音源がありません。削除して、歌声と伴奏から追加し直してください');
      const [vocal, backing] = await Promise.all([decodeBlob(rec.vocal), decodeBlob(rec.backing)]);
      if (!rec.contour) { // 以前の版で追加した曲は、ここでお手本の線を作って保存する
        rec.contour = await makeContour(vocal, say);
        await SongStore.put(rec);
      }
      setSong(rec, { vocal, backing });
    } catch (e) {
      say('曲を読み込めませんでした：' + e.message);
    }
  }
  lib.sel.onchange = () => loadSongById(lib.sel.value);
  lib.rebuild.onclick = async () => {
    const id = lib.sel.value;
    if (!id) return;
    if (sp.playing) songStop(false);
    lib.rebuild.disabled = true;
    try {
      const rec = await SongStore.get(id);
      const vbuf = song && song.id === id && song.vocal ? song.vocal : await decodeBlob(rec.vocal);
      rec.contour = await makeContour(vbuf, (t) => { sui.info.textContent = t; });
      await SongStore.put(rec);
      setSong(rec, { vocal: vbuf, backing: song && song.id === id ? song.backing : await decodeBlob(rec.backing) });
    } catch (e) {
      sui.info.textContent = '作り直せませんでした：' + e.message;
    } finally {
      lib.rebuild.disabled = false;
    }
  };
  lib.del.onclick = async () => {
    const id = lib.sel.value;
    if (!id) return;
    if (!confirm('「' + lib.sel.selectedOptions[0].textContent + '」を削除します。よろしいですか？')) return;
    if (sp.playing) songStop(false);
    await SongStore.remove(id);
    if (song && song.id === id) { song = null; renderSongInfo(); renderLyricView(); sui.result.innerHTML = ''; sui.lyricText.value = ''; }
    await refreshLibrary('');
  };
  // 曲の欄を初めて開いたときに、前回の曲を読み込む
  sui.box.addEventListener('toggle', async () => {
    if (!sui.box.open || libLoaded) return;
    libLoaded = true;
    SongStore.persist().catch(() => {});
    await refreshLibrary(SS.lastId);
    if (lib.sel.value) loadSongById(lib.sel.value);
  });

  // 歌声と伴奏から曲を追加する
  lib.make.onclick = async () => {
    const vf = lib.vocal.files[0], bf = lib.back.files[0];
    if (!vf) { alert('歌声（ボーカルだけの音源）のファイルを選んでください。'); return; }
    lib.make.disabled = true;
    const say = (t) => { lib.status.textContent = t; };
    try {
      say('歌声のファイルを読み込み中…');
      const vbuf = await decodeBlob(vf);
      const contour = await makeContour(vbuf, say);
      if (Melody.phrasesOf(contour).length < 1) throw new Error('歌声が見つかりませんでした。ボーカルだけの音源か確認してください');
      let bbuf = null;
      if (bf) { say('伴奏のファイルを読み込み中…'); bbuf = await decodeBlob(bf); }
      const name = lib.name.value.trim() || vf.name.replace(/\.[^.]+$/, '').replace(/[\s_\-(（]*(vocals?|ボーカル)[)）]?$/i, '').replace(/^\d+_/, '');
      const rec = { id: 's' + Date.now(), name, created: Date.now(), contour, lyricsFull: '', vocal: vf, backing: bf || null };
      say('保存中…');
      await SongStore.put(rec);
      await refreshLibrary(rec.id);
      setSong(rec, { vocal: vbuf, backing: bbuf });
      say('「' + name + '」を保存しました。次回からは上の一覧から選ぶだけで使えます。');
      lib.name.value = ''; lib.vocal.value = ''; lib.back.value = '';
      lib.add.open = false;
      lib.lyrBox.open = true;
    } catch (e) {
      console.error(e);
      say('追加できませんでした：' + e.message);
    } finally {
      lib.make.disabled = false;
    }
  };

  function renderSongInfo() {
    if (!song) { sui.info.textContent = ''; sui.pos.max = 1; updateTimeText(); return; }
    const v = Array.from(song.contour.data).filter((x) => !isNaN(x)).sort((a, b) => a - b);
    const lo = v.length ? Math.round(v[Math.floor(v.length * 0.02)]) : 0, hi = v.length ? Math.round(v[Math.floor(v.length * 0.98)]) : 0;
    sui.info.textContent = song.name + '：音域 ' + keyLabel(lo) + ' 〜 ' + keyLabel(hi) + (song.backing ? '' : '、伴奏なし');
    sui.pos.max = Math.max(1, songLength());
    updateTimeText();
  }
  function updateTimeText() {
    const t = Math.min(songTime(), songLength());
    sui.time.textContent = fmt(t) + ' / ' + fmt(songLength());
    if (document.activeElement !== sui.pos) sui.pos.value = t;
  }

  // -- 歌詞：全文を表示し、歌声のある時間の進み具合から今の行を見積もる --
  /**
   * 各行の始まりの時刻を見積もる。行の重み（文字数。漢字は 2 拍ほどなので 1.7 倍）の累積割合が、
   * 歌声のある時間の累積割合と同じになる時刻を、その行の始まりとする。間奏は歌声がないので自然に飛ばせる
   */
  function buildLines() {
    const raw = (song.lyricsFull || '').split(/\r?\n/);
    const weight = (l) => [...l.replace(/[\s、。，．,.!！?？「」『』（）()・…〜~"'“”‘’]/g, '')]
      .reduce((a, ch) => a + (/[一-鿿々]/.test(ch) ? 1.7 : /[A-Za-z]/.test(ch) ? 0.4 : 1), 0);
    // 前奏の雑音などを数えないよう、フレーズの中の歌声だけを数える
    const c = song.contour, cum = [], inPh = new Uint8Array(c.data.length);
    for (const p of song.phrases) {
      for (let i = Math.max(0, Math.round((p.start - c.t0) / c.hop)); i < Math.min(c.data.length, Math.round((p.end - c.t0) / c.hop)); i++) inPh[i] = 1;
    }
    const voicedAt = (i) => inPh[i] && !isNaN(c.data[i]);
    let acc = 0;
    for (let i = 0; i < c.data.length; i++) { if (voicedAt(i)) acc += c.hop; cum.push(acc); }
    const total = raw.reduce((a, l) => a + weight(l), 0);
    let w = 0, j = 0;
    song.lines = raw.map((text) => {
      const wt = weight(text);
      let t = null;
      if (wt > 0 && total > 0 && acc > 0) {
        const target = w / total * acc;
        while (j < cum.length - 1 && cum[j] < target) j++;
        // 歌声のある点まで進めて、行の頭を声の出だしに合わせる
        let k = j;
        while (k < c.data.length - 1 && !voicedAt(k)) k++;
        t = c.t0 + k * c.hop;
      }
      w += wt;
      return { text, t };
    });
  }
  function currentLine(t) {
    let k = -1;
    song.lines.forEach((l, i) => { if (l.t !== null && l.t <= t + 0.6) k = i; }); // 少し早めに次の行へ進める
    return k;
  }
  let lyricCur = -2;
  function renderLyricView() {
    const v = sui.lyricView;
    lyricCur = -2;
    if (!song || !song.lines.some((l) => l.text.trim())) {
      v.innerHTML = '<p class="lempty">「歌詞」の欄に歌詞の全文を貼り付けると、ここに表示されます。</p>';
      v.classList.add('empty');
      return;
    }
    v.classList.remove('empty');
    v.innerHTML = song.lines.map((l, i) => '<p class="lline' + (l.text.trim() ? '' : ' blank') + '" data-k="' + i + '">' +
      (l.text.trim() ? escapeHtml(l.text) : '&nbsp;') + '</p>').join('');
    v.querySelectorAll('.lline').forEach((el) => {
      el.onclick = async () => {
        const l = song.lines[Number(el.dataset.k)];
        if (l.t === null) return;
        if (sp.playing) { songStop(false); songStart(Math.max(0, l.t - 1)); enterSing(); }
        else { sp.pos = Math.max(0, l.t - 1); updateTimeText(); updateLyricView(true); }
      };
    });
    updateLyricView(true);
  }
  function updateLyricView(force) {
    if (!song || !song.lines) return;
    const k = currentLine(songClock());
    if (k === lyricCur && !force) return;
    lyricCur = k;
    const v = sui.lyricView;
    v.querySelectorAll('.lline').forEach((el, i) => {
      el.classList.toggle('cur', i === k);
      el.classList.toggle('done', i < k);
    });
    const el = v.querySelector('.lline.cur');
    if (el) v.scrollTo({ top: el.offsetTop - v.clientHeight / 2 + el.clientHeight / 2, behavior: force ? 'auto' : 'smooth' });
    else if (k < 0) v.scrollTo({ top: 0 });
  }
  sui.lyricText.oninput = () => {
    if (!song) return;
    song.lyricsFull = sui.lyricText.value;
    buildLines();
    renderLyricView();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveCurrent().catch((e) => console.error(e)), 600);
  };

  // -- 再生 --
  function songStart(from) {
    if (!song) return;
    ensureTone();
    from = Math.max(0, Math.min(from, songLength() - 0.1));
    const t0 = audio.currentTime + 0.15;
    sp = { playing: true, ctxStart: t0, from, pos: from, srcs: [], backGain: null, vocalGain: null, stopAt: null };
    // ここから先のフレーズの採点をやり直す
    for (const p of song.phrases) if (p.end > from) p.score = null;
    const play = (buf, vol) => {
      const src = audio.createBufferSource(), gn = audio.createGain();
      src.buffer = buf; gn.gain.value = vol;
      src.connect(gn).connect(audio.destination);
      src.start(t0, Math.min(from, buf.duration));
      sp.srcs.push(src);
      return gn;
    };
    if (song.backing) sp.backGain = play(song.backing, SS.backVol);
    if (song.vocal) sp.vocalGain = play(song.vocal, SS.vocalVol);
    lastSongT = null;
    syncSongControls();
    sui.play.textContent = '停止';
    sui.play.classList.add('stop');
    sui.box.classList.add('playing');
  }
  function songStop(showResult) {
    if (!sp.playing) return;
    exitSing();
    const t = songTime();
    for (const x of sp.srcs) { try { x.stop(); } catch (e) { /* 既に止まっている */ } }
    sp = { playing: false, pos: Math.min(t, songLength()), ctxStart: 0, from: 0, srcs: [], backGain: null, vocalGain: null, stopAt: null };
    sui.play.textContent = '再生';
    sui.play.classList.remove('stop');
    sui.box.classList.remove('playing');
    updateTimeText();
    if (showResult) {
      renderSongResult();
      if (sui.result.firstChild) setTimeout(() => sui.result.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }
  }
  sui.play.onclick = async () => {
    if (sp.playing) { songStop(true); return; }
    if (!song) { alert('先に曲を選ぶか、「曲を追加」から曲を追加してください。'); return; }
    ensureTone();
    if (practice) endPractice(false);
    if (measure) endMeasure();
    if (!running) { await start(); if (!running) return; }
    if (sp.pos >= songLength() - 0.2) sp.pos = 0;
    songStart(sp.pos);
    enterSing();
  };
  sui.pos.oninput = () => { if (!sp.playing) { sp.pos = Number(sui.pos.value); updateTimeText(); updateLyricView(true); } };
  sui.pos.onchange = () => { if (sp.playing) { songStop(false); songStart(Number(sui.pos.value)); enterSing(); } };

  // -- 採点：元の歌声の線との近さ --
  const TIME_TOL = 0.1;  // 歌い出しの早い、遅いをこの秒数まで許す
  /** 時刻 t の前後 TIME_TOL 秒にある元の歌声の点のうち、m に一番近い点との差（半音）。オクターブ違いを許すなら折り返す */
  function nearestRef(t, m) {
    const c = song.contour, k = Math.round(TIME_TOL / c.hop), i0 = Math.round((t - c.t0) / c.hop);
    let best = NaN, ref = NaN;
    for (let i = i0 - k; i <= i0 + k; i++) {
      if (i < 0 || i >= c.data.length || isNaN(c.data[i])) continue;
      let d = m - c.data[i];
      if (SS.octFree) d -= 12 * Math.round(d / 12);
      if (isNaN(best) || Math.abs(d) < Math.abs(best)) { best = d; ref = c.data[i]; }
    }
    return { d: best, ref };
  }
  function phraseAt(t) {
    const ph = song.phrases;
    let lo = 0, hi = ph.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (ph[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    if (ans >= 0 && t < ph[ans].end + TIME_TOL) return ans;
    if (ans + 1 < ph.length && ph[ans + 1].start - TIME_TOL <= t) return ans + 1;
    return -1;
  }
  /** 曲の再生中に、今歌うべき高さ（オクターブ違いを許すなら m に近いオクターブ）。なければ null */
  function songGuideNow(m) {
    if (!sp.playing || !song) return null;
    const r = refAt(songClock());
    if (isNaN(r)) return null;
    let d = m - r;
    if (SS.octFree) d -= 12 * Math.round(d / 12);
    return m - d;
  }
  function songScoreStep(now) {
    if (!sp.playing || !song) return;
    const t = songClock();
    const dt = lastSongT === null ? 0 : Math.max(0, Math.min(0.05, t - lastSongT));
    lastSongT = t;
    const k = phraseAt(t);
    const h = history[history.length - 1];
    if (k < 0) { if (h && h.midi !== null) h.song = { midi: h.midi, hit: null }; return; }
    const sc = song.phrases[k].score || (song.phrases[k].score = { ref: 0, both: 0, hit: 0, near: 0, sum: 0 });
    if (!isNaN(refAt(t))) sc.ref += dt;
    if (current === null) return;
    const { d, ref } = nearestRef(t, current);
    if (isNaN(d)) { if (h) h.song = { midi: h.midi, hit: null }; return; }
    sc.both += dt;
    const hit = Math.abs(d * 100) <= SS.tol;
    if (hit) sc.hit += dt;
    if (Math.abs(d) <= 1) { sc.near += dt; sc.sum += d * 100 * dt; }
    if (h) h.song = { midi: ref + d, hit };   // 自分の線は、元の歌声と同じオクターブに寄せて描く
  }

  function songTick() {
    if (!sp.playing) return;
    updateTimeText();
    updateLyricView(false);
    if (sp.stopAt !== null && songTime() > sp.stopAt) songStop(false);
    else if (songTime() > songLength() + 0.3) songStop(true);
  }

  // -- 結果 --
  function sumScores(list) {
    const s = { ref: 0, both: 0, hit: 0, near: 0, sum: 0 };
    for (const p of list) if (p.score) for (const k in s) s[k] += p.score[k];
    return s;
  }
  function lineAtTime(t) {
    let k = -1;
    (song.lines || []).forEach((l, i) => { if (l.t !== null && l.t <= t + 0.3) k = i; });
    return k >= 0 ? song.lines[k].text.trim() : '';
  }
  function renderSongResult() {
    const scored = song.phrases.filter((p) => p.score && p.score.ref > 0.2);
    if (!scored.length) { sui.result.innerHTML = ''; return; }
    const s = sumScores(scored);
    const acc = s.both > 0 ? Math.round(s.hit / s.both * 100) : 0, vo = Math.round(Math.min(1, s.both / s.ref) * 100);
    const dev = s.near > 0 ? Math.round(s.sum / s.near) : 0;
    let html = '<div class="stat-cards">' +
      '<div class="card"><div class="k">元の歌声との一致率</div><div class="v">' + acc + '%</div></div>' +
      '<div class="card"><div class="k">声を出せていた割合</div><div class="v">' + vo + '%</div></div>' +
      '<div class="card"><div class="k">平均のずれ</div><div class="v">' + (dev > 0 ? '+' : '') + dev + '<span class="u">セント</span>' +
      '<div class="tend">' + (dev > 5 ? 'やや高め' : dev < -5 ? 'やや低め' : 'ほぼ中央') + '</div></div></div></div>';
    html += '<p class="punit">一致率は、元の歌声と自分の声が両方出ていた時間のうち、元の歌声の ±' + SS.tol +
      ' セント以内で歌えていた時間の割合です（歌い出しの早い、遅いは ±' + TIME_TOL + ' 秒まで許します）。カラオケの採点とは計算が違うので目安です。</p>';
    html += '<div class="nhead"><span>フレーズごとの一致率（押すとその少し前から再生）</span></div><div class="phrases">';
    song.phrases.forEach((ph, k) => {
      if (!ph.score || ph.score.ref <= 0.2) return;
      const q = ph.score, a = q.both > 0 ? q.hit / q.both : 0, d = q.near > 0 ? q.sum / q.near : 0;
      const col = q.both < q.ref * 0.3 ? 'var(--muted)' : a >= 0.7 ? 'var(--good)' : a >= 0.4 ? 'var(--ok)' : 'var(--bad)';
      const label = lineAtTime(ph.start) || '（歌詞なし）';
      html += '<button class="phrase" data-k="' + k + '"><span class="ptime">' + fmt(ph.start) + '</span>' +
        '<span class="ptext">' + escapeHtml(label) + '</span>' +
        '<span class="pacc" style="color:' + col + '">' + (q.both < q.ref * 0.3 ? '－' : Math.round(a * 100) + '%') + '</span>' +
        '<span class="pdev">' + (Math.round(d) > 0 ? '+' : '') + Math.round(d) + '</span></button>';
    });
    html += '</div>';
    sui.result.innerHTML = html;
    sui.result.querySelectorAll('.phrase').forEach((b) => {
      b.onclick = async () => {
        const ph = song.phrases[Number(b.dataset.k)];
        if (sp.playing) songStop(false);
        if (!running) { await start(); if (!running) return; }
        songStart(Math.max(0, ph.start - 1.5));
        enterSing();
      };
    });
  }

  // -- グラフ（曲モード） --
  const NOW_RATIO = 0.35; // 現在時刻の縦線を、左端から何割の位置に置くか
  function songView() { return mode === 'song' && !!(song && song.contour); }
  function songFollow() {
    const t = songClock(), sec = settings.window, c = song.contour;
    const i0 = Math.max(0, Math.floor((t - sec * NOW_RATIO - c.t0) / c.hop)), i1 = Math.min(c.data.length - 1, Math.ceil((t + sec * (1 - NOW_RATIO) - c.t0) / c.hop));
    let lo = Infinity, hi = -Infinity;
    for (let i = i0; i <= i1; i++) { const v = c.data[i]; if (!isNaN(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    if (lo > hi) return;
    viewCenter += ((lo + hi) / 2 - viewCenter) * 0.06;
  }
  function drawSongLayer(now, plotW) {
    const sec = settings.window, pps = plotW / sec, t = songClock(), c = song.contour;
    const nowX = KEY_W + plotW * NOW_RATIO, ps = pxPerSemi();
    const tA = t - (nowX - KEY_W) / pps, tB = t + (W - nowX) / pps;
    const i0 = Math.max(0, Math.floor((tA - c.t0) / c.hop)), i1 = Math.min(c.data.length - 1, Math.ceil((tB - c.t0) / c.hop));
    // 元の歌声の線：正解の幅を太い帯で、中心を細い線で描く（大きく跳ぶところは線を切る）
    const band = Math.max(4, ps * SS.tol / 50);
    for (const [w, col] of [[band, 'rgba(255,255,255,.13)'], [2, 'rgba(255,255,255,.55)']]) {
      g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath();
      let pen = false, pv = NaN;
      for (let i = i0; i <= i1; i++) {
        const v = c.data[i];
        if (isNaN(v) || (!isNaN(pv) && Math.abs(v - pv) > 1.5)) pen = false;
        if (!isNaN(v)) {
          const x = nowX + (c.t0 + i * c.hop - t) * pps, y = midiToY(v);
          if (pen) g.lineTo(x, y); else g.moveTo(x, y);
          pen = true;
        }
        pv = v;
      }
      g.stroke();
    }
    // 現在時刻の線
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(Math.round(nowX) + .5, 0); g.lineTo(Math.round(nowX) + .5, H); g.stroke();
    // 自分の声の軌跡（元の歌声の幅に入っていれば緑、外れていれば赤）
    g.lineWidth = 3; g.lineCap = 'round';
    let prev = null;
    for (const p of history) {
      const x = nowX - (now - p.t) / 1000 * pps;
      if (x < KEY_W || p.midi === null) { prev = null; continue; }
      const m = p.song ? p.song.midi : p.midi;
      const y = midiToY(m);
      if (prev && Math.abs(m - prev.m) < 1.2 && p.t - prev.t < 150) {
        g.strokeStyle = !p.song || p.song.hit === null ? 'rgba(160,170,200,.8)' : p.song.hit ? '#3ddc97' : '#ff6b6b';
        g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(x, y); g.stroke();
      }
      prev = { x, y, m, t: p.t };
    }
  }

  // ---- 画面の切り替え（タブ）と、歌うときの画面 ----
  let mode = ['free', 'practice', 'song', 'range'].includes(settings.mode) ? settings.mode : 'free';
  const tabBtns = document.querySelectorAll('.tabs button');
  function setMode(m) {
    if (m !== 'practice' && practice) endPractice(false);
    if (m !== 'song' && sp.playing) songStop(false);
    if (m !== 'range' && measure) endMeasure();
    mode = m;
    settings.mode = m;
    save();
    tabBtns.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === m)));
    document.querySelectorAll('[data-modes]').forEach((el) => { el.hidden = !el.dataset.modes.split(' ').includes(m); });
    if (m === 'song' && !sui.box.open) sui.box.open = true;   // 曲の一覧はこのとき初めて読み込む
    if (m === 'range') $('rangeBox').open = true;
    if (m === 'free') $('stats').open = true;
    resize();
  }
  tabBtns.forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });

  // 曲の再生中は、曲名、再生操作、音量、音程の表示、グラフ、歌詞だけを画面いっぱいに出す
  function enterSing() {
    $('songTitle').textContent = song ? song.name : '';
    document.body.classList.add('sing');
    window.scrollTo(0, 0);
    resize();
  }
  function exitSing() {
    document.body.classList.remove('sing');
    resize();
  }
  const fullBtn = $('fullBtn');
  if (!document.documentElement.requestFullscreen) fullBtn.hidden = true; // iPhone の Safari は未対応
  fullBtn.onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  };
  // PC ではスペースキーで再生と停止
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || mode !== 'song' || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) return;
    e.preventDefault();
    sui.play.click();
  });
  setMode(mode);

  let lastRender = 0;
  function frame() {
    const now = performance.now();
    if (running) analyse(now);
    showReadout();
    if (now - lastRender > 500) { lastRender = now; renderStats(); }

    // 縦軸の追従：現在の音が中心から離れたら、ゆっくり寄せる
    practiceTick(now);
    songTick();
    const tgt = practiceTarget(true);
    if (settings.follow && songView()) {
      songFollow();
    } else if (settings.follow && tgt !== null) {
      viewCenter += (tgt - viewCenter) * 0.1;
    } else if (settings.follow && current !== null) {
      const margin = settings.span * 0.25;
      const d = current - viewCenter;
      if (Math.abs(d) > margin) viewCenter += (d - Math.sign(d) * margin) * 0.08;
    }
    drawGraph(now);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();
