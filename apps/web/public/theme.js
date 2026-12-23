// Runs before the first paint, so a page never flashes the other background (src/theme.ts writes the choice).
try {
  if (localStorage.getItem("kipi:theme") === "paper") document.documentElement.dataset.theme = "paper";
} catch {}
