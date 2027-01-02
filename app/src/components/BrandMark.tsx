/** Peakperf logo mark. Keep the geometry in step with `public/icon.svg` and `public/favicon.svg`. */
export function BrandMark() {
  return (
    <svg className="brand-icon" viewBox="92 100 328 296" aria-hidden="true" focusable="false">
      <path
        d="M136 352 L256 144 L376 352"
        fill="none"
        stroke="var(--primary-color)"
        strokeWidth="56"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M220 352 H292" stroke="var(--accent-color)" strokeWidth="56" strokeLinecap="round" />
    </svg>
  );
}
