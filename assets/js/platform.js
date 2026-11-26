/* 平台能力封装：版本判断、存储、振动、陀螺仪、窗口信息。全部做能力检测并降级。 */
(function () {
  'use strict';

  var VER_STORAGE = 9460;
  var VER_VIBRATE = 9500;
  var VER_GYRO = 9500;
  var VER_WINDOW = 9490;
  var VER_REWARD = 9533;
  var VER_CLOUD = 9510;

  function mt() {
    return window.xhs && window.xhs.miniTool;
  }

  function readBuild(opts) {
    var env = opts && opts.miniToolEnv;
    return Number(env && env.buildVersion) || 0;
  }

  var buildPromise = null;
  function getBuildVersion() {
    if (buildPromise) return buildPromise;
    buildPromise = (async function () {
      var sync = readBuild(window.xhs && window.xhs.launchOptions);
      if (sync) return sync;
      var m = mt();
      if (!m || typeof m.getLaunchOptions !== 'function') return 0;
      try {
        return readBuild(await m.getLaunchOptions());
      } catch (e) {
        return 0;
      }
    })();
    return buildPromise;
  }

  async function atLeast(minVer) {
    var b = await getBuildVersion();
    return Math.floor(b / 1000) >= minVer;
  }

  // ---------- 存储 ----------
  async function useNativeStorage() {
    var m = mt();
    return !!(m && typeof m.setStorage === 'function' && typeof m.getStorage === 'function' && (await atLeast(VER_STORAGE)));
  }

  async function load(key) {
    try {
      if (await useNativeStorage()) {
        var res = await mt().getStorage({ key: key });
        var d = res && res.data;
        return d === null || d === undefined || d === '' ? null : JSON.parse(d);
      }
    } catch (e) {
      /* 读失败按无数据处理，并继续尝试浏览器存储 */
    }
    try {
      var raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e2) {
      return null;
    }
  }

  async function save(key, value) {
    var s;
    try {
      s = JSON.stringify(value);
    } catch (e) {
      return false;
    }
    try {
      if (await useNativeStorage()) {
        await mt().setStorage({ key: key, data: s });
        return true;
      }
    } catch (e1) {
      /* 落到浏览器存储 */
    }
    try {
      window.localStorage.setItem(key, s);
      return true;
    } catch (e2) {
      return false;
    }
  }

  // ---------- 振动 ----------
  var vibOk = null;
  var lastVib = 0;
  atLeast(VER_VIBRATE).then(function (ok) {
    var m = mt();
    vibOk = ok && !!m && typeof m.vibrateShort === 'function';
  });

  var vibEnabled = true;
  function setVibrate(on) {
    vibEnabled = !!on;
  }

  function vibrate(type) {
    if (!vibOk || !vibEnabled) return;
    var now = Date.now();
    if (now - lastVib < 70) return; // 避免高频触发
    lastVib = now;
    try {
      var p = type === 'long' ? mt().vibrateLong() : mt().vibrateShort({ type: type || 'light' });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {
      /* 无马达等情况忽略 */
    }
  }

  // ---------- 陀螺仪：积分角速度得到一个会自动回正的倾斜量 ----------
  var gyro = {
    available: false,
    running: false,
    busy: false,
    tiltX: 0,
    tiltY: 0,
    energy: 0, // 用于“摇一摇”检测
    lastT: 0
  };

  function hasGyroApi() {
    var m = mt();
    return !!m && ['startGyroscope', 'stopGyroscope', 'onGyroscopeChange', 'offGyroscopeChange'].every(function (n) {
      return typeof m[n] === 'function';
    });
  }

  function onGyro(frame) {
    var now = performance.now();
    var dt = gyro.lastT ? Math.min((now - gyro.lastT) / 1000, 0.1) : 0.06;
    gyro.lastT = now;
    var x = Number(frame && frame.x) || 0;
    var y = Number(frame && frame.y) || 0;
    var z = Number(frame && frame.z) || 0;
    gyro.tiltX = clamp(gyro.tiltX + y * dt, -0.9, 0.9);
    gyro.tiltY = clamp(gyro.tiltY + x * dt, -0.9, 0.9);
    gyro.energy = gyro.energy * 0.6 + Math.sqrt(x * x + y * y + z * z) * 0.4;
  }

  async function startGyro() {
    if (gyro.running || gyro.busy) return;
    if (!hasGyroApi() || !(await atLeast(VER_GYRO))) return;
    gyro.busy = true;
    var m = mt();
    try {
      m.onGyroscopeChange(onGyro);
      await m.startGyroscope({ interval: 'ui' });
      gyro.running = true;
      gyro.available = true;
    } catch (e) {
      try {
        m.offGyroscopeChange(onGyro);
      } catch (e2) {}
    } finally {
      gyro.busy = false;
    }
  }

  async function stopGyro() {
    if (!gyro.running || gyro.busy) return;
    gyro.busy = true;
    var m = mt();
    try {
      await m.stopGyroscope();
    } catch (e) {
      /* ignore */
    } finally {
      try {
        m.offGyroscopeChange(onGyro);
      } catch (e2) {}
      gyro.running = false;
      gyro.busy = false;
      gyro.lastT = 0;
    }
  }

  // 每帧调用：倾斜量缓慢回正
  function decayGyro(dt) {
    var k = Math.exp(-dt * 1.2);
    gyro.tiltX *= k;
    gyro.tiltY *= k;
    gyro.energy *= Math.exp(-dt * 4);
  }

  // ---------- 窗口信息：避开右上角胶囊按钮 ----------
  async function reserveTopArea() {
    var m = mt();
    if (!m || typeof m.getWindowInfo !== 'function' || !(await atLeast(VER_WINDOW))) return;
    try {
      var info = await m.getWindowInfo();
      var btns = info && info.menuButtons;
      var bottom = 0;
      if (btns) {
        ['back', 'me', 'share'].forEach(function (k) {
          var r = btns[k];
          if (r && typeof r.bottom === 'number') bottom = Math.max(bottom, r.bottom);
          else if (r && typeof r.top === 'number' && typeof r.height === 'number') bottom = Math.max(bottom, r.top + r.height);
        });
      }
      // 只接受像 CSS 像素的值（顶部四分之一屏以内），防止拿到物理像素把吸顶导航推到屏幕中间
      if (bottom > 0 && bottom < window.innerHeight / 4) document.documentElement.style.setProperty('--menu-bottom', bottom + 'px');
    } catch (e) {
      /* ignore */
    }
  }

  function clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }

  // ---------- 赞赏（内测，9.53.3+）：只在支持的客户端显示入口 ----------
  async function canReward() {
    var m = mt();
    return !!(m && typeof m.rewardAuthor === 'function' && (await atLeast(VER_REWARD)));
  }
  // 结果只有 ok / 失败，不含金额；旧客户端可能一直不回调，所以加超时
  function reward() {
    var m = mt();
    if (!m || typeof m.rewardAuthor !== 'function') return Promise.resolve(false);
    return new Promise(function (resolve) {
      var done = false;
      function fin(v) {
        if (!done) {
          done = true;
          resolve(v);
        }
      }
      setTimeout(function () {
        fin(false);
      }, 20000);
      try {
        var p = m.rewardAuthor();
        if (p && typeof p.then === 'function') {
          p.then(function (r) {
            fin(!!(r && /:ok$/.test(r.errMsg || '')));
          }, function () {
            fin(false);
          });
        }
      } catch (e) {
        fin(false);
      }
    });
  }

  // ---------- 云存储（内测，9.51+）：用户 × 小工具隔离，换设备可恢复 ----------
  var CLOUD_FNS = ['addCloudStorage', 'updateCloudStorage', 'queryCloudStorage', 'removeCloudStorage'];
  async function canCloud() {
    var m = mt();
    if (!m) return false;
    for (var i = 0; i < CLOUD_FNS.length; i++) if (typeof m[CLOUD_FNS[i]] !== 'function') return false;
    return atLeast(VER_CLOUD);
  }
  // 统一加超时；失败对象形如 { errMsg, errCode? }
  function cloud(name, args, ms) {
    var m = mt();
    if (!m || typeof m[name] !== 'function') return Promise.reject({ errMsg: name + ':unsupported' });
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject({ errMsg: name + ':timeout' });
      }, ms || 8000);
      var p;
      try {
        p = m[name](args);
      } catch (e) {
        clearTimeout(timer);
        reject(e && e.errMsg ? e : { errMsg: String(e) });
        return;
      }
      Promise.resolve(p).then(
        function (r) {
          clearTimeout(timer);
          resolve(r);
        },
        function (e) {
          clearTimeout(timer);
          reject(e || { errMsg: name + ':fail' });
        }
      );
    });
  }

  // 排行榜（内测，客户端 9.51+）：方法存在 + 版本够才显示入口；1005 未授权时由调用方隐藏入口
  async function canRank() {
    var m = mt();
    if (!m) return false;
    var fns = ['submitScore', 'getRankList', 'getMyRank'];
    for (var i = 0; i < fns.length; i++) if (typeof m[fns[i]] !== 'function') return false;
    // 读不到版本号时不拦：方法都在就直接调接口，失败再按错误码降级
    var b = await getBuildVersion();
    return !b || Math.floor(b / 1000) >= VER_CLOUD;
  }

  window.Platform = {
    canRank: canRank,
    canCloud: canCloud,
    cloud: cloud,
    canReward: canReward,
    reward: reward,
    load: load,
    save: save,
    vibrate: vibrate,
    setVibrate: setVibrate,
    gyro: gyro,
    startGyro: startGyro,
    stopGyro: stopGyro,
    decayGyro: decayGyro,
    reserveTopArea: reserveTopArea,
    clamp: clamp
  };
})();
