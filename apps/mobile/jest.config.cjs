const path = require('node:path');

// Screens only. The logic in src/logic is tested by the root `node --test` run.
module.exports = {
  preset: 'jest-expo',
  roots: ['<rootDir>/tests'],
  // The first screen of a file compiles the whole app, which a busy machine does slowly.
  testTimeout: 30_000,
  testMatch: ['**/*.test.tsx'],
  setupFiles: ['<rootDir>/tests/setup.js'],
  setupFilesAfterEnv: ['<rootDir>/tests/patience.js'],
  resolver: 'react-native-reanimated/jest/resolver',
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|react-native-gesture-handler|react-native-reanimated|react-native-webview|react-native-worklets|@react-native(-community)?|expo(nent)?(-[a-z-]+)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-native-svg|standard-navigation|@noble/.*|@maxelle/.*)/)',
  ],
  moduleNameMapper: {
    '^@maxelle/core$': path.join(__dirname, '../../packages/core/index.ts'),
    '\\.html$': '<rootDir>/tests/page.js',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
