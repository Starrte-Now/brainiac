import { CalendarBlank, FilesIcon, House, Tray } from "@phosphor-icons/react";

/**
 * The places in the bar, in order, and the one the number keys count. The bar painted before the app runs has the same
 * (Frame.tsx), and so has the Worker's own page (apps/worker/src/auth/pages.ts).
 */
export const PLACES = [
  { to: "/", label: "Home", icon: House },
  { to: "/today", label: "Needs you", icon: Tray },
  { to: "/files", label: "Files", icon: FilesIcon },
  { to: "/diary", label: "Diary", icon: CalendarBlank },
] as const;

/** On a phone Add is in the middle of the bar, in reach of a thumb, and the way to the diary is at the foot of Home. */
export const PHONE_PLACES = [PLACES[0], PLACES[1], "add", PLACES[2]] as const;
