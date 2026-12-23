import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
/** The same ranges, for the firewall of the sandbox. */
export const privateSubnets = [
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.168.0.0/16',
];

const global = new BlockList();
global.addSubnet('2000::', 3, 'ipv6');
// Documentation, Teredo and 6to4 can all stand for some other address.
const special = new BlockList();
special.addSubnet('2001:db8::', 32, 'ipv6');
special.addSubnet('2001::', 32, 'ipv6');
special.addSubnet('2002::', 16, 'ipv6');
const mapped = new BlockList();
mapped.addSubnet('::ffff:0:0', 96, 'ipv6');

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family !== 6 || address.includes('%')) return true;
  // IPv4 rules also match the IPv4 address inside a mapped one.
  if (mapped.check(address, 'ipv6')) return blocked.check(address, 'ipv6');
  return !global.check(address, 'ipv6') || special.check(address, 'ipv6');
}

const localName = /(^|\.)(localhost|local|internal|home\.arpa)\.?$/i;

/** Why this address may not be opened. Names are checked again when the proxy resolves them. */
export function refusedUrl(value: string): string | undefined {
  if (value === 'about:blank') return undefined;
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol))
    return 'Only http and https addresses can be opened.';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (localName.test(host) || (isIP(host) && isPrivateAddress(host)))
    return 'Addresses inside the computer or a private network are not opened.';
  return undefined;
}
