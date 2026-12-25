import { CaretDown, Check } from "@phosphor-icons/react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";

export interface Option {
  readonly value: string;
  readonly label: string;
}

interface Named {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** What it's called, where no label on the page says. */
  readonly label?: string | undefined;
}

/** An empty answer that isn't one of the choices is no answer yet, so what the picker is for is said instead. */
const named = (value: string, options: ReadonlyArray<Option>) =>
  value === "" && !options.some((option) => option.value === "") ? null : value;

/** One of a few answers. On a phone the answers come up as a sheet, in reach of a thumb. */
export function Pick({
  id,
  name,
  label,
  value,
  initial,
  options,
  empty,
  required,
  disabled,
  hotkey,
  onPick,
}: Named & {
  /** The answer it shows. Left out, it keeps its own, starting from `initial`. */
  readonly value?: string;
  readonly initial?: string;
  readonly options: ReadonlyArray<Option>;
  /** What it says while nothing is picked. */
  readonly empty?: string;
  readonly required?: boolean;
  /** The key that opens it (hotkeys.ts). */
  readonly hotkey?: string;
  readonly onPick?: (value: string) => void;
}) {
  return (
    <Select
      items={[...options]}
      presentation="auto"
      disabled={disabled ?? false}
      required={required ?? false}
      placeholder={empty ?? "Choose one"}
      {...(name !== undefined && { name })}
      {...(value === undefined ? { defaultValue: initial ?? null } : { value: named(value, options) })}
      onValueChange={(next: string | null) => next !== null && onPick?.(next)}
    >
      <SelectTrigger className="answers" id={id} aria-label={label} data-key={hotkey}>
        <SelectValue />
        <CaretDown size={14} weight="bold" aria-hidden />
      </SelectTrigger>
      {/* It opens where it stands, inside a label too, and a label passes a press on to its control. */}
      <SelectContent className="answers-list" sideOffset={6} onClick={(event) => event.preventDefault()}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
            <SelectItemIndicator>
              <Check size={16} weight="bold" aria-hidden />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function Tickbox({
  id,
  label,
  checked,
  disabled,
  hotkey,
  onTick,
}: Named & {
  readonly checked: boolean;
  readonly hotkey?: string;
  readonly onTick: (checked: boolean) => void;
}) {
  return (
    <Checkbox
      className="tickbox"
      id={id}
      aria-label={label}
      data-key={hotkey}
      checked={checked}
      disabled={disabled ?? false}
      onCheckedChange={(next) => onTick(next === true)}
    >
      <CheckboxIndicator>
        <svg className="drawn-check" viewBox="0 0 16 16" aria-hidden>
          <path d="M3 8.5l3.2 3L13 4.5" />
        </svg>
      </CheckboxIndicator>
    </Checkbox>
  );
}
