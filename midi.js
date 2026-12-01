// 標準 MIDI ファイル（SMF）から、歌のメロディと歌詞を取り出す
(function (global) {
  'use strict';

  /** 文字列のバイト列を、UTF-8 として読めなければ Shift_JIS として読む（日本の MIDI は Shift_JIS が多い） */
  function decodeText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) {
      try { return new TextDecoder('shift_jis').decode(bytes); }
      catch (e2) { return String.fromCharCode.apply(null, bytes); }
    }
  }

  /**
   * @param {ArrayBuffer} ab
   * @returns {{tracks: Array<{name:string, notes:Array, drums:boolean}>, lyrics: Array<{t:number,text:string,brk:boolean}>}}
   *   notes の時刻は秒
   */
  function parseMidi(ab) {
    const u8 = new Uint8Array(ab);
    let p = 0;
    const tag = () => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
    const u32 = () => { const v = (u8[p] << 24 >>> 0) + (u8[p + 1] << 16) + (u8[p + 2] << 8) + u8[p + 3]; p += 4; return v; };
    const u16 = () => { const v = (u8[p] << 8) + u8[p + 1]; p += 2; return v; };
    const vlq = () => { let v = 0, b; do { b = u8[p++]; v = (v << 7) + (b & 0x7f); } while (b & 0x80); return v; };

    if (u8.length < 14 || tag() !== 'MThd') throw new Error('MIDI ファイルではありません');
    p = 4;
    const headerLen = u32();
    u16(); // フォーマット番号（0 と 1 を同じように扱う）
    const ntrks = u16(), division = u16();
    p = 8 + headerLen;
    if (division & 0x8000) throw new Error('SMPTE 形式の時間単位には対応していません');

    const tempos = [];       // { tick, usPerQuarter }
    const rawTracks = [];
    const rawLyrics = [];    // { tick, bytes, kind }

    for (let ti = 0; ti < ntrks && p < u8.length; ti++) {
      while (p < u8.length && tag() !== 'MTrk') { p += 4; const l = u32(); p += l; } // 未知のチャンクを飛ばす
      if (p >= u8.length) break;
      p += 4;
      const len = u32(), end = p + len;
      let tick = 0, running = 0, name = '';
      const open = new Map(), notes = [];
      while (p < end) {
        tick += vlq();
        let st = u8[p];
        if (st < 0x80) st = running; else p++;
        if (st === 0xff) {
          const type = u8[p++], l = vlq(), data = u8.subarray(p, p + l);
          p += l;
          if (type === 0x51 && l === 3) tempos.push({ tick, us: (data[0] << 16) + (data[1] << 8) + data[2] });
          else if (type === 0x03) name = decodeText(data);
          else if (type === 0x05) rawLyrics.push({ tick, bytes: data, kind: 'lyric' });
          else if (type === 0x01) rawLyrics.push({ tick, bytes: data, kind: 'text' });
          else if (type === 0x2f) break;
        } else if (st === 0xf0 || st === 0xf7) {
          p += vlq();
        } else {
          running = st;
          const type = st & 0xf0, ch = st & 0x0f;
          if (type === 0x80 || type === 0x90) {
            const note = u8[p++], vel = u8[p++], key = ch * 128 + note;
            if (type === 0x90 && vel > 0) {
              if (!open.has(key)) open.set(key, []);
              open.get(key).push(tick);
            } else if (open.has(key) && open.get(key).length) {
              notes.push({ ch, midi: note, startTick: open.get(key).shift(), endTick: tick });
            }
          } else if (type === 0xc0 || type === 0xd0) p += 1;
          else p += 2;
        }
      }
      p = end;
      rawTracks.push({ name, notes });
    }

    // テンポ地図からティックを秒に直す
    tempos.sort((a, b) => a.tick - b.tick);
    const segs = [];
    let accSec = 0, lastTick = 0, us = 500000;
    for (const tp of tempos) {
      accSec += (tp.tick - lastTick) * us / 1e6 / division;
      lastTick = tp.tick; us = tp.us;
      segs.push({ tick: tp.tick, sec: accSec, us });
    }
    const toSec = (tick) => {
      let s = { tick: 0, sec: 0, us: 500000 };
      for (const x of segs) { if (x.tick <= tick) s = x; else break; }
      if (segs.length && segs[0].tick > tick) s = { tick: 0, sec: 0, us: 500000 };
      return s.sec + (tick - s.tick) * s.us / 1e6 / division;
    };

    const tracks = rawTracks.map((t, i) => {
      const notes = t.notes
        .map((n) => ({ midi: n.midi, ch: n.ch, start: toSec(n.startTick), end: toSec(n.endTick) }))
        .sort((a, b) => a.start - b.start || b.midi - a.midi);
      return { index: i, name: t.name, notes, drums: notes.length > 0 && notes.every((n) => n.ch === 9) };
    }).filter((t) => t.notes.length);

    // 歌詞：歌詞イベントがあればそれを、なければ（.kar のように）テキストイベントを使う
    const hasLyric = rawLyrics.some((l) => l.kind === 'lyric');
    const lyrics = [];
    for (const l of rawLyrics) {
      if (l.kind !== (hasLyric ? 'lyric' : 'text')) continue;
      let text = decodeText(l.bytes);
      if (!hasLyric && text.startsWith('@')) continue; // .kar の見出し情報
      const brk = /^[\/\\]/.test(text) || /[\r\n]$/.test(text);
      text = text.replace(/^[\/\\]+/, '').replace(/[\r\n]+/g, '');
      if (!text.trim() && !brk) continue;
      lyrics.push({ t: toSec(l.tick), text, brk });
    }
    lyrics.sort((a, b) => a.t - b.t);
    return { tracks, lyrics };
  }

  /** 和音を含むトラックを、一度に一音のメロディに直す（同時に鳴る音は一番高い音を残す） */
  function toMonophonic(notes) {
    const out = [];
    for (const n of notes) {
      const prev = out[out.length - 1];
      if (prev && Math.abs(n.start - prev.start) < 0.02) continue;     // 同時発音は高い方（先に並んでいる方）を残す
      if (prev && n.start < prev.end) prev.end = n.start;              // 重なりは前の音を切る
      if (n.end - n.start >= 0.05) out.push({ midi: n.midi, start: n.start, end: n.end });
    }
    return out.filter((n) => n.end - n.start >= 0.05);
  }

  /** 歌のメロディらしいトラックを選ぶ：名前に手がかりがあれば優先し、なければ単音で鳴っている割合と音数で決める */
  function guessMelodyTrack(tracks) {
    const cand = tracks.filter((t) => !t.drums);
    if (!cand.length) return null;
    const named = cand.find((t) => /melody|vocal|voice|lead|メロ|ボーカル|歌|ヴォーカル/i.test(t.name));
    if (named) return named;
    let best = null, bestScore = -1;
    for (const t of cand) {
      let overlap = 0;
      for (let i = 1; i < t.notes.length; i++) if (t.notes[i].start < t.notes[i - 1].end - 0.02) overlap++;
      const mono = 1 - overlap / Math.max(1, t.notes.length);
      const score = t.notes.length * mono * mono;
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  /** 歌詞を、時刻の近いメロディの音符に割り当てる */
  function attachLyrics(notes, lyrics) {
    let j = 0;
    for (const l of lyrics) {
      while (j < notes.length - 1 && notes[j + 1].start <= l.t + 0.08) j++;
      const n = notes[j];
      if (!n || Math.abs(n.start - l.t) > 0.25) continue;
      n.lyric = (n.lyric || '') + l.text;
      if (l.brk) n.brk = true;
    }
    return notes;
  }

  const api = { parseMidi, toMonophonic, guessMelodyTrack, attachLyrics, decodeText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Midi = api;
})(this);
