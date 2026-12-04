/* Fumaça em fluido WebGL que reage ao mouse no hero e no Contact da home (referência: fundo do teknium.io).
   O rastro nasce quente (rampa --trail-4 → --trail-1 do bloco), esfria em fumaça e sobe sozinho; tudo sai em dither de Bayer,
   no mesmo passo de pixel do dither da home. Sem WebGL2 ou com prefers-reduced-motion, nada muda na página.
   Pausa fora da tela e só começa depois que a página carregou. */
(function () {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var PIX = innerWidth < 820 ? 3 : 4;

  var VS = '#version 300 es\n' +
    'in vec2 aPos; uniform vec2 texel; out vec2 vUv, vL, vR, vT, vB;\n' +
    'void main(){ vUv=aPos*.5+.5; vL=vUv-vec2(texel.x,0.); vR=vUv+vec2(texel.x,0.); vT=vUv+vec2(0.,texel.y); vB=vUv-vec2(0.,texel.y); gl_Position=vec4(aPos,0.,1.); }';
  var HEAD = '#version 300 es\nprecision highp float; precision highp sampler2D;\nin vec2 vUv, vL, vR, vT, vB; out vec4 o;\n';
  var FS = {
    splat: 'uniform sampler2D uTarget; uniform float aspect, radius; uniform vec2 point; uniform vec4 color;' +
      'void main(){ vec2 p=vUv-point; p.x*=aspect; o=texture(uTarget,vUv)+exp(-dot(p,p)/radius)*color; }',
    advect: 'uniform sampler2D uVel, uSrc; uniform vec2 velTexel; uniform float dt; uniform vec4 diss;' +
      'void main(){ vec2 c=vUv-dt*texture(uVel,vUv).xy*velTexel; o=texture(uSrc,c)/(1.+diss*dt); }',
    curl: 'uniform sampler2D uVel;' +
      'void main(){ float L=texture(uVel,vL).y,R=texture(uVel,vR).y,T=texture(uVel,vT).x,B=texture(uVel,vB).x; o=vec4(.5*(R-L-T+B),0.,0.,1.); }',
    // vorticidade (redemoinho) + empuxo: o que está quente sobe
    force: 'uniform sampler2D uVel, uCurl, uDye; uniform float curl, buoy, dt;' +
      'void main(){ float L=texture(uCurl,vL).x,R=texture(uCurl,vR).x,T=texture(uCurl,vT).x,B=texture(uCurl,vB).x,C=texture(uCurl,vUv).x;' +
      ' vec2 f=.5*vec2(abs(T)-abs(B),abs(R)-abs(L)); f/=length(f)+1e-4; f*=curl*C; f.y*=-1.;' +
      ' vec4 d=texture(uDye,vUv); vec2 v=texture(uVel,vUv).xy+f*dt; v.y+=buoy*(d.g+.25*d.r)*dt; o=vec4(clamp(v,-1000.,1000.),0.,1.); }',
    div: 'uniform sampler2D uVel;' +
      'void main(){ float L=texture(uVel,vL).x,R=texture(uVel,vR).x,T=texture(uVel,vT).y,B=texture(uVel,vB).y; vec2 C=texture(uVel,vUv).xy;' +
      ' if(vL.x<0.)L=-C.x; if(vR.x>1.)R=-C.x; if(vT.y>1.)T=-C.y; if(vB.y<0.)B=-C.y; o=vec4(.5*(R-L+T-B),0.,0.,1.); }',
    scale: 'uniform sampler2D uTex; uniform float k; void main(){ o=k*texture(uTex,vUv); }',
    press: 'uniform sampler2D uP, uDiv;' +
      'void main(){ float L=texture(uP,vL).x,R=texture(uP,vR).x,T=texture(uP,vT).x,B=texture(uP,vB).x; o=vec4((L+R+B+T-texture(uDiv,vUv).x)*.25,0.,0.,1.); }',
    grad: 'uniform sampler2D uP, uVel;' +
      'void main(){ float L=texture(uP,vL).x,R=texture(uP,vR).x,T=texture(uP,vT).x,B=texture(uP,vB).x; o=vec4(texture(uVel,vUv).xy-vec2(R-L,T-B),0.,1.); }',
    // r = fumaça, g = calor. Calor vira a rampa --trail-1..4 da página; fumaça vira --smoke com alfa em 3 degraus. Tudo em Bayer 4x4.
    show: 'uniform sampler2D uDye; uniform vec3 cSmoke, c1, c2, c3, c4; uniform float maxA;' +
      'const float M[16]=float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.);' +
      'void main(){ ivec2 q=ivec2(mod(gl_FragCoord.xy,4.)); float th=(M[q.x+q.y*4]+.5)/16.;' +
      ' vec4 d=texture(uDye,vUv); float s=clamp(d.r,0.,1.), h=clamp(d.g,0.,1.);' +
      ' int i=int(floor(h*4.+th-.7)); float a=0.; vec3 c=cSmoke;' +
      ' if(i>=1){ a=1.; c=i==1?c1:i==2?c2:i==3?c3:c4; }' +
      ' else { a=floor(s*3.+th)/3.*maxA; }' +
      ' o=vec4(c*a,a); }'
  };

  // cores lidas do bloco que recebe a fumaça: o hero e o contato podem ter rampas diferentes
  function rgb(el, v) {
    v = getComputedStyle(el).getPropertyValue(v).trim().replace('#', '');
    return [0, 2, 4].map(function (i) { return parseInt(v.substr(i, 2), 16) / 255; });
  }

  function Fluid(host, canvas, opt) {
    var gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw new Error('sem WebGL2 com float');
    this.gl = gl; this.c = canvas; this.host = host; this.opt = opt; this.on = false; this.last = 0; this.next = 0;
    this.pal = { cSmoke: rgb(host, '--smoke'), c1: rgb(host, '--trail-1'), c2: rgb(host, '--trail-2'), c3: rgb(host, '--trail-3'), c4: rgb(host, '--trail-4') };

    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    var vs = this.shader(gl.VERTEX_SHADER, VS), self = this;
    this.p = {};
    Object.keys(FS).forEach(function (k) { self.p[k] = self.program(vs, self.shader(gl.FRAGMENT_SHADER, HEAD + FS[k])); });
    this.size();

    var px = null, py = null;
    host.addEventListener('pointermove', function (e) {
      var r = canvas.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width, y = 1 - (e.clientY - r.top) / r.height;
      if (px !== null) {
        var dx = x - px, dy = y - py, v = Math.min(1, Math.hypot(dx, dy) * 40);
        if (v > .01) self.splat(x, y, dx * 5200, dy * 5200, [.22 * v, .5 * v, 0, 0], .0007);
      }
      px = x; py = y;
    });
    host.addEventListener('pointerleave', function () { px = py = null; });
    addEventListener('resize', function () { clearTimeout(self.rt); self.rt = setTimeout(function () { self.size(); }, 200); });
    new IntersectionObserver(function (en) {
      self.on = en[0].isIntersecting;
      if (self.on) { self.last = performance.now(); requestAnimationFrame(self.frame.bind(self)); }
    }).observe(host);
    for (var i = 0; i < 3 * (opt.burst || 1); i++) this.ember(true);
  }

  Fluid.prototype.shader = function (type, src) {
    var gl = this.gl, s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  Fluid.prototype.program = function (vs, fs) {
    var gl = this.gl, p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < n; i++) { var name = gl.getActiveUniform(p, i).name.replace('[0]', ''); u[name] = gl.getUniformLocation(p, name); }
    return { p: p, u: u };
  };

  Fluid.prototype.fbo = function (w, h) {
    var gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    var f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incompleto');
    gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return { t: t, f: f, w: w, h: h, tx: [1 / w, 1 / h] };
  };
  Fluid.prototype.dbl = function (w, h) {
    var a = this.fbo(w, h), b = this.fbo(w, h);
    return { get r() { return a; }, get w() { return b; }, swap: function () { var t = a; a = b; b = t; } };
  };

  Fluid.prototype.size = function () {
    var r = this.c.getBoundingClientRect();
    var w = Math.max(32, Math.ceil(r.width / PIX)), h = Math.max(32, Math.ceil(r.height / PIX));
    if (this.c.width === w && this.c.height === h && this.dye) return;
    this.c.width = w; this.c.height = h;
    var sw = Math.ceil(w / 2), sh = Math.ceil(h / 2);
    this.dye = this.dbl(w, h); this.vel = this.dbl(sw, sh); this.pr = this.dbl(sw, sh);
    this.dv = this.fbo(sw, sh); this.cu = this.fbo(sw, sh);
  };

  // roda um programa; texturas viram unidades, números viram float/vecN; target null = tela
  Fluid.prototype.run = function (name, uni, target) {
    var gl = this.gl, P = this.p[name], unit = 0;
    gl.useProgram(P.p);
    if (P.u.texel) gl.uniform2fv(P.u.texel, target ? target.tx : [0, 0]);
    Object.keys(uni).forEach(function (k) {
      var v = uni[k], loc = P.u[k];
      if (!loc) return;
      if (v && v.t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, v.t); gl.uniform1i(loc, unit++); }
      else if (typeof v === 'number') gl.uniform1f(loc, v);
      else gl['uniform' + v.length + 'fv'](loc, v);
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.f : null);
    gl.viewport(0, 0, target ? target.w : this.c.width, target ? target.h : this.c.height);
    gl.drawArrays(gl.TRIANGLE_FAN, 0, 4);
  };

  Fluid.prototype.splat = function (x, y, vx, vy, color, radius) {
    var aspect = this.c.width / this.c.height, r = radius;
    this.run('splat', { uTarget: this.vel.r, aspect: aspect, point: [x, y], radius: r, color: [vx, vy, 0, 0] }, this.vel.w); this.vel.swap();
    this.run('splat', { uTarget: this.dye.r, aspect: aspect, point: [x, y], radius: r, color: color }, this.dye.w); this.dye.swap();
  };

  // brasa solta subindo do pé da seção, pra ter vida sem mouse (e no celular); amp e size deixam um bloco mais intenso que outro
  Fluid.prototype.ember = function (big) {
    var x = .1 + Math.random() * .8, a = this.opt.amp || 1, r = this.opt.size || 1;
    this.splat(x, .02, (Math.random() - .5) * 120 * r, (160 + Math.random() * 140) * r, [(big ? .35 : .2) * a, (big ? .6 : .4) * a, 0, 0], (big ? .003 : .0015) * r);
  };

  Fluid.prototype.frame = function (now) {
    if (!this.on) return;
    var dt = Math.min((now - this.last) / 1000, 1 / 30); this.last = now;
    if (now > this.next) { for (var b = 0; b < (this.opt.burst || 1); b++) this.ember(false); this.next = now + this.opt.interval * (.6 + Math.random() * .8); }
    var v = this.vel, d = this.dye, p = this.pr;

    this.run('curl', { uVel: v.r }, this.cu);
    this.run('force', { uVel: v.r, uCurl: this.cu, uDye: d.r, curl: 22, buoy: 260, dt: dt }, v.w); v.swap();
    this.run('div', { uVel: v.r }, this.dv);
    this.run('scale', { uTex: p.r, k: .8 }, p.w); p.swap();
    for (var i = 0; i < 20; i++) { this.run('press', { uP: p.r, uDiv: this.dv }, p.w); p.swap(); }
    this.run('grad', { uP: p.r, uVel: v.r }, v.w); v.swap();
    this.run('advect', { uVel: v.r, uSrc: v.r, velTexel: v.r.tx, dt: dt, diss: [.25, .25, 0, 0] }, v.w); v.swap();
    this.run('advect', { uVel: v.r, uSrc: d.r, velTexel: v.r.tx, dt: dt, diss: [this.opt.smokeDiss || .6, this.opt.heatDiss || 3.2, 0, 0] }, d.w); d.swap();

    var s = this.pal;
    this.run('show', { uDye: d.r, cSmoke: s.cSmoke, c1: s.c1, c2: s.c2, c3: s.c3, c4: s.c4, maxA: this.opt.maxA }, null);
    requestAnimationFrame(this.frame.bind(this));
  };

  function mount(host, css, opt) {
    if (!host) return;
    var c = document.createElement('canvas');
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;image-rendering:pixelated;' + css;
    host.prepend(c);
    try { new Fluid(host, c, opt); } catch (e) { console.warn('[fluido]', e.message); c.remove(); }
  }

  function start() {
    mount(document.querySelector('.hero'), 'z-index:2;', { maxA: .4, interval: 1100 });
    mount(document.getElementById('contact'), 'z-index:-1;opacity:1;transform:none;', { maxA: .7, interval: 700 });
  }
  addEventListener('load', function () { (window.requestIdleCallback || setTimeout)(start); });
})();
