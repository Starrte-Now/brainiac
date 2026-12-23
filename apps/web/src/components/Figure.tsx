/** A value set large. Its decimal point is the amber dot: the one thing on the screen that needs a decision. */
export function Figure({ value }: { readonly value: string }) {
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
