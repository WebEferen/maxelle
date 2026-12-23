/**
 * Makes the base snapshot of the cloud computer and prints its id for COMPUTER_SNAPSHOT.
 * Run it where the Vercel CLI is signed in and the folder is linked to the project.
 */
import { Sandbox } from '@vercel/sandbox';
import { install } from '../packages/cloud-computer/install.ts';

const box = await Sandbox.create({
  region: 'fra1',
  resources: { vcpus: 2 },
  persistent: false,
  timeout: 10 * 60_000,
  tags: { purpose: 'computer-image' },
});
try {
  const { exitCode } = await box.runCommand({
    cmd: 'bash',
    args: ['-lc', install],
    stdout: process.stdout,
    stderr: process.stderr,
  });
  if (exitCode !== 0) throw new Error('Installing did not work.');
  const snapshot = await box.snapshot({ expiration: 0 });
  console.log('COMPUTER_SNAPSHOT=' + snapshot.snapshotId);
} finally {
  await box.delete().catch(() => {});
}
