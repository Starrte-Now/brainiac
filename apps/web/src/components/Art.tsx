/** Kipi's own things, drawn for the pages that have nothing else to show: a sheet, an envelope, a folder. */
export type Drawing = "checked" | "gone" | "sealed" | "empty";

const SHEET = "M34 16h68l24 24v96a4 4 0 0 1-4 4H34a4 4 0 0 1-4-4V20a4 4 0 0 1 4-4z";

export function Art({ of }: { readonly of: Drawing }) {
  return (
    <svg className="art" viewBox="0 0 156 156" aria-hidden data-of={of}>
      {of === "checked" && (
        <>
          <path className="under" d={SHEET} transform="rotate(7 78 78)" />
          <g transform="rotate(-3 78 78)">
            <path className="sheet" d={SHEET} />
            <path className="fold" d="M102 16v20a4 4 0 0 0 4 4h20z" />
            <path className="line" pathLength={1} d="M46 58h50M46 74h62M46 90h38" />
            <path className="tick" pathLength={1} d="M88 114l10 10 20-24" />
          </g>
        </>
      )}
      {of === "gone" && (
        <g transform="rotate(-3 78 78)">
          <path className="missing" d={SHEET} />
          {/* The corner that stayed behind, still taped down. */}
          <path className="sheet" d="M30 58V20a4 4 0 0 1 4-4h40l-8 9 2 7-12 3-3 10-9-1-4 11z" />
          <path className="tape" d="M14 34L44 6l12 12-30 28z" />
        </g>
      )}
      {of === "sealed" && (
        <g transform="rotate(-4 78 78)">
          <rect className="sheet" x="14" y="38" width="128" height="86" rx="6" />
          <path className="crease" pathLength={1} d="M16 120l46-40M140 120L94 80" />
          <path className="flap" pathLength={1} d="M16 40l56 46a9 9 0 0 0 12 0l56-46" />
          <g transform="translate(78 88) scale(.38) translate(-50 -50)">
            <circle className="seal-back" cx="50" cy="50" r="33" />
            <path
              className="seal"
              fillRule="evenodd"
              d="M16 50a34 34 0 1 0 68 0a34 34 0 1 0-68 0zM32.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM45.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM58.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM32.5 50a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM45.5 50a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM32.5 63a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM56.5 63a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0z"
            />
          </g>
        </g>
      )}
      {of === "empty" && (
        <g transform="rotate(-2 78 78)">
          <path
            className="under"
            d="M18 40a6 6 0 0 1 6-6h34l10 12h64a6 6 0 0 1 6 6v68a6 6 0 0 1-6 6H24a6 6 0 0 1-6-6z"
          />
          <path
            className="sheet"
            d="M8 66a5 5 0 0 1 5-6h130a5 5 0 0 1 5 6l-9 56a7 7 0 0 1-7 6H24a7 7 0 0 1-7-6z"
          />
          <path className="line" pathLength={1} d="M66 108h24" />
        </g>
      )}
    </svg>
  );
}
