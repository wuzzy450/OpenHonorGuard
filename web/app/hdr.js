// Real HDR output for the KHG web port (WebGPU mirror).
//
// The engine renders SDR through WebGL2, and Chrome has no stable HDR mode for
// WebGL canvases. WebGPU canvases do: an rgba16float canvas configured with
// toneMapping 'extended' may show values above 1.0 brighter than SDR white on
// an HDR display (Chrome 129+). So after every engine frame (postMainLoop, same
// task, while the WebGL drawing buffer is still valid) the GL canvas is copied
// into a texture and redrawn on an overlay canvas, with highlights expanded
// into the display's headroom (inverse tone mapping, like RTX HDR).
//
// The GL canvas stays where it is and keeps all input (it is only made
// transparent); the overlay ignores the pointer. On SDR displays or without
// WebGPU nothing changes: the feature reports unsupported and stays off.

// The GL frame arrives already encoded in the canvas colour space, so this pass
// works in that same encoded space and never converts through linear light: a
// sRGB->linear->sRGB round trip re-linearised the darks and is what crushed the
// shadows. Below the knee the gain is exactly 1.0, so shadows and midtones come
// through bit-identical to the SDR image; only the top end is expanded into the
// display headroom (extended-range values above 1.0).
const SHADER = /* wgsl */ `
struct Params { headroom: f32, knee: f32, _a: f32, _b: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<uniform> P: Params;

struct VOut { @builtin(position) pos: vec4f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VOut; o.pos = vec4f(p[i], 0.0, 1.0); return o;
}

@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let c = textureLoad(src, vec2i(v.pos.xy), 0).rgb;
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  // highlight expansion only: gain is 1.0 at and below the knee
  let t = smoothstep(P.knee, 1.0, l);
  let gain = 1.0 + (P.headroom - 1.0) * t * t;
  return vec4f(c * gain, 1.0);
}
`;

let state = null;      // { device, ctx, canvas, pipeline, ubo, tex, bind, w, h }
let starting = null;
let params = { headroom: 2.0, knee: 0.6 };
let glCanvas = null;
let listener = null;
// called when the output turns on or off (the shell republishes the native grade)
export function onHdrOutputChange(fn) { listener = fn; }

export function hdrDisplay() {
  return typeof matchMedia === 'function' && matchMedia('(dynamic-range: high)').matches;
}
export function hdrOutputSupported() {
  // ?hdrforce runs the pipeline on an SDR display too (testing; output clamps to SDR)
  return Boolean(navigator.gpu) && (hdrDisplay() || /[?&]hdrforce(&|$)/.test(location.search));
}
export function hdrOutputActive() { return Boolean(state); }

export function setHdrOutputParams(p) {
  params = { ...params, ...p };
  if (state) state.device.queue.writeBuffer(state.ubo, 0, new Float32Array([params.headroom, params.knee, 0, 0]));
}

async function start(canvas) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  const out = document.createElement('canvas');
  out.id = 'hdr-out';
  out.style.cssText = 'position:fixed;pointer-events:none;';
  canvas.after(out);
  const ctx = out.getContext('webgpu');
  ctx.configure({
    device, format: 'rgba16float', alphaMode: 'opaque', colorSpace: 'srgb',
    toneMapping: { mode: 'extended' },
  });
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
  });
  const ubo = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ubo, 0, new Float32Array([params.headroom, params.knee, 0, 0]));
  device.lost.then(() => { if (state?.device === device) stop(); });
  return { device, ctx, canvas: out, pipeline, ubo, tex: null, bind: null, w: 0, h: 0 };
}

export function enableHdrOutput(canvas) {
  glCanvas = canvas;
  if (state || starting || !hdrOutputSupported()) return;
  starting = start(canvas).then((s) => {
    starting = null;
    state = s;
    glCanvas.style.opacity = '0';
    listener?.(true);
  }).catch((e) => {
    starting = null;
    console.warn('HDR output unavailable:', e);
  });
}

export function disableHdrOutput() { stop(); }

function stop() {
  if (!state) return;
  state.canvas.remove();
  state.tex?.destroy();
  state.device.destroy();
  state = null;
  if (glCanvas) glCanvas.style.opacity = '';
  listener?.(false);
}

// Called right after each engine frame.
export function hdrOutputFrame() {
  const s = state;
  if (!s || !glCanvas) return;
  const w = glCanvas.width, h = glCanvas.height;
  if (!w || !h) return;
  // follow the GL canvas' on-screen box (scaling mode, fullscreen, resize)
  const r = glCanvas.getBoundingClientRect();
  const st = s.canvas.style;
  st.left = `${r.left}px`; st.top = `${r.top}px`; st.width = `${r.width}px`; st.height = `${r.height}px`;
  st.imageRendering = glCanvas.style.imageRendering;
  st.display = glCanvas.style.display === 'none' ? 'none' : 'block';
  if (s.w !== w || s.h !== h) {
    s.tex?.destroy();
    s.tex = s.device.createTexture({
      size: [w, h], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    s.bind = s.device.createBindGroup({
      layout: s.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: s.tex.createView() }, { binding: 1, resource: { buffer: s.ubo } }],
    });
    s.canvas.width = w; s.canvas.height = h;
    s.w = w; s.h = h;
  }
  try {
    s.device.queue.copyExternalImageToTexture({ source: glCanvas }, { texture: s.tex }, [w, h]);
  } catch (e) {
    console.warn('HDR output copy failed, turning it off:', e);
    stop();
    return;
  }
  const enc = s.device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: s.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
  });
  pass.setPipeline(s.pipeline);
  pass.setBindGroup(0, s.bind);
  pass.draw(3);
  pass.end();
  s.device.queue.submit([enc.finish()]);
}
