/**
 * The sphere of What Maxelle knows, without a page. It takes a WebGL context, sizes, a density
 * and a time, so the desktop and the phone draw the same thing.
 */
import { mindGroups, type MindGroup, type MindLink } from '@maxelle/core';
import { gridTargets } from './home-art.js';

export interface SphereNode {
  id: string;
  group: MindGroup;
  strength: number;
}
export interface Point {
  x: number;
  y: number;
  z: number;
}
export interface Placed extends SphereNode {
  /** Direction from the core, of length one. */
  way: Point;
  /** Length of the ray in radii. */
  reach: number;
}
export interface Layout {
  nodes: Placed[];
  labels: { group: MindGroup; at: Point }[];
}
export interface Size {
  width: number;
  height: number;
}
export interface SphereView {
  yaw: number;
  pitch: number;
  zoom: number;
  /** Radians a second, what is left of a drag. */
  spinX: number;
  spinY: number;
  target?: { yaw: number; pitch: number };
}

export const zoomLimits = [0.7, 1.7] as const;
const tilt = 1.1;
const golden = 0.6180339887;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const scaled = ({ x, y, z }: Point, by: number): Point => ({ x: x * by, y: y * by, z: z * by });
const towards = (longitude: number, latitude: number): Point => ({
  x: Math.cos(latitude) * Math.sin(longitude),
  y: Math.sin(latitude),
  z: Math.cos(latitude) * Math.cos(longitude),
});

/** Each group gets its own slice of the sphere, as wide as its share of the nodes. */
export function layoutSphere(nodes: readonly SphereNode[]): Layout {
  const groups = mindGroups
    .map((group) => ({ group, members: nodes.filter((node) => node.group === group) }))
    .filter(({ members }) => members.length);
  const weights = groups.map(({ members }) => Math.max(members.length, nodes.length * 0.12));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const layout: Layout = { nodes: [], labels: [] };
  let from = total ? (-Math.PI * weights[0]!) / total : 0;
  groups.forEach(({ group, members }, index) => {
    const span = (2 * Math.PI * weights[index]!) / total;
    members.forEach(({ id, strength }, i) => {
      const longitude = from + span * (0.1 + (0.8 * (i + 0.5)) / members.length);
      const height = 0.82 * (2 * (((i + 1) * golden + index * 0.13) % 1) - 1);
      layout.nodes.push({
        id,
        group,
        strength,
        way: towards(longitude, Math.asin(height)),
        reach: 0.62 + 0.58 * strength,
      });
    });
    layout.labels.push({
      group,
      at: scaled(towards(from + span / 2, index % 2 ? -0.95 : 0.95), 1.3),
    });
    from += span;
  });
  return layout;
}

export const createSphereView = (): SphereView => ({
  yaw: 0,
  pitch: 0.25,
  zoom: 1,
  spinX: 0,
  spinY: 0,
});

export function dragSphere(view: SphereView, dx: number, dy: number, seconds: number): void {
  const turn = 0.007;
  view.target = undefined;
  view.yaw += dx * turn;
  view.pitch = clamp(view.pitch + dy * turn, -tilt, tilt);
  view.spinX = clamp((dx * turn) / Math.max(seconds, 1 / 120), -6, 6);
  view.spinY = clamp((dy * turn) / Math.max(seconds, 1 / 120), -6, 6);
}

export function zoomSphere(view: SphereView, zoom: number): void {
  view.zoom = clamp(zoom, ...zoomLimits);
}

/** Turns the sphere so that the node looks at the person. */
export function faceSphere(view: SphereView, { x, y, z }: Point, direct = false): void {
  const target = {
    // Just off centre, so the ray to the node can still be seen.
    yaw: -Math.atan2(x, z) + 0.45,
    pitch: clamp(Math.atan2(y, Math.hypot(x, z)) + 0.25, -tilt, tilt),
  };
  view.spinX = view.spinY = 0;
  view.target = direct ? undefined : target;
  if (direct) Object.assign(view, target);
}

/** Moves on by `seconds`. False once nothing moves. */
export function stepSphere(view: SphereView, seconds: number, turning: boolean): boolean {
  if (view.target) {
    const part = 1 - Math.exp(-7 * seconds);
    const yaw = Math.atan2(
      Math.sin(view.target.yaw - view.yaw),
      Math.cos(view.target.yaw - view.yaw),
    );
    const pitch = view.target.pitch - view.pitch;
    view.yaw += yaw * part;
    view.pitch += pitch * part;
    if (Math.abs(yaw) + Math.abs(pitch) < 0.004) view.target = undefined;
    return true;
  }
  if (Math.abs(view.spinX) + Math.abs(view.spinY) > 0.02) {
    view.yaw += view.spinX * seconds;
    view.pitch = clamp(view.pitch + view.spinY * seconds, -tilt, tilt);
    const left = Math.exp(-3 * seconds);
    view.spinX *= left;
    view.spinY *= left;
    return true;
  }
  if (turning) view.yaw += 0.09 * seconds;
  return turning;
}

