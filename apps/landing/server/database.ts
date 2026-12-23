import { rootCertificates } from 'node:tls';

/**
 * TLS with a verified certificate for every database that is not on this computer. Supabase signs
 * with its own root, which `ca` holds as PEM text. Settings in the address would override this, so
 * they are dropped from it.
 */
export function connection(address: string, ca = process.env.DATABASE_CA) {
  const url = new URL(address);
  for (const name of [...url.searchParams.keys()])
    if (name.startsWith('ssl')) url.searchParams.delete(name);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return {
    connectionString: url.href,
    ssl: local
      ? false
      : {
          rejectUnauthorized: true,
          ...(ca ? { ca: [...rootCertificates, ca.replaceAll('\\n', '\n')] } : {}),
        },
  };
}
