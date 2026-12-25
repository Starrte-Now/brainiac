import { setTheme, useChosenTheme } from "../theme.ts";
import type { Choice } from "../theme.ts";

const CHOICES = [
  { choice: "black", label: "Black" },
  { choice: "white", label: "Cream" },
  { choice: "device", label: "Like my device" },
] as const satisfies ReadonlyArray<{ choice: Choice; label: string }>;

/** The app's background, chosen where it can be seen changing. */
export function Background() {
  const chosen = useChosenTheme();
  return (
    <fieldset className="background">
      <legend>Background</legend>
      {CHOICES.map(({ choice, label }) => (
        <label key={choice} title={label} data-choice={choice}>
          <input
            type="radio"
            name="background"
            checked={chosen === choice}
            onChange={() => setTheme(choice)}
          />
          <i aria-hidden />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}
