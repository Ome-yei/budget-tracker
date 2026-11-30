'use strict';

// ---------- helpers ----------
const STORAGE_KEY = 'budget-tracker-v1';
const DEFAULT_CATEGORIES = ['Housing', 'Utilities', 'Groceries', 'Dining', 'Transportation', 'Subscriptions',
  'Phone & Internet', 'Health', 'Shopping', 'Entertainment', 'Other'];

const $ = (sel, root = document) => root.querySelector(sel);
const ICON_X = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const currency = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' });
const money = cents => currency.format(cents / 100);
const toCents = v => Math.round(parseFloat(String(v).replace(/[$,]/g, '')) * 100);
const pad = n => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const currentMonth = () => todayStr().slice(0, 7);

function addMonths(m, n) {
  let [y, mo] = m.split('-').map(Number);
  mo += n;
  y += Math.floor((mo - 1) / 12);
  mo = (((mo - 1) % 12) + 12) % 12 + 1;
  return `${y}-${pad(mo)}`;
}
function monthLabel(m, short = false) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: short ? 'short' : 'long', year: 'numeric' });
}
function dayLabel(d) {
  const [y, mo, day] = d.split('-').map(Number);
  return new Date(y, mo - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- state ----------
function blankState() {
  return {
    version: 1,
    people: [],          // {id, name}
    categories: DEFAULT_CATEGORIES.map(name => ({ name, budget: 0 })), // budget in cents / month
    expenses: [],        // one-off: {id, date, description, category, amount, splits:[{personId, rule, value?}], paidTo, card}
    recurring: [],       // monthly: {id, description, category, amount, splits, start:'YYYY-MM', day, end:'YYYY-MM'|null}
    payments: [],        // {id, personId, date, amount, note}
    income: [],          // monthly: {id, description, amount, start:'YYYY-MM', end:'YYYY-MM'|null}
  };
}
// Where data is kept:
// - Supabase, when config.js has a project URL and key (the hosted app, and locally too, so
//   there is only ever one copy). Each signed-in user has one row in the `budgets` table.
// - Otherwise budget-data.json, served by server.js. This browser keeps a copy only as a
//   fallback for when the app is opened without the server (e.g. by double-clicking index.html).
const CONFIG = window.BUDGET_CONFIG || {};
const supa = CONFIG.supabaseUrl && CONFIG.supabaseKey && window.supabase
  ? window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey) : null;

async function loadSupabase() {
  const { data: { session } } = await supa.auth.getSession();
  if (!session) { view.signedOut = true; return blankState(); }
  view.signedOut = false;
  view.userId = session.user.id;
  const { data: row, error } = await supa.from('budgets').select('data').eq('user_id', view.userId).maybeSingle();
  if (error) throw error;
  if (row) return migrate({ ...blankState(), ...row.data });
  // First sign-in: bring over the data from the local save file, if this is running on it.
  let first = null;
  try {
    const res = await fetch('api/data', { cache: 'no-store' });
    if (res.ok) first = migrate({ ...blankState(), ...await res.json() });
  } catch {}
  state = first || blankState();
  save();
  if (first) toast('Your budget-data.json was copied into Supabase');
  return state;
}

function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return migrate({ ...blankState(), ...JSON.parse(raw) });
  } catch (e) { console.warn('Could not load saved data', e); }
  return null;
}
async function load() {
  if (supa) return loadSupabase();
  try {
    const res = await fetch('/api/data', { cache: 'no-store' });
    if (res.ok) return migrate({ ...blankState(), ...await res.json() });
    if (res.status === 404) {
      // No data file yet: start it from whatever this browser has.
      state = loadLocal() || blankState();
      save();
      return state;
    }
    throw new Error(`Server said ${res.status}`);
  } catch (e) {
    console.warn('Could not reach the save file', e);
    view.offline = true;
    return loadLocal() || blankState();
  }
}
// Older splits stored a fixed dollar amount or a percent; convert them to share rules.
function migrate(s) {
  const fix = (splits, total) => (splits || []).map(x => {
    if (x.rule) return x;
    if (x.percent != null) return { personId: x.personId, rule: x.percent >= 100 ? 'full' : 'half' };
    if (x.amount === total) return { personId: x.personId, rule: 'full' };
    if (x.amount === Math.round(total / 2)) return { personId: x.personId, rule: 'half' };
    return { personId: x.personId, rule: 'amount', value: x.amount };
  });
  s.expenses.forEach(e => { e.splits = fix(e.splits, e.amount); });
  s.recurring.forEach(r => { r.splits = fix(r.splits, r.amount); });
  return s;
}
let saving = Promise.resolve();
function save() {
  if (supa) {
    if (view.signedOut) return;
    const data = JSON.parse(JSON.stringify(state));
    saving = saving.then(() => supa.from('budgets').upsert({ user_id: view.userId, data }))
      .then(({ error }) => { if (error) throw error; })
      .catch(e => { console.warn(e); toast(`Could not save: ${e.message}`); });
    return;
  }
  const json = JSON.stringify(state);
  try { localStorage.setItem(STORAGE_KEY, json); } catch {}
  if (view.offline) return;
  // Chain saves so they reach the file in order.
  saving = saving.then(() => fetch('/api/data', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: json }))
    .then(res => { if (!res.ok) throw new Error(`Server said ${res.status}`); })
    .catch(e => { console.warn(e); toast('Could not save to budget-data.json — is the server running?'); });
}

let state = blankState();
const view = { month: currentMonth(), tab: 'overview', addCollapsed: false, openDetails: new Set() };
try {
  view.addCollapsed = localStorage.getItem('budget-tracker-add-collapsed') === '1';
  view.sort = localStorage.getItem('budget-tracker-sort');
} catch {}

// ---------- derived data ----------
const isActive = (r, m) => r.start <= m && (!r.end || m <= r.end);
const splitTotal = splits => (splits || []).reduce((s, x) => s + x.amount, 0);
const personName = id => state.people.find(p => p.id === id)?.name ?? 'Removed person';

// Variable bills store a separate amount per month.
const billAmount = (r, m) => r.variable ? r.amounts?.[m] : r.amount;
// Turn share rules into dollar amounts for a bill total. "Half of the rest" is half of
// what's left after fixed amounts (the other half is yours).
function splitShares(splits, total) {
  const fixed = (splits || []).reduce((s, x) => s + (x.rule === 'amount' ? x.value : 0), 0);
  return (splits || []).map(s => ({
    personId: s.personId,
    amount: s.rule === 'full' ? total : s.rule === 'half' ? Math.round(total / 2)
      : s.rule === 'amount' ? s.value : Math.round((total - fixed) / 2),
  }));
}
const billDate = (r, m) => `${m}-${pad(Math.min(r.day || 1, 28))}`;

