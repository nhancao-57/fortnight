'use strict';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// CSS and gesture-driven animations share their timing and settling curves.
function animateUI(element, frames, speed = 'settle', curve = 'spring') {
  if (!element?.animate || reducedMotion.matches) return null;
  const tokens = getComputedStyle(document.documentElement);
  return element.animate(frames, {
    duration: parseFloat(tokens.getPropertyValue('--motion-' + speed)),
    easing: tokens.getPropertyValue('--ease-' + curve).trim()
  });
}

let weekAnimation;
function animateWeek(week, previous) {
  weekAnimation?.cancel();
  if (!compactScreen.matches) return;
  const target = $('calendarWeek' + week);
  weekAnimation = animateUI(target, [
    { transform: 'translateX(' + (week > previous ? 22 : -22) + 'px)', opacity: 0.8 },
    { transform: 'none', opacity: 1 }
  ], 'settle', 'slide');
}

const disclosureAnimations = new WeakMap();
function toggleDisclosure(event) {
  if (reducedMotion.matches || !event.currentTarget.animate) return;
  event.preventDefault();
  const section = event.currentTarget.parentElement;
  const body = section.lastElementChild;
  const previous = disclosureAnimations.get(section);
  const opening = previous ? !previous.opening : !section.open;
  const from = section.open ? body.getBoundingClientRect().height : 0;
  // Sample both properties before cancelling so a second tap can reverse mid-frame.
  const opacity = previous ? Number(getComputedStyle(body).opacity) : Number(section.open);
  previous?.animation.cancel();
  section.open = true;
  if (opening && section === $('earningsForecast')) renderEarningsForecast();
  const to = opening ? body.getBoundingClientRect().height : 0;
  body.style.overflow = 'clip';
  // Only the disclosure body changes height, letting following rows track its edge.
  const animation = animateUI(body, [
    { height: from + 'px', opacity },
    { height: to + 'px', opacity: opening ? 1 : 0 }
  ], 'normal', 'smooth');
  if (previous) animation.playbackRate = 1 / Math.max(.5, Math.abs(Number(opening) - opacity));
  disclosureAnimations.set(section, { animation, opening });
  animation.onfinish = () => {
    if (disclosureAnimations.get(section)?.animation !== animation) return;
    disclosureAnimations.delete(section);
    body.style.overflow = '';
    section.open = opening && section.open;
    if (section === $('earningsForecast') && section.open) revealForecast(section);
  };
}

function watchAmount(element) {
  let last = element.textContent;
  let animation;
  new MutationObserver(() => {
    if (last === element.textContent) return;
    last = element.textContent;
    animation?.cancel();
    if (!element.getClientRects().length) return;
    animation = animateUI(element, [
      { opacity: 0.45, transform: 'translateY(4px)' },
      { opacity: 1, transform: 'none' }
    ], 'normal');
  }).observe(element, { childList: true, characterData: true, subtree: true });
}

// No form values or roster contents are stored in browser history.
const editorStack = [];
const editorRoutes = [];
let restoringRoute = false;

function pushView(key) {
  try {
    history.pushState({ ...history.state, fortnightView: key }, '');
    return key;
  } catch {
    // Sandboxed previews can disable same-document navigation.
    return null;
  }
}

function currentMenuRoute() {
  const route = editorRoutes[0];
  return route?.menu && history.state?.fortnightView === route.key ? route : null;
}

// Save the tracker's swipe-back preview before the summary's native click
// opens the menu. A selected editor takes over this same history entry.
appMenuToggle.addEventListener('click', () => {
  if (!compactScreen.matches || appMenu.open || editorStack.length || currentMenuRoute()) return;
  const key = pushView(newId());
  if (key) editorRoutes.splice(0, editorRoutes.length, {
    key, menu: true,
    reopen() { appMenu.open = true; }
  });
});

// A toggle event runs after the click that may have opened an editor.
function releaseMenuRoute() {
  if (!appMenu.open && currentMenuRoute()) history.back();
}
appMenu.addEventListener('toggle', releaseMenuRoute);

