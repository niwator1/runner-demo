/* 音效与背景音乐全部用 WebAudio 实时合成（小工具包内不允许音频文件）。
 * 复用自「晶屿水晶盲袋」的 audio.js，新增第 4 种曲风「跑酷节拍」和通用 beep。 */
(function () {
  'use strict';

  var ctx = null;
  var sfxBus = null;
  var musicBus = null;
  var musicDuck = null;
  var noiseBuf = null;
  var sfxOn = true;
  var musicOn = true;
  var MUSIC_LEVEL = 0.2; // 跑酷版：比晶屿的安静背景乐大一倍，跑动时也听得见
  var musicVol = 0.7;
  var sfxVol = 1;
  var voiceBus = null;
  var voiceVol = 1;
  var voiceSrc = null;
  var voiceCache = {};
  var voiceEnd = 0;

  function ensure() {
    if (ctx) {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume().catch(function () {});
      if (musicOn) startMusic();
      return ctx;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch (e) {
      ctx = null;
      return null;
    }
    var comp = ctx.createDynamicsCompressor();
    comp.connect(ctx.destination);
    sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.9 * sfxVol;
    sfxBus.connect(comp);
    musicBus = ctx.createGain();
    musicBus.gain.value = musicOn ? MUSIC_LEVEL * 2 * musicVol : 0;
    musicDuck = ctx.createGain();
    musicDuck.gain.value = 1;
    musicDuck.connect(musicBus);
    musicBus.connect(comp);
    voiceBus = ctx.createGain();
    voiceBus.gain.value = voiceVol;
    voiceBus.connect(comp);
    var len = Math.floor(ctx.sampleRate * 1.0);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    var d = noiseBuf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    buildMusicFx();
    if (musicOn) startMusic();
    return ctx;
  }

  function ok() {
    return ctx && sfxOn && ctx.state !== 'closed';
  }

  function env(g, t, a, peak, decay) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + decay);
  }

  function noise(t, dur, type, freq, q, peak, out) {
    var src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    var f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    var g = ctx.createGain();
    env(g, t, 0.002, peak, dur);
    src.connect(f);
    f.connect(g);
    g.connect(out || sfxBus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.05);
    return { f: f, g: g };
  }

  function tone(t, freq, type, peak, decay, out, attack) {
    var o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    var g = ctx.createGain();
    env(g, t, attack || 0.003, peak, decay);
    o.connect(g);
    g.connect(out || sfxBus);
    o.start(t);
    o.stop(t + (attack || 0.003) + decay + 0.05);
    return o;
  }

  // ---------------- 音效 ----------------
  function clack(strength, pitch) {
    if (!ok()) return;
    var t = ctx.currentTime + 0.001;
    var s = Math.max(0.05, Math.min(1, strength));
    var f = (pitch || 1) * (2600 + Math.random() * 1400);
    tone(t, f, 'sine', 0.18 * s, 0.09 + 0.05 * s);
    tone(t, f * 2.76, 'sine', 0.07 * s, 0.05);
    noise(t, 0.025, 'highpass', 5000, 0.7, 0.12 * s);
  }

  function rip() {
    if (!ok()) return;
    var t = ctx.currentTime + 0.01;
    var n = noise(t, 0.38, 'bandpass', 900, 1.2, 0.5);
    n.f.frequency.setValueAtTime(900, t);
    n.f.frequency.exponentialRampToValueAtTime(4200, t + 0.32);
    for (var i = 0; i < 9; i++) noise(t + Math.random() * 0.32, 0.02, 'highpass', 3000, 0.8, 0.25);
  }

  function rattle(n) {
    if (!ok()) return;
    var t0 = ctx.currentTime;
    for (var i = 0; i < (n || 5); i++) {
      var t = t0 + Math.random() * 0.18;
      tone(t, 2400 + Math.random() * 1800, 'sine', 0.05, 0.05);
      noise(t, 0.02, 'highpass', 4500, 0.7, 0.05);
    }
  }

  var SCALE = [1, 1.25, 1.5, 2, 2.5, 3, 4];
  function chime(tier) {
    if (!ok()) return;
    var t = ctx.currentTime + 0.02;
    var n = tier >= 3 ? 7 : tier === 2 ? 5 : tier === 1 ? 3 : 2;
    for (var i = 0; i < n; i++) {
      var tt = t + i * (tier >= 3 ? 0.07 : 0.06);
      tone(tt, 784 * SCALE[i], 'sine', tier === 0 ? 0.07 : 0.12, tier >= 3 ? 1.6 : 0.9);
      tone(tt, 784 * SCALE[i] * 2.01, 'sine', 0.035, 0.5);
    }
  }

  // 史诗/隐藏前的蓄力：上升的噪声 + 心跳低音
  function riser(dur, tier) {
    if (!ok()) return;
    var t = ctx.currentTime + 0.01;
    var n = noise(t, dur, 'bandpass', 300, 2, 0.001);
    n.g.gain.cancelScheduledValues(t);
    n.g.gain.setValueAtTime(0.0001, t);
    n.g.gain.exponentialRampToValueAtTime(tier >= 3 ? 0.45 : 0.3, t + dur);
    n.g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.05);
    n.f.frequency.setValueAtTime(300, t);
    n.f.frequency.exponentialRampToValueAtTime(5000, t + dur);
    var beats = tier >= 3 ? 4 : 3;
    for (var i = 0; i < beats; i++) {
      var bt = t + (dur / beats) * i;
      tone(bt, 58, 'sine', 0.35, 0.22);
    }
    duck(dur + 1.6);
  }

  // 史诗 / 隐藏的爆点：低频冲击 + 和弦齐鸣 + 闪烁高音
  function boom(tier) {
    if (!ok()) return;
    var t = ctx.currentTime + 0.005;
    var o = tone(t, 90, 'sine', 0.6, 0.9);
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.6);
    noise(t, 0.6, 'lowpass', 1800, 0.7, 0.35);
    var chord = tier >= 3 ? [523, 659, 784, 1047, 1319, 1568] : [523, 659, 784, 1047];
    chord.forEach(function (f, i) {
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(800, t);
      lp.frequency.exponentialRampToValueAtTime(5000, t + 0.25);
      lp.connect(sfxBus);
      tone(t + i * 0.015, f, 'sawtooth', 0.045, 1.6, lp, 0.02);
      tone(t + i * 0.015, f * 1.005, 'triangle', 0.05, 1.8, lp, 0.02);
    });
    for (var k = 0; k < (tier >= 3 ? 14 : 8); k++) {
      tone(t + 0.15 + k * 0.06, 1568 * SCALE[k % 7], 'sine', 0.05, 0.5);
    }
  }

  function tap() {
    if (!ok()) return;
    tone(ctx.currentTime + 0.001, 1800, 'sine', 0.05, 0.04);
  }

  function coin() {
    if (!ok()) return;
    var t = ctx.currentTime + 0.01;
    tone(t, 1318, 'square', 0.03, 0.08);
    tone(t + 0.07, 1975, 'square', 0.03, 0.18);
  }

  // 卖出时每颗珠子入账的“叮”
  function coinTick(i) {
    if (!ok()) return;
    var t = ctx.currentTime + 0.002;
    var f = 1760 * Math.pow(2, Math.min(i, 12) / 24);
    tone(t, f, 'sine', 0.08, 0.18);
    tone(t, f * 1.5, 'sine', 0.035, 0.12);
  }

  function cashout() {
    if (!ok()) return;
    var t = ctx.currentTime + 0.02;
    [1047, 1319, 1568, 2093].forEach(function (f, i) {
      tone(t + i * 0.07, f, 'triangle', 0.08, 0.5);
    });
    noise(t + 0.25, 0.4, 'highpass', 6000, 0.5, 0.06);
  }

  // ---------------- 背景音乐：八音盒 + 铺底和弦，76 BPM 循环 ----------------
  var delay = null;
  function buildMusicFx() {
    delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.395;
    var fb = ctx.createGain();
    fb.gain.value = 0.32;
    var wet = ctx.createGain();
    wet.gain.value = 0.3;
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    delay.connect(lp);
    lp.connect(fb);
    fb.connect(delay);
    lp.connect(wet);
    wet.connect(musicDuck);
  }

  function mtof(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }
  // 三种曲风：0 八音盒 / 1 钢琴夜曲 / 2 空灵水晶
  var STYLES = [
    { bpm: 76, prog: [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]] },
    { bpm: 62, prog: [[57, 60, 64, 67], [53, 57, 60, 64], [48, 52, 55, 59], [55, 59, 62, 65]] },
    { bpm: 68, prog: [[50, 57, 62, 64, 69], [47, 54, 59, 62, 66], [43, 50, 55, 59, 62], [45, 52, 57, 61, 64]] },
    // 3 跑酷节拍：快节奏，底鼓 + 踩镲 + 贝斯 + 琶音
    { bpm: 124, prog: [[57, 60, 64, 69], [53, 57, 60, 65], [48, 52, 55, 60], [55, 59, 62, 67]] }
  ];
  var style = 0;
  var PROG = STYLES[0].prog;
  var EIGHTH = 60 / STYLES[0].bpm / 2;
  var timer = 0;
  var nextT = 0;
  var step = 0;
  var playing = false;

  function pad(t, notes, dur) {
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    lp.connect(musicDuck);
    notes.forEach(function (m) {
      [-6, 6].forEach(function (cents) {
        var o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = mtof(m);
        o.detune.value = cents;
        var g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.05, t + 0.9);
        g.gain.setValueAtTime(0.05, t + dur - 0.6);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.4);
        o.connect(g);
        g.connect(lp);
        o.start(t);
        o.stop(t + dur + 0.5);
      });
    });
  }

  function box(t, m, vel) {
    var f = mtof(m);
    [1, 3.01, 5.4].forEach(function (mul, i) {
      var o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * mul;
      var g = ctx.createGain();
      var peak = vel * [0.11, 0.025, 0.012][i];
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + [1.2, 0.35, 0.18][i]);
      o.connect(g);
      g.connect(musicDuck);
      g.connect(delay);
      o.start(t);
      o.stop(t + 1.3);
    });
  }

  function bass(t, m) {
    var o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = mtof(m - 12);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.09, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    o.connect(g);
    g.connect(musicDuck);
    o.start(t);
    o.stop(t + 1.2);
  }

  // 钢琴音色：三角波 + 正弦泛音，快速衰减
  function piano(t, m, vel, dur) {
    var f = mtof(m);
    [[1, 'triangle', 0.09], [2, 'sine', 0.025], [3, 'sine', 0.01]].forEach(function (h) {
      var o = ctx.createOscillator();
      o.type = h[1];
      o.frequency.value = f * h[0];
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(h[2] * vel, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 1.8));
      o.connect(g);
      g.connect(musicDuck);
      g.connect(delay);
      o.start(t);
      o.stop(t + (dur || 1.8) + 0.05);
    });
  }

  // 水晶钟：高音长衰减，多走回声
  function bell(t, m, vel) {
    var f = mtof(m);
    [[1, 0.06, 3.0], [2.76, 0.02, 1.2], [5.4, 0.008, 0.6]].forEach(function (h) {
      var o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * h[0];
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(h[1] * vel, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + h[2]);
      o.connect(g);
      g.connect(delay);
      g.connect(musicDuck);
      o.start(t);
      o.stop(t + h[2] + 0.05);
    });
  }

  var ARP = [0, 2, 1, 3, 2, 1, 3, 2];
  function kick(t) {
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.18);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    o.connect(g);
    g.connect(musicDuck);
    o.start(t);
    o.stop(t + 0.3);
  }
  function hat(t, open) {
    noise(t, open ? 0.12 : 0.04, 'highpass', 7000, 0.7, open ? 0.12 : 0.08, musicDuck);
  }
  function scheduleStep(t, s) {
    var bar = Math.floor(s / 8) % 4;
    var inBar = s % 8;
    var chord = PROG[bar];
    if (style === 3) {
      runStep(t, s, bar, inBar, chord);
      return;
    }
    if (style === 1) {
      // 钢琴夜曲：左手分解和弦，右手稀疏旋律
      piano(t, chord[[0, 2, 1, 2, 0, 2, 1, 3][inBar]] - 12, 0.75, 1.6);
      if ((inBar === 0 || inBar === 3 || inBar === 6) && Math.random() > 0.25) {
        piano(t, chord[Math.floor(Math.random() * chord.length)] + 12, 0.9, 2.4);
      }
      return;
    }
    if (style === 2) {
      // 空灵水晶：长铺底 + 随机五声音阶水晶钟，无低音
      if (inBar === 0) pad(t, chord, EIGHTH * 8);
      if (Math.random() < 0.38) {
        var penta = [0, 2, 4, 7, 9];
        bell(t, 74 + penta[Math.floor(Math.random() * 5)] + (Math.random() < 0.3 ? 12 : 0), 0.9);
      }
      return;
    }
    if (inBar === 0) {
      pad(t, chord, EIGHTH * 8);
      bass(t, chord[0]);
    }
    if (inBar === 4) bass(t, chord[2]);
    // 八音盒：和弦音高八度琶音，偶尔休止或跳到上方装饰音
    if (Math.random() > 0.18) {
      var note = chord[ARP[inBar]] + 12;
      if (Math.random() < 0.15) note += 12;
      box(t, note, 0.7 + Math.random() * 0.3);
    }
  }

  // ===== 跑酷音乐分段：跑得越远越燃（换速度、加乐器、升调、加国风旋律） =====
  // 段位在小节开头才切换，听起来是自然推进而不是硬切
  var LEVELS = [
    { bpm: 112, tr: 0 }, // 0 热身：底鼓 + 轻踩镲 + 稀疏琶音
    { bpm: 120, tr: 0 }, // 1 起跑：加军鼓、八分贝斯
    { bpm: 128, tr: 2 }, // 2 加速：十六分踩镲、八度贝斯、升 2 个半音
    { bpm: 136, tr: 3 }, // 3 国风：古筝五声旋律 + 每 4 小节加花
    { bpm: 144, tr: 5 } // 4 冲刺：双踩、升调、每 8 小节上行扫音
  ];
  var level = 0;
  var pendingLevel = -1;
  // 曲目：同一段位里换和弦进行 + 新旋律，长跑也一直有新鲜感
  var SONGS = [
    [[57, 60, 64, 69], [53, 57, 60, 65], [48, 52, 55, 60], [55, 59, 62, 67]], // Am F C G
    [[50, 53, 57, 62], [46, 50, 53, 58], [48, 52, 55, 60], [45, 49, 52, 57]], // Dm Bb C A
    [[52, 55, 59, 64], [48, 52, 55, 60], [50, 54, 57, 62], [47, 50, 54, 59]], // Em C D Bm
    [[53, 57, 60, 65], [55, 59, 62, 67], [52, 55, 59, 64], [57, 60, 64, 69]] // F G Em Am
  ];
  var song = 0;
  var pendingSong = -1;
  var motif = [];
  function makeMotif() {
    // 五声音阶小动机：两小节 16 个八分音符，固定下来反复出现，好记
    var penta = [0, 2, 4, 7, 9, 12, 14];
    motif = [];
    var idx = 2;
    for (var i = 0; i < 16; i++) {
      if (i % 4 === 3 && Math.random() < 0.5) {
        motif.push(null);
        continue;
      }
      idx = Math.max(0, Math.min(penta.length - 1, idx + [-2, -1, 1, 1, 2][Math.floor(Math.random() * 5)]));
      motif.push(penta[idx]);
    }
  }
  makeMotif();
  // 古筝拨弦：快起音、带一点滑音的短衰减
  function zheng(t, m, vel) {
    var f = mtof(m);
    [[1, 'triangle', 0.08], [2, 'sine', 0.03], [3.01, 'sine', 0.012]].forEach(function (h) {
      var o = ctx.createOscillator();
      o.type = h[1];
      o.frequency.setValueAtTime(f * h[0] * 1.015, t);
      o.frequency.exponentialRampToValueAtTime(f * h[0], t + 0.05);
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(h[2] * vel, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
      o.connect(g);
      g.connect(musicDuck);
      g.connect(delay);
      o.start(t);
      o.stop(t + 0.75);
    });
  }
  function snare(t, v) {
    noise(t, 0.1, 'bandpass', 1800, 0.8, 0.2 * (v || 1), musicDuck);
  }
  function sweep(t) {
    var o = ctx.createOscillator();
    o.type = 'sawtooth';
    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(400, t);
    lp.frequency.exponentialRampToValueAtTime(5000, t + EIGHTH * 8);
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(440, t + EIGHTH * 8);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.03, t + EIGHTH * 7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + EIGHTH * 8);
    o.connect(lp);
    lp.connect(g);
    g.connect(musicDuck);
    o.start(t);
    o.stop(t + EIGHTH * 8 + 0.05);
  }
  function runStep(t, s, bar, inBar, chord) {
    if (inBar === 0 && pendingLevel >= 0) {
      level = pendingLevel;
      pendingLevel = -1;
      EIGHTH = 60 / LEVELS[level].bpm / 2;
      if (level >= 3) makeMotif();
    }
    if (inBar === 0 && bar === 0 && pendingSong >= 0) {
      song = pendingSong;
      pendingSong = -1;
      PROG = SONGS[song % SONGS.length];
      chord = PROG[bar];
      makeMotif();
    }
    var L = level;
    var tr = LEVELS[L].tr;
    var bar16 = Math.floor(s / 8) % 16;
    // 鼓
    if (inBar === 0 || inBar === 4) kick(t);
    if (L >= 4 && (inBar === 3 || inBar === 7) && bar === 3) kick(t);
    if (L >= 1 && (inBar === 2 || inBar === 6)) snare(t);
    if (L >= 3 && bar === 3 && inBar >= 5) snare(t, 0.6); // 每 4 小节加花
    if (L === 0) {
      if (inBar % 2 === 1) hat(t, false);
    } else {
      hat(t, inBar === 7);
      if (L >= 2) hat(t + EIGHTH / 2, false);
    }
    // 贝斯
    if (L === 0) {
      if (inBar === 0) bass(t, chord[0] + tr);
    } else if (inBar % 2 === 0 || inBar === 3) {
      bass(t, chord[0] + tr + (L >= 2 && inBar === 6 ? 12 : 0));
    }
    // 琶音
    var arpP = L === 0 ? 0.45 : 0.75;
    if (Math.random() < arpP) box(t, chord[[0, 1, 2, 3, 2, 1, 3, 2][inBar]] + 12 + tr, L >= 2 ? 0.45 : 0.55);
    // 国风旋律（古筝五声）
    if (L >= 3) {
      var n = motif[(Math.floor(s / 8) % 2) * 8 + inBar];
      if (n !== null && n !== undefined) zheng(t, 69 + tr + n, 0.9);
    }
    if (L >= 4 && bar16 === 7 && inBar === 0) sweep(t);
  }
  function setSong(n) {
    pendingSong = Math.max(0, n | 0);
  }
  function setLevel(n) {
    n = Math.max(0, Math.min(LEVELS.length - 1, n | 0));
    if (n === level && pendingLevel < 0) return;
    pendingLevel = n;
  }

  function pump() {
    if (!ctx || !playing) return;
    while (nextT < ctx.currentTime + 0.25) {
      scheduleStep(nextT, step);
      nextT += EIGHTH;
      step++;
    }
  }

  function startMusic() {
    if (!ctx || playing) return;
    playing = true;
    nextT = ctx.currentTime + 0.1;
    timer = setInterval(pump, 60);
    pump();
  }

  function stopMusic() {
    playing = false;
    if (timer) clearInterval(timer);
    timer = 0;
  }

  function setStyle(i) {
    if ((i | 0) === style) return; // 同一曲风不重置（跑动中改设置不会把音乐段位打回去）
    style = Math.max(0, Math.min(STYLES.length - 1, i | 0));
    PROG = STYLES[style].prog;
    EIGHTH = 60 / STYLES[style].bpm / 2;
    if (style === 3) {
      level = 0;
      pendingLevel = -1;
      song = 0;
      pendingSong = -1;
      PROG = SONGS[0];
      EIGHTH = 60 / LEVELS[0].bpm / 2;
    }
    step = 0;
    if (ctx) nextT = Math.max(nextT, ctx.currentTime + 0.15);
  }

  function setMusicVolume(v) {
    musicVol = Math.max(0, Math.min(1, v));
    if (ctx && musicOn) {
      var t = ctx.currentTime;
      musicBus.gain.cancelScheduledValues(t);
      musicBus.gain.setValueAtTime(musicBus.gain.value, t);
      musicBus.gain.linearRampToValueAtTime(MUSIC_LEVEL * 2 * musicVol, t + 0.15);
    }
  }
  function setSfxVolume(v) {
    sfxVol = Math.max(0, Math.min(1, v));
    if (sfxBus) sfxBus.gain.value = 0.9 * sfxVol;
  }

  // 大揭晓时把音乐压低，之后慢慢回来
  function duck(sec) {
    if (!ctx || !musicDuck) return;
    var t = ctx.currentTime;
    musicDuck.gain.cancelScheduledValues(t);
    musicDuck.gain.setValueAtTime(musicDuck.gain.value, t);
    musicDuck.gain.linearRampToValueAtTime(0.2, t + 0.3);
    musicDuck.gain.setValueAtTime(0.2, t + sec);
    musicDuck.gain.linearRampToValueAtTime(1, t + sec + 1.5);
  }

  function setMusic(on) {
    musicOn = !!on;
    if (!ctx) return;
    var t = ctx.currentTime;
    musicBus.gain.cancelScheduledValues(t);
    musicBus.gain.setValueAtTime(musicBus.gain.value, t);
    musicBus.gain.linearRampToValueAtTime(musicOn ? MUSIC_LEVEL * 2 * musicVol : 0, t + 0.4);
    if (musicOn) startMusic();
    else setTimeout(function () {
      if (!musicOn) stopMusic();
    }, 500);
  }

  // 页面隐藏时暂停整个音频
  function suspend() {
    stopMusic();
    if (ctx && ctx.state === 'running' && typeof ctx.suspend === 'function') ctx.suspend().catch(function () {});
  }
  // 页面回来、或者被系统朗读打断（iOS 上状态会变成 interrupted / suspended）后恢复
  function resume() {
    if (!ctx) return;
    if (ctx.state !== 'running' && ctx.state !== 'closed' && typeof ctx.resume === 'function') ctx.resume().catch(function () {});
    if (musicOn) startMusic();
  }

  // 通用短音（游戏音效用，走音效总线，受音效音量控制）
  function beep(freq, dur, type, vol, delay, slide) {
    if (!ok()) return;
    var t = ctx.currentTime + (delay || 0);
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol || 0.15, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(sfxBus);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  // 朗读时把音乐压低，读完恢复
  function duckHold(on) {
    if (!ctx || !musicDuck) return;
    var t = ctx.currentTime;
    musicDuck.gain.cancelScheduledValues(t);
    musicDuck.gain.setValueAtTime(musicDuck.gain.value, t);
    musicDuck.gain.linearRampToValueAtTime(on ? 0.25 : 1, t + 0.3);
  }

  // ---- 预生成的朗读音频（base64 mp3 内嵌在 JS 里，离线播放） ----
  function b64buf(b64) {
    var bin = atob(b64);
    var u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }
  function stopVoice() {
    if (voiceSrc) {
      try {
        voiceSrc.onended = null;
        voiceSrc.stop();
      } catch (e) {}
      voiceSrc = null;
    }
    duckHold(false);
  }
  // 播放一条朗读；cb(true) 表示开始播放并返回时长，cb(false) 表示失败（调用方可退回系统朗读）
  function playVoice(key, b64, cb) {
    if (!ensure() || !b64) {
      if (cb) cb(false);
      return;
    }
    function go(buf) {
      stopVoice();
      var src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(voiceBus);
      src.onended = function () {
        if (voiceSrc === src) {
          voiceSrc = null;
          duckHold(false);
        }
      };
      duckHold(true);
      src.start();
      voiceSrc = src;
      voiceEnd = ctx.currentTime + buf.duration;
      if (cb) cb(true, buf.duration);
    }
    if (voiceCache[key]) return go(voiceCache[key]);
    try {
      var p = ctx.decodeAudioData(b64buf(b64), function (buf) {
        voiceCache[key] = buf;
        go(buf);
      }, function () {
        if (cb) cb(false);
      });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {
      if (cb) cb(false);
    }
  }
  function setVoiceVolume(v) {
    voiceVol = Math.max(0, Math.min(1, v));
    if (voiceBus) voiceBus.gain.value = voiceVol;
  }

  window.Sound = {
    playVoice: playVoice,
    stopVoice: stopVoice,
    voicePlaying: function () {
      return !!voiceSrc;
    },
    // 当前朗读还剩几秒
    voiceRemaining: function () {
      return voiceSrc && ctx ? Math.max(0, voiceEnd - ctx.currentTime) : 0;
    },
    setVoiceVolume: setVoiceVolume,
    debug: function () {
      return { ctx: ctx ? ctx.state : 'none', playing: playing, musicOn: musicOn, style: style, gain: musicBus ? musicBus.gain.value : -1, duck: musicDuck ? musicDuck.gain.value : -1 };
    },
    beep: beep,
    duckHold: duckHold,
    unlock: ensure,
    clack: clack,
    rip: rip,
    rattle: rattle,
    chime: chime,
    riser: riser,
    boom: boom,
    tap: tap,
    coin: coin,
    coinTick: coinTick,
    cashout: cashout,
    duck: duck,
    setMusic: setMusic,
    musicOn: function () {
      return musicOn;
    },
    setStyle: setStyle,
    setLevel: setLevel,
    setSong: setSong,
    song: function () {
      return song;
    },
    level: function () {
      return level;
    },
    setMusicVolume: setMusicVolume,
    setSfxVolume: setSfxVolume,
    setSfx: function (on) {
      sfxOn = !!on;
    },
    sfxOn: function () {
      return sfxOn;
    },
    suspend: suspend,
    resume: resume
  };
})();
