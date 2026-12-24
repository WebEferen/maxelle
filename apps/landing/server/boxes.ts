import { APIError, Sandbox } from '@vercel/sandbox';
import { privateSubnets } from '../../../packages/cloud-computer/address.ts';
import { home, install, installed } from '../../../packages/cloud-computer/install.ts';
import { phonesFile, programPort } from '../../../packages/cloud-computer/protocol.ts';
import type { Boxes } from './computer.ts';

const day = 24 * 60 * 60_000;
/** On the sandbox itself, so it holds while the sandbox is off. */
const forgetTag = 'forget-phones';
/** The browser may go anywhere public. Private ranges are closed below it as well. */
export const networkPolicy = { allow: ['*'], subnets: { deny: privateSubnets } };

export interface BoxOptions {
  program(): Promise<Buffer>;
  /** A snapshot with everything installed. Without it, or when it is gone, the first start installs. */
  snapshot?: string | undefined;
  tags?: Record<string, string>;
  /** Added to the program's environment. */
  env?: Record<string, string>;
}

const missing = (error: unknown) => error instanceof APIError && error.response.status === 404;

export function vercelBoxes({
  program,
  snapshot,
  tags = { purpose: 'computer' },
  env: extra = {},
}: BoxOptions): Boxes {
  const find = (name: string) =>
    Sandbox.get({ name, resume: false }).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });

  function create(name: string, timeout: number) {
    const settings = {
      name,
      region: 'fra1' as const,
      resources: { vcpus: 2 },
      ports: [programPort],
      timeout,
      persistent: true,
      keepLastSnapshots: { count: 1, deleteEvicted: true },
      // Sign-ins are gone after a month without use.
      snapshotExpiration: 30 * day,
      networkPolicy,
      tags,
    };
    if (!snapshot) return Sandbox.create(settings);
    return Sandbox.create({
      ...settings,
      source: { type: 'snapshot', snapshotId: snapshot },
    }).catch(() => Sandbox.create(settings));
  }

  async function shell(box: Sandbox, script: string) {
    const { exitCode } = await box.runCommand({ cmd: 'bash', args: ['-lc', script] });
    return exitCode === 0;
  }

  return {
    async open(name, env, ms) {
      const timeout = Math.max(30_000, Math.round(ms));
      let box = await find(name);
      // Whatever still runs belongs to a session that is over.
      if (box?.status === 'running') await box.stop();
      if (box) await box.update({ timeout, networkPolicy, ports: [programPort] });
      else box = await create(name, timeout);
      const marked = box.tags?.[forgetTag] !== undefined;
      if (marked && !(await shell(box, `rm -f ${home}/${phonesFile}`)))
        throw new Error('The permissions of phones could not be cleared.');
      if (marked) await box.update({ tags });
      if (!(await shell(box, installed)) && !(await shell(box, install)))
        throw new Error('The sandbox could not be set up.');
      const { MAXELLE_SECRET: secret, ...rest } = { ...extra, ...env };
      await box.writeFiles([
        { path: home + '/computer.mjs', content: await program() },
        { path: home + '/key', content: secret ?? '', mode: 0o600 },
      ]);
      await box.runCommand({
        cmd: 'bash',
        args: ['-lc', 'exec node computer.mjs > computer.log 2>&1'],
        cwd: home,
        env: rest,
        detached: true,
      });
      const url = box.domain(programPort);
      for (let tries = 0; tries < 80; tries++) {
        if (await this.alive(url)) return url;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error('The program in the sandbox did not answer.');
    },
    async extend(name, until) {
      const box = await find(name);
      if (box?.status !== 'running' || !box.expiresAt) return;
      const more = until.getTime() - box.expiresAt.getTime();
      if (more > 1000) await box.extendTimeout(more);
    },
    async alive(url) {
      const answer = await fetch(url + '/health', { signal: AbortSignal.timeout(5000) }).catch(
        () => undefined,
      );
      return answer?.ok === true;
    },
    async forgetPhones(name) {
      const box = await find(name);
      await box?.update({ tags: { ...tags, [forgetTag]: '1' } });
    },
    async stop(name) {
      const box = await find(name);
      if (box?.status !== 'running') return;
      await shell(box, 'pkill -TERM -f "^node computer.mjs" && sleep 2; true').catch(() => {});
      await box.stop();
    },
    async remove(name) {
      const box = await find(name);
      await box?.delete({ deleteOrphanSnapshots: true }).catch((error: unknown) => {
        if (!missing(error)) throw error;
      });
    },
  };
}
