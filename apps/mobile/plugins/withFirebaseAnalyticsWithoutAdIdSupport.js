const { withPodfile } = require('expo/config-plugins');

const FLAG = '$RNFirebaseAnalyticsWithoutAdIdSupport = true';

/** Keep Firebase Analytics' iOS build free of the advertising ID support pod. */
module.exports = function withFirebaseAnalyticsWithoutAdIdSupport(config) {
  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (!contents.includes(FLAG)) {
      modConfig.modResults.contents = `${FLAG}\n${contents}`;
    }
    return modConfig;
  });
};
