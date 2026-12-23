import { useState } from "react";

/** A value set large. Its decimal point is the amber dot: the one thing on the screen that needs a decision. */
function Figure({ value }: { readonly value: string }) {
  const [whole, ...rest] = value.split(".");
  return (
    <span className="figure" data-long={value.length > 5 || undefined}>
      {whole}
      {rest.length > 0 && (
        <>
          <span className="sr-only">.</span>
          <i className="point" aria-hidden />
          {rest.join(".")}
        </>
      )}
    </span>
  );
}

/** The same value, changed in place: press it, type over it, Enter saves. Escape or leaving it changes nothing. */
export function EditFigure({
  value,
  label,
  disabled,
  onChange,
}: {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly onChange: (typed: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <button
        type="button"
        className="figure-edit"
        aria-label={`${label} ${value}. Change it`}
        disabled={disabled}
        onClick={() => setEditing(true)}
      >
        <Figure value={value} />
      </button>
    );
  return (
    <input
      className="figure figure-input"
      aria-label={label}
      defaultValue={value}
      inputMode="decimal"
      size={Math.max(value.length, 3)}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- it appears because the person pressed the value to change it.
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={() => setEditing(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setEditing(false);
        if (event.key !== "Enter") return;
        onChange(event.currentTarget.value);
        setEditing(false);
      }}
    />
  );
}
