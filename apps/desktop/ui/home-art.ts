/**
 * The shape on Home is a halftone. Its dots come apart into an even grid and gather again.
 * The movement runs in a shader, so the page only passes the time along.
 */
export interface Dot {
  x: number;
  y: number;
  size: number;
  shade: number;
}
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Reads the dots of an asset: one path per size, each dot a round cap at its own point. */
export function readDots(svg: string): Dot[] {
  const dots: Dot[] = [];
  for (const [, attributes] of svg.matchAll(/<path ([^>]*)>/g)) {
    const size = Number(/stroke-width="([\d.]+)"/.exec(attributes)?.[1]);
    const shade = Number.parseInt(/stroke="#([\da-f]{2})/i.exec(attributes)?.[1] ?? '', 16) / 255;
    if (!size || Number.isNaN(shade)) continue;
    for (const [, x, y] of attributes.matchAll(/M([\d.]+) ([\d.]+)h/g))
      dots.push({ x: Number(x), y: Number(y), size, shade });
  }
  return dots;
}

/**
 * Gives every dot a cell. Rows fill from the top and each row from the left, so neighbours stay
 * close and nothing crosses the shape. Dots beyond the number of cells share one.
 */
export function gridTargets(
  points: readonly { x: number; y: number }[],
  box: Box,
  gap: number,
): { x: number; y: number }[] {
  const columns = Math.max(1, Math.floor(box.width / gap));
  const rows = Math.max(1, Math.floor(box.height / gap));
  const order = points.map((_, index) => index).sort((a, b) => points[a].y - points[b].y);
  const targets: { x: number; y: number }[] = Array.from(points, () => ({ x: 0, y: 0 }));
  for (let row = 0; row < rows; row++) {
    const line = order
      .slice(Math.floor((row * order.length) / rows), Math.floor(((row + 1) * order.length) / rows))
      .sort((a, b) => points[a].x - points[b].x);
    line.forEach((index, i) => {
      const column = Math.floor((i * columns) / line.length);
      targets[index] = {
        x: box.left + ((column + 0.5) * box.width) / columns,
        y: box.top + ((row + 0.5) * box.height) / rows,
      };
    });
  }
  return targets;
}

const whole = 3.6;
const apart = 3.4;
const grid = 1.1;
const together = 3.4;
export const cycle = whole + apart + grid + together;
/** 0 is the shape, 1 is the grid. */
export function phaseAt(seconds: number): number {
  const at = ((seconds % cycle) + cycle) % cycle;
  if (at < whole) return 0;
  if (at < whole + apart) return (at - whole) / apart;
  if (at < whole + apart + grid) return 1;
  return 1 - (at - whole - apart - grid) / together;
}

export const vertex = `
attribute vec2 from;
attribute vec2 to;
attribute vec4 look;
uniform vec2 area;
uniform float phase;
uniform float scale;
varying vec2 tone;
varying float radius;
void main() {
  float t = clamp(phase * 1.9 - look.z * 0.9, 0.0, 1.0);
  t = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  vec2 way = to - from;
  vec2 at = mix(from, to, t) + vec2(-way.y, way.x) * 0.16 * sin(3.14159 * t);
  radius = mix(look.x, 0.95, t) * scale;
  tone = vec2(mix(look.y, 0.5, t), mix(1.0, look.w, t));
  gl_Position = vec4(at.x / area.x * 2.0 - 1.0, 1.0 - at.y / area.y * 2.0, 0.0, 1.0);
  gl_PointSize = radius * 2.0 + 2.0;
}`;
export const fragment = `
precision mediump float;
varying vec2 tone;
varying float radius;
void main() {
  float edge = length(gl_PointCoord - 0.5) * (radius * 2.0 + 2.0);
  float alpha = clamp(radius + 0.5 - edge, 0.0, 1.0) * tone.y;
  gl_FragColor = vec4(vec3(tone.x) * alpha, alpha);
}`;

function start(gl: WebGLRenderingContext): WebGLProgram | undefined {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return undefined;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  for (const [name, size, offset] of [
    ['from', 2, 0],
    ['to', 2, 8],
    ['look', 4, 16],
  ] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 32, offset);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return program;
}

const gap = 9;
const files = new Map<string, Promise<Dot[]>>();
function dotsOf(url: string): Promise<Dot[]> {
  let dots = files.get(url);
  if (!dots) {
    dots = fetch(url)
      .then((response) => response.text())
      .then(readDots)
      .catch(() => []);
    files.set(url, dots);
  }
  return dots;
}

/** Keeps one canvas for the whole session. A redraw moves it into the new markup. */
export function createHomeArt(phaseOf: (seconds: number) => number = phaseAt) {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const canvas = document.createElement('canvas');
  canvas.className = 'art-dots';
  let gl: WebGLRenderingContext | null | undefined;
  let program: WebGLProgram | undefined;
  let host: HTMLElement | null = null;
  let shown = '';
  let count = 0;
  let began = 0;
  let drawn = -1;
  let frame = 0;
  let turn = 0;

  function boot() {
    gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: true });
    program = gl ? start(gl) : undefined;
  }
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    program = undefined;
    host?.removeAttribute('data-live');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    boot();
    void place();
  });

  async function place() {
    const target = host;
    const images = [...(target?.querySelectorAll<HTMLImageElement>('.art-piece img') ?? [])];
    // Agents without a picture keep their letter, and a mixed team stays still.
    if (!target || still.matches || !images.length || target.querySelector('.letter-portrait'))
      return;
    const run = ++turn;
    const pieces = await Promise.all(images.map((image) => dotsOf(image.src)));
    if (run !== turn || !target.isConnected) return;
    if (gl === undefined) boot();
    if (!gl || !program || pieces.some((dots) => !dots.length)) return;
    target.append(canvas);
    const area = canvas.getBoundingClientRect();
    if (!area.width || !area.height) return;
    const ratio = Math.min(window.devicePixelRatio, 2);
    canvas.width = Math.round(area.width * ratio);
    canvas.height = Math.round(area.height * ratio);
    const points = pieces.flatMap((dots, index) => {
      const box = images[index].getBoundingClientRect();
      const unit = box.width / 256;
      return dots.map((dot) => ({
        x: box.left - area.left + dot.x * unit,
        y: box.top - area.top + dot.y * unit,
        radius: (dot.size * unit) / 2,
        shade: dot.shade,
      }));
    });
    const box = { left: 0, top: 0, width: area.width, height: area.height };
    const targets = gridTargets(points, box, gap);
    const data = new Float32Array(points.length * 8);
    points.forEach((point, index) => {
      const to = targets[index];
      const side = Math.abs(to.x / area.width - 0.5) * 2;
      const height = Math.abs(to.y / area.height - 0.5) * 2;
      // The wave starts at one edge, with a little unevenness so it does not look like a wipe.
      const delay = 0.8 * (point.x / area.width) + 0.2 * (((index * 7919) % 101) / 100);
      const fade = Math.max(0, 1 - side ** 3) * Math.max(0, 1 - height ** 4);
      data.set([point.x, point.y, to.x, to.y, point.radius, point.shade, delay, fade], index * 8);
    });
    count = points.length;
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(gl.getUniformLocation(program, 'area'), area.width, area.height);
    gl.uniform1f(gl.getUniformLocation(program, 'scale'), ratio);
    const names = images.map((image) => image.src).join();
    // A newly chosen agent gathers out of the grid.
    if (names !== shown) began = performance.now() / 1000 - (shown ? whole + apart + grid : 0);
    shown = names;
    drawn = -1;
    draw();
    target.setAttribute('data-live', '');
  }

  function draw() {
    cancelAnimationFrame(frame);
    if (!gl || !program || !canvas.isConnected) return;
    const phase = phaseOf(performance.now() / 1000 - began);
    if (phase !== drawn) {
      drawn = phase;
      gl.uniform1f(gl.getUniformLocation(program, 'phase'), phase);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, count);
      if (host) host.style.setProperty('--art-body', String(Math.max(0, 1 - phase * 2.4)));
    }
    frame = requestAnimationFrame(draw);
  }

  const resized = new ResizeObserver(() => void place());
  still.addEventListener('change', () => {
    canvas.remove();
    host?.removeAttribute('data-live');
    void place();
  });

  /** Call after every draw of the page. */
  return (next: HTMLElement | null) => {
    if (next === host && canvas.isConnected) return;
    resized.disconnect();
    host = next;
    if (!next) return;
    // The canvas goes back in before the browser paints, so a redraw never flashes.
    const same =
      [...next.querySelectorAll<HTMLImageElement>('.art-piece img')]
        .map((image) => image.src)
        .join() === shown;
    if (same && program && !still.matches) {
      next.append(canvas);
      next.style.setProperty('--art-body', String(Math.max(0, 1 - drawn * 2.4)));
      next.setAttribute('data-live', '');
      draw();
    }
    resized.observe(next);
  };
}