function monthItems(m) {
  const once = state.expenses.filter(e => e.date.startsWith(m))
    .map(e => ({ ...e, kind: 'once', splits: splitShares(e.splits, e.amount) }));
  const monthly = state.recurring.filter(r => isActive(r, m)).map(r => ({
    ...r, date: billDate(r, m), kind: 'monthly',
    amount: billAmount(r, m) || 0,
    pending: r.variable && billAmount(r, m) == null,
    splits: splitShares(r.splits, billAmount(r, m) || 0),
  }));
  const all = [...monthly, ...once];
  // A card payment already includes the bills charged to that card, which are listed
  // on their own, so the card only counts the rest of the statement.
  for (const card of monthly) {
    const onCard = all.filter(e => e.card === card.id);
    if (!onCard.length || card.pending) continue;
    card.statement = card.amount;
    card.covered = onCard.reduce((s, e) => s + e.amount, 0);
    card.amount = Math.max(0, card.statement - card.covered);
    card.splits = splitShares(state.recurring.find(r => r.id === card.id).splits, card.amount);
  }
  return all.sort((a, b) => b.date.localeCompare(a.date) || a.description.localeCompare(b.description));
}

// What a person owes you for month `m` only; each month stands on its own.
function personSummary(pid, m) {
  let monthCharged = 0, monthDeducted = 0, monthPaid = 0;
  const items = [], pays = [];
  for (const e of monthItems(m)) {
    if (e.pending) continue;
    const s = e.splits.find(x => x.personId === pid);
    if (s) {
      monthCharged += s.amount;
      items.push({ date: e.date, description: e.description, amount: s.amount, kind: e.kind });
    }
    // Bills you pay to this person are subtracted from what they owe you.
    if (e.paidTo === pid) {
      monthDeducted += e.amount;
      items.push({ date: e.date, description: `${e.description} (you pay them)`, amount: -e.amount, kind: e.kind });
    }
  }
  for (const p of state.payments) {
    if (p.personId !== pid || !p.date.startsWith(m)) continue;
    monthPaid += p.amount;
    pays.push(p);
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  pays.sort((a, b) => a.date.localeCompare(b.date));
  return { balance: monthCharged - monthDeducted - monthPaid, monthCharged, monthDeducted, monthPaid, items, pays };
}

function defaultDate() {
  return view.month === currentMonth() ? todayStr() : `${view.month}-01`;
}
function categoryOptions(selected) {
  return state.categories.map(c => `<option${c.name === selected ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
}
function amountInput(id, cents) {
  return `<input class="amount-input" type="number" step="0.01" min="0" inputmode="decimal" placeholder="$ amount"
    data-variable="${id}" value="${cents != null ? (cents / 100).toFixed(2) : ''}" aria-label="Amount this month">`;
}
function peopleOptions(selected) {
  return state.people.map(p => `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
}

// ---------- views ----------
function owedBreakdown(p, label) {
  return `${label}: billed ${money(p.monthCharged)}${p.monthDeducted ? ` · minus ${money(p.monthDeducted)} you pay them` : ''} · paid ${money(p.monthPaid)}`;
}

// "Details" toggles that show how an Overview number is worked out.
function detailsBtn(key) {
  const open = view.openDetails.has(key);
  return `<button class="link details-btn" data-action="toggle-detail" data-key="${key}" aria-expanded="${open}">${open ? 'Hide details ▴' : 'Details ▾'}</button>`;
}
// rows: [labelHtml, cents, op] where op is '', '+', '−' or '=' (the total line).
function calc(rows, note = '') {
  return `<div class="calc-wrap"><table class="calc">${rows.map(([label, cents, op = '']) =>
    `<tr${op === '=' ? ' class="total"' : ''}><td class="op">${op}</td><td>${label}</td><td class="num">${money(cents)}</td></tr>`).join('')}</table>
    ${note ? `<p class="calc-note">${note}</p>` : ''}</div>`;
}
// A signed line: negative amounts flip to a minus sign.
const signed = (label, cents) => [label, Math.abs(cents), cents < 0 ? '−' : '+'];

function renderOverview() {
  const m = view.month;
  const items = monthItems(m);
  const spent = items.reduce((s, e) => s + e.amount, 0);
  const othersShare = items.reduce((s, e) => s + splitTotal(e.splits), 0);
  const people = state.people.map(p => ({ ...p, ...personSummary(p.id, m), net: 0 }));
  people.forEach(p => { p.net = p.monthCharged - p.monthDeducted; });
  const outstanding = people.reduce((s, p) => s + Math.max(0, p.balance), 0);
  const collected = people.reduce((s, p) => s + p.monthPaid, 0);
  const incomes = state.income.filter(i => isActive(i, m));
  const income = incomes.reduce((s, i) => s + i.amount, 0);
  const owedNet = people.reduce((s, p) => s + p.net, 0);
  const totalIn = income + owedNet;
  const yourShare = spent - othersShare;
  const left = income - yourShare;
  const pending = items.filter(e => e.pending);
  const open = k => view.openDetails.has(k);
  const pendingNote = pending.length ? `${pending.length} bill${pending.length === 1 ? '' : 's'} with no amount entered yet count as $0.` : '';
  const cardNote = items.filter(e => e.covered).map(e =>
    `${esc(e.description)} counts ${money(e.amount)}: the ${money(e.statement)} payment minus ${money(e.covered)} of bills charged to it.`).join(' ');

  // Budget bars use *your* share of each expense.
  const byCat = {};
  for (const e of items) (byCat[e.category] ||= []).push(e);
  const cats = state.categories
    .map(c => ({ ...c, items: byCat[c.name] || [], spent: (byCat[c.name] || []).reduce((s, e) => s + e.amount - splitTotal(e.splits), 0) }))
    .filter(c => c.spent > 0 || c.budget > 0)
    .sort((a, b) => b.spent - a.spent);
  const maxSpent = Math.max(1, ...cats.map(c => c.spent));
  const totalBudget = state.categories.reduce((s, c) => s + c.budget, 0);

  const bars = cats.length ? cats.map(c => {
    const pct = c.budget ? Math.min(100, (c.spent / c.budget) * 100) : (c.spent / maxSpent) * 100;
    const over = c.budget && c.spent > c.budget;
    return `<div class="bar-row">
      <div class="bar-label"><span>${esc(c.name)}</span>
        <span class="num${over ? ' warn-text' : ''}">${money(c.spent)}${c.budget ? ` <span class="muted">/ ${money(c.budget)}</span>` : ''}</span></div>
      <div class="bar${over ? ' over' : ''}"><span style="width:${pct}%"></span></div>
      ${open('cats') && c.items.length ? calc([
        ...c.items.map(e => {
          const others = splitTotal(e.splits);
          return [`${esc(e.description)}${e.covered ? ` <span class="muted">(${money(e.statement)} − ${money(e.covered)} bills on card)</span>` : ''}${others ? ` <span class="muted">(${money(e.amount)} − ${money(others)} others pay)</span>` : ''}${e.pending ? ' <span class="warn-text">not entered</span>' : ''}`, e.amount - others, '+'];
        }),
        [`Your ${esc(c.name)} spending`, c.spent, '='],
      ]) : ''}
    </div>`;
  }).join('') + `<div class="bar-total"><span>Total</span><span class="num">${money(yourShare)}${totalBudget ? ` <span class="muted">/ ${money(totalBudget)}</span>` : ''}</span></div>`
    : `<p class="empty">No spending recorded for ${monthLabel(m)} yet.</p>`;

  const owing = people.filter(p => p.balance !== 0 || p.monthCharged > 0 || p.monthDeducted > 0);
  const peopleList = owing.length ? `<ul class="list">${owing.map(p => `
    <li class="wrap"><div class="main"><div class="title">${esc(p.name)}</div>
      <div class="meta">${owedBreakdown(p, 'This month')}</div></div>
      <div class="amount ${p.balance > 0 ? 'warn-text' : 'good-text'}">${p.balance > 0 ? money(p.balance) : p.balance < 0 ? `You owe ${money(-p.balance)}` : 'Paid up'}</div>
      ${p.balance > 0 ? `<button class="small" data-action="go-pay" data-id="${p.id}">Record payment</button>` : ''}
      ${open('who') ? `<div class="full">${calc([
        ...p.items.map(i => signed(`${esc(i.description)}`, i.amount)),
        ...p.pays.map(x => [`Paid you ${dayLabel(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}`, x.amount, '−']),
        [p.balance < 0 ? 'You owe them' : 'Still owes you', Math.abs(p.balance), '='],
      ])}</div>` : ''}
    </li>`).join('')}</ul>`
    : `<p class="empty">Nobody owes you anything right now. Add people under <button class="link" data-action="tab" data-tab="owed">Owed to me</button>.</p>`;

  const owedLabel = p => `${esc(p.name)}${p.monthDeducted ? ` <span class="muted">(${money(p.monthCharged)} − ${money(p.monthDeducted)} you pay them)</span>` : ''}`;

  // Credit cards: what's charged to each card this month, and what the rest of its payment is.
  const cardBills = items.filter(e => e.kind === 'monthly' && e.category === 'Credit cards').map(c => {
    const onCard = items.filter(e => e.card === c.id);
    const covered = onCard.reduce((s, e) => s + e.amount, 0);
    return { ...c, onCard, covered, payment: billAmount(c, m) };
  }).filter(c => c.onCard.length || c.payment != null);
  const cardSection = `<section class="card">
    <div class="card-head"><h2>Credit cards</h2><span class="muted">${monthLabel(m)}</span></div>
    ${cardBills.length ? `<div class="cc-grid">${cardBills.map(c => `
      <div class="cc">
        <div class="label">${esc(c.description)}</div>
        <div class="value">${money(c.covered)}</div>
        <div class="sub">${c.onCard.length} bill${c.onCard.length === 1 ? '' : 's'} charged to this card
          · payment ${c.payment != null ? money(c.payment) : '<span class="warn-text">not entered</span>'}
          ${c.payment != null ? `· other purchases ${money(Math.max(0, c.payment - c.covered))}` : ''}</div>
        ${detailsBtn(`card-${c.id}`)}
        ${open(`card-${c.id}`) ? calc([
          ...c.onCard.map(e => [`${esc(e.description)}${e.pending ? ' <span class="warn-text">not entered</span>' : ''}`, e.amount, '+']),
          [`Bills on ${esc(c.description)}`, c.covered, '='],
        ]) + (c.payment != null ? calc([
          ['Card payment you entered', c.payment, ''],
          ['Bills on this card (counted on their own)', c.covered, '−'],
          ['Other purchases (counted as the card)', Math.max(0, c.payment - c.covered), '='],
        ]) : '') : ''}
      </div>`).join('')}</div>`
    : '<p class="muted" style="margin:0">No bills are marked as on a card yet. On the Expenses tab, click Edit on a bill and choose <strong>Charged to a card</strong>.</p>'}
  </section>`;

  const statDetails = [
    ['income', 'How Income is calculated', incomes.length
      ? calc([...incomes.map(i => [esc(i.description), i.amount, '+']), ['Income', income, '=']])
      : '<p class="calc-note">No income added yet.</p>'],
    ['spending', 'How Your spending is calculated', calc([
      ['All bills and expenses', spent, ''],
      ...people.filter(p => p.monthCharged).map(p => [`${esc(p.name)} pays you back`, p.monthCharged, '−']),
      ['Your spending', yourShare, '='],
    ], [cardNote, pendingNote].filter(Boolean).join(' '))],
    ['left', 'How Left over is calculated', calc([['Income', income, ''], ['Your spending', yourShare, '−'], ['Left over', left, '=']], pendingNote)],
    ['owed', 'How Still owed to you is calculated', calc([
      ...people.filter(p => p.balance > 0).map(p => [`${esc(p.name)} <span class="muted">(${money(p.net)} owed − ${money(p.monthPaid)} paid)</span>`, p.balance, '+']),
      ['Still owed to you', outstanding, '='],
    ], people.some(p => p.balance < 0) ? 'People you owe money to this month are not included.' : '')],
  ].filter(([k]) => open(k));

  return `
    <div class="stats">
      <div class="stat"><div class="label">Income</div><div class="value">${money(income)}</div>
        <div class="sub">${income ? `monthly pay in ${monthLabel(m, true)}` : '<button class="link" data-action="tab" data-tab="settings">Add your pay</button>'}</div>
        ${detailsBtn('income')}
      </div>
      <div class="stat"><div class="label">Your spending</div><div class="value">${money(yourShare)}</div>
        <div class="sub">${money(spent)} paid out${othersShare ? ` · ${money(othersShare)} covered by others` : ''}${totalBudget ? ` · budget ${money(totalBudget)}` : ''}${pending.length ? ` · <span class="warn-text">${pending.length} bill${pending.length === 1 ? '' : 's'} not entered</span>` : ''}</div>
        ${detailsBtn('spending')}
      </div>
      <div class="stat highlight"><div class="label">Left over</div><div class="value ${left < 0 ? 'warn-text' : 'good-text'}">${money(left)}</div>
        <div class="sub">income minus your spending</div>
        ${detailsBtn('left')}
      </div>
      <div class="stat"><div class="label">Still owed to you</div><div class="value ${outstanding ? 'warn-text' : ''}">${money(outstanding)}</div>
        <div class="sub">${money(collected)} collected this month</div>
        ${detailsBtn('owed')}
      </div>
    </div>
    ${statDetails.map(([k, title, body]) => `<section class="card stat-details">
      <div class="card-head"><h2>${title}</h2><button class="small ghost" data-action="toggle-detail" data-key="${k}">Close</button></div>${body}</section>`).join('')}
    <section class="card total-in">
      <div class="card-head"><h2>Total coming in</h2>${detailsBtn('in')}</div>
      <div class="big-value">${money(totalIn)}</div>
      <div class="muted">Your pay ${money(income)} + ${money(owedNet)} owed to you by others in ${monthLabel(m, true)}</div>
      ${open('in') ? calc([
        ['Monthly pay', income, ''],
        ...people.filter(p => p.net).map(p => signed(owedLabel(p), p.net)),
        ['Total coming in', totalIn, '='],
      ], 'Counts what each person owes for this month, whether or not they have paid yet.') : ''}
    </section>
    ${cardSection}
    ${pending.length ? `<section class="card"><div class="card-head"><h2>Bills to fill in</h2><span class="muted">${monthLabel(m, true)} amounts</span></div>
      <ul class="list">${pending.map(e => `<li class="pending"><div class="main"><div class="title">${esc(e.description)}</div>
        <div class="meta"><span class="chip">${esc(e.category)}</span></div></div>${amountInput(e.id)}</li>`).join('')}</ul></section>` : ''}
    <section class="card"><div class="card-head"><h2>Who owes you</h2><span class="muted">${monthLabel(m)} · ${detailsBtn('who')}</span></div>${peopleList}</section>
    <section class="card"><div class="card-head"><h2>Spending by category</h2><span class="muted">your share · ${detailsBtn('cats')}</span></div><div class="bars">${bars}</div></section>`;
}

function amountLabel(repeat, editing) {
  if (repeat !== 'variable') return 'Amount';
  return editing ? `${monthLabel(view.month, true)} amount (optional)` : "First month's amount (optional)";
}

const RULES = [['full', 'Full amount'], ['half', 'Half'], ['amount', 'Fixed amount'], ['halfRest', 'Half of the rest']];
function payerRowHtml(s = {}) {
  return `<div class="payer-row">
    <select name="payer" aria-label="Who pays you back"><option value="">No one</option>${peopleOptions(s.personId)}</select>
    <select name="rule" aria-label="Their share">${RULES.map(([v, t]) => `<option value="${v}"${s.rule === v ? ' selected' : ''}>${t}</option>`).join('')}</select>
    <input name="ruleValue" type="number" step="0.01" min="0" inputmode="decimal" placeholder="$ amount" aria-label="Fixed amount"
      value="${s.rule === 'amount' ? (s.value / 100).toFixed(2) : ''}"${s.rule === 'amount' ? '' : ' hidden'}>
    <button type="button" class="icon ghost danger" data-action="remove-payer" aria-label="Remove">${ICON_X}</button>
  </div>`;
}

const cardName = id => state.recurring.find(r => r.id === id)?.description ?? 'a removed card';

function editingItem() {
  if (!view.editing) return null;
  const list = view.editing.kind === 'monthly' ? state.recurring : state.expenses;
  return list.find(x => x.id === view.editing.id) || null;
}

const SORTS = {
  'date-desc': ['Date (newest first)', (a, b) => b.date.localeCompare(a.date)],
  'date-asc': ['Date (oldest first)', (a, b) => a.date.localeCompare(b.date)],
  'amount-desc': ['Amount (highest first)', (a, b) => b.amount - a.amount],
  'amount-asc': ['Amount (lowest first)', (a, b) => a.amount - b.amount],
  'name': ['Name (A–Z)', () => 0],
  'category': ['Category', (a, b) => a.category.localeCompare(b.category)],
  'unentered': ['Amount not entered first', (a, b) => !!b.pending - !!a.pending],
};

function renderExpenses() {
  const m = view.month;
  const sort = SORTS[view.sort] ? view.sort : 'date-desc';
  // Name is the tie-breaker for every sort.
  const items = monthItems(m).sort((a, b) => SORTS[sort][1](a, b) || a.description.localeCompare(b.description));
  const ed = editingItem();
  const isMonthly = ed && view.editing.kind === 'monthly';
  const repeat = !ed ? 'once' : !isMonthly ? 'once' : ed.variable ? 'variable' : 'fixed';
  const formDate = ed ? (isMonthly ? `${ed.start}-${pad(ed.day || 1)}` : ed.date) : defaultDate();
  const formAmount = ed ? (repeat === 'variable' ? billAmount(ed, m) : ed.amount) : null;
  const cards = state.recurring.filter(r => r.category === 'Credit cards' && r.id !== ed?.id);
  const list = items.length ? `<ul class="list expense-list">${items.map(e => {
    const others = splitTotal(e.splits);
    const who = (e.splits || []).map(s => `${esc(personName(s.personId))} ${money(s.amount)}`).join(', ')
      + (e.paidTo ? `${e.splits?.length ? ' · ' : ''}paid to ${esc(personName(e.paidTo))}` : '');
    const cardNote = e.card ? ` · on ${esc(cardName(e.card))}` : '';
    const endNote = e.kind === 'monthly' && e.end ? ` · ends ${monthLabel(e.end, true)}` : '';
    const badge = e.kind !== 'monthly' ? '' : `<span class="badge">${e.variable ? 'Monthly · varies' : 'Monthly'}</span>`;
    return `<li${e.pending ? ' class="pending"' : ''}>
      <div class="main">
        <div class="title">${esc(e.description)} ${badge}</div>
        <div class="meta">${dayLabel(e.date)} · <span class="chip">${esc(e.category)}</span>${who ? ` · ${e.splits?.length ? 'owed by ' : ''}${who}` : ''}${cardNote}${endNote}</div>
      </div>
      <div class="amount">${e.variable ? amountInput(e.id, billAmount(e, m)) : money(e.amount)}${e.covered ? `<div class="meta">− ${money(e.covered)} bills on card = ${money(e.amount)}</div>` : ''}${others ? `<div class="meta">you: ${money(e.amount - others)}</div>` : ''}</div>
      <div class="actions">
        <button class="small ghost" data-action="edit" data-kind="${e.kind}" data-id="${e.id}">Edit</button>
        ${e.kind === 'monthly' && e.end !== m ? `<button class="small ghost" data-action="end-recurring" data-id="${e.id}" title="Stop repeating after this month">Stop</button>` : ''}
        <button class="icon ghost danger" data-action="${e.kind === 'monthly' ? 'delete-recurring' : 'delete-expense'}" data-id="${e.id}" aria-label="Delete">${ICON_X}</button>
      </div>
    </li>`;
  }).join('')}</ul>` : `<p class="empty">No expenses for ${monthLabel(m)} yet.</p>`;

  const collapsed = view.addCollapsed && !ed;
  return `
    <section class="card${collapsed ? ' collapsed' : ''}">
      <div class="card-head">
        <h2>${ed ? `Edit “${esc(ed.description)}”` : 'Add an expense'}</h2>
        ${ed ? '' : `<button class="small ghost" data-action="toggle-add" aria-expanded="${!collapsed}">${collapsed ? 'Show ▾' : 'Hide ▴'}</button>`}
      </div>
      ${collapsed ? '' : `
      ${isMonthly ? '<p class="muted" style="margin-top:-6px">Changes to a monthly bill apply to every month it covers, including past ones.</p>' : ''}
      <form id="expenseForm" class="grid-form" autocomplete="off">
        <label>${isMonthly ? 'Starts' : 'Date'}<input type="date" name="date" value="${formDate}" required></label>
        <label>Repeats<select name="repeat"${ed ? ' disabled' : ''}>
          <option value="once"${repeat === 'once' ? ' selected' : ''}>One time</option>
          <option value="fixed"${repeat === 'fixed' ? ' selected' : ''}>Every month, same amount</option>
          <option value="variable"${repeat === 'variable' ? ' selected' : ''}>Every month, amount changes</option>
        </select></label>
        <label><span id="amountLabel">${amountLabel(repeat, !!ed)}</span><input name="amount" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00" value="${formAmount != null ? (formAmount / 100).toFixed(2) : ''}"${repeat === 'variable' ? '' : ' required'}></label>
        <label>Category<select name="category">${categoryOptions(ed ? ed.category : 'Other')}</select></label>
        <label class="wide">Description<input name="description" placeholder="e.g. Family phone plan" value="${ed ? esc(ed.description) : ''}" required></label>
        <div class="wide payers">
          <div class="payers-head">Is someone paying you back for this?</div>
          <div id="payers">${(ed?.splits?.length ? ed.splits : [{}]).map(payerRowHtml).join('')}</div>
          <button type="button" class="small ghost" data-action="add-payer">+ Add another person</button>
        </div>
        <label class="wide">Paid to <span class="muted" style="font-weight:400">(comes off what they owe you)</span>
          <select name="paidTo"><option value="">Nobody</option>${peopleOptions(ed?.paidTo)}</select></label>
        ${cards.length ? `<label class="wide">Charged to a card <span class="muted" style="font-weight:400">(taken off that card's payment so it isn't counted twice)</span>
          <select name="card"><option value="">Not on a card</option>${cards.map(c => `<option value="${c.id}"${ed?.card === c.id ? ' selected' : ''}>${esc(c.description)}</option>`).join('')}</select></label>` : ''}
        ${ed ? `<button type="button" data-action="cancel-edit">Cancel</button>
        <button class="primary" type="submit">Save changes</button>`
        : '<button class="primary wide" type="submit">Add expense</button>'}
      </form>`}
    </section>
    <section class="card">
      <div class="card-head list-head"><h2>${monthLabel(m)} <span class="muted num">${money(items.reduce((s, e) => s + e.amount, 0))}</span></h2>
        <label class="sort">Sort by<select name="sort">${Object.entries(SORTS).map(([k, [label]]) => `<option value="${k}"${k === sort ? ' selected' : ''}>${label}</option>`).join('')}</select></label></div>
      ${list}
    </section>`;
}

function renderOwed() {
  const m = view.month;
  const people = state.people.map(p => ({ ...p, ...personSummary(p.id, m) }));
  const total = people.reduce((s, p) => s + Math.max(0, p.balance), 0);

  const tiles = people.map(p => {
    const open = view.openPerson === p.id;
    return `
    <article class="card owed-tile">
      <div class="owed-name">${esc(p.name)}</div>
      <div class="owed-amount ${p.balance > 0 ? 'warn-text' : p.balance < 0 ? '' : p.monthCharged ? 'good-text' : 'muted'}">${!p.monthCharged && !p.monthPaid && !p.monthDeducted ? money(0) : p.balance > 0 ? money(p.balance) : p.balance < 0 ? `You owe ${money(-p.balance)}` : 'All paid up'}</div>
      <div class="meta">${p.monthCharged || p.monthPaid || p.monthDeducted
        ? owedBreakdown(p, monthLabel(m, true))
        : `Nothing billed in ${monthLabel(m, true)}`}</div>
      <div class="tile-actions">
        <button class="small ghost" data-action="toggle-person" data-id="${p.id}" aria-expanded="${open}">${open ? 'Hide details ▴' : 'Details ▾'}</button>
        ${p.balance > 0 ? `<button class="small primary" data-action="go-pay" data-id="${p.id}">Record payment</button>` : ''}
      </div>
      ${open ? `
      <h4>Billed in ${monthLabel(m, true)}</h4>
      ${p.items.length ? `<ul class="list">${p.items.map(i => `<li><div class="main">${esc(i.description)}<div class="meta">${dayLabel(i.date)}</div></div><div class="amount${i.amount < 0 ? ' good-text' : ''}">${i.amount < 0 ? `−${money(-i.amount)}` : money(i.amount)}</div></li>`).join('')}</ul>` : '<p class="muted">Nothing this month.</p>'}
      <h4>Payments in ${monthLabel(m, true)}</h4>
      ${p.pays.length ? `<ul class="list">${p.pays.map(x => `<li><div class="main">${dayLabel(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}</div><div class="amount good-text">${money(x.amount)}</div><button class="icon ghost danger" data-action="delete-payment" data-id="${x.id}" aria-label="Delete payment">${ICON_X}</button></li>`).join('')}</ul>` : '<p class="muted">No payments yet.</p>'}
      <div class="foot"><button class="small ghost danger" data-action="delete-person" data-id="${p.id}">Remove ${esc(p.name)}</button></div>` : ''}
    </article>`;
  }).join('');

  return `
    <div class="card-head owed-head"><h2>Owed to you</h2><span class="muted">${monthLabel(m)} · total <strong class="num">${money(total)}</strong></span></div>
    ${people.length ? `<div class="owed-grid">${tiles}</div>` : '<p class="empty">Add the people you pay for below.</p>'}
    ${view.payOpen && state.people.length ? `
    <section class="card" id="paySection">
      <div class="card-head"><h2>Record a payment</h2><button class="small ghost" data-action="close-pay">Cancel</button></div>
      <form id="paymentForm" class="grid-form" autocomplete="off">
        <label>From<select name="personId" required>${peopleOptions(view.payPerson)}</select></label>
        <label>Amount<input name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" placeholder="0.00" required></label>
        <label>Date<input type="date" name="date" value="${defaultDate()}" required></label>
        <label>Note<input name="note" placeholder="e.g. Venmo, cash"></label>
        <button class="primary wide" type="submit">Save payment</button>
      </form>
    </section>` : ''}
    <form id="personForm" class="inline-form add-person" autocomplete="off">
      <input name="name" placeholder="Add another person" required>
      <button type="submit">Add</button>
    </form>`;
}

function renderSettings() {
  const used = new Set([...state.expenses, ...state.recurring].map(e => e.category));
  const activeIncome = state.income.filter(i => isActive(i, view.month)).reduce((s, i) => s + i.amount, 0);
  return `
    <section class="card">
      <div class="card-head"><h2>Monthly income</h2><span class="muted num">${money(activeIncome)} / month</span></div>
      ${state.income.length ? `<ul class="list">${state.income.map(i => `
        <li><div class="main"><div class="title">${esc(i.description)}</div>
          <div class="meta">since ${monthLabel(i.start, true)}${i.end ? ` · ended ${monthLabel(i.end, true)}` : ''}</div></div>
          <div class="amount">${money(i.amount)}</div>
          <button class="icon ghost danger" data-action="delete-income" data-id="${i.id}" aria-label="Delete income">${ICON_X}</button></li>`).join('')}</ul>`
        : '<p class="muted" style="margin-top:0">Add your monthly pay to see how much is left over each month.</p>'}
      <form id="incomeForm" class="inline-form" style="margin-top:12px" autocomplete="off">
        <input name="description" placeholder="e.g. Paycheck" required>
        <input name="amount" type="number" step="0.01" min="0.01" inputmode="decimal" placeholder="Per month" required>
        <button type="submit">Add</button>
      </form>
    </section>
    <section class="card">
      <div class="card-head"><h2>Categories &amp; monthly budgets</h2><span class="muted">leave 0 for no budget</span></div>
      <table class="cats">${state.categories.map((c, i) => `
        <tr><td>${esc(c.name)}</td>
          <td><input type="number" min="0" step="1" inputmode="decimal" value="${c.budget / 100 || ''}" placeholder="0" data-budget="${i}" aria-label="${esc(c.name)} budget"></td>
          <td>${used.has(c.name) ? '' : `<button class="icon ghost danger" data-action="delete-category" data-index="${i}" aria-label="Delete category">${ICON_X}</button>`}</td></tr>`).join('')}
      </table>
      <form id="categoryForm" class="inline-form" style="margin-top:12px" autocomplete="off">
        <input name="name" placeholder="New category" required>
        <button type="submit">Add</button>
      </form>
    </section>
    <section class="card">
      <h2>Backup</h2>
      <p class="muted" style="margin-top:0">Your data is saved in this browser only. Export a backup now and then so you never lose it.</p>
      <div class="inline-form" style="flex-wrap:wrap">
        <button data-action="export">Export backup</button>
        <button data-action="import">Import backup</button>
        <button class="danger" data-action="reset">Erase everything</button>
        <input type="file" id="importFile" accept="application/json,.json" hidden>
      </div>
    </section>`;
}

function renderSignIn() {
  return `<section class="card sign-in">
    <h2>Sign in</h2>
    <p class="muted" style="margin-top:0">Your budget is private. Sign in to see it.</p>
    <form id="signInForm" class="grid-form" autocomplete="on">
      <label class="wide">Email<input name="email" type="email" autocomplete="username" required></label>
      <label class="wide">Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="primary wide" type="submit">Sign in</button>
    </form>
  </section>`;
}

function render() {
  document.body.classList.toggle('signed-out', !!view.signedOut);
  document.body.classList.toggle('cloud', !!supa);
  if (view.signedOut) { $('#app').innerHTML = renderSignIn(); return; }
  $('#monthLabel').textContent = monthLabel(view.month);
  $$('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === view.tab)));
  const views = { overview: renderOverview, expenses: renderExpenses, owed: renderOwed, settings: renderSettings };
  $('#app').innerHTML = (view.offline ? `<p class="offline">Not connected to your save file, so changes stay in this browser only.
    Start the app with <code>node server.js</code> and open <strong>http://localhost:8765</strong>.</p>` : '') + views[view.tab]();
}

// ---------- monthly snapshot file ----------
const dollars = c => Math.round(c) / 100;
function monthSnapshot(m) {
  const items = monthItems(m);
  const spent = items.reduce((s, e) => s + e.amount, 0);
  const othersShare = items.reduce((s, e) => s + splitTotal(e.splits), 0);
  const incomes = state.income.filter(i => isActive(i, m));
  const income = incomes.reduce((s, i) => s + i.amount, 0);
  const people = state.people.map(p => ({ ...p, ...personSummary(p.id, m) }));
  const owedNet = people.reduce((s, p) => s + p.monthCharged - p.monthDeducted, 0);
  return {
    month: m,
    monthName: monthLabel(m),
    savedAt: new Date().toLocaleString(),
    totals: {
      income: dollars(income),
      totalComingIn: dollars(income + owedNet),
      allExpenses: dollars(spent),
      coveredByOthers: dollars(othersShare),
      myExpenses: dollars(spent - othersShare),
      leftOver: dollars(income - (spent - othersShare)),
      stillOwedToYou: dollars(people.reduce((s, p) => s + Math.max(0, p.balance), 0)),
      collectedThisMonth: dollars(people.reduce((s, p) => s + p.monthPaid, 0)),
      billsNotEntered: items.filter(e => e.pending).map(e => e.description),
    },
    income: incomes.map(i => ({ description: i.description, amount: dollars(i.amount) })),
    expenses: items.map(e => ({
      date: e.date,
      description: e.description,
      category: e.category,
      repeats: e.kind === 'once' ? 'one time' : e.variable ? 'monthly, amount changes' : 'monthly, same amount',
      amount: e.pending ? null : dollars(e.amount),
      myShare: dollars(e.amount - splitTotal(e.splits)),
      owedBy: e.splits.filter(s => s.amount).map(s => ({ person: personName(s.personId), amount: dollars(s.amount) })),
      ...(e.paidTo && { paidTo: personName(e.paidTo) }),
      ...(e.card && { chargedToCard: cardName(e.card) }),
      ...(e.covered != null && { cardPayment: dollars(e.statement), billsOnCard: dollars(e.covered) }),
    })),
    owedToYou: people.map(p => ({
      person: p.name,
      billed: dollars(p.monthCharged),
      youPayThem: dollars(p.monthDeducted),
      paid: dollars(p.monthPaid),
      stillOwes: dollars(p.balance),
      bills: p.items.map(i => ({ description: i.description, amount: dollars(i.amount) })),
      payments: p.pays.map(x => ({ date: x.date, amount: dollars(x.amount), note: x.note })),
    })),
    creditCards: items.filter(e => e.kind === 'monthly' && e.category === 'Credit cards').map(c => {
      const onCard = items.filter(e => e.card === c.id);
      return {
        card: c.description,
        payment: c.pending ? null : dollars(billAmount(c, m)),
        billsOnCard: dollars(onCard.reduce((s, e) => s + e.amount, 0)),
        otherPurchases: dollars(c.amount),
        bills: onCard.map(e => ({ description: e.description, amount: e.pending ? null : dollars(e.amount) })),
      };
    }).filter(c => c.bills.length || c.payment != null),
  };
}
function downloadJson(data, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- events ----------
const actions = {
  'tab': el => { view.tab = el.dataset.tab; render(); },
  'go-pay': el => {
    view.tab = 'owed'; view.payPerson = el.dataset.id; view.payOpen = true; render();
    const bal = personSummary(el.dataset.id, view.month).balance;
    const amt = $('#paymentForm [name=amount]');
    amt.value = (bal / 100).toFixed(2); amt.focus(); amt.select();
  },
  'delete-expense': el => {
    if (!confirm('Delete this expense?')) return;
    state.expenses = state.expenses.filter(e => e.id !== el.dataset.id); save(); render();
  },
  'end-recurring': el => {
    const r = state.recurring.find(x => x.id === el.dataset.id);
    if (!confirm(`Stop "${r.description}" after ${monthLabel(view.month)}? Past months stay as they are.`)) return;
    r.end = view.month; save(); render(); toast('Will stop after this month');
  },
  'delete-recurring': el => {
    const r = state.recurring.find(x => x.id === el.dataset.id);
    if (!confirm(`Delete "${r.description}" from EVERY month (including past ones)?\n\nTo just stop it going forward, use "Stop" instead.`)) return;
    state.recurring = state.recurring.filter(x => x.id !== r.id); save(); render();
  },
  'delete-payment': el => {
    if (!confirm('Delete this payment?')) return;
    state.payments = state.payments.filter(p => p.id !== el.dataset.id); save(); render();
  },
  'delete-person': el => {
    const id = el.dataset.id;
    const referenced = state.payments.some(p => p.personId === id) ||
      [...state.expenses, ...state.recurring].some(e => e.paidTo === id || (e.splits || []).some(s => s.personId === id));
    if (referenced) { alert(`${personName(id)} has expenses or payments recorded, so they can't be removed without losing history.`); return; }
    state.people = state.people.filter(p => p.id !== id); save(); render();
  },
  'delete-income': el => {
    if (!confirm('Remove this income from every month?')) return;
    state.income = state.income.filter(i => i.id !== el.dataset.id); save(); render();
  },
  'edit': el => {
    view.editing = { kind: el.dataset.kind, id: el.dataset.id }; render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  'cancel-edit': () => { view.editing = null; render(); },
  'sign-out': async () => {
    await saving;
    await supa.auth.signOut();
    state = blankState(); view.signedOut = true; render();
  },
  'toggle-detail': el => {
    const k = el.dataset.key;
    view.openDetails.has(k) ? view.openDetails.delete(k) : view.openDetails.add(k);
    render();
  },
  'add-payer': () => $('#payers').insertAdjacentHTML('beforeend', payerRowHtml()),
  'remove-payer': el => {
    const row = el.closest('.payer-row');
    $$('#payers .payer-row').length > 1 ? row.remove() : row.outerHTML = payerRowHtml();
  },
  'toggle-person': el => { view.openPerson = view.openPerson === el.dataset.id ? null : el.dataset.id; render(); },
  'close-pay': () => { view.payOpen = false; render(); },
  'toggle-add': () => {
    view.addCollapsed = !view.addCollapsed;
    try { localStorage.setItem('budget-tracker-add-collapsed', view.addCollapsed ? '1' : '0'); } catch {}
    render();
  },
  'delete-category': el => {
    state.categories.splice(Number(el.dataset.index), 1); save(); render();
  },
  'export': () => downloadJson(state, `budget-backup-${todayStr()}.json`),
  'save-month': () => {
    downloadJson(monthSnapshot(view.month), `budget-${view.month}-saved-${todayStr()}.json`);
    toast(`${monthLabel(view.month)} saved to a file`);
  },
  'import': () => $('#importFile').click(),
  'reset': () => {
    if (!confirm('Erase ALL data? Export a backup first if you might want it.')) return;
    if (!confirm('Really erase everything? This cannot be undone.')) return;
    state = blankState(); save(); render(); toast('All data erased');
  },
};

document.addEventListener('click', e => {
  const tabBtn = e.target.closest('.tabs button');
  if (tabBtn) { view.tab = tabBtn.dataset.tab; render(); return; }
  const el = e.target.closest('[data-action]');
  if (el && actions[el.dataset.action]) actions[el.dataset.action](el);
});

$('#prevMonth').onclick = () => { view.month = addMonths(view.month, -1); render(); };
$('#nextMonth').onclick = () => { view.month = addMonths(view.month, 1); render(); };
$('#thisMonth').onclick = () => { view.month = currentMonth(); render(); };

const forms = {
  expenseForm(f) {
    const variable = f.repeat.value === 'variable';
    const amount = f.amount.value === '' ? null : toCents(f.amount.value);
    // Whoever pays you back owes the whole thing (100% of each month's amount on variable bills).
    const splits = [];
    for (const row of $$('#payers .payer-row')) {
      const personId = $('[name=payer]', row).value;
      if (!personId) continue;
      const s = { personId, rule: $('[name=rule]', row).value };
      if (s.rule === 'amount') {
        s.value = toCents($('[name=ruleValue]', row).value);
        if (!s.value) { toast('Enter the fixed amount they owe'); return false; }
      }
      splits.push(s);
    }
    if (amount != null && splitTotal(splitShares(splits, amount)) > amount) { toast("Others' shares add up to more than the bill"); return false; }
    const fields = { description: f.description.value.trim(), category: f.category.value, splits, paidTo: f.paidTo.value || null, card: f.card?.value || null };
    const start = f.date.value.slice(0, 7), day = Number(f.date.value.slice(8));
    const ed = editingItem();
    if (ed) {
      if (view.editing.kind === 'monthly') {
        Object.assign(ed, fields, { start, day });
        if (ed.variable) {
          ed.amounts = ed.amounts || {};
          if (amount == null) delete ed.amounts[view.month]; else ed.amounts[view.month] = amount;
        } else ed.amount = amount;
        if (!isActive(ed, view.month)) view.month = ed.start;
      } else {
        Object.assign(ed, fields, { amount, date: f.date.value });
        view.month = start;
      }
      view.editing = null;
      return 'Changes saved';
    }
    const base = { id: uid(), ...fields };
    if (variable) {
      state.recurring.push({ ...base, variable: true, amounts: amount == null ? {} : { [start]: amount }, start, day, end: null });
    } else if (f.repeat.value === 'fixed') {
      state.recurring.push({ ...base, amount, start, day, end: null });
    } else {
      state.expenses.push({ ...base, amount, date: f.date.value });
    }
    view.month = start;
    return 'Expense added';
  },
  paymentForm(f) {
    state.payments.push({ id: uid(), personId: f.personId.value, date: f.date.value, amount: toCents(f.amount.value), note: f.note.value.trim() });
    view.payPerson = f.personId.value;
    view.payOpen = false;
    return `Payment from ${personName(f.personId.value)} recorded`;
  },
  personForm(f) {
    const name = f.name.value.trim();
    if (state.people.some(p => p.name.toLowerCase() === name.toLowerCase())) { toast(`${name} is already added`); return false; }
    state.people.push({ id: uid(), name });
    return `${name} added`;
  },
  incomeForm(f) {
    state.income.push({ id: uid(), description: f.description.value.trim(), amount: toCents(f.amount.value), start: view.month, end: null });
    return 'Income added';
  },
  categoryForm(f) {
    const name = f.name.value.trim();
    if (state.categories.some(c => c.name.toLowerCase() === name.toLowerCase())) { toast('That category exists'); return false; }
    state.categories.push({ name, budget: 0 });
    return 'Category added';
  },
};

async function signIn(f) {
  const button = $('button[type=submit]', f);
  button.disabled = true;
  const { error } = await supa.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
  button.disabled = false;
  if (error) { toast(error.message); return; }
  $('#app').innerHTML = '<p class="empty">Loading…</p>';
  state = await load();
  render();
}

document.addEventListener('submit', e => {
  if (e.target.id === 'signInForm') { e.preventDefault(); signIn(e.target); return; }
  const handler = forms[e.target.id];
  if (!handler) return;
  e.preventDefault();
  const msg = handler(e.target);
  if (msg === false) return;
  save(); render(); toast(msg);
});

document.addEventListener('change', e => {
  if (e.target.name === 'sort') {
    view.sort = e.target.value;
    try { localStorage.setItem('budget-tracker-sort', view.sort); } catch {}
    render();
  }
  if (e.target.name === 'rule') {
    const input = $('[name=ruleValue]', e.target.closest('.payer-row'));
    input.hidden = e.target.value !== 'amount';
    if (!input.hidden) input.focus();
  }
  if (e.target.name === 'repeat') {
    const variable = e.target.value === 'variable';
    $('#amountLabel').textContent = amountLabel(e.target.value, false);
    $('#expenseForm [name=amount]').required = !variable;
  }
  if (e.target.dataset.variable) {
    const r = state.recurring.find(x => x.id === e.target.dataset.variable);
    r.amounts = r.amounts || {};
    if (e.target.value === '') delete r.amounts[view.month];
    else r.amounts[view.month] = toCents(e.target.value);
    save();
    toast(`${r.description}: ${e.target.value === '' ? 'cleared' : 'saved'} for ${monthLabel(view.month, true)}`);
    // Re-render after focus has moved, then put focus back where the user tabbed to.
    setTimeout(() => {
      const next = document.activeElement?.dataset?.variable;
      render();
      if (next) $(`[data-variable="${next}"]`)?.focus();
    });
  }
  if (e.target.dataset.budget !== undefined) {
    const c = state.categories[Number(e.target.dataset.budget)];
    c.budget = toCents(e.target.value) || 0;
    save();
    toast(`${c.name} budget saved`);
  }
  if (e.target.id === 'importFile' && e.target.files[0]) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!Array.isArray(data.expenses) || !Array.isArray(data.people)) throw new Error('bad file');
        if (!confirm('Replace all current data with this backup?')) return;
        state = migrate({ ...blankState(), ...data }); save(); render(); toast('Backup imported');
      } catch { alert("That file doesn't look like a Budget Tracker backup."); }
    };
    reader.readAsText(e.target.files[0]);
  }
});

// Enter in an inline bill amount saves it.
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset?.variable) e.target.blur();
});

(async () => {
  $('#app').innerHTML = '<p class="empty">Loading…</p>';
  try { state = await load(); }
  catch (e) { console.warn(e); $('#app').innerHTML = `<p class="offline">Could not load your budget: ${esc(e.message)}</p>`; return; }
  render();
})();
