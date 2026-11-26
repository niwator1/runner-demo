/* 3D 世界：three.js 渲染跑道、城市、角色、障碍、答题门。
 * 游戏逻辑仍在 game.js（逻辑单位），这里只负责把逻辑状态画出来：渲染坐标 = 逻辑坐标 × K。
 * 模型来自 window.GLB（base64 的 glb，CC0），用 GLTFLoader.parse 解析，不走网络。 */
(function () {
  'use strict';
  var THREE = window.THREE;
  if (!THREE || !THREE.GLTFLoader) return;

  var K = 1.3;
  var LANE_X = [-1.7, 0, 1.7];
  var W3 = { ready: false, failed: false };
  var renderer, scene, camera, sun, hemi;
  var models = {};
  var mixer = null;
  var actions = {};
  var player = null;
  var playerShadow = null;
  var flame = null;
  var shoeRing = null;
  var playerBody = null;
  var trackTex = null;
  var segs = [];
  var SEG = 26;
  var NSEG = 7;
  var meshes = new Map();
  var stamp = 0;
  var shakeT = 0;
  var camLookY = 0;
  var quality = 1;
  var PR_STEPS = [2, 1.75, 1.5, 1.25, 1];
  var prIdx = 0;
  var fpsAcc = { t: 0, n: 0, done: false };
  var homeTravel = 0;

  function b64ToBuf(b64) {
    var bin = atob(b64);
    var n = bin.length;
    var u8 = new Uint8Array(n);
    for (var i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }

  // 把模型包进一个 pivot：缩放到目标尺寸，底部贴地，水平居中
  function fit(obj, o) {
    var pivot = new THREE.Group();
    pivot.add(obj);
    var box = new THREE.Box3().setFromObject(obj);
    var size = box.getSize(new THREE.Vector3());
    if (o.longZ && size.x > size.z) {
      obj.rotation.y = Math.PI / 2;
      obj.updateMatrixWorld(true);
      box = new THREE.Box3().setFromObject(obj);
      size = box.getSize(new THREE.Vector3());
    }
    if (o.w) obj.scale.set(o.w / size.x, o.h / size.y, o.d / size.z);
    else obj.scale.multiplyScalar(o.h / size.y);
    obj.updateMatrixWorld(true);
    box = new THREE.Box3().setFromObject(obj);
    var c = box.getCenter(new THREE.Vector3());
    obj.position.x -= c.x;
    obj.position.z -= c.z;
    obj.position.y -= box.min.y;
    pivot.userData.size = box.getSize(new THREE.Vector3());
    return pivot;
  }
  // 把一个模型树烘焙成单个网格：材质颜色写进顶点色，所有子网格合并，绘制调用 = 1
  var VC_MAT = null;
  function bake(root) {
    root.updateMatrixWorld(true);
    var pos = [];
    var nor = [];
    var col = [];
    var v = new THREE.Vector3();
    var nm = new THREE.Matrix3();
    root.traverse(function (m) {
      if (!m.isMesh || m.isSkinnedMesh) return;
      var g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
      var mats = Array.isArray(m.material) ? m.material : [m.material];
      var p = g.attributes.position;
      var n = g.attributes.normal;
      nm.getNormalMatrix(m.matrixWorld);
      var groups = g.groups && g.groups.length ? g.groups : [{ start: 0, count: p.count, materialIndex: 0 }];
      groups.forEach(function (gr) {
        var mt = mats[gr.materialIndex] || mats[0];
        var c = mt && mt.color ? mt.color : new THREE.Color(1, 1, 1);
        var end = Math.min(p.count, gr.start + gr.count);
        for (var i = gr.start; i < end; i++) {
          v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
          pos.push(v.x, v.y, v.z);
          if (n) {
            v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
            nor.push(v.x, v.y, v.z);
          } else nor.push(0, 1, 0);
          col.push(c.r, c.g, c.b);
        }
      });
    });
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    if (!VC_MAT) VC_MAT = new THREE.MeshLambertMaterial({ vertexColors: true });
    var mesh = new THREE.Mesh(geo, VC_MAT);
    var out = new THREE.Group();
    out.add(mesh);
    out.userData.size = geo.boundingBox.getSize(new THREE.Vector3());
    return out;
  }
  function shadows(obj, cast, receive) {
    obj.traverse(function (m) {
      if (m.isMesh) {
        m.castShadow = cast;
        m.receiveShadow = receive;
      }
    });
  }

  // ---------------- 贴图（Canvas 生成） ----------------
  function trackTexture() {
    var c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    var g = c.getContext('2d');
    g.fillStyle = '#8e8174';
    g.fillRect(0, 0, 256, 256);
    for (var i = 0; i < 2600; i++) {
      var v = 110 + Math.random() * 60;
      g.fillStyle = 'rgb(' + v + ',' + (v - 10) + ',' + (v - 22) + ')';
      g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
    }
    // 三条道的枕木 + 铁轨（贴图宽度覆盖整条路基）
    var laneW = 256 / 3;
    for (var l = 0; l < 3; l++) {
      var cx = laneW * (l + 0.5);
      for (var y = 0; y < 256; y += 64) {
        g.fillStyle = '#5b4536';
        g.fillRect(cx - laneW * 0.42, y + 8, laneW * 0.84, 18);
        g.fillStyle = 'rgba(0,0,0,.25)';
        g.fillRect(cx - laneW * 0.42, y + 24, laneW * 0.84, 3);
      }
      g.fillStyle = '#6f747d';
      g.fillRect(cx - laneW * 0.3 - 2, 0, 4, 256);
      g.fillRect(cx + laneW * 0.3 - 2, 0, 4, 256);
      g.fillStyle = '#d9dde4';
      g.fillRect(cx - laneW * 0.3 - 1, 0, 1, 256);
      g.fillRect(cx + laneW * 0.3 - 1, 0, 1, 256);
    }
    var t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    return t;
  }
  // 天色：白天 → 黄昏 → 夜晚 → 清晨 循环（随距离推进），每个关键帧 = [天顶, 中段, 地平线, 雾, 半球光强, 太阳光强, 太阳色]
  var SKY_KEYS = [
    ['#3f78e0', '#8fc2ff', '#cfe2f5', '#cfe2f5', 0.85, 1.35, '#fff0d8'],
    ['#3f78e0', '#8fc2ff', '#cfe2f5', '#cfe2f5', 0.85, 1.35, '#fff0d8'],
    ['#4a4e9c', '#e88a6a', '#ffc27a', '#f2b98a', 0.8, 1.15, '#ffb070'],
    ['#141c44', '#2a3a78', '#4b5d9a', '#3a4878', 0.62, 0.55, '#9fb4ff'],
    ['#141c44', '#2a3a78', '#4b5d9a', '#3a4878', 0.62, 0.55, '#9fb4ff'],
    ['#5a7bc8', '#f2a6b0', '#ffe0b8', '#f0d2c0', 0.8, 1.1, '#ffd6b0']
  ];
  var skyCanvas = null;
  var skyTex = null;
  var skyPhase = -1;
  var baseH = 0.85;
  var baseS = 1.35;
  function skyTexture() {
    skyCanvas = document.createElement('canvas');
    skyCanvas.width = 4;
    skyCanvas.height = 256;
    skyTex = new THREE.CanvasTexture(skyCanvas);
    skyTex.encoding = THREE.sRGBEncoding;
    paintSky(0);
    return skyTex;
  }
  var cA = null;
  var cB = null;
  function mixHex(a, b, t) {
    cA = cA || new THREE.Color();
    cB = cB || new THREE.Color();
    cA.set(a);
    cB.set(b);
    return cA.lerp(cB, t).clone();
  }
  function skyAt(ph) {
    var n = SKY_KEYS.length;
    var f = ph * n;
    var i = Math.floor(f) % n;
    var t = f - Math.floor(f);
    t = t * t * (3 - 2 * t);
    var a = SKY_KEYS[i];
    var b = SKY_KEYS[(i + 1) % n];
    return {
      top: mixHex(a[0], b[0], t),
      mid: mixHex(a[1], b[1], t),
      hor: mixHex(a[2], b[2], t),
      fog: mixHex(a[3], b[3], t),
      hemi: a[4] + (b[4] - a[4]) * t,
      sun: a[5] + (b[5] - a[5]) * t,
      sunCol: mixHex(a[6], b[6], t)
    };
  }
  function paintSky(ph) {
    var k = skyAt(ph);
    var g = skyCanvas.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, '#' + k.top.getHexString());
    gr.addColorStop(0.55, '#' + k.mid.getHexString());
    gr.addColorStop(1, '#' + k.hor.getHexString());
    g.fillStyle = gr;
    g.fillRect(0, 0, 4, 256);
    skyTex.needsUpdate = true;
    if (scene && scene.fog) scene.fog.color.copy(k.fog);
    baseH = k.hemi;
    baseS = k.sun;
    if (sun) sun.color.copy(k.sunCol);
  }
  // 一整个昼夜循环 ≈ 2400 米
  var DAY_LEN = 2400;
  function updateSky(travel) {
    var ph = (travel / DAY_LEN) % 1;
    var q = Math.round(ph * 240);
    if (q === skyPhase) return;
    skyPhase = q;
    paintSky(q / 240);
  }
  W3.themeAt = function (travel) {
    return themeOf(Math.floor((travel * K) / SEG));
  };
  W3.zoneAt = function (travel) {
    var idx = Math.floor((travel * K) / SEG);
    return THEME_NAME[themeOf(idx)];
  };
  function stripeTexture() {
    var c = document.createElement('canvas');
    c.width = 128;
    c.height = 16;
    var g = c.getContext('2d');
    for (var i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? '#222222' : '#ffcc22';
      g.beginPath();
      g.moveTo(i * 16, 16);
      g.lineTo(i * 16 + 16, 0);
      g.lineTo(i * 16 + 32, 0);
      g.lineTo(i * 16 + 16, 16);
      g.fill();
    }
    var t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }
  // 斜坡坡面：橙色底 + 一排排黄色向上箭头（箭头朝坡顶）
  function rampTexture() {
    var c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    var g = c.getContext('2d');
    g.fillStyle = '#f08a24';
    g.fillRect(0, 0, 128, 256);
    g.fillStyle = '#3b4252';
    g.fillRect(0, 0, 10, 256);
    g.fillRect(118, 0, 10, 256);
    g.fillStyle = '#ffe14d';
    for (var y = 20; y < 256; y += 64) {
      g.beginPath();
      g.moveTo(64, y);
      g.lineTo(104, y + 36);
      g.lineTo(84, y + 36);
      g.lineTo(64, y + 18);
      g.lineTo(44, y + 36);
      g.lineTo(24, y + 36);
      g.closePath();
      g.fill();
    }
    var t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }
  function hurdleTexture() {
    var c = document.createElement('canvas');
    c.width = 128;
    c.height = 32;
    var g = c.getContext('2d');
    for (var i = 0; i < 8; i++) {
      g.fillStyle = i % 2 ? '#ffffff' : '#e8333a';
      g.fillRect(i * 16, 0, 16, 32);
    }
    var t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }
  function signTexture(text, bg) {
    var c = document.createElement('canvas');
    c.width = 512;
    c.height = 160;
    var g = c.getContext('2d');
    g.fillStyle = bg;
    g.fillRect(0, 0, 512, 160);
    g.strokeStyle = 'rgba(255,255,255,.85)';
    g.lineWidth = 10;
    g.strokeRect(5, 5, 502, 150);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    var fs = 84;
    g.font = '900 ' + fs + 'px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    while (g.measureText(text).width > 470 && fs > 30) {
      fs -= 4;
      g.font = '900 ' + fs + 'px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    }
    g.fillText(text, 256, 84);
    var t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    return t;
  }

  // ---------------- 共享几何体与材质 ----------------
  var GEO = {};
  var MAT = {};
  function shared() {
    GEO.coin = new THREE.CylinderGeometry(0.34, 0.34, 0.09, 12);
    GEO.coin.rotateX(Math.PI / 2);
    GEO.box = new THREE.BoxGeometry(1, 1, 1);
    GEO.plane = new THREE.PlaneGeometry(1, 1);
    MAT.coin = new THREE.MeshLambertMaterial({ color: 0xffc928, emissive: 0x8a5a00, emissiveIntensity: 0.6 });
    MAT.post = new THREE.MeshLambertMaterial({ color: 0x2b3448 });
    MAT.tunnel = new THREE.MeshLambertMaterial({ color: 0x59606e });
    GEO.perk = new THREE.OctahedronGeometry(1, 0);
    // 斜坡：近端贴地，远端到车顶高度（三棱柱）
    (function () {
      var w = 0.98;
      var L = 4 * K;
      var H = 3.0;
      var a = [-w, 0, 0];
      var b = [w, 0, 0];
      var c = [w, 0, -L];
      var d = [-w, 0, -L];
      var e = [w, H, -L];
      var f = [-w, H, -L];
      var tris = [b, c, e, a, f, d, d, f, e, d, e, c];
      var arr = [];
      tris.forEach(function (v) {
        arr.push(v[0], v[1], v[2]);
      });
      GEO.ramp = new THREE.BufferGeometry();
      GEO.ramp.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      GEO.ramp.computeVertexNormals();
    })();
    MAT.rampSide = new THREE.MeshLambertMaterial({ color: 0x3b4252, side: THREE.DoubleSide });
    MAT.rampTop = new THREE.MeshLambertMaterial({ map: rampTexture(), side: THREE.DoubleSide });
    MAT.hurdle = new THREE.MeshLambertMaterial({ map: hurdleTexture() });
    MAT.headlight = new THREE.MeshBasicMaterial({ color: 0xfff6c8 });
    MAT.warn = new THREE.MeshBasicMaterial({ color: 0xff3b30 });
    MAT.perk = new THREE.MeshLambertMaterial({ color: 0xffd23f, emissive: 0xff8a00, emissiveIntensity: 0.7, flatShading: true });
    var hc = document.createElement('canvas');
    hc.width = 64;
    hc.height = 64;
    var hg = hc.getContext('2d');
    var hgr = hg.createRadialGradient(32, 32, 2, 32, 32, 32);
    hgr.addColorStop(0, 'rgba(255,230,120,0.9)');
    hgr.addColorStop(0.4, 'rgba(255,190,60,0.35)');
    hgr.addColorStop(1, 'rgba(255,190,60,0)');
    hg.fillStyle = hgr;
    hg.fillRect(0, 0, 64, 64);
    MAT.halo = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(hc), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    MAT.stripe = new THREE.MeshLambertMaterial({ map: stripeTexture() });
    MAT.portal = new THREE.MeshBasicMaterial({ color: 0x7fd0ff, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    MAT.walk = new THREE.MeshLambertMaterial({ color: 0xc9c6c0 });
    MAT.asphalt = new THREE.MeshLambertMaterial({ color: 0x5b5f68 });
    MAT.grass = new THREE.MeshLambertMaterial({ color: 0x86c96a });
  }
  function boxMesh(w, h, d, mat) {
    var m = new THREE.Mesh(GEO.box, mat);
    m.scale.set(w, h, d);
    return m;
  }

  // 假影子：脚下一块半透明的椭圆（代替实时阴影）
  var BLOB_TEX = null;
  function blob(w, d) {
    if (!BLOB_TEX) {
      var c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      var g = c.getContext('2d');
      var gr = g.createRadialGradient(32, 32, 4, 32, 32, 32);
      gr.addColorStop(0, 'rgba(0,0,0,0.45)');
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 64, 64);
      BLOB_TEX = new THREE.CanvasTexture(c);
    }
    var m = new THREE.Mesh(GEO.plane, new THREE.MeshBasicMaterial({ map: BLOB_TEX, transparent: true, depthWrite: false }));
    m.rotation.x = -Math.PI / 2;
    m.scale.set(w, d, 1);
    m.position.y = 0.03;
    return m;
  }

  // ---------------- 模型模板 ----------------
  var T = {};
  function buildTemplates() {
    T.carriage = bake(fit(models.train_carriage.scene.clone(true), { w: 1.95, h: 3.0, d: 5 * K, longZ: true }));
    T.carriage.add(blob(2.4, 5 * K + 0.6));
  }

  // ---------------- 城市段：程序生成 low poly，整段合并成一个网格（1 次绘制） ----------------
  var PALETTE = ['#ffb26b', '#ff8a7a', '#7cc6ff', '#ffd86b', '#b79cff', '#7fe0b4', '#f4f1ea', '#ff9fc8'];
  var tmpM = new THREE.Matrix4();
  var tmpQ = new THREE.Quaternion();
  var tmpS = new THREE.Vector3();
  var tmpP = new THREE.Vector3();
  var BASE = {};
  function baseGeos() {
    BASE.box = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    BASE.cone = new THREE.ConeGeometry(1, 1, 6).toNonIndexed();
    BASE.cyl = new THREE.CylinderGeometry(1, 1, 1, 6).toNonIndexed();
    BASE.ico = new THREE.IcosahedronGeometry(1, 0).toNonIndexed();
    BASE.pyr = new THREE.ConeGeometry(Math.SQRT2, 1, 4).rotateY(Math.PI / 4).toNonIndexed(); // 四坡屋顶：底面是 2×2 的正方形
    // 平面着色：每个三角形用面法线
    [BASE.cone, BASE.cyl, BASE.ico, BASE.pyr].forEach(function (g) {
      g.computeVertexNormals();
      var p = g.attributes.position;
      var n = g.attributes.normal;
      var a = new THREE.Vector3();
      var b = new THREE.Vector3();
      var c = new THREE.Vector3();
      for (var i = 0; i < p.count; i += 3) {
        a.fromBufferAttribute(p, i);
        b.fromBufferAttribute(p, i + 1);
        c.fromBufferAttribute(p, i + 2);
        var nn = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
        for (var k = 0; k < 3; k++) n.setXYZ(i + k, nn.x, nn.y, nn.z);
      }
    });
  }
  function Builder() {
    this.pos = [];
    this.nor = [];
    this.col = [];
  }
  Builder.prototype.add = function (base, x, y, z, sx, sy, sz, color, ry) {
    tmpQ.setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry || 0);
    tmpM.compose(tmpP.set(x, y, z), tmpQ, tmpS.set(sx, sy, sz));
    var nm = new THREE.Matrix3().getNormalMatrix(tmpM);
    var p = base.attributes.position;
    var n = base.attributes.normal;
    var c = new THREE.Color(color);
    var v = new THREE.Vector3();
    for (var i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(tmpM);
      this.pos.push(v.x, v.y, v.z);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize();
      this.nor.push(v.x, v.y, v.z);
      this.col.push(c.r, c.g, c.b);
    }
  };
  Builder.prototype.geometry = function () {
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  };
  function shadeHex(hex, k) {
    var c = new THREE.Color(hex);
    c.multiplyScalar(k);
    return c;
  }
  function building(b, side, z, w, d, h, color) {
    var x = side * (9.6 + d / 2);
    b.add(BASE.box, x, h / 2, z, d, h, w, color);
    // 窗带：每层一条略凸出的深色带
    var dark = shadeHex(color, 0.55);
    for (var y = 2.2; y < h - 1.2; y += 3) b.add(BASE.box, x - side * 0.02, y, z, d + 0.06, 0.9, w * 0.86, dark);
    // 屋顶
    var r = Math.random();
    if (r < 0.35) b.add(BASE.box, x, h + 0.35, z, d * 0.6, 0.7, w * 0.6, shadeHex(color, 1.15));
    else if (r < 0.55) b.add(BASE.box, x + side * 0.8, h + 1.2, z, 0.25, 2.4, 0.25, '#555b66');
    // 底层店面
    b.add(BASE.box, x - side * (d / 2 - 0.05), 1.1, z, 0.16, 2.2, w * 0.7, '#3b4252');
  }
  function tree(b, x, z) {
    b.add(BASE.cyl, x, 0.9, z, 0.18, 1.8, 0.18, '#8a5a3c');
    b.add(BASE.cone, x, 2.9, z, 1.1, 2.6, 1.1, Math.random() < 0.5 ? '#4fbf6a' : '#6fd17a', Math.random());
  }
  function lamp(b, x, z, side) {
    b.add(BASE.box, x, 2.6, z, 0.14, 5.2, 0.14, '#4a5060');
    b.add(BASE.box, x - side * 0.6, 5.15, z, 1.3, 0.12, 0.14, '#4a5060');
    b.add(BASE.box, x - side * 1.15, 5.0, z, 0.4, 0.18, 0.4, '#fff3c4');
  }
  function cone(b, x, z) {
    b.add(BASE.cone, x, 0.55, z, 0.28, 0.6, 0.28, '#ff7a2c');
    b.add(BASE.box, x, 0.28, z, 0.5, 0.06, 0.5, '#ff7a2c');
  }
  // 场景分区：每 ZONE 段换一个主题；第一区固定城市，后面按本局随机顺序轮换
  var ZONE = 6;
  var THEMES = ['river', 'oldtown', 'station', 'campus', 'harbor', 'park', 'mountain', 'city'];
  var THEME_NAME = { city: '城市大道', river: '滨江大桥', oldtown: '老街灯笼巷', station: '轻轨站台', campus: '大学校园', harbor: '集装箱码头', park: '城市公园', mountain: '山间铁路',
    bamboo: '竹林幽径', watertown: '江南水乡', citywall: '古城墙', palace: '红墙宫苑', temple: '古塔禅院', terrace: '梯田茶园' };
  W3.THEME_NAME = THEME_NAME;
  var unlocked = []; // 已解锁的国风场景（按累计里程解锁，由 game.js 设置）
  W3.setUnlocked = function (list) {
    unlocked = list.slice();
  };
  // 跑动中刚解锁：插到下一个场景区
  var curZoneK = 0;
  W3.addTheme = function (t) {
    if (unlocked.indexOf(t) < 0) unlocked.push(t);
    if (zoneOrder.indexOf(t) >= 0) return;
    zoneOrder.splice(Math.max(0, curZoneK) % (zoneOrder.length + 1), 0, t);
  };
  var zoneOrder = THEMES.slice();
  function shuffleZones() {
    // 国风场景解锁后加进轮换，并排在前面一些（新解锁的更容易遇到）
    var gf = unlocked.slice();
    for (var gi = gf.length - 1; gi > 0; gi--) {
      var gj = Math.floor(Math.random() * (gi + 1));
      var gt = gf[gi];
      gf[gi] = gf[gj];
      gf[gj] = gt;
    }
    zoneOrder = THEMES.filter(function (t) {
      return t !== 'city';
    });
    for (var i = zoneOrder.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = zoneOrder[i];
      zoneOrder[i] = zoneOrder[j];
      zoneOrder[j] = t;
    }
    // 国风场景和普通场景交替出现
    var mixed = [];
    while (gf.length || zoneOrder.length) {
      if (gf.length) mixed.push(gf.shift());
      if (zoneOrder.length) mixed.push(zoneOrder.shift());
    }
    zoneOrder = mixed;
    zoneOrder.push('city');
  }
  var forced = null; // 调试：只看某一个场景
  W3.debugTheme = function (t) {
    forced = t;
    segs.forEach(function (sg) {
      fillSeg(sg);
    });
  };
  function themeOf(idx) {
    if (forced) return forced;
    var k = Math.floor(idx / ZONE);
    return k < 1 ? 'city' : zoneOrder[(k - 1) % zoneOrder.length];
  }
  function pal() {
    return PALETTE[Math.floor(Math.random() * PALETTE.length)];
  }
  function rnd(a, b) {
    return a + Math.random() * (b - a);
  }
  function hills(b, side, col) {
    for (var i = 0; i < 2; i++) b.add(BASE.ico, side * rnd(34, 48), -2, -rnd(0, SEG), rnd(10, 16), rnd(8, 15), rnd(10, 16), col || (Math.random() < 0.5 ? '#6fae6a' : '#5c9c62'), Math.random() * 3);
  }
  function pine(b, x, z, s) {
    s = s || 1;
    b.add(BASE.cyl, x, 0.6 * s, z, 0.16 * s, 1.2 * s, 0.16 * s, '#7a5236');
    b.add(BASE.cone, x, 1.9 * s, z, 1.2 * s, 1.8 * s, 1.2 * s, '#2f8a55', Math.random());
    b.add(BASE.cone, x, 2.9 * s, z, 0.85 * s, 1.5 * s, 0.85 * s, '#3aa463', Math.random());
  }
  function railing(b, side, col) {
    b.add(BASE.box, side * 6.3, 1.0, -SEG / 2, 0.12, 0.12, SEG, col || '#e8e8e8');
    for (var z = -1; z > -SEG; z -= 2.6) b.add(BASE.box, side * 6.3, 0.55, z, 0.12, 0.9, 0.12, col || '#e8e8e8');
  }
  // 滨江大桥：两侧是江面，桥塔 + 斜拉索，远处有船和山
  function river(b, side, idx) {
    b.add(BASE.box, side * 26, 0.06, -SEG / 2, 38, 0.12, SEG + 0.2, '#3f8fd8');
    for (var w = 0; w < 4; w++) b.add(BASE.box, side * rnd(9, 40), 0.14, -rnd(0, SEG), rnd(1.5, 4), 0.02, 0.15, '#9fd0ff');
    railing(b, side, '#f2f2f2');
    if (idx % 3 === 0) {
      b.add(BASE.box, side * 7.6, 9, -SEG / 2, 1.0, 18, 1.0, '#e0533f');
      b.add(BASE.box, side * 7.6, 17.6, -SEG / 2, 1.4, 0.8, 1.4, '#b23a2b');
      for (var c = 1; c <= 4; c++) {
        b.add(BASE.box, side * 7.0, 17 - c * 3.2, -SEG / 2 - c * 2.4, 0.06, 0.06, c * 4.8, '#f5f5f5');
        b.add(BASE.box, side * 7.0, 17 - c * 3.2, -SEG / 2 + c * 2.4, 0.06, 0.06, c * 4.8, '#f5f5f5');
      }
    }
    if (Math.random() < 0.6) {
      var bx = side * rnd(14, 30);
      var bz = -rnd(4, SEG - 4);
      b.add(BASE.box, bx, 0.5, bz, 2.2, 0.8, 5, '#f4f1ea');
      b.add(BASE.box, bx, 1.3, bz + 0.6, 1.6, 0.9, 2, '#e2574c');
    }
    hills(b, side);
  }
  // 老街：白墙黛瓦的矮房 + 六角屋檐 + 红灯笼
  function oldtown(b, side) {
    var z = -1;
    while (z > -SEG + 2) {
      var w = rnd(4.5, 7);
      var h = rnd(3.6, 6.5);
      var x = side * 11;
      b.add(BASE.box, x, h / 2, z - w / 2, 6, h, w, Math.random() < 0.7 ? '#f1ece0' : '#e6d6b8');
      b.add(BASE.box, x - side * 3.02, 1.1, z - w / 2, 0.1, 2.2, w * 0.4, '#7a3b2a');
      b.add(BASE.box, x - side * 3.02, h - 1.2, z - w / 2, 0.1, 0.8, w * 0.6, '#5a4636');
      b.add(BASE.cone, x, h + 1.0, z - w / 2, 4.6, 2.0, w * 0.75, '#3c4652', Math.PI / 6);
      // 灯笼
      b.add(BASE.box, x - side * 3.6, h - 0.2, z - w / 2, 0.04, 0.6, 0.04, '#333');
      b.add(BASE.ico, x - side * 3.6, h - 0.75, z - w / 2, 0.38, 0.48, 0.38, '#e8322f');
      z -= w + 0.4;
    }
    // 跨街的彩旗线
    b.add(BASE.box, side * 7.0, 4.6, -SEG * 0.5, 0.05, 0.05, SEG, '#666');
    for (var f = -1; f > -SEG; f -= 1.6) b.add(BASE.cone, side * 7.0, 4.35, f, 0.25, 0.45, 0.06, ['#e8322f', '#ffd23f', '#2f6fe0', '#3ddc84'][Math.floor(Math.random() * 4)], Math.PI);
  }
  // 大学校园：红砖教学楼、白色窗带、钟楼、旗杆、行道树
  function campus(b, side, idx) {
    var x = side * 14;
    b.add(BASE.box, x, 0.08, -SEG / 2, 14, 0.16, SEG, '#7ccf6b');
    if (idx % 4 === 1) {
      b.add(BASE.box, x + side * 2, 9, -SEG / 2, 4, 18, 4, '#b5523f');
      b.add(BASE.box, x + side * 2 - side * 2.02, 14.5, -SEG / 2, 0.1, 2.4, 2.4, '#f4f1ea');
      b.add(BASE.box, x + side * 2 - side * 2.05, 14.5, -SEG / 2, 0.06, 1.0, 0.12, '#333');
      b.add(BASE.cone, x + side * 2, 19.6, -SEG / 2, 3.4, 3.2, 3.4, '#3c4652', Math.PI / 4);
    } else {
      var h = rnd(9, 14);
      b.add(BASE.box, x + side * 3, h / 2, -SEG / 2, 7, h, SEG - 4, '#b5523f');
      for (var y = 2.2; y < h - 1; y += 2.8) b.add(BASE.box, x + side * 3 - side * 3.52, y, -SEG / 2, 0.06, 1.1, SEG - 6, '#f4f1ea');
      b.add(BASE.box, x + side * 3, h + 0.3, -SEG / 2, 7.4, 0.6, SEG - 3.6, '#8f3b2c');
    }
    for (var t = -3; t > -SEG; t -= 6.5) tree(b, side * 8.2, t);
    if (idx % 4 === 3) {
      b.add(BASE.cyl, side * 9.5, 5, -SEG * 0.3, 0.08, 10, 0.08, '#ddd');
      b.add(BASE.box, side * 9.5 - side * 0.8, 9.3, -SEG * 0.3, 1.5, 1.0, 0.04, '#e8322f');
    }
  }
  // 集装箱码头：彩色集装箱堆、门式吊机、远处海面
  function harbor(b, side, idx) {
    b.add(BASE.box, side * 40, 0.05, -SEG / 2, 30, 0.1, SEG + 0.2, '#3a7cc4');
    var cols = ['#e2574c', '#3d7be0', '#f0a030', '#38b98a', '#9a62d8', '#d9d4c7'];
    for (var z = -2; z > -SEG + 2; z -= 6.6) {
      var stack = 1 + Math.floor(Math.random() * 3);
      for (var row = 0; row < 2; row++) {
        for (var k = 0; k < stack; k++) b.add(BASE.box, side * (10.5 + row * 2.8), 1.3 + k * 2.65, z - 3, 2.5, 2.6, 6, cols[Math.floor(Math.random() * cols.length)]);
      }
    }
    if (idx % 3 === 0) {
      var cx = side * 18;
      b.add(BASE.box, cx - 3, 9, -SEG / 2 - 3, 0.8, 18, 0.8, '#f0a030');
      b.add(BASE.box, cx + 3, 9, -SEG / 2 - 3, 0.8, 18, 0.8, '#f0a030');
      b.add(BASE.box, cx - 3, 9, -SEG / 2 + 3, 0.8, 18, 0.8, '#f0a030');
      b.add(BASE.box, cx + 3, 9, -SEG / 2 + 3, 0.8, 18, 0.8, '#f0a030');
      b.add(BASE.box, cx - side * 6, 18.5, -SEG / 2, 26, 1.2, 1.4, '#e2574c');
      b.add(BASE.box, cx - side * 4, 15, -SEG / 2, 0.06, 7, 0.06, '#333');
    }
  }
  // ================= 国风场景 =================
  // 歇山 / 四坡屋顶：檐口薄板 + 四坡屋面 + 屋脊
  function roof(b, x, y, z, w, d, h, col, eave) {
    b.add(BASE.box, x, y + 0.1, z, w + 1.2, 0.22, d + 1.2, eave || '#2f343c');
    b.add(BASE.pyr, x, y + 0.2 + h / 2, z, (w + 0.9) / 2, h, (d + 0.9) / 2, col);
    b.add(BASE.box, x, y + 0.25 + h * 0.62, z, w * 0.55, 0.22, 0.22, col === '#e8b33a' ? '#c98d1c' : '#20242a');
  }
  // 竹林幽径：成片竹子（一节节的绿竿 + 竹叶团）、石灯笼
  function bamboo(b, side) {
    b.add(BASE.box, side * 20, 0.06, -SEG / 2, 26, 0.12, SEG + 0.2, '#6f9e58');
    for (var i = 0; i < 26; i++) {
      var x = side * rnd(7.6, 24);
      var z = -rnd(0, SEG);
      var h = rnd(7, 13);
      var g = Math.random() < 0.5 ? '#5aa04a' : '#79b858';
      for (var y = 0; y < h; y += 1.6) {
        b.add(BASE.cyl, x, y + 0.75, z, 0.13, 1.5, 0.13, g);
        b.add(BASE.cyl, x, y + 1.55, z, 0.16, 0.1, 0.16, '#3d7a34');
      }
      b.add(BASE.cone, x + side * 0.4, h - 0.6, z, 1.1, 1.6, 0.5, '#4f9a45', Math.random() * 3);
      b.add(BASE.cone, x - side * 0.3, h - 1.8, z + 0.3, 0.9, 1.3, 0.45, '#68b052', Math.random() * 3);
    }
    if (Math.random() < 0.7) {
      var lx = side * 7.0;
      var lz = -rnd(3, SEG - 3);
      b.add(BASE.box, lx, 0.5, lz, 0.5, 1.0, 0.5, '#a9a397');
      b.add(BASE.box, lx, 1.25, lz, 0.75, 0.5, 0.75, '#c9c2b2');
      b.add(BASE.pyr, lx, 1.75, lz, 0.6, 0.5, 0.6, '#8f897d');
    }
  }
  // 江南水乡：河道、白墙黛瓦、马头墙、石拱桥、柳树、乌篷船
  function watertown(b, side, idx) {
    b.add(BASE.box, side * 10.5, 0.04, -SEG / 2, 5, 0.08, SEG + 0.2, '#4f9c9a');
    b.add(BASE.box, side * 8.1, 0.25, -SEG / 2, 0.3, 0.5, SEG, '#9a958a');
    var z = -1;
    while (z > -SEG + 2) {
      var w = rnd(4.5, 6.5);
      var h = rnd(4.5, 6.5);
      var x = side * 16;
      b.add(BASE.box, x, h / 2, z - w / 2, 6, h, w, '#f3f0e8');
      b.add(BASE.box, x - side * 3.02, 1.0, z - w / 2, 0.08, 2.0, w * 0.35, '#3a3330');
      b.add(BASE.box, x - side * 3.02, h - 1.4, z - w / 2, 0.08, 0.8, 0.8, '#3a3330');
      roof(b, x, h, z - w / 2, 6, w, 1.4, '#3c4048');
      // 马头墙（阶梯状山墙）
      b.add(BASE.box, x, h + 0.9, z - 0.15, 6.2, 1.8, 0.3, '#f3f0e8');
      b.add(BASE.box, x, h + 1.85, z - 0.15, 6.4, 0.18, 0.5, '#2f343c');
      z -= w + 0.3;
    }
    if (idx % 3 === 1) {
      // 石拱桥：用台阶状的石块拼出拱形
      var bz = -SEG / 2;
      for (var k = -4; k <= 4; k++) {
        var hy = 1.6 - (k * k) / 10;
        b.add(BASE.box, side * 10.5, hy, bz + k * 0.7, 5.6, 0.35, 0.75, '#b9b3a6');
        b.add(BASE.box, side * 8.2, hy + 0.45, bz + k * 0.7, 0.2, 0.55, 0.7, '#a49e92');
        b.add(BASE.box, side * 12.8, hy + 0.45, bz + k * 0.7, 0.2, 0.55, 0.7, '#a49e92');
      }
    } else if (Math.random() < 0.7) {
      var cz = -rnd(4, SEG - 4);
      b.add(BASE.box, side * 10.5, 0.3, cz, 1.4, 0.4, 4, '#4a3a2c');
      b.add(BASE.cyl, side * 10.5, 0.75, cz, 0.75, 0.9, 1.6, '#2b2b2b');
    }
    if (Math.random() < 0.6) {
      var t = -rnd(3, SEG - 3);
      var tx = side * 13.4;
      b.add(BASE.cyl, tx, 1.4, t, 0.18, 2.8, 0.18, '#6b4a33');
      b.add(BASE.ico, tx, 3.3, t, 1.1, 1.0, 1.1, '#8cc45e', Math.random() * 3);
      b.add(BASE.cone, tx, 2.2, t, 1.2, 2.0, 1.2, '#a9d47a', Math.PI);
    }
  }
  // 古城墙：厚墙 + 垛口 + 城楼（红柱、两重檐）、旗帜
  function citywall(b, side, idx) {
    var x = side * 12;
    b.add(BASE.box, x, 4, -SEG / 2, 5, 8, SEG + 0.2, '#8d8577');
    for (var y = 1.2; y < 8; y += 1.3) b.add(BASE.box, x - side * 2.52, y, -SEG / 2, 0.06, 0.06, SEG, '#7a7366');
    for (var z = -0.6; z > -SEG; z -= 1.3) b.add(BASE.box, x - side * 2.2, 8.45, z, 0.6, 0.9, 0.7, '#8d8577');
    if (idx % 3 === 2) {
      var tz = -SEG / 2;
      b.add(BASE.box, x, 8.3, tz, 5.6, 0.6, 9, '#6e675c');
      for (var cx = -1; cx <= 1; cx += 2) for (var cz = -3; cz <= 3; cz += 2) b.add(BASE.cyl, x + cx * 1.9, 9.9, tz + cz, 0.22, 2.6, 0.22, '#a8322d');
      b.add(BASE.box, x, 10.4, tz, 4.4, 1.6, 7.4, '#c94a3c');
      roof(b, x, 11.2, tz, 5.2, 8.2, 1.2, '#3c4048');
      b.add(BASE.box, x, 13.2, tz, 3.6, 1.0, 6.2, '#a8322d');
      roof(b, x, 13.6, tz, 4.0, 6.6, 1.6, '#3c4048');
    } else {
      for (var f = -4; f > -SEG; f -= 10) {
        b.add(BASE.cyl, x - side * 2.0, 10.2, f, 0.06, 3.2, 0.06, '#ddd');
        b.add(BASE.box, x - side * 2.0, 11.3, f - 0.6, 0.04, 0.9, 1.2, Math.random() < 0.5 ? '#c9302c' : '#e8b33a');
      }
    }
    hills(b, side, '#7f9a6a');
  }
  // 红墙宫苑：朱红宫墙 + 黄琉璃瓦墙帽 + 白石台基上的大殿 + 金顶
  function palace(b, side, idx) {
    var x = side * 9.8;
    b.add(BASE.box, x, 2.8, -SEG / 2, 1.2, 5.6, SEG + 0.2, '#a8322d');
    b.add(BASE.box, x, 5.75, -SEG / 2, 1.9, 0.3, SEG + 0.2, '#e8b33a');
    b.add(BASE.pyr, x, 6.1, -SEG / 2, 0.9, 0.5, SEG / 2 + 0.1, '#e8b33a');
    if (idx % 2 === 0) {
      var hx = side * 19;
      var hz = -SEG / 2;
      b.add(BASE.box, hx, 0.8, hz, 12, 1.6, 16, '#efe9dc');
      b.add(BASE.box, hx, 1.75, hz, 12.6, 0.3, 16.6, '#f7f3ea');
      for (var cz = -6; cz <= 6; cz += 2) b.add(BASE.cyl, hx - side * 4.5, 4, hz + cz, 0.3, 4.4, 0.3, '#a8322d');
      b.add(BASE.box, hx, 4, hz, 8.6, 4.4, 13, '#b8382f');
      roof(b, hx, 6.2, hz, 10, 15, 2.6, '#e8b33a', '#c98d1c');
      b.add(BASE.box, hx, 9.4, hz, 6, 1.4, 10, '#b8382f');
      roof(b, hx, 10.1, hz, 7, 11, 2.4, '#e8b33a', '#c98d1c');
    } else {
      for (var t = -4; t > -SEG; t -= 8) pine(b, side * rnd(13, 22), t, 1.4);
    }
  }
  // 古塔禅院：多层宝塔、院墙、松树、香炉
  function temple(b, side, idx) {
    b.add(BASE.box, side * 18, 0.06, -SEG / 2, 22, 0.12, SEG + 0.2, '#9fb27f');
    b.add(BASE.box, side * 9.6, 1.4, -SEG / 2, 0.8, 2.8, SEG, '#d8b98a');
    b.add(BASE.box, side * 9.6, 2.95, -SEG / 2, 1.3, 0.3, SEG, '#3c4048');
    if (idx % 3 === 0) {
      var px = side * 17;
      var pz = -SEG / 2;
      var y = 0;
      var w = 5;
      for (var lv = 0; lv < 7; lv++) {
        var h = 2.2 - lv * 0.12;
        b.add(BASE.box, px, y + h / 2, pz, w, h, w, lv % 2 ? '#e9dcc4' : '#f2e8d4');
        b.add(BASE.box, px, y + h + 0.15, pz, w + 1.4, 0.3, w + 1.4, '#4b4038');
        y += h + 0.3;
        w *= 0.86;
      }
      b.add(BASE.cone, px, y + 1.4, pz, 0.5, 2.8, 0.5, '#c98d1c');
    } else {
      var hx = side * 15;
      b.add(BASE.box, hx, 2, -SEG / 2, 7, 4, 10, '#c9a77a');
      for (var cz = -4; cz <= 4; cz += 2) b.add(BASE.cyl, hx - side * 3.6, 2, -SEG / 2 + cz, 0.22, 4, 0.22, '#8a2e26');
      roof(b, hx, 4, -SEG / 2, 7.4, 10.4, 2.2, '#3c4048');
      b.add(BASE.cyl, side * 11.5, 0.6, -SEG / 2, 0.6, 1.2, 0.6, '#6b5a3a');
    }
    for (var i = 0; i < 3; i++) pine(b, side * rnd(11, 24), -rnd(1, SEG - 1), rnd(1.1, 1.6));
  }
  // 梯田茶园：一级级抬高的梯田、成排茶树、远山云雾
  function terrace(b, side) {
    for (var k = 0; k < 6; k++) {
      var x = side * (9 + k * 3.2);
      var y = k * 0.9;
      b.add(BASE.box, x, y / 2 + 0.1, -SEG / 2, 3.2, y + 0.2, SEG + 0.2, k % 2 ? '#8fbf5a' : '#a3cc6a');
      b.add(BASE.box, x - side * 1.6, y + 0.15, -SEG / 2, 0.15, 0.3, SEG, '#7a5a3a');
      for (var z = -1; z > -SEG; z -= 1.6) b.add(BASE.ico, x, y + 0.45, z, 0.7, 0.45, 0.6, '#3f8a3c', Math.random());
    }
    b.add(BASE.ico, side * rnd(40, 52), 0, -rnd(0, SEG), rnd(16, 22), rnd(14, 20), rnd(14, 20), '#7fa88a', Math.random() * 3);
    if (Math.random() < 0.6) b.add(BASE.box, side * rnd(26, 36), rnd(8, 12), -rnd(0, SEG), rnd(8, 14), 0.6, rnd(3, 6), '#f4f6f8');
  }
  // 山间铁路：山丘、松树、岩石、木栅栏
  function mountain(b, side) {
    b.add(BASE.box, side * 20, 0.06, -SEG / 2, 26, 0.12, SEG + 0.2, '#8fbf6a');
    for (var i = 0; i < 6; i++) pine(b, side * rnd(8, 22), -rnd(1, SEG - 1), rnd(0.9, 1.6));
    for (var j = 0; j < 3; j++) b.add(BASE.ico, side * rnd(8, 16), 0.3, -rnd(1, SEG - 1), rnd(0.6, 1.4), rnd(0.5, 1.0), rnd(0.6, 1.4), '#9a9488', Math.random() * 3);
    for (var f = -1; f > -SEG; f -= 3) b.add(BASE.box, side * 6.5, 0.55, f, 0.15, 1.1, 0.15, '#8a5a3c');
    b.add(BASE.box, side * 6.5, 0.85, -SEG / 2, 0.08, 0.12, SEG, '#8a5a3c');
    b.add(BASE.ico, side * rnd(28, 40), 0, -rnd(0, SEG), rnd(14, 22), rnd(14, 24), rnd(14, 20), '#6f8f6a', Math.random() * 3);
    if (Math.random() < 0.5) b.add(BASE.cone, side * rnd(30, 44), 22, -rnd(0, SEG), 7, 6, 7, '#f4f6f8', Math.random());
  }
  function station(b, side) {
    // 站台：高出地面的平台 + 立柱 + 顶棚 + 长椅 + 站牌
    var x = side * 8.2;
    b.add(BASE.box, x, 0.5, -SEG / 2, 4.6, 1.0, SEG, '#d9d4c7');
    b.add(BASE.box, side * 6.0, 1.02, -SEG / 2, 0.25, 0.06, SEG, '#ffd23f');
    for (var z = -3; z > -SEG; z -= 8) {
      b.add(BASE.box, side * 9.4, 3.2, z, 0.3, 4.4, 0.3, '#4a5060');
      b.add(BASE.box, side * 7.6, 2.0, z - 3, 1.6, 0.45, 0.5, '#8a5a3c');
    }
    b.add(BASE.box, side * 8.4, 5.5, -SEG / 2, 5.4, 0.3, SEG, '#3d7be0');
    b.add(BASE.box, side * 8.4, 3.6, -SEG * 0.55, 0.15, 0.9, 3.2, '#ff6a2c');
    // 站台后面的矮楼
    for (var z2 = -2; z2 > -SEG + 3; z2 -= 9) building(b, side, z2 - 4, 8, 6, 8 + Math.random() * 8, PALETTE[Math.floor(Math.random() * PALETTE.length)]);
  }
  function park(b, side) {
    // 公园：草坪、树丛、栅栏，远处才有楼
    b.add(BASE.box, side * 11, 0.08, -SEG / 2, 9, 0.16, SEG, '#7ccf6b');
    for (var z = -2; z > -SEG; z -= 2.2) b.add(BASE.box, side * 6.6, 0.45, z, 0.1, 0.9, 0.1, '#ffffff');
    b.add(BASE.box, side * 6.6, 0.75, -SEG / 2, 0.08, 0.08, SEG, '#ffffff');
    for (var i = 0; i < 5; i++) tree(b, side * (8 + Math.random() * 6), -2 - Math.random() * (SEG - 4));
    for (var j = 0; j < 3; j++) b.add(BASE.ico, side * (9 + Math.random() * 5), 0.5, -3 - Math.random() * (SEG - 6), 0.8, 0.6, 0.8, '#5cbf72');
    building(b, side, -SEG / 2, 10, 6, 14 + Math.random() * 16, PALETTE[Math.floor(Math.random() * PALETTE.length)]);
  }
  function fillSeg(sg) {
    var b = new Builder();
    var th = themeOf(sg.idx);
    if (th !== 'city') {
      [-1, 1].forEach(function (side) {
        if (th === 'station') station(b, side);
        else if (th === 'river') river(b, side, sg.idx);
        else if (th === 'oldtown') oldtown(b, side);
        else if (th === 'campus') campus(b, side, sg.idx);
        else if (th === 'harbor') harbor(b, side, sg.idx);
        else if (th === 'mountain') mountain(b, side);
        else if (th === 'bamboo') bamboo(b, side);
        else if (th === 'watertown') watertown(b, side, sg.idx);
        else if (th === 'citywall') citywall(b, side, sg.idx);
        else if (th === 'palace') palace(b, side, sg.idx);
        else if (th === 'temple') temple(b, side, sg.idx);
        else if (th === 'terrace') terrace(b, side);
        else park(b, side);
        if (['river', 'mountain', 'bamboo', 'terrace', 'citywall', 'palace', 'temple', 'watertown'].indexOf(th) < 0) lamp(b, side * 6.4, -SEG * 0.3, side);
      });
      if (sg.mesh) {
        sg.mesh.geometry.dispose();
        sg.mesh.geometry = b.geometry();
      } else {
        sg.mesh = new THREE.Mesh(b.geometry(), CITY_MAT);
        sg.group.add(sg.mesh);
      }
      return;
    }
    [-1, 1].forEach(function (side) {
      var z = -1;
      while (z > -SEG + 2) {
        var w = 5 + Math.random() * 5;
        var d = 5 + Math.random() * 5;
        var h = Math.random() < 0.35 ? 18 + Math.random() * 16 : 6 + Math.random() * 9;
        building(b, side, z - w / 2, w, d, h, PALETTE[Math.floor(Math.random() * PALETTE.length)]);
        z -= w + 0.6 + Math.random() * 1.6;
      }
      lamp(b, side * 6.4, -SEG * 0.3, side);
      if (Math.random() < 0.8) tree(b, side * (7.6 + Math.random() * 0.6), -SEG * (0.6 + Math.random() * 0.3));
      if (Math.random() < 0.4) for (var i = 0; i < 3; i++) cone(b, side * 5.7, -SEG * 0.82 - i * 1.1);
    });
    if (sg.mesh) {
      sg.mesh.geometry.dispose();
      sg.mesh.geometry = b.geometry();
    } else {
      sg.mesh = new THREE.Mesh(b.geometry(), CITY_MAT);
      sg.group.add(sg.mesh);
    }
  }
  var CITY_MAT = null;

  // ---------------- 角色 ----------------
  function buildPlayer() {
    var g = models.char_rogue;
    var obj = g.scene;
    obj.traverse(function (m) {
      if (m.isMesh || m.isSkinnedMesh) {
        m.frustumCulled = false;
        var conv = function (mt) {
          var c = mt && mt.color ? mt.color.clone() : new THREE.Color(1, 1, 1);
          if (mt && mt.name === 'Shirt') c.set(0xff6a2c);
          if (mt && mt.name === 'UnderShirt') c.set(0xf4f1ea);
          if (mt && mt.name === 'Pants') c.set(0x24345e);
          return new THREE.MeshLambertMaterial({ color: c });
        };
        m.material = Array.isArray(m.material) ? m.material.map(conv) : conv(m.material);
      }
    });
    playerBody = fit(obj, { h: 1.6 });
    player = new THREE.Group();
    player.add(playerBody);
    playerShadow = blob(1.2, 1.0);
    scene.add(playerShadow);
    // 飞行背包：背后的火焰；超级跳：脚下绿色光圈
    flame = new THREE.Group();
    var pack = boxMesh(0.5, 0.6, 0.3, MAT.post);
    pack.position.set(0, 1.15, 0.25);
    var fire = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.9, 8), new THREE.MeshBasicMaterial({ color: 0xff8a2c, transparent: true, opacity: 0.9 }));
    fire.rotation.x = Math.PI;
    fire.position.set(0, 0.45, 0.3);
    flame.add(pack, fire);
    flame.userData.fire = fire;
    flame.visible = false;
    player.add(flame);
    shoeRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.62, 24), new THREE.MeshBasicMaterial({ color: 0x5dff8a, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
    shoeRing.rotation.x = -Math.PI / 2;
    shoeRing.position.y = 0.06;
    shoeRing.visible = false;
    player.add(shoeRing);
    playerBody.rotation.y = Math.PI; // 背对镜头向前跑
    scene.add(player);
    mixer = new THREE.AnimationMixer(obj);
    g.animations.forEach(function (clip) {
      var n = clip.name.split('|').pop();
      if (!actions[n]) actions[n] = mixer.clipAction(clip);
    });
    if (actions.Run) actions.Run.play();
    if (actions.Roll) {
      actions.Roll.setLoop(THREE.LoopOnce, 1);
      actions.Roll.clampWhenFinished = true;
    }
    if (actions.Death) {
      actions.Death.setLoop(THREE.LoopOnce, 1);
      actions.Death.clampWhenFinished = true;
    }
  }
  // 死亡：播一次倒地动作并停在最后一帧；镜头不再抖
  var dead = false;
  W3.die = function () {
    if (!player || dead) return;
    dead = true;
    shakeT = Math.min(shakeT, 0.2);
    if (actions.Run) actions.Run.fadeOut(0.1);
    if (actions.Roll) actions.Roll.fadeOut(0.1);
    if (actions.Death) actions.Death.reset().setEffectiveTimeScale(1.2).fadeIn(0.1).play();
  };
  function revive() {
    if (!dead) return;
    dead = false;
    wasRolling = false;
    if (actions.Death) actions.Death.stop();
    if (actions.Roll) actions.Roll.stop();
    if (actions.Run) actions.Run.reset().setEffectiveWeight(1).play();
  }
  var airborne = false;
  var wasRolling = false;
  function animPlayer(run, dt) {
    if (!player) return;
    if (dead) {
      // 倒地后只推进死亡动作，不再响应跑 / 滚 / 闪烁
      player.visible = true;
      player.rotation.z *= 0.9;
      flame.visible = false;
      shoeRing.visible = false;
      mixer.update(dt);
      return;
    }
    var px = run ? run.px * K : 0;
    var py = run ? run.py * K : 0;
    player.position.set(px, py, 0);
    playerShadow.position.x = px;
    var gy = run && run.ground ? run.ground * K : 0;
    playerShadow.position.y = gy + 0.04;
    var s = 1 / (1 + (py - gy) * 0.5);
    playerShadow.scale.set(1.2 * s, 1.0 * s, 1);
    var rolling = !!(run && run.rollT > 0);
    // 换道时身体倾斜
    var lean = run ? (LANE_X[run.lane] - run.px) * -0.35 : 0;
    player.rotation.z += (lean - player.rotation.z) * Math.min(1, dt * 10);
    var air = !!(run && run.py > 0.05);
    // 跳：身体前倾 + 收腿（缩放），落地恢复
    var tilt = air ? -0.25 : 0;
    playerBody.rotation.x += (tilt - playerBody.rotation.x) * Math.min(1, dt * 12);
    if (rolling && !wasRolling && actions.Roll) {
      actions.Roll.reset().setEffectiveTimeScale(1.5).fadeIn(0.06).play();
      if (actions.Run) actions.Run.fadeOut(0.06);
    } else if (!rolling && wasRolling && actions.Run) {
      actions.Run.reset().fadeIn(0.12).play();
      if (actions.Roll) actions.Roll.fadeOut(0.12);
    }
    wasRolling = rolling;
    airborne = air;
    if (rolling && actions.Roll && run) actions.Roll.setEffectiveTimeScale(1.5 * Math.min(1, run.slow || 1));
    if (actions.Run) actions.Run.setEffectiveTimeScale(air ? 0.4 : run ? 0.9 + run.speed * run.slow * (run.boost || 1) * 0.045 : 1);
    mixer.update(dt);
    player.visible = !(run && run.invul > 0 && run.invul < 5 && Math.floor(run.invul * 12) % 2 === 0);
    var flying = !!(run && run.jet > 0);
    flame.visible = flying;
    if (flying) flame.userData.fire.scale.set(1, 0.8 + Math.random() * 0.5, 1);
    shoeRing.visible = !!(run && run.shoe > 0);
    if (shoeRing.visible) shoeRing.rotation.z += dt * 3;
  }

  // ---------------- 逻辑对象 → 网格 ----------------
  function makeMesh(o) {
    var g;
    if (o.t === 'block') {
      g = T.carriage.clone();
      if (o.moving) {
        // 迎面列车：车头两盏大灯 + 光晕，远远就能看到
        var front = (5 * K) / 2 + 0.02;
        [-0.55, 0.55].forEach(function (dx) {
          var lamp = boxMesh(0.32, 0.22, 0.06, MAT.headlight);
          lamp.position.set(dx, 0.75, front);
          var glow = new THREE.Mesh(GEO.plane, MAT.halo);
          glow.scale.set(1.6, 1.6, 1);
          glow.position.set(dx, 0.75, front + 0.05);
          g.add(lamp, glow);
        });
        var stripe = boxMesh(1.96, 0.18, 0.04, MAT.warn);
        stripe.position.set(0, 1.25, front);
        g.add(stripe);
      }
    } else if (o.t === 'tunnel') {
      // 隧道：两侧墙 + 顶棚 + 入口门框（黄黑条纹）+ 顶灯
      g = new THREE.Group();
      var TL = o.len * K;
      var half = 4.6;
      var TH = 5.2;
      [-1, 1].forEach(function (sd) {
        var wall = boxMesh(0.6, TH, TL, MAT.tunnel);
        wall.position.set(sd * half, TH / 2, 0);
        g.add(wall);
      });
      var roofM = boxMesh(half * 2 + 0.6, 0.5, TL, MAT.tunnel);
      roofM.position.set(0, TH + 0.25, 0);
      g.add(roofM);
      var arch = boxMesh(half * 2 + 1.6, 0.9, 0.5, MAT.stripe);
      arch.position.set(0, TH - 0.1, TL / 2);
      g.add(arch);
      [-1, 1].forEach(function (sd) {
        var col = boxMesh(0.9, TH, 0.6, MAT.post);
        col.position.set(sd * (half + 0.2), TH / 2, TL / 2);
        g.add(col);
      });
      for (var li = 0; li < TL; li += 6) {
        var lp = boxMesh(1.4, 0.12, 0.4, MAT.headlight);
        lp.position.set(0, TH - 0.05, TL / 2 - 2 - li);
        g.add(lp);
      }
    } else if (o.t === 'ramp') {
      g = new THREE.Group();
      var RL = 4 * K;
      var RH = 3.0;
      var ang = Math.atan2(RH, RL);
      var slope = new THREE.Mesh(GEO.plane, MAT.rampTop);
      slope.scale.set(1.9, Math.sqrt(RL * RL + RH * RH), 1);
      slope.rotation.x = -Math.PI / 2 + ang;
      slope.position.set(0, RH / 2, -RL / 2);
      var sides = new THREE.Mesh(GEO.ramp, MAT.rampSide);
      g.add(slope, sides);
      [-1, 1].forEach(function (sd) {
        var rail = boxMesh(0.08, 0.08, Math.sqrt(RL * RL + RH * RH), MAT.post);
        rail.rotation.x = ang;
        rail.position.set(sd * 0.98, RH / 2 + 0.55, -RL / 2);
        g.add(rail);
      });
    } else if (o.t === 'hurdle') {
      // 低栏：红白条纹横板 + 两根立柱
      g = new THREE.Group();
      var plank = boxMesh(1.95, 0.32, 0.12, MAT.hurdle);
      plank.position.y = 0.62;
      var l1 = boxMesh(0.1, 0.78, 0.1, MAT.post);
      l1.position.set(-0.9, 0.39, 0);
      var l2 = l1.clone();
      l2.position.x = 0.9;
      var foot = boxMesh(1.95, 0.06, 0.5, MAT.post);
      foot.position.y = 0.03;
      g.add(plank, l1, l2, foot);
    } else if (o.t === 'bar') {
      g = new THREE.Group();
      var p1 = boxMesh(0.16, 2.25, 0.16, MAT.post);
      p1.position.set(-0.95, 1.12, 0);
      var p2 = p1.clone();
      p2.position.x = 0.95;
      var bar = boxMesh(2.1, 0.5, 0.18, MAT.stripe);
      bar.position.set(0, 1.78, 0);
      g.add(p1, p2, bar);
    } else if (o.t === 'coin') {
      g = new THREE.Mesh(GEO.coin, MAT.coin);
    } else if (o.t === 'perk') {
      g = new THREE.Group();
      var core = new THREE.Mesh(GEO.perk, MAT.perk);
      core.scale.setScalar(0.85);
      var halo = new THREE.Mesh(GEO.plane, MAT.halo);
      halo.scale.set(3.4, 3.4, 1);
      g.add(core, halo);
      g.userData.core = core;
      g.userData.halo = halo;
    } else if (o.t === 'gate') {
      g = makeGate(o);
    }
    scene.add(g);
    return g;
  }
  var GATE_BG = '#2f6fe0';
  var KIND_BG = { new: '#2f6fe0', wrong: '#d9483b', check: '#e8742a', review: '#22a066' };
  function gateBg(o) {
    return (o.q && KIND_BG[o.q.kind]) || GATE_BG;
  }
  // ===== 答题门：5 种门型（只换外观，选项牌位置和判定完全不变） =====
  // post 标准门 / paifang 牌坊（国风区）/ neon 霓虹拱门（城市区）/ lantern 灯笼门 / gold 里程碑金门（每第 10 题）
  var GMAT = null;
  function gateMats() {
    if (GMAT) return GMAT;
    GMAT = {
      red: new THREE.MeshLambertMaterial({ color: 0xc0392b }),
      roof: new THREE.MeshLambertMaterial({ color: 0x2f343c }),
      tile: new THREE.MeshLambertMaterial({ color: 0x1f6f5c }),
      gold: new THREE.MeshLambertMaterial({ color: 0xffc928, emissive: 0x8a5a00, emissiveIntensity: 0.7 }),
      lan: new THREE.MeshLambertMaterial({ color: 0xff3b2f, emissive: 0x991100, emissiveIntensity: 0.8 }),
      neon: [0xff4fd8, 0x38e8ff, 0xffe14d].map(function (c) {
        return new THREE.MeshBasicMaterial({ color: c });
      })
    };
    GEO.cone4 = new THREE.ConeGeometry(Math.SQRT2, 1, 4).rotateY(Math.PI / 4);
    GEO.ball = new THREE.IcosahedronGeometry(1, 1);
    return GMAT;
  }
  function frameBars(g, x, w, h, mat, t) {
    // 一圈细框：左右竖条 + 顶横条
    var l = boxMesh(t, h, t, mat);
    l.position.set(x - w / 2, h / 2, 0.05);
    var rr = l.clone();
    rr.position.x = x + w / 2;
    var top = boxMesh(w + t, t, t, mat);
    top.position.set(x, h, 0.05);
    g.add(l, rr, top);
    return [l, rr, top];
  }
  function makeGate(o) {
    var M = gateMats();
    var style = o.style || 'post';
    var g = new THREE.Group();
    g.userData.signs = [];
    g.userData.glow = [];
    var postMat = style === 'paifang' ? M.red : style === 'gold' ? M.gold : style === 'lantern' ? M.red : MAT.post;
    for (var i = 0; i < 3; i++) {
      var x = LANE_X[i] * K;
      var pl = boxMesh(style === 'paifang' ? 0.32 : 0.22, 3.4, style === 'paifang' ? 0.32 : 0.22, postMat);
      pl.position.set(x - 1.0, 1.7, 0);
      var pr = pl.clone();
      pr.position.x = x + 1.0;
      var tex = signTexture(o.q.opts[i], o.cut === i ? '#6d7891' : gateBg(o));
      var sm = new THREE.MeshBasicMaterial({ map: tex, transparent: true });
      var sign = new THREE.Mesh(GEO.plane, sm);
      sign.scale.set(2.2, 0.69, 1);
      sign.position.set(x, 3.75, 0.13);
      var back = boxMesh(2.3, 0.8, 0.2, style === 'gold' ? M.gold : style === 'paifang' ? M.red : MAT.post);
      back.position.set(x, 3.75, 0);
      var portal = new THREE.Mesh(GEO.plane, MAT.portal.clone());
      portal.scale.set(1.8, 3.3, 1);
      portal.position.set(x, 1.65, 0);
      if (style === 'gold') portal.material.color.setHex(0xffd84a);
      if (style === 'neon') portal.material.color.setHex([0xff7be6, 0x7ff0ff, 0xfff07a][i]);
      g.add(pl, pr, back, sign, portal);
      g.userData.signs.push({ mesh: sign, mat: sm, portal: portal, back: back, y0: 3.75 });
      if (style === 'neon') g.userData.glow = g.userData.glow.concat(frameBars(g, x, 2.15, 3.55, M.neon[i], 0.09));
      if (style === 'lantern') {
        [-1, 1].forEach(function (sd) {
          var ln = new THREE.Mesh(GEO.ball, M.lan);
          ln.scale.set(0.26, 0.34, 0.26);
          ln.position.set(x + sd * 1.0, 3.05, 0.25);
          g.add(ln);
          g.userData.glow.push(ln);
        });
      }
    }
    var span = LANE_X[2] * K * 2 + 3.2;
    if (style === 'paifang') {
      // 牌坊：额枋 + 两层庑殿顶
      var beam = boxMesh(span, 0.36, 0.5, M.red);
      beam.position.set(0, 4.35, 0);
      var eave = boxMesh(span + 1.2, 0.18, 1.3, M.roof);
      eave.position.set(0, 4.62, 0);
      var roof = new THREE.Mesh(GEO.cone4, M.tile);
      roof.scale.set((span + 1.0) / 2, 0.9, 0.7);
      roof.position.set(0, 5.15, 0);
      var ridge = boxMesh(span * 0.6, 0.16, 0.16, M.gold);
      ridge.position.set(0, 5.6, 0);
      g.add(beam, eave, roof, ridge);
    } else if (style === 'gold') {
      var crown = boxMesh(span, 0.3, 0.3, M.gold);
      crown.position.set(0, 4.35, 0);
      g.add(crown);
      for (var k = -2; k <= 2; k++) {
        var st = new THREE.Mesh(GEO.ball, M.gold);
        st.scale.setScalar(0.22);
        st.position.set(k * span / 5, 4.75, 0);
        g.add(st);
        g.userData.glow.push(st);
      }
    } else if (style === 'lantern') {
      var rope = boxMesh(span, 0.05, 0.05, MAT.post);
      rope.position.set(0, 4.3, 0);
      g.add(rope);
    } else if (style === 'neon') {
      var arch = boxMesh(span, 0.12, 0.12, M.neon[(o.wz | 0) % 3]);
      arch.position.set(0, 4.3, 0.05);
      g.add(arch);
      g.userData.glow.push(arch);
    }
    // 门前花样：门顶挂一块牌子
    var MODN = { ramp: ['飞跃门', '#1f8fe0'], jump: ['跳门', '#2f9e5b'], roll: ['滑门', '#7b4fd6'], shuffle: ['洗牌门', '#e0661f'], rush: ['极速门', '#e2334b'], chest: ['宝箱门', '#c98d1c'] };
    if (MODN[o.mod]) {
      var mt = new THREE.MeshBasicMaterial({ map: signTexture(MODN[o.mod][0], MODN[o.mod][1]), transparent: true });
      var mb = new THREE.Mesh(GEO.plane, mt);
      mb.scale.set(3.0, 0.94, 1);
      mb.position.set(0, style === 'paifang' ? 6.3 : 5.0, 0.2);
      g.add(mb);
      g.userData.modSign = { mesh: mb, mat: mt };
    }
    addFans(g, o);
    g.userData.style = style;
    g.userData.state = 'open';
    g.userData.anim = 0;
    return g;
  }
  // 门的动画：灯笼摇、霓虹闪；过门后对的牌子飞起转圈，错的牌子掉下去
  // ===== 围观小动物：门两侧站着，平时蹦跶，答对时欢呼跳高，答错时摇头 =====
  var AMAT = {};
  function am(hex) {
    return AMAT[hex] || (AMAT[hex] = new THREE.MeshLambertMaterial({ color: hex }));
  }
  var SPECIES = {
    cat: { body: 0xf2a65a, head: 0xf2a65a, ear: 'tri', earC: 0xf2a65a, nose: 0xff7aa2 },
    dog: { body: 0xc89b6d, head: 0xc89b6d, ear: 'flop', earC: 0x7a5236, nose: 0x2b2b2b },
    panda: { body: 0xf5f5f5, head: 0xf5f5f5, ear: 'round', earC: 0x222222, nose: 0x222222, patch: 0x222222 },
    rabbit: { body: 0xf7f0e8, head: 0xf7f0e8, ear: 'long', earC: 0xffc4d6, nose: 0xff7aa2 },
    duck: { body: 0xffe14d, head: 0xffe14d, ear: 'none', earC: 0, nose: 0xff9a2e, beak: true }
  };
  function animal(kind) {
    var sp = SPECIES[kind];
    var a = new THREE.Group();
    var body = boxMesh(0.62, 0.62, 0.5, am(sp.body));
    body.position.y = 0.36;
    var head = boxMesh(0.56, 0.5, 0.5, am(sp.head));
    head.position.set(0, 0.92, 0.04);
    a.add(body, head);
    [-1, 1].forEach(function (sd) {
      var eye = boxMesh(0.08, 0.1, 0.04, am(0x1d1d1d));
      eye.position.set(sd * 0.13, 0.98, 0.3);
      a.add(eye);
      if (sp.patch) {
        var pt = boxMesh(0.16, 0.16, 0.03, am(sp.patch));
        pt.position.set(sd * 0.13, 0.98, 0.285);
        a.add(pt);
      }
      var ear;
      if (sp.ear === 'tri') {
        ear = new THREE.Mesh(GEO.cone4, am(sp.earC));
        ear.scale.set(0.1, 0.22, 0.08);
        ear.position.set(sd * 0.18, 1.27, 0.04);
      } else if (sp.ear === 'long') {
        ear = boxMesh(0.1, 0.42, 0.06, am(sp.earC));
        ear.position.set(sd * 0.13, 1.36, 0.02);
      } else if (sp.ear === 'flop') {
        ear = boxMesh(0.12, 0.3, 0.1, am(sp.earC));
        ear.position.set(sd * 0.32, 0.92, 0.02);
      } else if (sp.ear === 'round') {
        ear = new THREE.Mesh(GEO.ball, am(sp.earC));
        ear.scale.setScalar(0.11);
        ear.position.set(sd * 0.22, 1.2, 0.02);
      }
      if (ear) a.add(ear);
      // 举起的小手（欢呼时挥）
      var arm = boxMesh(0.12, 0.34, 0.12, am(sp.body));
      arm.position.set(sd * 0.38, 0.6, 0.05);
      arm.rotation.z = sd * 0.5;
      a.add(arm);
    });
    var nose = boxMesh(sp.beak ? 0.22 : 0.09, sp.beak ? 0.1 : 0.07, sp.beak ? 0.18 : 0.05, am(sp.nose));
    nose.position.set(0, 0.86, sp.beak ? 0.34 : 0.29);
    a.add(nose);
    return a;
  }
  function addFans(g, o) {
    var kinds = Object.keys(SPECIES);
    var side = LANE_X[2] * K + 2.4;
    var n = 2 + ((o.wz | 0) % 3);
    g.userData.fans = [];
    for (var i = 0; i < n * 2; i++) {
      var sd = i % 2 ? 1 : -1;
      var a = animal(kinds[(i + (o.wz | 0)) % kinds.length]);
      a.position.set(sd * (side + (i >> 1) * 0.9 + Math.random() * 0.4), 0.25, 1.5 + (i >> 1) * 1.6);
      a.rotation.y = -sd * 0.45;
      a.scale.setScalar(1.15);
      g.add(a);
      g.userData.fans.push({ m: a, ph: Math.random() * 6, ry: a.rotation.y });
    }
  }
  function animGate(g, o, dt) {
    var t = performance.now() * 0.001;
    if (g.userData.fans) {
      var win = o.done && o.result === o.q.correct;
      var lose = o.done && !win;
      g.userData.fans.forEach(function (f) {
        var hop = win ? Math.abs(Math.sin(t * 9 + f.ph)) * 1.1 : Math.abs(Math.sin(t * 5 + f.ph)) * 0.22;
        f.m.position.y = 0.25 + hop;
        f.m.rotation.y = lose ? f.ry + Math.sin(t * 14 + f.ph) * 0.5 : win ? f.ry + t * 6 : f.ry;
      });
    }
    if (g.userData.style === 'neon') g.userData.glow.forEach(function (m, i) {
      m.visible = Math.sin(t * 6 + i) > -0.6;
    });
    if (g.userData.style === 'lantern') g.userData.glow.forEach(function (m, i) {
      m.rotation.z = Math.sin(t * 2.2 + i) * 0.25;
    });
    if (g.userData.modSign) g.userData.modSign.mesh.position.y += Math.sin(t * 3) * 0.004;
    if (g.userData.style === 'gold') g.userData.glow.forEach(function (m, i) {
      m.position.y = 4.75 + Math.sin(t * 4 + i) * 0.12;
    });
    if (!o.done || g.userData.anim > 1.6) return;
    g.userData.anim += dt;
    var a = g.userData.anim;
    g.userData.signs.forEach(function (s, i) {
      if (i === o.q.correct) {
        s.mesh.position.y = s.y0 + a * 3;
        s.mesh.rotation.y = a * 9;
        s.mesh.scale.set(2.2 * (1 + a * 0.5), 0.69 * (1 + a * 0.5), 1);
        s.mat.opacity = Math.max(0, 1 - a * 0.7);
      } else if (i === o.result) {
        s.mesh.position.y = Math.max(0.4, s.y0 - a * a * 5);
        s.mesh.rotation.z = Math.min(1.2, a * 2) * (i < 1 ? -1 : 1);
      }
    });
  }
  function updateGate(g, o) {
    var st = (o.done ? 'done' : o.cut !== undefined ? 'cut' + o.cut : 'open') + (o.shuf || 0);
    if (g.userData.state === st) return;
    g.userData.state = st;
    g.userData.signs.forEach(function (s, i) {
      var bg = gateBg(o);
      if (o.done) bg = i === o.q.correct ? '#22b86a' : i === o.result ? '#e2454b' : '#6d7891';
      else if (o.cut === i) bg = '#6d7891';
      s.mat.map.dispose();
      s.mat.map = signTexture(o.q.opts[i], bg);
      s.mat.needsUpdate = true;
      if (o.done) s.portal.material.opacity = i === o.q.correct ? 0.4 : 0.05;
    });
  }
  function disposeMesh(o, g) {
    scene.remove(g);
    if (o.t === 'gate' && g.userData.modSign) {
      g.userData.modSign.mat.map.dispose();
      g.userData.modSign.mat.dispose();
    }
    if (o.t === 'gate') {
      g.userData.signs.forEach(function (s) {
        s.mat.map.dispose();
        s.mat.dispose();
        s.portal.material.dispose();
      });
    }
  }

  // ---------------- 初始化 ----------------
  W3.init = function (canvas, onReady) {
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: (window.devicePixelRatio || 1) < 2, powerPreference: 'high-performance' });
    } catch (e) {
      W3.failed = true;
      onReady(false);
      return;
    }
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.shadowMap.enabled = false;
    scene = new THREE.Scene();
    scene.background = skyTexture();
    scene.fog = new THREE.Fog(0xcfe2f5, 55, 180);
    camera = new THREE.PerspectiveCamera(62, 1, 0.3, 190);
    hemi = new THREE.HemisphereLight(0xcfe6ff, 0x8a7a6a, 0.85);
    scene.add(hemi);
    sun = new THREE.DirectionalLight(0xfff0d8, 1.35);
    scene.add(sun);
    scene.add(sun.target);
    shared();
    baseGeos();
    CITY_MAT = new THREE.MeshLambertMaterial({ vertexColors: true });

    // 地面：草地、马路、人行道、路基
    var grass = new THREE.Mesh(new THREE.PlaneGeometry(400, 600), MAT.grass);
    grass.rotation.x = -Math.PI / 2;
    grass.position.set(0, -0.02, -200);
    scene.add(grass);
    var road = new THREE.Mesh(new THREE.PlaneGeometry(40, 600), MAT.asphalt);
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, -0.01, -200);
    road.receiveShadow = true;
    scene.add(road);
    [-1, 1].forEach(function (s) {
      var w = boxMesh(3.2, 0.25, 600, MAT.walk);
      w.position.set(s * 6.6, 0.12, -200);
      w.receiveShadow = true;
      scene.add(w);
    });
    trackTex = trackTexture();
    var trackW = 3 * 1.7 * K + 1.4;
    var bed = new THREE.Mesh(new THREE.PlaneGeometry(trackW, 300), new THREE.MeshLambertMaterial({ map: trackTex }));
    trackTex.repeat.set(1, 300 / 6);
    bed.rotation.x = -Math.PI / 2;
    bed.position.set(0, 0.005, -140);
    bed.receiveShadow = true;
    scene.add(bed);

    var names = ['char_rogue', 'train_carriage'];
    var loader = new THREE.GLTFLoader();
    var left = names.length;
    var bad = false;
    names.forEach(function (n) {
      var b64 = window.GLB && window.GLB[n];
      if (!b64) {
        bad = true;
        if (--left === 0) finish();
        return;
      }
      try {
        loader.parse(b64ToBuf(b64), '', function (gltf) {
          models[n] = gltf;
          window.GLB[n] = null; // 释放 base64 字符串
          if (--left === 0) finish();
        }, function () {
          bad = true;
          if (--left === 0) finish();
        });
      } catch (e) {
        bad = true;
        if (--left === 0) finish();
      }
    });
    function finish() {
      if (bad) {
        W3.failed = true;
        onReady(false);
        return;
      }
      buildTemplates();
      buildPlayer();
      for (var i = 0; i < NSEG; i++) {
        var sg = { idx: i, group: new THREE.Group() };
        fillSeg(sg);
        scene.add(sg.group);
        segs.push(sg);
      }
      W3.resize();
      W3.ready = true;
      onReady(true);
    }
  };
  W3.resize = function () {
    if (!renderer) return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, PR_STEPS[prIdx]));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  W3.info = function () {
    return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geos: renderer.info.memory.geometries, tex: renderer.info.memory.textures, pr: renderer.getPixelRatio(), fps: W3.fps };
  };
  var parts = [];
  // 过门特效：coins 金币喷泉（默认）/ fire 彩色烟花 / ring 光环冲击波 / gold 金色大烟花（连对、里程碑）/ bad 碎片（答错）
  var PMAT = null;
  function pmat() {
    if (!PMAT) PMAT = [0xff4fd8, 0x38e8ff, 0xffe14d, 0x5dff8a, 0xff7a3d, 0xff3b3b].map(function (c) {
      return new THREE.MeshBasicMaterial({ color: c });
    });
    return PMAT;
  }
  function spawn(mat, x, y, z, vx, vy, vz, life, sc, grav) {
    var m = new THREE.Mesh(GEO.box, mat);
    m.scale.setScalar(sc);
    m.position.set(x, y, z);
    scene.add(m);
    parts.push({ m: m, vx: vx, vy: vy, vz: vz, life: life, g: grav === undefined ? 14 : grav });
  }
  var rings = [];
  W3.burst = function (kind) {
    if (!player) return;
    var px = player.position.x;
    var py = player.position.y;
    var P = pmat();
    kind = kind || 'coins';
    if (kind === 'coins') {
      for (var i = 0; i < 26; i++) spawn(i % 3 ? MAT.coin : MAT.headlight, px, py + 1.2, -1.5, (Math.random() - 0.5) * 7, 4 + Math.random() * 6, (Math.random() - 0.5) * 4 - 2, 0.9, 0.16 + Math.random() * 0.14);
    } else if (kind === 'fire' || kind === 'gold') {
      var shells = kind === 'gold' ? 4 : 3;
      for (var s2 = 0; s2 < shells; s2++) {
        var cx = px + (s2 - (shells - 1) / 2) * 2.6;
        var cy = py + 5.5 + Math.random() * 1.5;
        var mat = kind === 'gold' ? (s2 % 2 ? MAT.coin : P[2]) : P[(Math.random() * 5) | 0];
        for (var j = 0; j < 22; j++) {
          var th = (j / 22) * Math.PI * 2;
          var sp = 4 + Math.random() * 1.5;
          spawn(mat, cx, cy, -6, Math.cos(th) * sp, Math.sin(th) * sp, (Math.random() - 0.5) * 2, 1.1, 0.13, 4);
        }
      }
    } else if (kind === 'ring') {
      var rm = new THREE.Mesh(new THREE.TorusGeometry(1, 0.08, 6, 32), new THREE.MeshBasicMaterial({ color: 0x7ff0ff, transparent: true }));
      rm.position.set(px, py + 1.4, -1.2);
      scene.add(rm);
      rings.push({ m: rm, life: 0.6 });
      for (var k2 = 0; k2 < 14; k2++) spawn(P[1], px, py + 1.4, -1.2, (Math.random() - 0.5) * 9, (Math.random() - 0.3) * 6, -3, 0.6, 0.1, 2);
    } else if (kind === 'bad') {
      for (var b2 = 0; b2 < 16; b2++) spawn(P[5], px + (Math.random() - 0.5) * 2, py + 3.5, -2.5, (Math.random() - 0.5) * 5, Math.random() * 3, -1 - Math.random() * 2, 0.8, 0.12 + Math.random() * 0.1);
    }
  };
  function updateParts(dt) {
    for (var ri = rings.length - 1; ri >= 0; ri--) {
      var rg = rings[ri];
      rg.life -= dt;
      var sc = 1 + (0.6 - rg.life) * 9;
      rg.m.scale.set(sc, sc, 1);
      rg.m.material.opacity = Math.max(0, rg.life / 0.6);
      if (rg.life <= 0) {
        scene.remove(rg.m);
        rg.m.geometry.dispose();
        rg.m.material.dispose();
        rings.splice(ri, 1);
      }
    }
    for (var i = parts.length - 1; i >= 0; i--) {
      var p = parts[i];
      p.life -= dt;
      p.vy -= (p.g === undefined ? 14 : p.g) * dt;
      p.m.position.x += p.vx * dt;
      p.m.position.y += p.vy * dt;
      p.m.position.z += p.vz * dt;
      p.m.rotation.x += dt * 8;
      p.m.rotation.y += dt * 6;
      if (p.life <= 0) {
        scene.remove(p.m);
        parts.splice(i, 1);
      }
    }
  }
  // 截一张当前游戏画面（必须在 render 之后同一帧调用）
  // 分享用的「游戏照片」：单独一台相机拉远拉高，人物在下方、答题门在上方，一定同框
  var photoCam = null;
  var photoRT = null;
  W3.photoCfg = { fov: 42, cy: 5.0, cz: 10, ly: 1.2, lz: 0.15 }; // 人物在画面中下（y≈-0.2），门牌在上方（y≈+0.67）
  W3.photo = function (run, gateWz) {
    if (!player || !run) return '';
    try {
      var PW = 720;
      var PH = 507;
      if (!photoRT) {
        photoRT = new THREE.WebGLRenderTarget(PW, PH);
        photoRT.texture.encoding = THREE.sRGBEncoding;
        photoCam = new THREE.PerspectiveCamera(52, PW / PH, 0.3, 190);
      }
      var gz = (gateWz - run.travel) * K;
      var pc = W3.photoCfg;
      if (photoCam.fov !== pc.fov) {
        photoCam.fov = pc.fov;
        photoCam.updateProjectionMatrix();
      }
      photoCam.position.set(run.px * K * 0.5, pc.cy + run.py * K * 0.5, pc.cz);
      photoCam.lookAt(run.px * K * 0.2, pc.ly, -gz * pc.lz);
      if (W3.debugFrame) {
        // 调试：人物和门牌在照片里的位置（-1~1 为画面内）
        photoCam.updateMatrixWorld();
        var v1 = player.position.clone().setY(player.position.y + 1).project(photoCam);
        var v2 = new THREE.Vector3(0, 3.75, -gz).project(photoCam);
        var v3 = new THREE.Vector3(LANE_X[2] * K + 1.1, 3.75, -gz).project(photoCam);
        W3.lastFrame = { runner: [v1.x, v1.y], gateSign: [v2.x, v2.y], gateEdge: [v3.x, v3.y] };
      }
      renderer.setRenderTarget(photoRT);
      renderer.render(scene, photoCam);
      var buf = new Uint8Array(PW * PH * 4);
      renderer.readRenderTargetPixels(photoRT, 0, 0, PW, PH, buf);
      renderer.setRenderTarget(null);
      var c = document.createElement('canvas');
      c.width = PW;
      c.height = PH;
      var cx = c.getContext('2d');
      var img = cx.createImageData(PW, PH);
      for (var y = 0; y < PH; y++) img.data.set(buf.subarray((PH - 1 - y) * PW * 4, (PH - y) * PW * 4), y * PW * 4);
      cx.putImageData(img, 0, 0);
      return c.toDataURL('image/jpeg', 0.86);
    } catch (e) {
      renderer.setRenderTarget(null);
      return '';
    }
  };
  W3.snap = function () {
    try {
      return renderer.domElement.toDataURL('image/jpeg', 0.82);
    } catch (e) {
      return '';
    }
  };
  W3.shake = function () {
    shakeT = 0.35;
  };
  W3.clear = function () {
    meshes.forEach(function (g, o) {
      disposeMesh(o, g);
    });
    meshes.clear();
    // 新的一局 / 回首页：距离从 0 开始，城市段也要回到起点
    homeTravel = 0;
    revive();
    shuffleZones();
    skyPhase = -1;
    updateSky(0);
    segs.forEach(function (sg, i) {
      sg.idx = i;
      fillSeg(sg);
    });
  };

  // ---------------- 每帧 ----------------
  W3.render = function (run, objs, dt) {
    if (!W3.ready) return;
    // 自动降分辨率：每 2 秒看一次平均帧率，低于 48 就降一档
    if (dt > 0) {
      fpsAcc.t += dt;
      fpsAcc.n++;
      if (fpsAcc.t > 2) {
        W3.fps = fpsAcc.n / fpsAcc.t;
        if (W3.fps < 48 && prIdx < PR_STEPS.length - 1) {
          prIdx++;
          W3.resize();
        }
        fpsAcc.t = 0;
        fpsAcc.n = 0;
      }
    }
    var travel;
    if (run) travel = run.travel;
    else {
      homeTravel += dt * 9;
      travel = homeTravel;
    }
    var tz = travel * K;
    curZoneK = Math.floor(Math.floor(tz / SEG) / ZONE);
    trackTex.offset.y = (tz / 6) % 1;
    if (run) updateSky(travel);

    // 城市段循环
    segs.forEach(function (sg) {
      var z0 = sg.idx * SEG - tz;
      if (z0 < -SEG - 8) {
        sg.idx += NSEG;
        fillSeg(sg);
        z0 = sg.idx * SEG - tz;
      }
      sg.group.position.z = -z0;
    });

    // 逻辑对象
    stamp++;
    if (run) {
      for (var i = 0; i < objs.length; i++) {
        var o = objs[i];
        var z = o.wz - run.travel;
        if (z > 150) continue;
        var g = meshes.get(o);
        if (!g) {
          g = makeMesh(o);
          meshes.set(o, g);
        }
        g.userData.stamp = stamp;
        var x = o.t === 'gate' ? 0 : LANE_X[o.lane] * K;
        if (o.t === 'block' || o.t === 'tunnel') g.position.set(o.t === 'tunnel' ? 0 : x, 0, -(z + o.len / 2) * K);
        else g.position.set(x, 0, -z * K);
        if (o.t === 'coin') {
          g.position.y = o.y * K;
          g.rotation.y = performance.now() * 0.004 + o.wz;
          g.visible = !o.got;
        } else if (o.t === 'perk') {
          var tt = performance.now() * 0.001;
          g.position.y = (o.y + Math.sin(tt * 3 + o.wz) * 0.15) * K;
          g.userData.core.rotation.set(tt * 1.3, tt * 2, 0);
          g.userData.halo.lookAt(camera.position);
          g.visible = !o.got;
        } else if (o.t === 'gate') {
          updateGate(g, o);
          animGate(g, o, dt);
        }
      }
    }
    meshes.forEach(function (g, o) {
      if (g.userData.stamp !== stamp) {
        disposeMesh(o, g);
        meshes.delete(o);
      }
    });

    // 在隧道里：环境光变暗
    var inTunnel = false;
    if (run) {
      for (var ti = 0; ti < objs.length; ti++) {
        var to = objs[ti];
        if (to.t === 'tunnel' && run.travel > to.wz + 1 && run.travel < to.wz + to.len - 1) inTunnel = true;
      }
    }
    var tgtH = inTunnel ? 0.35 : baseH;
    var tgtS = inTunnel ? 0.3 : baseS;
    hemi.intensity += (tgtH - hemi.intensity) * Math.min(1, dt * 5);
    sun.intensity += (tgtS - sun.intensity) * Math.min(1, dt * 5);
    animPlayer(run, dt);
    updateParts(dt);

    // 镜头：跟随、速度越快视角越广、碰撞震动
    var px = run ? run.px * K : 0;
    var spd = run ? run.speed * run.slow * (run.boost || 1) : 10;
    var camX = px * 0.62;
    camera.position.x += (camX - camera.position.x) * Math.min(1, dt * 8);
    camera.position.y += (4.4 + (run ? run.py * K * 0.75 : 0) - camera.position.y) * Math.min(1, dt * 6);
    camera.position.z = 7.6;
    if (dt <= 0) shakeT = 0; // 暂停 / 结算时时间不走，抖动也要停，否则镜头会一直抖
    if (shakeT > 0) {
      shakeT -= dt;
      camera.position.x += (Math.random() - 0.5) * 0.35;
      camera.position.y += (Math.random() - 0.5) * 0.25;
    }
    camLookY += ((run ? run.py * K * 0.85 : 0) - camLookY) * Math.min(1, dt * 6);
    camera.lookAt(camera.position.x * 0.6, 0.6 + camLookY, -10);
    var fov = 60 + Math.max(0, spd - 10) * 0.7;
    if (Math.abs(camera.fov - fov) > 0.05) {
      camera.fov += (fov - camera.fov) * Math.min(1, dt * 3);
      camera.updateProjectionMatrix();
    }
    sun.position.set(-8, 20, 6);
    renderer.render(scene, camera);
  };

  window.W3 = W3;
})();
