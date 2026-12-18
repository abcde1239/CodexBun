const { withAndroidStyles } = require("expo/config-plugins");

// Android 12+ uses the app icon when no splash drawable is supplied.
const splashItems = {
  "android:windowBackground": "?android:attr/colorBackground",
  "android:windowSplashScreenBackground": "?android:attr/colorBackground",
  "android:windowSplashScreenAnimatedIcon": "@android:color/transparent",
};

module.exports = (config) =>
  withAndroidStyles(config, (config) => {
    const styles = (config.modResults.resources.style ??= []);
    let splash = styles.find(({ $ }) => $.name === "Theme.App.SplashScreen");
    if (!splash) {
      splash = { $: { name: "Theme.App.SplashScreen", parent: "AppTheme" } };
      styles.push(splash);
    }
    const existing = (splash.item ?? []).filter(({ $ }) => !Object.hasOwn(splashItems, $.name));
    splash.item = [
      ...existing,
      ...Object.entries(splashItems).map(([name, value]) => ({ $: { name }, _: value })),
    ];
    return config;
  });
