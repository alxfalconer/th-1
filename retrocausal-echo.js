// Retrocausal Echo, real time: a multi-tap frame delay whose tap map is a measured OTOC F[site, depth].
// Port of rc-vfx/retrocausal-echo-video: src/echo_ir.py (parseIR) and src/render.py (taps, windows, groups, apply).

export const MODES = ['invert', 'negative', 'reverse', 'phase'];
export const DEFAULTS = { mode:'invert', master_s:2, decay:0.82, mix:0.5, spatial_width:1, drift:0, feedback:0, grain_frames:6, min_level:0.02 };
export const PRESETS = {
  'echo-real':    { file:'echo-real.json' },
  'echo-complex': { file:'echo-complex.json' },
  slapback:       { file:'echo-real.json', columns:5,
                    params:{ mode:'reverse', master_s:0.3, decay:0.6, mix:0.45, spatial_width:0, feedback:0, grain_frames:2 } },
};

export async function loadPreset(name) {
  const p = PRESETS[name];
  const json = await (await fetch(new URL('assets/' + p.file, import.meta.url))).json();
  return { ir: parseIR(json, p.columns), params: p.params };
}

// trajectory JSON → { F: [site][t-1] = [re, im], n, depth, kick, real }. null / NaN → 1 (no tap).
export function parseIR(env, columns = Infinity) {
  if (typeof env === 'string') env = JSON.parse(env);
  const d = env.data, ex = env.extras ?? {};
  const geo = k => ex[k] ?? ex.params?.[k] ?? ex.spec?.[k];
  const n = +d.sites, T = m => m[0].map((_, j) => m.map(r => r[j]));
  let re = d.series.F_re, im = d.series.F_im ?? re.map(r => r.map(() => 0));
  if (re.length !== n && re[0].length === n) [re, im] = [T(re), T(im)];   // steps × sites
  const depth = Math.min(re[0].length, columns);
  const F = re.map((row, i) => row.slice(0, depth).map((v, t) => {
    const w = im[i][t];
    return Number.isFinite(v) && Number.isFinite(w) ? [v, w] : [1, 0];
  }));
  if ((geo('lattice') ?? 'chain') !== 'chain') console.warn('retrocausal echo: square lattice flattened to a chain');
  return { F, n, depth, kick: Math.trunc(+(geo('kick_site') ?? Math.floor(n / 2))),
           real: Math.max(...F.flat().map(z => Math.abs(z[1]))) < 1e-6 };
}

const roundEven = x => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };   // Python round()
const round1 = x => roundEven(x * 10) / 10;

// render.py _build_taps (chain)
export function buildTaps(ir, fps, W, p) {
  const step = p.bpm ? 60 / p.bpm * (p.division ?? 0.25) * fps : p.master_s * fps / ir.depth;
  const X = i => i / Math.max(ir.n - 1, 1), kx = X(ir.kick), taps = [];
  for (let i = 0; i < ir.n; i++) {
    const x = X(i), xw = 0.5 + (x - 0.5) * p.spatial_width;
    for (let t = 1; t <= ir.depth; t++) {
      const [re, im] = ir.F[i][t - 1], mag = Math.sqrt(re * re + im * im);   // = Python abs() here; hypot is 1 ulp off
      if (!(Math.sqrt((re - 1) ** 2 + im * im) > 1e-9) || mag < p.min_level) continue;
      let delay = Math.max(1, roundEven(t * step));
      if (p.mode === 'reverse' && re < 0) delay = Math.max(delay, p.grain_frames);
      taps.push({ site:i, depth:t, delay, level: mag * p.decay ** (t - 1), sign: re >= 0 ? 1 : -1,
                  angle: Math.atan2(im, re), x: xw, shift: p.drift * (x - kx) * (t / ir.depth) * W });
    }
  }
  return taps;
}

