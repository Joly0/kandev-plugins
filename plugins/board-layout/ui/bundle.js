// kandev removes a plugin's stylesheet unless the plugin registers itself.
window.registerKandevPlugin("joly0-board-layout", {
  // kandev has no default theme setting. If this browser never chose a theme and
  // Berry is installed, choose it once, light or dark like the device.
  async initialize() {
    try {
      if (localStorage.getItem("theme")) return;
      const list = await (await fetch("/api/plugins")).json();
      if (!(list.plugins ?? list).some((p) => p.id === "joly0-berry" && p.status === "active")) return;
      if (localStorage.getItem("theme")) return;
      const dark = matchMedia("(prefers-color-scheme: dark)").matches;
      localStorage.setItem("theme", `theme:joly0-berry/${dark ? "dark" : "light"}`);
      location.reload(); // kandev reads the choice only when the page loads
    } catch {
      // Without storage or a plugin list, kandev keeps its own theme.
    }
  },
});