function editorSnapshot(dialog) {
  // Appearance changes are applied and persisted as soon as a choice is made.
  if (dialog.id === 'appearanceDialog' || dialog.id === 'reportsDialog') return '';
  const values = Array.from(dialog.querySelectorAll('input:not([type=file]), select, textarea'), input => {
    if (input.type === 'password') return Boolean(input.value);
    if (input.type === 'checkbox') return input.checked;
    return input.validity.badInput ? null : input.value;
  });
  if (dialog.id === 'settingsDialog') values.push(settingsBreaks);
  if (dialog.id === 'shiftDialog') values.push(activeDate, activeRosterUpdate?.rosterSlot);
  return JSON.stringify(values);
}

function hasUnsavedEdits(entry) {
  return entry.dialog.open && entry.initial !== editorSnapshot(entry.dialog);
}

function allowDiscard(dialog) {
  const entry = editorStack.find(view => view.dialog === dialog);
  return !entry || !hasUnsavedEdits(entry) || confirm('Discard unsaved changes?');
}

function dismissEditor(dialog) {
  if (!dialog.open || !allowDiscard(dialog)) return false;
  dialog.close();
  return true;
}

function editorRoute(dialog) {
  const jobId = editingJobId;
  const date = activeDate;
  const shiftId = activeShift;
  const account = trackerAccount;
  const payment = activePayment;
  return {
    key: newId(),
    scroll: 0,
    reopen() {
      if (!account || account !== trackerAccount) return;
      switch (dialog.id) {
        case 'settingsDialog': openSettings(); break;
        case 'reportsDialog': openReports(); break;
        case 'taxBracketDialog': openTaxBrackets(this.year); break;
        case 'payDateDialog': if (payment) openPayDate(payment.jobId, payment.period); break;
        case 'jobDialog': {
          const job = jobId && jobFor(jobId);
          if (!jobId || job) openJob(job || null);
          break;
        }
        case 'courseBreakDialog': $('courseBreaks').click(); break;
        case 'humanforceDialog': $('humanforceButton').click(); break;
        case 'appearanceDialog': $('appearanceButton').click(); break;
        case 'jumpDialog': $('jump').click(); break;
        case 'shiftDialog': {
          const shift = shiftId && [...data.shifts, ...visibleRosterDrafts()].find(item => item.id === shiftId);
          if (!shiftId || shift) openShift(shift?.date ?? date, shift || null);
          break;
        }
      }
    }
  };
}

function presentEditor(dialog) {
  const body = dialog.querySelector('.modal-body');
  const title = dialog.querySelector('h2');
  dialog.querySelector('.compact-title').textContent = title.textContent;
  if (dialog.open) return;
  const depth = editorStack.length;
  const route = restoringRoute ? editorRoutes[depth] : editorRoute(dialog);
  if (!restoringRoute) {
    route.key = currentMenuRoute()?.key ?? pushView(route.key);
    editorRoutes.splice(depth, editorRoutes.length, route);
  }
  const trigger = document.activeElement;
  editorStack.push({ dialog, route, initial: editorSnapshot(dialog), trigger });
  dialog.showModal();
  const scroll = route.scroll;
  body.scrollTop = scroll;
  dialog.classList.toggle('compact', body.scrollTop > 28);
  // WebKit may scroll back to the autofocus heading after showModal returns.
  if (scroll) requestAnimationFrame(() => {
    if (dialog.open && editorStack.at(-1)?.route === route && !body.scrollTop) body.scrollTop = scroll;
  });
}

function editorClosed() {
  let steps = 0;
  while (editorStack.length && !editorStack.at(-1).dialog.open) {
    const { route, trigger } = editorStack.pop();
    if (route.key && history.state?.fortnightView === route.key) steps = 1;
    else if (steps) steps++;
    if (document.activeElement === document.body) {
      const fallback = editorStack.at(-1)?.dialog.querySelector('h2') ?? appMenuToggle;
      const target = trigger?.isConnected ? trigger : replacementCalendarButton(trigger);
      (target?.getClientRects().length && target !== document.body ? target : fallback).focus({ preventScroll: true });
    }
  }
  if (steps) history.go(-steps);
}

