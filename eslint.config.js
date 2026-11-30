// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    // invoice-web/ is the separate GST invoice website (plain browser JavaScript)
    ignores: ['dist/*', 'invoice-web/*'],
  },
]);
