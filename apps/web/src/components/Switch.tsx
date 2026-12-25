import { Switch as Base, SwitchThumb } from "@ui-sdk/react/switch";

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
  return (
    <Base
      id={id}
      className="switch"
      checked={checked}
      disabled={disabled ?? false}
      onCheckedChange={(next) => onCheckedChange(next)}
    >
      <SwitchThumb className="switch-thumb" />
    </Base>
  );
}
