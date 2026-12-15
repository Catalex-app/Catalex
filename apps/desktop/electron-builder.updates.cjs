// Shared by signed packaging and the isolated ad-hoc updater smoke test.
module.exports = {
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
