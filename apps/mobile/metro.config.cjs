const { existsSync } = require('node:fs');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '../..');
const config = getDefaultConfig(__dirname);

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
