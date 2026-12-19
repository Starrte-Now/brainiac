// Its own entry point with no imports, so `kipi mcp serve` can name it without loading the record's code.

/** Sent as `1` by `kipi mcp serve --background`, the bridge the daemon's headless filer runs. */
export const BACKGROUND_HEADER = "kipi-background";
