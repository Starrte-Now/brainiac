/** Starts the engine over, in memory of its own. */
export function fresh(module: WebAssembly.Module): void;
/** Hands over the standard fonts and character maps. False when either is damaged. */
export function install(fonts: Uint8Array, cmaps: Uint8Array): boolean;
/** Each page's text as it is laid out. Throws for a PDF it can't open. */
export function pages(pdf: Uint8Array): Array<string>;
