import { access, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ToolError } from './contracts.js';

const two = (value: number) => String(value).padStart(2, '0');
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const outside = 'Pictures can be saved only in the folders of the user, such as Desktop.';

/** A new file in a folder of the user. It never replaces one and never lands in a hidden folder. */
export async function pictureFile(
  folder: string,
  name: string,
  { home = homedir(), now = new Date() } = {},
): Promise<string> {
  const base = await realpath(home);
  const asked = folder.trim().replace(/^~(?=$|[\\/])/, home);
  const wanted = isAbsolute(asked) ? asked : join(home, asked || 'Desktop');
  const parts = relative(home, wanted).split(sep);
  if (isAbsolute(relative(home, wanted)) || parts.some((part) => part.startsWith('.')))
    throw new ToolError(outside);
  // Checked before anything is created, because a folder on the way can lead elsewhere.
  let real = base;
  for (const part of parts.filter(Boolean)) {
    const next = join(real, part);
    real = (await exists(next)) ? await realpath(next) : next;
    const inside = relative(base, real);
    if (isAbsolute(inside) || inside.split(sep).some((step) => step.startsWith('.')))
      throw new ToolError(outside);
  }
  // On a Mac the system folder with settings and data of apps lives there too.
  if (process.platform === 'darwin' && relative(base, real).split(sep)[0] === 'Library')
    throw new ToolError(outside);
  await mkdir(real, { recursive: true });
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const title =
    name
      .replace(/\.(?:png|jpe?g)$/i, '')
       
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[. ]+|[. ]+$/g, '')
      .slice(0, 80) || `Screenshot ${day} ${two(now.getHours())}.${two(now.getMinutes())}`;
  for (let copy = 1; copy < 500; copy++) {
    const path = join(real, title + (copy > 1 ? ` ${copy}` : '') + '.png');
    if (!(await exists(path))) return path;
  }
  throw new ToolError('There are too many files with this name.');
}
