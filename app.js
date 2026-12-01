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
  const settings = { naming: 'ja', a4: 440, gate: -50, span: 20, window: 8, follow: true, pType: 'long', rangeLo: 57, rangeHi: 69, hold: 2, refAll: false, pReg: 'custom', pFocus: 'all', ranges: {} };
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
  let audio = null, analyser = null, buf = null, stream = null, demoOsc = null, running = false;

  async function start() {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    ensureTone(); // ボタン操作の中で音の出口を作っておく（iPhone では操作外で作った音が鳴らないことがある）
    await audio.resume();
    analyser = audio.createAnalyser();
    analyser.fftSize = audio.sampleRate > 50000 ? 4096 : 2048;
    buf = new Float32Array(analyser.fftSize);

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
      demoOsc.connect(amp).connect(analyser);
      demoOsc.start();
    } else {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        alert('このブラウザではマイクを使えません。HTTPS で開いているか確認してください。');
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      audio.createMediaStreamSource(stream).connect(analyser);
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
  let toneOsc = null, toneGain = null;
  function ensureTone() {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if (toneOsc) return;
    toneOsc = audio.createOscillator();
    toneOsc.type = 'triangle';
    toneGain = audio.createGain();
    toneGain.gain.value = 0;
    toneOsc.connect(toneGain).connect(audio.destination);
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
      const r = Pitch.detectPitchYIN(buf, audio.sampleRate, { minFreq: 60, maxFreq: 1500, threshold: 0.12 });
      if (r && r.clarity > 0.8) midi = freqToMidi(r.freq);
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
    const tg = practiceTarget();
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

    // 時間の目盛（1 秒ごと）
    const plotW = W - KEY_W - 8;
    const sec = settings.window;
    g.strokeStyle = 'rgba(255,255,255,.04)';
    for (let s = 1; s < sec; s++) {
      const x = KEY_W + plotW - s / sec * plotW;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
    }

    // 音高の軌跡（ずれの大きさで色分け）
    const tMin = now - sec * 1000;
    while (history.length && history[0].t < tMin - 500) history.shift();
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

    // 左端の鍵盤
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
  if (new URLSearchParams(location.search).has('demo')) window.__pp = { get practice() { return practice; }, get osc() { return demoOsc; }, get toneGain() { return toneGain; } };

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

  let lastRender = 0;
  function frame() {
    const now = performance.now();
    if (running) analyse(now);
    showReadout();
    if (now - lastRender > 500) { lastRender = now; renderStats(); }

    // 縦軸の追従：現在の音が中心から離れたら、ゆっくり寄せる
    practiceTick(now);
    const tgt = practiceTarget(true);
    if (settings.follow && tgt !== null) {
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
