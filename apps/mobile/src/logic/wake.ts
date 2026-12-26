/** Whether a push says that work on the lock screen is over. Nothing where it is not our push. */
export function readWake(payload: unknown): { over: boolean } | undefined {
  const { data } = (payload ?? {}) as { data?: { dataString?: unknown } };
  if (typeof data?.dataString !== 'string') return undefined;
  try {
    const said = JSON.parse(data.dataString) as Record<string, unknown> | null;
    if (said?.quiet !== true && said?.notice !== true) return undefined;
    return { over: said.quiet === true && said.over === true };
  } catch {
    return undefined;
  }
}
