// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

/** Node modules that reach the network without fetch (an esquery regex; `.` stands for the `/`). */
const NET_MODULES = '/^(node:)?(http|https|http2|net|tls|dgram|dns)(.promises)?$|^undici$/'

/** Vitest's node project (vitest.config.ts): every test file under tests/ but the browser ones. */
const NODE_TESTS = 'tests/**/*.test.ts'
const BROWSER_TESTS = 'tests/**/*.browser.test.ts'

/** Node's promise timers: sleeps, whatever they're called (an esquery regex; `.` stands for the `/`). */
const SLEEP_MODULE = '/^(node:)?timers.promises$/'

/**
 * Tests wait for events, not the clock (1.8.4). A node test waits with
 * until() from tests/until.ts, on the change it's waiting for; never with
 * vi.waitFor, vi.waitUntil or expect.poll (they give up after 1 s, or another
 * set time, so a busy machine fails them) and never with a sleep. These are
 * the usual forms (dotted or with a string key; setTimeout bare or on
 * globalThis; node:timers/promises imported in any way), not every alias.
 * Where the clock is what's being tested, or a limit is kept on purpose, the
 * line says so: `// eslint-disable-next-line no-restricted-syntax -- <the reason>`.
 */
const CLOCK_WAITS = [
  {
    selector:
      "CallExpression[callee.object.name='vi']:matches([callee.property.name=/^(waitFor|waitUntil)$/], [callee.property.value=/^(waitFor|waitUntil)$/])",
    message:
      'Wait for the event with until() (tests/until.ts), not vi.waitFor or vi.waitUntil (they give up after a set time).'
  },
  {
    selector:
      "CallExpression[callee.object.name='expect']:matches([callee.property.name='poll'], [callee.property.value='poll'])",
    message:
      'Wait for the event with until() (tests/until.ts), not expect.poll (it gives up after a set time).'
  },
  {
    selector:
      "NewExpression[callee.name='Promise'] CallExpression:matches([callee.name='setTimeout'], [callee.property.name='setTimeout'], [callee.property.value='setTimeout'])",
    message:
      'Wait for what the sleep was for (until(), a hold the test lets go, or the end of the work), not for a time.'
  },
  {
    selector: [
      `ImportDeclaration[source.value=${SLEEP_MODULE}]`,
      `ImportExpression[source.value=${SLEEP_MODULE}]`,
      `CallExpression[callee.name='require'][arguments.0.value=${SLEEP_MODULE}]`
    ].join(', '),
    message:
      'Wait for what the sleep was for (until(), a hold the test lets go, or the end of the work), not a timer from node:timers/promises.'
  }
]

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
    // Node tests: exactly the files Vitest's node project runs (its include
    // and exclude, vitest.config.ts). tests/clock-guard.test.ts checks that.
    files: [NODE_TESTS],
    ignores: [BROWSER_TESTS],
    rules: { 'no-restricted-syntax': ['error', ...CLOCK_WAITS] }
  },
  {
    // The helpers those tests load: every other .ts under tests/, but the
    // browser tests' own (tests/browser/, run in or around the page).
    files: ['tests/**/*.ts'],
    ignores: [NODE_TESTS, 'tests/browser/**'],
    rules: { 'no-restricted-syntax': ['error', ...CLOCK_WAITS] }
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
          // Static and dynamic imports and require(), with or without
          // `node:` and `/promises` (dns too: a lookup is network traffic).
          selector: [
            `ImportDeclaration[source.value=${NET_MODULES}]`,
            `ImportExpression[source.value=${NET_MODULES}]`,
            `CallExpression[callee.name='require'][arguments.0.value=${NET_MODULES}]`
          ].join(', '),
          message:
            'Network access goes through fetch only, so the allow-list sees it (CLAUDE.md hard rule 3).'
        },
        {
          selector:
            "ImportDeclaration[source.value='electron'] ImportSpecifier[imported.name='net']",
          message:
            'Electron’s net module goes around the allow-list: use fetch (CLAUDE.md hard rule 3).'
        },
        {
          // Named imports only, so the `net` check above sees every use.
          selector: [
            "ImportDeclaration[source.value='electron'] ImportNamespaceSpecifier",
            "ImportDeclaration[source.value='electron'] ImportDefaultSpecifier",
            "ImportExpression[source.value='electron']",
            "CallExpression[callee.name='require'][arguments.0.value='electron']"
          ].join(', '),
          message:
            'Import from electron by name (import { app } from …), so the network checks can see what is used (CLAUDE.md hard rule 3).'
        },
        {
          // Any other object's fetch (session.fetch, net.fetch…) goes around
          // the guarded global one: called, read (`.fetch.bind(…)`,
          // `const f = ses.fetch`), by a computed key (`ses['fetch']`,
          // `` ses[`fetch`] ``) or destructured (`const { fetch } = ses`).
          // Only globalThis.fetch and a class's own this.fetch are fine.
          selector: [
            "MemberExpression[computed=false][property.name='fetch']:not([object.type='ThisExpression']):not([object.name='globalThis'])",
            "MemberExpression[computed=true][property.value='fetch']",
            "MemberExpression[computed=true][property.type='TemplateLiteral'][property.quasis.0.value.cooked='fetch']",
            "ObjectPattern > Property[key.name='fetch']",
            "ObjectPattern > Property[key.value='fetch']"
          ].join(', '),
          message:
            'Use the global fetch (guarded by the allow-list), not another object’s fetch (CLAUDE.md hard rule 3).'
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
