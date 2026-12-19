const { withAppBuildGradle } = require("expo/config-plugins");

module.exports = (config) =>
  withAppBuildGradle(config, (config) => {
    const rule =
      'android.buildTypes.release.proguardFile(rootProject.file("../plugins/work-database.pro"))';
    const staleRule =
      'android.buildTypes.release.proguardFile(rootProject.file("../native/work-database.pro"))';
    config.modResults.contents = config.modResults.contents.replace(staleRule, rule);
    if (!config.modResults.contents.includes(rule)) {
      config.modResults.contents += "\n" + rule + "\n";
    }
    return config;
  });
