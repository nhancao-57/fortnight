(() => {
  'use strict';

  const storageKey = 'fortnight-appearance';
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const themeColor = document.querySelector('meta[name="theme-color"]');

  function validPreference(value) {
    return value === 'light' || value === 'dark' ? value : 'system';
  }

  let storage;
  let preference = 'system';
  try {
    storage = window.localStorage;
    preference = validPreference(storage.getItem(storageKey));
  } catch {
    // The theme can still be changed for this session if browser storage is blocked.
  }

  function applyTheme() {
    const dark = preference === 'dark' || (preference === 'system' && systemTheme.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    themeColor.content = dark ? '#101916' : '#f6f7f4';
  }

  applyTheme();
  systemTheme.addEventListener('change', () => {
    if (preference === 'system') applyTheme();
  });

  document.addEventListener('DOMContentLoaded', () => {
    const appearance = document.getElementById('themePreference');
    appearance.value = preference;
    appearance.addEventListener('change', () => {
      preference = validPreference(appearance.value);
      applyTheme();
      try {
        storage?.setItem(storageKey, preference);
      } catch {
        // Keep the selected theme in memory until the page closes.
      }
    });
    window.addEventListener('storage', (event) => {
      if (event.storageArea !== storage || (event.key !== storageKey && event.key !== null)) return;
      preference = validPreference(event.newValue);
      appearance.value = preference;
      applyTheme();
    });
  });
})();
