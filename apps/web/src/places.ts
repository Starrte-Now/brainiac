import { Stack, FilesIcon, CalendarBlank } from "@phosphor-icons/react";

/** The places in the bar, after what needs the person. The bar painted before the app runs has the same (Frame.tsx). */
export const PLACES = [
  { to: "/", label: "Data", icon: Stack },
  { to: "/files", label: "Files", icon: FilesIcon },
  { to: "/diary", label: "Diary", icon: CalendarBlank },
] as const;