window.addEventListener('popstate', event => {
  const key = event.state?.fortnightView;
  const depth = key ? editorRoutes.findIndex(route => route.key === key) + 1 : 0;
  if (appMenu.open && !depth) closeAppMenu();
  if (depth < editorStack.length) {
    const leaving = editorStack.slice(depth).reverse();
    if (leaving.some(hasUnsavedEdits) && !confirm('Discard unsaved changes?')) {
      history.go(leaving.length);
      return;
    }
    for (const { dialog } of leaving) dialog.close();
    editorClosed();
  } else {
    restoringRoute = true;
    try {
      for (let i = editorStack.length; i < depth; i++) {
        editorRoutes[i].reopen();
        if (editorStack.length === i) break;
      }
    } finally {
      restoringRoute = false;
    }
  }
});

function trackEditorField(event) {
  const field = event.target;
  if (!compactScreen.matches || !field.matches('.form-row > input, textarea')) return;
  const body = event.currentTarget;
  // Keep a bottom sheet steady when its live preview changes height while typing.
  if (body.closest('.sheet')) body.style.setProperty('--editing-height', `${body.scrollHeight}px`);

  // The keyboard can shrink either viewport after focus. Scroll only the editor,
  // and leave the user's scroll position alone when the keyboard closes.
  let previousHeight = Infinity;
  const resize = new ResizeObserver(() => {
    const bounds = body.getBoundingClientRect();
    const shrinking = bounds.height < previousHeight;
    previousHeight = bounds.height;
    if (!shrinking || !compactScreen.matches || window.visualViewport?.scale > 1.01) return;
    const input = field.getBoundingClientRect();
    const gap = Math.min(16, Math.max(0, (bounds.height - input.height) / 2));
    if (input.bottom > bounds.bottom) body.scrollTop += input.bottom - bounds.bottom + gap;
    else if (input.top < bounds.top) body.scrollTop += input.top - bounds.top - gap;
  });
  resize.observe(body);
  field.addEventListener('blur', () => {
    resize.disconnect();
    body.style.removeProperty('--editing-height');
  }, { once: true });
}

// Separate thresholds keep small scroll reversals from restarting the title transition.
function updateCompactTitle(element, scrollTop, threshold) {
  const compact = element.classList.contains('compact');
  if (!compact && scrollTop > threshold) element.classList.add('compact');
  else if (compact && scrollTop < threshold - 8) element.classList.remove('compact');
}

function prepareEditor(dialog) {
  const head = dialog.querySelector('.modal-head');
  const body = dialog.querySelector('.modal-body');
  const title = head.querySelector('h2');
  // Keep the real heading in the scroll area. Only the compact copy is decorative.
  const compact = node('span', 'compact-title');
  compact.setAttribute('aria-hidden', 'true');
  title.before(compact);
  body.prepend(title);
  if (window.ResizeObserver) body.addEventListener('focusin', trackEditorField);
  body.addEventListener('scroll', () => {
    const view = editorStack.find(entry => entry.dialog === dialog);
    if (view && dialog.open) view.route.scroll = body.scrollTop;
    updateCompactTitle(dialog, body.scrollTop, 28);
  }, { passive: true });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (document.activeElement.matches('input:not([type=checkbox], [type=radio]), select, textarea')) {
      document.activeElement.blur();
      title.focus({ preventScroll: true });
    } else dismissEditor(dialog);
  });
  dialog.addEventListener('close', editorClosed);
}

if (document.documentElement) {
  document.querySelectorAll('.settings-screen').forEach(prepareEditor);
  document.querySelectorAll('details:not(.app-menu) > summary')
    .forEach(summary => summary.addEventListener('click', toggleDisclosure));
  document.querySelectorAll('.metric .amount').forEach(watchAmount);
  const bar = document.querySelector('.app-bar');
  window.addEventListener('scroll', () => {
    updateCompactTitle(bar, window.scrollY, compactScreen.matches ? 56 : 32);
  }, { passive: true });
}
