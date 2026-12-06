/* graphics.js - visual effects for Open Road City: Jaipur
 * Loaded after the main script. The game works without it; with it you get:
 *   tyre smoke + dust, skid marks, nitro flames, speed vignette, sun glare, colour grading.
 * Press J to switch all effects on / off. Everything is pooled (fixed memory, no per-frame allocation).
 */
(function () {
  'use strict';
  var G = null, T = null;
  var on = true;
  var MAX_P = 260, MAX_SK = 360;
  var P = null, SK = null, flames = [], vig = null, glare = null, gradeOn = false;
  var tmp, tmp2, camDir, sunV;
  var lastMark = new Map();   // wheel -> last skid position

  function css(el, s) { el.style.cssText = s; return el; }

  /* ---------- particles (smoke / dust / nitro sparks) in ONE Points object ---------- */
  function makeParticles() {
    var pos = new Float32Array(MAX_P * 3), col = new Float32Array(MAX_P * 3), siz = new Float32Array(MAX_P), alp = new Float32Array(MAX_P);
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage));
    g.setAttribute('color', new T.BufferAttribute(col, 3).setUsage(T.DynamicDrawUsage));
    g.setAttribute('size', new T.BufferAttribute(siz, 1).setUsage(T.DynamicDrawUsage));
    g.setAttribute('alpha', new T.BufferAttribute(alp, 1).setUsage(T.DynamicDrawUsage));
    var m = new T.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 600 } },
      vertexShader: 'attribute float size;attribute float alpha;attribute vec3 color;varying float vA;varying vec3 vC;uniform float scale;' +
        'void main(){vA=alpha;vC=color;vec4 mv=modelViewMatrix*vec4(position,1.);gl_PointSize=clamp(size*scale/max(-mv.z,.5),1.,160.);gl_Position=projectionMatrix*mv;}',
      fragmentShader: 'varying float vA;varying vec3 vC;void main(){vec2 d=gl_PointCoord-.5;float r=length(d)*2.;if(r>1.)discard;' +
        'float a=vA*(1.-r*r);gl_FragColor=vec4(vC,a);}'
    });
    var pts = new T.Points(g, m);
    pts.frustumCulled = false; pts.renderOrder = 5;
    G.scene.add(pts);
    var life = new Float32Array(MAX_P), age = new Float32Array(MAX_P), vel = new Float32Array(MAX_P * 3), grow = new Float32Array(MAX_P), base = new Float32Array(MAX_P), a0 = new Float32Array(MAX_P), rise = new Float32Array(MAX_P);
    for (var i = 0; i < MAX_P; i++) { life[i] = 0; age[i] = 1; }
    return { pts: pts, m: m, g: g, pos: pos, col: col, siz: siz, alp: alp, life: life, age: age, vel: vel, grow: grow, base: base, a0: a0, rise: rise, head: 0 };
  }
  function emit(x, y, z, vx, vy, vz, r, gg, b, size, life, grow, alpha, rise) {
    var p = P, i = p.head; p.head = (i + 1) % MAX_P;
    p.pos[i * 3] = x; p.pos[i * 3 + 1] = y; p.pos[i * 3 + 2] = z;
    p.vel[i * 3] = vx; p.vel[i * 3 + 1] = vy; p.vel[i * 3 + 2] = vz;
    p.col[i * 3] = r; p.col[i * 3 + 1] = gg; p.col[i * 3 + 2] = b;
    p.base[i] = size; p.grow[i] = grow; p.life[i] = life; p.age[i] = 0; p.a0[i] = alpha; p.rise[i] = rise;
  }
  function stepParticles(dt) {
    var p = P;
    for (var i = 0; i < MAX_P; i++) {
      if (p.age[i] >= p.life[i]) { p.alp[i] = 0; p.siz[i] = 0; continue; }
      p.age[i] += dt;
      var k = p.age[i] / p.life[i];
      if (k >= 1) { p.alp[i] = 0; p.siz[i] = 0; continue; }
      var d = Math.exp(-dt * 1.6);
      p.vel[i * 3] *= d; p.vel[i * 3 + 2] *= d; p.vel[i * 3 + 1] += p.rise[i] * dt;
      p.pos[i * 3] += p.vel[i * 3] * dt; p.pos[i * 3 + 1] += p.vel[i * 3 + 1] * dt; p.pos[i * 3 + 2] += p.vel[i * 3 + 2] * dt;
      p.siz[i] = p.base[i] + p.grow[i] * k;
      p.alp[i] = p.a0[i] * (k < .12 ? k / .12 : 1 - (k - .12) / .88);
    }
    p.g.attributes.position.needsUpdate = p.g.attributes.size.needsUpdate = p.g.attributes.alpha.needsUpdate = p.g.attributes.color.needsUpdate = true;
  }

  /* ---------- skid marks: one ring-buffer mesh ---------- */
  function makeSkids() {
    var pos = new Float32Array(MAX_SK * 12), idx = new Uint16Array(MAX_SK * 6);
    for (var i = 0; i < MAX_SK; i++) { var o = i * 4; idx.set([o, o + 1, o + 2, o, o + 2, o + 3], i * 6); }
    var g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage));
    g.setIndex(new T.BufferAttribute(idx, 1));
    var m = new T.MeshBasicMaterial({ color: 0x050505, transparent: true, opacity: .5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, side: T.DoubleSide, fog: true });
    var mesh = new T.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = 2;
    G.scene.add(mesh);
    return { mesh: mesh, pos: pos, g: g, head: 0 };
  }
  function addSkid(x0, z0, x1, z1, w) {
    var dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz);
    if (L < .05 || L > 4) return;
    var nx = -dz / L * w, nz = dx / L * w, y0 = G.groundH(x0, z0) + .07, y1 = G.groundH(x1, z1) + .07;
    var i = SK.head; SK.head = (i + 1) % MAX_SK; var a = SK.pos, o = i * 12;
    a[o] = x0 + nx; a[o + 1] = y0; a[o + 2] = z0 + nz;
    a[o + 3] = x0 - nx; a[o + 4] = y0; a[o + 5] = z0 - nz;
    a[o + 6] = x1 - nx; a[o + 7] = y1; a[o + 8] = z1 - nz;
    a[o + 9] = x1 + nx; a[o + 10] = y1; a[o + 11] = z1 + nz;
    SK.dirty = true;
  }

  /* ---------- per-vehicle effects ---------- */
  function rearWheels(v) {
    var w = v.wheels, out = [];
    if (v.spec.kind === 'bike') return w.length ? [w[0]] : out;
    for (var i = 0; i < w.length; i++) if (!w[i].front) out.push(w[i]);
    return out;
  }
  var smokeAcc = 0;
  function vehicleFx(v, dt) {
    var skid = v.skid || 0, spd = Math.hypot(v.vx, v.vz);
    var rw = rearWheels(v), road = G.maskAt(v.x, v.z) === 1;
    smokeAcc += dt;
    for (var i = 0; i < rw.length; i++) {
      var q = rw[i]; q.pivot.getWorldPosition(tmp);
      var gy = G.groundH(tmp.x, tmp.z);
      if (!v.air && skid > .28) {
        var last = lastMark.get(q);
        if (last) addSkid(last[0], last[1], tmp.x, tmp.z, v.spec.kind === 'bike' ? .08 : .13);
        else lastMark.set(q, [0, 0]), last = lastMark.get(q);
        last[0] = tmp.x; last[1] = tmp.z;
        if (smokeAcc > .028) {
          var s = 1.3 + skid * 1.7;
          if (road) emit(tmp.x, gy + .15, tmp.z, (Math.random() - .5) * 1.2 - v.vx * .06, .5 + Math.random() * .5, (Math.random() - .5) * 1.2 - v.vz * .06, .9, .9, .92, s, 3.2, 1.0 + skid, .34 * skid + .08, .5);
          else emit(tmp.x, gy + .2, tmp.z, (Math.random() - .5) * 2, .8, (Math.random() - .5) * 2, .62, .52, .38, s * .9, 2.4, .9, .42, .7);
        }
      } else if (lastMark.has(q)) lastMark.delete(q);
      // dust kicked up off-road at speed
      if (!v.air && !road && spd > 7 && smokeAcc > .028 && Math.random() < .6)
        emit(tmp.x, gy + .1, tmp.z, (Math.random() - .5), .9, (Math.random() - .5), .6, .5, .37, .9, 1.8, 1.2, .26, .5);
    }
    // nitro flames from the rear while Shift is held
    var boost = v.driven && (G.K.ShiftLeft || G.K.ShiftRight) && spd > 4 && v.spec.kind !== 'bike' ? 1 : 0;
    for (var f = 0; f < flames.length; f++) {
      var fl = flames[f]; fl.visible = !!boost && f < 2;
      if (fl.visible) {
        var sd = f ? 1 : -1; var L = v.spec.L / 2;
        fl.position.set(sd * v.spec.W * .26, .32, -L - .1);
        var pulse = .75 + Math.random() * .6; fl.scale.set(.5 * pulse, .5 * pulse, 1);
        if (!fl.parent || fl.parent !== v.group) v.group.add(fl);
      }
    }
    if (boost && smokeAcc > .028) { v.group.getWorldPosition(tmp2); emit(tmp2.x - Math.sin(v.heading) * v.spec.L / 2, tmp2.y + .35, tmp2.z - Math.cos(v.heading) * v.spec.L / 2, -v.vx * .2, .2, -v.vz * .2, .4, .65, 1, .5, .5, .9, .55, 0); }
    if (smokeAcc > .028) smokeAcc = 0;
  }

  /* ---------- screen-space effects (cheap DOM overlays, no extra render targets) ---------- */
  function makeOverlays() {
    vig = css(document.createElement('div'), 'position:fixed;inset:0;pointer-events:none;z-index:1;opacity:0;transition:none;' +
      'background:radial-gradient(ellipse at 50% 50%,rgba(0,0,0,0) 52%,rgba(0,0,0,.55) 100%)');
    glare = css(document.createElement('div'), 'position:fixed;left:0;top:0;width:520px;height:520px;margin:-260px 0 0 -260px;pointer-events:none;z-index:1;opacity:0;mix-blend-mode:screen;' +
      'background:radial-gradient(circle,rgba(255,236,190,.85) 0,rgba(255,214,150,.28) 22%,rgba(255,200,120,0) 62%)');
    document.body.appendChild(vig); document.body.appendChild(glare);
  }
  function setGrade(v) {
    gradeOn = v;
    G.canvas.style.filter = v ? 'contrast(1.07) saturate(1.14) brightness(1.02)' : '';
  }

  function nitroSprite() {
    var c = document.createElement('canvas'); c.width = c.height = 64;
    var g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.25, 'rgba(120,190,255,.95)'); r.addColorStop(.6, 'rgba(40,110,255,.4)'); r.addColorStop(1, 'rgba(20,60,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    var t = new T.CanvasTexture(c);
    var s = new T.Sprite(new T.SpriteMaterial({ map: t, blending: T.AdditiveBlending, transparent: true, depthWrite: false, fog: false }));
    s.visible = false; return s;
  }

  /* ---------- lifecycle ---------- */
  function applyOn() {
    if (P) P.pts.visible = on; if (SK) SK.mesh.visible = on;
    if (vig) vig.style.display = on ? '' : 'none';
    if (glare) glare.style.display = on ? '' : 'none';
    setGrade(on && G.quality >= 1);
  }

  var Graphics = {
    init: function (api) {
      G = api; T = api.THREE;
      tmp = new T.Vector3(); tmp2 = new T.Vector3(); camDir = new T.Vector3(); sunV = new T.Vector3();
      P = makeParticles(); SK = makeSkids(); makeOverlays();
      flames = [nitroSprite(), nitroSprite()];
      applyOn();
      addEventListener('keydown', function (e) {
        if (e.code === 'KeyJ' && !e.repeat && G.started) { on = !on; applyOn(); G.say(on ? 'Effects on' : 'Effects off'); }
      });
    },
    update: function (dt) {
      if (!G || !on) return;
      var cam = G.camera, v = G.mode === 'drive' ? G.player.veh : null;
      // size scale follows the screen height so particles look the same at any resolution
      P.m.uniforms.scale.value = G.renderer.domElement.height * .55 / Math.tan(cam.fov * Math.PI / 360) / 2.2;
      if (v) vehicleFx(v, dt); else for (var f = 0; f < flames.length; f++) flames[f].visible = false;
      // other cars that slide (crashes, traffic knocked off route) smoke too, but only close to the player
      var list = G.vehicles;
      for (var i = 0; i < list.length; i++) {
        var o = list[i]; if (o === v || o.driven) continue;
        if ((o.skid || 0) > .5 && Math.abs(o.x - cam.position.x) < 60 && Math.abs(o.z - cam.position.z) < 60) vehicleFx(o, dt);
      }
      stepParticles(dt);
      if (SK.dirty) { SK.g.attributes.position.needsUpdate = true; SK.dirty = false; }
      // speed vignette (stronger with speed and nitro)
      var sp = v ? Math.hypot(v.vx, v.vz) : 0, nit = v && (G.K.ShiftLeft || G.K.ShiftRight) && sp > 4;
      var vo = Math.min(1, Math.max(0, (sp - 14) / 50)) * .8 + (nit ? .25 : 0);
      vig.style.opacity = vo.toFixed(3);
      // sun glare: only when the sun is in front of the camera and it is day
      cam.getWorldDirection(camDir);
      sunV.copy(G.sun.position).sub(G.sun.target.position).normalize();
      var d = camDir.dot(sunV), day = G.dayF;
      if (d > .72 && day > .5) {
        tmp.copy(cam.position).addScaledVector(sunV, 500).project(cam);
        glare.style.transform = 'translate(' + ((tmp.x * .5 + .5) * innerWidth).toFixed(1) + 'px,' + ((-tmp.y * .5 + .5) * innerHeight).toFixed(1) + 'px)';
        glare.style.opacity = (Math.pow((d - .72) / .28, 1.5) * (day - .5) * 2 * .55).toFixed(3);
      } else glare.style.opacity = 0;
      if (gradeOn !== (G.quality >= 1)) setGrade(G.quality >= 1);
    }
  };
  window.Graphics = Graphics;
})();
