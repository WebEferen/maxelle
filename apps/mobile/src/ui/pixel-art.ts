import { cycle, fragment, gridTargets, phaseAt, vertex } from '../../../desktop/ui/home-art';
import { dots } from './maxelle-dots';

const gap = 9;

/**
 * The desktop's Home animation on a surface of this size, in points: the shape in the middle, the
 * grid over the whole area. Gives a function that draws the frame for a moment in seconds.
 */
export function pixelArt(
  gl: WebGLRenderingContext,
  width: number,
  height: number,
): ((seconds: number) => void) | undefined {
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

  const size = Math.min(width, height);
  const unit = size / 256;
  const values = dots.split(' ').map(Number);
  const points = Array.from({ length: values.length / 4 }, (_, i) => ({
    x: (width - size) / 2 + values[i * 4]! * unit,
    y: (height - size) / 2 + values[i * 4 + 1]! * unit,
    radius: (values[i * 4 + 2]! * unit) / 2,
    shade: values[i * 4 + 3]! / 255,
  }));
  const targets = gridTargets(points, { left: 0, top: 0, width, height }, gap);
  const data = new Float32Array(points.length * 8);
  points.forEach((point, index) => {
    const to = targets[index]!;
    const side = Math.abs(to.x / width - 0.5) * 2;
    const rise = Math.abs(to.y / height - 0.5) * 2;
    const delay = 0.8 * (point.x / width) + 0.2 * (((index * 7919) % 101) / 100);
    const fade = Math.max(0, 1 - side ** 3) * Math.max(0, 1 - rise ** 4);
    data.set([point.x, point.y, to.x, to.y, point.radius, point.shade, delay, fade], index * 8);
  });

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (const [name, count, offset] of [
    ['from', 2, 0],
    ['to', 2, 8],
    ['look', 4, 16],
  ] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, count, gl.FLOAT, false, 32, offset);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.uniform2f(gl.getUniformLocation(program, 'area'), width, height);
  gl.uniform1f(gl.getUniformLocation(program, 'scale'), gl.drawingBufferWidth / width);
  const phase = gl.getUniformLocation(program, 'phase');

  return (seconds) => {
    gl.uniform1f(phase, phaseAt(seconds % cycle));
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, points.length);
  };
}
