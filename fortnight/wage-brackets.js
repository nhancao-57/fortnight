'use strict';

function bracketsForYear(year) {
  return data.settings.taxBrackets.filter(b => b.year === year);
}

function appendBracket({ threshold = '', rate = '' } = {}) {
  const row = $('bracketTemplate').content.firstElementChild.cloneNode(true);
  const income = row.querySelector('[name=threshold]');
  const remove = row.querySelector('button');
  income.value = threshold;
  row.querySelector('[name=rate]').value = rate;
  if (threshold === 0) {
    income.min = '0';
    income.readOnly = true;
    remove.hidden = true;
  }
  remove.onclick = () => {
    const next = row.nextElementSibling?.querySelector('input');
    row.remove();
    updateBracketRows();
    (next ?? $('addBracket')).focus();
  };
  $('bracketRows').append(row);
  return income;
}

function updateBracketRows() {
  $('bracketError').textContent = '';
  Array.from($('bracketRows').children).forEach((row, index) => {
    row.setAttribute('aria-label', 'Bracket ' + (index + 1));
    row.querySelector('button').setAttribute('aria-label', 'Remove bracket ' + (index + 1));
  });
}

function fillBrackets(brackets) {
  $('bracketRows').replaceChildren();
  // Allow users to repair a schedule missing the initial band after an interrupted edit.
  if (brackets[0]?.threshold !== 0) appendBracket({ threshold: 0 });
  for (const bracket of brackets) appendBracket(bracket);
  updateBracketRows();
}

function showBracketYear(year) {
  const brackets = bracketsForYear(year);
  $('bracketYear').value = year;
  $('bracketYearLabel').textContent = reportYearLabel(year);
  $('bracketRange').textContent = `1 Jul ${year} – 30 Jun ${year + 1}`;
  $('clearBrackets').hidden = !brackets.length;
  $('copyBrackets').hidden = Boolean(brackets.length) || !bracketsForYear(year - 1).length;
  $('copyBrackets').textContent = 'Copy from ' + reportYearLabel(year - 1);
  fillBrackets(brackets);
}

function openTaxBrackets(year = financialYearStart(today())) {
  const saved = new Set(data.settings.taxBrackets.map(b => b.year));
  const options = [];
  for (let y = financialYearStart(lastTrackerDate); y >= financialYearStart(firstTrackerDate); y--) {
    options.push(new Option(reportYearLabel(y) + (saved.has(y) ? ' · Saved' : ''), y));
  }
  $('bracketYear').replaceChildren(...options);
  showBracketYear(year);
  showEditor($('taxBracketDialog'));
  editorStack.at(-1).route.year = year;
}

$('settingsTaxBrackets').onclick = () => openTaxBrackets();
$('reportBrackets').onclick = () => openTaxBrackets(selectedReportYear);
$('bracketYear').onchange = event => {
  const year = Number(event.target.value);
  const entry = editorStack.at(-1);
  // Compare only edits to the schedule before switching years.
  event.target.value = entry.route.year;
  if (!allowDiscard(entry.dialog)) return;
  showBracketYear(year);
  entry.route.year = year;
  entry.initial = editorSnapshot(entry.dialog);
};
$('addBracket').onclick = () => {
  const income = appendBracket();
  updateBracketRows();
  income.focus();
};
$('copyBrackets').onclick = () => {
  if (!allowDiscard($('taxBracketDialog'))) return;
  fillBrackets(bracketsForYear(Number($('bracketYear').value) - 1));
  $('copyBrackets').hidden = true;
  $('bracketRows').querySelector('[name=rate]').focus();
};

function saveBrackets(year, brackets) {
  const otherYears = data.settings.taxBrackets.filter(b => b.year !== year);
  try {
    data.settings.taxBrackets = validateTaxBrackets([...otherYears, ...brackets]);
  } catch (error) {
    $('bracketError').textContent = error.message;
    return;
  }
  $('taxBracketDialog').close();
  $('bracketStatus').textContent = reportYearLabel(year) + (brackets.length ? ' brackets saved.' : ' brackets removed.');
  if ($('reportsDialog').open) {
    // Discard any pending estimate for the old rates until sync reloads the report.
    reportRequest++;
    setReportBusy(true);
    $('taxResult').textContent = 'Updating estimate…';
    $('taxEstimateNote').textContent = '';
  }
  persist();
}

$('clearBrackets').onclick = () => {
  const year = Number($('bracketYear').value);
  if (confirm('Remove all brackets for ' + reportYearLabel(year) + '? This will turn off its tax estimate.'))
    saveBrackets(year, []);
};
$('taxBracketForm').oninput = () => { $('bracketError').textContent = ''; };
$('taxBracketForm').onsubmit = event => {
  event.preventDefault();
  const year = Number($('bracketYear').value);
  const brackets = [];
  for (const row of $('bracketRows').children) {
    const income = row.querySelector('[name=threshold]');
    const threshold = income.valueAsNumber;
    if (brackets.some(b => b.threshold === threshold)) {
      $('bracketError').textContent = money(threshold) + ' is already in use. Enter a different threshold.';
      income.focus();
      return;
    }
    brackets.push({ year, threshold, rate: row.querySelector('[name=rate]').valueAsNumber });
  }
  saveBrackets(year, brackets);
};
