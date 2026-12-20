# Assets

The Kipi brand: the mark, favicons and app icons. Names follow T3 Code's `assets/` folder.

- `logo.svg`: the app icon (white mark on black). Keep this name and place: T3 Code finds a project's
  icon by looking for `assets/logo.svg`, so moving it drops our icon from the T3 sidebar.
- `kipi-mark*.svg`: unsuffixed files fill with `currentColor`; `-black` and `-white` are fixed for places
  that can't set a colour, such as an `<img>`.

Diagrams for the docs live next to the docs, in [`docs/internals/images/`](../docs/internals/images/).
