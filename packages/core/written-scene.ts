/** A presentation or a canvas an agent writes as a new file: operations on an empty one. */
import { applySceneOps, type SceneOp } from './scene-edits.js';
import { blankScene, type Scene, type SceneKind } from './scene.js';
import type { Measure } from './scene-text.js';

export const sceneEnding = (name: string): SceneKind | undefined =>
  /\.maxslides$/i.test(name) ? 'slides' : /\.maxcanvas$/i.test(name) ? 'canvas' : undefined;

/** The operations in a list that may still be growing. Only whole ones count. */
function opsOf(content: string): SceneOp[] | undefined {
  const source = content.trim().replace(/^\[/, '');
  if (source === content.trim()) return undefined;
  // From the end, the first closing brace that leaves a list that can be read.
  for (let at = source.lastIndexOf('}'), tries = 0; at >= 0 && tries < 40; tries++) {
    try {
      const value = JSON.parse(`[${source.slice(0, at + 1)}]`) as unknown[];
      return value.filter((op): op is SceneOp => !!op && typeof (op as SceneOp).op === 'string');
    } catch {
      at = source.lastIndexOf('}', at - 1);
    }
  }
  return [];
}

/** What was not done, in words for the person and the agent. Empty when everything was. */
export const skippedNote = (skipped: readonly string[]): string =>
  skipped.length
    ? `Not done: ${skipped.slice(0, 8).join('; ')}${skipped.length > 8 ? `; and ${skipped.length - 8} more` : ''}.`
    : '';

/** Undefined when the content holds no list of operations. */
export function writtenScene(
  kind: SceneKind,
  content: string,
  measure?: Measure,
  /** What this file replaces. Pictures of it that are named again stay. */
  previous?: Scene,
): { scene: Scene; skipped: string[] } | undefined {
  const ops = opsOf(content);
  if (!ops) return undefined;
  const { scene, skipped } = applySceneOps(
    blankScene(kind),
    ops.slice(0, 300),
    measure,
    previous?.pages.flatMap(({ items }) => items),
  );
  return { scene, skipped };
}
