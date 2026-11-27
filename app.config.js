/**
 * Dynamic Expo config layered on top of app.json.
 *
 * google-services.json (native Firebase config) is NOT committed to git. On EAS Build it is
 * provided as the secret file environment variable GOOGLE_SERVICES_JSON (EAS sets it to the path
 * of the uploaded file). Locally, the file in the project root is used.
 * https://docs.expo.dev/eas/environment-variables/#file-environment-variables
 */
module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? config.android?.googleServicesFile,
  },
});
