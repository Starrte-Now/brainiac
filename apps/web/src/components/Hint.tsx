import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import type { ReactElement, ReactNode } from "react";

const HINT_MS = 450;

/** A word about a control, on pointing at it. Beside one that is already open, the next shows at once. */
export function Hint({
  hint,
  render,
  children,
}: {
  readonly hint: ReactNode;
  /** The control itself. */
  readonly render: ReactElement;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip delay={HINT_MS}>
      <TooltipTrigger render={render}>{children}</TooltipTrigger>
      <TooltipContent className="tip" sideOffset={6}>
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}
