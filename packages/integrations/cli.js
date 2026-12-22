import { startServer } from './server.js';
const runtime = await startServer();
console.log(`Jinx integrations listening on ${runtime.address.address}:${runtime.address.port}`);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    runtime.close().catch(() => {
      process.exitCode = 1;
    });
  });
