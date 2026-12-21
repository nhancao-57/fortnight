'use strict';

// A horizontal drag belongs either to one shift or to the week, never both.
// Native scrolling and edge navigation keep priority.
(() => {
  if (!document.documentElement) return;
  // Match the primary input so resizing a desktop window never locks its zoom.
  const touchDevice = matchMedia('screen and (pointer: coarse)');
  const viewport = document.querySelector('meta[name="viewport"]');
  const defaultViewport = viewport.content;
  function updateZoom() {
    viewport.content = touchDevice.matches
      ? defaultViewport + ', maximum-scale=1, user-scalable=no'
      : defaultViewport;
  }
  updateZoom();
  touchDevice.addEventListener('change', updateZoom);
  // Safari can ignore viewport limits. Leave single-finger scrolling native.
  document.addEventListener('gesturestart', event => {
    if (touchDevice.matches) event.preventDefault();
  }, { passive: false });

  const calendar = $('calendar');
  const menu = $('shiftActions');
  const revealWidth = 88;
  let gesture;
  let revealed;
  let suppressTap = false;

  // Pick up a surface where it is being drawn, even during a return animation.
  function translation(element, axis) {
    const transform = getComputedStyle(element).transform;
    return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform)[axis];
  }

  function setReveal(row, distance) {
    row.classList.toggle('swiping', true);
    row.style.setProperty('--swipe', -distance + 'px');
    const remove = row.querySelector('.remove-shift');
    const inert = distance < revealWidth;
    if (remove.inert !== inert) remove.inert = inert;
  }

  function hideRow(row = revealed) {
    if (!row) return;
    if (row === revealed) revealed = null;
    row.classList.remove('tracking');
    setReveal(row, 0);
    const clean = () => {
      if (row === revealed || row.classList.contains('tracking')) return;
      row.classList.remove('swiping');
      row.style.removeProperty('--swipe');
      row.querySelector('.remove-shift').inert = false;
    };
    const slide = row.querySelector('.remove-shift').getAnimations?.().find(a => a.transitionProperty === 'transform');
    if (slide) slide.finished.then(clean, clean);
    else clean();
  }

  function showActions(edit) {
    if (!edit.isConnected || menu.open) return;
    hideRow();
    const day = edit.closest('.day');
    const remove = edit.parentElement.querySelector('.remove-shift');
    const add = day.querySelector('.add');
    $('shiftActionsTitle').textContent = edit.querySelector('.shift-job').textContent +
      ' · ' + day.getAttribute('aria-label');
    $('shiftActionEdit').textContent = edit.title;
    $('shiftActionRemove').textContent = remove.title;
    for (const [button, action] of [
      [$('shiftActionEdit'), edit], [$('shiftActionAdd'), add], [$('shiftActionRemove'), remove]
    ]) {
      button.disabled = action.disabled;
      button.onclick = () => {
        menu.close();
        if (action.isConnected) action.click();
      };
    }
    edit.focus({ preventScroll: true });
    const rect = edit.getBoundingClientRect();
    menu.showModal();
    placeMenu(rect);
  }

  function placeMenu(rect) {
    const height = menu.offsetHeight;
    const top = rect.bottom + height + 18 < innerHeight
      ? rect.bottom + 6 : rect.top - height - 6;
    menu.style.setProperty('--menu-width', menu.offsetWidth + 'px');
    menu.style.setProperty('--menu-height', height + 'px');
    menu.style.setProperty('--menu-left', rect.left + 'px');
    menu.style.setProperty('--menu-top', top + 'px');
  }

  menu.addEventListener('close', () => {
    for (const button of menu.querySelectorAll('button:not([data-close])')) button.onclick = null;
  });

  calendar.addEventListener('contextmenu', event => {
    const edit = event.target.closest('.edit');
    if (!edit) return;
    event.preventDefault();
    if (!gesture?.axis) {
      finish(null);
      showActions(edit);
    }
  });
  calendar.addEventListener('keydown', event => {
    const edit = event.target.closest('.edit');
    if (edit && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      showActions(edit);
    }
    if (event.key === 'Escape' && revealed) {
      revealed.querySelector('.edit').focus({ preventScroll: true });
      hideRow();
    }
  });
  document.addEventListener('click', event => {
    if (suppressTap && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressTap = false;
      return;
    }
    if (revealed && revealed.contains(event.target)) {
      const remove = event.target.closest('.remove-shift');
      hideRow();
      if (!remove && event.detail) event.stopPropagation();
    }
  }, true);

  function start(event) {
    suppressTap = false;
    const target = event.target;
    if (revealed && !revealed.contains(target)) hideRow();
    if (gesture) {
      finish(null);
      return;
    }
    if (!event.isPrimary || event.button !== 0 || window.visualViewport?.scale > 1.01 ||
        event.clientX < 28 || event.clientX > innerWidth - 28) return;
    const sheet = target.closest('.sheet');
    const header = target.closest('.modal-head');
    const edit = target.closest('.shift .edit');
    const row = edit?.closest('.shift');
    const week = target.closest('.calendar-week');
    if (sheet) {
      if (!compactScreen.matches || !header || target.closest('button')) return;
    } else if (!week && !target.closest('.week-picker')) return;
    else if (event.pointerType === 'mouse' || target.closest('.remove-shift')) return;

    gesture = {
      pointer: event.pointerId, x: event.clientX, y: event.clientY,
      time: event.timeStamp, velocity: 0, sheet, week, row, dx: 0, dy: 0, offset: 0,
      wasOpen: Boolean(row && row === revealed), target
    };
    if (edit) {
      gesture.timer = setTimeout(() => {
        gesture = null;
        suppressTap = true;
        showActions(edit);
      }, 480);
    }
  }

  // Weight the last 60 ms of movement so a pause and a flick feel different.
  function sample(g, event) {
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    const elapsed = event.timeStamp - g.time;
    if (elapsed > 0) {
      const speed = (g.sheet ? dy - g.dy : dx - g.dx) / elapsed;
      g.velocity += (speed - g.velocity) * Math.min(1, elapsed / 60);
    }
    g.time = event.timeStamp;
    g.dx = dx;
    g.dy = dy;
  }

  function move(event) {
    const g = gesture;
    if (!g || event.pointerId !== g.pointer) return;
    sample(g, event);
    const { dx, dy } = g;
    if (!g.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
      clearTimeout(g.timer);
      if (!compactScreen.matches || (g.sheet ? dy <= Math.abs(dx) : Math.abs(dx) < Math.abs(dy) * 1.35)) {
        gesture = null;
        return;
      }
      const swipeRow = g.row && (g.row.classList.contains('swiping') || dx < 0) &&
        getComputedStyle(g.row).getPropertyValue('--swipe-actions').trim() === '1';
      g.axis = g.sheet ? 'sheet' : swipeRow ? 'row' : 'week';
      if (g.target.isConnected) g.target.setPointerCapture(event.pointerId);
      suppressTap = true;
      if (g.axis === 'row') {
        if (g.row.classList.contains('swiping')) {
          g.offset = revealWidth - translation(g.row.querySelector('.remove-shift'), 'm41');
        }
        g.row.classList.add('tracking');
      } else if (g.sheet) {
        g.height = g.sheet.offsetHeight;
        g.offset = translation(g.sheet, 'm42');
        g.sheet.classList.add('dragging');
      } else if (g.week) {
        g.offset = translation(g.week, 'm41');
        weekAnimation?.cancel();
      }
      // Apply the initial offset in the same frame that interrupts the transition.
      draw(g);
      return;
    }
    if (!g.frame) g.frame = requestAnimationFrame(() => draw(g));
  }

  function draw(g) {
    g.frame = null;
    if (g.sheet) {
      const distance = Math.max(0, g.offset + g.dy);
      g.sheet.style.setProperty('--drag', distance + 'px');
      g.sheet.style.setProperty('--shade', Math.max(.25, 1 - distance / g.height));
    } else if (g.axis === 'row') {
      setReveal(g.row, Math.min(revealWidth, Math.max(0, g.offset - g.dx)));
    } else if (g.week && !reducedMotion.matches) {
      const edge = g.dx > 0 ? selectedWeek === 1 : selectedWeek === 2;
      const distance = (edge ? 24 : 56) * Math.tanh(g.dx / 150);
      g.week.style.transform = 'translateX(' + (g.offset + distance) + 'px)';
    }
  }

  function finish(event) {
    const g = gesture;
    if (!g || event && event.pointerId !== g.pointer) return;
    gesture = null;
    clearTimeout(g.timer);
    cancelAnimationFrame(g.frame);
    if (!g.axis) return;
    const ended = event?.type === 'pointerup';
    if (ended) sample(g, event);
    if (g.sheet) {
      if (ended && (g.dy > Math.min(130, g.height * .32) || g.dy > 44 && g.velocity > .65)) {
        dismissEditor(g.sheet);
      }
      g.sheet.classList.remove('dragging');
      g.sheet.style.removeProperty('--drag');
      g.sheet.style.removeProperty('--shade');
    } else if (g.axis === 'row') {
      const open = ended ? g.offset - g.dx > (g.wasOpen ? 52 : 36) : g.wasOpen;
      if (open) {
        revealed = g.row;
        g.row.classList.remove('tracking');
        setReveal(g.row, revealWidth);
      } else hideRow(g.row);
    } else {
      const next = g.dx < 0 ? 2 : 1;
      const distance = Math.abs(g.dx);
      const change = ended && next !== selectedWeek &&
        (distance > Math.min(88, innerWidth * .18) || distance > 36 && g.velocity * Math.sign(g.dx) > .55);
      if (g.week) {
        const transform = g.week.style.transform;
        g.week.style.transform = '';
        if (!change && transform) weekAnimation = animateUI(g.week, [{ transform }, { transform: 'none' }]);
      }
      if (change) selectWeek(next);
    }
  }

  document.addEventListener('pointerdown', start, { capture: true, passive: true });
  document.addEventListener('pointermove', move, { passive: true });
  document.addEventListener('pointerup', finish);
  document.addEventListener('pointercancel', finish);
  document.addEventListener('lostpointercapture', finish);
  window.addEventListener('blur', () => finish(null));
  window.addEventListener('resize', () => {
    finish(null);
    hideRow();
    if (menu.open) {
      menu.style.setProperty('--menu-width', menu.offsetWidth + 'px');
      menu.style.setProperty('--menu-height', menu.offsetHeight + 'px');
    }
  });
  for (const dialog of document.querySelectorAll('.sheet, #shiftActions')) {
    let outside = false;
    const inBackdrop = event => {
      const r = dialog.getBoundingClientRect();
      return event.target === dialog && (event.clientX < r.left || event.clientX > r.right ||
        event.clientY < r.top || event.clientY > r.bottom);
    };
    dialog.addEventListener('pointerdown', event => { outside = inBackdrop(event); });
    dialog.addEventListener('click', event => {
      if (outside && inBackdrop(event)) dismissEditor(dialog);
      outside = false;
    });
  }
})();
