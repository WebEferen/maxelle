/** A damped spring. Slightly under-damped, so it settles with one soft overshoot. */
export interface Spring {
  value: number;
  speed: number;
  target: number;
}
export const springAt = (value: number): Spring => ({ value, speed: 0, target: value });

/** Advances by `seconds`. Returns whether it still moves. */
export function stepSpring(spring: Spring, seconds: number, stiffness = 420, damping = 30) {
  // Small fixed steps keep a slow frame from throwing the spring off.
  let left = Math.min(seconds, 0.1);
  while (left > 0) {
    const step = Math.min(left, 1 / 240);
    const pull = (spring.target - spring.value) * stiffness - spring.speed * damping;
    spring.speed += pull * step;
    spring.value += spring.speed * step;
    left -= step;
  }
  if (Math.abs(spring.speed) > 2 || Math.abs(spring.target - spring.value) > 0.05) return true;
  spring.value = spring.target;
  spring.speed = 0;
  return false;
}

/** How far a drop stretches along its way at a given speed, in pixels per second. */
export const stretchAt = (speed: number) => 1 + Math.min(0.32, Math.abs(speed) / 4200);

/** Index of the centre closest to a point. */
export function nearest(centres: readonly number[], point: number): number {
  let best = 0;
  for (let index = 1; index < centres.length; index++)
    if (Math.abs(centres[index] - point) < Math.abs(centres[best] - point)) best = index;
  return best;
}
