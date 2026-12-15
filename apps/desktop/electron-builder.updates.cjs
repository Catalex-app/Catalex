// Shared by signed packaging and the isolated ad-hoc updater smoke test.
module.exports = {
  // The app picks the release and its channel itself, so every build,
  // beta or stable, publishes the same latest-mac.yml.
  detectUpdateChannel: false,
  publish: {
    provider: "generic",
    url: "https://github.com/Catalex-app/Catalex/releases/latest/download/",
  },
  mac: {
    target: ["dmg", "zip"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder expands these macros.
    artifactName: "Catalex-${version}-${arch}.${ext}",
  },
};
