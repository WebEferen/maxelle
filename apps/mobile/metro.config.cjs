const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '../..');
const config = getDefaultConfig(__dirname);

// The page the documents are edited in is made from the editors of the desktop before every bundle,
// also on the build service, which has nothing that is not in the repository.
execFileSync(
  process.execPath,
  ['--experimental-strip-types', path.join(root, 'scripts/build-phone-editor.ts')],
  { stdio: ['ignore', 'ignore', 'inherit'] },
);
config.resolver.assetExts.push('html');

// The shared packages are read from source, and their imports name the compiled .js files.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === '@maxelle/core')
    return context.resolveRequest(context, path.join(root, 'packages/core/index.ts'), platform);
  const origin = context.originModulePath;
  if (
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    !origin.includes(`${path.sep}node_modules${path.sep}`)
  ) {
    const source = path.resolve(path.dirname(origin), moduleName.slice(0, -3) + '.ts');
    if (existsSync(source)) return context.resolveRequest(context, source, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
