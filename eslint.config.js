// Flat ESLint config (ESLint 9). Two environments: the extension host (Node,
// CommonJS) and the webview renderer (browser globals, classic script).
const js = require('@eslint/js');

const nodeGlobals = {
  require: 'readonly',
  module: 'writable',
  exports: 'writable',
  process: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  setTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
};

module.exports = [
  { ignores: ['node_modules/**', '*.vsix', 'media/vendor/**'] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: {
      // caught errors are often intentionally ignored (with a comment); empty
      // catch blocks are guarded by no-empty already.
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
    },
  },
  {
    files: ['media/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        document: 'readonly',
        window: 'readonly',
        acquireVsCodeApi: 'readonly',
        setTimeout: 'readonly',
        console: 'readonly',
        CSS: 'readonly',
      },
    },
  },
  {
    // Mission Control: three.js arrives as a global from media/vendor, and the
    // layout module doubles as CommonJS for the unit tests.
    files: ['media/mission*.js'],
    languageOptions: {
      globals: {
        requestAnimationFrame: 'readonly',
        fetch: 'readonly',
        setInterval: 'readonly',
        clearTimeout: 'readonly',
        module: 'writable',
      },
    },
  },
  {
    files: ['scripts/three-entry.js'],
    languageOptions: { sourceType: 'module' },
  },
];
