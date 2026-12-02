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

  // ---- 曲で練習（ガイドメロディとの照合） ----
  const sui = {
    box: $('songBox'), midi: $('midiFile'), track: $('trackSel'), vocalVol: $('vocalVol'),
    info: $('songInfo'), play: $('songPlay'), pos: $('songPos'), time: $('songTimeTxt'), key: $('songKey'),
    oct: $('octFree'), tol: $('songTol'), guide: $('guideOn'), guideVol: $('guideVol'), backVol: $('backVol'),
    offset: $('backOffset'), offsetVal: $('backOffsetVal'), lat: $('latency'), latVal: $('latencyVal'),
    result: $('songResult'), lyrics: $('songLyrics'),
  };
  const SS = Object.assign({ key: 0, octFree: true, tol: 50, guide: true, guideVol: 0.25, backVol: 0.8, backOffset: 0, latency: null, vocalVol: 0, lastId: null },
    settings.song || {});
  settings.song = SS;

  let song = null;       // { name, notes:[{midi,start,end,lyric,brk,score}], phrases:[{i0,i1,start,end,text}], duration, backing, parsed }
  let sp = { playing: false, pos: 0, ctxStart: 0, from: 0, src: null, backGain: null };
  let guideOsc = null, guideGain = null, guideMaster = null, lastSongT = null;

  function ensureGuide() {
    ensureTone();
    if (guideOsc) return;
    guideOsc = audio.createOscillator();
    guideOsc.type = 'triangle';
    guideGain = audio.createGain();
    guideGain.gain.value = 0;
    guideMaster = audio.createGain();
    guideMaster.gain.value = SS.guideVol;
    guideOsc.connect(guideGain).connect(guideMaster).connect(audio.destination);
    guideOsc.start();
  }

  const fmt = (s) => { s = Math.max(0, s); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
  const latencySec = () => (SS.latency === null ? autoLatency() : SS.latency) / 1000;
  function autoLatency() {
    if (!audio || !analyser) return 80;
    const out = ((audio.baseLatency || 0) + (audio.outputLatency || 0)) * 1000;
    const win = analyser.fftSize / 2 / audio.sampleRate * 1000;
    return Math.round((out + win + 20) / 10) * 10;
  }
  const songTime = () => sp.playing ? audio.currentTime - sp.ctxStart + sp.from : sp.pos;
  const songClock = () => songTime() - (sp.playing ? latencySec() : 0); // 歌っている声が対応する曲の時刻
  const target = (n) => n.midi + SS.key;

  // -- 設定欄 --
  for (let k = -12; k <= 12; k++) {
    const o = document.createElement('option');
    o.value = k; o.textContent = k === 0 ? '原曲' : (k > 0 ? '+' : '') + k;
    sui.key.appendChild(o);
  }
  function syncSongControls() {
    sui.key.value = SS.key; sui.oct.checked = SS.octFree; sui.tol.value = SS.tol; sui.guide.checked = SS.guide;
    sui.guideVol.value = SS.guideVol; sui.backVol.value = SS.backVol; sui.vocalVol.value = SS.vocalVol; sui.offset.value = SS.backOffset;
    sui.offsetVal.textContent = (SS.backOffset > 0 ? '+' : '') + SS.backOffset + ' ms';
    const lat = SS.latency === null ? autoLatency() : SS.latency;
    sui.lat.value = lat;
    sui.latVal.textContent = lat + ' ms' + (SS.latency === null ? '（自動）' : '');
  }
  syncSongControls();
  const restartIfPlaying = () => { if (sp.playing) { const t = songTime(); songStop(false); songStart(t); } };
  sui.key.onchange = () => { SS.key = Number(sui.key.value); save(); renderSongInfo(); restartIfPlaying(); };
  sui.oct.onchange = () => { SS.octFree = sui.oct.checked; save(); };
  sui.tol.onchange = () => { SS.tol = Number(sui.tol.value); save(); };
  sui.guide.onchange = () => { SS.guide = sui.guide.checked; save(); restartIfPlaying(); };
  // 音量は再生中でもすぐ反映する
  const volPct = (v) => Math.round(v * 100) + '%';
  function syncVolLabels() {
    $('backVolVal').textContent = volPct(SS.backVol);
    $('vocalVolVal').textContent = volPct(SS.vocalVol);
    $('guideVolVal').textContent = volPct(SS.guideVol);
  }
  sui.guideVol.oninput = () => {
    SS.guideVol = Number(sui.guideVol.value); save(); syncVolLabels();
    if (guideMaster) guideMaster.gain.value = SS.guideVol;
  };
  sui.vocalVol.oninput = () => { SS.vocalVol = Number(sui.vocalVol.value); save(); syncVolLabels(); if (sp.vocalGain) sp.vocalGain.gain.value = SS.vocalVol; };
  sui.backVol.oninput = () => { SS.backVol = Number(sui.backVol.value); save(); syncVolLabels(); if (sp.backGain) sp.backGain.gain.value = SS.backVol; };
  syncVolLabels();
  sui.offset.oninput = () => { SS.backOffset = Number(sui.offset.value); save(); syncSongControls(); };
  sui.offset.onchange = restartIfPlaying;
  sui.lat.oninput = () => { SS.latency = Number(sui.lat.value); save(); syncSongControls(); };

  // -- 読み込み --
  // フレーズの区切り：休符、歌詞の改行、長く伸ばす音（音の長さの中央値の 1.6 倍以上）の後ろ、16 音ごと
  function buildPhrases(notes) {
    const ph = [];
    const durs = notes.map((n) => n.end - n.start).sort((a, b) => a - b);
    const longNote = (durs[durs.length >> 1] || 0.5) * 1.6;
    let i0 = 0;
    for (let i = 1; i <= notes.length; i++) {
      const prev = notes[i - 1];
      const cut = i === notes.length || notes[i].start - prev.end > 0.3 || notes[i].brk ||
        (prev.end - prev.start >= longNote && i - i0 >= 3) || i - i0 >= 16;
      if (!cut) continue;
      const seg = notes.slice(i0, i);
      ph.push({ i0, i1: i - 1, start: seg[0].start, end: seg[seg.length - 1].end, text: seg.map((n) => n.lyric || '').join('') });
      i0 = i;
    }
    return ph;
  }
  // -- 曲の保存と読み込み --
  const lib = {
    sel: $('songSel'), del: $('songDel'), add: $('addSong'), name: $('newName'), vocal: $('vocalFile'), back: $('backFile'),
    make: $('makeMelody'), status: $('makeStatus'), lyrBox: $('lyricBox'), lyr: $('lyricRows'),
    paste: $('lyricPaste'), auto: $('lyricAuto'), pasteStatus: $('lyricStatus'),
  };
  const SAMPLE_ID = 'sample';
  let libLoaded = false, saveTimer = null;

  function sampleRecord() {
    // きらきら星（フランス民謡）。4 分音符 = 0.5 秒
    const seq = 'C C G G A A G- F F E E D D C- G G F F E E D- G G F F E E D- C C G G A A G- F F E E D D C-';
    const pcs = { C: 60, D: 62, E: 64, F: 65, G: 67, A: 69 }, name = { 60: 'ド', 62: 'レ', 64: 'ミ', 65: 'ファ', 67: 'ソ', 69: 'ラ' };
    const notes = [];
    let t = 1;
    for (const tok of seq.split(' ')) {
      const long = tok.endsWith('-'), m = pcs[tok[0]], d = long ? 1 : 0.5;
      notes.push({ midi: m, start: t, end: t + d - 0.04, lyric: name[m] });
      t += d;
    }
    return { id: SAMPLE_ID, name: 'サンプル：きらきら星', notes, lyrics: {} };
  }

  function setSong(rec, buf) {
    if (sp.playing) songStop(false);
    const notes = rec.notes.map((n) => ({ midi: n.midi, start: n.start, end: n.end, lyric: n.lyric || '', brk: !!n.brk, score: null }));
    song = {
      id: rec.id, name: rec.name, notes, phrases: buildPhrases(notes), lyricsText: Object.assign({}, rec.lyrics || {}),
      duration: notes.length ? notes[notes.length - 1].end : 0, backing: buf.backing || null, vocal: buf.vocal || null,
      parsed: buf.parsed || null, lyricsFull: rec.lyricsFull || '',
    };
    lib.paste.value = song.lyricsFull;
    lib.pasteStatus.textContent = '';
    applyLyrics();
    sp.pos = 0;
    sui.result.innerHTML = '';
    renderSongInfo();
    renderLyricRows();
    if (notes.length) viewCenter = notes.reduce((a, n) => a + target(n), 0) / notes.length;
    SS.lastId = rec.id;
    save();
  }

  /** 入力された歌詞を、フレーズの音符に順に割り当てる。余った文字は最後の音符にまとめる */
  function applyLyrics() {
    for (const ph of song.phrases) {
      const text = song.lyricsText[ph.i0];
      if (text !== undefined) {
        const u = Melody.splitLyric(text), cnt = ph.i1 - ph.i0 + 1;
        for (let j = 0; j < cnt; j++) song.notes[ph.i0 + j].lyric = u[j] || '';
        if (u.length > cnt) song.notes[ph.i1].lyric += u.slice(cnt).join('');
      }
      ph.text = song.notes.slice(ph.i0, ph.i1 + 1).map((n) => n.lyric).join('');
    }
  }

  async function saveCurrent() {
    if (!song || !song.id || song.id === SAMPLE_ID) return;
    const rec = await SongStore.get(song.id);
    if (!rec) return;
    rec.notes = song.notes.map((n) => ({ midi: n.midi, start: n.start, end: n.end, lyric: n.lyric, brk: n.brk }));
    rec.lyrics = song.lyricsText;
    rec.lyricsFull = song.lyricsFull;
    await SongStore.put(rec);
  }
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveCurrent().catch((e) => console.error(e)), 600); };

  async function refreshLibrary(selectId) {
    let list = [];
    try { list = await SongStore.list(); } catch (e) { console.error(e); }
    lib.sel.innerHTML = '<option value="">曲を選んでください</option>';
    for (const s of list) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = s.name + '（' + s.notes + ' 音' + (s.hasBacking ? '、伴奏あり' : '') + '）';
      lib.sel.appendChild(o);
    }
    const o = document.createElement('option');
    o.value = SAMPLE_ID; o.textContent = 'サンプル：きらきら星';
    lib.sel.appendChild(o);
    lib.sel.value = selectId && [...lib.sel.options].some((x) => x.value === selectId) ? selectId : '';
    lib.del.disabled = lib.rebuild.disabled = !lib.sel.value || lib.sel.value === SAMPLE_ID;
  }

  async function decodeBlob(b) {
    if (!b) return null;
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    return audio.decodeAudioData(await b.arrayBuffer());
  }
  async function loadSongById(id) {
    lib.del.disabled = lib.rebuild.disabled = !id || id === SAMPLE_ID;
    if (!id) return;
    if (id === SAMPLE_ID) { setSong(sampleRecord(), {}); return; }
    sui.info.textContent = '読み込み中…';
    try {
      const rec = await SongStore.get(id);
      if (!rec) throw new Error('保存した曲が見つかりません');
      const [vocal, backing] = await Promise.all([decodeBlob(rec.vocal), decodeBlob(rec.backing)]);
      setSong(rec, { vocal, backing });
    } catch (e) {
      sui.info.textContent = '曲を読み込めませんでした：' + e.message;
    }
  }
  lib.sel.onchange = () => loadSongById(lib.sel.value);
  lib.rebuild = $('songRebuild');
  lib.rebuild.onclick = async () => {
    const id = lib.sel.value;
    if (!id || id === SAMPLE_ID) return;
    const rec = await SongStore.get(id);
    if (!rec || !rec.vocal) { alert('この曲には歌声の音源が保存されていないため、作り直せません。'); return; }
    if (Object.keys(rec.lyrics || {}).length && !confirm('メロディを作り直すと、入力した歌詞は消えます。よろしいですか？')) return;
    if (sp.playing) songStop(false);
    lib.rebuild.disabled = true;
    try {
      const vbuf = song && song.id === id && song.vocal ? song.vocal : await decodeBlob(rec.vocal);
      rec.notes = await Melody.extractMelody(Melody.toMono(vbuf), vbuf.sampleRate, (p) => { sui.info.textContent = 'メロディを作り直し中… ' + Math.round(p * 100) + '%'; });
      rec.lyrics = {};
      await SongStore.put(rec);
      setSong(rec, { vocal: vbuf, backing: song && song.id === id ? song.backing : await decodeBlob(rec.backing) });
      await refreshLibrary(id);
    } catch (e) {
      sui.info.textContent = '作り直せませんでした：' + e.message;
    } finally {
      lib.rebuild.disabled = false;
    }
  };
  lib.del.onclick = async () => {
    const id = lib.sel.value;
    if (!id || id === SAMPLE_ID) return;
    if (!confirm('「' + lib.sel.selectedOptions[0].textContent + '」を削除します。よろしいですか？')) return;
    if (sp.playing) songStop(false);
    await SongStore.remove(id);
    if (song && song.id === id) { song = null; renderSongInfo(); renderLyricRows(); sui.result.innerHTML = ''; }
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

  // 歌声の音源からメロディを作って保存する
  lib.make.onclick = async () => {
    const vf = lib.vocal.files[0], bf = lib.back.files[0];
    if (!vf) { alert('歌声（ボーカルだけの音源）のファイルを選んでください。'); return; }
    lib.make.disabled = true;
    const say = (t) => { lib.status.textContent = t; };
    try {
      say('歌声のファイルを読み込み中…');
      const vbuf = await decodeBlob(vf);
      const notes = await Melody.extractMelody(Melody.toMono(vbuf), vbuf.sampleRate, (p) => say('メロディを作成中… ' + Math.round(p * 100) + '%'));
      if (notes.length < 3) throw new Error('歌声が見つかりませんでした。ボーカルだけの音源か確認してください');
      let bbuf = null;
      if (bf) { say('伴奏のファイルを読み込み中…'); bbuf = await decodeBlob(bf); }
      const name = lib.name.value.trim() || vf.name.replace(/\.[^.]+$/, '').replace(/[\s_\-(（]*(vocals?|ボーカル)[)）]?$/i, '');
      const rec = { id: 's' + Date.now(), name, created: Date.now(), notes, lyrics: {}, vocal: vf, backing: bf || null };
      say('保存中…');
      await SongStore.put(rec);
      await refreshLibrary(rec.id);
      setSong(rec, { vocal: vbuf, backing: bbuf });
      say('「' + name + '」を保存しました（' + notes.length + ' 音）。次回からは上の一覧から選ぶだけで使えます。');
      lib.name.value = ''; lib.vocal.value = ''; lib.back.value = '';
      lib.lyrBox.open = true;
      lib.add.open = false;
    } catch (e) {
      console.error(e);
      say('作成できませんでした：' + e.message);
    } finally {
      lib.make.disabled = false;
    }
  };

  // MIDI から作る（メロディのトラックを選び直せる）
  sui.midi.onchange = async () => {
    const f = sui.midi.files[0];
    if (!f) return;
    try {
      const parsed = Midi.parseMidi(await f.arrayBuffer());
      const usable = parsed.tracks.filter((t) => !t.drums);
      if (!usable.length) throw new Error('音符の入ったトラックが見つかりません');
      const guess = Midi.guessMelodyTrack(parsed.tracks);
      sui.track.innerHTML = '';
      for (const t of usable) {
        const o = document.createElement('option');
        o.value = t.index;
        o.textContent = (t.name || 'トラック ' + (t.index + 1)) + '（' + t.notes.length + ' 音）';
        sui.track.appendChild(o);
      }
      sui.track.value = guess.index;
      sui.track.disabled = false;
      const bf = lib.back.files[0];
      const notes = Midi.attachLyrics(Midi.toMonophonic(guess.notes), parsed.lyrics);
      const rec = { id: 's' + Date.now(), name: lib.name.value.trim() || f.name.replace(/\.[^.]+$/, ''), created: Date.now(), notes, lyrics: {}, vocal: null, backing: bf || null };
      await SongStore.put(rec);
      await refreshLibrary(rec.id);
      setSong(rec, { backing: await decodeBlob(bf), parsed });
      lib.status.textContent = '「' + rec.name + '」を保存しました。メロディのトラックが違う場合は選び直してください。';
    } catch (e) {
      alert('MIDI ファイルを読み込めませんでした：' + e.message);
    }
  };
  sui.track.onchange = () => {
    if (!song || !song.parsed) return;
    const tr = song.parsed.tracks.find((t) => t.index === Number(sui.track.value));
    const notes = Midi.attachLyrics(Midi.toMonophonic(tr.notes), song.parsed.lyrics);
    setSong({ id: song.id, name: song.name, notes, lyrics: {} }, { backing: song.backing, vocal: song.vocal, parsed: song.parsed });
    saveCurrent();
  };

  // -- 歌詞の全文から自動で割り当てる --
  lib.auto.onclick = async () => {
    const text = lib.paste.value.trim();
    if (!song || !song.notes.length) { alert('先に曲を選んでください。'); return; }
    if (!text) { alert('歌詞の全文を貼り付けてください。'); return; }
    const say = (t) => { lib.pasteStatus.textContent = t; };
    lib.auto.disabled = true;
    try {
      let tk = null;
      say('読みがなの辞書を読み込み中…（初回だけ約 18 MB をダウンロードします）');
      try { tk = await Lyrics.loadTokenizer(); }
      catch (e) { say('辞書を読み込めなかったので、ひらがなとカタカナだけで割り当てます。'); }
      if (tk) say('割り当て中…');
      await new Promise((r) => setTimeout(r, 0));
      const r = Lyrics.assignLyrics(song.notes, text, tk);
      const notes = song.notes.map((n, i) => ({ midi: n.midi, start: n.start, end: n.end, lyric: r.lyrics[i], brk: r.brk[i] }));
      const was = sp.playing;
      if (was) songStop(false);
      setSong({ id: song.id, name: song.name, notes, lyrics: {}, lyricsFull: text }, { vocal: song.vocal, backing: song.backing, parsed: song.parsed });
      await saveCurrent();
      say(r.lines + ' 行のうち ' + r.matched + ' 行を割り当てました。ずれている箇所は、下のフレーズごとの欄で直せます。');
    } catch (e) {
      console.error(e);
      say('割り当てられませんでした：' + e.message);
    } finally {
      lib.auto.disabled = false;
    }
  };

  // -- 歌詞の入力 --
  function renderLyricRows() {
    if (!song || !song.notes.length) { lib.lyr.innerHTML = '<p class="empty">曲を選ぶと、フレーズごとの入力欄が出ます。</p>'; return; }
    lib.lyr.innerHTML = '';
    song.phrases.forEach((ph) => {
      const row = document.createElement('div');
      row.className = 'lrow';
      const cnt = ph.i1 - ph.i0 + 1;
      const btn = document.createElement('button');
      btn.className = 'sub-btn lplay';
      btn.textContent = '▶ ' + fmt(ph.start);
      btn.title = 'このフレーズを聞く';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = song.lyricsText[ph.i0] !== undefined ? song.lyricsText[ph.i0] : ph.text;
      inp.placeholder = cnt + ' 音ぶんの歌詞';
      const badge = document.createElement('span');
      badge.className = 'lcount';
      const upd = () => {
        const u = Melody.splitLyric(inp.value).length;
        badge.textContent = u + '/' + cnt;
        badge.style.color = !u ? '' : u === cnt ? 'var(--good)' : 'var(--ok)';
      };
      upd();
      inp.oninput = () => { song.lyricsText[ph.i0] = inp.value; applyLyrics(); upd(); saveSoon(); renderSongInfo(); };
      btn.onclick = () => previewPhrase(ph);
      row.append(btn, inp, badge);
      lib.lyr.appendChild(row);
    });
  }
  function previewPhrase(ph) {
    if (sp.playing) songStop(false);
    ensureGuide();
    songStart(Math.max(0, ph.start - 0.4));
    sp.stopAt = ph.end + 0.3;
  }

  function songLength() {
    if (!song) return 0;
    return Math.max(song.duration || 0, song.backing ? song.backing.duration + SS.backOffset / 1000 : 0,
      song.vocal ? song.vocal.duration : 0);
  }
  function renderSongInfo() {
    if (!song) { sui.info.textContent = ''; return; }
    const ns = song.notes || [];
    const parts = [];
    if (ns.length) {
      const lo = Math.min(...ns.map(target)), hi = Math.max(...ns.map(target));
      parts.push((song.name || '曲') + '：' + ns.length + ' 音、音域 ' + keyLabel(lo) + ' 〜 ' + keyLabel(hi) +
        (ns.some((n) => n.lyric) ? '、歌詞あり' : '、歌詞なし'));
    } else parts.push('メロディがありません');
    if (song.backing) parts.push('伴奏あり' + (SS.key !== 0 ? '（伴奏のキーは変わりません）' : ''));
    sui.info.textContent = parts.join('　');
    sui.pos.max = Math.max(1, songLength());
    updateTimeText();
  }
  function updateTimeText() {
    const t = Math.min(songTime(), songLength());
    sui.time.textContent = fmt(t) + ' / ' + fmt(songLength());
    if (document.activeElement !== sui.pos) sui.pos.value = t;
  }

  // -- 再生 --
  function songStart(from) {
    if (!song || !song.notes || (!song.notes.length && !song.backing)) return;
    ensureGuide();
    from = Math.max(0, Math.min(from, songLength() - 0.1));
    const t0 = audio.currentTime + 0.15;
    sp = { playing: true, ctxStart: t0, from, pos: from, src: null, backGain: null, vocalSrc: null, vocalGain: null, stopAt: null };
    // ここから先の音符の採点をやり直す
    for (const n of song.notes) if (n.end > from) n.score = null;
    if (song.backing) {
      const src = audio.createBufferSource(), gn = audio.createGain();
      src.buffer = song.backing;
      gn.gain.value = SS.backVol;
      src.connect(gn).connect(audio.destination);
      const bt = from - SS.backOffset / 1000; // 伴奏を遅らせる設定なら、伴奏の位置は曲の時刻より手前
      if (bt >= 0) src.start(t0, bt); else src.start(t0 - bt, 0);
      sp.src = src; sp.backGain = gn;
    }
    if (song.vocal) {
      // 元の歌声（メロディを作った音源）。メロディと同じ時刻で鳴らす
      const src = audio.createBufferSource(), gn = audio.createGain();
      src.buffer = song.vocal;
      gn.gain.value = SS.vocalVol;
      src.connect(gn).connect(audio.destination);
      src.start(t0, Math.min(from, song.vocal.duration));
      sp.vocalSrc = src; sp.vocalGain = gn;
    }
    const gp = guideGain.gain;
    gp.cancelScheduledValues(0);
    gp.setValueAtTime(0, audio.currentTime);
    if (SS.guide) {
      for (const n of song.notes) {
        if (n.end <= from) continue;
        const s = t0 + Math.max(0, n.start - from), e = t0 + (n.end - from);
        guideOsc.frequency.setValueAtTime(midiToFreq(target(n)), s);
        gp.setValueAtTime(0, s);
        gp.linearRampToValueAtTime(1, s + 0.015);
        gp.setValueAtTime(1, Math.max(s + 0.02, e - 0.03));
        gp.linearRampToValueAtTime(0, e);
      }
    }
    lastSongT = null;
    syncSongControls();
    sui.play.textContent = '停止';
    sui.play.classList.add('stop');
    sui.box.classList.add('playing');
    // グラフが画面外なら見える位置までスクロールする
    const gr = document.querySelector('.graph-wrap').getBoundingClientRect();
    if (gr.bottom > window.innerHeight || gr.top < 0) document.querySelector('.graph-wrap').scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
  function songStop(showResult) {
    if (!sp.playing) return;
    exitSing();
    const t = songTime();
    for (const x of [sp.src, sp.vocalSrc]) if (x) { try { x.stop(); } catch (e) { /* 既に止まっている */ } }
    if (guideGain) { guideGain.gain.cancelScheduledValues(0); guideGain.gain.setValueAtTime(0, audio.currentTime); }
    sp = { playing: false, pos: Math.min(t, songLength()), ctxStart: 0, from: 0, src: null, backGain: null };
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
    if (!song || !song.notes || !song.notes.length) { alert('先に曲を選ぶか、「曲を追加」から曲を作ってください。'); return; }
    ensureGuide();
    if (practice) endPractice(false);
    if (measure) endMeasure();
    if (!running) { await start(); if (!running) return; }
    if (sp.pos >= songLength() - 0.2) sp.pos = 0;
    songStart(sp.pos);
    enterSing();
  };
  sui.pos.oninput = () => { if (!sp.playing) { sp.pos = Number(sui.pos.value); updateTimeText(); } };
  sui.pos.onchange = () => { if (sp.playing) { songStop(false); songStart(Number(sui.pos.value)); } };

  /** 歌った時刻 t に鳴っているはずの音符の番号（なければ -1） */
  function noteAt(t) {
    const ns = song.notes;
    let lo = 0, hi = ns.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (ns[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans >= 0 && t < ns[ans].end ? ans : -1;
  }
  /** 目標との差（半音）。オクターブ違いを許すなら最も近いオクターブに折り返す */
  function diffTo(m, n) {
    let d = m - target(n);
    if (SS.octFree) d -= 12 * Math.round(d / 12);
    return d;
  }

  /** 曲の再生中に、今歌うべき音（オクターブ違いを許すなら m に近いオクターブ）。なければ null */
  function songGuideNow(m) {
    if (!sp.playing || !song || !song.notes.length) return null;
    const i = noteAt(songClock());
    if (i < 0) return null;
    return m - diffTo(m, song.notes[i]);
  }

  const TIME_TOL = 0.12;  // 歌い出しが早い、遅いのずれをこの秒数まで許す
  const scoreOf = (n) => n.score || (n.score = { total: 0, voiced: 0, hit: 0, near: 0, sum: 0 });
  /** 時刻 t の前後 w 秒にかかる音符の番号 */
  function notesNear(t, w) {
    const ns = song.notes, out = [];
    let lo = 0, hi = ns.length - 1, k = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (ns[mid].start <= t + w) { k = mid; lo = mid + 1; } else hi = mid - 1; }
    for (; k >= 0 && out.length < 4; k--) if (ns[k].end >= t - w) out.push(k); else if (ns[k].end < t - w - 2) break;
    return out;
  }
  /** 音符の判定。ほとんど声を出していなければ不正解、出していればその時間の半分以上が目標の幅に入っていれば正解 */
  function noteHit(n) {
    const s = n.score;
    if (!s || s.total <= 0.05) return null;
    return s.voiced >= 0.3 * s.total && s.hit >= 0.5 * s.voiced;
  }

  function songScoreStep(now) {
    if (!sp.playing || !song || !song.notes.length) return;
    const t = songClock();
    const dt = lastSongT === null ? 0 : Math.max(0, Math.min(0.05, t - lastSongT));
    lastSongT = t;
    const h = history[history.length - 1];
    const i = noteAt(t);
    if (i >= 0) scoreOf(song.notes[i]).total += dt;
    if (current === null) return;
    // 前後 TIME_TOL 秒にかかる音符のうち、いちばん近い高さの音符と比べる
    let best = -1, bd = Infinity;
    for (const k of notesNear(t, TIME_TOL)) {
      const d = diffTo(current, song.notes[k]);
      if (Math.abs(d) < Math.abs(bd)) { bd = d; best = k; }
    }
    if (best < 0) { if (h) h.song = { midi: h.midi, hit: null }; return; }
    const sc = scoreOf(song.notes[i >= 0 ? i : best]);
    sc.voiced += dt;
    const hit = Math.abs(bd * 100) <= SS.tol;
    if (hit) sc.hit += dt;
    if (Math.abs(bd) <= 1) { sc.near += dt; sc.sum += bd * 100 * dt; }
    if (h) h.song = { midi: target(song.notes[best]) + bd, hit };   // 軌跡はガイドと同じオクターブに寄せて描く
  }

  function songTick() {
    if (!sp.playing) return;
    updateTimeText();
    renderLyrics();
    if (sp.stopAt !== null && sp.stopAt !== undefined && songTime() > sp.stopAt) songStop(false);
    else if (songTime() > songLength() + 0.5) songStop(true);
  }

  function renderLyrics() {
    if (!song || !song.phrases.length || !song.notes.some((n) => n.lyric)) { sui.lyrics.innerHTML = ''; return; }
    const t = songClock();
    let k = song.phrases.findIndex((p) => t < p.end + 0.3);
    if (k < 0) { sui.lyrics.innerHTML = ''; return; }
    const ph = song.phrases[k], next = song.phrases[k + 1];
    let html = '<div class="lnow">';
    for (let i = ph.i0; i <= ph.i1; i++) {
      const n = song.notes[i];
      if (!n.lyric) continue;
      html += '<span class="' + (t >= n.start ? 'sung' : '') + '">' + escapeHtml(n.lyric) + '</span>';
    }
    html += '</div><div class="lnext">' + (next ? escapeHtml(next.text) : '') + '</div>';
    if (html !== sui.lyrics.dataset.last) { sui.lyrics.innerHTML = html; sui.lyrics.dataset.last = html; }
  }
  const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // -- 結果 --
  function sumScores(ns) {
    const s = { total: 0, voiced: 0, hit: 0, near: 0, sum: 0 };
    for (const n of ns) if (n.score) for (const k in s) s[k] += n.score[k];
    return s;
  }
  /** 正解だった音符の長さの割合 */
  function accuracyOf(ns) {
    let all = 0, ok = 0;
    for (const n of ns) { const h = noteHit(n); if (h === null) continue; all += n.score.total; if (h) ok += n.score.total; }
    return all > 0 ? ok / all : 0;
  }
  function renderSongResult() {
    const scored = song.notes.filter((n) => n.score && n.score.total > 0.05);
    if (!scored.length) { sui.result.innerHTML = ''; return; }
    const s = sumScores(scored);
    const acc = Math.round(accuracyOf(scored) * 100), vo = Math.round(Math.min(1, s.voiced / s.total) * 100);
    const dev = s.near > 0 ? Math.round(s.sum / s.near) : 0;
    let html = '<div class="stat-cards">' +
      '<div class="card"><div class="k">音程正確率</div><div class="v">' + acc + '%</div></div>' +
      '<div class="card"><div class="k">声を出せていた割合</div><div class="v">' + vo + '%</div></div>' +
      '<div class="card"><div class="k">平均のずれ</div><div class="v">' + (dev > 0 ? '+' : '') + dev + '<span class="u">セント</span>' +
      '<div class="tend">' + (dev > 5 ? 'やや高め' : dev < -5 ? 'やや低め' : 'ほぼ中央') + '</div></div></div></div>';
    html += '<p class="punit">音程正確率は、音符ごとに、声を出していた時間の半分以上が目標の ±' + SS.tol + ' セント以内なら正解として、' +
      '正解だった音符の長さの割合を出しています（歌い出しの早い、遅いは ±' + TIME_TOL + ' 秒まで許し、ほとんど声を出していない音符は不正解）。</p>';
    html += '<div class="nhead"><span>フレーズごとの音程正確率（押すとその少し前から再生）</span></div><div class="phrases">';
    song.phrases.forEach((ph, k) => {
      const ns = song.notes.slice(ph.i0, ph.i1 + 1).filter((n) => n.score && n.score.total > 0.05);
      if (!ns.length) return;
      const q = sumScores(ns), a = accuracyOf(ns), d = q.near > 0 ? q.sum / q.near : 0;
      const col = a >= 0.7 ? 'var(--good)' : a >= 0.4 ? 'var(--ok)' : 'var(--bad)';
      html += '<button class="phrase" data-k="' + k + '"><span class="ptime">' + fmt(ph.start) + '</span>' +
        '<span class="ptext">' + escapeHtml(ph.text || '（歌詞なし）') + '</span>' +
        '<span class="pacc" style="color:' + col + '">' + Math.round(a * 100) + '%</span>' +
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
  function songView() { return mode === 'song' && !!(song && song.notes && song.notes.length); }
  function songFollow() {
    if (!song || !song.notes.length) return;
    const t = songClock(), sec = settings.window;
    const vis = song.notes.filter((n) => n.end > t - sec * NOW_RATIO && n.start < t + sec * (1 - NOW_RATIO));
    if (!vis.length) return;
    const mid = (Math.min(...vis.map(target)) + Math.max(...vis.map(target))) / 2;
    viewCenter += (mid - viewCenter) * 0.06;
  }
  function drawSongLayer(now, plotW) {
    const sec = settings.window, pps = plotW / sec, t = songClock();
    const nowX = KEY_W + plotW * NOW_RATIO, ps = pxPerSemi();
    // ガイドの音符
    for (const n of song.notes) {
      const x0 = nowX + (n.start - t) * pps, x1 = nowX + (n.end - t) * pps;
      if (x1 < KEY_W || x0 > W) continue;
      const y = midiToY(target(n)), h = Math.max(4, ps * 0.62);
      let fill = 'rgba(255,255,255,.16)';
      const judged = n.end < t - TIME_TOL ? noteHit(n) : null;
      if (judged !== null) fill = judged ? 'rgba(61,220,151,.45)' : 'rgba(255,107,107,.40)'; else if (n.start <= t && t < n.end) fill = 'rgba(255,255,255,.32)';
      g.fillStyle = fill;
      roundRect(Math.max(KEY_W, x0), y - h / 2, Math.min(W, x1) - Math.max(KEY_W, x0), h, Math.min(4, h / 2));
      if (n.lyric && x0 >= KEY_W - 2) {
        g.fillStyle = 'rgba(232,234,242,.85)'; g.font = '12px system-ui, sans-serif';
        g.textAlign = 'left'; g.textBaseline = 'top';
        g.fillText(n.lyric, x0 + 1, y + h / 2 + 2);
      }
    }
    // 現在時刻の線
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(Math.round(nowX) + .5, 0); g.lineTo(Math.round(nowX) + .5, H); g.stroke();
    // 自分の声の軌跡（ガイドに当たっていれば緑、外れていれば赤）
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
  function roundRect(x, y, w, h, r) {
    if (w <= 0) return;
    g.beginPath();
    g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); g.fill();
  }
  sui.box.addEventListener('toggle', () => { if (sui.box.open) renderSongInfo(); });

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
