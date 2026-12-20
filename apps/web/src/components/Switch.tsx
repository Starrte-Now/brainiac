import { Switch as Base } from "@base-ui/react/switch";
import { motion } from "motion/react";
import { useState } from "react";

import { SPRING } from "../motion.ts";

// Adapted from Animate UI's Base UI switch (animate-ui.com, MIT with Commons Clause), on our Base UI and motion.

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
