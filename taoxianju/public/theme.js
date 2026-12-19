// The system preference applies until a customer or staff member chooses a theme.
(() => {
  'use strict';
  const key = 'txj.theme';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="theme-color"]');
  const dayColor = meta?.content || '#ffffff';
  const buttonSelector = 'button[data-theme-toggle]';
  const valid = value => value === 'dark' || value === 'light' ? value : '';
  const icons = {
    dark: '<path d="M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z"/>',
    light: '<circle cx="12" cy="12" r="4.15"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6 19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>'
  };

  // A same-origin preview can share a live setting even if the WebView blocks storage.
  let host = window;
  try { if (parent.document) host = parent; } catch { /* Cross-origin host. */ }
  function savedChoice() {
    try { return valid(host.localStorage.getItem(key)); }
    catch { return valid(host.document.documentElement.dataset.themeChoice); }
  }
  let choice = savedChoice();
  function renderButton(button) {
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    const label = next === 'dark' ? '切换到深色主题' : '切换到浅色主题';
    if (button.title === label && button.querySelector('svg')) return;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">' + icons[next] + '</svg>';
  }
  function apply(value) {
    choice = valid(value);
    const active = choice || (media.matches ? 'dark' : 'light');
    root.dataset.theme = active;
    if (meta) meta.content = active === 'dark' ? '#111315' : dayColor;
    document.querySelectorAll(buttonSelector).forEach(renderButton);
  }
  apply(choice);
  // The staff header is inserted after authentication and re-created on logout.
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches(buttonSelector)) renderButton(node);
      else node.querySelectorAll(buttonSelector).forEach(renderButton);
    }
  }).observe(root, { childList:true, subtree:true });

  function share(event) { apply(event.detail); }
  host.addEventListener('txj-theme', share);
  window.addEventListener('pagehide', () => host.removeEventListener('txj-theme', share));
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      host.addEventListener('txj-theme', share);
      apply(savedChoice());
    }
  });
  document.addEventListener('click', event => {
    if (!event.target.closest(buttonSelector)) return;
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { host.localStorage.setItem(key, next); }
    catch { host.document.documentElement.dataset.themeChoice = next; }
    host.dispatchEvent(new CustomEvent('txj-theme', { detail:next }));
  });
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) apply(savedChoice());
  });
  const followSystem = () => { if (!choice) apply(''); };
  if (media.addEventListener) media.addEventListener('change', followSystem);
  else media.addListener(followSystem);
})();
