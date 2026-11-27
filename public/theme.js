/**
 * Theme and rail bootstrap.
 *
 * Kept as its own file because the server sends `script-src 'self'`, which
 * blocks inline <script> blocks. It is loaded in <head> before the stylesheet
 * so the first paint already has the right theme — no dark flash for a light
 * user, no white flash for a dark one.
 *
 * app.js owns the toggles; this only applies the stored choice early.
 */
(function bootstrapTheme() {
  const THEME_KEY = 'cc.theme.v1';
  const RAIL_KEY = 'cc.rail.v1';
  const root = document.documentElement;

  try {
    const saved = localStorage.getItem(THEME_KEY);
    const theme =
      saved === 'light' || saved === 'dark'
        ? saved
        : window.matchMedia?.('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark';

    root.dataset.theme = theme;

    if (localStorage.getItem(RAIL_KEY) === 'collapsed') {
      root.classList.add('rail-collapsed');
    }

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#f4f1e9' : '#12151a';
  } catch {
    // Storage can throw in hardened/private contexts; dark is a safe default.
    root.dataset.theme = 'dark';
  }
})();
