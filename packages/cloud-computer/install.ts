/** What the sandbox needs once. The script writes it into the base snapshot. */
export const home = '/vercel/sandbox';
export const playwright = '1.66.1';
/** The apps run as this user, away from the browser's sign-ins and the key of the session. */
export const person = 'maxelle';

const packages = [
  'xvfb x11-utils x11-xserver-utils xdotool ffmpeg dbus-x11 hsetroot',
  'at-spi2-core python3-gi gir1.2-atspi-2.0 bubblewrap libglib2.0-bin xdg-utils',
  'xfwm4 tint2 greybird-gtk-theme papirus-icon-theme fonts-inter fonts-noto-core fonts-noto-color-emoji',
  'thunar mousepad atril ristretto galculator',
  'libreoffice-writer libreoffice-calc libreoffice-impress libreoffice-gtk3',
].join(' ');

/** Goes up when the list above changes, so computers that exist already get the rest. */
const marker = `${home}/.desktop-1`;
export const installed = `test -x ${home}/chromium && test -e ${marker}`;
export const install = [
  'export DEBIAN_FRONTEND=noninteractive',
  `mkdir -p ${home} && cd ${home}`,
  'test -f package.json || npm init -y >/dev/null',
  `npm i --no-audit --no-fund playwright@${playwright}`,
  'npx playwright install --with-deps --no-shell chromium',
  'sudo apt-get update -qq',
  `sudo -E apt-get install -y --no-install-recommends ${packages}`,
  // Icons are read in a sandbox of their own, which needs this here.
  'sudo chmod u+s "$(command -v bwrap)"',
  `(id ${person} >/dev/null 2>&1 || sudo useradd -m -s /bin/bash ${person})`,
  `sudo chmod 755 /home/${person}`,
  `sudo install -d -o ${person} -g "$(id -gn)" -m 2775 /home/${person}/Downloads`,
  `ln -sf "$(find "$HOME/.cache/ms-playwright" -maxdepth 3 -type f -name chrome | head -1)" ${home}/chromium`,
  `touch ${marker}`,
  installed,
].join(' && ');

/** The worker needs the browser only as the place where the app runs, without any desktop. */
export const workerInstalled = `test -e ${home}/.worker-1`;
export const workerInstall = [
  `mkdir -p ${home} && cd ${home}`,
  'test -f package.json || npm init -y >/dev/null',
  `npm i --no-audit --no-fund playwright-core@${playwright}`,
  'npx playwright-core install --with-deps --only-shell chromium',
  `touch ${home}/.worker-1`,
].join(' && ');
