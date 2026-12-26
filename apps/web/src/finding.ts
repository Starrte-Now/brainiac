import { createContext } from "react";

/** Opens Find, which the shell keeps, from wherever a page asks what someone needs. */
export const OpenFind = createContext<() => void>(() => undefined);
