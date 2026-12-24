import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig([
  {
    files: [
      'apps/desktop/{bridge,ui}/**/*.ts',
      'packages/*/*.ts',
      'packages/integrations/connectors/*.ts',
      'packages/providers/assistants/*.ts',
      'scripts/*.ts',
      'tests/**/*.ts',
      'apps/landing/*.ts',
      'apps/mobile/{src,tests}/**/*.{ts,tsx}',
      'apps/mobile/editor/*.ts',
    ],
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Metro takes images through require().
    files: ['apps/mobile/src/**/*.tsx'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['packages/core/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@maxelle/*',
                '!@maxelle/emotion',
                'node:*',
                '../*',
                'openai',
                'ollama',
                '@anthropic-ai/*',
                '@openai/*',
                '@modelcontextprotocol/*',
              ],
              message: 'Keep domain logic portable. Pass platform data through a typed contract.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/desktop/ui/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:*',
                'openai',
                'ollama',
                '@anthropic-ai/*',
                '@openai/*',
                '@modelcontextprotocol/*',
                '@maxelle/runtime',
                '@maxelle/providers/api',
                '@maxelle/providers/agents',
              ],
              message: 'Call the platform bridge for privileged operations.',
            },
          ],
        },
      ],
    },
  },
]);
