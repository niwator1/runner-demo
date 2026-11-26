/* 跑酷背书（原型）：三道跑酷 + 答题门。
 * 读题设计：门靠近时进入慢动作，题目和三个选项以大字贴在屏幕底部，左中右对应三条跑道。
 * 每个记忆单位单独统计胜率，按「不熟 + 重要」加权推送到门上。 */
(function () {
  'use strict';
  // flex gap 检测（Chrome 84+ / iOS 14.5+ 才支持），不支持时用 CSS 外边距兜底
  (function () {
    try {
      var d = document.createElement('div');
      d.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden';
      d.appendChild(document.createElement('div'));
      d.appendChild(document.createElement('div'));
      document.body.appendChild(d);
      var ok = d.scrollHeight === 1;
      document.body.removeChild(d);
      if (!ok) document.documentElement.className += ' nogap';
    } catch (e) {}
  })();

  var P = window.Platform;
  var C = window.Content;
  var SAVE_KEY = 'szpk_v1';
  var SHOW_AT = 80; // 门前多远出题
  var SLOW_AT = 44; // 门前多远进入慢动作
  var DEBUG = /debug/.test(location.hash);

  function $(id) {
    return document.getElementById(id);
  }
  var cv = $('cv');
  var glc = $('gl');
  var use3d = false;
  var W3 = null; // 3D 模块在首页显示后再加载（见 boot）
  var ctx = cv.getContext('2d');
  var ui = {};
  ['hud', 'hearts', 'dist', 'coins', 'perkBadges', 'quiz', 'qPrompt', 'qo0', 'qo1', 'qo2', 'flash', 'toast', 'home', 'homeStats', 'startBtn', 'dexBtn',
    'perk', 'perkList', 'over', 'overSum', 'overList', 'againBtn', 'homeBtn', 'dex', 'dexList', 'dexClose', 'vig', 'courseChips', 'fps', 'prog', 'progBar', 'pop', 'popBig', 'popSmall', 'qTag', 'settings', 'setMusic', 'setMusicVol', 'setSfxVol', 'setTts', 'setTtsVol', 'ttsRow', 'ttsVolRow', 'ttsNote', 'setClose', 'setBtn', 'pauseSetBtn', 'overTitle', 'qMusic', 'qTts', 'courseName', 'pauseBtn', 'pause', 'pauseSum', 'resumeBtn', 'endBtn', 'quitBtn', 'shelf', 'pickCard', 'rankBtn', 'book', 'bookHead', 'tocList', 'lvList', 'modeList', 'bookGo', 'bookBack', 'bookReset', 'rank', 'rankTabs', 'rankPeriods', 'rankMine', 'rankList', 'rankClose', 'guessBtn', 'overHint', 'zoneTag', 'cloudRow', 'cloudStat', 'mileTag', 'finishBtn', 'overCheer', 'oRankTabs', 'oRankPeriods', 'oRankMine', 'oRankList', 'footBody', 'orderList', 'footBtn', 'footScr', 'footScrBody', 'footClose', 'shareOpen', 'shareSheet', 'shareImg', 'shareTip', 'shareClose', 'qMod', 'qDist', 'tut', 'tutCard', 'tutStep', 'tutText', 'tutGes', 'tutBtn', 'tutSkip', 'setTut', 'sndAsk', 'sndTts', 'sndTtsRow', 'sndSnd', 'sndGo', 'dexSort'].forEach(function (k) {
    ui[k] = $(k);
  });

  // ---------------- 存档与胜率 ----------------
  // mode：grow = 积累模式（答对就收进「已掌握」，以后不再出；可标记「没把握」放回去）；free = 自由练习（全部题都出）
  var save = { v: 2, stats: {}, done: {}, history: [], rankSeen: {}, order: 'tier', mode: 'grow', best: 0, totalDist: 0, coins: 0, runs: 0, course: '全部', chapters: [], level: 1, settings: { music: false, musicVol: 0.6, sfxVol: 0, tts: false, ttsVol: 1 } }; // 1.0.4 起新玩家默认静音、不朗读（新手引导里可以打开）；老存档保留自己的设置
  function persistLocal() {
    if (P && P.save) P.save(SAVE_KEY, save);
  }
  // 有改动的保存：记时间戳，标记云端待同步
  function persist() {
    save.ts = Date.now();
    if (typeof cloud !== 'undefined') cloud.dirty = true;
    persistLocal();
  }
  function stat(id) {
    return save.stats[id] || (save.stats[id] = { n: 0, c: 0, last: 0, streak: 0 });
  }
  // 胜率：答对率（带先验） × 遗忘衰减；连对越多，衰减越慢
  function mastery(id) {
    var s = save.stats[id];
    if (!s || !s.n) return 0;
    var p = (s.c + 1) / (s.n + 2);
    var days = (Date.now() - s.last) / 86400000;
    return p * Math.exp(-days / (2 + s.streak * 2));
  }
  function rateText(id) {
    var s = save.stats[id];
    if (!s || !s.n) return '未遇到';
    return Math.round((s.c / s.n) * 100) + '%';
  }
  // ===== 错题按遗忘规律跨轮重现 =====
  // 第几轮 = save.runs（每次开跑 +1）。stage：1 = 答错，下一轮再考；2 = 错题重做答对了，隔一轮再复查；复查也对 = 掌握
  var GAP_WRONG = 1; // 答错 → 下 1 轮再出
  var GAP_CHECK = 2; // 重做答对 → 下 2 轮再复查
  function stageOf(id) {
    var s = save.stats[id];
    if (!s || !s.n) return 0;
    if (s.stage) return s.stage;
    return s.streak === 0 ? 1 : 0; // 旧存档：答错过且没答对 = 待重做
  }
  function dueOf(id) {
    var s = save.stats[id];
    return (s && s.due) || 0;
  }
  function record(unit, ok) {
    var s = stat(unit.id);
    var st = stageOf(unit.id);
    s.n++;
    if (ok) {
      s.c++;
      s.streak++;
      if (st === 1) {
        s.stage = 2;
        s.due = save.runs + GAP_CHECK;
      } else s.stage = 0;
    } else {
      s.streak = 0;
      s.stage = 1;
      s.due = save.runs + GAP_WRONG;
    }
    s.last = Date.now();
    run.seen[unit.id] = true;
    persist();
  }
  // ===== 本局题目队列 =====
  // 开局按「历史错题（错得多的在前）→ 没见过的题 → 答对过的题（胜率低的在前）」排好；
  // 本局答错的题插回到 3 道之后重做，直到答对；队列清空 = 本轮全部答完，通关结束。
  function scopeUnits() {
    var all = C.UNITS.filter(function (u) {
      if (save.course && save.course !== '全部' && u.group.course !== save.course) return false;
      if ((u.group.tier || 2) < (save.level || 1)) return false;
      return chapterOn(u.group.chapter);
    });
    return all.length ? all : C.UNITS;
  }
  // 复习的章节：可多选；空数组 = 全书
  function chapterOn(ch) {
    return !save.chapters.length || save.chapters.indexOf(ch) >= 0;
  }
  function doneCount(units) {
    return units.filter(function (u) {
      return save.done[u.id];
    }).length;
  }
  function totalDone() {
    return C.UNITS.filter(function (u) {
      return save.done[u.id];
    }).length;
  }
  function kindOf(u) {
    var s = save.stats[u.id];
    if (!s || !s.n) return 'new';
    var st = stageOf(u.id);
    if (st === 1) return 'wrong';
    if (st === 2) return 'check';
    return 'review';
  }
  // 还没到时间（下 n 轮才出）的错题
  // 首页 / 目录页预览：下一局是第 save.runs + 1 轮
  function nextRoundInfo() {
    var q = buildQueue(save.runs + 1);
    var sc = scopeUnits();
    var later = sc.filter(function (u) {
      return !(save.mode === 'grow' && save.done[u.id]) && stageOf(u.id) > 0 && dueOf(u.id) > save.runs + 1;
    });
    return { n: q.length, later: q.indexOf(later[0]) >= 0 ? 0 : later.length };
  }
  // round：本轮的轮次（开跑时已经 +1）；预览题数时用 save.runs + 1
  function buildQueue(round) {
    var R = round === undefined ? save.runs : round;
    var wrong = [];
    var check = [];
    var fresh = [];
    var right = [];
    var later = [];
    shuffle(scopeUnits().slice()).forEach(function (u) {
      if (save.mode === 'grow' && save.done[u.id]) return; // 积累模式：已掌握的不再出
      var s = save.stats[u.id];
      var st = stageOf(u.id);
      if (st > 0 && dueOf(u.id) > R) later.push(u);
      else if (!s || !s.n) fresh.push(u);
      else if (st === 1) wrong.push(u);
      else if (st === 2) check.push(u);
      else right.push(u);
    });
    // 范围里只剩「还没到时间」的错题时，就不等了，直接拿来考（否则开不了局）
    if (!wrong.length && !check.length && !fresh.length && !right.length) {
      later.sort(function (a, b) {
        return dueOf(a.id) - dueOf(b.id);
      });
      return later;
    }
    var tier = function (u) {
      return u.group.tier || 2;
    };
    wrong.sort(function (a, b) {
      var sa = save.stats[a.id];
      var sb = save.stats[b.id];
      return tier(b) - tier(a) || sb.n - sb.c - (sa.n - sa.c);
    });
    fresh.sort(function (a, b) {
      return tier(b) - tier(a);
    });
    right.sort(function (a, b) {
      return tier(b) - tier(a) || mastery(a.id) - mastery(b.id);
    });
    check.sort(function (a, b) {
      return tier(b) - tier(a);
    });
    var q = wrong.concat(check, fresh, right);
    // 出题顺序：tier = 错题优先 + 重要度优先（默认）；chapter = 按教材章节从前往后；random = 完全随机
    if (save.order === 'random') return shuffle(q);
    if (save.order === 'chapter') {
      var gi = {};
      C.GROUPS.forEach(function (g, i) {
        gi[g.id] = i;
      });
      var bi = {};
      books().forEach(function (b, i) {
        bi[b] = i;
      });
      var cat = function (u) {
        return wrong.indexOf(u) >= 0 ? 0 : check.indexOf(u) >= 0 ? 1 : fresh.indexOf(u) >= 0 ? 2 : 3;
      };
      var O = C.ORDER || gi;
      // 按章节 = 按课本顺序：同一章里先出错题 / 待复查，再按教材正文的先后
      return q.slice().sort(function (a, b) {
        return (bi[a.group.course] || 0) - (bi[b.group.course] || 0) || a.group.ch - b.group.ch || cat(a) - cat(b) || (O[a.group.id] || 0) - (O[b.group.id] || 0) || (a.idx || 0) - (b.idx || 0);
      });
    }
    return q;
  }
  function pickUnit() {
    var q = run.queue;
    if (!q.length) return null;
    var i = 0;
    while (i < q.length && i < 4 && q[i].group.id === run.lastGroup) i++;
    if (i >= q.length || i >= 4) i = 0;
    var u = q.splice(i, 1)[0];
    run.lastGroup = u.group.id;
    return u;
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }
  function makeQuestion() {
    var u = pickUnit();
    if (!u) return null;
    var wrong = shuffle(u.group.distract.slice()).slice(0, 2);
    var opts = shuffle([u.answer].concat(wrong));
    return { unit: u, opts: opts, correct: opts.indexOf(u.answer), kind: kindOf(u), tries: 1 };
  }

  // ---------------- 音效与音乐（复用晶屿的 audio.js：window.Sound） ----------------
  var Snd = window.Sound || null;
  function audio() {
    if (Snd) Snd.unlock();
  }
  function beep(freq, dur, type, vol, delay, slide) {
    if (Snd) Snd.beep(freq, dur, type, vol, delay, slide);
  }
  var SFX = {
    coin: function () {
      beep(1320, 0.08, 'square', 0.05);
      beep(1760, 0.1, 'square', 0.05, 0.05);
    },
    good: function (combo) {
      // 连对越多，音越高
      var up = Math.pow(2, Math.min(12, (combo || 1) - 1) / 12);
      [660, 830, 990, 1320].forEach(function (f, i) {
        beep(f * up, 0.14, 'triangle', 0.14, i * 0.06);
      });
    },
    combo: function () {
      [880, 1108, 1320, 1760, 2217].forEach(function (f, i) {
        beep(f, 0.18, 'square', 0.06, 0.25 + i * 0.05);
      });
    },
    bad: function () {
      beep(180, 0.35, 'sawtooth', 0.12, 0, 90);
    },
    jump: function () {
      beep(300, 0.18, 'sine', 0.08, 0, 700);
    },
    roll: function () {
      beep(500, 0.15, 'sine', 0.06, 0, 200);
    },
    horn: function () {
      beep(220, 0.5, 'sawtooth', 0.06);
      beep(277, 0.5, 'sawtooth', 0.05);
    },
    crash: function () {
      beep(120, 0.4, 'square', 0.12, 0, 50);
    },
    lane: function () {
      beep(520, 0.05, 'sine', 0.04);
    }
  };

  // ---------------- 朗读（系统语音合成；不支持的设备自动隐藏开关） ----------------
  var TTS_OK = !!(window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function');
  var zhVoice = null;
  // 优先挑系统里比较自然的中文声音（iOS 的增强版/高级版、常见的普通话女声）
  var NICE = /(enhanced|premium|高级|优化|siri|tingting|ting-ting|婷婷|yu-shu|语舒|meijia|美佳|xiaoxiao|晓晓|xiaoyi|晓伊|yunxi|云希)/i;
  function pickVoice() {
    if (!TTS_OK || zhVoice) return zhVoice;
    try {
      var vs = (window.speechSynthesis.getVoices() || []).filter(function (v) {
        return /zh[-_]?CN|cmn|普通话/i.test(v.lang + ' ' + v.name) && !/HK|TW|粤|台/i.test(v.lang + ' ' + v.name);
      });
      vs.sort(function (a, b) {
        return (NICE.test(b.name) ? 2 : 0) + (b.localService ? 1 : 0) - ((NICE.test(a.name) ? 2 : 0) + (a.localService ? 1 : 0));
      });
      zhVoice = vs[0] || null;
    } catch (e) {}
    return zhVoice;
  }
  if (TTS_OK && window.speechSynthesis.addEventListener) {
    try {
      window.speechSynthesis.addEventListener('voiceschanged', function () {
        zhVoice = null;
        pickVoice();
      });
    } catch (e) {}
  }
  var speakTimer = 0;
  var sysSpeechEnd = 0;
  // 系统朗读的时长估算（正常语速约每秒 4 个字）
  function estSpeech(text) {
    return 0.6 + text.replace(/[，。：、；！？\s]/g, '').length * 0.26;
  }
  function lineOf(u) {
    return u.prompt.replace('（之一）', '') + '：' + u.group.answers.join('、') + '。';
  }
  // 这一题朗读要多久（秒）：有内嵌音频用真实时长，否则按字数估
  function voiceSecOf(u) {
    if (!save.settings.tts) return 0;
    var d = window.VOICE_DUR && window.VOICE_DUR[u.group.id];
    return d || (TTS_OK ? estSpeech(lineOf(u)) : 0);
  }
  function speechRemaining() {
    if (Snd && Snd.voicePlaying && Snd.voicePlaying()) return Snd.voiceRemaining();
    if (speaking()) return Math.max(0.3, (sysSpeechEnd - Date.now()) / 1000);
    return 0;
  }
  function speaking() {
    if (voiceWait) return true;
    if (Snd && Snd.voicePlaying && Snd.voicePlaying()) return true;
    try {
      return TTS_OK && window.speechSynthesis.speaking;
    } catch (e) {
      return false;
    }
  }
  function stopSpeak() {
    voiceWait = null; // 还在等音频包加载的那条也不再播
    if (Snd && Snd.stopVoice) Snd.stopVoice();
    if (!TTS_OK) return;
    try {
      window.speechSynthesis.cancel();
    } catch (e) {}
    if (Snd) {
      Snd.duckHold(false);
      Snd.resume();
    }
  }
  // ===== 包内脚本按需加载（同源 <script src>）=====
  var scriptState = {};
  function loadScript(src) {
    if (scriptState[src]) return scriptState[src];
    scriptState[src] = new Promise(function (resolve) {
      var el = document.createElement('script');
      el.src = src;
      el.async = false;
      el.onload = function () {
        resolve(true);
      };
      el.onerror = function () {
        resolve(false);
      };
      document.body.appendChild(el);
    });
    return scriptState[src];
  }
  // 朗读音频按章节分包：先加载当前复习范围的章节，其余的空闲时慢慢加载
  var HAS_VOICE = !!window.VOICE_DUR;
  // 朗读分包文件名：马原 ch0~ch7，思修 sf0~sf6（content 里的 vf）
  function vfOf(g) {
    return g.vf || 'ch' + g.ch;
  }
  function voiceSrc(vf) {
    return './assets/voice/' + vf + '.js';
  }
  function loadVoiceCh(ch) {
    return loadScript(voiceSrc(ch));
  }
  function voiceChapters() {
    var chs = [];
    scopeUnits().forEach(function (u) {
      if (chs.indexOf(vfOf(u.group)) < 0) chs.push(vfOf(u.group));
    });
    C.GROUPS.forEach(function (g) {
      if (chs.indexOf(vfOf(g)) < 0) chs.push(vfOf(g));
    });
    return chs;
  }
  var voiceQueueBusy = false;
  function pumpVoice() {
    if (voiceQueueBusy || !HAS_VOICE) return;
    var next = voiceChapters().filter(function (ch) {
      return !scriptState[voiceSrc(ch)];
    })[0];
    if (next === undefined) return;
    voiceQueueBusy = true;
    loadVoiceCh(next).then(function () {
      voiceQueueBusy = false;
      setTimeout(pumpVoice, mode === 'run' ? 1500 : 120);
    });
  }
  var voiceWait = null; // 这条音频所在章节还没加载完：先挂起，加载好立刻播（期间算「正在朗读」，下一题会等）
  // 先播内嵌音频（离线、自然）；没有这条或播放失败，再用系统朗读
  function speakUnit(u) {
    if (!save.settings.tts) return;
    var key = u.group.id;
    var V = window.VOICE || {};
    if (Snd && V[key]) {
      Snd.setVoiceVolume(save.settings.ttsVol);
      Snd.playVoice(key, V[key], function (ok) {
        if (!ok) speak(lineOf(u));
      });
      return;
    }
    if (Snd && HAS_VOICE && window.VOICE_DUR[key]) {
      var w = (voiceWait = { u: u, t: Date.now() });
      loadVoiceCh(vfOf(u.group)).then(function () {
        if (voiceWait !== w) return;
        voiceWait = null;
        if (Date.now() - w.t < 5000 && (window.VOICE || {})[key] && mode !== 'home') speakUnit(u);
      });
      setTimeout(function () {
        if (voiceWait === w) voiceWait = null;
      }, 5000);
      return;
    }
    speak(lineOf(u));
  }
  function speak(text) {
    if (!TTS_OK || !save.settings.tts) return;
    try {
      var ss = window.speechSynthesis;
      ss.cancel();
      var u = new window.SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = 1;
      u.pitch = 1;
      u.volume = save.settings.ttsVol;
      var v = pickVoice();
      if (v) u.voice = v;
      var done = function () {
        clearTimeout(speakTimer);
        if (Snd) {
          Snd.duckHold(false);
          Snd.resume();
        }
      };
      u.onend = u.onerror = done;
      // 有些设备不发 onend：按字数估一个时长，到点也恢复音乐
      clearTimeout(speakTimer);
      speakTimer = setTimeout(done, 800 + estSpeech(text) * 1000);
      sysSpeechEnd = Date.now() + estSpeech(text) * 1000;
      if (Snd) Snd.duckHold(true);
      ss.speak(u);
    } catch (e) {}
  }

  // ---------------- 画布与投影 ----------------
  var W = 0;
  var H = 0;
  var DPR = 1;
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    cv.width = Math.round(W * DPR);
    cv.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  window.addEventListener('resize', function () {
    resize();
    if (use3d) W3.resize();
  });
  resize();

  var LANE_X = [-1.7, 0, 1.7];
  var CAM_BACK = 4.6;
  var CAM_Y = 3.0;
  var cam = { x: 0 };
  function F() {
    return Math.min(W * 0.82, H * 0.5);
  }
  function horizon() {
    return H * 0.34;
  }
  // 世界坐标 (x 左右, y 高度, z 前方距离) → 屏幕
  function proj(x, y, z) {
    var d = z + CAM_BACK;
    if (d < 0.3) d = 0.3;
    var s = F() / d;
    return { x: W / 2 + (x - cam.x) * s, y: horizon() + (CAM_Y - y) * s, s: s };
  }
  function poly(pts, fill) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  function shade(hex, k) {
    var n = parseInt(hex.slice(1), 16);
    var r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * k)));
    var g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * k)));
    var b = Math.min(255, Math.max(0, Math.round((n & 255) * k)));
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  // 立方体：画顶面、朝向镜头的侧面、正面
  function box(x0, x1, y0, y1, z0, z1, color) {
    if (z1 < -CAM_BACK + 0.4) return;
    z0 = Math.max(z0, -CAM_BACK + 0.4);
    var a = proj(x0, y1, z0);
    var b = proj(x1, y1, z0);
    var c = proj(x1, y1, z1);
    var d = proj(x0, y1, z1);
    if (y1 < CAM_Y) poly([a, b, c, d], shade(color, 1.18));
    if (x1 < cam.x) poly([proj(x1, y0, z0), proj(x1, y1, z0), proj(x1, y1, z1), proj(x1, y0, z1)], shade(color, 0.72));
    if (x0 > cam.x) poly([proj(x0, y0, z0), proj(x0, y1, z0), proj(x0, y1, z1), proj(x0, y0, z1)], shade(color, 0.72));
    poly([proj(x0, y0, z0), proj(x1, y0, z0), b, a], color);
  }

  // ---------------- 一局的状态 ----------------
  var mode = 'home';
  var run = null;
  var objs = [];
  var PERKS = [
    { id: 'shield', ico: '🛡️', name: '护盾', desc: '抵挡一次碰撞或答错', stack: true },
    { id: 'heart', ico: '❤️', name: '回血', desc: '生命 +1（最多 3）', stack: true },
    { id: 'slow', ico: '🐢', name: '慢读', desc: '门前慢动作更慢，读题更从容', stack: false },
    { id: 'hint', ico: '💡', name: '提示', desc: '接下来 3 道门划掉一个错误选项', stack: true },
    { id: 'magnet', ico: '🧲', name: '磁铁', desc: '自动吸走旁边跑道的金币', stack: false },
    { id: 'double', ico: '💰', name: '双倍金币', desc: '本局金币翻倍', stack: false },
    { id: 'jet', ico: '🚀', name: '飞行背包', desc: '起飞 6 秒，空中吃金币，无视障碍', stack: true, w: 2.5 },
    { id: 'shoe', ico: '👟', name: '超级跳', desc: '10 秒内跳得超高，能直接跳上车顶', stack: true, w: 2 }
  ];
  function newRun() {
    run = {
      travel: 0,
      speed: 14,
      hearts: 3,
      shield: 0,
      coins: 0,
      lane: 1,
      px: 0,
      py: 0,
      vy: 0,
      rollT: 0,
      invul: 0,
      genWz: 30,
      nextGateWz: 75,
      nextPerkWz: 180,
      perks: {},
      hints: 0,
      gate: null,
      slow: 1,
      safeLane: 1,
      chunkLog: [],
      restNext: false,
      jumpBuf: 0,
      rideLane: -1,
      open: [0, 1, 2],
      openOverride: null,
      lastStumble: -99,
      boost: 1,
      seen: {},
      asked: 0,
      right: 0,
      t: 0,
      stepT: 0,
      quizHideT: 0,
      queue: [],
      total: 0,
      doneN: 0,
      redo: {},
      lastGroup: '',
      combo: 0,
      gotRight: [],
      later: [],
      newUnlocks: [],
      banked: false,
      bestCombo: 0,
      jet: 0,
      shoe: 0
    };
    objs = [];
    run.queue = buildQueue();
    run.total = run.queue.length;
  }

  // ---------------- 关卡生成 ----------------
  var BLOCK_COLORS = ['#e2574c', '#3d7be0', '#f0a030', '#38b98a', '#9a62d8'];
  function add(o) {
    objs.push(o);
  }
  function coinsRow(lane, wz, n) {
    for (var i = 0; i < n; i++) add({ t: 'coin', lane: lane, wz: wz + i * 1.4, y: 0.6 });
  }
  // 跳跃弧线上的金币：按真实起跳速度、重力和当前跑速算轨迹，以 cz 为顶点，一次正常起跳能全部吃到
  function coinsArc(lane, cz) {
    var T = (2 * JUMP_V) / GRAV;
    var sp = run.speed;
    var n = 5;
    for (var i = 0; i < n; i++) {
      var t = T * (0.12 + (0.76 * i) / (n - 1));
      add({ t: 'coin', lane: lane, wz: cz + (t - T / 2) * sp, y: 0.6 + JUMP_V * t - 0.5 * GRAV * t * t });
    }
  }
  // ===== 关卡生成 =====
  // 规则：每段都有一条「安全道」（可能需要跳/滚/上车顶，但一定过得去），相邻两段安全道最多差一条道；
  // 间距随速度变大；开局 150 米只有金币；每道门前 50 米是答题区，不放障碍；新障碍按距离逐步解锁。
  var ROOF = 2.3; // 车顶高度（逻辑单位）
  function car(l, z, extra) {
    var o = { t: 'block', lane: l, wz: z, len: 5, color: BLOCK_COLORS[Math.floor(Math.random() * BLOCK_COLORS.length)] };
    if (extra) for (var k in extra) o[k] = extra[k];
    add(o);
    return o;
  }
  function nextSafe(prev) {
    var c = [];
    if (prev > 0) c.push(prev - 1);
    if (prev < 2) c.push(prev + 1);
    if (Math.random() < 0.3) return prev;
    return c[Math.floor(Math.random() * c.length)];
  }
  function others(a, b) {
    return [0, 1, 2].filter(function (l) {
      return l !== a && l !== b;
    });
  }
  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }
  // 迎面列车：停在本段，玩家距离 55 以内才启动（大灯远远可见）。
  // 它从启动到与玩家相遇最多开出约 35 个单位，所以只需检查本段附近：这条道不能是相邻段的安全道，也不能有别的障碍。
  function movingOk(lane, wz) {
    for (var i = 0; i < run.chunkLog.length; i++) {
      var c = run.chunkLog[i];
      if (c.wz > wz - 32 && c.wz < wz && c.safe === lane) return false;
    }
    for (var j = 0; j < objs.length; j++) {
      var o = objs[j];
      if ((o.t === 'block' || o.t === 'ramp' || o.t === 'hurdle' || o.t === 'bar') && o.lane === lane && o.wz > wz - 32 && o.wz < wz + 20) return false;
      if (o.t === 'gate' && o.wz > wz - 32 && o.wz < wz + 20) return false;
    }
    return true;
  }
  // 返回这一段占用的长度
  function genChunk(wz) {
    var d = run.travel + (wz - run.travel) * 0.5;
    var prev = run.safeLane;
    var safe = nextSafe(prev);
    run.safeLane = safe;
    run.chunkLog.push({ wz: wz, safe: safe });
    if (run.chunkLog.length > 30) run.chunkLog.shift();
    // 漂浮奖励
    if (wz >= run.nextPerkWz) {
      run.nextPerkWz += 260;
      add({ t: 'perk', lane: safe, wz: wz + 4, y: 1.0 });
      coinsRow(safe, wz - 2, 3);
      run.open = [0, 1, 2];
      return 8;
    }
    // 开局、门后休息段、答题区：只放金币
    if (d < 60 || run.restNext || wz + 16 > run.nextGateWz - 40) {
      run.restNext = false;
      run.open = [0, 1, 2];
      coinsRow(safe, wz, 6);
      return 8;
    }
    var lvl = Math.min(1, d / 1500);
    var pool = [{ k: 'park', w: 3 }];
    if (d > 90) pool.push({ k: 'hurdle', w: 2 });
    if (d > 140) pool.push({ k: 'wall', w: 2 + lvl * 2 });
    if (d > 190) pool.push({ k: 'ramp', w: 1.6 });
    if (d > 240) pool.push({ k: 'bar', w: 2 });
    if (d > 300) pool.push({ k: 'mix', w: 2 + lvl * 2 });
    if (d > 340) pool.push({ k: 'moving', w: 2 });
    // 成套关卡片段
    if (d > 200) pool.push({ k: 'rhythm', w: 1.5 + lvl });
    if (d > 260) pool.push({ k: 'slalom', w: 1.5 + lvl * 2 });
    if (d > 380) pool.push({ k: 'convoy', w: 1.2 + lvl });
    if (d > 300) pool.push({ k: 'tunnel', w: 1 });
    if (d > 520) pool.push({ k: 'pincer', w: 1 + lvl });
    // 片段长度不能伸进下一道门的答题区
    var stp = Math.max(11, run.speed * 0.7);
    var LEN = { rhythm: 7 + 2 * stp, slalom: 4 * stp + 5, convoy: 27, tunnel: 38, pincer: 14 };
    var room = run.nextGateWz - 40 - wz;
    pool = pool.filter(function (p) {
      return !LEN[p.k] || LEN[p.k] <= room;
    });
    var tot = pool.reduce(function (a, b) {
      return a + b.w;
    }, 0);
    var x = Math.random() * tot;
    var kind = pool[0].k;
    for (var i = 0; i < pool.length; i++) {
      x -= pool[i].w;
      if (x <= 0) {
        kind = pool[i].k;
        break;
      }
    }
    // 公平：上一段之后玩家可能在的每条道（run.open），离这一段的安全道都不能超过一格；否则安全道改为中间道
    var far = run.open.some(function (l) {
      return Math.abs(l - safe) > 1;
    });
    if (far) {
      safe = 1;
      run.safeLane = 1;
      run.chunkLog[run.chunkLog.length - 1].safe = 1;
    }
    var oth = others(safe, prev);
    var before = objs.length;
    var used = buildChunk(kind, wz, safe, prev, oth, lvl);
    // 这一段之后玩家可能在的道 = 没有停车/迎面车的道
    var blocked = {};
    for (var bi = before; bi < objs.length; bi++) if (objs[bi].t === 'block') blocked[objs[bi].lane] = true;
    run.open = [0, 1, 2].filter(function (l) {
      return !blocked[l];
    });
    if (!run.open.length) run.open = [safe];
    if (run.openOverride) {
      run.open = run.openOverride;
      run.openOverride = null;
    }
    return used;
  }
  function buildChunk(kind, wz, safe, prev, oth, lvl) {
    if (kind === 'park') {
      // 堵住你现在多半在的那条道（上一段的安全道），逼你换道
      if (prev !== safe) car(prev, wz);
      else if (oth.length) car(pick(oth), wz);
      var third = others(safe, prev);
      if (third.length && Math.random() < 0.45 + lvl * 0.3) car(pick(third), wz + 2);
      coinsRow(safe, wz, 5);
      return 6;
    }
    if (kind === 'wall') {
      [0, 1, 2].forEach(function (l) {
        if (l !== safe) car(l, wz);
      });
      coinsRow(safe, wz, 5);
      return 6;
    }
    if (kind === 'ramp') {
      // 三条道都有车，安全道是带斜坡的两节车厢：冲上车顶跑过去
      add({ t: 'ramp', lane: safe, wz: wz, len: 4 });
      car(safe, wz + 4, { roof: true });
      car(safe, wz + 9.2, { roof: true });
      [0, 1, 2].forEach(function (l) {
        if (l !== safe) car(l, wz + 3);
      });
      for (var c = 0; c < 7; c++) add({ t: 'coin', lane: safe, wz: wz + 5 + c * 1.4, y: ROOF + 0.6 });
      return 15;
    }
    if (kind === 'hurdle') {
      var all = Math.random() < 0.5;
      [0, 1, 2].forEach(function (l) {
        if (l === safe || all) add({ t: 'hurdle', lane: l, wz: wz + 3 });
      });
      coinsArc(safe, wz + 3);
      return 6;
    }
    if (kind === 'bar') {
      var allb = Math.random() < 0.5;
      [0, 1, 2].forEach(function (l) {
        if (l === safe || allb) add({ t: 'bar', lane: l, wz: wz + 3 });
      });
      coinsRow(safe, wz + 5, 4);
      return 6;
    }
    if (kind === 'mix') {
      // 安全道上跳或滚，旁边停着车
      add({ t: Math.random() < 0.5 ? 'hurdle' : 'bar', lane: safe, wz: wz + 3 });
      [0, 1, 2].forEach(function (l) {
        if (l !== safe && (l === prev || Math.random() < 0.6)) car(l, wz);
      });
      coinsRow(safe, wz + 5, 4);
      return 6;
    }
    var step = Math.max(11, run.speed * 0.7); // 连续动作之间留的距离（约 0.7 秒）
    if (kind === 'rhythm') {
      // 跳-滚-跳：两侧被长车夹住，只能在本道连续做动作
      var seq = Math.random() < 0.5 ? ['hurdle', 'bar', 'hurdle'] : ['bar', 'hurdle', 'bar'];
      seq.forEach(function (t, i) {
        add({ t: t, lane: safe, wz: wz + 3 + i * step });
      });
      var span = 3 + 2 * step + 4;
      [0, 1, 2].forEach(function (l) {
        if (l === safe) return;
        for (var zz = wz; zz < wz + span; zz += 5.2) car(l, zz);
      });
      seq.forEach(function (t, i) {
        if (t === 'hurdle') coinsArc(safe, wz + 3 + i * step);
      });
      return span;
    }
    if (kind === 'slalom') {
      // S 形绕桩：安全道每隔一步换一次，车停在你刚离开的那条道上
      var path = [safe];
      for (var si = 1; si < 4; si++) {
        var pl = path[si - 1];
        var nb = [];
        if (pl > 0) nb.push(pl - 1);
        if (pl < 2) nb.push(pl + 1);
        path.push(pick(nb));
      }
      for (var sj = 1; sj < path.length; sj++) {
        var zz2 = wz + sj * step;
        [0, 1, 2].forEach(function (l) {
          if (l === path[sj]) return;
          if (l === path[sj - 1] || Math.random() < 0.35 + lvl * 0.4) car(l, zz2);
        });
        coinsRow(path[sj], zz2, 3);
      }
      run.safeLane = path[path.length - 1];
      run.chunkLog[run.chunkLog.length - 1].safe = run.safeLane;
      return 4 * step + 5;
    }
    if (kind === 'convoy') {
      // 车顶长廊：斜坡冲上去，在 3–4 节车厢顶上跑，可以跳到旁边车顶
      var n = 3 + (Math.random() < 0.5 ? 1 : 0);
      add({ t: 'ramp', lane: safe, wz: wz, len: 4 });
      [0, 1, 2].forEach(function (l) {
        for (var ci = 0; ci < n; ci++) car(l, wz + 4 + ci * 5.2, l === safe ? { roof: true } : null);
      });
      for (var cj = 0; cj < n * 4; cj++) add({ t: 'coin', lane: safe, wz: wz + 5 + cj * 1.3, y: ROOF + 0.6 });
      // 车顶上的另一条道也放金币，引诱跳车顶
      var side = pick(others(safe, -1).filter(function (l) {
        return Math.abs(l - safe) === 1;
      }));
      for (var ck = 0; ck < 5; ck++) add({ t: 'coin', lane: side, wz: wz + 4 + n * 2.6 + ck * 1.3, y: ROOF + 0.6 });
      run.openOverride = [0, 1, 2];
      return 4 + n * 5.2 + 2;
    }
    if (kind === 'tunnel') {
      // 隧道：一段 36 米的棚顶，里面照常有障碍（画面变暗，换个场景）
      add({ t: 'tunnel', lane: 1, wz: wz, len: 38 });
      if (oth.length) car(prev !== safe ? prev : pick(oth), wz + 6);
      add({ t: Math.random() < 0.5 ? 'hurdle' : 'bar', lane: safe, wz: wz + 6 + step });
      var s2 = nextSafe(safe);
      [0, 1, 2].forEach(function (l) {
        if (l !== s2 && Math.random() < 0.6) car(l, wz + 6 + step * 2);
      });
      coinsRow(s2, wz + 6 + step * 2, 4);
      run.safeLane = s2;
      run.chunkLog[run.chunkLog.length - 1].safe = s2;
      return 38;
    }
    if (kind === 'pincer') {
      // 夹击：一侧迎面来车、另一侧停车，只能走中间（中间可能还要跳）
      var mv = [0, 2].filter(function (l) {
        return movingOk(l, wz);
      });
      if (mv.length && safe === 1) {
        var ml = pick(mv);
        car(ml, wz + 12, { moving: true, vt: 10, active: false });
        car(2 - ml, wz);
        if (Math.random() < 0.5) add({ t: 'hurdle', lane: 1, wz: wz + 4 });
        coinsRow(1, wz, 5);
        return 8;
      }
      if (prev !== safe) car(prev, wz);
      coinsRow(safe, wz, 5);
      return 6;
    }
    if (kind === 'moving') {
      var cand = oth.filter(function (l) {
        return movingOk(l, wz);
      });
      if (cand.length) car(pick(cand), wz + 12, { moving: true, vt: 9, active: false });
      else if (oth.length) car(pick(oth), wz);
      coinsRow(safe, wz, 5);
      return 6;
    }
    coinsRow(safe, wz, 5);
    return 6;
  }
  // 门型：每第 10 题是金门；国风场景里用牌坊 / 灯笼门；其他场景轮换标准门 / 霓虹门 / 灯笼门（不连续重复）
  var GUOFENG = ['bamboo', 'watertown', 'citywall', 'palace', 'temple', 'terrace', 'oldtown'];
  function gateStyle(wz) {
    var nth = run.gateN = (run.gateN || 0) + 1;
    if (nth % 10 === 0) return 'gold';
    var th = use3d && W3.themeAt ? W3.themeAt(wz) : 'city';
    var pool = GUOFENG.indexOf(th) >= 0 ? ['paifang', 'lantern', 'paifang'] : ['post', 'neon', 'lantern', 'neon'];
    var st = pool[(Math.random() * pool.length) | 0];
    if (st === run.lastStyle) st = pool[(pool.indexOf(st) + 1) % pool.length];
    run.lastStyle = st;
    return st;
  }
  // ===== 门前花样 =====
  // jump 跳门（门前一排低栏，要上滑跳）/ roll 滑门（门前一排高杆，要下滑滚）/ shuffle 洗牌门（快到门时两个选项换位置）
  // rush 极速门（不慢动作，答对金币 ×3）/ chest 宝箱门（答对开宝箱送增益）
  var MODS = {
    ramp: ['飞跃门', '门前三条道都有斜坡，冲上去飞过门'],
    jump: ['跳门', '门前有一排栏，选好道记得上滑跳'],
    roll: ['滑门', '门前有一排杆，选好道记得下滑滚'],
    shuffle: ['洗牌门', '快到门时选项会换位置，盯住答案'],
    rush: ['极速门', '不减速！答对金币 ×3'],
    chest: ['宝箱门', '答对开宝箱，随机送一个增益']
  };
  function gateMod(style) {
    var n = run.gateN || 0;
    if (n <= 2) return '';
    if (style === 'gold') return 'chest';
    if (Math.random() < 0.4) return '';
    var pool = ['ramp', 'jump', 'roll', 'shuffle', 'rush', 'chest', 'ramp', 'shuffle'];
    var m = pool[(Math.random() * pool.length) | 0];
    if (m === run.lastMod) m = pool[(pool.indexOf(m) + 2) % pool.length];
    run.lastMod = m;
    return m;
  }
  // 洗牌门：门前 56 米时把正确答案和一个错误答案对调（三维门牌和底部选项一起换）
  // 选项文字：按宽度挑字号和行数，让长答案平均分行（6 字分 3+3，而不是 5+1 把一个词拆开）
  function fitOpt(el, text) {
    var n = String(text).length;
    var w = (window.innerWidth - 20 - 16) / 3 - 18; // 题目条左右 10、两道间距 8、选项内边距 6×2 + 边框 3×2
    var size = 18;
    var cpl = n;
    for (var k = 1; k <= 5; k++) {
      cpl = Math.ceil(n / k);
      size = Math.min(18, Math.floor(w / cpl));
      if (size >= 15 || k === 5) break;
    }
    size = Math.max(12, size);
    el.style.fontSize = size + 'px';
    el.innerHTML = '';
    var sp = document.createElement('span');
    sp.className = 'ot';
    sp.style.maxWidth = (cpl + 0.3) + 'em';
    sp.textContent = text;
    el.appendChild(sp);
  }
  function doShuffle(g) {
    if (g.shuffled || g.cut !== undefined) return;
    g.shuffled = true;
    var q = g.q;
    var others = [0, 1, 2].filter(function (i) {
      return i !== q.correct;
    });
    var j = others[(Math.random() * 2) | 0];
    var t = q.opts[j];
    q.opts[j] = q.opts[q.correct];
    q.opts[q.correct] = t;
    q.correct = j;
    g.shuf = (g.shuf || 0) + 1;
    for (var i = 0; i < 3; i++) {
      var el = ui['qo' + i];
      fitOpt(el, q.opts[i]);
      el.classList.remove('swap');
      void el.offsetWidth;
      el.classList.add('swap');
    }
    SFX.lane();
    vib('medium');
    toastShort('选项换位置了！');
  }
  // ===== 新手引导（第一次开跑触发，可跳过；设置里可以重看） =====
  // 前 300 米换成固定赛道：换道 → 跳 → 滚 → 斜坡上车顶 → 长按加速 → 答题门 → 收尾说明。（开不开声音在第一次打开时就问，见 sndAsk）
  // 每一步在最佳时机把画面定住，等玩家做出对应操作才继续（做对之前不会撞上）。
  var TUT_STEPS = [
    { id: 'lane', title: '换道', text: '前面有车挡路！点屏幕<b>左 / 右半边</b>换道<br>左右滑也可以', ges: 'lr' },
    { id: 'jump', title: '跳', text: '<b>上滑</b>跳过低栏，顺手吃掉空中的金币', ges: 'up' },
    { id: 'roll', title: '滚', text: '<b>下滑</b>从高杆下面滚过去', ges: 'down' },
    { id: 'ramp', title: '上车顶', text: '车厢太高，<b>直接跳不上去</b><br>顺着斜坡就能冲上车顶；吃到「超级跳」时可以直接跳上去', btn: '知道了' },
    { id: 'boost', title: '加速', text: '<b>按住屏幕不放</b>就会加速，松手恢复原速<br>现在按住屏幕试试', ges: 'hold' },
    { id: 'gate', title: '答题', text: '题目在屏幕下方，三扇门对应三个选项<br><b>换到正确答案那条道，跑进门里</b>就算作答<br>门快到时会自动放慢', btn: '知道了' },
    { id: 'end', title: '开跑', text: '答对加分，<b>答错扣一颗心</b>，心用完本局结束<br>右上角可以暂停或「完成跑酷」', btn: '开跑！' }
  ];
  function tutStart() {
    run.tut = { step: 0, wait: false, acted: null, objs: [] };
    var T = function (o) {
      o.tut = true;
      add(o);
      return o;
    };
    T({ t: 'block', lane: 1, wz: 45, len: 5, color: BLOCK_COLORS[0], tutKey: 'lane' });
    [0, 2].forEach(function (l) {
      for (var i = 0; i < 5; i++) T({ t: 'coin', lane: l, wz: 40 + i * 1.4, y: 0.6 });
    });
    [0, 1, 2].forEach(function (l) {
      T({ t: 'hurdle', lane: l, wz: 95, tutKey: l === 0 ? 'jump' : null });
      var Tj = (2 * JUMP_V) / GRAV;
      for (var i = 0; i < 5; i++) {
        var tt = Tj * (0.12 + (0.76 * i) / 4);
        T({ t: 'coin', lane: l, wz: 95 + (tt - Tj / 2) * 15, y: 0.6 + JUMP_V * tt - 0.5 * GRAV * tt * tt });
      }
      T({ t: 'bar', lane: l, wz: 140, tutKey: l === 0 ? 'roll' : null });
      T({ t: 'ramp', lane: l, wz: 175, len: 4, tutKey: l === 0 ? 'ramp' : null });
      T({ t: 'block', lane: l, wz: 179, len: 5, roof: true, color: BLOCK_COLORS[(l + 1) % BLOCK_COLORS.length] });
      T({ t: 'block', lane: l, wz: 184.2, len: 5, roof: true, color: BLOCK_COLORS[(l + 2) % BLOCK_COLORS.length] });
      for (var c = 0; c < 6; c++) T({ t: 'coin', lane: l, wz: 180 + c * 1.4, y: ROOF + 0.6 });
      // 下车顶后一段平路：练长按加速（加速跑一段金币路，再到答题门）
      for (var k = 0; k < 24; k++) T({ t: 'coin', lane: l, wz: 205 + k * 1.6, y: 0.6, tutKey: l === 0 && k === 0 ? 'boost' : null });
    });
    run.genWz = 266; // 答题门放在 300：加速这一段（约 190–232 米）不刷别的障碍
    run.nextGateWz = 300;
    run.nextPerkWz = 400;
    ui.tut.classList.remove('hidden');
    ui.tutCard.classList.add('hidden');
  }
  function tutShow(i) {
    var st = TUT_STEPS[i];
    ui.tutStep.textContent = '新手指引 ' + (i + 1) + '/' + TUT_STEPS.length + ' · ' + st.title;
    ui.tutText.innerHTML = st.text;
    ui.tutGes.className = 'tut-ges' + (st.ges ? ' g-' + st.ges : ' hidden');
    ui.tutBtn.textContent = st.btn || '';
    ui.tutBtn.classList.toggle('hidden', !st.btn);
    ui.tutCard.classList.remove('hidden');
    run.tut.wait = true;
    run.tut.acted = null;
  }
  function tutNext() {
    run.tut.wait = false;
    run.tut.step++;
    ui.tutCard.classList.add('hidden');
    if (run.tut.step >= TUT_STEPS.length) tutEnd();
  }
  function tutEnd(skipped) {
    if (skipped && run.tut) {
      var gateMade = objs.some(function (o) {
        return o.t === 'gate';
      });
      objs = objs.filter(function (o) {
        return !(o.tut && o.wz > run.travel + 2);
      });
      if (!gateMade) {
        run.genWz = run.travel + 30;
        run.nextGateWz = run.travel + 75;
      }
    }
    run.tut = null;
    ui.tut.classList.add('hidden');
    if (!save.tutDone) {
      save.tutDone = true;
      persist();
    }
  }
  // 返回 true = 这一帧画面定住
  function tutTick() {
    var tu = run.tut;
    var id = TUT_STEPS[tu.step] && TUT_STEPS[tu.step].id;
    if (tu.wait) {
      var a = tu.acted;
      var ok = id === 'lane' ? run.lane !== 1 : id === 'jump' ? a === 'U' : id === 'roll' ? a === 'D' : id === 'boost' ? boosting : false;
      if (ok) tutNext();
      return tu.wait;
    }
    if (id === 'gate' || id === 'end') {
      var g = run.gate;
      if (id === 'gate' && g && !g.done && g.wz - run.travel < SHOW_AT - 12) {
        tu.gate = g; // 记住教学这道门：过门后 run.gate 会换成下一道
        tutShow(tu.step);
      } else if (id !== 'gate' && tu.gate && tu.gate.done && ui.pop.className.indexOf('show') < 0 && !ui.toast.classList.contains('show')) tutShow(tu.step); // 等过门后的提示（得分、解锁、答错时的「答案：…」）消失再弹，免得盖住
      return tu.wait;
    }
    var key = null;
    for (var i = 0; i < objs.length; i++) if (objs[i].tutKey === id) key = objs[i];
    if (!key) return false;
    var z = key.wz - run.travel;
    var at = id === 'lane' ? 16 : id === 'jump' ? run.speed * (JUMP_V / GRAV) : id === 'roll' ? run.speed * 0.16 : 14;
    if (z <= at) {
      if (id === 'lane' && run.lane !== 1) {
        tu.step++; // 已经自己换开了
        return false;
      }
      tutShow(tu.step);
      return true;
    }
    return false;
  }
  ui.setTut.addEventListener('click', function () {
    save.tutDone = false;
    persist();
    ui.setTut.textContent = '下次开跑播放';
    toast('下次开跑时会重新播放新手指引');
  });
  // 第一次打开时问要不要开声音：朗读单独一个开关；音乐和音效合成一个（打开 = 开背景音乐、音效音量恢复）
  function soundOn() {
    return save.settings.music || save.settings.sfxVol > 0;
  }
  function renderSndAsk() {
    ui.sndTts.textContent = save.settings.tts ? '开' : '关';
    ui.sndTts.classList.toggle('off', !save.settings.tts);
    ui.sndTtsRow.classList.toggle('hidden', !TTS_OK && !HAS_VOICE);
    ui.sndSnd.textContent = soundOn() ? '开' : '关';
    ui.sndSnd.classList.toggle('off', !soundOn());
  }
  function askSound() {
    if (save.soundAsked) return;
    renderSndAsk();
    show(ui.sndAsk, true);
  }
  ui.sndTts.addEventListener('click', function () {
    audio();
    save.settings.tts = !save.settings.tts;
    if (!save.settings.tts) stopSpeak();
    renderSndAsk();
    renderQuick();
    persist();
  });
  ui.sndSnd.addEventListener('click', function () {
    audio();
    var on = !soundOn();
    save.settings.music = on;
    save.settings.sfxVol = on ? 1 : 0;
    applySettings();
    renderSndAsk();
    renderQuick();
    persist();
  });
  ui.sndGo.addEventListener('click', function () {
    audio();
    save.soundAsked = true;
    persist();
    show(ui.sndAsk, false);
  });
  ui.tutBtn.addEventListener('click', function () {
    if (run && run.tut && run.tut.wait) tutNext();
  });
  ui.tutSkip.addEventListener('click', function () {
    if (run && run.tut) tutEnd(true);
  });

  function generate() {
    while (run.genWz < run.travel + 150) {
      if (run.genWz + 16 >= run.nextGateWz - 18 && !run.queue.length) {
        run.nextGateWz = run.genWz + 120;
      }
      if (run.genWz + 16 >= run.nextGateWz - 18) {
        var q = makeQuestion();
        var gst = gateStyle(run.nextGateWz);
        var gmod = gateMod(gst);
        add({ t: 'gate', wz: run.nextGateWz, q: q, done: false, result: -1, style: gst, mod: gmod });
        // 门前花样：三条道一模一样，只考操作不影响公平
        if (gmod === 'ramp') [0, 1, 2].forEach(function (l) {
          add({ t: 'ramp', lane: l, wz: run.nextGateWz - 11, len: 4 });
        });
        if (gmod === 'jump' || gmod === 'roll') [0, 1, 2].forEach(function (l) {
          add({ t: gmod === 'jump' ? 'hurdle' : 'bar', lane: l, wz: run.nextGateWz - 7 });
        });
        coinsRow(q.correct, run.nextGateWz + 3, 6);
        run.genWz = run.nextGateWz + 18;
        run.safeLane = q.correct;
        run.restNext = true;
        run.open = [0, 1, 2];
        // 门间距：至少要让这一题的答案朗读读完、下一题才出现（下一题在门前 60 内出现）
        // 门间距自适应：读完这一题（正常语速、不打断）之后，下一题才出现（下一题在门前 95~60 内出现）
        var vd = voiceSecOf(q.unit);
        // 朗读只体现在地图上：按当前速度 +1 估算，读完这一题再让下一题出现（跑步速度不为朗读改变，玩家自己加速则可能提前看到下一题）
        var vEst = Math.min(28, run.speed + 1);
        run.nextGateWz += Math.max(74 + run.speed * 1.2, SHOW_AT + vEst * (vd + 0.4));
      } else if (run.tut && run.genWz < 350) {
        run.genWz = 350; // 新手引导：教学答题门（300 米）后留一段空路，等提示消失、弹「声音」「开跑」卡片时不会撞车
      } else {
        var used = genChunk(run.genWz + 4);
        run.genWz += 4 + used + 5 + run.speed * 0.35;
      }
    }
  }

  // ---------------- 输入 ----------------
  var touch = null;
  function act(dir) {
    if (mode !== 'run') return;
    if (run.tut && run.tut.wait) run.tut.acted = dir;
    audio();
    if ((dir === 'L' && run.lane > 0) || (dir === 'R' && run.lane < 2)) {
      var to = run.lane + (dir === 'L' ? -1 : 1);
      if (besideBlock(to)) stumble(to);
      else {
        run.lane = to;
        SFX.lane();
      }
    } else if (dir === 'U' && run.py > groundAt(run.px) + 0.02) {
      run.jumpBuf = 0.18; // 落地前按的跳：落地瞬间自动起跳
    } else if (dir === 'U' && run.jet <= 0) {
      run.vy = jumpV();
      run.rollT = 0;
      SFX.jump();
    } else if (dir === 'D') {
      if (run.py > groundAt(run.px) + 0.05) run.vy = -16;
      run.rollT = 0.62;
      SFX.roll();
    }
    refreshQuizCur();
  }
  // 滞空：普通跳 0.6 秒、超级跳 0.83 秒，连续「跳-滚-跳」时不会还在空中就撞上下一个障碍
  // 普通跳：顶点约 1.35，够过低栏，够不着车顶（2.3）和高杆（要滚）；超级跳：顶点约 2.6，能直接跳上车顶
  var JUMP_V = 9;
  var SHOE_V = 12.5;
  var GRAV = 30;
  function jumpV() {
    return run.shoe > 0 ? SHOE_V : JUMP_V;
  }
  // 目标道上是否正好有车厢挡在身侧（且人不在车顶高度）
  function besideBlock(lane) {
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (o.t === 'block' && o.lane === lane && run.travel > o.wz - 0.3 && run.travel < o.wz + o.len && run.py < ROOF - 0.35) return true;
    }
    return false;
  }
  // 侧面擦车：弹回原道；6 秒内第二次才扣心
  function stumble(to) {
    run.px += (LANE_X[to] - run.px) * 0.35;
    SFX.bad();
    vib('medium');
    if (use3d) W3.shake();
    if (run.t - run.lastStumble < 6) {
      flash('bad');
      hurt('hit');
    } else toastShort('擦到车厢了！6 秒内再擦就扣心');
    run.lastStumble = run.t;
  }
  // 脚下高度：斜坡上逐渐升高，车顶上 = ROOF
  function groundAt(px) {
    var h = 0;
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (Math.abs(LANE_X[o.lane] - px) > 0.62) continue;
      if (o.t === 'ramp' && run.travel >= o.wz && run.travel <= o.wz + o.len) {
        h = Math.max(h, (ROOF * (run.travel - o.wz)) / o.len);
        run.rideLane = o.lane; // 记住：是从这条道的斜坡冲上来的
      } else if (o.t === 'block' && run.travel >= o.wz - 0.1 && run.travel <= o.wz + o.len) {
        // 已经在车顶高度，或者刚从同一条道的斜坡冲上来（加速时一帧可能跨过斜坡末端）
        if (run.py >= ROOF - 0.35 || (o.roof && run.rideLane === o.lane)) h = Math.max(h, ROOF);
      }
    }
    return h;
  }
  // 轻点左/右半屏换道；左右滑也行；按住不放 0.22 秒以上 = 加速（松手恢复，不换道）
  var holdTimer = 0;
  var boosting = false;
  function startHold() {
    clearTimeout(holdTimer);
    holdTimer = setTimeout(function () {
      // 只有手指基本没动才算长按；加速中仍然可以滑动跳/滚/换道
      if (touch && !touch.swiped && !touch.moved && mode === 'run') {
        boosting = true;
        touch.held = true;
        document.body.classList.add('boosting');
        vib('light');
      }
    }, 260);
  }
  function endHold() {
    clearTimeout(holdTimer);
    boosting = false;
    document.body.classList.remove('boosting');
  }
  function onUi(e) {
    var t = e.target;
    return t && t.closest && t.closest('button, .perk-card, .screen');
  }
  document.addEventListener('touchstart', function (e) {
    if (mode !== 'run' || onUi(e)) return;
    var t = e.changedTouches[0];
    touch = { x: t.clientX, y: t.clientY, swiped: false, held: false, moved: false };
    startHold();
  }, { passive: true });
  document.addEventListener('touchmove', function (e) {
    if (!touch) return;
    var t = e.changedTouches[0];
    var dx = t.clientX - touch.x;
    var dy = t.clientY - touch.y;
    var dist = Math.max(Math.abs(dx), Math.abs(dy));
    if (dist > 10) touch.moved = true;
    // 一次手指接触只触发一个动作：滑过 30 像素就执行，之后这根手指再怎么动都不算，抬起再滑才是下一次
    if (dist > 30 && !touch.swiped) {
      touch.swiped = true;
      clearTimeout(holdTimer);
      if (Math.abs(dx) > Math.abs(dy)) act(dx < 0 ? 'L' : 'R');
      else act(dy < 0 ? 'U' : 'D');
    }
  }, { passive: true });
  document.addEventListener('touchend', function (e) {
    if (touch && !touch.swiped && !touch.held && !touch.moved && mode === 'run') {
      var t = e.changedTouches[0];
      act(t.clientX < W / 2 ? 'L' : 'R');
    }
    touch = null;
    endHold();
  }, { passive: true });
  document.addEventListener('touchcancel', function () {
    touch = null;
    endHold();
  }, { passive: true });
  // 鼠标/桌面调试：点左右半屏；按住加速
  var mouseDown = null;
  document.addEventListener('mousedown', function (e) {
    if (mode !== 'run' || ('ontouchstart' in window) || onUi(e)) return;
    touch = { x: e.clientX, y: e.clientY, swiped: false, held: false, moved: false };
    mouseDown = true;
    startHold();
  });
  document.addEventListener('mouseup', function (e) {
    if (!mouseDown) return;
    mouseDown = null;
    if (touch && !touch.held && mode === 'run') act(e.clientX < W / 2 ? 'L' : 'R');
    touch = null;
    endHold();
  });
  window.addEventListener('keyup', function (e) {
    if (e.key === ' ') endHold();
  });
  window.addEventListener('keydown', function (e) {
    if (e.key === ' ' && mode === 'run') {
      boosting = true;
      document.body.classList.add('boosting');
      return;
    }
    if (e.key === 'p' || e.key === 'Escape') {
      togglePause();
      return;
    }
    var m = { ArrowLeft: 'L', ArrowRight: 'R', ArrowUp: 'U', ArrowDown: 'D', a: 'L', d: 'R', w: 'U', s: 'D' }[e.key];
    if (m) act(m);
  });

  // ---------------- 题目条 ----------------
  var STARS = { 3: '★★★', 2: '★★', 1: '★' };
  var KIND_TAG = { new: '新题', wrong: '错题重做', check: '巩固复查', review: '复习' };
  function showQuiz(g) {
    var q = g.q;
    ui.qPrompt.textContent = q.unit.prompt;
    ui.qTag.textContent = KIND_TAG[q.kind] + ' · ' + shortCh(q.unit.group.chapter) + ' · ' + STARS[q.unit.group.tier || 2];
    ui.qTag.className = 'q-tag ' + q.kind;
    var md = MODS[g.mod];
    ui.qMod.innerHTML = md ? '<b>' + md[0] + '</b>' + md[1] : '';
    ui.qMod.className = 'q-mod' + (md ? ' on m-' + g.mod : '');
    ui.qDist.style.width = '100%';
    for (var i = 0; i < 3; i++) {
      var el = ui['qo' + i];
      fitOpt(el, q.opts[i]);
      el.className = 'q-opt';
      el.style.opacity = '';
    }
    if (run.hints > 0) {
      run.hints--;
      var wrongs = [0, 1, 2].filter(function (i) {
        return i !== q.correct;
      });
      var cut = wrongs[Math.floor(Math.random() * 2)];
      ui['qo' + cut].style.opacity = '0.25';
      g.cut = cut;
      refreshBadges();
    }
    ui.quiz.classList.remove('hidden');
    refreshQuizCur();
  }
  function refreshQuizCur() {
    if (!run || !run.gate || run.gate.done) return;
    for (var i = 0; i < 3; i++) ui['qo' + i].classList.toggle('cur', i === run.lane);
  }
  function resolveGate(g) {
    g.done = true;
    var chosen = run.lane;
    var ok = chosen === g.q.correct;
    g.result = chosen;
    run.asked++;
    record(g.q.unit, ok);
    for (var i = 0; i < 3; i++) {
      var el = ui['qo' + i];
      el.classList.remove('cur');
      if (i === g.q.correct) el.classList.add('ok');
      else if (i === chosen) el.classList.add('bad');
    }
    var u = g.q.unit;
    if (ok) {
      run.right++;
      run.doneN++;
      run.combo++;
      run.bestCombo = Math.max(run.bestCombo, run.combo);
      var gain = 10 * run.combo * (g.mod === 'rush' ? 3 : 1);
      addCoins(gain);
      SFX.good(run.combo);
      flash('good');
      vib('medium');
      // 过门特效轮换：连对 5 以上 / 金门 = 金色大烟花，否则在金币喷泉、烟花、光环之间轮换
      if (use3d) W3.burst(g.style === 'gold' || run.combo >= 5 ? 'gold' : ['coins', 'fire', 'ring'][run.right % 3]);
      var extra = '';
      if (run.combo % 5 === 0) {
        if (run.shield < 1) {
          run.shield = 1;
          extra = ' · 送你一个护盾';
        } else {
          addCoins(50);
          extra = ' · 额外 +50';
        }
        SFX.combo();
        refreshBadges();
      }
      if (g.mod === 'chest') {
        grantPerk();
        extra += ' · 宝箱开出增益';
      }
      // 门前那一帧（门和人物都在画面里）——答对才保留，连对越高越优先
      if (run.preSnap && (!run.snap || run.combo >= (run.snapCombo || 0))) {
        run.snap = run.preSnap;
        run.snapCombo = run.combo;
      }
      run.preSnap = '';
      var sub = '+' + gain + ' 金币' + extra;
      if (stageOf(u.id) === 2) {
        // 错题重做答对：先不算掌握，隔 GAP_CHECK 轮再复查一次
        run.later.push(u.id);
        sub = GAP_CHECK + ' 轮后再复查一次就算掌握';
      } else if (save.mode === 'grow') {
        save.done[u.id] = Date.now();
        run.gotRight.push(u.id);
        persist();
        showGuess(u);
      }
      pop(g.q.kind === 'wrong' ? '错题拿下！' : g.q.kind === 'check' ? '复查通过！' : run.combo >= 3 ? '连对 ×' + run.combo : '答对！', sub, run.combo);
    } else {
      if (run.combo >= 3) toastShort('连对 ' + run.combo + ' 中断了');
      run.combo = 0;
      SFX.bad();
      flash('bad');
      vib('long');
      hurt('quiz');
      if (use3d) W3.burst('bad');
      // 不马上重考：按遗忘规律，下一轮再出
      run.doneN++;
      run.later.push(u.id);
      toast('答案：' + u.full + '\n这题下一轮再考你');
    }
    refreshProgress();
    milestone();
    checkMusicLevel();
    speakUnit(u);
    run.quizHideT = ok ? 0.9 : 2.2;
  }
  // 答对后 3 秒内可以点「没把握，待会再考」：不算掌握，本局稍后再出一次
  var guessT = 0;
  var zoneT = 0;
  function showGuess(u) {
    ui.guessBtn.dataset.id = u.id;
    ui.guessBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 5a7 7 0 1 1-6.6 4.7" stroke="#1d2b4a" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M3 4.5l2.6 5.4 5-2.6" stroke="#1d2b4a" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="gb-t"><b>没把握？</b><small>点一下，下轮再考</small></span><i class="gb-timer"></i>';
    ui.guessBtn.classList.remove('on');
    void ui.guessBtn.offsetWidth; // 重新触发倒计时动画
    ui.guessBtn.classList.add('on');
    clearTimeout(guessT);
    guessT = setTimeout(hideGuess, 3000);
  }
  function hideGuess() {
    clearTimeout(guessT);
    ui.guessBtn.classList.remove('on');
  }
  // 没把握：不算掌握，和答错一样下一轮再考（不在本局马上重复）
  function markGuess(id, inRun) {
    delete save.done[id];
    var s = save.stats[id];
    if (s) {
      s.streak = 0;
      s.guess = (s.guess || 0) + 1;
      s.stage = 1;
      s.due = save.runs + GAP_WRONG;
    }
    persist();
    if (inRun && run) {
      var gi = run.gotRight.indexOf(id);
      if (gi >= 0) run.gotRight.splice(gi, 1);
      if (run.later.indexOf(id) < 0) run.later.push(id);
    }
  }
  ui.guessBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    var id = ui.guessBtn.dataset.id;
    if (!id || mode !== 'run') return;
    markGuess(id, true);
    hideGuess();
    toastShort('好，这题下一轮再考');
  });
  function refreshProgress() {
    ui.prog.textContent = '本轮 ' + run.doneN + ' / ' + run.total;
    ui.progBar.style.width = (run.total ? (run.doneN / run.total) * 100 : 0) + '%';
  }
  var popT = 0;
  function pop(big, small, combo) {
    ui.popBig.textContent = big;
    ui.popSmall.textContent = small;
    ui.pop.className = 'pop';
    void ui.pop.offsetWidth;
    ui.pop.className = 'pop show' + (combo >= 5 ? ' hot' : '');
    clearTimeout(popT);
    popT = setTimeout(function () {
      ui.pop.className = 'pop';
    }, 1100);
  }

  // ---------------- 反馈 ----------------
  var toastT = 0;
  function toast(text) {
    ui.toast.textContent = text;
    ui.toast.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(function () {
      ui.toast.classList.remove('show');
    }, 2200);
  }
  var flashT = 0;
  function flash(kind) {
    ui.flash.className = 'flash ' + kind;
    clearTimeout(flashT);
    flashT = setTimeout(function () {
      ui.flash.className = 'flash';
    }, 260);
  }
  function vib(type) {
    if (P && P.vibrate) P.vibrate(type);
  }
  function addCoins(n) {
    run.coins += run.perks.double ? n * 2 : n;
  }
  // kind：'quiz' 答错扣 1 心；'hit' 撞栏/擦车扣 1 心；'fatal' 正面撞火车直接结束（护盾可挡）
  function hurt(kind) {
    var fromQuiz = kind === 'quiz';
    if (run.invul > 0 && !fromQuiz) return;
    if (run.shield > 0) {
      run.shield--;
      toastShort('护盾挡下了');
    } else if (kind === 'fatal') {
      run.hearts = 0;
      run.deathMsg = '正面撞上火车';
    } else {
      run.hearts--;
    }
    if (!fromQuiz) {
      SFX.crash();
      if (use3d) W3.shake();
    }
    run.invul = 1.2;
    refreshBadges();
    if (run.hearts <= 0) {
      setTimeout(gameOver, fromQuiz ? 1300 : 1100);
      mode = 'dying';
      if (use3d) W3.die();
    }
  }
  function toastShort(t) {
    if (!ui.toast.classList.contains('show')) toast(t);
  }
  function refreshBadges() {
    var h = '';
    for (var i = 0; i < run.hearts; i++) h += '<i class="ic-heart"></i>';
    for (var j = 0; j < run.shield; j++) h += '<i class="ic-shield"></i>';
    ui.hearts.innerHTML = h;
    var b = [];
    PERKS.forEach(function (p) {
      if (run.perks[p.id] && !p.stack) b.push(p.name);
    });
    if (run.hints) b.push('提示 ×' + run.hints);
    if (run.jet > 0) b.push('飞行 ' + Math.ceil(run.jet) + 's');
    if (run.shoe > 0) b.push('超级跳 ' + Math.ceil(run.shoe) + 's');
    ui.perkBadges.innerHTML = b.map(function (x) {
      return '<span>' + x + '</span>';
    }).join('');
  }

  // ---------------- 更新 ----------------
  function update(dt) {
    if (mode !== 'run') return;
    if (run.tut && tutTick()) return; // 新手引导：等玩家照着做，画面定住
    run.t += dt;
    run.speed = Math.min(28, run.speed + dt * 0.18);
    // 门前慢动作：门在 50 米内、还没过门时减速
    var g = run.gate;
    var target = 1;
    if (g && !g.done) {
      var gz = g.wz - run.travel;
      if (gz < SLOW_AT && g.mod !== 'rush') target = run.perks.slow ? 0.36 : 0.5;
      if (g.mod === 'shuffle' && gz < 56) doShuffle(g);
      if (gz < 12 && !g.preSnapped && use3d && W3.photo) {
        g.preSnapped = true;
        run.preSnap = W3.photo(run, g.wz); // 人物 + 答题门同框的照片，答对才保留
      }
      // 门越来越近：底部距离条收短；最后 18 米心跳声
      ui.qDist.style.width = Math.max(0, Math.min(100, (gz / SHOW_AT) * 100)) + '%';
      ui.qDist.className = gz < 18 ? 'hot' : '';
      if (gz < 18 && run.t - (run.lastBeat || 0) > 0.42) {
        run.lastBeat = run.t;
        if (Snd && Snd.beep) Snd.beep(70, 0.12, 'sine', 0.5);
        vib('light');
      }
    }
    if (boosting) target = 1;
    // 朗读不影响跑步速度：读完需要的距离只在排门时留出来（generate 里按朗读时长拉开门间距）
    run.slow += (target - run.slow) * Math.min(1, dt * 4);
    run.boost += ((boosting ? 2.1 : 1) - run.boost) * Math.min(1, dt * 6);
    var v = run.speed * run.slow * run.boost;
    run.travel += v * dt;
    // 慢动作时，跳 / 滚的时间也跟着放慢（按跑过的距离算），否则门前减速时滚到一半就站起来撞杆
    var wdt = dt * Math.min(1, run.slow);
    generate();

    // 玩家
    run.px += (LANE_X[run.lane] - run.px) * Math.min(1, dt * 14);
    cam.x = run.px * 0.55;
    for (var mi = 0; mi < objs.length; mi++) {
      var mo = objs[mi];
      if (!mo.moving) continue;
      if (!mo.active && mo.wz - run.travel < 55) {
        mo.active = true;
        SFX.horn();
      }
      if (mo.active) mo.wz -= mo.vt * dt;
    }
    var gh = groundAt(run.px);
    if (run.shoe > 0) run.shoe -= dt;
    if (run.jet > 0) {
      run.jet -= dt;
      run.py += (5.0 - run.py) * Math.min(1, dt * 3);
      run.vy = 0;
      if (run.jet <= 0) {
        run.invul = Math.max(run.invul, 1.2);
        refreshBadges();
      }
    } else if (run.vy > 0 || run.py > gh + 0.001) {
      run.vy -= GRAV * wdt;
      run.py += run.vy * wdt;
      if (run.py <= gh) {
        run.py = gh;
        run.vy = 0;
      }
    } else run.py = gh;
    if (run.jumpBuf > 0) {
      run.jumpBuf -= wdt;
      if (run.py <= gh + 0.02 && run.vy <= 0) {
        run.jumpBuf = 0;
        run.vy = jumpV();
        run.rollT = 0;
        SFX.jump();
      }
    }
    run.ground = gh;
    // 回到地面或换了道，就不再算「从斜坡上来」
    if ((gh === 0 && run.py < 0.05) || (run.rideLane >= 0 && run.lane !== run.rideLane)) run.rideLane = -1;
    if (run.rollT > 0) run.rollT -= wdt;
    if (run.invul > 0) run.invul -= dt;
    run.stepT += dt * (6 + run.speed * 0.25);

    // 下一扇门：提前显示题目
    if (!run.gate || (run.gate.done && run.quizHideT <= 0)) {
      var next = null;
      for (var i = 0; i < objs.length; i++) {
        var o = objs[i];
        if (o.t === 'gate' && !o.done && (!next || o.wz < next.wz)) next = o;
      }
      var gd = next ? next.wz - run.travel : 999;
      // 正常情况读完上一题再出下一题；如果玩家加速、门已经很近还没读完，就停掉朗读直接出题（朗读让位，速度不变）
      if (next && gd < SHOW_AT && (!speaking() || gd < SHOW_AT - 30)) {
        if (speaking()) stopSpeak();
        run.gate = next;
        showQuiz(next);
      } else if (run.gate && run.gate.done) {
        ui.quiz.classList.add('hidden');
        run.gate = null;
      }
    }
    if (!run.queue.length && run.doneN >= run.total && run.total > 0 && (!run.gate || run.gate.done) && run.quizHideT <= 0) {
      var pending = objs.some(function (o) {
        return o.t === 'gate' && !o.done;
      });
      if (!pending) {
        run.win = true;
        gameOver();
        return;
      }
    }
    if (run.gate && run.gate.done && run.quizHideT > 0) {
      run.quizHideT -= dt;
      if (run.quizHideT <= 0) {
        ui.quiz.classList.add('hidden');
        run.gate = null;
      }
    }

    // 碰撞
    var laneNow = nearestLane(run.px);
    for (var k = objs.length - 1; k >= 0; k--) {
      var ob = objs[k];
      var z = ob.wz - run.travel;
      // 按物体尾部判断是否已经完全跑过（车厢 5 米、隧道 38 米，只看起点会提前删掉：人站在车顶上会掉下去、隧道刚进就消失）
      if (z + (ob.len || 0) < -CAM_BACK) {
        objs.splice(k, 1);
        continue;
      }
      if (ob.t === 'coin' && !ob.got) {
        if (ob.y > ROOF && run.py < ROOF - 0.5) continue;
        var near = run.perks.magnet ? Math.abs(LANE_X[ob.lane] - run.px) < 2.2 : Math.abs(LANE_X[ob.lane] - run.px) < 0.8;
        if (near && Math.abs(z) < 0.7 && Math.abs(ob.y - (run.py + 0.6)) < 1.1) {
          ob.got = true;
          addCoins(1);
          SFX.coin();
        }
      } else if (ob.t === 'perk' && !ob.got) {
        if (Math.abs(z) < 0.8 && Math.abs(LANE_X[ob.lane] - run.px) < 0.9) {
          ob.got = true;
          grantPerk();
        }
      } else if (ob.t === 'gate') {
        if (!ob.done && z <= 0) resolveGate(ob);
      } else if (!ob.hit && ob.t !== 'ramp' && ob.t !== 'tunnel' && run.jet <= 0) {
        var len = ob.t === 'block' ? ob.len : 0.4;
        if (z <= 0.2 && z + len >= -0.2 && Math.abs(LANE_X[ob.lane] - run.px) < 0.62) {
          var crash = false;
          // 车厢：正面撞上（人不在车顶高度）
          if (ob.t === 'block') crash = run.py < ROOF - 0.35 && !(ob.roof && run.rideLane === ob.lane);
          // 低栏：离脚下地面不到 0.55 就是没跳过
          else if (ob.t === 'hurdle') crash = run.py - run.ground < 0.35;
          // 高杆：没在滚就撞上
          else if (ob.t === 'bar') crash = run.rollT <= 0 && run.py < 1.65; // 超级跳从杆子上方飞过也算过
          if (crash && run.invul <= 0) {
            ob.hit = true;
            flash('bad');
            vib('long');
            hurt(ob.t === 'block' ? 'fatal' : 'hit');
          }
        }
      }
    }
    void laneNow;

    ui.dist.textContent = Math.floor(run.travel);
    if (Snd && Math.floor(run.t) !== Math.floor(run.t - dt) && !speaking()) Snd.resume();
    if (Math.floor(run.t * 2) !== Math.floor((run.t - dt) * 2)) {
      checkUnlock();
      // 跑动中突破历史纪录：当场庆祝一次
      if (!run.recordHit && save.best > 200 && run.travel > save.best) {
        run.recordHit = true;
        pop('突破历史纪录！', '超过 ' + save.best + ' 米', 9);
        banner('新纪录 · 继续冲');
        SFX.combo();
        vib('long');
        if (use3d) W3.burst();
      }
    }
    // 进入新场景：顶部飘一下地名
    if (use3d && W3.zoneAt && Math.floor(run.t * 2) !== Math.floor((run.t - dt) * 2)) {
      var zn = W3.zoneAt(run.travel);
      if (zn !== run.zone) {
        if (run.zone) {
          ui.zoneTag.textContent = zn;
          ui.zoneTag.classList.add('on');
          clearTimeout(zoneT);
          zoneT = setTimeout(function () {
            ui.zoneTag.classList.remove('on');
          }, 2200);
        }
        run.zone = zn;
      }
    }
    if ((run.jet > 0 || run.shoe > 0) && Math.floor(run.t * 2) !== Math.floor((run.t - dt) * 2)) refreshBadges();
    fpsT += dt;
    fpsN++;
    if (fpsT > 1) {
      if (DEBUG) ui.fps.textContent = Math.round(fpsN / fpsT) + ' fps';
      fpsT = 0;
      fpsN = 0;
    }
    ui.coins.textContent = run.coins;
  }
  var fpsT = 0;
  var fpsN = 0;
  function nearestLane(x) {
    var best = 0;
    for (var i = 1; i < 3; i++) if (Math.abs(LANE_X[i] - x) < Math.abs(LANE_X[best] - x)) best = i;
    return best;
  }

  // ---------------- 绘制 ----------------
  var BUILD_COLORS = ['#f2b880', '#e88f7a', '#b7d6f0', '#f6d77a', '#c6b4ef', '#9fd8c0'];
  function drawWorld() {
    var hz = horizon();
    var sky = ctx.createLinearGradient(0, 0, 0, hz);
    sky.addColorStop(0, '#4a7bd8');
    sky.addColorStop(1, '#a9d4ff');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, hz + 1);
    // 远景城市剪影
    ctx.fillStyle = '#86aee6';
    var off = ((run ? run.travel : time * 8) * 0.6) % 60;
    for (var i = -1; i < 14; i++) {
      var bx = i * 60 - off - cam.x * 8;
      var bh = 20 + ((i * 37) % 5) * 9;
      ctx.fillRect(bx, hz - bh, 44, bh);
    }
    // 地面
    ctx.fillStyle = '#7ccf6b';
    ctx.fillRect(0, hz, W, H - hz);
    var travel = run ? run.travel : time * 8;
    // 轨道路基
    poly([proj(-2.8, 0, 200), proj(2.8, 0, 200), proj(2.8, 0, -CAM_BACK + 0.6), proj(-2.8, 0, -CAM_BACK + 0.6)], '#9c8a7a');
    // 枕木
    var s0 = travel % 2;
    for (var z = 120 - s0; z > -CAM_BACK + 0.6; z -= 2) {
      for (var l = 0; l < 3; l++) {
        poly([proj(LANE_X[l] - 0.75, 0, z), proj(LANE_X[l] + 0.75, 0, z), proj(LANE_X[l] + 0.75, 0, z + 0.4), proj(LANE_X[l] - 0.75, 0, z + 0.4)], '#6b5547');
      }
    }
    // 铁轨
    for (var l2 = 0; l2 < 3; l2++) {
      for (var side = -1; side <= 1; side += 2) {
        var rx = LANE_X[l2] + side * 0.5;
        poly([proj(rx - 0.05, 0.02, 160), proj(rx + 0.05, 0.02, 160), proj(rx + 0.05, 0.02, -CAM_BACK + 0.6), proj(rx - 0.05, 0.02, -CAM_BACK + 0.6)], '#d7dae2');
      }
    }
    // 两侧楼房（内侧墙面）
    var seg = 9;
    var base = Math.floor(travel / seg);
    for (var k = 16; k >= 0; k--) {
      var wz = (base + k) * seg;
      var zz = wz - travel;
      var idx = (base + k) % BUILD_COLORS.length;
      var h1 = 3.5 + ((base + k) * 7) % 4;
      var h2 = 3.5 + ((base + k) * 5) % 4;
      box(-9, -4.2, 0, h1, zz, zz + seg - 1, BUILD_COLORS[idx]);
      box(4.2, 9, 0, h2, zz, zz + seg - 1, BUILD_COLORS[(idx + 3) % BUILD_COLORS.length]);
    }
  }
  function drawObj(o, z) {
    if (o.t === 'block') {
      var x = LANE_X[o.lane];
      box(x - 0.72, x + 0.72, 0, 2.3, z, z + o.len, o.color);
      // 车窗
      var a = proj(x - 0.5, 1.9, z);
      var b = proj(x + 0.5, 1.2, z);
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    } else if (o.t === 'hurdle') {
      var hx = LANE_X[o.lane];
      box(hx - 0.7, hx + 0.7, 0.35, 0.6, z, z + 0.2, '#ffffff');
      var p = proj(hx - 0.7, 0.6, z);
      var q = proj(hx + 0.7, 0.35, z);
      ctx.fillStyle = '#e2574c';
      var w = (q.x - p.x) / 6;
      for (var i = 0; i < 6; i += 2) ctx.fillRect(p.x + i * w, p.y, w, q.y - p.y);
      box(hx - 0.7, hx - 0.6, 0, 0.35, z, z + 0.1, '#555555');
      box(hx + 0.6, hx + 0.7, 0, 0.35, z, z + 0.1, '#555555');
    } else if (o.t === 'bar') {
      var bx = LANE_X[o.lane];
      box(bx - 0.75, bx - 0.62, 0, 1.6, z, z + 0.15, '#444a55');
      box(bx + 0.62, bx + 0.75, 0, 1.6, z, z + 0.15, '#444a55');
      box(bx - 0.75, bx + 0.75, 1.15, 1.6, z, z + 0.15, '#f0a030');
    } else if (o.t === 'coin') {
      if (o.got) return;
      var cp = proj(LANE_X[o.lane], o.y, z);
      var r = cp.s * 0.26;
      var sx = Math.abs(Math.cos(time * 5 + o.wz));
      ctx.fillStyle = '#f3c623';
      ctx.beginPath();
      ctx.ellipse(cp.x, cp.y, Math.max(1, r * (0.3 + sx * 0.7)), r, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff6b0';
      ctx.beginPath();
      ctx.ellipse(cp.x - r * 0.2 * sx, cp.y - r * 0.2, Math.max(0.5, r * 0.35 * sx), r * 0.35, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (o.t === 'perk') {
      if (o.got) return;
      var pp = proj(LANE_X[o.lane], o.y + Math.sin(time * 3) * 0.15, z);
      ctx.fillStyle = 'rgba(255,210,63,0.9)';
      ctx.beginPath();
      ctx.arc(pp.x, pp.y, pp.s * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '900 ' + pp.s * 0.5 + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', pp.x, pp.y);
    } else if (o.t === 'gate') {
      drawGate(o, z);
    }
  }
  function drawGate(g, z) {
    for (var i = 0; i < 3; i++) {
      var x = LANE_X[i];
      var col = '#3d7be0';
      if (g.done) col = i === g.q.correct ? '#3ddc84' : i === g.result ? '#ff5a5f' : '#7a8597';
      else if (g.cut === i) col = '#7a8597';
      box(x - 0.82, x - 0.66, 0, 2.6, z, z + 0.2, '#2a3550');
      box(x + 0.66, x + 0.82, 0, 2.6, z, z + 0.2, '#2a3550');
      box(x - 0.82, x + 0.82, 2.6, 3.4, z, z + 0.2, col);
      // 门上的字（远处小，近处大；主要读屏幕下方的大字）
      var a = proj(x - 0.82, 3.4, z);
      var b = proj(x + 0.82, 2.6, z);
      var fs = Math.min(40, (b.y - a.y) * 0.42);
      if (fs > 6) {
        var txt = g.q.opts[i];
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 ' + fs + 'px -apple-system, "PingFang SC", sans-serif';
        var maxW = (b.x - a.x) * 0.92;
        var tw = ctx.measureText(txt).width;
        if (tw > maxW) ctx.font = '800 ' + fs * (maxW / tw) + 'px -apple-system, "PingFang SC", sans-serif';
        ctx.fillText(txt, (a.x + b.x) / 2, (a.y + b.y) / 2);
      }
      // 门洞的光幕
      var p = proj(x - 0.66, 2.6, z + 0.1);
      var q = proj(x + 0.66, 0, z + 0.1);
      ctx.fillStyle = g.done ? 'rgba(255,255,255,0.05)' : 'rgba(160,210,255,0.18)';
      ctx.fillRect(p.x, p.y, q.x - p.x, q.y - p.y);
    }
  }
  function drawPlayer() {
    var p = proj(run.px, run.py, 0);
    var s = p.s;
    if (run.invul > 0 && run.invul < 5 && Math.floor(run.invul * 12) % 2 === 0) return;
    var rolling = run.rollT > 0;
    // 影子
    var sh = proj(run.px, 0, 0);
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.ellipse(sh.x, sh.y, s * 0.42, s * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    if (rolling) {
      ctx.fillStyle = '#ff7a3d';
      ctx.beginPath();
      ctx.arc(p.x, p.y - s * 0.35, s * 0.36, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffd9b8';
      ctx.beginPath();
      ctx.arc(p.x + Math.cos(time * 20) * s * 0.18, p.y - s * 0.35 + Math.sin(time * 20) * s * 0.18, s * 0.12, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    var step = Math.sin(run.stepT);
    var air = run.py > 0.05;
    // 腿
    ctx.fillStyle = '#2b3a67';
    var legH = s * 0.42;
    var lx = s * 0.13;
    ctx.fillRect(p.x - lx - s * 0.08, p.y - legH + (air ? -s * 0.1 : step * s * 0.06), s * 0.15, legH);
    ctx.fillRect(p.x + lx - s * 0.07, p.y - legH + (air ? s * 0.0 : -step * s * 0.06), s * 0.15, legH);
    // 身体（卫衣）
    ctx.fillStyle = '#ff7a3d';
    roundRect(p.x - s * 0.3, p.y - s * 1.05, s * 0.6, s * 0.66, s * 0.16);
    // 书包
    ctx.fillStyle = '#3d7be0';
    roundRect(p.x - s * 0.22, p.y - s * 0.98, s * 0.44, s * 0.46, s * 0.1);
    ctx.fillStyle = '#ffd23f';
    ctx.fillRect(p.x - s * 0.12, p.y - s * 0.8, s * 0.24, s * 0.05);
    // 头
    ctx.fillStyle = '#3a2a22';
    ctx.beginPath();
    ctx.arc(p.x, p.y - s * 1.22, s * 0.22, 0, Math.PI * 2);
    ctx.fill();
    // 手臂
    ctx.strokeStyle = '#ff7a3d';
    ctx.lineWidth = s * 0.11;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(p.x - s * 0.3, p.y - s * 0.95);
    ctx.lineTo(p.x - s * 0.42, p.y - s * 0.62 - step * s * 0.12);
    ctx.moveTo(p.x + s * 0.3, p.y - s * 0.95);
    ctx.lineTo(p.x + s * 0.42, p.y - s * 0.62 + step * s * 0.12);
    ctx.stroke();
  }
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.fill();
  }
  var time = 0;
  var lastDt = 0.016;
  function draw() {
    if (use3d) {
      W3.render(mode === 'home' ? null : run, objs, mode === 'run' || mode === 'home' || mode === 'dying' || mode === 'over' ? lastDt : 0);
      ui.vig.style.opacity = run && run.slow < 0.95 ? String((1 - run.slow) * 1.6) : '0';
      return;
    }
    ctx.clearRect(0, 0, W, H);
    drawWorld();
    if (!run) return;
    var list = objs.map(function (o) {
      return { o: o, z: o.wz - run.travel };
    }).filter(function (x) {
      return x.z < 140;
    });
    list.sort(function (a, b) {
      return b.z - a.z;
    });
    var playerDrawn = false;
    for (var i = 0; i < list.length; i++) {
      if (!playerDrawn && list[i].z < 0) {
        drawPlayer();
        playerDrawn = true;
      }
      drawObj(list[i].o, list[i].z);
    }
    if (!playerDrawn) drawPlayer();
    // 慢动作暗角
    if (run.slow < 0.9) {
      var k = (1 - run.slow) * 0.9;
      var gr = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
      gr.addColorStop(0, 'rgba(20,30,60,0)');
      gr.addColorStop(1, 'rgba(20,30,60,' + k * 0.55 + ')');
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, W, H);
    }
  }

  // ---------------- 流程与界面 ----------------
  function show(el, on) {
    el.classList.toggle('hidden', !on);
  }
  // ---------------- 暂停 ----------------
  function togglePause() {
    if (mode === 'run') {
      mode = 'pause';
      endHold();
      ui.pauseSum.textContent = Math.floor(run.travel) + ' 米 · 答对 ' + run.right + '/' + run.asked;
      show(ui.pause, true);
      ui.tut.classList.add('hidden');
    } else if (mode === 'pause') {
      show(ui.pause, false);
      mode = 'run';
      if (run.tut) ui.tut.classList.remove('hidden');
      last = 0;
    }
  }
  ui.pauseBtn.addEventListener('click', togglePause);
  ui.resumeBtn.addEventListener('click', togglePause);
  // 完成跑酷：随时收工，直接看本局完成情况
  ui.finishBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (mode !== 'run' || !run) return;
    run.finished = true;
    gameOver();
  });
  ui.endBtn.addEventListener('click', function () {
    show(ui.pause, false);
    gameOver();
  });
  ui.quitBtn.addEventListener('click', function () {
    show(ui.pause, false);
    bankDist();
    goHome();
  });
  // ---------------- 设置面板 ----------------
  function renderQuick() {
    ui.qMusic.classList.toggle('off', !save.settings.music);
    ui.qTts.classList.toggle('off', !save.settings.tts);
    ui.qTts.classList.toggle('hidden', !TTS_OK && !HAS_VOICE);
  }
  ui.qMusic.addEventListener('click', function () {
    audio();
    save.settings.music = !save.settings.music;
    applySettings();
    renderQuick();
    persist();
    toastShort(save.settings.music ? '背景音乐已打开' : '背景音乐已关闭');
  });
  ui.qTts.addEventListener('click', function () {
    save.settings.tts = !save.settings.tts;
    if (!save.settings.tts) stopSpeak();
    renderQuick();
    persist();
    toastShort(save.settings.tts ? '答案朗读已打开' : '答案朗读已关闭');
  });
  function applySettings() {
    if (!Snd) return;
    Snd.setStyle(3);
    Snd.setMusic(save.settings.music);
    Snd.setMusicVolume(save.settings.musicVol);
    Snd.setSfxVolume(save.settings.sfxVol);
  }
  function renderSettings() {
    ui.setTut.textContent = save.tutDone ? '重看' : '下次开跑播放';
    ui.setMusic.textContent = save.settings.music ? '开' : '关';
    ui.setMusic.classList.toggle('off', !save.settings.music);
    ui.setMusicVol.value = Math.round(save.settings.musicVol * 100);
    ui.setSfxVol.value = Math.round(save.settings.sfxVol * 100);
    ui.setTts.textContent = save.settings.tts ? '开' : '关';
    ui.setTts.classList.toggle('off', !save.settings.tts);
    ui.setTtsVol.value = Math.round(save.settings.ttsVol * 100);
    ui.ttsRow.classList.toggle('hidden', !TTS_OK && !HAS_VOICE);
    ui.ttsVolRow.classList.toggle('hidden', !TTS_OK && !HAS_VOICE);
    ui.ttsNote.classList.toggle('hidden', TTS_OK || HAS_VOICE);
  }
  var settingsFrom = 'home';
  function openSettings(from) {
    settingsFrom = from;
    renderSettings();
    show(ui.settings, true);
  }
  ui.setMusic.addEventListener('click', function () {
    audio();
    save.settings.music = !save.settings.music;
    applySettings();
    renderSettings();
    persist();
  });
  ui.setTts.addEventListener('click', function () {
    save.settings.tts = !save.settings.tts;
    renderSettings();
    persist();

  });
  ui.setMusicVol.addEventListener('input', function () {
    save.settings.musicVol = ui.setMusicVol.value / 100;
    applySettings();
  });
  ui.setSfxVol.addEventListener('input', function () {
    save.settings.sfxVol = ui.setSfxVol.value / 100;
    applySettings();
  });
  ui.setSfxVol.addEventListener('change', function () {
    SFX.coin();
    persist();
  });
  ui.setTtsVol.addEventListener('change', function () {
    save.settings.ttsVol = ui.setTtsVol.value / 100;
    persist();
    var demo = C.UNITS[0];
    if (demo) speakUnit(demo);
  });
  ui.setMusicVol.addEventListener('change', persist);
  ui.setClose.addEventListener('click', function () {
    show(ui.settings, false);
    renderQuick();
  });
  ui.setBtn.addEventListener('click', function () {
    audio();
    openSettings('home');
  });
  ui.pauseSetBtn.addEventListener('click', function () {
    openSettings('pause');
  });
  function startRun() {
    if (save.mode === 'grow' && !buildQueue(save.runs + 1).length) {
      toast('这个范围已经全部掌握了！换个章节，或切到「自由练习」');
      openBook();
      return;
    }
    audio();
    applySettings();
    renderQuick();
    if (use3d) {
      W3.setUnlocked(unlockedAt(save.totalDist || 0));
      W3.clear();
    }
    if (Snd && Snd.setLevel) Snd.setLevel(0);
    if (Snd && Snd.setSong) Snd.setSong(0);
    save.runs++; // 新的一轮（错题「下 n 轮再出」按这个计数）
    persist();
    newRun();
    mode = 'run';
    show(ui.home, false);
    show(ui.over, false);
    show(ui.dex, false);
    show(ui.book, false);
    show(ui.rank, false);
    show(ui.hud, true);
    ui.quiz.classList.add('hidden');
    refreshBadges();
    if (!save.tutDone) tutStart();
    generate();
    refreshProgress();
    pumpVoice();
  }
  // 撞到漂浮奖励：随机给一个当前还能拿的增益，弹一句提示，不打断奔跑
  function grantPerk(forceId) {
    var opts = PERKS.filter(function (p) {
      if (forceId) return p.id === forceId;
      if (!p.stack && run.perks[p.id]) return false;
      if (p.id === 'heart' && run.hearts >= 3) return false;
      if (p.id === 'shield' && run.shield >= 1) return false;
      if ((p.id === 'jet' || p.id === 'shoe') && (run.jet > 0 || run.shoe > 0)) return false;
      return true;
    });
    if (!opts.length) {
      addCoins(30);
      toast('金币 +30');
      SFX.good();
      return;
    }
    var totW = opts.reduce(function (a, b) {
      return a + (b.w || 1);
    }, 0);
    var rw = Math.random() * totW;
    var p = opts[opts.length - 1];
    for (var pi = 0; pi < opts.length; pi++) {
      rw -= opts[pi].w || 1;
      if (rw <= 0) {
        p = opts[pi];
        break;
      }
    }
    if (p.id === 'jet') {
      run.jet = 6;
      var L = run.speed * 6;
      for (var cz = 4; cz < L; cz += 1.6) add({ t: 'coin', lane: Math.round(1 + Math.sin(cz / 9)), wz: run.travel + cz, y: 5.6 });
    } else if (p.id === 'shoe') run.shoe = 10;
    else if (p.id === 'shield') run.shield++;
    else if (p.id === 'heart') run.hearts++;
    else if (p.id === 'hint') run.hints += 3;
    else run.perks[p.id] = true;
    refreshBadges();
    SFX.good();
    flash('good');
    vib('medium');
    toast(p.name + '：' + p.desc);
  }
  function openPerk() {
    mode = 'perk';
    var opts = shuffle(PERKS.filter(function (p) {
      if (!p.stack && run.perks[p.id]) return false;
      if (p.id === 'heart' && run.hearts >= 3) return false;
      if (p.id === 'shield' && run.shield >= 1) return false;
      if ((p.id === 'jet' || p.id === 'shoe') && (run.jet > 0 || run.shoe > 0)) return false;
      return true;
    })).slice(0, 3);
    ui.perkList.innerHTML = '';
    opts.forEach(function (p) {
      var d = document.createElement('div');
      d.className = 'perk-card';
      d.innerHTML = '<div class="perk-ico">' + p.ico + '</div><div><div class="perk-name">' + p.name + '</div><div class="perk-desc">' + p.desc + '</div></div>';
      d.addEventListener('click', function () {
        if (p.id === 'shield') run.shield++;
        else if (p.id === 'heart') run.hearts++;
        else if (p.id === 'hint') run.hints += 3;
        else run.perks[p.id] = true;
        refreshBadges();
        show(ui.perk, false);
        mode = 'run';
        SFX.good();
      });
      ui.perkList.appendChild(d);
    });
    show(ui.perk, true);
  }
  // 课本顺序：书 → 章 → 教材正文里出现的先后（content-order.js，由 tools/bank/order.py 生成）→ 组内答案顺序
  function byBook(a, b) {
    var O = C.ORDER || {};
    var bs = books();
    return bs.indexOf(a.group.course) - bs.indexOf(b.group.course) || a.group.ch - b.group.ch || (O[a.group.id] || 0) - (O[b.group.id] || 0) || (a.idx || 0) - (b.idx || 0);
  }
  function unitRow(u, showFull) {
    var m = save.stats[u.id];
    var rate = m && m.n ? m.c / m.n : 0;
    var col = !m || !m.n ? '#7a8597' : rate >= 0.8 ? '#3ddc84' : rate >= 0.5 ? '#ffd23f' : '#ff5a5f';
    return '<div class="unit"><div class="unit-head"><span class="unit-ans"><small class="stars">' + STARS[u.group.tier || 2] + '</small> ' + u.answer + (save.done[u.id] ? ' <small class="done-tag">已掌握</small>' : '') + '</span><span class="unit-rate" style="color:' + col + '">' +
      rateText(u.id) + (m && m.n ? ' <small style="opacity:.6">(' + m.c + '/' + m.n + ')</small>' : '') + '</span></div>' +
      (showFull ? '<div class="unit-full">' + u.full + '</div>' : '<div class="unit-full">' + u.prompt + '</div>') +
      '<div class="bar"><i style="width:' + Math.round(rate * 100) + '%;background:' + col + '"></i></div></div>';
  }
  function gameOver() {
    ui.tut.classList.add('hidden');
    mode = 'over';
    endHold();
    if (TTS_OK) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {}
    }
    hideGuess();
    var allDone = save.mode === 'grow' && doneCount(scopeUnits()) === scopeUnits().length;
    ui.overTitle.textContent = run.finished ? '本局完成！' : run.win ? (allDone ? '这个范围全部掌握！' : run.later.length ? '本轮跑完！' + run.later.length + ' 题下轮再考' : '本轮通关！') : run.deathMsg ? run.deathMsg : '本局结束';
    if (run.win) SFX.combo();
    ui.quiz.classList.add('hidden');
    show(ui.hud, false);
    var d = Math.floor(run.travel);
    var oldBest = save.best;
    var newBest = d > save.best && run.asked > 0;
    save.best = Math.max(save.best, d);
    save.coins += run.coins;
    // 学习足迹：每局记一条（最多留 200 条）
    var mastered = totalDone();
    save.history = save.history || [];
    var prevH = save.history[save.history.length - 1];
    var bestRight = 0;
    save.history.forEach(function (h) {
      bestRight = Math.max(bestRight, h.right || 0);
    });
    var gotAns = run.gotRight.map(function (id) {
      var u = C.UNITS.filter(function (x) {
        return x.id === id;
      })[0];
      return u ? u.answer : '';
    }).filter(Boolean);
    var hEntry = { t: Date.now(), asked: run.asked, right: run.right, dist: d, mastered: mastered, book: save.course, scope: chapterLabel(), mode: save.mode, combo: run.bestCombo,
      got: gotAns.slice(0, 8), gotN: gotAns.length, later: run.later.length, end: run.finished ? 'finish' : run.win ? 'win' : run.deathMsg ? 'dead' : 'end', ev: [] };
    save.history.push(hEntry);
    if (save.history.length > 200) save.history.splice(0, save.history.length - 200);
    persist();
    var cheers = [];
    if (newBest && oldBest > 0) cheers.push(['纪', '突破历史纪录！', d + ' 米（原纪录 ' + oldBest + ' 米）']);
    else if (newBest) cheers.push(['纪', '第一份纪录诞生', d + ' 米']);
    if (run.right > bestRight && bestRight > 0) cheers.push(['对', '单局答对最多！', run.right + ' 题（原来最多 ' + bestRight + ' 题）']);
    var gainM = prevH ? mastered - (prevH.mastered || 0) : run.gotRight.length;
    if (gainM > 0) cheers.push(['+', '本局新掌握 ' + gainM + ' 题', '累计已掌握 ' + mastered + ' 题']);
    renderCheers(cheers);
    if (!run.snap && use3d && W3.photo) {
      // 这局没拍到过门照片：对着下一道门补拍一张
      var ng2 = objs.filter(function (o) {
        return o.t === 'gate' && o.wz > run.travel;
      }).sort(function (a, b) {
        return a.wz - b.wz;
      })[0];
      try {
        if (ng2) {
          W3.render(run, objs, 0);
          run.snap = W3.photo(run, ng2.wz);
        }
      } catch (e) {}
    }
    if (!run.snap && run.preSnap) {
      run.snap = run.preSnap;
    }
    shareCtx = { snap: run.snap || '', d: d, asked: run.asked, right: run.right, combo: run.bestCombo, got: run.gotRight.length ? run.gotRight.slice() : C.UNITS.filter(function (u) {
        return run.seen[u.id] && run.later.indexOf(u.id) < 0;
      }).map(function (u) {
        return u.id;
      }), cheers: cheers, book: save.course, scope: chapterLabel(),
      wrong: C.UNITS.filter(function (u) {
        return run.seen[u.id] && run.gotRight.indexOf(u.id) < 0 && run.later.indexOf(u.id) >= 0;
      }), seen: C.UNITS.filter(function (u) {
        return run.seen[u.id];
      }) };
    ui.shareOpen.classList.toggle('hot', cheers.some(function (c) {
      return c[0] === '纪' || c[0] === '升' || c[0] === '对';
    }));
    ui.shareOpen.style.display = run.asked ? '' : 'none';
    hEntry.ev = cheers.filter(function (c) {
      return c[0] !== '+';
    }).map(function (c) {
      return c[1];
    }).concat(run.newUnlocks.map(function (t) {
      return '解锁场景「' + sceneName(t) + '」';
    }));
    persistLocal();
    if (newBest || (run.right > bestRight && bestRight > 0)) {
      SFX.combo();
      if (use3d) W3.burst();
    }
    ui.overSum.innerHTML = '<div><b>' + d + '<small>米</small></b><span>' + (newBest ? '新纪录' : '距离') + '</span></div><div><b>' + run.coins + '</b><span>金币</span></div><div><b>' +
      run.doneN + '/' + run.total + '</b><span>本轮进度</span></div><div><b>' + run.bestCombo + '</b><span>最高连对</span></div>';
    bankDist();
    submitScores(d, function (ups) {
      if (mode !== 'over' || !ups.length) return;
      ups.forEach(function (u) {
        var name = u.board === 1 ? '掌握榜' : '距离榜';
        cheers.push(['升', u.from ? name + '排名上升 ' + (u.from - u.to) + ' 位！' : '首次登上' + name + '！', u.from ? '第 ' + u.from + ' 名 → 第 ' + u.to + ' 名' : '当前第 ' + u.to + ' 名']);
      });
      renderCheers(cheers);
      ui.shareOpen.classList.add('hot');
      ups.forEach(function (u) {
        hEntry.ev.push((u.board === 1 ? '掌握榜' : '距离榜') + (u.from ? '升到第 ' + u.to + ' 名' : '上榜第 ' + u.to + ' 名'));
      });
      persistLocal();
      renderFoot();
      SFX.combo();
      vib('medium');
      rankState.cache = {};
      loadRank('over');
    });
    footShow = 15;
    renderFoot(ui.footBody);
    loadRank('over');
    if (save.mode === 'grow') {
      renderGrowHint();
      var got = run.gotRight.map(function (id) {
        return C.UNITS.filter(function (u) {
          return u.id === id;
        })[0];
      }).filter(Boolean);
      var miss = C.UNITS.filter(function (u) {
        return run.seen[u.id] && run.gotRight.indexOf(u.id) < 0;
      });
      ui.overList.innerHTML = (got.length ? got.map(function (u) {
        return guessRow(u);
      }).join('') : '') + (miss.length ? '<div class="course-h">下一轮或之后几轮再考的</div>' + miss.map(function (u) {
        return unitRow(u, true);
      }).join('') : '') || '<div class="over-sub">这局还没钻过门，再跑远一点吧</div>';
    } else {
      ui.overHint.textContent = '这局遇到的考点（胜率从低到高）';
      var units = C.UNITS.filter(function (u) {
        return run.seen[u.id];
      });
      units.sort(function (a, b) {
        return mastery(a.id) - mastery(b.id);
      });
      ui.overList.innerHTML = units.length ? units.map(function (u) {
        return unitRow(u, true);
      }).join('') : '<div class="over-sub">这局还没钻过门，再跑远一点吧</div>';
    }
    if (run.newUnlocks.length) {
      ui.overHint.innerHTML = '<span class="unlock-note">解锁新场景：' + run.newUnlocks.map(sceneName).join('、') + '</span><br>' + ui.overHint.innerHTML;
    }
    overTab('secDone');
    show(ui.over, true);
    ui.over.scrollTop = 0;
  }
  // ===================== 晒战绩：分享图 + 发笔记 / 发给好友 / 评论区晒 / 存相册 =====================
  var shareCtx = null;
  var shareTpl = 'score';
  var shareUrl = '';
  var shareQuiz = null;
  // ---- 画布排版工具：所有文字都先量宽度，放不下就缩字号 / 换行 / 省略，保证不溢出 ----
  var FONT = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
  function setF(g, size, w) {
    g.font = (w || 900) + ' ' + size + 'px ' + FONT;
  }
  function fitF(g, text, maxW, size, w, min) {
    setF(g, size, w);
    while (g.measureText(text).width > maxW && size > (min || 18)) {
      size -= 2;
      setF(g, size, w);
    }
    return size;
  }
  function ellip(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    while (text.length > 1 && g.measureText(text + '…').width > maxW) text = text.slice(0, -1);
    return text + '…';
  }
  function lines(g, text, maxW) {
    var out = [];
    var line = '';
    for (var i = 0; i < text.length; i++) {
      var t = line + text[i];
      if (g.measureText(t).width > maxW && line) {
        out.push(line);
        line = text[i];
      } else line = t;
    }
    if (line) out.push(line);
    return out;
  }
  // 文字块：从 size 开始缩，直到行数 ≤ maxLines；仍放不下最后一行加省略号。返回 {ls, size}
  function block(g, text, maxW, size, maxLines, w, min) {
    var ls;
    for (;;) {
      setF(g, size, w);
      ls = lines(g, text, maxW);
      if (ls.length <= maxLines || size <= (min || 24)) break;
      size -= 2;
    }
    if (ls.length > maxLines) {
      ls = ls.slice(0, maxLines);
      ls[maxLines - 1] = ellip(g, ls[maxLines - 1] + '…', maxW);
    }
    return { ls: ls, size: size };
  }
  function rr(g, x, y, w, h, r0) {
    g.beginPath();
    g.moveTo(x + r0, y);
    g.arcTo(x + w, y, x + w, y + h, r0);
    g.arcTo(x + w, y + h, x, y + h, r0);
    g.arcTo(x, y + h, x, y, r0);
    g.arcTo(x, y, x + w, y, r0);
    g.closePath();
  }
  // 文字记录：每段文字画出时记下它占的框，调试时检查是否互相重叠
  var TB = [];
  function fsize(g) {
    var m = /(\d+)px/.exec(g.font);
    return m ? +m[1] : 30;
  }
  function T(g, text, x, y) {
    g.fillText(text, x, y);
    var w = g.measureText(text).width;
    var sz = fsize(g);
    var x0 = g.textAlign === 'center' ? x - w / 2 : g.textAlign === 'right' ? x - w : x;
    var top = g.textBaseline === 'middle' ? y - sz * 0.55 : y - sz * 0.88;
    TB.push({ t: text, x0: x0, x1: x0 + w, y0: top, y1: top + sz * 1.08 });
  }
  function pill(g, text, x, y, size, bg, fg, align, maxW) {
    setF(g, size, 900);
    if (maxW) text = ellip(g, text, maxW - size * 1.2);
    var w = g.measureText(text).width + size * 1.2;
    var h = size * 1.75;
    var x0 = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    rr(g, x0, y, w, h, h / 2);
    g.fillStyle = bg;
    g.fill();
    g.fillStyle = fg;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    T(g, text, x0 + w / 2, y + h / 2 + 1);
    g.textBaseline = 'alphabetic';
    return w;
  }
  function loadImg(src) {
    return new Promise(function (res) {
      if (!src) return res(null);
      var im = new Image();
      im.onload = function () {
        res(im);
      };
      im.onerror = function () {
        res(null);
      };
      im.src = src;
    });
  }
  // 顶部「游戏画面」区：有截图用截图（裁到人物和门所在的中下部），没有就画一条简笔跑道
  function drawPhoto(g, im, W, H) {
    if (im) {
      // 照片按目标比例居中裁切（照片本身就是横幅：下方人物、上方答题门）
      var ra = W / H;
      var sw = im.width;
      var sh = sw / ra;
      if (sh > im.height) {
        sh = im.height;
        sw = sh * ra;
      }
      g.drawImage(im, (im.width - sw) / 2, (im.height - sh) / 2, sw, sh, 0, 0, W, H);
    } else {
      var sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#3f78e0');
      sky.addColorStop(1, '#bfe0ff');
      g.fillStyle = sky;
      g.fillRect(0, 0, W, H);
      // 简笔跑道：透视铁轨 + 枕木 + 三块答题牌
      var hz = H * 0.3;
      g.fillStyle = '#9a8b7a';
      g.beginPath();
      g.moveTo(W * 0.44, hz);
      g.lineTo(W * 0.56, hz);
      g.lineTo(W * 1.05, H);
      g.lineTo(W * -0.05, H);
      g.fill();
      g.fillStyle = '#6b5641';
      for (var s1 = 0; s1 < 14; s1++) {
        var tt = s1 / 14;
        var yy = hz + (H - hz) * tt * tt;
        var half = W * (0.06 + 0.5 * tt * tt);
        g.fillRect(W / 2 - half, yy, half * 2, 4 + 14 * tt);
      }
      g.strokeStyle = '#d7dde6';
      g.lineWidth = 5;
      [-0.33, -0.12, 0.12, 0.33].forEach(function (k) {
        g.beginPath();
        g.moveTo(W / 2 + k * W * 0.12, hz);
        g.lineTo(W / 2 + k * W * 1.6, H);
        g.stroke();
      });
      var cols = ['#2f6fe0', '#2f6fe0', '#22b86a'];
      for (var i = 0; i < 3; i++) {
        var x = W * (0.32 + i * 0.18);
        g.fillStyle = '#2b3448';
        g.fillRect(x - 50, hz + 30, 8, 90);
        g.fillRect(x + 42, hz + 30, 8, 90);
        g.fillStyle = cols[i];
        g.fillRect(x - 56, hz + 10, 112, 36);
      }
    }
    var fade = g.createLinearGradient(0, H * 0.45, 0, H);
    fade.addColorStop(0, 'rgba(20,33,63,0)');
    fade.addColorStop(1, 'rgba(20,33,63,1)');
    g.fillStyle = fade;
    g.fillRect(0, 0, W, H);
  }
  // 分享卡排版：从上往下顺序摆放，每一块都有固定高度预算，放不下的内容缩字号 / 少显示，绝不叠在一起
  function drawShare(im) {
    var W = 1080;
    var H = 1440;
    var P = 64;
    var FOOT = 130; // 底部黄条高度
    TB = [];
    var c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    var g = c.getContext('2d');
    g.fillStyle = '#14213f';
    g.fillRect(0, 0, W, H);
    var bk = shareCtx.book;
    var score = shareTpl === 'score';
    var photoH = score ? 700 : 540;
    drawPhoto(g, im, W, photoH);
    // 顶部两个标签：左品牌，右书名（限宽，不会撞到一起）
    var lw = pill(g, '跑酷背书', P, 48, 34, '#ffd23f', '#1d2b4a');
    var scope = shareCtx.scope !== '全书' ? ' · ' + shareCtx.scope.split('、')[0] + (shareCtx.scope.indexOf('、') >= 0 ? '等' : '') : '';
    pill(g, bk + scope, W - P, 48, 30, 'rgba(255,255,255,.92)', BOOK_COL[bk] || '#b8323a', 'right', W - 2 * P - lw - 30);
    // 照片下部的大标题（两行，各自限宽）
    g.textAlign = 'left';
    g.shadowColor = 'rgba(0,0,0,.45)';
    g.shadowBlur = 18;
    var t1 = score ? '跑酷闯关' : '边跑酷边背考点';
    var t2 = score ? '无痛背完期末考点' : '这题我差点翻车，你来试试？';
    g.fillStyle = '#fff';
    var s1 = fitF(g, t1, W - 2 * P, score ? 104 : 84);
    var s2b = Math.round(s1 * 0.74);
    setF(g, s2b, 900);
    var s2 = fitF(g, t2, W - 2 * P, s2b);
    var yb2 = photoH - 44; // 第二行基线
    var yb1 = yb2 - s2 - 22; // 第一行基线：与第二行留 22px 间距
    T(g, t1, P, yb1);
    g.fillStyle = '#ffd23f';
    setF(g, s2, 900);
    T(g, t2, P, yb2);
    g.shadowBlur = 0;
    g.shadowColor = 'transparent';
    var y = photoH + 32;
    var limit = H - FOOT - 24; // 内容区下边界
    if (score) {
      // 三格数据（高 160）
      var acc = shareCtx.asked ? Math.round((shareCtx.right / shareCtx.asked) * 100) : 0;
      var cells = [[String(shareCtx.right), '这局答对（题）'], [acc + '%', '正确率'], [String(shareCtx.combo), '最高连对']];
      var cw = (W - 2 * P - 2 * 24) / 3;
      cells.forEach(function (cl, i) {
        var x = P + i * (cw + 24);
        rr(g, x, y, cw, 160, 26);
        g.fillStyle = i === 0 ? '#ff2442' : 'rgba(255,255,255,.1)';
        g.fill();
        g.textAlign = 'center';
        g.fillStyle = '#fff';
        fitF(g, cl[0], cw - 40, 80);
        T(g, cl[0], x + cw / 2, y + 92);
        g.fillStyle = 'rgba(255,255,255,.85)';
        fitF(g, cl[1], cw - 30, 28, 700);
        T(g, cl[1], x + cw / 2, y + 138);
      });
      y += 160 + 56;
      // 三步卖点条固定在内容区最下面（高 70），剩下的空间给考点标签
      var stepsY = limit - 70;
      var ch = shareCtx.cheers[0];
      var cheerY = ch ? stepsY - 24 : stepsY; // 高光一行的基线
      var chipsBottom = ch ? cheerY - 32 - 18 : stepsY - 24;
      var got = shareCtx.got.map(function (id) {
        var u = C.UNITS.filter(function (x) {
          return x.id === id;
        })[0];
        return u ? u.answer : '';
      }).filter(Boolean);
      g.textAlign = 'left';
      g.fillStyle = '#fff';
      setF(g, 34, 900);
      T(g, got.length ? '边跑边记住了 ' + got.length + ' 个考点' : '跑一局，考点就记住了', P, y);
      y += 22;
      var rowH = 62;
      var rows = Math.max(0, Math.min(2, Math.floor((chipsBottom - y) / rowH)));
      var cx = P;
      var row = 0;
      setF(g, 30, 800);
      for (var k = 0; k < got.length && row < rows; k++) {
        var tx = ellip(g, got[k], 340);
        var tw = g.measureText(tx).width + 40;
        if (cx + tw > W - P) {
          row++;
          cx = P;
          if (row >= rows) break;
        }
        rr(g, cx, y + row * rowH, tw, 48, 24);
        g.fillStyle = 'rgba(61,220,132,.18)';
        g.fill();
        g.fillStyle = '#7ff0b0';
        T(g, tx, cx + 20, y + row * rowH + 34);
        cx += tw + 12;
      }
      if (ch) {
        g.fillStyle = '#ffd23f';
        g.textAlign = 'left';
        var ct = '★ ' + ch[1] + '  ' + ch[2];
        fitF(g, ct, W - 2 * P, 32, 800, 20);
        T(g, ellip(g, ct, W - 2 * P), P, cheerY);
      }
      var steps = ['左右换道跑酷', '钻对的门答题', '考点自己记住'];
      var gap = 46;
      var sw2 = (W - 2 * P - 2 * gap) / 3;
      steps.forEach(function (t, i) {
        var x = P + i * (sw2 + gap);
        rr(g, x, stepsY, sw2, 70, 35);
        g.fillStyle = 'rgba(255,255,255,.1)';
        g.fill();
        g.fillStyle = '#fff';
        g.textAlign = 'center';
        fitF(g, (i + 1) + ' ' + t, sw2 - 28, 30, 800, 18);
        T(g, (i + 1) + ' ' + t, x + sw2 / 2, stepsY + 46);
        if (i < 2) {
          g.fillStyle = '#ffd23f';
          setF(g, 34, 900);
          T(g, '›', x + sw2 + gap / 2, stepsY + 47);
        }
      });
    } else {
      // 题目卡：高度 = 标签 + 题目（按剩余空间限定行数和字号）+ 三个选项
      var q = shareQuiz;
      var qt = q.prompt.replace('（之一）', '') + '？';
      var cardTop = y;
      var optH = 92;
      var optGap = 14;
      var optsH = 3 * optH + 2 * optGap;
      var pad = 36;
      var tagH = 52;
      var qMaxH = limit - cardTop - pad - tagH - 24 - 28 - optsH - pad;
      var qs = 56;
      var bl;
      for (;;) {
        bl = block(g, qt, W - 2 * P - 2 * pad, qs, 9, 900, 26);
        if (bl.ls.length * bl.size * 1.32 <= qMaxH || qs <= 26) break;
        qs -= 2;
      }
      var maxLines = Math.max(1, Math.floor(qMaxH / (bl.size * 1.32)));
      if (bl.ls.length > maxLines) bl = block(g, qt, W - 2 * P - 2 * pad, bl.size, maxLines, 900, bl.size);
      var lh = bl.size * 1.32;
      var cardH = pad + tagH + 24 + bl.ls.length * lh + 28 + optsH + pad;
      rr(g, P, cardTop, W - 2 * P, cardH, 32);
      g.fillStyle = '#fff';
      g.fill();
      pill(g, '考考你', P + pad, cardTop + pad, 28, '#ff2442', '#fff');
      g.textAlign = 'left';
      g.fillStyle = '#1d2b4a';
      setF(g, bl.size, 900);
      var ty = cardTop + pad + tagH + 24 + bl.size;
      bl.ls.forEach(function (ln, i) {
        T(g, ln, P + pad, ty + i * lh);
      });
      var oy = cardTop + pad + tagH + 24 + bl.ls.length * lh + 28;
      q.opts.forEach(function (o, i) {
        rr(g, P + pad, oy, W - 2 * P - 2 * pad, optH, 18);
        g.fillStyle = '#f1f4fa';
        g.fill();
        g.fillStyle = '#ff2442';
        setF(g, 38, 900);
        T(g, 'ABC'[i], P + pad + 28, oy + 60);
        g.fillStyle = '#1d2b4a';
        var ow = W - 2 * P - 2 * pad - 110;
        fitF(g, o, ow, 38, 800, 22);
        T(g, ellip(g, o, ow), P + pad + 86, oy + 60);
        oy += optH + optGap;
      });
    }
    // 底部黄色条
    g.fillStyle = '#ffd23f';
    g.fillRect(0, H - FOOT, W, FOOT);
    g.fillStyle = '#1d2b4a';
    g.textAlign = 'left';
    var l1 = score ? '不用死记硬背，跑着跑着就背会了' : '评论区交答案 · 跑酷背书，不用死记硬背';
    fitF(g, l1, W - 2 * P, 38, 900, 20);
    T(g, l1, P, H - FOOT + 54);
    var l2 = '小红书搜「跑酷背书」· ' + books().length + ' 门课 · ' + C.UNITS.length + ' 个考点';
    fitF(g, l2, W - 2 * P, 26, 700, 16);
    T(g, l2, P, H - FOOT + 102);
    if (DEBUG) window.__shareBoxes = TB.slice();
    return c.toDataURL('image/jpeg', 0.9);
  }
  // 调试：检查分享卡上任意两段文字是否重叠、是否超出画布
  function shareOverlaps() {
    var bad = [];
    for (var i = 0; i < TB.length; i++) {
      var a = TB[i];
      if (a.x0 < 0 || a.x1 > 1080 || a.y0 < 0 || a.y1 > 1440) bad.push('出界:' + a.t);
      for (var j = i + 1; j < TB.length; j++) {
        var b = TB[j];
        if (a.x0 < b.x1 - 1 && b.x0 < a.x1 - 1 && a.y0 < b.y1 - 1 && b.y0 < a.y1 - 1) bad.push(a.t + ' ✕ ' + b.t);
      }
    }
    return bad;
  }
  function pickQuiz() {
    var pool = shareCtx.wrong.length ? shareCtx.wrong : shareCtx.seen.length ? shareCtx.seen : scopeUnits();
    var u = pool[(Math.random() * pool.length) | 0];
    var opts = shuffle([u.answer].concat(shuffle(u.group.distract.slice()).slice(0, 2)));
    shareQuiz = { unit: u, prompt: u.prompt, opts: opts, ans: 'ABC'[opts.indexOf(u.answer)] };
  }
  async function renderShare() {
    if (shareTpl === 'quiz' && !shareQuiz) pickQuiz();
    var im = await loadImg(shareCtx.snap);
    shareUrl = drawShare(im);
    ui.shareImg.src = shareUrl;
    [].forEach.call(ui.shareSheet.querySelectorAll('[data-tpl]'), function (b) {
      b.classList.toggle('on', b.dataset.tpl === shareTpl);
    });
    ui.shareTip.textContent = shareTpl === 'score' ? '晒出这局成绩，同学点开就能一起跑' : '出一道题考朋友，答案在评论区揭晓（再点一次「考考你」换一题）';
  }
  function shareText() {
    var bk = shareCtx.book;
    if (shareTpl === 'quiz') {
      return { title: ('考考你：' + shareQuiz.prompt.replace('（之一）', '')).slice(0, 20),
        content: '边跑酷边背' + bk + '，跑着跑着就把考点记住了，就这题差点翻车：\n' + shareQuiz.prompt.replace('（之一）', '') + '？\n' + shareQuiz.opts.map(function (o, i) {
          return 'ABC'[i] + '. ' + o;
        }).join('\n') + '\n评论区说出你的答案👇\n#期末复习 #' + bk + ' #大学生 #考考你' };
    }
    return { title: ('跑酷背' + bk + '｜答对' + shareCtx.right + '题').slice(0, 20),
      content: '期末复习不想死记硬背？试了个跑酷小游戏：边跑边钻门答题，考点不知不觉就记住了\n这局答对 ' + shareCtx.right + '/' + shareCtx.asked + ' 题，最高连对 ' + shareCtx.combo + '，跑了 ' + shareCtx.d + ' 米' +
        (shareCtx.cheers.length ? '\n' + shareCtx.cheers.map(function (c) {
          return c[1];
        }).slice(0, 3).join('，') : '') + '\n小红书搜「跑酷背书」，你能答对几题？\n#期末复习 #' + bk + ' #大学生学习 #学习打卡 #无痛背书' };
  }
  async function toFilePath(dataUrl) {
    var m = window.xhs && window.xhs.miniTool;
    if (m && typeof m.writeTempFile === 'function') {
      try {
        var r0 = await m.writeTempFile({ data: dataUrl });
        if (r0 && r0.filePath) return r0.filePath;
      } catch (e) {}
    }
    return dataUrl;
  }
  async function shareAct(act) {
    var m = window.xhs && window.xhs.miniTool;
    var need = { note: 'postNote', friend: 'share', comment: 'interactionOpenApi', save: 'saveImageToPhotosAlbum' }[act];
    if (!m || typeof m[need] !== 'function') {
      toast('请在小红书 App 里使用（当前版本不支持这个功能）');
      return;
    }
    var t = shareText();
    try {
      if (act === 'friend') {
        await m.share({ type: 'card' });
        return;
      }
      var path = await toFilePath(shareUrl);
      if (act === 'note') await m.postNote({ title: t.title, content: t.content.slice(0, 1000), pageType: 'photo_publish', mediaInfo: { image_resources: [{ url: path }] } });
      else if (act === 'save') {
        await m.saveImageToPhotosAlbum({ filePath: path });
        toast('已保存到相册');
      } else if (act === 'comment') {
        var cm = shareTpl === 'quiz' ? '考考大家：' + shareQuiz.prompt.replace('（之一）', '') + '？' + shareQuiz.opts.map(function (o, i) {
          return 'ABC'[i] + '.' + o;
        }).join(' ') : '我在跑酷背书答对了 ' + shareCtx.right + ' 题，谁来超过我？';
        var res = await m.interactionOpenApi({ payload: { action: 'post_comment', content: cm.slice(0, 200), media_bean: { media_type: 'image', cover_image_url: path } } });
        if (res && res.routed === false) toast('请从笔记里打开小工具，再到评论区晒');
      }
    } catch (e) {
      if (e && e.errCode === 20002) return;
      toast('没能完成：' + ((e && e.errMsg) || '请稍后再试'));
    }
  }
  ui.shareOpen.addEventListener('click', function () {
    if (!shareCtx) return;
    shareTpl = 'score';
    shareQuiz = null;
    renderShare();
    show(ui.shareSheet, true);
  });
  ui.shareSheet.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[data-tpl],[data-act]');
    if (!t) return;
    if (t.dataset.tpl) {
      if (t.dataset.tpl === 'quiz' && shareTpl === 'quiz') shareQuiz = null; // 再点一次换一题
      shareTpl = t.dataset.tpl;
      renderShare();
    } else shareAct(t.dataset.act);
  });
  ui.shareClose.addEventListener('click', function () {
    show(ui.shareSheet, false);
  });
  function renderCheers(list) {
    ui.overCheer.innerHTML = list.map(function (c) {
      return '<div class="cheer"><span class="ck">' + c[0] + '</span><div><b>' + c[1] + '</b><small>' + c[2] + '</small></div></div>';
    }).join('');
  }
  // 学习足迹：信息流时间线（最新在上，按天分组，每局一张卡片）
  var footShow = 15;
  function dayLabel(t) {
    var d = new Date(t);
    var now = new Date();
    var d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var dd = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var diff = Math.round((d0 - dd) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff < 7) return diff + ' 天前 · ' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return (d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '年' : '') + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function hhmm(t) {
    var d = new Date(t);
    return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
  }
  var footEl = null;
  function renderFoot(el) {
    if (el) footEl = el;
    var box = footEl || ui.footBody;
    var H = save.history || [];
    var totalN = 0;
    var totalC = 0;
    for (var k in save.stats) {
      totalN += save.stats[k].n || 0;
      totalC += save.stats[k].c || 0;
    }
    var html = '<div class="foot-tiles four"><div><b>' + save.runs + '</b><span>累计轮数</span></div><div><b>' + totalN + '</b><span>累计答题</span></div>' +
      '<div><b>' + totalDone() + '</b><span>已掌握</span></div><div><b>' + (totalN ? Math.round((totalC / totalN) * 100) : 0) + '%</b><span>正确率</span></div></div>';
    var list = H.slice().reverse();
    if (!list.length) {
      box.innerHTML = html + '<div class="foot-empty">跑完一局，这里就会长出第一条足迹</div>';
      return;
    }
    html += '<div class="tl">';
    var lastDay = '';
    list.slice(0, footShow).forEach(function (h, i) {
      var day = dayLabel(h.t);
      if (day !== lastDay) {
        html += '<div class="tl-day">' + day + '</div>';
        lastDay = day;
      }
      var acc = h.asked ? Math.round((h.right / h.asked) * 100) : 0;
      // 和这条之前的一局比：正确率变化
      var prev = list[i + 1];
      var delta = prev && prev.asked && h.asked ? acc - Math.round((prev.right / prev.asked) * 100) : null;
      var endTxt = { finish: '主动收工', win: '跑完全部题目', dead: '中途翻车', end: '提前结束' }[h.end || 'end'];
      html += '<div class="tl-item' + (i === 0 ? ' now' : '') + ((h.ev || []).length ? ' hot' : '') + '"><i class="tl-dot"></i><div class="tl-card">' +
        '<div class="tl-head"><span class="tl-time">' + hhmm(h.t) + '</span><span class="tl-scope">' + esc(bookInfo(h.book).name.replace(/（.*?）/g, '')) + (h.scope && h.scope !== '全书' ? ' · ' + esc(h.scope) : '') + '</span></div>' +
        '<div class="tl-main">答了 <b>' + h.asked + '</b> 题，对 <b>' + h.right + '</b> 题（' + acc + '%' + (delta !== null && delta !== 0 ? (delta > 0 ? '，<em class="up">比上局 +' + delta + '%</em>' : '，<em class="down">比上局 ' + delta + '%</em>') : '') + '）</div>' +
        '<div class="tl-sub">跑了 ' + h.dist + ' 米' + (h.combo ? ' · 最高连对 ' + h.combo : '') + ' · ' + endTxt + '</div>';
      if (h.gotN) html += '<div class="tl-got">新掌握 ' + h.gotN + ' 题：' + h.got.map(function (a) {
        return '<span>' + esc(a) + '</span>';
      }).join('') + (h.gotN > h.got.length ? '<span class="more">…</span>' : '') + '</div>';
      if (h.later) html += '<div class="tl-sub">' + h.later + ' 题按遗忘规律，之后几轮再考</div>';
      (h.ev || []).forEach(function (e) {
        html += '<div class="tl-ev">' + esc(e) + '</div>';
      });
      html += '<div class="tl-sum">累计掌握 ' + (h.mastered || 0) + ' 题</div></div></div>';
    });
    html += '</div>';
    if (list.length > footShow) html += '<button type="button" class="btn-link tl-more" data-more="1">查看更早的 ' + (list.length - footShow) + ' 条足迹</button>';
    box.innerHTML = html;
  }
  [ui.footBody, ui.footScrBody].forEach(function (el) {
    el.addEventListener('click', function (e) {
      var t = e.target && e.target.closest && e.target.closest('[data-more]');
      if (!t) return;
      footShow += 20;
      renderFoot(el);
    });
  });
  ui.footBtn.addEventListener('click', function () {
    mode = 'foot';
    footShow = 15;
    renderFoot(ui.footScrBody);
    show(ui.home, false);
    show(ui.footScr, true);
    ui.footScr.scrollTop = 0;
  });
  ui.footClose.addEventListener('click', function () {
    goHome();
  });
  function renderGrowHint() {
    var sc = scopeUnits();
    var kept = run.gotRight.filter(function (id) {
      return save.done[id];
    }).length;
    ui.overHint.innerHTML = '本局新掌握 <b>' + kept + '</b> 题 · 这个范围已掌握 ' + doneCount(sc) + '/' + sc.length +
      (run.gotRight.length ? '<br>蒙对的、没把握的，点右边「下次再考」，下一轮会再出这题' : '');
  }
  // 结算页：本局答对的题，每行一个「没把握」开关
  function guessRow(u) {
    var on = !save.done[u.id];
    return '<div class="unit got' + (on ? ' guessed' : '') + '"><div class="unit-head"><span class="unit-ans"><small class="stars">' + STARS[u.group.tier || 2] + '</small> ' + u.answer +
      '</span><button type="button" class="guess-tog' + (on ? ' on' : '') + '" data-id="' + u.id + '">' + (on ? '已加入下次 · 撤销' : '下次再考') + '</button></div><div class="unit-full">' + u.full + '</div></div>';
  }
  ui.overList.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('.guess-tog');
    if (!b) return;
    var id = b.dataset.id;
    var u = C.UNITS.filter(function (x) {
      return x.id === id;
    })[0];
    if (!u) return;
    if (save.done[id]) markGuess(id, false);
    else {
      save.done[id] = Date.now(); // 点错了可以撤销
      var s = save.stats[id];
      if (s && s.guess) s.guess--;
      if (s) s.stage = 0;
      var li = run.later.indexOf(id);
      if (li >= 0) run.later.splice(li, 1);
      persist();
    }
    var row = b.closest('.unit');
    var tmp = document.createElement('div');
    tmp.innerHTML = guessRow(u);
    row.parentNode.replaceChild(tmp.firstChild, row);
    renderGrowHint();
    submitScores(0);
  });
  function openDex() {
    var html = '';
    var courses = [];
    C.GROUPS.forEach(function (g) {
      if (g.course === save.course && courses.indexOf(g.chapter) < 0) courses.push(g.chapter);
    });
    html += '<div class="over-sub">当前书本：' + bookInfo(save.course).name + '（在书架上点别的书可切换）</div>';
    var sort = save.dexSort || 'book';
    [].forEach.call(ui.dexSort.querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.dataset.sort === sort);
    });
    var all = C.UNITS.filter(function (u) {
      return u.group.course === save.course;
    }).sort(byBook);
    if (sort === 'book') {
      courses.forEach(function (c) {
        var us = all.filter(function (u) {
          return u.group.chapter === c;
        });
        var met = us.filter(function (u) {
          return save.stats[u.id] && save.stats[u.id].n;
        }).length;
        html += '<div class="course-h">' + c + ' · 遇到 ' + met + '/' + us.length + ' · 已掌握 ' + doneCount(us) + '</div>';
        html += us.map(function (u) {
          return unitRow(u, false);
        }).join('');
      });
    } else {
      // 按正确率：做过的排前面（同正确率时做得多的在前），没遇到的放最后、按课本顺序
      var rateOf = function (u) {
        var m = save.stats[u.id];
        return m.c / m.n;
      };
      var seen = all.filter(function (u) {
        return save.stats[u.id] && save.stats[u.id].n;
      }).sort(function (a, b) {
        var d = sort === 'low' ? rateOf(a) - rateOf(b) : rateOf(b) - rateOf(a);
        return d || save.stats[b.id].n - save.stats[a.id].n || byBook(a, b);
      });
      var unseen = all.filter(function (u) {
        return !(save.stats[u.id] && save.stats[u.id].n);
      });
      html += '<div class="course-h">做过的 ' + seen.length + ' 个 · 正确率' + (sort === 'low' ? '从低到高' : '从高到低') + '</div>';
      html += seen.length ? seen.map(function (u) {
        return unitRow(u, false);
      }).join('') : '<div class="over-sub">还没做过这本书的题，跑一局再来看</div>';
      if (unseen.length) html += '<div class="course-h">还没遇到的 ' + unseen.length + ' 个</div>' + unseen.map(function (u) {
        return unitRow(u, false);
      }).join('');
    }
    ui.dexList.innerHTML = html;
    show(ui.home, false);
    show(ui.over, false);
    show(ui.dex, true);
  }
  // ---------------- 书架（首页）→ 翻开书（目录 / 重要程度 / 模式） ----------------
  function shortCh(ch) {
    return (ch || '').split(' ')[0];
  }
  // 以后要上架的书（先占位，展示「矩阵」）
  var SOON = [
    { key: '毛概', name: '毛泽东思想和中国特色社会主义理论体系概论', col: '#c0563f' },
    { key: '纲要', name: '中国近现代史纲要', col: '#3f7a5c' },
    { key: '思修', name: '思想道德与法治', col: '#4a64a8' }
  ];
  var BOOK_COL = { 马原: '#b8323a', 思修: '#4a64a8', 纲要: '#3f7a5c', 毛概: '#c0563f' };
  var LV_NAME = { 1: '全部重要程度', 2: '★★ 以上', 3: '★★★ 只练核心' };
  function books() {
    var bs = [];
    C.GROUPS.forEach(function (g) {
      if (bs.indexOf(g.course) < 0) bs.push(g.course);
    });
    return bs;
  }
  function bookInfo(key) {
    return (C.BOOKS || []).filter(function (b) {
      return b.key === key;
    })[0] || { key: key, name: key };
  }
  // ch：'全部' / 某一章 / 'sel'（当前多选的章节）
  function unitsOf(book, ch, lv) {
    return C.UNITS.filter(function (u) {
      var okCh = ch === '全部' || (ch === 'sel' ? chapterOn(u.group.chapter) : u.group.chapter === ch);
      return u.group.course === book && okCh && (u.group.tier || 2) >= (lv || 1);
    });
  }
  function chapterLabel() {
    var n = save.chapters.length;
    if (!n) return '全书';
    if (n === 1) return save.chapters[0];
    return save.chapters.map(shortCh).join('、');
  }
  function pct(a, b) {
    return b ? Math.round((a / b) * 100) : 0;
  }
  function renderHome() {
    var bs = books();
    if (bs.indexOf(save.course) < 0) save.course = bs[0];
    var html = '';
    bs.forEach(function (bk) {
      var info = bookInfo(bk);
      var us = unitsOf(bk, '全部', 1);
      var p = pct(doneCount(us), us.length);
      html += '<button type="button" class="spine' + (save.course === bk ? ' on' : '') + '" data-book="' + bk + '" style="--c:' + (BOOK_COL[bk] || '#b8323a') + '">' +
        '<span class="spine-short">' + bk + '</span><span class="spine-name">' + info.name.replace(/（.*?）/g, '') + '</span>' +
        '<span class="spine-p"><i style="width:' + p + '%"></i></span><span class="spine-pt">' + p + '%</span></button>';
    });
    SOON.filter(function (b) {
      return bs.indexOf(b.key) < 0;
    }).forEach(function (b) {
      html += '<div class="spine soon" style="--c:' + b.col + '"><span class="spine-short">' + b.key + '</span><span class="spine-name">' + b.name + '</span><span class="spine-soon">待上架</span></div>';
    });
    ui.shelf.innerHTML = html;
    var sc = scopeUnits();
    var dn = doneCount(sc);
    var nr = nextRoundInfo();
    var left = nr.n;
    ui.pickCard.innerHTML = '<div class="pc-top"><span class="pc-book" style="background:' + (BOOK_COL[save.course] || '#b8323a') + '">' + save.course + '</span><div class="pc-main"><b>' +
      chapterLabel() + '</b><span>' + LV_NAME[save.level || 1] + ' · ' + (save.mode === 'grow' ? '积累模式' : '自由练习') + ' · ' + { tier: '重要度优先', chapter: '按章节', random: '随机' }[save.order || 'tier'] + '</span></div><span class="pc-edit">换 ›</span></div>' +
      '<div class="pc-bar"><i style="width:' + pct(dn, sc.length) + '%"></i></div><div class="pc-foot">已掌握 ' + dn + ' / ' + sc.length + ' · 这局要跑 ' + left + ' 题' + (nr.later ? '，另有 ' + nr.later + ' 题之后几轮再考' : '') + '</div>';
    if (!ui.startBtn.disabled) ui.startBtn.textContent = save.mode === 'grow' && !left ? '这个范围全掌握了' : '开跑';
  }
  ui.shelf.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('.spine');
    if (!b) return;
    if (b.classList.contains('soon')) {
      toast('这本还在整理，敬请期待');
      return;
    }
    if (save.course !== b.dataset.book) {
      save.course = b.dataset.book;
      save.chapters = [];
      persist();
    }
    openBook();
  });
  ui.pickCard.addEventListener('click', openBook);
  function openBook() {
    renderBook();
    show(ui.home, false);
    show(ui.book, true);
    ui.book.scrollTop = 0;
  }
  function renderBook() {
    var bk = save.course;
    var info = bookInfo(bk);
    var all = unitsOf(bk, '全部', 1);
    var dnAll = doneCount(all);
    ui.bookHead.innerHTML = '<div class="cover" style="--c:' + (BOOK_COL[bk] || '#b8323a') + '"><b>' + bk + '</b><small>2023 年版</small></div><div class="bh-txt"><b>' + info.name + '</b><span>已掌握 ' + dnAll + ' / ' + all.length +
      ' 题</span><div class="pc-bar"><i style="width:' + pct(dnAll, all.length) + '%"></i></div></div>';
    var chs = (info.chapters || []).slice();
    if (!chs.length) {
      all.forEach(function (u) {
        if (chs.indexOf(u.group.chapter) < 0) chs.push(u.group.chapter);
      });
    }
    save.chapters = save.chapters.filter(function (c) {
      return chs.indexOf(c) >= 0;
    });
    ui.book.dataset.chs = JSON.stringify(chs);
    var lv = save.level || 1;
    var toc = ['全部'].concat(chs).map(function (ch) {
      var us = unitsOf(bk, ch, lv);
      var dn = doneCount(us);
      var head = ch === '全部' ? '全书' : shortCh(ch);
      var title = ch === '全部' ? '整本书 ' + chs.length + ' 个部分，一口气全练' : ch.replace(shortCh(ch), '').trim() || (bk === '马原' ? '马克思主义的创立、发展和基本特征' : '');
      var on = ch === '全部' ? !save.chapters.length : save.chapters.indexOf(ch) >= 0;
      return '<button type="button" class="toc-row' + (on ? ' on' : '') + (ch === '全部' ? ' all' : '') + (us.length && dn === us.length ? ' full' : '') + '" data-ch="' + ch + '"><span class="toc-chk"></span><span class="toc-no">' + head +
        '</span><span class="toc-t">' + title + '<i class="toc-bar"><i style="width:' + pct(dn, us.length) + '%"></i></i></span><span class="toc-n">' + (us.length && dn === us.length ? '✓' : dn + '/' + us.length) + '</span></button>';
    }).join('');
    ui.tocList.innerHTML = toc;
    var inCh = unitsOf(bk, 'sel', 1);
    ui.lvList.innerHTML = [[1, '★', '全部', '基础+重要+了解'], [2, '★★', '重要以上', '常考的论断'], [3, '★★★', '只练核心', '考前冲刺']].map(function (l) {
      var n = inCh.filter(function (u) {
        return (u.group.tier || 2) >= l[0];
      }).length;
      return '<button type="button" class="card' + (lv === l[0] ? ' on' : '') + '" data-lv="' + l[0] + '"><span class="card-ico">' + l[1] + '</span><b>' + l[2] + '</b><small>' + l[3] + '</small><em>' + n + ' 题</em></button>';
    }).join('');
    ui.orderList.innerHTML = [['tier', '重要度优先', '错题先、核心题先'], ['chapter', '按章节', '按课本顺序，从第一章往后出'], ['random', '随机', '打乱顺序，全书混着考']].map(function (o) {
      return '<button type="button" class="card' + ((save.order || 'tier') === o[0] ? ' on' : '') + '" data-order="' + o[0] + '"><span class="card-radio"></span><b>' + o[1] + '</b><small>' + o[2] + '</small></button>';
    }).join('');
    ui.modeList.innerHTML = [['grow', '', '积累模式', '答对就收进「已掌握」，以后不再出；没把握的可以放回去。每局都在攒进度'], ['free', '', '自由练习', '范围里的题全部出，适合考前整体过一遍']].map(function (m) {
      return '<button type="button" class="card wide' + (save.mode === m[0] ? ' on' : '') + '" data-mode="' + m[0] + '"><span class="card-radio"></span><b>' + m[2] + '</b><small>' + m[3] + '</small></button>';
    }).join('');
    var sc = scopeUnits();
    var left = nextRoundInfo().n;
    ui.bookGo.textContent = left ? '就练这些，开跑（' + left + ' 题）' : '这个范围全掌握了';
    ui.bookGo.disabled = !left || ui.startBtn.disabled;
    ui.bookReset.style.display = doneCount(sc) ? '' : 'none';
  }
  ui.book.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[data-ch],[data-lv],[data-mode],[data-order]');
    if (!t) return;
    if (t.dataset.ch) {
      // 全书 = 清空多选；点章节 = 勾 / 取消勾；全部勾上等于全书
      var ch = t.dataset.ch;
      var allChs = JSON.parse(ui.book.dataset.chs || '[]');
      if (ch === '全部') save.chapters = [];
      else {
        var i = save.chapters.indexOf(ch);
        if (i >= 0) save.chapters.splice(i, 1);
        else save.chapters.push(ch);
        save.chapters.sort(function (a, b) {
          return allChs.indexOf(a) - allChs.indexOf(b);
        });
        if (save.chapters.length >= allChs.length) save.chapters = [];
      }
    }
    if (t.dataset.lv) save.level = Number(t.dataset.lv);
    if (t.dataset.mode) save.mode = t.dataset.mode;
    if (t.dataset.order) save.order = t.dataset.order;
    persist();
    renderBook();
  });
  ui.bookBack.addEventListener('click', goHome);
  ui.bookGo.addEventListener('click', startRun);
  ui.bookReset.addEventListener('click', function () {
    var sc = scopeUnits();
    if (!window.confirm('把这个范围里 ' + doneCount(sc) + ' 道「已掌握」的题放回题库重新练？答题胜率记录会保留。')) return;
    sc.forEach(function (u) {
      delete save.done[u.id];
    });
    persist();
    renderBook();
  });

  // ---------------- 排行榜（平台内测能力；不可用 / 未授权时页面里降级为个人记录） ----------------
  // 榜位 1 = 累计掌握题数；榜位 2 = 单局最远距离（米）
  var RANK_BOARDS = [{ id: 1, name: '掌握榜', unit: '题' }, { id: 2, name: '距离榜', unit: '米' }];
  var RANK_PERIODS = [['all', '总榜'], ['week', '本周'], ['day', '今日']];
  var rankState = { board: 1, period: 'all', ok: null, cache: {} };
  async function rankReady() {
    if (rankState.ok === null) {
      try {
        rankState.ok = P && P.canRank ? await P.canRank() : false;
      } catch (e) {
        rankState.ok = false;
      }
    }
    return rankState.ok;
  }
  function rankCall(name, args) {
    var m = window.xhs && window.xhs.miniTool;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject({ errMsg: name + ':timeout' });
      }, 8000);
      Promise.resolve().then(function () {
        return m[name](args);
      }).then(function (r) {
        clearTimeout(timer);
        resolve(r);
      }, function (e) {
        clearTimeout(timer);
        reject(e || {});
      });
    });
  }
  var lastSubmit = { 1: -1, 2: -1 };
  // 提交成绩后查自己总榜名次，和上次记住的名次比：升了就恭喜
  async function rankRise() {
    var ups = [];
    for (var b = 1; b <= 2; b++) {
      try {
        var my = await rankCall('getMyRank', { board: b, period: 'all' });
        if (!my || my.status !== 'EXACT' || !my.rank) continue;
        save.rankSeen = save.rankSeen || {};
        var prev = save.rankSeen[b];
        save.rankSeen[b] = my.rank;
        if (prev && my.rank < prev) ups.push({ board: b, from: prev, to: my.rank });
        else if (!prev) ups.push({ board: b, from: 0, to: my.rank });
      } catch (e) {}
    }
    persistLocal();
    return ups;
  }
  async function submitScores(dist, after) {
    if (!(await rankReady())) return;
    var jobs = [[1, totalDone()], [2, dist || 0]];
    for (var i = 0; i < jobs.length; i++) {
      var b = jobs[i][0];
      var sc = jobs[i][1];
      if (b === 2 && sc <= 0) continue;
      if (b === 1 && sc === lastSubmit[1]) continue;
      try {
        await rankCall('submitScore', { board: b, score: sc });
        lastSubmit[b] = sc;
        rankState.cache = {};
      } catch (e) {
        if (e && (e.errCode === 1005 || e.errCode === 10003)) {
          rankState.ok = false;
          rankState.why = e.errCode;
        }
        break;
      }
    }
    if (after && rankState.ok) after(await rankRise());
  }
  function esc(t) {
    return String(t).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  // 排行榜可以画在两个地方：独立排行榜页 / 结算页里的排行榜段
  var RT_PAGE = null;
  var RT_OVER = null;
  function rankTargets() {
    RT_PAGE = RT_PAGE || { tabs: ui.rankTabs, periods: ui.rankPeriods, mine: ui.rankMine, list: ui.rankList, mode: 'rank' };
    RT_OVER = RT_OVER || { tabs: ui.oRankTabs, periods: ui.oRankPeriods, mine: ui.oRankMine, list: ui.oRankList, mode: 'over' };
  }
  var rankTgt = null;
  function renderRankTabs() {
    var T = rankTgt;
    T.tabs.innerHTML = RANK_BOARDS.map(function (b) {
      return '<button type="button" data-board="' + b.id + '" class="' + (rankState.board === b.id ? 'on' : '') + '">' + b.name + '</button>';
    }).join('');
    T.periods.innerHTML = RANK_PERIODS.map(function (p) {
      return '<button type="button" data-period="' + p[0] + '" class="' + (rankState.period === p[0] ? 'on' : '') + '">' + p[1] + '</button>';
    }).join('');
  }
  function myLocal() {
    var b = rankState.board;
    return b === 1 ? '我已掌握 <b>' + totalDone() + '</b> 题' : '我的最远 <b>' + save.best + '</b> 米';
  }
  // 排行榜不可用的原因（errCode 见平台文档：1005 未授权，10003 内测白名单未开通）
  function rankWhy(code) {
    if (code === 1005) return '排行榜要在正式版里才能看到<br><small>扫码预览的版本拿不到「头像和昵称」授权（1005）</small>';
    if (code === 10003) return '排行榜暂时打不开<br><small>小红书拦下了这次请求（10003），成绩先记在本机</small>';
    return '排行榜要在正式版里才能看到大家的成绩<br><small>（需要小红书 9.51 以上版本）</small>';
  }
  async function loadRank(tgt) {
    // 上次因授权失败关掉的，每次打开排行榜都重新试一次接口
    if (rankState.ok === false && rankState.why) {
      rankState.ok = null;
      rankState.why = 0;
    }
    rankTargets();
    rankTgt = tgt === 'over' ? RT_OVER : tgt === 'page' || !tgt ? RT_PAGE : tgt;
    var T = rankTgt;
    renderRankTabs();
    var bd = RANK_BOARDS[rankState.board - 1];
    if (!(await rankReady())) {
      T.mine.innerHTML = myLocal();
      T.list.innerHTML = '<div class="rank-empty">' + rankWhy(rankState.why) + '</div>';
      return;
    }
    var key = bd.id + '_' + rankState.period;
    var c = rankState.cache[key];
    if (c && Date.now() - c.t < 45000) return drawRank(c.list, c.mine, bd);
    T.mine.innerHTML = myLocal();
    T.list.innerHTML = '<div class="rank-empty">加载中…</div>';
    var waits = [500, 1000, 2000, 4000];
    for (var i = 0; i <= waits.length; i++) {
      try {
        var res = await Promise.all([rankCall('getRankList', { board: bd.id, period: rankState.period }), rankCall('getMyRank', { board: bd.id, period: rankState.period })]);
        rankState.cache[key] = { t: Date.now(), list: (res[0] && res[0].data) || [], mine: res[1] || {} };
        if (key !== rankState.board + '_' + rankState.period || mode !== T.mode || rankTgt !== T) return;
        return drawRank(rankState.cache[key].list, rankState.cache[key].mine, bd);
      } catch (e) {
        if (e && e.errCode === 2002 && i < waits.length) {
          await new Promise(function (r) {
            setTimeout(r, waits[i]);
          });
          continue;
        }
        if (e && (e.errCode === 1005 || e.errCode === 10003)) {
          rankState.ok = false;
          rankState.why = e.errCode;
        }
        T.list.innerHTML = '<div class="rank-empty">' + (rankState.ok === false ? rankWhy(rankState.why) : '暂时连不上排行榜，稍后再试' + (e && e.errCode ? '<br><small>（' + e.errCode + '）</small>' : '')) + '</div>';
        return;
      }
    }
  }
  function drawRank(list, mine, bd) {
    var st = mine && mine.status;
    var my = st === 'EXACT' ? '第 <b>' + mine.rank + '</b> 名' : st === 'OVER_LIMIT' ? '500 名以外，继续加油' : st === 'NO_SCORE' ? '这一期还没有成绩' : '还没上榜';
    rankTgt.mine.innerHTML = myLocal() + '<span class="rm-sep">·</span>' + my;
    rankTgt.list.innerHTML = list.length ? list.map(function (r) {
      return '<div class="rank-row"><span class="rr-no' + (r.rank <= 3 ? ' top r' + r.rank : '') + '">' + r.rank + '</span><span class="rr-name">' + esc(r.nickname || '小红薯') + '</span><span class="rr-sc">' + r.score + ' ' + bd.unit + '</span></div>';
    }).join('') : '<div class="rank-empty">还没有人上榜，快来当第一！</div>';
  }
  ui.rank.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[data-board],[data-period]');
    if (!t) return;
    if (t.dataset.board) rankState.board = Number(t.dataset.board);
    if (t.dataset.period) rankState.period = t.dataset.period;
    loadRank('page');
  });
  // 结算页：切榜 / 切周期，以及顶部三段导航
  ui.over.addEventListener('click', function (e) {
    var t = e.target && e.target.closest && e.target.closest('[data-board],[data-period],[data-jump]');
    if (!t) return;
    if (t.dataset.jump) {
      overTab(t.dataset.jump, true);
      return;
    }
    if (t.dataset.board) rankState.board = Number(t.dataset.board);
    if (t.dataset.period) rankState.period = t.dataset.period;
    rankTargets();
    loadRank('over');
  });
  // 结算页三段导航 = 真正的标签页：只显示当前一段，黄色滑块滑过去，内容淡入。
  // 以前是滚动跳转（固定偏移 60px），小节标题落在吸顶导航下面被盖住，排行榜那段又短，看起来像没点到。
  var OVER_TABS = ['secDone', 'secRank', 'secFoot'];
  var overScrollAnim = 0;
  function overTab(id, user) {
    var idx = OVER_TABS.indexOf(id);
    if (idx < 0) return;
    var nav = ui.over.querySelector('.over-nav');
    nav.className = 'over-nav t' + idx;
    [].forEach.call(nav.querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.dataset.jump === id);
    });
    OVER_TABS.forEach(function (k) {
      document.getElementById(k).classList.toggle('cur', k === id);
    });
    if (!user) return;
    // 已经往下滚过：把新内容的开头送回导航下面（顺滑地滚，不跳）
    var sec = document.getElementById(id);
    var gap = sec.getBoundingClientRect().top - (nav.getBoundingClientRect().bottom + 8);
    if (gap >= 0) return;
    var from = ui.over.scrollTop;
    var to = Math.max(0, from + gap);
    var t0 = 0;
    cancelAnimationFrame(overScrollAnim);
    overScrollAnim = requestAnimationFrame(function step(ts) {
      if (!t0) t0 = ts;
      var k = Math.min(1, (ts - t0) / 260);
      ui.over.scrollTop = from + (to - from) * (1 - Math.pow(1 - k, 3));
      if (k < 1) overScrollAnim = requestAnimationFrame(step);
    });
  }
  ui.rankBtn.addEventListener('click', function () {
    mode = 'rank';
    show(ui.home, false);
    show(ui.rank, true);
    loadRank('page');
  });
  ui.rankClose.addEventListener('click', goHome);
  function goHome() {
    ui.tut.classList.add('hidden');
    mode = 'home';
    run = null;
    if (use3d) W3.clear();
    objs = [];
    show(ui.hud, false);
    show(ui.over, false);
    show(ui.dex, false);
    show(ui.book, false);
    show(ui.rank, false);
    show(ui.footScr, false);
    show(ui.shareSheet, false);
    show(ui.home, true);
    hideGuess();
    ui.quiz.classList.add('hidden');
    renderHome();
    ui.homeStats.innerHTML = (save.runs ? '最远 ' + save.best + ' 米 · 已掌握 ' + totalDone() + '/' + C.UNITS.length + ' 题' : '共 ' + C.UNITS.length + ' 个考点等你来跑') +
      '<br><small class="scene-line">' + sceneLine() + '</small>';
  }
  ui.startBtn.addEventListener('click', startRun);
  ui.againBtn.addEventListener('click', startRun);
  ui.homeBtn.addEventListener('click', goHome);
  ui.dexBtn.addEventListener('click', openDex);
  ui.dexSort.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-sort]');
    if (!b || b.dataset.sort === (save.dexSort || 'book')) return;
    save.dexSort = b.dataset.sort;
    persist();
    openDex();
    ui.dex.scrollTop = 0;
  });
  // 各页顶部固定的「‹ 返回」：等同点页面底部原来的返回 / 好了
  [].forEach.call(document.querySelectorAll('.top-back[data-back]'), function (b) {
    b.addEventListener('click', function () {
      document.getElementById(b.dataset.back).click();
    });
  });
  ui.dexClose.addEventListener('click', goHome);

  // ---------------- 国风场景：累计里程解锁 ----------------
  var UNLOCKS = [[300, 'bamboo'], [800, 'watertown'], [1600, 'citywall'], [2800, 'palace'], [4500, 'temple'], [7000, 'terrace']];
  var BASE_SCENES = 8;
  var SCENE_NAME = { bamboo: '竹林幽径', watertown: '江南水乡', citywall: '古城墙', palace: '红墙宫苑', temple: '古塔禅院', terrace: '梯田茶园' };
  function sceneName(t) {
    return SCENE_NAME[t] || (W3 && W3.THEME_NAME && W3.THEME_NAME[t]) || t;
  }
  function unlockedAt(dist) {
    return UNLOCKS.filter(function (u) {
      return dist >= u[0];
    }).map(function (u) {
      return u[1];
    });
  }
  function nextUnlock(dist) {
    return UNLOCKS.filter(function (u) {
      return dist < u[0];
    })[0];
  }
  // 本局跑的距离计入累计里程（结算 / 中途回首页都算，只算一次）
  function bankDist() {
    if (!run || run.banked) return;
    run.banked = true;
    save.totalDist = (save.totalDist || 0) + Math.floor(run.travel);
    persist();
  }
  // 跑动中跨过解锁线：马上加进后面的场景轮换，并提示
  function checkUnlock() {
    var total = (save.totalDist || 0) + run.travel;
    UNLOCKS.forEach(function (u) {
      if (total >= u[0] && (save.totalDist || 0) < u[0] && run.newUnlocks.indexOf(u[1]) < 0) {
        run.newUnlocks.push(u[1]);
        if (use3d && W3.addTheme) W3.addTheme(u[1]);
        pop('解锁新场景', '「' + sceneName(u[1]) + '」马上就到', 6);
        SFX.combo();
      }
    });
  }
  // ===== 一局的节奏感：按「答了多少题」推进（一局常规约 100 题） =====
  // 音乐段位：第 0 / 10 / 25 / 45 / 70 题升级；之后从第 85 题起每 15 题换一首新曲（和弦 + 旋律都换），永远有新东西
  var MUSIC_AT = [0, 10, 25, 45, 70];
  var MUSIC_NAME = ['热身', '起跑', '加速', '国风', '冲刺'];
  var SONG_FROM = 85;
  var SONG_EVERY = 15;
  // 音乐 / 里程碑提示单独一条（场景名几乎每题都换，共用会被盖掉）
  var mileT = 0;
  function banner(text) {
    ui.mileTag.textContent = text;
    ui.mileTag.classList.add('on');
    clearTimeout(mileT);
    mileT = setTimeout(function () {
      ui.mileTag.classList.remove('on');
    }, 2600);
  }
  function checkMusicLevel() {
    var n = run.asked;
    // 这局题少于 100 时，按比例提前升级，保证一局里五段都能听到
    var k = run.total > 0 && run.total < 100 ? run.total / 100 : 1;
    var lv = 0;
    for (var i = 0; i < MUSIC_AT.length; i++) if (n >= Math.round(MUSIC_AT[i] * k)) lv = i;
    var pre = n && n % 10 === 0 && n % 50 !== 0 ? '已答 ' + n + ' 题 · ' : '';
    if (lv !== (run.musicLv || 0)) {
      run.musicLv = lv;
      if (Snd && Snd.setLevel) Snd.setLevel(lv);
      banner(pre + '音乐升级 · ' + MUSIC_NAME[lv] + '段');
    }
    var sg = n >= SONG_FROM ? 1 + Math.floor((n - SONG_FROM) / SONG_EVERY) : 0;
    if (sg !== (run.song || 0)) {
      run.song = sg;
      if (Snd && Snd.setSong) Snd.setSong(sg);
      banner('新曲目 · 第 ' + (sg + 1) + ' 首');
    }
  }
  // 里程碑：每答 10 题一个小奖励，第 50 / 100 题大奖励（之后每 50 题一次）
  function milestone() {
    var n = run.asked;
    if (!n || n % 10) return;
    if (n % 50 === 0) {
      var bonus = n >= 100 ? 300 : 150;
      addCoins(bonus);
      if (run.shield < 1) run.shield = 1;
      else if (run.hearts < 3) run.hearts++;
      refreshBadges();
      SFX.combo();
      vib('long');
      if (use3d) W3.burst();
      setTimeout(function () {
        pop(n >= 100 ? n + ' 题达成！' : '半程 ' + n + ' 题！', '+' + bonus + ' 金币 · 送护盾 / 回血', 9);
      }, 700);
    } else {
      addCoins(n);
      banner('已答 ' + n + ' 题 · 金币 +' + n);
    }
  }
  function sceneLine() {
    var d = save.totalDist || 0;
    var n = BASE_SCENES + unlockedAt(d).length;
    var nx = nextUnlock(d);
    return '场景 ' + n + '/' + (BASE_SCENES + UNLOCKS.length) + (nx ? ' · 累计再跑 ' + (nx[0] - Math.floor(d)) + ' 米解锁「' + sceneName(nx[1]) + '」' : ' · 已全部解锁');
  }

  // ---------------- 存档版本与迁移 ----------------
  // 规则（上线后更新题库也不丢记录）：
  // 1) 答题记录按「组编号 + 答案原文」存，组编号永不复用、永不改；改题目问法 / 干扰项 / 顺序都不影响记录
  // 2) 题库里删掉的题，记录照样留在存档里（只是不显示），以后加回来自动接上
  // 3) 如果必须改答案原文（错别字），在 C.RENAME 里登记 旧编号 → 新编号，读档时自动搬过去
  // 4) 存档有版本号 v，结构变化时在这里写一次性迁移，绝不清空旧数据
  var SAVE_VER = 2;
  function moveKey(obj, from, to) {
    if (!obj || !(from in obj) || from === to) return;
    if (!(to in obj)) obj[to] = obj[from];
    delete obj[from];
  }
  function migrateSave() {
    // v1 → v2：旧编号是「组编号#答案序号」，换成「组编号#答案原文」
    if ((save.v || 1) < 2) {
      var byGroup = {};
      C.GROUPS.forEach(function (g) {
        byGroup[g.id] = g;
      });
      [save.stats, save.done].forEach(function (obj) {
        Object.keys(obj).forEach(function (k) {
          var m = /^(.+)#(\d+)$/.exec(k);
          if (!m || !byGroup[m[1]]) return;
          var ans = byGroup[m[1]].answers[Number(m[2])];
          if (ans !== undefined) moveKey(obj, k, m[1] + '#' + ans);
        });
      });
    }
    // 答案改字：按题库里登记的改名表搬记录
    var ren = C.RENAME || {};
    Object.keys(ren).forEach(function (from) {
      moveKey(save.stats, from, ren[from]);
      moveKey(save.done, from, ren[from]);
    });
    save.v = SAVE_VER;
    persistLocal();
  }

  // 读档（本地启动 / 云端恢复共用）
  function applySaved(s) {
    save.stats = s.stats && typeof s.stats === 'object' ? s.stats : {};
    save.v = s.v || 1;
    save.best = s.best || 0;
    save.coins = s.coins || 0;
    save.runs = s.runs || 0;
    save.totalDist = s.totalDist !== undefined ? s.totalDist : s.best || 0; // 老存档没有累计里程，先用最远纪录起步
    save.course = s.course === '思法' ? '思修' : s.course || '全部'; // 1.0.4 起「思法」改叫「思修」
    save.chapters = Array.isArray(s.chapters) ? s.chapters.slice() : s.chapter && s.chapter !== '全部' ? [s.chapter] : [];
    save.level = s.level || 1;
    save.done = s.done && typeof s.done === 'object' ? s.done : {};
    save.mode = s.mode === 'free' ? 'free' : 'grow';
    save.order = s.order === 'chapter' || s.order === 'random' ? s.order : 'tier';
    save.history = Array.isArray(s.history) ? s.history : [];
    save.history.forEach(function (h) {
      if (h && h.book === '思法') h.book = '思修';
    });
    save.rankSeen = s.rankSeen && typeof s.rankSeen === 'object' ? s.rankSeen : {};
    save.tutDone = !!s.tutDone;
    save.soundAsked = !!s.soundAsked;
    save.dexSort = s.dexSort === 'low' || s.dexSort === 'high' ? s.dexSort : 'book';
    if (s.settings && typeof s.settings === 'object') {
      for (var sk in save.settings) if (s.settings[sk] !== undefined) save.settings[sk] = s.settings[sk];
    }
    save.ts = Number(s.ts) || 0;
    save.cloudBase = Number(s.cloudBase) || 0;
    migrateSave();
  }

  // ---------------- 云端存档（内测能力，沿用晶屿的实现；不可用时只用本地） ----------------
  // 本地存档是主存档；云端是备份：换手机 / 清缓存后用同一账号打开能恢复。
  // 存档序列化后切成多条记录（单条 ≤64KB），同一次写入的分段带同一个 ts。
  var CLOUD_COL = 'save_v1';
  var CLOUD_CHUNK = 15000; // 字符数；即使全是中文（3 字节）也 < 64KB
  var cloud = { on: false, ready: false, busy: false, dirty: false, stale: false, ids: [], last: 0, state: 'off' };
  function cloudCode(e) {
    return e && typeof e.errCode === 'number' ? e.errCode : 0;
  }
  function cloudFail(e) {
    var c = cloudCode(e);
    if (c === 1006 || c === 10003) {
      // 未授权 / 未开通：本次会话关闭云存档
      cloud.on = false;
      setCloudState('off');
    } else setCloudState('error');
  }
  function setCloudState(st) {
    cloud.state = st;
    if (!ui.cloudRow) return;
    ui.cloudRow.classList.toggle('hidden', st === 'off');
    ui.cloudStat.textContent = { ok: '已同步', sync: '同步中…', pending: '待同步', error: '暂时连不上，已存本地' }[st] || '';
  }
  async function cloudFetch() {
    var items = [];
    var cursor;
    for (var guard = 0; guard < 20; guard++) {
      var q = { collection: CLOUD_COL, limit: 50 };
      if (cursor) q.cursor = cursor;
      var page = await P.cloud('queryCloudStorage', q);
      var list = (page && page.items) || [];
      items = items.concat(list);
      if (!page || !page.hasMore || !page.nextCursor) break;
      cursor = page.nextCursor;
    }
    // 按 ts 分组，取最新且分段齐全的一组
    var groups = {};
    items.forEach(function (it) {
      var c = it && it.content;
      if (!c || typeof c.ts !== 'number' || typeof c.i !== 'number' || typeof c.d !== 'string') return;
      (groups[c.ts] = groups[c.ts] || []).push(it);
    });
    var best = null;
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      var n = g[0].content.n;
      if (g.length !== n) return;
      g.sort(function (a, b) {
        return a.content.i - b.content.i;
      });
      var ts = Number(k);
      if (!best || ts > best.ts) best = { ts: ts, group: g };
    });
    var all = items.map(function (it) {
      return it.id;
    });
    if (!best) return { all: all, latest: null };
    var data = null;
    try {
      data = JSON.parse(best.group.map(function (it) {
        return it.content.d;
      }).join(''));
    } catch (e) {
      data = null;
    }
    return {
      all: all,
      latest: data ? { ts: best.ts, data: data, ids: best.group.map(function (it) {
        return it.id;
      }) } : null
    };
  }
  // 进度量：答过的总次数（换算成「谁练得多」）
  function progressOf(d) {
    var n = 0;
    var st = (d && d.stats) || {};
    for (var k in st) n += Number(st[k] && st[k].n) || 0;
    return n;
  }
  // 决定用哪份：对方有新进度、我方没改 → 用云端；双方都改过 → 答题次数多的那份
  function pickRemote(remote) {
    var base = save.cloudBase || 0;
    var remoteChanged = remote.ts > base;
    var localChanged = (save.ts || 0) > base;
    if (!remoteChanged) return false;
    if (!localChanged) return true;
    var rp = progressOf(remote.data);
    var lp = progressOf(save);
    return rp > lp || (rp === lp && remote.ts > (save.ts || 0));
  }
  // 拉取并对账；allowApply=false 时（不在首页）只记录，不打断
  async function cloudReconcile(allowApply) {
    var r = await cloudFetch();
    var orphans = r.all.slice();
    if (r.latest && pickRemote(r.latest)) {
      if (!allowApply) return 'later';
      applySaved(r.latest.data);
      save.ts = r.latest.ts;
      save.cloudBase = r.latest.ts;
      cloud.ids = r.latest.ids;
      cloud.dirty = false;
      persistLocal();
      cloud.ready = true;
      setCloudState('ok');
      cleanupOrphans(orphans, cloud.ids);
      return 'restored';
    }
    cloud.ids = r.latest ? r.latest.ids : [];
    cloud.ready = true;
    cleanupOrphans(orphans, cloud.ids);
    if ((save.ts || 0) > (save.cloudBase || 0)) cloud.dirty = true;
    // 老玩家第一次用云存档：云端空、本地有进度 → 立刻备份一份
    if (!r.latest && progressOf(save) > 0) {
      if (!save.ts) save.ts = Date.now();
      cloud.dirty = true;
      cloud.last = 0;
    }
    setCloudState(cloud.dirty ? 'pending' : 'ok');
    return 'kept';
  }
  function cleanupOrphans(all, keep) {
    var ids = all.filter(function (id) {
      return id && keep.indexOf(id) < 0;
    });
    for (var k = 0; k < ids.length; k += 100) {
      P.cloud('removeCloudStorage', { collection: CLOUD_COL, ids: ids.slice(k, k + 100) }).catch(function () {});
    }
  }
  function okAll(res, n) {
    var d = (res && res.data) || [];
    if (d.length !== n) return false;
    return d.every(function (x) {
      return x && x.status === 'SUCCESS' && x.id;
    });
  }
  async function cloudPush() {
    if (!cloud.on || !cloud.ready || cloud.busy || !cloud.dirty) return;
    cloud.busy = true;
    setCloudState('sync');
    try {
      if (cloud.stale) {
        // 上次写入结果不确定：先对账再写，别重复堆记录
        var rr = await cloudReconcile(mode === 'home');
        if (rr === 'later') return; // 云端进度更新，等回到首页再恢复，先别覆盖
        cloud.stale = false;
        if (rr === 'restored') {
          goHome();
          toast('已从云端恢复存档');
          return;
        }
      }
      var ts = save.ts || Date.now();
      var str = JSON.stringify(save);
      var parts = [];
      for (var k = 0; k < str.length; k += CLOUD_CHUNK) parts.push(str.slice(k, k + CLOUD_CHUNK));
      var n = parts.length;
      var contents = parts.map(function (d, i) {
        return { ts: ts, n: n, i: i, d: d };
      });
      var newIds;
      if (cloud.ids.length === n && n <= 100) {
        var up = await P.cloud('updateCloudStorage', {
          collection: CLOUD_COL,
          items: contents.map(function (c, i) {
            return { id: cloud.ids[i], content: c };
          })
        });
        if (!okAll(up, n)) throw { errMsg: 'partial', stale: true };
        newIds = cloud.ids;
      } else {
        newIds = [];
        for (var b = 0; b < n; b += 100) {
          var batch = contents.slice(b, b + 100);
          var ad = await P.cloud('addCloudStorage', {
            collection: CLOUD_COL,
            items: batch.map(function (c) {
              return { content: c };
            })
          });
          if (!okAll(ad, batch.length)) throw { errMsg: 'partial', stale: true };
          newIds = newIds.concat(ad.data.map(function (x) {
            return x.id;
          }));
        }
        cleanupOrphans(cloud.ids, newIds);
      }
      cloud.ids = newIds;
      save.cloudBase = ts;
      if ((save.ts || 0) <= ts) cloud.dirty = false;
      persistLocal();
      cloud.last = Date.now();
      setCloudState(cloud.dirty ? 'pending' : 'ok');
    } catch (e) {
      if (e && e.stale) cloud.stale = true;
      else if (e && /timeout/.test(e.errMsg || '')) cloud.stale = true;
      cloud.last = Date.now();
      cloudFail(e);
    } finally {
      cloud.busy = false;
    }
  }
  async function cloudBoot() {
    try {
      cloud.on = P && P.canCloud ? await P.canCloud() : false;
    } catch (e) {
      cloud.on = false;
    }
    if (!cloud.on) {
      setCloudState('off');
      return false;
    }
    setCloudState('sync');
    try {
      var r = await Promise.race([
        cloudReconcile(true),
        new Promise(function (res) {
          setTimeout(function () {
            res('timeout');
          }, 3500);
        })
      ]);
      if (r === 'timeout') {
        // 超时：先用本地存档；对账稍后在首页重试（ready=false 时不会往云端写）
        setCloudState('pending');
        return false;
      }
      if (r === 'restored') {
        setTimeout(function () {
          toast('已从云端恢复存档');
        }, 900);
        return true;
      }
    } catch (e) {
      cloudFail(e);
    }
    return false;
  }
  function cloudTick() {
    if (!cloud.on || cloud.busy) return;
    var now = Date.now();
    if (!cloud.ready) {
      if (now - cloud.last < 20000) return;
      cloud.last = now;
      cloud.busy = true;
      cloudReconcile(mode === 'home')
        .then(function (r) {
          if (r === 'restored') {
            goHome();
            toast('已从云端恢复存档');
          }
        }, cloudFail)
        .then(function () {
          cloud.busy = false;
        });
      return;
    }
    // 跑动中不写云（避免卡顿），在首页 / 结算等界面写
    if (cloud.dirty && mode !== 'run' && now - cloud.last > 45000) cloudPush();
  }
  setInterval(cloudTick, 5000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && cloud.dirty) {
      cloud.last = 0;
      cloudPush();
    }
  });

  // ---------------- 主循环 ----------------
  var last = 0;
  function frame(ts) {
    if (last && ts - last > 700 && run && run.t > 2) autoPause(); // 开局编译着色器等首帧卡顿不算
    var dt = last ? Math.min(0.05, (ts - last) / 1000) : 0.016;
    last = ts;
    time += dt;
    lastDt = dt;
    update(dt);
    draw();
    // 答对过门 0.3 秒后截一张游戏画面，给分享卡用（连对越高越优先保留）
    if (run && run.snapAt && run.t >= run.snapAt && use3d && W3.snap) {
      run.snapAt = 0;
      var shot = W3.snap();
      if (shot && shot.length > 5000) run.preSnap = shot;
    }
    requestAnimationFrame(frame);
  }
  // 中途离开（切后台、下拉通知栏、来电、切到别的 App）自动暂停。
  // 小红书容器里不一定会触发 visibilitychange，所以 blur / pagehide / freeze 也接上，
  // 再加一道保险：跑动中两帧间隔超过 0.5 秒（页面被挂起过）也暂停。
  function autoPause() {
    if (mode === 'run' && !/nopause/.test(location.hash)) togglePause();
  }
  window.addEventListener('blur', autoPause);
  window.addEventListener('pagehide', autoPause);
  document.addEventListener('freeze', autoPause);
  document.addEventListener('visibilitychange', function () {
    last = 0;
    if (document.visibilityState === 'hidden') autoPause();
    if (Snd) {
      if (document.visibilityState === 'hidden') Snd.suspend();
      else Snd.resume();
    }
  });

  // 调试钩子（仅 #debug）
  if (/debug/.test(location.hash)) {
    window.__rg = {
      state: function () {
        return run && { mode: mode, travel: run.travel, lane: run.lane, hearts: run.hearts, asked: run.asked, right: run.right, gate: run.gate && run.gate.q.unit.id, gz: run.gate ? run.gate.wz - run.travel : null, gdone: run.gate ? run.gate.done : null, slow: run.slow, boost: run.boost, speed: run.speed, reading: speaking(), voiceWait: !!voiceWait, rem: speechRemaining() };
      },
      step: function (sec) {
        for (var i = 0; i < sec * 60; i++) update(1 / 60);
        draw();
        return mode;
      },
      act: act,
      lane: function (l) {
        run.lane = l;
        run.px = LANE_X[l];
      },
      invul: function (v) {
        run.invul = v === undefined ? 9999 : v;
      },
      py: function () {
        return run.py;
      },
      correctLane: function () {
        return run.gate ? run.gate.q.correct : -1;
      },
      perk: openPerk,
      fit: function (i, t) {
        fitOpt(ui['qo' + i], t);
      },
      over: gameOver,
      give: function (id) {
        grantPerk(id);
      },
      objs: function () {
        return objs;
      },
      unpause: function () {
        if (mode === 'pause') togglePause();
      },
      save: function () {
        return save;
      },
      queue: function () {
        return run && run.queue.map(function (u) {
          return u.id;
        });
      },
      shareTest: function (ctx, tpl, quiz) {
        shareCtx = ctx;
        shareTpl = tpl;
        shareQuiz = quiz || null;
        if (tpl === 'quiz' && !quiz) pickQuiz();
        drawShare(null);
        return shareOverlaps();
      },
      rankMock: function () {
        var m = (window.xhs = window.xhs || {}).miniTool = window.xhs.miniTool || {};
        var best = { 1: 0, 2: 0 };
        m.submitScore = function (a) {
          best[a.board] = Math.max(best[a.board], a.score);
          return Promise.resolve({ score: best[a.board] });
        };
        m.getRankList = function (a) {
          var names = ['考研上岸中', '马原小课代表', null, '早八人', '图书馆钉子户'];
          return Promise.resolve({ data: names.map(function (n, i) {
            return { rank: i + 1, score: (a.board === 1 ? 140 : 9000) - i * (a.board === 1 ? 17 : 1300), nickname: n };
          }) });
        };
        m.getMyRank = function (a) {
          return Promise.resolve(best[a.board] ? { status: 'EXACT', rank: 7, score: best[a.board] } : { status: 'NOT_PARTICIPATING', rank: null, score: null });
        };
        rankState.ok = true;
        rankState.cache = {};
      },
      is3d: function () {
        return use3d;
      }
    };
  }

  (async function boot() {
    try {
      var s0 = P && P.load ? await P.load(SAVE_KEY) : null;
      if (s0 && typeof s0 === 'object') applySaved(s0);
    } catch (e) {}
    if (P && P.reserveTopArea) P.reserveTopArea();
    goHome();
    askSound(); // 一进来就问要不要开声音（只问一次）
    requestAnimationFrame(frame);
    cloudBoot().then(function (restored) {
      if (restored && mode === 'home') goHome();
      if (restored && save.soundAsked) show(ui.sndAsk, false); // 云端存档里已经问过
    });
    function enable() {
      ui.startBtn.disabled = false;
      ui.startBtn.textContent = '开跑';
      if (mode === 'home') renderHome();
    }
    // 首页先出来，再按顺序加载 3D 引擎 → 模型 → 场景；之后后台加载朗读音频
    var chain = ['./assets/lib/three.min.js', './assets/lib/GLTFLoader.js', './assets/models/char_rogue.js', './assets/models/train_carriage.js', './assets/js/world3d.js'];
    var loaded3d = true;
    for (var ci = 0; ci < chain.length; ci++) {
      ui.startBtn.textContent = '场景加载中… ' + Math.round((ci / chain.length) * 100) + '%';
      if (!(await loadScript(chain[ci]))) {
        loaded3d = false;
        break;
      }
    }
    W3 = loaded3d ? window.W3 : null;
    setTimeout(pumpVoice, 300);
    if (W3 && W3.init) {
      setTimeout(function () {
        W3.init(glc, function (ok) {
          use3d = ok;
          cv.style.display = ok ? 'none' : '';
          glc.style.display = ok ? '' : 'none';
          enable();
        });
      }, 30);
    } else {
      glc.style.display = 'none';
      enable();
    }
  })();
})();
