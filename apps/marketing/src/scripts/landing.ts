import { startLens } from "./lens.ts";
import { one } from "./math.ts";
import { startPlans } from "./plans.ts";
import { startSearch } from "./search.ts";
import { startStory } from "./story.ts";
import { startTheme } from "./theme.ts";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
document.documentElement.classList.toggle("calm", still);

startTheme(still);

let changed = () => {};
const lens = startLens(still, () => changed());
const plans = startPlans(still);
const story = startStory(still, () => {
  lens.onScroll();
  plans.onScroll();
});
changed = story.changed;
startSearch(still, story.changed);

const nav = one(".lnav");
const shade = () => nav.classList.toggle("on", scrollY > 24);
addEventListener("scroll", shade, { passive: true });
shade();
