/** What the sandbox needs once. The script writes it into the base snapshot. */
export const home = '/vercel/sandbox';
export const playwright = '1.66.1';

export const installed = `test -x ${home}/chromium && command -v xvfb-run >/dev/null`;
export const install = [
  `mkdir -p ${home} && cd ${home}`,
  'test -f package.json || npm init -y >/dev/null',
  `npm i --no-audit --no-fund playwright@${playwright}`,
  'npx playwright install --with-deps --no-shell chromium',
  '(command -v xvfb-run || sudo apt-get install -y xvfb)',
  `ln -sf "$(find "$HOME/.cache/ms-playwright" -maxdepth 3 -type f -name chrome | head -1)" ${home}/chromium`,
  installed,
].join(' && ');
