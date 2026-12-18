(() => {
  'use strict';

  const storageKey = 'fortnight-appearance';
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const compact = matchMedia(
    'screen and (max-width: 700px), screen and (max-width: 1100px) and (hover: none) and (pointer: coarse)'
  );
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
    themeColor.content = compact.matches
      ? (dark ? '#000000' : '#f2f2f7')
      : (dark ? '#101012' : '#f6f7f4');
  }

  applyTheme();
  compact.addEventListener('change', applyTheme);
  systemTheme.addEventListener('change', () => {
    if (preference === 'system') applyTheme();
  });

  document.addEventListener('DOMContentLoaded', () => {
    const appearance = document.getElementById('themePreference');
    function syncControls() {
      const radio = appearance.querySelector('input[value="' + preference + '"]');
      radio.checked = true;
      document.getElementById('appearanceValue').textContent = radio.labels[0].textContent.trim();
    }
    syncControls();
    appearance.addEventListener('change', (event) => {
      preference = validPreference(event.target.value);
      syncControls();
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
      syncControls();
      applyTheme();
    });
  });
})();
