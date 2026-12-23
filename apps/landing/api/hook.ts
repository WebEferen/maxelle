import { leaveHook } from '../../../packages/sync/hooks.ts';
import { open } from '../server/http.ts';

/** `/hooks/<address>` on the site. Other services post here without an account. */
export const POST = open(async (sql, request) =>
  leaveHook(
    sql,
    new URL(request.url).searchParams.get('box') ?? '',
    request.headers,
    new Uint8Array(await request.arrayBuffer()),
  ),
);
