const own = ['maxelle', 'mira', 'niko'];
const shapes = ['shape-a', 'shape-b', 'shape-c', 'shape-d', 'shape-e', 'shape-f'] as const;
/** Every picture an agent can have. */
export const agentShapes: readonly string[] = [...own, ...shapes];

/** The picture of an agent follows from its id, so every device shows the same one. */
export function agentShape(id: string): string {
  if (own.includes(id)) return id;
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return shapes[(hash >>> 0) % shapes.length]!;
}
