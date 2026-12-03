import { Switch as Base } from "@base-ui/react/switch";
import { motion } from "motion/react";
import { useState } from "react";

import { SPRING } from "../motion.ts";

// Adapted from Animate UI's Base UI switch (animate-ui.com, MIT with Commons Clause), on our Base UI and motion:
// the thumb springs to its side and stretches while pressed, the way a finger squashes it.

/** An on/off switch for a setting that saves the moment it changes. Label it with a <label htmlFor={id}>. */
export function Switch({
  id,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly id: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <Base.Root
      id={id}
      className="switch"
      checked={checked}
      disabled={disabled}
      onCheckedChange={(next) => onCheckedChange(next)}
      render={
        <motion.button
          onTapStart={() => setPressed(true)}
          onTap={() => setPressed(false)}
          onTapCancel={() => setPressed(false)}
        />
      }
    >
      <Base.Thumb
        // `layout` turns both the side change and the stretch into a transform, so neither re-lays out the row.
        render={
          <motion.span
            className="switch-thumb"
            layout
            transition={SPRING}
            style={{ width: pressed ? 18 : 14 }}
          />
        }
      />
    </Base.Root>
  );
}