export const sphereRadius = ({ width, height }: Size) => Math.min(width, height) * 0.36;

/** The same turn and perspective as in the shader below. */
export function projectPoint({ x, y, z }: Point, view: SphereView, size: Size) {
  const across = x * Math.cos(view.yaw) + z * Math.sin(view.yaw);
  const away = -x * Math.sin(view.yaw) + z * Math.cos(view.yaw);
  const up = y * Math.cos(view.pitch) - away * Math.sin(view.pitch);
  const depth = y * Math.sin(view.pitch) + away * Math.cos(view.pitch);
  const scale = 1 / (1 - depth * 0.16);
  const radius = sphereRadius(size) * view.zoom * scale;
  return {
    x: size.width / 2 + across * radius,
    y: size.height / 2 - up * radius,
    depth,
    scale,
  };
}

/** The node under the pointer. Those turned far away cannot be picked. */
export function hitSphere(
  layout: Layout,
  view: SphereView,
  size: Size,
  x: number,
  y: number,
  within = 16,
): string | undefined {
  let found: string | undefined;
  let best = within;
  for (const node of layout.nodes) {
    const at = projectPoint(scaled(node.way, node.reach), view, size);
    if (at.depth < -0.3) continue;
    const far = Math.hypot(at.x - x, at.y - y) - at.depth * 3;
    if (far < best) {
      best = far;
      found = node.id;
    }
  }
  return found;
}

export interface Label {
  group: MindGroup;
  x: number;
  y: number;
  shown: boolean;
  /** Its slice is on the far side. */
  behind: boolean;
}
/**
 * Group names stand around the sphere, outside its outline, each towards its own slice.
 * One that would cover a nearer one is left out.
 */
export function placeLabels(
  layout: Layout,
  view: SphereView,
  size: Size,
  boxes: ReadonlyMap<MindGroup, Size>,
): Label[] {
  const taken: { x: number; y: number; width: number; height: number }[] = [];
  const ring = sphereRadius(size) * view.zoom * 1.26;
  return layout.labels
    .map(({ group, at }) => ({ group, ...projectPoint(at, view, size) }))
    .sort((a, b) => b.depth - a.depth)
    .map(({ group, x, y, depth }) => {
      const { width = 0, height = 0 } = boxes.get(group) ?? {};
      const across = x - size.width / 2;
      const down = y - size.height / 2;
      const out = Math.max(1, ring / (Math.hypot(across, down) || 1));
      // A wide name reaches further in from the side than from above.
      const side = across / (Math.hypot(across, down) || 1);
      const box = {
        x: clamp(x + across * (out - 1) - (width * (1 - side)) / 2, 0, size.width - width),
        y: clamp(y + down * (out - 1) - height / 2, 0, size.height - height),
        width,
        height,
      };
      const shown = !taken.some(
        (other) =>
          box.x < other.x + other.width + 8 &&
          other.x < box.x + box.width + 8 &&
          box.y < other.y + other.height + 4 &&
          other.y < box.y + box.height + 4,
      );
      if (shown) taken.push(box);
      return { group, x: box.x, y: box.y, shown, behind: depth < 0 };
    });
}

/** Position, size, shade, delay of the gathering, and the place in the grid it starts from. */
export const stride = 8;

export interface Marks {
  lifted?: string;
  links?: readonly MindLink[];
}

