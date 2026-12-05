const PATHS = {
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
  bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
  rocket: 'M5 19l4-1M5 19l1-4M9 15c0-6 4-10 11-11-1 7-5 11-11 11zM9 15l-3-3 4-2M9 15l3 3 2-4',
  pause: 'M8 5v14M16 5v14',
  filter: 'M4 5h16l-6 8v6l-4-2v-4z',
  list: 'M4 6h16M4 12h16M4 18h16',
  box: 'M3 8l9-5 9 5v8l-9 5-9-5zM3 8l9 5 9-5M12 13v8',
  alert: 'M12 3l9 16H3zM12 10v4M12 17h.01',
  grid: 'M4 4h16v16H4zM12 4v16M4 12h16',
  close: 'M6 6l12 12M18 6L6 18',
  chevron: 'M6 9l6 6 6-6',
  cart: 'M3 4h2l2.5 11h10L20 7H6M9 20h.01M17 20h.01',
};

export function MpIcon({ name, size = 15 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: 'none', verticalAlign: '-2px' }}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
