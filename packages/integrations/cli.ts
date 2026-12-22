import { startServer } from './server.js';
const runtime = await startServer();
console.log(`Maxelle integrations listening on ${runtime.address.address}:${runtime.address.port}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    runtime.close().catch(() => {
      process.exitCode = 1;
    });
  });
