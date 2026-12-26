import { toast } from "./toast.tsx";

/** Copies a value, ready to paste into a form, and says so. */
export const copy = (value: string) =>
  void navigator.clipboard.writeText(value).then(
    () => toast.success(`Copied ${value}`),
    () => toast.error("This browser didn't let Kipi copy it."),
  );
