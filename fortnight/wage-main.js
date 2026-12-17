'use strict';

const $ = (id) => document.getElementById(id);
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

// Dialog controls and pay period navigation
// The native inputs own the values, validation and picker interactions.
function updatePickerLabels(root) {
  for (const input of root.querySelectorAll('.compact-picker input')) {
    const date = input.type === 'date';
    const empty = date ? (input.required ? 'Choose date' : 'None') : 'Set time';
    input.nextElementSibling.textContent = !input.value ? empty : date
      ? input.valueAsDate.toLocaleDateString('en-AU', {
          timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric'
        })
      : input.value;
  }
  for (const select of root.querySelectorAll('.form-choice select')) {
    select.nextElementSibling.textContent = select.selectedOptions[0]?.textContent ?? '';
  }
}
document.addEventListener('input', (event) => {
  if (event.target.matches('.compact-picker input, .form-choice select')) {
    updatePickerLabels(event.target.form);
  }
});

function showEditor(dialog) {
  updatePickerLabels(dialog);
  dialog.showModal();
  // Compact layouts scroll the form body, wider layouts scroll the dialog.
  dialog.scrollTop = 0;
  dialog.querySelector('.modal-body').scrollTop = 0;
}

// WebKit can mark dialog autofocus and restored focus as keyboard focus after a tap.
document.addEventListener('pointerdown', (event) => {
  document.documentElement.classList.toggle('touch-input', event.pointerType === 'touch');
}, true);
document.addEventListener('keydown', () => {
  document.documentElement.classList.remove('touch-input');
}, true);

const appMenu = $('appMenu');
const appMenuToggle = $('appMenuToggle');
$('settingsBtn').onclick = () => {
  appMenu.open = false;
  appMenuToggle.focus();
  openSettings();
};
document.addEventListener('click', (event) => {
  if (appMenu.open && !appMenu.contains(event.target)) appMenu.open = false;
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !appMenu.open) return;
  event.preventDefault();
  appMenu.open = false;
  appMenuToggle.focus();
});
document
  .querySelectorAll('[data-close]')
  .forEach((b) => (b.onclick = () => $(b.dataset.close).close()));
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
$('current').onclick = () => showPeriod(today());
$('jump').onclick = () => {
  $('jumpDate').value = start < firstTrackerDate ? firstTrackerDate : start;
  showEditor($('jumpDialog'));
};
$('jumpForm').onsubmit = (e) => {
  e.preventDefault();
  $('jumpDialog').close();
  showPeriod($('jumpDate').value);
};

// Safari can also send a native gesture event for a pinch.
document.addEventListener('gesturestart', (event) => {
  if (matchMedia('screen and (pointer: coarse)').matches) event.preventDefault();
}, { passive: false });

// Keep mobile dialogs above keyboards that shrink only the visual viewport.
if (window.visualViewport) {
  const viewport = window.visualViewport;
  const settingsScreens = document.querySelectorAll('.settings-screen');
  const positionMobileDialogs = () => {
    const inset = viewport.scale === 1
      ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      : 0;
    document.documentElement.style.setProperty('--keyboard-inset', `${inset}px`);
    const offsetTop = viewport.scale === 1 ? viewport.offsetTop : 0;
    document.documentElement.style.setProperty('--settings-viewport-top', `${offsetTop}px`);
    for (const screen of settingsScreens) {
      screen.classList.toggle('is-zoomed', viewport.scale > 1.01);
    }
  };
  viewport.addEventListener('resize', positionMobileDialogs);
  viewport.addEventListener('scroll', positionMobileDialogs);
}
