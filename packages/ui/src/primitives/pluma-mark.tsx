export function PlumaMark({
  size = 20,
  className = "",
  label,
}: {
  size?: number;
  className?: string;
  label?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M 14.8 31.8 C 13.8 27.6, 15.0 22.8, 17.8 18.8 L 23.4 20.6 L 19.6 16.2 C 21.8 13.4, 24.8 11.2, 28.4 9.7 L 31.5 13.5 L 30.8 8.7 C 34.5 7.4, 38.4 6.8, 41.8 6.8 C 41.3 13.8, 38.3 20.8, 32.8 26.2 C 27.9 31.0, 21.8 33.4, 15.8 33.2 Z M 36.8 11.5 C 29.8 16.4, 23.4 22.4, 16.4 31.5 L 18.0 32.5 C 24.4 24.2, 30.6 18.2, 37.5 12.4 Z"
      />
      <path
        fill="currentColor"
        d="M 16.4 31.3 L 18.1 32.7 L 8.6 41.4 C 8.0 41.9, 7.1 41.7, 6.8 41.1 C 6.6 40.5, 6.8 39.8, 7.3 39.3 Z"
      />
    </svg>
  );
}
