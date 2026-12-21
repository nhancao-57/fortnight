'use strict';

const $ = (id) => document.getElementById(id);
const compactScreen = matchMedia(
  'screen and (max-width: 700px), screen and (hover: none) and (pointer: coarse)'
);
let start;
let selectedWeek = 1;
let toastTimer;

function node(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined) e.textContent = txt;
  return e;
}

function toast(msg) {
  const e = $('toast');
  e.textContent = msg;
  e.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (e.hidden = true), 3500);
}

function render() {
  const pay = calculate(start);
  $('jobSetup').hidden = data.jobs.some((job) => !job.archived);
  $('periodTitle').textContent = range(start, pay.periodEnd);
  $('compactPeriod').textContent = $('periodTitle').textContent;
  $('periodLabel').textContent = start === periodFor(today()) ? 'Current pay period' : 'Pay period';
  $('prev').disabled = start <= firstTrackerDate;
  $('next').disabled = pay.periodEnd >= lastTrackerDate;
  renderPaySummary(pay);
  renderEarningsForecast(pay);
  renderSchedule();
  renderBreakdown(pay);
}

function renderSchedule() {
  const drafts = visibleRosterDrafts();
  renderForecast(drafts);
  renderCalendar(drafts);
}

function renderForecast(drafts = visibleRosterDrafts()) {
  renderCompliance(add(start, 13), drafts);
  if ($('shiftDialog').open) shiftPreview(true);
}

// The native inputs own the values, validation and picker interactions.
const pickerDate = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric'
});
function updatePickerLabels(root) {
  for (const input of root.querySelectorAll('.compact-picker input')) {
    // Some browsers expose unsupported date/time controls as plain text fields.
    if (input.type === 'text') {
      const date = input.getAttribute('type') === 'date';
      input.classList.add('picker-text');
      input.placeholder = date ? 'YYYY-MM-DD' : 'HH:MM';
      const valid = date
        ? isDate(input.value) && input.value >= input.min && (!input.max || input.value <= input.max)
        : clockTime.test(input.value);
      input.setCustomValidity(!input.value || valid ? '' : 'Enter a valid ' +
        (date ? 'date (YYYY-MM-DD).' : 'time (HH:MM).'));
      continue;
    }
    let label = input.value || 'Set time';
    if (input.type === 'date') {
      label = input.value ? pickerDate.format(input.valueAsDate) : input.required ? 'Choose date' : 'None';
    }
    input.nextElementSibling.textContent = label;
  }
  for (const select of root.querySelectorAll('.form-choice select')) {
    select.nextElementSibling.textContent = select.selectedOptions[0]?.textContent ?? '';
  }
}
function syncPicker(event) {
  const picker = event.target.closest('.compact-picker, .form-choice');
  if (picker) updatePickerLabels(picker);
}
document.addEventListener('input', syncPicker);
document.addEventListener('change', syncPicker);

function showEditor(dialog) {
  updatePickerLabels(dialog);
  presentEditor(dialog);
}

// WebKit can mark dialog autofocus and restored focus as keyboard focus after a tap.
document.addEventListener('pointerdown', (event) => {
  document.documentElement.classList.toggle('touch-input', event.pointerType === 'touch');
}, true);
document.addEventListener('keydown', (event) => {
  // Typing on a software keyboard shouldn't switch a tapped field to a keyboard ring.
  if (event.key !== 'Tab' && event.target.matches?.('.account-field input, .form-row > input')) return;
  document.documentElement.classList.remove('touch-input');
}, true);

const appMenu = $('appMenu');
const appMenuToggle = $('appMenuToggle');
function closeAppMenu() {
  appMenu.open = false;
  appMenuToggle.focus({ preventScroll: true });
}
function openFromAppMenu(show) {
  const wasOpen = appMenu.open;
  closeAppMenu();
  if (!wasOpen || restoringRoute) return show();
  const account = trackerAccount;
  const open = () => {
    if (account === trackerAccount && !appMenu.open && !editorStack.length) show();
  };
  // Frame callbacks run before paint. On mobile let the closed menu and its
  // backdrop finish painting before pushState records the swipe-back preview.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (compactScreen.matches) setTimeout(open, 0);
    else open();
  }));
}
$('settingsBtn').onclick = () => openFromAppMenu(openSettings);
$('appearanceButton').onclick = () => openFromAppMenu(() => showEditor($('appearanceDialog')));
function closeOutsideMenu(event) {
  if (appMenu.open && !appMenu.contains(event.target)) appMenu.open = false;
}
document.addEventListener('click', closeOutsideMenu);
document.addEventListener('focusin', closeOutsideMenu);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !appMenu.open) return;
  event.preventDefault();
  closeAppMenu();
});
document
  .querySelectorAll('[data-close]')
  .forEach((b) => (b.onclick = () => dismissEditor($(b.dataset.close))));
function showPeriod(date) {
  if (!isDate(date)) return;
  start = periodFor(date);
  selectedWeek = date < add(start, 7) ? 1 : 2;
  render();
}
$('prev').onclick = () => {
  const date = add(start, -14);
  showPeriod(date < firstTrackerDate ? firstTrackerDate : date);
};
$('next').onclick = () => showPeriod(add(start, 14));
function showToday() {
  const date = today();
  // Reuse the rendered period unless we navigated away or the date rolled over.
  if ($('calendar').querySelector('.day.today .add')?.dataset.addDate === date) {
    selectWeek(date < add(start, 7) ? 1 : 2);
  } else showPeriod(date);
  return date;
}
$('current').onclick = () => {
  showToday();
  if (compactScreen.matches) {
    $('calendar').querySelector('.day.today')?.scrollIntoView({
      block: 'nearest',
      behavior: reducedMotion.matches ? 'instant' : 'smooth'
    });
  }
};
$('jump').onclick = () => {
  $('jumpDate').value = start < firstTrackerDate ? firstTrackerDate : start;
  showEditor($('jumpDialog'));
};
$('jumpForm').onsubmit = (e) => {
  e.preventDefault();
  $('jumpDialog').close();
  showPeriod($('jumpDate').value);
};

// Keep mobile dialogs above keyboards that shrink only the visual viewport.
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const positionMobileDialogs = () => {
    // Bound both offsets during keyboard animation and elastic overscroll.
    const covered = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height) : 0;
    const offsetTop = Math.min(covered, Math.max(0, viewport.offsetTop));
    document.documentElement.style.setProperty('--keyboard-inset', `${covered - offsetTop}px`);
    document.documentElement.style.setProperty('--settings-viewport-top', `${offsetTop}px`);
    document.documentElement.classList.toggle('is-zoomed', viewport.scale > 1.01);
  };
  viewport.addEventListener('resize', positionMobileDialogs);
  viewport.addEventListener('scroll', positionMobileDialogs);
}
