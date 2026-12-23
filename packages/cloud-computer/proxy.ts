import { lookup } from 'node:dns/promises';
import { createServer, request, type Server } from 'node:http';
import { connect, isIP } from 'node:net';
import { isPrivateAddress, refusedUrl } from './address.js';

export type Resolve = (host: string) => Promise<string[]>;
const resolveAll: Resolve = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

/**
 * All traffic of the browser goes through here: redirects, scripts and frames too. The name is
 * resolved once and the connection goes to that same address, so it cannot change in between.
 */
export function filteringProxy(resolve: Resolve = resolveAll): Server {
  async function target(url: string): Promise<{ host: string; port: number; ip: string }> {
    const refused = refusedUrl(url);
    const parsed = URL.parse(url);
    if (refused || !parsed) throw new Error(refused);
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    const all = isIP(host) ? [host] : await resolve(host);
    if (!all[0] || all.some(isPrivateAddress)) throw new Error('private');
    return { host: parsed.host, port: Number(parsed.port) || 0, ip: all[0] };
  }

  const server = createServer((incoming, response) => {
    const url = incoming.url ?? '';
    target(url.startsWith('http://') ? url : '')
      .then(({ host, port, ip }) => {
        const { pathname, search } = new URL(url);
        const headers: Record<string, string | string[] | undefined> = {
          ...incoming.headers,
          host,
        };
        delete headers['proxy-connection'];
        const outgoing = request(
          {
            host: ip,
            port: port || 80,
            method: incoming.method,
            path: pathname + search,
            headers,
          },
          (answer) => {
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          },
        );
        outgoing.on('error', () => response.destroy());
        incoming.pipe(outgoing);
      })
      .catch(() => response.writeHead(403).end('This address is not opened.'));
  });
  server.on('connect', (incoming, socket, head) => {
    socket.on('error', () => socket.destroy());
    target('https://' + (incoming.url ?? ''))
      .then(({ port, ip }) => {
        const upstream = connect({ host: ip, port: port || 443 }, () => {
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          upstream.write(head);
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('close', () => upstream.destroy());
      })
      .catch(() => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
  });
  return server;
}