// _pou_weights: cos² partition of unity over the pixel columns, one window per unique centre
function windows(taps, W, p) {
  if (p.spatial_width === 0) return new Map(taps.map(t => [t, null]));       // null = 1 everywhere
  const cs = [...new Set(taps.map(t => t.x))].sort((a, b) => a - b);
  const pos = u => {                                                         // np.interp(u, cs, 0..k)
    if (u <= cs[0]) return 0;
    if (u >= cs.at(-1)) return cs.length - 1;
    const j = cs.findIndex(c => c > u) - 1;
    return j + (u - cs[j]) / (cs[j + 1] - cs[j]);
  };
  const P = Float64Array.from({ length:W }, (_, x) => pos((x + 0.5) / W));
  const win = new Map(cs.map((c, k) => [c, cs.length === 1 ? Float64Array.from({ length:W }, () => 1)
    : P.map(q => Math.abs(q - k) < 1 ? Math.cos(Math.PI / 2 * Math.max(-1, Math.min(1, q - k))) ** 2 : 0)]));
  return new Map(taps.map(t => [t, win.get(t.x)]));
}

// _groups: taps sharing (delay, kind, shift) read one frame → one weight row (w | L, C re, C im)
function groups(pairs, W, mode) {
  const g = new Map();
  for (const [t, w, s] of pairs) {                         // w: window (or null = 1), s: scalar weight
    const dx = round1(t.shift), phase = mode === 'phase';
    const kind = phase ? 'lab' : t.sign >= 0 ? 'pos' : 'neg';
    const key = `${t.delay}|${kind}|${dx}`;
    if (!g.has(key)) g.set(key, { delay:t.delay, kind, dx: Math.abs(dx) < 0.5 ? 0 : dx, row: new Float32Array(W * 4) });
    const row = g.get(key).row, coef = !phase && kind === 'neg' && mode === 'invert' ? -t.level : t.level;
    for (let x = 0; x < W; x++) {
      const v = coef * s * (w ? w[x] : 1);
      if (phase) { row[x*4] += v; row[x*4+1] += v * Math.cos(t.angle); row[x*4+2] += v * Math.sin(t.angle); }
      else row[x*4] += v;
    }
  }
  return [...g.values()];
}

// _src_index: reverse mode reads each negative tap's grain backwards
const srcIndex = (n, d, kind, p) => {
  let k = n - d;
  if (kind === 'neg' && p.mode === 'reverse') {
    const g = p.grain_frames, ph = ((k % g) + g) % g;
    k = Math.min(k - ph + (g - 1 - ph), n - 1);
  }
  return k;
};

// render.py VideoEcho setup: taps, wet gain, feedback bus, ring size
export function plan(ir, fps, W, p) {
  const taps = buildTaps(ir, fps, W, p);
  const win = windows(taps, W, p);
  const total = new Float64Array(W);
  for (const t of taps) for (let x = 0; x < W; x++) total[x] += (win.get(t) ? win.get(t)[x] : 1) * t.level;
  const src = taps.filter(t => t.site === ir.kick), s = src.reduce((a, t) => a + t.level, 0) || 1;
  const maxDelay = Math.max(...taps.map(t => t.delay)) + p.grain_frames;
  return {
    taps, wetGain: 1 / Math.max(...total), maxDelay,
    wet: groups(taps.map(t => [t, win.get(t), 1]), W, p.mode),
    fb: p.feedback > 0 ? groups(src.map(t => [t, null, t.level / s]), W, p.mode) : [],
  };
}

const M1 = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]];
const M2 = [[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]];
const inv = m => {
  const [[a, b, c], [d, e, f], [g, h, i]] = m, A = e*i - f*h, B = f*g - d*i, C = d*h - e*g, det = a*A + b*B + c*C;
  return [[A, c*h - b*i, b*f - c*e], [B, a*i - c*g, c*d - a*f], [C, b*g - a*h, a*e - b*d]].map(r => r.map(v => v / det));
};
const colMajor = m => [0, 1, 2].flatMap(j => m.map(r => r[j]));

