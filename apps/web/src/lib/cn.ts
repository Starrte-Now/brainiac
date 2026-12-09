import { clsx } from "clsx";
import type { ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names and lets a later Tailwind utility override an earlier one (shadcn's `cn`). */
export const cn = (...inputs: Array<ClassValue>) => twMerge(clsx(inputs));