export function sphereVertices(
  layout: Layout,
  { lifted, links = [] }: Marks = {},
  gather?: { view: SphereView; size: Size; gap?: number },
): Float32Array {
  const data: number[] = [];
  const add = (at: Point, size: number, shade: number) =>
    data.push(at.x, at.y, at.z, size, shade, 0, 0, 0);

  for (let ring = -8; ring <= 8; ring++) {
    const latitude = (ring * Math.PI) / 18;
    const count = Math.round((2 * Math.PI * Math.cos(latitude)) / 0.12);
    for (let i = 0; i < count; i++)
      add(towards((2 * Math.PI * i) / count, latitude), 1.6, layout.nodes.length ? 0.42 : 0.55);
  }
  add({ x: 0, y: 0, z: 0 }, 9, 0.9);

  const near = new Set(
    links.flatMap(({ from, to }) => (from === lifted ? [to] : to === lifted ? [from] : [])),
  );
  const ends = new Map<string, Placed>();
  for (const node of layout.nodes) {
    ends.set(node.id, node);
    const up = node.id === lifted;
    const linked = near.has(node.id);
    const weight = !lifted || up || linked ? 1 : 0.4;
    const reach = node.reach + (up ? 0.08 : 0);
    const shade = up ? 1 : 0.4 + 0.55 * node.strength;
    for (let at = 0.12; at < reach - 0.04; at += up ? 0.035 : 0.055)
      add(
        scaled(node.way, at),
        up ? 2.6 : 1.8,
        shade * weight * (up ? 1 : 0.4 + (0.6 * at) / reach),
      );
    add(
      scaled(node.way, reach),
      up ? 13 : 4 + 4.5 * node.strength + (linked ? 2 : 0),
      (up || linked ? 1 : 0.45 + 0.55 * node.strength) * weight,
    );
  }
  const from = lifted ? ends.get(lifted) : undefined;
  for (const id of from ? near : []) {
    const to = ends.get(id);
    if (!from || !to) continue;
    for (let i = 1; i < 28; i++) {
      const part = i / 28;
      const mixed = {
        x: from.way.x + (to.way.x - from.way.x) * part,
        y: from.way.y + (to.way.y - from.way.y) * part,
        z: from.way.z + (to.way.z - from.way.z) * part,
      };
      const length = Math.hypot(mixed.x, mixed.y, mixed.z) || 1;
      add(scaled(mixed, (from.reach + (to.reach - from.reach) * part) / length), 2, 0.75);
    }
  }

  if (gather) {
    const { view, size, gap = 14 } = gather;
    const count = data.length / stride;
    const points = Array.from({ length: count }, (_, i) =>
      projectPoint(
        { x: data[i * stride]!, y: data[i * stride + 1]!, z: data[i * stride + 2]! },
        view,
        size,
      ),
    );
    const targets = gridTargets(points, { left: 0, top: 0, ...size }, gap);
    points.forEach((point, i) => {
      data[i * stride + 5] = 0.8 * (point.x / size.width) + 0.2 * (((i * 7919) % 101) / 100);
      data[i * stride + 6] = targets[i]!.x;
      data[i * stride + 7] = targets[i]!.y;
    });
  }
  return new Float32Array(data);
}

const vertex = `
attribute vec3 at;
attribute vec3 look;
attribute vec2 from;
uniform vec2 area;
uniform vec2 turn;
uniform float radius;
uniform float density;
uniform float phase;
varying float tone;
void main() {
  float across = at.x * cos(turn.x) + at.z * sin(turn.x);
  float away = -at.x * sin(turn.x) + at.z * cos(turn.x);
  float up = at.y * cos(turn.y) - away * sin(turn.y);
  float depth = at.y * sin(turn.y) + away * cos(turn.y);
  float scale = 1.0 / (1.0 - depth * 0.16);
  vec2 place = area * 0.5 + vec2(across, -up) * radius * scale;
  float t = clamp(phase * 1.9 - look.z * 0.9, 0.0, 1.0);
  t = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  vec2 way = from - place;
  place = mix(place, from, t) + vec2(-way.y, way.x) * 0.16 * sin(3.14159 * t);
  tone = mix(look.y * mix(0.3, 1.0, smoothstep(-1.1, 0.9, depth)), 0.35, t);
  gl_Position = vec4(place.x / area.x * 2.0 - 1.0, 1.0 - place.y / area.y * 2.0, 0.0, 1.0);
  gl_PointSize = max(1.0, floor(mix(look.x * scale, 2.0, t) * density + 0.5));
}`;
const fragment = `
precision mediump float;
varying float tone;
void main() {
  gl_FragColor = vec4(vec3(tone), tone);
}`;

export interface SphereRenderer {
  load(data: Float32Array): void;
  /** `phase` is 1 for the grid and 0 for the sphere. The caller presents the frame. */
  draw(view: SphereView, size: Size, density: number, phase: number): void;
}

export function createSphereRenderer(gl: WebGLRenderingContext): SphereRenderer | undefined {
  const program = gl.createProgram();
  if (!program) return undefined;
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
  for (const [name, length, offset] of [
    ['at', 3, 0],
    ['look', 3, 3],
    ['from', 2, 6],
  ] as const) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, length, gl.FLOAT, false, stride * 4, offset * 4);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const [area, turn, radius, density, phase] = ['area', 'turn', 'radius', 'density', 'phase'].map(
    uniform,
  );
  let count = 0;
  return {
    load(data) {
      count = data.length / stride;
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    },
    draw(view, size, ratio, at) {
      gl.viewport(0, 0, Math.round(size.width * ratio), Math.round(size.height * ratio));
      gl.uniform2f(area!, size.width, size.height);
      gl.uniform2f(turn!, view.yaw, view.pitch);
      gl.uniform1f(radius!, sphereRadius(size) * view.zoom);
      gl.uniform1f(density!, ratio);
      gl.uniform1f(phase!, at);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, count);
    },
  };
}
