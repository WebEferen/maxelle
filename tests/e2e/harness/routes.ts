import { readFileSync } from 'node:fs';

export const routeList = readFileSync(
  new URL('../../../../apps/desktop/routes.txt', import.meta.url),
  'utf8',
)
  .split('\n')
  .filter((line) => line && !line.startsWith('#'));

const holders: Record<string, RegExp> = {
  '{id}': /^(\{\}|[a-z0-9][a-z0-9_-]{0,62})$/,
  '{assistant}': /^(\{\}|hermes|openclaw)$/,
};
const part = (listed: string, given: string | undefined) =>
  holders[listed]?.test(given ?? '') ?? listed === given;

/** `{}` in the path stands for a value that is only known while the app runs. */
export function routeListed(method: string, path: string): boolean {
  const given = path.split('/');
  return routeList.some((line) => {
    const [verb, listed] = line.split(' ');
    const parts = listed!.split('/');
    return (
      verb === method &&
      parts.length === given.length &&
      parts.every((one, i) => part(one, given[i]))
    );
  });
}
