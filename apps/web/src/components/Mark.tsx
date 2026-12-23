/** Kipi's mark. Its ninth hole is amber while something needs the person, and plain otherwise. */
export function Mark({ needed = false }: { readonly needed?: boolean }) {
  return (
    <svg className="mark" viewBox="16 16 68 68" data-needed={needed || undefined} aria-hidden>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M16 50a34 34 0 1 0 68 0a34 34 0 1 0-68 0zM32.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM45.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM58.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM32.5 50a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM45.5 50a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM32.5 63a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0zM56.5 63a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0z"
      />
      <circle className="need" cx="63" cy="63" r="6.5" />
    </svg>
  );
}
