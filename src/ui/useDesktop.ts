import { useSyncExternalStore } from 'react';

/** The window size that gets the desktop layouts; keep in step with the media queries in `styles/`. */
export const DESKTOP_QUERY = '(min-width: 1024px) and (min-height: 640px)';

function subscribe(onChange: () => void) {
  const list = window.matchMedia(DESKTOP_QUERY);
  list.addEventListener('change', onChange);
  return () => list.removeEventListener('change', onChange);
}

export function useDesktop(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(DESKTOP_QUERY).matches);
}
