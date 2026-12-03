// https://docs.expo.dev/guides/using-eslint/
const fs = require('fs');
const path = require('path');
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

const localRulesPath = path.join(__dirname, 'eslint-rules', 'react-safety', 'index.js');
const reactSafety = fs.existsSync(localRulesPath) ? require(localRulesPath) : null;

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/**', 'src/vendor/**', 'tests/**', 'eslint-rules/**'],
  },
  {
    files: ['**/*.{ts,tsx}'],
    linterOptions: {
      noInlineConfig: true,
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: __dirname,
      },
    },
    ...(reactSafety ? { plugins: { local: reactSafety } } : {}),
    rules: {
      'react-hooks/exhaustive-deps': 'error',
      ...(reactSafety
        ? {
            'local/no-eslint-disable': 'error',
            'local/effect-async-cleanup': 'warn',
            'local/async-start-needs-guard': 'warn',
            'local/prefer-sync-external-store': 'warn',
            'local/no-effect-store-bridge': 'warn',
            'local/no-hack-timeout': 'warn',
          }
        : {}),
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'CallExpression[callee.name="useSyncExternalStore"] > :first-child:matches(ArrowFunctionExpression, FunctionExpression)',
          message:
            'Define the subscribe function outside the component (module scope) or memoize it; an inline subscribe forces React to unsubscribe/resubscribe on every render.',
        },
        {
          selector:
            'CallExpression[callee.name=/^use(Manual|Pan|Tap|Pinch|Fling|LongPress|Rotation|Hover|Native)Gesture$/] > ObjectExpression:first-child',
          message:
            'Memoize RNGH v3 gesture config with useMemo; an inline object literal re-registers the native gesture handler on every render.',
        },
        {
          selector:
            'CallExpression[callee.name="useStyles"] > :first-child:matches(ArrowFunctionExpression, FunctionExpression)',
          message:
            'Pass a module-level style factory to useStyles; an inline function misses the WeakMap cache on every render.',
        },
      ],
    },
  },
  {
    // Synchronous lazy require for native audio module absent in Expo Go
    files: ['src/lib/audioOutput.ts'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
]);
