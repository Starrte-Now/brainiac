// Runs before the first paint, so a page never flashes the other background. src/theme.ts writes the choice; without
// one, the device's own setting decides.
(() => {
  let theme;
  try {
    theme = localStorage.getItem("kipi:theme");
  } catch {}
  if (theme === "white" || (!theme && matchMedia("(prefers-color-scheme: light)").matches)) {
    document.documentElement.dataset.theme = "white";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#f6f1e6");
  }
  // The extension's own window has no bar, so the app's frame in index.html isn't drawn there (styles.css).
  if (location.pathname === "/fill") document.documentElement.dataset.bare = "";
})();
