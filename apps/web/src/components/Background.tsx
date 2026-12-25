import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { useId } from "react";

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
  const name = useId();
  return (
    <div className="background">
      <span id={name}>Background</span>
      <RadioGroup
        aria-labelledby={name}
        value={chosen}
        onValueChange={(next) => {
          const picked = CHOICES.find(({ choice }) => choice === next);
          if (picked) setTheme(picked.choice);
        }}
      >
        {CHOICES.map(({ choice, label }) => (
          <Radio
            key={choice}
            className="background-choice"
            value={choice}
            aria-label={label}
            title={label}
            data-choice={choice}
          />
        ))}
      </RadioGroup>
    </div>
  );
}
