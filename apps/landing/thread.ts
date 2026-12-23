/** One line for the whole section: loops that shrink, then waves, then a straight run. */
export const threadBox = { width: 5000, height: 440 };
export const threadEnds = { start: 40, end: 4400, y: 220 };

export interface ThreadPoint {
  x: number;
  y: number;
  /** The middle of the turn. It only ever grows, so the scroll can follow it. */
  centre: number;
}

const between = (from: number, to: number, at: number) => from + (to - from) * at;
const ease = (at: number) => {
  const t = Math.min(Math.max(at, 0), 1);
  return t * t * (3 - 2 * t);
};

export function threadPoints(): ThreadPoint[] {
  // Counted in turns. A half is the bottom of a turn, a whole number its top.
  const [first, looped, waving, last] = [0.5, 6.75, 8.25, 10.5];
  const steps = 72;
  const points: ThreadPoint[] = [];
  let centre = 470;
  for (let step = first * steps; step <= last * steps; step++) {
    const turn = step / steps;
    const loop = Math.min((turn - first) / (looped - first), 1) ** 0.8;
    const change = ease((turn - looped) / (waving - looped));
    const fade = ease((turn - waving) / (last - waving));
    const loopRadius = between(166, 54, loop);
    const radius = between(loopRadius, 36, change) * (1 - fade);
    // How far a loop goes back against the way forward. Above 1 it closes, at 0 it is a wave.
    // It passes 1 only near a bottom, because at a top that would draw a sharp point.
    const back = between(3.2, 1.7, loop) * (1 - change);
    const forward = between((1.1 * loopRadius) / between(3.2, 1.7, loop), 50, change);
    const angle = 2 * Math.PI * turn;
    points.push({
      x: centre - back * forward * Math.sin(angle),
      y: threadEnds.y - radius * Math.cos(angle),
      centre,
    });
    centre += (forward * 2 * Math.PI) / steps;
  }
  const lead = { x: threadEnds.start, y: points[0]!.y, centre: threadEnds.start };
  const tail = { x: threadEnds.end, y: threadEnds.y, centre: threadEnds.end };
  return [lead, ...points, tail];
}

const spot = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;

/** The path through the given points, stopping at `tip` when there is one. */
export function threadPath(points = threadPoints(), tip?: { x: number; y: number }): string {
  const drawn = points.map(({ x, y }) => spot(x, y));
  if (tip) drawn.push(spot(tip.x, tip.y));
  return 'M' + drawn.join('L');
}
