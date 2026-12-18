const { withAppBuildGradle } = require("expo/config-plugins");

module.exports = (config) =>
  withAppBuildGradle(config, (config) => {
    const rule =
      'android.buildTypes.release.proguardFile(rootProject.file("../native/work-database.pro"))';
    if (!config.modResults.contents.includes(rule)) {
      config.modResults.contents += "\n" + rule + "\n";
    }
    return config;
  });
