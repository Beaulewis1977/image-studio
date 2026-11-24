// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

export default tseslint.config(
  {
    ignores: ['out', 'dist', 'release', 'node_modules', 'fixtures', '.fixtures-data', 'docs']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ]
    }
  },
  {
    files: [
      'src/main/**/*.ts',
      'src/preload/**/*.ts',
      'tools/**/*.{ts,mjs}',
      'scripts/**/*.{js,mjs}',
      '*.config.{js,ts}',
      'tests/**/*.ts'
    ],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    // The phone companion's service worker (plain JS, served as is).
    files: ['src/renderer/public/sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } }
  },
  {
    // CommonJS hooks electron-builder loads (scripts/check-asar.cjs).
    files: ['scripts/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }]
    }
  },
  {
    // No OpenAI-specific code outside the OpenAI provider (CLAUDE.md,
    // Providers): chat, sessions, the library, costs and the window use only
    // the common provider types. The entry point (src/main/index.ts) is where
    // providers are put together, so it may import them.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/main/providers/openai/**', 'src/main/index.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/providers/openai',
                '**/providers/openai/*',
                '**/fake-provider-b/*',
                '**/fake-openai/*'
              ],
              message:
                'Only the OpenAI provider (and the app’s entry point) may use OpenAI-specific code, and only tests and the entry point load the fakes. Use the common provider types (src/shared/providers/types.ts, src/main/providers/types.ts).'
            }
          ]
        }
      ]
    }
  },
  {
    // Hard rule 3: the main process reaches the network only through fetch,
    // which the allow-list guards (src/main/core/net-guard.ts). Node's and
    // Electron's other network modules would go around it. The phone
    // companion's local server (127.0.0.1 only) is the one exception.
    files: ['src/main/**/*.ts', 'src/preload/**/*.ts'],
    ignores: ['src/main/phone/server.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportDeclaration[source.value=/^(node:)?(http|https|http2|net|tls|dgram)$/], ImportExpression[source.value=/^(node:)?(http|https|http2|net|tls|dgram)$/]',
          message:
            'Network access goes through fetch only, so the allow-list sees it (CLAUDE.md hard rule 3).'
        },
        {
          selector:
            "ImportDeclaration[source.value='electron'] ImportSpecifier[imported.name='net']",
          message:
            'Electron’s net module goes around the allow-list: use fetch (CLAUDE.md hard rule 3).'
        }
      ]
    }
  },
  {
    // shadcn-style primitives export their variant helpers next to the component.
    files: ['src/renderer/src/components/ui/**/*.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' }
  }
)