const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
uniform sampler2D src, meta, wts; uniform sampler2DArray ring;
uniform ivec2 size; uniform bool same, phase, wetPass, hot; uniform int groups;
uniform float gain, fb, mixv; uniform mat3 M1, M2, M1i, M2i;
out vec4 o;
vec3 toLin(vec3 c){ return mix(c / 12.92, pow((c + .055) / 1.055, vec3(2.4)), greaterThan(c, vec3(.04045))); }
vec3 toSrgb(vec3 x){ x = clamp(x, 0., 1.); return mix(x * 12.92, 1.055 * pow(x, vec3(1. / 2.4)) - .055, greaterThan(x, vec3(.0031308))); }
vec3 toLab(vec3 c){ return M2 * pow(max(M1 * max(c, 0.), 0.), vec3(1. / 3.)); }
vec3 fromLab(vec3 l){ vec3 q = M2i * l; return M1i * (q * q * q); }
vec3 soft(vec3 x){ x = max(x, 0.); return mix(x, .8 + .2 * tanh((x - .8) / .2), greaterThan(x, vec3(.8))); }
int refl(int i){ return i < 0 ? -i - 1 : i >= size.x ? 2 * size.x - i - 1 : i; }   // cv2 BORDER_REFLECT
vec3 texel(int x, int y, int layer, int form){
  vec3 c = texelFetch(ring, ivec3(refl(x), y, layer), 0).rgb;
  return form == 1 ? toLin(1. - toSrgb(c)) : form == 2 ? toLab(c) : c;          // 1: negative, 2: Oklab
}
vec3 tap(ivec2 p, int layer, int form, float dx){
  if (dx == 0.) return texel(p.x, p.y, layer, form);
  float sx = float(p.x) - dx; int x0 = int(floor(sx));
  return mix(texel(x0, p.y, layer, form), texel(x0 + 1, p.y, layer, form), sx - floor(sx));
}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 x = toLin(same ? texelFetch(src, p, 0).rgb : texture(src, (vec2(p) + .5) / vec2(size)).rgb);
  vec3 acc = vec3(0.), lab = vec3(0.);
  for (int g = 0; g < groups; g++) {
    vec4 m = texelFetch(meta, ivec2(g, 0), 0);
    if (m.x < 0.) continue;
    vec4 w = texelFetch(wts, ivec2(p.x, g), 0);
    vec3 c = tap(p, int(m.x), int(m.y), m.z);
    if (phase) lab += vec3(w.x * c.x, w.y * c.y - w.z * c.z, w.y * c.z + w.z * c.y);   // L·|F|, chroma·F
    else acc += w.x * c;
  }
  vec3 e = phase ? fromLab(gain * lab) : gain * acc;
  if (!wetPass) { vec3 u = x + fb * e; o = vec4(hot ? soft(u) : u, 1.); return; }   // u = x + feedback·bus
  if (hot) e = soft(e);
  o = vec4(toSrgb((1. - mixv) * x + mixv * e), 1.);
}`;

// gl: a WebGL2 context with EXT_color_buffer_float. process() takes an RGBA8 sRGB texture, returns one.
export function createEcho(gl) {
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, '#version 300 es\nin vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }'));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(prog, 0, 'a'); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  const U = {}, u = n => U[n] ??= gl.getUniformLocation(prog, n);
  gl.useProgram(prog);
  [['M1', M1], ['M2', M2], ['M1i', inv(M1)], ['M2i', inv(M2)]].forEach(([k, m]) => gl.uniformMatrix3fv(u(k), false, colMajor(m)));
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const tex = (target = gl.TEXTURE_2D, filter = gl.NEAREST) => {
    const t = gl.createTexture(); gl.bindTexture(target, t);
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
                          [gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter]]) gl.texParameteri(target, k, v);
    return t;
  };
  const fbo = (t, layer) => {
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    if (layer === undefined) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    else gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, t, 0, layer);
    return f;
  };
  const upload = (t, w, h, data) => { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data); };
  const T = { wetW: tex(), wetM: tex(), fbW: tex(), fbM: tex() };

  let P, plan_, W = 0, H = 0, R = 0, fmt = 0, ring, temp, tempF, layerF = gl.createFramebuffer(), out, outF, n = 0, base = 0;

  function configure(ir, params, fps, w, h) {
    P = { ...DEFAULTS, ...params };
    plan_ = plan(ir, fps, w, P);
    const f = P.feedback > 0 ? gl.RGBA16F : gl.SRGB8_ALPHA8, r = plan_.maxDelay + 2;
    if (w !== W || h !== H || f !== fmt || r > R) {                 // (re)allocate: history starts empty
      [W, H, R, fmt] = [w, h, Math.max(r, R * (w === W && h === H && f === fmt)), f];
      [ring, temp, out].forEach(t => t && gl.deleteTexture(t)); [tempF, outF].forEach(f => f && gl.deleteFramebuffer(f));
      ring = tex(gl.TEXTURE_2D_ARRAY); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, f, W, H, R);
      temp = tex(); gl.texStorage2D(gl.TEXTURE_2D, 1, f, W, H); tempF = fbo(temp);
      out = tex(gl.TEXTURE_2D, gl.LINEAR); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, W, H); outF = fbo(out);
      base = n;
    }
    const rows = gs => { const a = new Float32Array(W * 4 * Math.max(gs.length, 1)); gs.forEach((g, i) => a.set(g.row, i * W * 4)); return a; };
    upload(T.wetW, W, Math.max(plan_.wet.length, 1), rows(plan_.wet));
    upload(T.fbW, W, Math.max(plan_.fb.length, 1), rows(plan_.fb));
    return plan_;
  }

  function pass(target, gs, metaT, wtsT, wetPass, srcTex, inW, inH, k0) {
    const m = new Float32Array(4 * Math.max(gs.length, 1));
    gs.forEach((g, i) => {
      const k = srcIndex(k0, g.delay, g.kind, P);
      m.set([k >= base && k >= 0 ? k % R : -1, g.kind === 'lab' ? 2 : g.kind === 'neg' && P.mode === 'negative' ? 1 : 0, g.dx, 0], i * 4);
    });
    upload(metaT, Math.max(gs.length, 1), 1, m);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target); gl.viewport(0, 0, W, H);
    [[srcTex, gl.TEXTURE_2D], [metaT, gl.TEXTURE_2D], [wtsT, gl.TEXTURE_2D], [ring, gl.TEXTURE_2D_ARRAY]].forEach(([t, k], i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(k, t);
    });
    ['src', 'meta', 'wts', 'ring'].forEach((k, i) => gl.uniform1i(u(k), i));
    gl.uniform2i(u('size'), W, H); gl.uniform1i(u('same'), inW === W && inH === H);
    gl.uniform1i(u('phase'), P.mode === 'phase'); gl.uniform1i(u('wetPass'), wetPass); gl.uniform1i(u('hot'), P.feedback >= 0.9);
    gl.uniform1i(u('groups'), gs.length);
    gl.uniform1f(u('gain'), wetPass ? plan_.wetGain : 1); gl.uniform1f(u('fb'), P.feedback); gl.uniform1f(u('mixv'), P.mix);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  // one frame in, one frame out (n advances). Frame n is ring[n % R]; taps read ring[k], k ≥ base.
  function process(srcTex, inW, inH) {
    gl.useProgram(prog); gl.bindVertexArray(vao);
    pass(tempF, plan_.fb, T.fbM, T.fbW, false, srcTex, inW, inH, n);       // u = x + feedback · bus(u history)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, tempF);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, layerF);
    gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, ring, 0, n % R);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    pass(outF, plan_.wet, T.wetM, T.wetW, true, srcTex, inW, inH, n);       // out = (1 − mix)·x + mix·wet
    gl.bindVertexArray(null);
    n++;
    return out;
  }

  return { configure, process, reset: () => { base = n; }, get size() { return [W, H]; } };
}
