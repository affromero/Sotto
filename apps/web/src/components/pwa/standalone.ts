type StandaloneNavigator = Navigator & {
  standalone?: boolean;
};

/**
 * True when running as an installed home-screen web app, covering both the
 * standard `display-mode: standalone` media query and iOS Safari's
 * `navigator.standalone` flag.
 */
export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(display-mode: standalone)').matches) return true;
  }
  return typeof navigator !== 'undefined' && (navigator as StandaloneNavigator).standalone === true;
}
