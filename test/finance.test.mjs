import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../app/finance.mjs";

const EUR = 100; // cents
const monthly = (growth) => (1 + growth / 100) ** (1 / 12) - 1;
const close = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-6 * Math.max(1, Math.abs(expected)), `${what}: ${actual} is not ${expected}`);

// A store with the given parts. Expenses and income without a start or end
// get none, except that income ends at retirement, as in the app.
function store(parts = {}) {
  const s = { ...F.emptyStore(), ...parts };
  s.expenses = s.expenses.map((item) => ({ from: null, until: null, ...item }));
  s.income = s.income.map((item) => ({ from: null, until: { at: "retirement" }, ...item }));
  s.records = s.records.map((record) => ({ oneOff: 0, ...record }));
  s.accounts = s.accounts.map((account) => ({ kind: "invested", ...account }));
  return s;
}

// A store for fiOutlook with an FI number of `goal` for good (one expense,
// no buffer, 4 %) and a portfolio of `value` in October 2026, after
// `payIn` a month for a year; `rate` is the expected return.
function outlookStore({ value = 0, payIn = 0, goal = 0, rate = 0, inflation = 0, settings = {}, events = [], changes = [] } = {}) {
  return store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, withdrawalRate: 4, expectedReturn: rate, inflation, ...settings },
    expenses: goal ? [{ id: "e", name: "E", category: "", amount: goal / 300, everyMonths: 1, active: true, essential: false }] : [],
    accounts: [{ id: "a", name: "A" }],
    records: Array.from({ length: 12 }, (_, k) => ({ month: F.addMonths("2025-11", k), account: "a", value, payIn })),
    events,
    payInChanges: changes,
  });
}
// Its outlook in November 2026.
const outlook = (parts) => F.fiOutlook(outlookStore(parts), "2026-11");

// The months until `start`, with `payIn` a month at `rate` % a year,
// reaches `goal`, which rises by `inflation` % a year; null after
// MAX_PROJECTION_MONTHS. Worked out by hand, to check the outlook with.
function monthsTo(start, payIn, rate, goal, inflation = 0) {
  let value = start;
  for (let n = 0; n <= F.MAX_PROJECTION_MONTHS; n++) {
    if (n > 0) value = Math.max(0, value * (1 + monthly(rate)) + payIn);
    if (value >= F.inflated(goal, inflation, n)) return n;
  }
  return null;
}

// The same, with paid(n) paid in the nth month after `start`.
function monthsWith(start, paid, rate, goal, inflation = 0) {
  let value = start;
  for (let n = 0; n <= F.MAX_PROJECTION_MONTHS; n++) {
    if (n > 0) value = Math.max(0, value * (1 + monthly(rate)) + paid(n));
    if (value >= F.inflated(goal, inflation, n)) return n;
  }
  return null;
}

// Settings as versions 7 to 11 had them: without the emergency fund and
// the future pay-in; as version 12 had them, without the future pay-in;
// as version 13 had them, without the choice to raise pay-ins; and as
// version 14 had them, without the coast pay-in.
const SETTINGS_V19 = (({ lifeExpectancy, ...rest }) => rest)(F.DEFAULT_SETTINGS);
const SETTINGS_V14 = (({ coastPayIn, ...rest }) => rest)(SETTINGS_V19);
const SETTINGS_V13 = (({ payInsRiseWithInflation, ...rest }) => rest)(SETTINGS_V14);
const SETTINGS_V12 = (({ futurePayIn, ...rest }) => rest)(SETTINGS_V13);
const SETTINGS_V11 = (({ emergencyMonths, ...rest }) => rest)(SETTINGS_V12);
// An empty store as versions 14 to 16 had it, without a flat; and as
// versions 10 to 13 had it, also without planned pay-in changes.
// An empty store as version 19 had it: without the life expectancy and
// the Altersvorsorgedepot category.
const oldCategories = ({ expenses, income }) => ({ expenses, income });
const withoutSchedules = ({ payInSchedules, purchases, trips, tripAllowance, categories, ...rest }) =>
  ({ ...rest, categories: oldCategories(categories) });
const EMPTY_V19 = {
  ...withoutSchedules(F.emptyStore()),
  version: 19,
  settings: SETTINGS_V19,
  categories: { expenses: F.emptyStore().categories.expenses, income: F.emptyStore().categories.income.filter((name) => name !== F.DEPOT) },
};
const EMPTY_V16 = (({ flat, ...rest }) => rest)(EMPTY_V19);
const EMPTY_V13 = (({ payInChanges, ...rest }) => rest)(EMPTY_V16);

// What upgrading a file of version 19 or before to 20 adds to it: a life
// expectancy of 120, the Altersvorsorgedepot category, and no depot inputs.
const withV20 = (s) => ({
  ...s,
  payInSchedules: [],
  purchases: [], tripAllowance: { annual: 0, retirementAnnual: null }, trips: [],
  settings: { lifeExpectancy: 120, ...s.settings },
  categories: { ...s.categories, income: [...new Set([...s.categories.income, F.DEPOT, F.FLATSHARE])].sort((a, b) => a.localeCompare(b)), purchases: F.STARTER_CATEGORIES.purchases },
  income: s.income.map((item) => ({ ...item, depot: null, changes: [], active: true })),
});

// An upgraded store without what versions after 7 added, to compare with
// the file it came from.
function withoutLater({ events, payInChanges, payInSchedules, purchases, trips, tripAllowance, flat, ...s }) {
  const plain = ({ from, until, ...item }) => item;
  return {
    ...s,
    categories: { expenses: s.categories.expenses, income: s.categories.income.filter((name) => name !== F.STATE_PENSION && name !== F.DEPOT && name !== F.FLATSHARE) },
    settings: (({ emergencyMonths, futurePayIn, payInsRiseWithInflation, coastPayIn, lifeExpectancy, ...rest }) => rest)(s.settings),
    expenses: s.expenses.map(({ essential, ...item }) => plain(item)),
    income: s.income.map(({ pension, depot, changes, active, ...item }) => plain(item)),
    records: s.records.map(({ oneOff, ...record }) => record),
    accounts: s.accounts.map(({ kind, ...account }) => account),
  };
}

test("parseMoney reads German and English amounts", () => {
  const cases = {
    "12": 1200,
    "12,5": 1250,
    "12.50": 1250,
    "1.234": 123400,
    "1,234": 123400,
    "1.234,56": 123456,
    "1,234.56": 123456,
    "1 234,56 €": 123456,
    "€1,234,567.89": 123456789,
    "12.345.678": 1234567800,
    "-50": -5000,
    "−50,25": -5025,
    "+7": 700,
    ",5": 50,
    "EUR 3": 300,
    "12 usd": 1200,
    "CHF 1.234,50": 123450,
    "$-3": -300,
    "EUR -50": -5000,
    "eur+50": 5000,
    "USD −50,25": -5025,
    "£ 4": 400,
    "0": 0,
  };
  for (const [text, cents] of Object.entries(cases)) {
    assert.deepEqual(F.parseMoney(text), { ok: true, cents }, text);
  }
});

test("parseMoney rejects what it cannot read safely", () => {
  for (const text of ["", "abc", "1,2,3", "0.123", "1.23456", "12.3.4", "1.234.56,7", "1,234,5", "--5", "12a", "1abc", "abc 5"]) {
    assert.equal(F.parseMoney(text).ok, false, text);
  }
});

test("parseMoney errors leave out the typed amount, which hide amounts would show", () => {
  for (const text of ["1.234,567", "12.34.567", "98765abc", "123456789012345678"]) {
    const { ok, error } = F.parseMoney(text);
    assert.equal(ok, false, text);
    assert.doesNotMatch(error, /[0-9]/, `${text}: ${error}`);
  }
});

test("parsePercent", () => {
  assert.deepEqual(F.parsePercent("3,5"), { ok: true, value: 3.5 });
  assert.deepEqual(F.parsePercent("4 %"), { ok: true, value: 4 });
  assert.equal(F.parsePercent("x").ok, false);
  assert.equal(F.parsePercent("").ok, false);
  assert.equal(F.parsePercent("3.125").ok, false);
});

test("parsePercent takes up to the given number of decimals", () => {
  const six = { decimals: 6 };
  assert.deepEqual(F.parsePercent("3.333333", six), { ok: true, value: 3.333333 });
  assert.deepEqual(F.parsePercent("3,141593 %", six), { ok: true, value: 3.141593 });
  assert.deepEqual(F.parsePercent("0.000001", six), { ok: true, value: 0.000001 });
  // Three decimals are decimals, not a thousands separator as in money.
  assert.deepEqual(F.parsePercent("3.500", six), { ok: true, value: 3.5 });
  assert.deepEqual(F.parsePercent(",5", six), { ok: true, value: 0.5 });
  assert.match(F.parsePercent("3.1234567", six).error, /more than 6 decimals/);
  assert.equal(F.parsePercent("1.000,5", six).ok, false);
  assert.equal(F.parsePercent(".", six).ok, false);
});

test("parseDate reads YYYY-MM-DD, YYYY.MM.DD and DD.MM.YYYY", () => {
  const cases = {
    "2026-10-31": "2026-10-31",
    "2026.10.31": "2026-10-31",
    "31.10.2026": "2026-10-31",
    " 2026-1-5 ": "2026-01-05",
    "1.3.2025": "2025-03-01",
    "29.02.2024": "2024-02-29",
  };
  for (const [text, date] of Object.entries(cases)) assert.equal(F.parseDate(text), date, text);
  const wrong = [
    "2026-10", "10.2026", "10/2026", // a month without a day
    "2026/10/31", "10/31/2026", "31-10-2026", "2026-10.31", "Oct 31 2026", "", "2026",
    "2026-13-01", "32.10.2026", "31.11.2026", "29.02.2026", "0.10.2026", "31.10.1899",
  ];
  for (const text of wrong) assert.equal(F.parseDate(text), null, text);
});

test("parseMonth reads the month's number, then a four-digit year; or year first with a separator", () => {
  const cases = {
    "12027": "2027-01", // typed 1 2 0 2 7
    "122027": "2027-12",
    "012027": "2027-01",
    "1 2027": "2027-01",
    "01/2027": "2027-01",
    "1.2027": "2027-01",
    "1-2027": "2027-01",
    " 11 / 2026 ": "2026-11",
    "2027-01": "2027-01",
    "2027-1": "2027-01",
    "2027.12": "2027-12",
    "12 1899": "1899-12", // any four-digit year, as stored months have
    "1 2201": "2201-01",
  };
  for (const [text, month] of Object.entries(cases)) assert.equal(F.parseMonth(text), month, text);
  const wrong = [
    "", "2027", "1", "12", "1202", // no year yet
    "0 2027", "13 2027", "132027", "002027", "2027-13", "2027-0", // no such month
    "1 27", "1/27", "1 20270", "202701", // a year of four digits, after the month without a separator
    "Jan 2027", "1/2027/1", "1 2027 x", "1,2027",
  ];
  for (const text of wrong) assert.equal(F.parseMonth(text), null, text);
  for (const month of ["2027-01", "2026-11", "1990-12"]) assert.equal(F.parseMonth(F.monthToText(month)), month, month);
  assert.equal(F.monthToText("2027-01"), "01/2027");
});

test("daysInMonth", () => {
  assert.equal(F.daysInMonth("2026-01"), 31);
  assert.equal(F.daysInMonth("2026-02"), 28);
  assert.equal(F.daysInMonth("2024-02"), 29);
  assert.equal(F.daysInMonth("2026-11"), 30);
});

test("month arithmetic", () => {
  assert.equal(F.addMonths("2026-11", 2), "2027-01");
  assert.equal(F.addMonths("2026-01", -1), "2025-12");
  assert.equal(F.currentMonth(new Date(2026, 10, 15)), "2026-11");
});

test("metrics: income, expenses with buffer, FI number", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 10 },
    income: [
      { id: "i1", name: "Salary", category: "Work", amount: 3000 * EUR, everyMonths: 1 },
      { id: "i2", name: "Bonus", category: "Work", amount: 1200 * EUR, everyMonths: 12 },
    ],
    expenses: [
      { id: "e1", name: "Rent", category: "Housing", amount: 1000 * EUR, everyMonths: 1 },
      { id: "e2", name: "Insurance", category: "Insurance", amount: 300 * EUR, everyMonths: 3 },
      { id: "e3", name: "Car tax", category: "Car", amount: 1200 * EUR, everyMonths: 12 },
    ],
  });
  const m = F.metrics(s);
  assert.equal(m.income, 3100 * EUR);
  assert.equal(m.baseExpenses, 1200 * EUR);
  assert.equal(m.buffer, 120 * EUR);
  assert.equal(m.expenses, 1320 * EUR);
  assert.equal(m.multiple, 25);
  assert.equal(m.fiNumber, 1320 * 12 * 25 * EUR);
  assert.equal(m.portfolio, null);
  assert.equal(m.investmentRate, null);
  assert.equal(m.fiProgress, null);
});

test("inactive expenses count nowhere until they are active again", () => {
  const rent = { id: "e1", name: "Rent", category: "Housing", amount: 1000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: false };
  const gym = { id: "e2", name: "Gym", category: "Leisure", amount: 600 * EUR, everyMonths: 12, from: null, until: null, active: false, essential: false };
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS },
    expenses: [rent, gym],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 33000 * EUR, payIn: 0 }],
  });
  const m = F.metrics(s);
  assert.equal(m.baseExpenses, 1000 * EUR);
  assert.equal(m.buffer, 100 * EUR);
  assert.equal(m.fiNumber, 1100 * 12 * 25 * EUR);
  assert.equal(m.fiProgress, 33000 / 330000);
  assert.deepEqual(F.counted(s.expenses), [rent]);
  assert.deepEqual(F.counted(s.income), []);
  assert.equal(F.parseStore(JSON.parse(JSON.stringify(s))).ok, true);

  const again = F.saveItem(s, "expenses", { ...gym, active: true }).store;
  assert.equal(F.metrics(again).baseExpenses, 1050 * EUR);
  assert.equal(s.expenses[1].active, false, "the original is untouched");
});

test("deactivating income leaves its amounts and schedule intact but excludes it from totals and forecasts", () => {
  const base = outlookStore({ goal: 300000 * EUR, settings: { birthYear: 1960 } });
  const rent = { id: "r", name: "Rent", category: "Side income", amount: 300 * EUR, everyMonths: 1, from: null, until: null,
    changes: [{ from: { month: "2026-10" }, amount: 0 }, { from: { month: "2027-04" }, amount: 600 * EUR }] };
  const s = F.saveItem(base, "income", rent).store;
  assert.equal(s.income[0].active, true);
  const off = F.toggleItemActive(s, "income", rent.id);
  assert.deepEqual(off.income, [{ ...s.income[0], active: false }]);
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(off))), { ok: true, store: off });
  const m = F.metrics(off, "2027-04");
  assert.equal(m.income, 0);
  assert.equal(m.budget.income.inactive[0].amount, 600 * EUR);
  assert.deepEqual(F.fiNumberParts(off, F.monthIndex("2026-11")), F.fiNumberParts(base, F.monthIndex("2026-11")));
  assert.deepEqual(F.fiOutlook(off, "2026-11").forecast(), F.fiOutlook(base, "2026-11").forecast());
  const edited = F.saveItem(off, "income", { ...rent, name: "Room rent" }).store;
  assert.equal(edited.income[0].active, false);
  const on = F.toggleItemActive(edited, "income", rent.id);
  assert.equal(F.metrics(on, "2026-09").income, 300 * EUR);
  assert.equal(F.metrics(on, "2026-11").income, 0);
  assert.equal(F.metrics(on, "2027-04").income, 600 * EUR);
});

test("portfolio: accounts keep their last value through gaps", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    records: [
      { month: "2026-01", account: "a", value: 1000, payIn: 100 },
      { month: "2026-01", account: "b", value: 500, payIn: 0 },
      { month: "2026-03", account: "a", value: 1300, payIn: 100 },
    ],
  });
  assert.deepEqual(F.portfolioSeries(s), [
    { month: "2026-01", value: 1500, payIn: 100, oneOff: 0, invested: 1500 },
    { month: "2026-02", value: 1500, payIn: 0, oneOff: 0, invested: 1500 },
    { month: "2026-03", value: 1800, payIn: 100, oneOff: 0, invested: 1600 },
  ]);
});

test("portfolio: what an account held in its first month counts as paid in", () => {
  // B is tracked from February on and already held 2,000 then, 300 of them
  // paid in that month. Only the 100 the value rose by beyond pay-ins is gain.
  const s = store({
    accounts: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    records: [
      { month: "2026-01", account: "a", value: 1000, payIn: 1000 },
      { month: "2026-02", account: "a", value: 1100, payIn: 50 },
      { month: "2026-02", account: "b", value: 2000, payIn: 300 },
    ],
  });
  const series = F.portfolioSeries(s);
  assert.deepEqual(series.map((m) => [m.value, m.payIn, m.invested]), [[1000, 1000, 1000], [3100, 350, 3050]]);
  assert.deepEqual(F.metrics(s).payIn, { amount: 675, months: 2, change: null }, "the pay-in average still counts only pay-ins");
});

test("investment rate uses the average pay-in of the last 12 months", () => {
  const records = [];
  // 14 months: 2025-01 .. 2026-02. The first two months pay in 10,000 each
  // and must not count; the last 12 pay in 500 each, except one with 1,100.
  for (let i = 0; i < 14; i++) {
    const month = F.addMonths("2025-01", i);
    const payIn = i < 2 ? 10000 * EUR : month === "2025-12" ? 1100 * EUR : 500 * EUR;
    records.push({ month, account: "a", value: (i + 1) * 1000 * EUR, payIn });
  }
  const s = store({
    accounts: [{ id: "a", name: "A" }],
    records,
    income: [{ id: "i", name: "Salary", category: "", amount: 2000 * EUR, everyMonths: 1 }],
    expenses: [{ id: "e", name: "Rent", category: "", amount: 1000 * EUR, everyMonths: 1 }],
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0 },
  });
  const m = F.metrics(s);
  assert.deepEqual(m.payIn, { amount: 550 * EUR, months: 12, change: null });
  assert.equal(m.investmentRate, 550 / 2000);
  assert.equal(m.portfolio, 14000 * EUR);
  assert.equal(m.latestMonth, "2026-02");
  assert.equal(m.fiNumber, 300000 * EUR);
  assert.equal(m.fiProgress, 14000 / 300000);
});

test("with less than 12 months of history the average uses the months there are", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2026-09", account: "a", value: 0, payIn: 300 },
      { month: "2026-11", account: "a", value: 0, payIn: 600 },
    ],
  });
  // Sep, Oct (nothing paid in), Nov
  assert.deepEqual(F.metrics(s).payIn, { amount: 300, months: 3, change: null });
});

test("incomeSplit: estimated expenses before buffer, the average pay-in, and the rest", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 10 },
    income: [{ id: "i", name: "Salary", category: "", amount: 3000 * EUR, everyMonths: 1 }],
    expenses: [{ id: "e", name: "Rent", category: "", amount: 1800 * EUR, everyMonths: 1, active: true }],
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2026-09", account: "a", value: 1000 * EUR, payIn: 400 * EUR },
      { month: "2026-10", account: "a", value: 2000 * EUR, payIn: 800 * EUR },
    ],
  });
  // 3,000 income: 1,800 estimated expenses before buffer, 600 paid in on average.
  assert.deepEqual(F.incomeSplit(F.metrics(s)), { expenses: 1800 * EUR, invested: 600 * EUR, leftOver: 600 * EUR, over: 0 });

  const more = F.saveMonth(s, "2026-10", [{ account: "a", value: 2000 * EUR, payIn: 2200 * EUR }]);
  assert.deepEqual(F.incomeSplit(F.metrics(more)), { expenses: 1800 * EUR, invested: 1300 * EUR, leftOver: 0, over: 100 * EUR });

  const out = F.saveMonth(s, "2026-10", [{ account: "a", value: 2000 * EUR, payIn: -1000 * EUR }]);
  assert.deepEqual(F.incomeSplit(F.metrics(out)), { expenses: 1800 * EUR, invested: 0, leftOver: 1200 * EUR, over: 0 }, "withdrawals invest nothing");

  assert.deepEqual(F.incomeSplit(F.metrics({ ...s, records: [] })), { expenses: 1800 * EUR, invested: 0, leftOver: 1200 * EUR, over: 0 });
  assert.equal(F.incomeSplit(F.metrics({ ...s, income: [] })), null);
});

test("gains: the change in value minus what went in, with a Modified Dietz return", () => {
  const series = [
    { month: "2026-08", value: 1000, payIn: 1000, invested: 1000 },
    { month: "2026-09", value: 1100, payIn: 0, invested: 1000 },
    { month: "2026-10", value: 1300, payIn: 100, invested: 1100 },
  ];
  // From August's 1,000: 300 more, 100 of it paid in, in the middle of the
  // second of two months, so invested for a quarter of the time.
  assert.deepEqual(F.gains(series), { gain: 200, months: 2, paid: 100, rate: 200 / 1025 });
  assert.deepEqual(F.gains(series, 1), { gain: 100, months: 1, paid: 100, rate: 100 / 1150 });
  assert.equal(F.gains(series.slice(0, 1)), null);
  assert.deepEqual(F.gains([{ value: 0, payIn: 0, invested: 0 }, { value: 0, payIn: 0, invested: 0 }]), { gain: 0, months: 1, paid: 0, rate: null });
});

test("gains: what an account held when it was first entered is no gain", () => {
  // A second broker account with 50,000 is entered from March on: the
  // portfolio is 50,000 more, and none of it is a gain.
  const s = store({
    accounts: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    records: [
      { month: "2026-01", account: "a", value: 10000 * EUR, payIn: 0 },
      { month: "2026-02", account: "a", value: 10100 * EUR, payIn: 0 },
      { month: "2026-03", account: "a", value: 10700 * EUR, payIn: 500 * EUR },
      { month: "2026-03", account: "b", value: 50000 * EUR, payIn: 300 * EUR },
    ],
  });
  const g = F.gains(F.portfolioSeries(s));
  // A: 700 more, 500 of it paid in. B: all of its 50,000 went in.
  assert.equal(g.gain, 200 * EUR);
  assert.equal(g.paid, 50500 * EUR);
  // 10,000 from the start, and 50,500 for a quarter of the two months.
  close(g.rate, 200 / (10000 + 50500 / 4), "rate");
  assert.equal(F.metrics({ ...s, settings: { ...F.DEFAULT_SETTINGS } }, "2026-04").gains.gain, 200 * EUR);
});

test("metrics: gains over the last 12 months, expenses covered", () => {
  const records = [];
  // 14 months, 2025-01 .. 2026-02: 1,000 more each month, 500 of it paid in.
  for (let i = 0; i < 14; i++) records.push({ month: F.addMonths("2025-01", i), account: "a", value: (i + 1) * 1000 * EUR, payIn: 500 * EUR });
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0 },
    accounts: [{ id: "a", name: "A" }],
    records,
    expenses: [{ id: "e", name: "Rent", category: "", amount: 1000 * EUR, everyMonths: 1, active: true }],
  });
  const m = F.metrics(s);
  // From 2025-02 (2,000) to 2026-02 (14,000): 12,000 more, 6,000 paid in.
  assert.equal(m.gains.months, 12);
  assert.equal(m.gains.gain, 6000 * EUR);
  assert.equal(m.gains.paid, 6000 * EUR);
  // Each pay-in invested for (12 - i - 0.5) / 12 of the time: 3,000 in all.
  assert.ok(Math.abs(m.gains.rate - 6000 / (2000 + 3000)) < 1e-12, String(m.gains.rate));
  assert.equal(m.coveredMonths, 14);
  assert.equal(F.metrics({ ...s, expenses: [] }).coveredMonths, null);
  assert.equal(F.metrics({ ...s, records: [] }).coveredMonths, null);
  assert.equal(F.metrics({ ...s, records: [] }).gains, null);
});

test("missingMonths: after the latest month up to last month", () => {
  assert.equal(F.missingMonths("2026-10", "2026-11"), null, "last month has values");
  assert.equal(F.missingMonths("2026-11", "2026-11"), null, "this month has values already");
  assert.equal(F.missingMonths(null, "2026-11"), null, "no values at all");
  assert.deepEqual(F.missingMonths("2026-09", "2026-11"), { from: "2026-10", to: "2026-10", count: 1 });
  assert.deepEqual(F.missingMonths("2025-11", "2026-02"), { from: "2025-12", to: "2026-01", count: 2 });
});

test("FI outlook: the Path to FI chart at the expected return and 2 points less and more", () => {
  // At 0 % a year, 100 a month reaches 1,200 after 12 months.
  const flat = outlook({ value: 0, payIn: 100, goal: 1200 }).path();
  assert.deepEqual(flat.rates, { low: -2, mid: 0, high: 2 });
  assert.equal(flat.reach.mid, "2027-10");
  assert.equal(flat.reach.high, "2027-10", "in the 12th month at 2 % too, a bit above 1,200");
  assert.equal(flat.reach.low, "2027-11");
  assert.deepEqual(flat.points[0], { month: "2026-11", low: 100, mid: 100, high: flat.points[0].high, goal: 1200 });

  const start = 50000 * EUR;
  const payIn = 1250 * EUR;
  const goal = 675000 * EUR;
  const p = outlook({ value: start, payIn, goal, rate: 5 }).path();
  const months = monthsTo(start, payIn, 5, goal);
  assert.equal(p.reach.mid, F.addMonths("2026-10", months));
  assert.ok(months > 20 * 12 && months < 22 * 12, `${months} months`);
  assert.equal(p.reach.high, F.addMonths("2026-10", monthsTo(start, payIn, 7, goal)));
  assert.equal(p.reach.low, F.addMonths("2026-10", monthsTo(start, payIn, 3, goal)));
  const shown = F.monthIndex(p.reach.low) - F.monthIndex("2026-10");
  assert.equal(p.points.length, Math.ceil(shown * 1.1), "until a little after the low projection gets there");
  assert.equal(p.points.at(-1).month, F.addMonths("2026-10", p.points.length));
  for (const point of p.points) assert.ok(point.low <= point.mid && point.mid <= point.high);
});

test("FI outlook: the FI number rises by the inflation", () => {
  const start = 50000 * EUR;
  const payIn = 1250 * EUR;
  const goal = 675000 * EUR;
  const p = outlook({ value: start, payIn, goal, rate: 8, inflation: 3 }).path();
  assert.deepEqual(p.rates, { low: 6, mid: 8, high: 10 });
  close(p.points[11].goal, goal * 1.03, "a year on");
  for (const k of ["low", "mid", "high"]) {
    assert.equal(p.reach[k], F.addMonths("2026-10", monthsTo(start, payIn, p.rates[k], goal, 3)), k);
  }
  const n = F.monthIndex(p.reach.mid) - F.monthIndex("2026-10");
  assert.ok(p.points[n - 1].mid >= p.points[n - 1].goal && p.points[n - 2].mid < p.points[n - 2].goal);
  // Later than without inflation, with the same pay-ins.
  assert.ok(p.reach.mid > outlook({ value: start, payIn, goal, rate: 8 }).path().reach.mid);
  // With nothing paid in, it comes in the same month as today's FI number
  // at the return after inflation.
  const real = (1.08 / 1.03 - 1) * 100;
  const months = monthsTo(100000 * EUR, 0, 8, 675000 * EUR, 3);
  assert.equal(months, monthsTo(100000 * EUR, 0, real, 675000 * EUR));
  assert.equal(outlook({ value: 100000 * EUR, goal: 675000 * EUR, rate: 8, inflation: 3 }).milestones().fi.months, months);
});

test("FI outlook: no goal, at the goal already, out of reach, close by", () => {
  assert.equal(outlook({ value: 100, payIn: 10, rate: 5 }).path(), null, "no expenses, no FI number");

  const there = outlook({ value: 1200, payIn: 10, goal: 1200, rate: 5 }).path();
  assert.deepEqual(there.reach, { low: "2026-10", mid: "2026-10", high: "2026-10" });
  assert.deepEqual(there.points, []);

  const never = outlook({ value: 100, payIn: 0, goal: 999999900, rate: 1 }).path();
  assert.deepEqual(never.reach, { low: null, mid: null, high: null });
  assert.equal(never.points.length, F.MAX_PROJECTION_MONTHS);

  // Only the high return gets there: 1.02^35 is 2.0, so in 35 years; the
  // mid one at 0 % never does. The chart runs to 1.5 times that, and a bit.
  const high = outlook({ value: 1200, payIn: 0, goal: 2400, rate: 0 }).path();
  assert.equal(high.reach.mid, null);
  assert.equal(high.reach.high, "2061-11");
  assert.equal(high.points.length, Math.ceil(421 * 1.5 * 1.1));

  // A month away: the chart still shows a year.
  const soon = outlook({ value: 1190, payIn: 10, goal: 1200, rate: 5 }).path();
  assert.equal(soon.reach.mid, "2026-11");
  assert.equal(soon.points.length, 12);
});

test("FI outlook: a withdrawal on average counts as nothing paid in", () => {
  const o = outlook({ value: 1000 * EUR, payIn: -500 * EUR, goal: 5000 * EUR, rate: 5 });
  assert.deepEqual(o.payIn, { amount: -500 * EUR, months: 12, change: null, invested: 0, withdrawal: true, changes: [], rises: false });
  const zero = outlook({ value: 1000 * EUR, payIn: 0, goal: 5000 * EUR, rate: 5 });
  assert.deepEqual(o.path(), zero.path(), "the chart");
  assert.deepEqual(o.milestones(), zero.milestones(), "the milestones");
  assert.deepEqual(o.forecast(), zero.forecast(), "the Forecast");
  assert.equal(outlook({ payIn: 1234.4 }).payIn.invested, 1234, "in whole cents");
  assert.deepEqual(F.fiOutlook(store(), "2026-11").payIn, { amount: null, months: null, change: null, invested: 0, withdrawal: false, changes: [], rises: false });
  // An own future pay-in is never a withdrawal.
  const own = F.fiOutlook(F.saveSettings(outlookStore({ value: 1000 * EUR, payIn: -500 * EUR, goal: 5000 * EUR }), { futurePayIn: 200 * EUR }), "2026-11");
  assert.deepEqual(own.payIn, { amount: 200 * EUR, months: null, change: null, invested: 200 * EUR, withdrawal: false, changes: [], rises: false });
});

test("scheduled income changes replace the net payment from a month or age without changing pay-ins", () => {
  const s = outlookStore({ payIn: 1000 * EUR, settings: { birthYear: 1990 }, goal: 300000 * EUR });
  const salary = { id: "s", name: "Salary", category: "Work", amount: 4000 * EUR, everyMonths: 1, from: null, until: { at: "retirement" },
    changes: [{ from: { age: 40 }, amount: 3000 * EUR }, { from: { month: "2027-04" }, amount: 4500 * EUR }, { from: { month: "2029-12" }, amount: 0 }] };
  const saved = F.saveItem(s, "income", salary);
  assert.equal(saved.ok, true, saved.error);
  const plan = saved.store;
  for (const [month, amount] of [["2027-03", 4000], ["2027-04", 4500], ["2029-11", 4500], ["2029-12", 0], ["2030-01", 3000], ["2057-01", 0]]) {
    const m = F.metrics(plan, month);
    assert.equal(m.income, amount * EUR, month);
    assert.equal(m.payIn.amount, 1000 * EUR);
    if (amount) assert.equal(F.byCategory(m.budget.income.now)[0].monthly, amount * EUR);
  }
  assert.equal(plan.income[0].amount, 4000 * EUR);
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(plan))), { ok: true, store: plan });
  assert.deepEqual(F.fiOutlook(plan, "2026-11").forecast(), F.fiOutlook(s, "2026-11").forecast());
  const noAge = F.saveSettings(plan, { birthYear: null });
  assert.equal(F.metrics(noAge, "2031-02").income, 0);
  assert.equal(F.parseStore(noAge).ok, true);
});

test("income changes after retirement count in the bridge and forecast at the payment interval", () => {
  const s = outlookStore({ goal: 300000 * EUR, settings: { birthYear: 1960, retirementAge: 67 } });
  const jan = F.monthIndex("2027-01");
  s.income = [{ name: "Rent", amount: 300 * EUR, everyMonths: 3, from: null, until: null,
    changes: [{ from: { month: "2027-04" }, amount: 900 * EUR }] }];
  assert.equal(F.needIn(s, jan, jan), 900 * EUR);
  assert.equal(F.needIn(s, jan + 3, jan), 700 * EUR);
  assert.deepEqual(F.fiNumberParts(s, jan), { from: jan + 3, long: 700 * EUR, extra: 600 * EUR, fiNumber: 210600 * EUR });
  const keep = F.fiOutlook(s, "2026-11").plans("today").plans.find((p) => p.key === "keep");
  const steps = keep.phases.at(-1).steps;
  assert.deepEqual(steps.map((step) => step.amount), [900 * EUR, 700 * EUR]);
  assert.deepEqual(steps[1].changes, [{ name: "Rent", kind: "income", starts: null }]);
});

test("income that ends on a date counts its last month by the day", () => {
  const s = outlookStore({ goal: 300000 * EUR, settings: { birthYear: 1960, retirementAge: 67 } });
  const item = { id: "i", name: "Contract", category: "Work", amount: 300 * EUR, everyMonths: 1, from: null, until: { date: "2027-06-15" },
    changes: [{ from: { month: "2027-04" }, amount: 600 * EUR }] };
  const saved = F.saveItem(s, "income", item);
  assert.equal(saved.ok, true, saved.error);
  const plan = saved.store;
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(plan))), { ok: true, store: plan });
  for (const [month, amount] of [["2027-03", 300], ["2027-05", 600], ["2027-06", 300], ["2027-07", 0]]) {
    assert.equal(F.metrics(plan, month).income, amount * EUR, month);
  }
  assert.equal(F.budget(plan, F.monthIndex("2027-07")).income.ended[0].amount, 600 * EUR, "the full amount once ended");
  // The bridge while retired: 5 months of 400 or 700 €, 700 € in June.
  const jan = F.monthIndex("2027-01");
  assert.deepEqual([4, 5, 6].map((n) => F.needIn(s, jan + n, jan) - F.needIn(plan, jan + n, jan)), [600, 300, 0].map((n) => n * EUR));
  const late = (until) => F.fiNumberIn({ ...s, income: [{ ...plan.income[0], changes: [], until, from: null },
    { ...plan.income[0], id: "p", amount: 500 * EUR, changes: [], from: { month: "2027-09" }, until: null }] }, jan);
  assert.equal(late({ month: "2027-05" }) - late({ date: "2027-06-15" }), 150 * EUR, "half a month less to bridge");
  assert.equal(late({ date: "2027-06-30" }), late({ month: "2027-06" }), "the last day is the whole month");
  // One step where it ends, none for the month in part.
  const steps = F.fiOutlook(plan, "2026-11").plans("today").plans.find((p) => p.key === "keep").phases.at(-1).steps;
  assert.deepEqual(steps.map((step) => step.amount), [700, 400, 1000].map((n) => n * EUR));
  assert.deepEqual(steps.at(-1).changes, [{ name: "Contract", kind: "income", starts: false }]);
});

test("only the end of an income takes a date, and it must be a real one", () => {
  const item = { id: "i", name: "Work", category: "Work", amount: 100, everyMonths: 1, from: null, until: { date: "2028-02-29" }, active: true, pension: null, depot: null, changes: [] };
  const s = store({ income: [item] });
  assert.equal(F.parseStore(s).ok, true);
  for (const bad of [{ until: { date: "2027-02-29" } }, { until: { date: "15.06.2027" } }, { until: { date: null } },
    { until: { date: "2027-06-15", month: "2027-06" } }, { from: { date: "2027-06-15" } }, { changes: [{ from: { date: "2027-06-15" }, amount: 1 }] }]) {
    assert.equal(F.parseStore({ ...s, income: [{ ...item, ...bad }] }).ok, false, JSON.stringify(bad));
    assert.equal(F.saveItem(s, "income", { ...item, ...bad }).ok, false, JSON.stringify(bad));
  }
  const expense = { id: "e", name: "Rent", category: "", amount: 100, everyMonths: 1, from: null, until: { date: "2027-06-15" }, active: true, essential: false };
  assert.equal(F.saveItem(s, "expenses", expense).ok, false);
  assert.match(F.parseStore({ ...s, expenses: [expense] }).error, /until must be/);
  const old = { ...s, version: 28, income: [{ ...item, until: { month: "2027-06" } }] };
  assert.deepEqual(F.parseStore(old).store, { ...old, version: F.VERSION });
});

test("version 25 income gains an empty schedule and invalid changes are refused", () => {
  const item = { id: "i", name: "Work", category: "Work", amount: 100, everyMonths: 1, from: null, until: null, pension: null, depot: null };
  const old = store({ version: 25, income: [item] });
  const s = F.parseStore(old).store;
  assert.deepEqual(s.income, [{ ...item, changes: [], active: true }]);
  assert.equal("changes" in old.income[0], false);
  assert.match(F.parseStore({ ...old, income: s.income }).error, /unknown field "changes"/);
  const c = { from: { month: "2027-04" }, amount: 250 };
  for (const changes of [{}, [null], [c, c], [{ ...c, from: null }], [{ ...c, from: { at: "retirement" } }],
    [{ ...c, amount: -1 }], [{ ...c, amount: 1.5 }], [{ ...c, percent: 5 }]]) {
    const bad = { ...s.income[0], changes };
    assert.equal(F.saveItem(s, "income", bad).ok, false);
    assert.equal(F.parseStore({ ...s, income: [bad] }).ok, false);
  }
  assert.equal(F.saveItem(s, "income", { ...item, category: F.STATE_PENSION, changes: [c] }).ok, false);
  assert.equal(F.saveItem(s, "income", { ...item, from: c.from, changes: [c] }).ok, false);
  assert.equal(F.saveItem(s, "income", { ...item, until: { month: "2027-03" }, changes: [c] }).ok, false);
  assert.equal(F.saveItem(F.saveSettings(s, { birthYear: 1960 }), "income", { ...item, until: { at: "retirement" }, changes: [c] }).ok, false);
  assert.equal(F.saveItem(F.saveSettings(s, { birthYear: 1990 }), "income", { ...item,
    changes: [{ ...c, from: { age: 40 } }, { ...c, from: { month: "2030-01" } }] }).ok, false);
});

test("version 26 income starts active with its scheduled changes", () => {
  const rent = { id: "r", name: "Rent", category: "", amount: 300 * EUR, everyMonths: 1, from: null, until: null,
    pension: null, depot: null, changes: [{ from: { month: "2027-04" }, amount: 600 * EUR }] };
  const old = store({ version: 26, income: [rent] });
  const s = F.parseStore(old).store;
  assert.deepEqual(s.income, [{ ...rent, active: true }]);
  assert.equal("active" in old.income[0], false);
  assert.match(F.parseStore({ ...old, income: s.income }).error, /unknown field "active"/);
  assert.match(F.saveItem(s, "income", { ...rent, active: "yes" }).error, /Active must be true or false/);
});

test("byCategory groups and sorts by monthly total", () => {
  const items = [
    { id: "1", name: "Rent", category: "Housing", amount: 900, everyMonths: 1 },
    { id: "2", name: "Power", category: "Housing", amount: 300, everyMonths: 3 },
    { id: "3", name: "Phone", category: "", amount: 2000, everyMonths: 1 },
  ];
  const groups = F.byCategory(items);
  assert.deepEqual(groups.map((g) => [g.category, g.monthly]), [["", 2000], ["Housing", 1000]]);
  assert.deepEqual(groups[1].items.map((i) => i.name), ["Rent", "Power"]);
});

test("parseStore accepts what the app writes and refuses unknown fields", () => {
  let s = F.emptyStore();
  s = F.saveItem(s, "expenses", { id: "e", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, from: null, until: null, active: true, essential: true }).store;
  s = F.saveItem(s, "income", { id: "i", name: "Salary", category: "Work", amount: 100, everyMonths: 1, from: null, until: { at: "retirement" } }).store;
  s = F.saveAccount(s, null, "Broker").store;
  s = F.saveMonth(s, "2026-10", [{ account: s.accounts[0].id, value: 5, payIn: -2 }]);
  s = F.savePayInChange(s, { id: null, from: { month: "2027-04" }, amount: 190000 }).store;
  s = F.savePayInChange(s, { id: null, from: { age: 45 }, amount: null }).store;
  const roundTrip = JSON.parse(JSON.stringify(s));
  assert.deepEqual(F.parseStore(roundTrip), { ok: true, store: s });
  assert.deepEqual(F.parseStore(null), { ok: true, store: F.emptyStore() });

  const broken = [
    [{ ...roundTrip, extra: 1 }, /unknown field "extra"/],
    [{ ...roundTrip, version: F.VERSION + 1 }, /newer version of Finance/],
    [{ ...roundTrip, version: "2" }, /unsupported version/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, withdrawalRate: 0 } }, /withdrawalRate/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, currency: "eur" } }, /currency/],
    [{ ...roundTrip, settings: { withdrawalRate: 4, bufferPercent: 10, numberFormat: "1.000.000,00" } }, /missing "currency"/],
    [{ ...roundTrip, settings: { withdrawalRate: 4, bufferPercent: 10, currency: "EUR" } }, /missing "numberFormat"/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, numberFormat: "1 000 000,00" } }, /numberFormat must be "1.000.000,00" or "1,000,000.00"/],
    [{ ...roundTrip, settings: { withdrawalRate: 4, bufferPercent: 10, currency: "EUR", numberFormat: "1.000.000,00" } }, /missing "expectedReturn"/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, expectedReturn: -1 } }, /expectedReturn must be between 0 and 100/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, expectedReturn: "5" } }, /expectedReturn must be between 0 and 100/],
    [{ ...roundTrip, settings: (({ inflation, ...rest }) => rest)(roundTrip.settings) }, /missing "inflation"/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, inflation: -1 } }, /inflation must be between 0 and 100/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, inflation: "3" } }, /inflation must be between 0 and 100/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, birthYear: "1990" } }, /birthYear must be null or a year/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, birthYear: 1899 } }, /birthYear must be null or a year from 1900 to 2100/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, retirementAge: 66.5 } }, /retirementAge must be a whole number from 30 to 80/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, retirementAge: null } }, /retirementAge/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, emergencyMonths: 2.5 } }, /emergencyMonths must be a whole number from 0 to 60/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, emergencyMonths: 61 } }, /emergencyMonths/],
    [{ ...roundTrip, settings: { ...F.DEFAULT_SETTINGS, retirementAge: undefined } }, /retirementAge/],
    [{ ...roundTrip, settings: (({ futurePayIn, ...rest }) => rest)(roundTrip.settings) }, /missing "futurePayIn"/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, futurePayIn: -100 } }, /futurePayIn must be null or a number of cents, not negative/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, futurePayIn: 12.5 } }, /futurePayIn/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, futurePayIn: "1000" } }, /futurePayIn/],
    [{ ...roundTrip, settings: (({ payInsRiseWithInflation, ...rest }) => rest)(roundTrip.settings) }, /missing "payInsRiseWithInflation"/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, payInsRiseWithInflation: "yes" } }, /payInsRiseWithInflation must be true or false/],
    [{ ...roundTrip, settings: (({ coastPayIn, ...rest }) => rest)(roundTrip.settings) }, /missing "coastPayIn"/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, coastPayIn: -100 } }, /coastPayIn must be a number of cents, not negative/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, coastPayIn: null } }, /coastPayIn/],
    [{ ...roundTrip, settings: { ...roundTrip.settings, coastPayIn: 12.5 } }, /coastPayIn/],
    [(({ payInChanges, ...rest }) => rest)(roundTrip), /missing "payInChanges"/],
    [{ ...roundTrip, payInChanges: {} }, /payInChanges is not a list/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { at: "retirement" }, amount: 100 }] }, /payInChanges\[0\] from must be a month or an age/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: null, amount: 100 }] }, /from must be a month or an age/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { month: "2027-13" }, amount: 100 }] }, /from must be a month or an age/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { month: "2027-04" }, amount: -1 }] }, /amount must be null \(the average\) or a number of cents, not negative/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { month: "2027-04" }, amount: 1.5 }] }, /amount must be null/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { month: "2027-04" }, amount: 1 }, { id: "d", from: { month: "2027-04" }, amount: 2 }] }, /payInChanges\[1\] starts when another change does/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { month: "2027-04" }, amount: 1 }, { id: "c", from: { age: 40 }, amount: 2 }] }, /repeated id/],
    [{ ...roundTrip, payInChanges: [{ id: "c", from: { month: "2027-04" }, amount: 1, name: "Raise" }] }, /unknown field "name"/],
    [{ ...roundTrip, categories: { ...roundTrip.categories, expenses: ["Food", "food"] } }, /repeats the name/],
    [{ ...roundTrip, categories: { ...roundTrip.categories, income: [""] } }, /not a name/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], category: "Nope" }] }, /not in categories.expenses/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], amount: 1.5 }] }, /amount/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], note: "x" }] }, /unknown field "note"/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], active: "yes" }] }, /active must be true or false/],
    [{ ...roundTrip, expenses: [{ id: "e", name: "Rent", category: "", amount: 100, everyMonths: 1, from: null, until: null, essential: true }] }, /missing "active"/],
    [{ ...roundTrip, expenses: [(({ until, ...rest }) => rest)(roundTrip.expenses[0])] }, /missing "until"/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], from: "retirement" }] }, /from must be null, a month, an age or retirement/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], from: { at: "pension" } }] }, /from must be/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], from: { age: 67.5 } }] }, /from must be/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], from: { age: 121 } }] }, /from must be/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], until: { month: "2031-13" } }] }, /until must be/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], until: { month: "2031-12", age: 60 } }] }, /until must be/],
    [{ ...roundTrip, income: [{ ...roundTrip.income[0], until: {} }] }, /until must be/],
    [{ ...roundTrip, expenses: [{ ...roundTrip.expenses[0], essential: "yes" }] }, /essential must be true or false/],
    [{ ...roundTrip, expenses: [(({ essential, ...rest }) => rest)(roundTrip.expenses[0])] }, /missing "essential"/],
    [{ ...roundTrip, income: [{ ...roundTrip.income[0], essential: true }] }, /unknown field "essential"/],
    [{ ...roundTrip, income: [{ ...roundTrip.income[0], active: "yes" }] }, /active must be true or false/],
    [{ ...roundTrip, income: [(({ active, ...rest }) => rest)(roundTrip.income[0])] }, /missing "active"/],
    [{ ...roundTrip, records: [{ ...roundTrip.records[0], account: "nope" }] }, /unknown account/],
    [{ ...roundTrip, records: [roundTrip.records[0], roundTrip.records[0]] }, /repeats a month/],
    [{ ...roundTrip, records: [{ ...roundTrip.records[0], value: -1 }] }, /value/],
    [{ ...roundTrip, records: [{ ...roundTrip.records[0], oneOff: 1.5 }] }, /oneOff must be a number of cents/],
    [{ ...roundTrip, records: [(({ oneOff, ...rest }) => rest)(roundTrip.records[0])] }, /missing "oneOff"/],
    [(({ events, ...rest }) => rest)(roundTrip), /missing "events"/],
    [{ ...roundTrip, events: [{ id: "e", name: "Inheritance", month: "2031-13", amount: 100 }] }, /events\[0\] has an invalid month/],
    [{ ...roundTrip, events: [{ id: "e", name: "Inheritance", month: "2031-01", amount: 0 }] }, /other than 0/],
    [{ ...roundTrip, events: [{ id: "e", name: "", month: "2031-01", amount: 100 }] }, /has no name/],
    [{ ...roundTrip, events: [{ id: "e", name: "A", month: "2031-01", amount: 1 }, { id: "e", name: "B", month: "2031-01", amount: 1 }] }, /repeated id/],
    [{ ...roundTrip, accounts: [...roundTrip.accounts, { id: "x", name: "broker", kind: "cash" }] }, /repeats the name/],
    [{ ...roundTrip, accounts: [{ ...roundTrip.accounts[0], kind: "crypto" }] }, /kind must be invested, cash, emergency, property, pension, debt/],
    [{ ...roundTrip, accounts: [(({ kind, ...rest }) => rest)(roundTrip.accounts[0])] }, /missing "kind"/],
    [[], /not an object/],
  ];
  for (const [value, pattern] of broken) {
    const result = F.parseStore(value);
    assert.equal(result.ok, false);
    assert.match(result.error, pattern);
  }
});

test("store changes leave the original untouched", () => {
  const s = F.saveAccount(F.emptyStore(), null, "A").store;
  const id = s.accounts[0].id;
  const withMonth = F.saveMonth(s, "2026-10", [{ account: id, value: 1, payIn: 0 }]);
  assert.equal(s.records.length, 0);
  assert.equal(withMonth.records.length, 1);

  // A blank value removes that account's record for the month.
  assert.equal(F.saveMonth(withMonth, "2026-10", [{ account: id, value: null, payIn: 0 }]).records.length, 0);
  assert.equal(F.deleteMonth(withMonth, "2026-10").records.length, 0);
  const gone = F.deleteAccount(withMonth, id);
  assert.equal(gone.accounts.length, 0);
  assert.equal(gone.records.length, 0);

  assert.equal(F.saveAccount(s, null, " a ").ok, false, "names are unique, ignoring case");
  assert.equal(F.saveAccount(s, id, "a").ok, true, "renaming to a different case is fine");
});

test("parseCsv handles delimiters and quotes", () => {
  assert.deepEqual(F.parseCsv('date;account;value\n2026-10-31;"A; B";"1.234,56"\r\n\n').rows, [
    { line: 1, fields: ["date", "account", "value"] },
    { line: 2, fields: ["2026-10-31", "A; B", "1.234,56"] },
  ]);
  assert.equal(F.parseCsv("a\tb\tc\n1\t2\t3").delimiter, "\t");
  assert.deepEqual(F.parseCsv('a,b\n"say ""hi""",2').rows[1].fields, ['say "hi"', "2"]);
});

test("planImport and applyImport: German semicolon file", () => {
  let s = F.saveAccount(F.emptyStore(), null, "Trade Republic").store;
  const tr = s.accounts[0].id;
  s = F.saveMonth(s, "2026-01", [{ account: tr, value: 1, payIn: 0 }]);

  const csv = [
    "Date;Account;Value;Pay-in",
    "31.01.2026;trade republic;12.345,67;500",
    "2026.02.01;Trade Republic;13.000;500,00",
    "2026-02-28;ING;8.000;",
  ].join("\n");
  const plan = F.planImport(s, csv);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.newAccounts, ["ING"]);
  assert.equal(plan.replaced, 1);
  assert.equal(plan.added, 2);

  const next = F.applyImport(s, plan);
  const ing = F.findAccount(next, "ING").id;
  assert.deepEqual(next.records, [
    { month: "2026-01", account: tr, value: 1234567, payIn: 50000, oneOff: 0 },
    { month: "2026-02", account: tr, value: 1300000, payIn: 50000, oneOff: 0 },
    { month: "2026-02", account: ing, value: 800000, payIn: 0, oneOff: 0 },
  ]);
  assert.equal(F.parseStore(JSON.parse(JSON.stringify(next))).ok, true);
});

test("planImport reports every problem with its line", () => {
  const csv = [
    "date,account,value,pay_in",
    "31.02.2026,A,1,0",
    "2026-10-31,,1,0",
    "2026-10-31,A,x,0",
    "2026-10-31,A,-5,0",
    "2026-10-31,A,1,0",
    "2026-10-15,a,2,0",
    "2026-11-30,A,1,234,56,0",
    "2026-12,A,1,0",
  ].join("\n");
  const { errors } = F.planImport(F.emptyStore(), csv);
  assert.deepEqual(errors.map((e) => e.line), [2, 3, 4, 5, 7, 8, 9]);
  assert.match(errors[0].message, /"31.02.2026" is not a date/);
  assert.equal(errors[2].message, "Value: Not an amount");
  assert.match(errors[4].message, /already on line 6/);
  assert.match(errors[5].message, /decimal comma/);
  assert.match(errors[6].message, /"2026-12" is not a date/);

  assert.match(F.planImport(F.emptyStore(), "date,broker\n2026-10-31,A").errors[0].message, /missing: value/);
  const old = F.planImport(F.emptyStore(), "month,account,value\n2026-10,A,1").errors[0].message;
  assert.match(old, /missing: date/);
  assert.match(old, /month column is now date/);
  assert.match(F.planImport(F.emptyStore(), "").errors[0].message, /empty/);
  assert.throws(() => F.applyImport(F.emptyStore(), F.planImport(F.emptyStore(), csv)));
});

test("a version 1 file is upgraded: euros, and the categories its items use", () => {
  const v1 = {
    version: 1,
    settings: { withdrawalRate: 3.5, bufferPercent: 5 },
    expenses: [
      { id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1 },
      { id: "e2", name: "Power", category: "housing", amount: 50, everyMonths: 1 },
      { id: "e3", name: "Gym", category: "", amount: 30, everyMonths: 1 },
      { id: "e4", name: "Car", category: "Car", amount: 30, everyMonths: 12 },
    ],
    income: [{ id: "i1", name: "Salary", category: "Work", amount: 300, everyMonths: 1 }],
    accounts: [{ id: "a", name: "Broker" }],
    records: [{ month: "2026-10", account: "a", value: 5, payIn: 1 }],
  };
  const result = F.parseStore(v1);
  assert.equal(result.ok, true, result.error);
  const s = result.store;
  assert.equal(s.version, F.VERSION);
  assert.deepEqual(s.settings, { withdrawalRate: 3.5, bufferPercent: 5, currency: "EUR", numberFormat: "1.000.000,00", expectedReturn: 8, inflation: 3, birthYear: null, retirementAge: 67, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 });
  assert.deepEqual(s.categories, { expenses: ["Car", "Housing"], income: [F.DEPOT, F.FLATSHARE, F.STATE_PENSION, "Work"], purchases: F.STARTER_CATEGORIES.purchases });
  assert.deepEqual(s.expenses.map((e) => e.category), ["Housing", "Housing", "", "Car"]);
  assert.deepEqual(s.expenses.map((e) => e.active), [true, true, true, true], "every expense was active");
  assert.equal(s.income[0].active, true);
  assert.deepEqual(s.records, v1.records.map((r) => ({ ...r, oneOff: 0 })));
  assert.deepEqual(Object.keys(s), ["version", "settings", "categories", "expenses", "income", "accounts", "records", "events", "payInChanges", "flat", "payInSchedules", "purchases", "tripAllowance", "trips"]);
  assert.equal(v1.expenses[1].category, "housing", "the parsed value is left alone");

  assert.match(F.parseStore({ ...v1, extra: 1 }).error, /unknown field "extra"/);
  assert.match(F.parseStore({ ...v1, settings: { ...v1.settings, currency: "EUR" } }).error, /unknown field "currency"/);
});

test("a version 2 file is upgraded: every expense is active", () => {
  const v2 = {
    version: 2,
    settings: { withdrawalRate: 4, bufferPercent: 10, currency: "USD" },
    categories: { expenses: ["Housing"], income: ["Work"] },
    expenses: [
      { id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1 },
      { id: "e2", name: "Gym", category: "", amount: 30, everyMonths: 12 },
    ],
    income: [{ id: "i1", name: "Salary", category: "Work", amount: 300, everyMonths: 1 }],
    accounts: [],
    records: [],
  };
  const result = F.parseStore(v2);
  assert.equal(result.ok, true, result.error);
  const s = result.store;
  assert.equal(s.version, F.VERSION);
  assert.deepEqual(s.settings, { ...v2.settings, numberFormat: "1.000.000,00", expectedReturn: 8, inflation: 3, birthYear: null, retirementAge: 67, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 });
  assert.deepEqual(s.expenses, v2.expenses.map((e) => ({ ...e, active: true, essential: false, from: null, until: null })));
  assert.deepEqual(s.income, v2.income.map((i) => ({ ...i, from: null, until: { at: "retirement" }, pension: null, depot: null, changes: [], active: true })));
  assert.deepEqual(Object.keys(s), ["version", "settings", "categories", "expenses", "income", "accounts", "records", "events", "payInChanges", "flat", "payInSchedules", "purchases", "tripAllowance", "trips"]);
  assert.equal("active" in v2.expenses[0], false, "the parsed value is left alone");
  assert.equal(F.metrics(s).baseExpenses, 100 + 30 / 12);

  assert.match(F.parseStore({ ...v2, extra: 1 }).error, /unknown field "extra"/);
  assert.match(F.parseStore({ ...v2, expenses: [{ ...v2.expenses[0], note: "x" }] }).error, /unknown field "note"/);
});

test("a version 3 file is upgraded: the default number format", () => {
  const v3 = {
    version: 3,
    settings: { withdrawalRate: 3.5, bufferPercent: 5, currency: "USD" },
    categories: { expenses: ["Housing"], income: [] },
    expenses: [{ id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, active: false }],
    income: [],
    accounts: [{ id: "a", name: "Broker" }],
    records: [{ month: "2026-10", account: "a", value: 5, payIn: 1 }],
  };
  const result = F.parseStore(v3);
  assert.equal(result.ok, true, result.error);
  const s = result.store;
  assert.equal(s.version, F.VERSION);
  assert.deepEqual(s.settings, { withdrawalRate: 3.5, bufferPercent: 5, currency: "USD", numberFormat: "1.000.000,00", expectedReturn: 8, inflation: 3, birthYear: null, retirementAge: 67, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 });
  assert.deepEqual({ ...withoutLater(s), version: 3, settings: v3.settings }, v3, "nothing else changes");
  assert.equal("numberFormat" in v3.settings, false, "the parsed value is left alone");

  assert.match(F.parseStore({ ...v3, extra: 1 }).error, /unknown field "extra"/);
  assert.match(F.parseStore({ ...v3, settings: { ...v3.settings, numberFormat: "1,000,000.00" } }).error, /unknown field "numberFormat"/);
});

test("a version 4 file is upgraded: the default expected return", () => {
  const v4 = {
    version: 4,
    settings: { withdrawalRate: 3.5, bufferPercent: 5, currency: "USD", numberFormat: "1,000,000.00" },
    categories: { expenses: ["Housing"], income: [] },
    expenses: [{ id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, active: true }],
    income: [],
    accounts: [{ id: "a", name: "Broker" }],
    records: [{ month: "2026-10", account: "a", value: 5, payIn: 1 }],
  };
  const result = F.parseStore(v4);
  assert.equal(result.ok, true, result.error);
  const s = result.store;
  assert.equal(s.version, F.VERSION);
  // 5 % after inflation then, so 8 % before 3 % inflation now.
  assert.deepEqual(s.settings, { ...v4.settings, expectedReturn: 8, inflation: 3, birthYear: null, retirementAge: 67, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 });
  assert.deepEqual({ ...withoutLater(s), version: 4, settings: v4.settings }, v4, "nothing else changes");
  assert.equal("expectedReturn" in v4.settings, false, "the parsed value is left alone");

  assert.match(F.parseStore({ ...v4, extra: 1 }).error, /unknown field "extra"/);
  assert.match(F.parseStore({ ...v4, settings: { ...v4.settings, expectedReturn: 5 } }).error, /unknown field "expectedReturn"/);
});

test("FI outlook: time to FI from the latest month with the average pay-in", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, expectedReturn: 0, inflation: 0 },
    expenses: [{ id: "e", name: "Rent", category: "", amount: 100 * EUR, everyMonths: 1, active: true }],
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2026-09", account: "a", value: 27000 * EUR, payIn: 500 * EUR },
      { month: "2026-10", account: "a", value: 28000 * EUR, payIn: 1500 * EUR },
    ],
  });
  // FI number 100 × 12 × 25 = 30,000: 2,000 to go at 1,000 a month.
  const o = F.fiOutlook(s, "2026-11");
  assert.equal(o.fiNumber, 30000 * EUR);
  assert.equal(o.start, "2026-10");
  assert.deepEqual(o.milestones().fi, { fiNumber: 30000 * EUR, progress: 28 / 30, month: "2026-12", months: 2 });
  assert.deepEqual(o.path().points.slice(0, 2).map((p) => [p.month, p.mid]), [["2026-11", 29000 * EUR], ["2026-12", 30000 * EUR]]);

  const grown = F.fiOutlook(F.saveSettings(s, { expectedReturn: 5 }), "2026-11");
  assert.equal(grown.milestones().fi.months, 2, "the return makes it no later");
  assert.ok(grown.path().points[0].mid > 29000 * EUR);

  // At 12 % inflation the FI number is 30,000 × 1.12^(1/6) ≈ 30,573 two
  // months on, so it takes a third month.
  const pricier = F.fiOutlook(F.saveSettings(s, { inflation: 12 }), "2026-11");
  assert.equal(pricier.fiNumber, 30000 * EUR, "today's FI number stays");
  assert.equal(pricier.milestones().fi.months, 3);

  const reached = F.fiOutlook(F.saveMonth(s, "2026-11", [{ account: "a", value: 30000 * EUR, payIn: 0 }]), "2026-11");
  assert.equal(reached.milestones().fi.months, 0);
  assert.equal(reached.path().reach.mid, "2026-11");
  assert.deepEqual(reached.path().points, []);

  const never = F.fiOutlook(F.saveMonth(s, "2026-11", [{ account: "a", value: 28000 * EUR, payIn: -2000 * EUR }]), "2026-11");
  assert.equal(never.payIn.invested, 0, "the average pay-in is 0");
  assert.equal(never.milestones().fi.month, null, "not within 100 years");
  assert.equal(never.milestones().fi.months, null);

  const none = F.fiOutlook(store(), "2026-11").milestones();
  assert.deepEqual(none.fi, { fiNumber: 0, progress: null, month: null, months: null });
  assert.equal(none.coast, null);
  assert.equal(none.lean, null);
});

test("FI outlook: FI counts at a month's end against the FI number of retiring the month after", () => {
  // A Kita until February 2030 is a bridge: the FI number for retiring in
  // a month before is 30,000 for the rent for good, plus 100 for each
  // month of Kita left. 900 a month without growth, from nothing.
  const item = (name, until) => ({ id: name, name, category: "", amount: 100 * EUR, everyMonths: 1, from: null, until, active: true, essential: false });
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, expectedReturn: 0, inflation: 0 },
    expenses: [item("Rent", null), item("Kita", { month: "2030-02" })],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 0, payIn: 900 * EUR }],
  });
  const first = F.monthIndex("2026-10");
  // At the end of August 2029, 34 months on, the portfolio has 30,600:
  // the FI number for retiring in September, though not yet August's.
  assert.equal(F.fiNumberIn(s, first + 35), 30600 * EUR);
  assert.equal(F.fiNumberIn(s, first + 34), 30700 * EUR);
  const o = F.fiOutlook(s, "2026-11");
  assert.equal(o.milestones().fi.month, "2029-08");
  assert.equal(o.path().reach.mid, "2029-08");
  assert.equal(o.forecast().plans.fi.fiMonth, "2029-08");
  // The chart's FI number is what FI needs at each month's end, so the line
  // reaches it in August 2029 too.
  const points = o.path().points;
  for (const k of [0, 12, 33, 34, points.length - 1]) assert.equal(points[k].goal, F.fiNumberIn(s, first + k + 2), `month ${k + 1}`);
  assert.equal(points[33].month, "2029-08");
  assert.ok(points[33].mid >= points[33].goal && points[32].mid < points[32].goal);
});

test("FI outlook: FI only counts before retirement", () => {
  // 1,000 a month without growth to 300,000 takes 300 months: October 2051.
  const parts = { value: 0, payIn: 1000 * EUR, goal: 300000 * EUR };
  const unborn = outlook(parts);
  assert.equal(unborn.retirement, null);
  assert.equal(unborn.milestones().fi.month, "2051-10");
  assert.equal(unborn.milestones().coast, null, "Coast FI needs a year of birth");

  // Born in 1980, retiring at 67 in January 2047: not before then, as the
  // Forecast says, and the chart stops there.
  const born = outlook({ ...parts, settings: { birthYear: 1980 } });
  assert.equal(born.retirement, "2047-01");
  assert.deepEqual([born.milestones().fi.month, born.milestones().fi.months], [null, null]);
  assert.equal(born.forecast().plans.fi.fiMonth, null);
  assert.equal(born.path().reach.mid, null);
  assert.equal(born.path().points.at(-1).month, "2046-12");
  assert.equal(born.milestones().coast.month, null, "no Coast FI either");

  // Retired already: FI now, if the portfolio is there.
  const retired = outlook({ value: 400000 * EUR, goal: 300000 * EUR, settings: { birthYear: 1950 } });
  assert.equal(retired.retired, true);
  assert.equal(retired.milestones().fi.months, 0);
  assert.equal(retired.milestones().coast, null);
  assert.equal(outlook({ value: 200000 * EUR, goal: 300000 * EUR, settings: { birthYear: 1950 } }).milestones().fi.months, null);
});

test("Path to FI includes the month FI is reached when retirement is over 100 years away", () => {
  const o = outlook({ value: 0, payIn: 10 * EUR, goal: 12500 * EUR, settings: { birthYear: 2090, expectedReturn: 0, inflation: 0 } });
  const path = o.path();
  const reach = path.points.find((point) => point.month === path.reach.mid);
  assert.equal(path.reach.mid, F.addMonths(o.start, 1250));
  assert.ok(reach);
  assert.equal(reach.mid, reach.goal);
  // And a little after it, as with FI dates within 100 years.
  assert.equal(path.points.length, Math.ceil(1250 * 1.1));
  const never = outlook({ value: 0, payIn: 0, goal: 12500 * EUR, settings: { birthYear: 2090 } }).path();
  assert.deepEqual(never.reach, { low: null, mid: null, high: null });
  assert.equal(never.points.length, F.MAX_PROJECTION_MONTHS);
});

test("FI outlook: the milestones, the chart and the Forecast agree", () => {
  // Retirement in 2057; health insurance from retirement until 67, a Kita
  // until 2031, a pension from 67, an inheritance and a house deposit.
  const item = (name, amount, from, until, extra = {}) => ({ id: name, name, category: "", amount: amount * EUR, everyMonths: 1, from, until, ...extra });
  const s = (payIn) => store({
    settings: { ...F.DEFAULT_SETTINGS, birthYear: 1990, expectedReturn: 7, inflation: 2.5 },
    expenses: [
      item("Rent", 1200, null, null, { active: true, essential: true }),
      item("Kita", 400, null, { month: "2031-07" }, { active: true, essential: false }),
      item("Health insurance", 300, { at: "retirement" }, { age: 67 }, { active: true, essential: true }),
      item("Travel", 300, null, null, { active: true, essential: false }),
    ],
    income: [item("Salary", 4000, null, { at: "retirement" }), item("State pension", 1100, { age: 67 }, null)],
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2026-09", account: "a", value: 80000 * EUR, payIn },
      { month: "2026-10", account: "a", value: 82000 * EUR, payIn },
    ],
    events: [{ id: "i", name: "Inheritance", month: "2034-03", amount: 50000 * EUR }, { id: "d", name: "Deposit", month: "2029-05", amount: -30000 * EUR }],
  });
  for (const payIn of [1500 * EUR, -800 * EUR]) {
    const o = F.fiOutlook(s(payIn), "2026-11");
    const { coast, lean, fi } = o.milestones();
    const plans = o.forecast().plans;
    assert.ok(fi.month && lean.month && coast.month, `all reached, paying in ${payIn}`);
    assert.equal(fi.month, plans.fi.fiMonth, "FI: the milestone and Retire early");
    assert.equal(o.path().reach.mid, fi.month, "FI: the milestone and the chart");
    assert.equal(coast.month, plans.coast.coastMonth, "Coast FI: the milestone and the Coast plan");
    close(coast.fiNumber, o.forecast().coastNumber, "the Coast FI number");
    assert.ok(coast.month <= lean.month && lean.month <= fi.month, "in that order");
  }
});

test("a version 5 file is upgraded: no birth year, retirement at 67", () => {
  const v5 = {
    version: 5,
    settings: { withdrawalRate: 3.5, bufferPercent: 5, currency: "USD", numberFormat: "1,000,000.00", expectedReturn: 6 },
    categories: { expenses: ["Housing"], income: [] },
    expenses: [{ id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, active: true }],
    income: [],
    accounts: [{ id: "a", name: "Broker" }],
    records: [{ month: "2026-10", account: "a", value: 5, payIn: 1 }],
  };
  const result = F.parseStore(v5);
  assert.equal(result.ok, true, result.error);
  const s = result.store;
  assert.equal(s.version, F.VERSION);
  assert.deepEqual(s.settings, { ...v5.settings, expectedReturn: 9, inflation: 3, birthYear: null, retirementAge: 67, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 });
  assert.deepEqual({ ...withoutLater(s), version: 5, settings: v5.settings }, v5, "nothing else changes");
  assert.equal("birthYear" in v5.settings, false, "the parsed value is left alone");

  assert.match(F.parseStore({ ...v5, settings: { ...v5.settings, retirementAge: 65 } }).error, /unknown field "retirementAge"/);
  assert.equal(F.parseStore({ ...s, settings: { ...s.settings, birthYear: 1990, retirementAge: 65 } }).ok, true);
});

test("a version 6 file is upgraded: the expected return before inflation, and 3 % inflation", () => {
  const v6 = {
    version: 6,
    settings: { withdrawalRate: 3.5, bufferPercent: 5, currency: "USD", numberFormat: "1,000,000.00", expectedReturn: 4.25, birthYear: 1990, retirementAge: 65 },
    categories: { expenses: ["Housing"], income: [] },
    expenses: [{ id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, active: true }],
    income: [],
    accounts: [{ id: "a", name: "Broker" }],
    records: [{ month: "2026-10", account: "a", value: 5, payIn: 1 }],
  };
  const result = F.parseStore(v6);
  assert.equal(result.ok, true, result.error);
  const s = result.store;
  assert.equal(s.version, F.VERSION);
  assert.deepEqual(s.settings, { ...v6.settings, expectedReturn: 7.25, inflation: 3, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 });
  assert.deepEqual({ ...withoutLater(s), version: 6, settings: v6.settings }, v6, "nothing else changes");
  assert.equal(v6.settings.expectedReturn, 4.25, "the parsed value is left alone");

  assert.equal(F.parseStore({ ...v6, settings: { ...v6.settings, expectedReturn: 99 } }).store.settings.expectedReturn, 100);
  assert.equal(F.parseStore({ ...v6, settings: { ...v6.settings, expectedReturn: 0.1 } }).store.settings.expectedReturn, 3.1);
  assert.match(F.parseStore({ ...v6, settings: { ...v6.settings, inflation: 2 } }).error, /unknown field "inflation"/);
  assert.match(F.parseStore({ ...v6, settings: { ...v6.settings, expectedReturn: "5" } }).error, /expectedReturn must be between 0 and 100/);
});

test("a version 7 file is upgraded: no expense is essential", () => {
  const v7 = {
    version: 7,
    settings: { ...SETTINGS_V11 },
    categories: { expenses: ["Housing"], income: [] },
    expenses: [
      { id: "e1", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, active: true },
      { id: "e2", name: "Gym", category: "", amount: 30, everyMonths: 1, active: false },
    ],
    income: [{ id: "i1", name: "Salary", category: "", amount: 300, everyMonths: 1 }],
    accounts: [],
    records: [],
  };
  const result = F.parseStore(v7);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(withoutLater(result.store), { ...v7, version: F.VERSION });
  assert.deepEqual(result.store.expenses.map((e) => e.essential), [false, false]);
  assert.equal("essential" in v7.expenses[0], false, "the parsed value is left alone");
  assert.equal(F.fiOutlook(result.store).milestones().lean, null);
});

test("a version 8 file is upgraded: expenses always count, income until retirement", () => {
  const v8 = {
    version: 8,
    settings: { ...SETTINGS_V11, birthYear: 1990 },
    categories: { expenses: [], income: [] },
    expenses: [{ id: "e1", name: "Rent", category: "", amount: 100, everyMonths: 1, active: true, essential: true }],
    income: [{ id: "i1", name: "Salary", category: "", amount: 300, everyMonths: 1 }],
    accounts: [],
    records: [],
  };
  const result = F.parseStore(v8);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, {
    ...v8,
    version: F.VERSION,
    settings: { ...v8.settings, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 },
    expenses: [{ ...v8.expenses[0], from: null, until: null }],
    categories: { expenses: [], income: [F.DEPOT, F.FLATSHARE, F.STATE_PENSION], purchases: F.STARTER_CATEGORIES.purchases },
    income: [{ ...v8.income[0], from: null, until: { at: "retirement" }, pension: null, depot: null, changes: [], active: true }],
    accounts: [],
    events: [],
    payInSchedules: [],
    purchases: [], tripAllowance: { annual: 0, retirementAnnual: null }, trips: [],
    payInChanges: [],
    flat: null,
  });
  assert.equal("from" in v8.expenses[0], false, "the parsed value is left alone");
  // As before: the salary does not lower the FI number.
  const m = F.metrics(result.store, "2026-11");
  assert.equal(m.income, 300);
  assert.equal(m.fiNumber, 110 * 12 * 25);
});

test("a version 9 file is upgraded: no one-offs", () => {
  const v9 = {
    version: 9,
    settings: { ...SETTINGS_V11 },
    categories: { expenses: [], income: [] },
    expenses: [],
    income: [],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 500, payIn: 100 }],
  };
  const result = F.parseStore(v9);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(withoutLater(result.store), { ...v9, version: F.VERSION });
  assert.deepEqual(result.store.records[0].oneOff, 0);
  assert.deepEqual(result.store.events, []);
  assert.equal("oneOff" in v9.records[0], false, "the parsed value is left alone");
});

test("one-offs count as paid in, but not for the average pay-in", () => {
  // 500 a month, and an inheritance of 50,000 in March.
  const s = store({
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2026-01", account: "a", value: 10000, payIn: 0 },
      { month: "2026-02", account: "a", value: 10600, payIn: 500 },
      { month: "2026-03", account: "a", value: 61200, payIn: 500, oneOff: 50000 },
    ],
  });
  const series = F.portfolioSeries(s);
  assert.deepEqual(series.at(-1), { month: "2026-03", value: 61200, payIn: 500, oneOff: 50000, invested: 61000 });
  assert.deepEqual(F.averagePayIn(series), { average: 1000 / 3, months: 3 });
  // The gain leaves the inheritance out: 61,200 - 10,000 - 1,000 - 50,000.
  assert.equal(F.gains(series).gain, 200);
  assert.equal(F.gains(series).paid, 51000);
  const m = F.metrics({ ...s, settings: { ...F.DEFAULT_SETTINGS } });
  assert.equal(m.investmentRate, null);
  assert.equal(m.payIn.amount, 1000 / 3);
});

test("expenses and income: saved and checked", () => {
  const s = F.emptyStore();
  const rent = { id: "e", name: "Rent", category: "Housing", amount: 1000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: true };
  const saved = F.saveItem(s, "expenses", rent);
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.store.expenses, [rent]);
  assert.equal(F.parseStore(JSON.parse(JSON.stringify(saved.store))).ok, true);
  assert.deepEqual(s.expenses, [], "the original is untouched");
  const pension = { id: "i", name: "State pension", category: "", amount: 0, everyMonths: 1, from: { age: 67 }, until: null };
  assert.deepEqual(F.saveItem(s, "income", pension), { ok: false, error: "Amount must be more than 0" });
  assert.deepEqual(F.saveItem(s, "income", { ...pension, amount: 1e13 }), { ok: false, error: "Amount is too large" });
  assert.equal(F.saveItem(s, "income", { ...pension, amount: 1e13 - 1 }).ok, true);
  assert.deepEqual(F.saveItem(s, "expenses", { ...rent, everyMonths: 0 }), { ok: false, error: "Paid every must be whole months from 1 to 120" });
  assert.equal(F.saveItem(s, "expenses", { ...rent, everyMonths: 121 }).ok, false);
  assert.equal(F.saveItem(s, "expenses", { ...rent, everyMonths: 1.5 }).ok, false);
  assert.deepEqual(F.saveItem(s, "expenses", { ...rent, name: "" }), { ok: false, error: "Enter a name" });
  assert.deepEqual(F.saveItem(s, "expenses", { ...rent, category: "Gone" }), { ok: false, error: 'Category "Gone" no longer exists' });
  assert.deepEqual(F.saveItem(s, "expenses", { ...rent, from: { age: 200 } }), { ok: false, error: "Choose when it starts" });
  assert.deepEqual(F.saveItem(s, "expenses", { ...rent, from: { at: "retirement" }, until: { at: "retirement" } }),
    { ok: false, error: "It cannot start and end at retirement" });
});

test("planned one-offs: saved, checked, and in the month they come", () => {
  let s = F.emptyStore();
  const added = F.saveEvent(s, { id: null, name: " House deposit ", month: "2028-04", amount: -6000000 });
  assert.equal(added.ok, true);
  s = added.store;
  s = F.saveEvent(s, { id: null, name: "Inheritance", month: "2027-01", amount: 5000000 }).store;
  assert.deepEqual(s.events.map((e) => [e.month, e.name]), [["2027-01", "Inheritance"], ["2028-04", "House deposit"]]);
  assert.deepEqual(F.saveEvent(s, { id: null, name: "", month: "2027-01", amount: 1 }), { ok: false, error: "Enter a name" });
  assert.deepEqual(F.saveEvent(s, { id: null, name: "X", month: "2027", amount: 1 }), { ok: false, error: "Choose a month" });
  assert.deepEqual(F.saveEvent(s, { id: null, name: "X", month: "2027-01", amount: 0 }), { ok: false, error: "Enter an amount other than 0" });
  const changed = F.saveEvent(s, { ...s.events[1], amount: -7000000 }).store;
  assert.equal(changed.events.length, 2);
  assert.equal(F.oneOffsIn(changed, F.monthIndex("2028-04")), -7000000);
  assert.equal(F.oneOffsIn(changed, F.monthIndex("2028-05")), 0);
  assert.equal(F.deleteEvent(changed, s.events[0].id).events.length, 1);
  assert.equal(F.parseStore(JSON.parse(JSON.stringify(changed))).ok, true);
  assert.equal(s.events[1].amount, -6000000, "the original is untouched");

  // 1,000 a month without growth to 60,000: an inheritance of 20,000 after
  // 10 months saves 20 months.
  const once = (month, amount) => [{ id: "x", name: "X", month, amount }];
  assert.equal(outlook({ payIn: 1000, goal: 60000 }).milestones().fi.months, 60);
  assert.equal(outlook({ payIn: 1000, goal: 60000, events: once("2027-08", 20000) }).milestones().fi.months, 40);
  const p = outlook({ payIn: 1000, goal: 60000, rate: 2, events: once("2026-11", 59000) }).path();
  assert.equal(p.points[0].mid, 60000);
});

test("a version 10 file is upgraded: every account is invested", () => {
  const v10 = { ...EMPTY_V13, version: 10, settings: { ...SETTINGS_V11 }, accounts: [{ id: "a", name: "A" }] };
  const result = F.parseStore(v10);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(withoutLater(result.store), { ...withoutLater(v10), version: F.VERSION });
  assert.equal(result.store.accounts[0].kind, "invested");
  assert.equal("kind" in v10.accounts[0], false, "the parsed value is left alone");
});

test("net worth: every kind of account, debts taken off; the portfolio is the invested ones", () => {
  let s = F.emptyStore();
  for (const [name, kind] of [["Broker", "invested"], ["Tagesgeld", "cash"], ["Reserve", "emergency"], ["Flat", "property"], ["Rürup", "pension"], ["Mortgage", "debt"]]) {
    s = F.saveAccount(s, null, name, kind).store;
  }
  const id = Object.fromEntries(s.accounts.map((a) => [a.name, a.id]));
  s = F.saveMonth(s, "2026-09", [
    { account: id.Broker, value: 50000, payIn: 0 },
    { account: id.Tagesgeld, value: 10000, payIn: 0 },
    { account: id.Reserve, value: 6000, payIn: 0 },
    { account: id.Flat, value: 300000, payIn: 0 },
    { account: id.Mortgage, value: 200000, payIn: 0 },
  ]);
  s = F.saveMonth(s, "2026-10", [
    { account: id.Broker, value: 52000, payIn: 1000 },
    { account: id.Rürup, value: 8000, payIn: 0 },
    { account: id.Mortgage, value: 199000, payIn: 1000 },
  ]);
  assert.deepEqual(F.netWorthSeries(s), [
    { month: "2026-09", total: 166000, kinds: { invested: 50000, cash: 10000, emergency: 6000, property: 300000, pension: 0, debt: 200000 } },
    { month: "2026-10", total: 177000, kinds: { invested: 52000, cash: 10000, emergency: 6000, property: 300000, pension: 8000, debt: 199000 } },
  ]);
  // The portfolio, its pay-ins and the FI progress are the broker's alone.
  assert.deepEqual(F.portfolioSeries(s).map((m) => [m.value, m.payIn]), [[50000, 0], [52000, 1000]]);
  const m = F.metrics({ ...s, settings: { ...F.DEFAULT_SETTINGS } });
  assert.equal(m.portfolio, 52000);
  assert.deepEqual(m.netWorth.map((n) => n.total), [166000, 177000]);
  assert.equal(F.parseStore(JSON.parse(JSON.stringify(s))).ok, true);

  // Changing the kind moves an account between portfolio and the rest.
  const moved = F.saveAccount(s, id.Tagesgeld, "Tagesgeld", "invested").store;
  assert.equal(F.metrics({ ...moved, settings: { ...F.DEFAULT_SETTINGS } }).portfolio, 62000);
  assert.equal(F.saveAccount(s, id.Broker, "Broker").store.accounts[0].kind, "invested", "renaming keeps the kind");
  assert.deepEqual(F.saveAccount(s, null, "X", "gold"), { ok: false, error: "Choose what the account holds" });
  assert.equal(F.saveAccount(F.emptyStore(), null, "New").store.accounts[0].kind, "invested");
});

test("a version 11 file is upgraded: an emergency fund of 6 months", () => {
  const v11 = { ...EMPTY_V13, version: 11, settings: { ...SETTINGS_V11, bufferPercent: 5 } };
  const result = F.parseStore(v11);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({ ...v11, version: F.VERSION, settings: { ...v11.settings, emergencyMonths: 6, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 }, payInChanges: [], flat: null }));
  assert.match(F.parseStore({ ...v11, settings: { ...v11.settings, emergencyMonths: 3 } }).error, /unknown field "emergencyMonths"/);
});

test("a version 12 file is upgraded: projections go on with the average pay-in", () => {
  const v12 = { ...EMPTY_V13, version: 12, settings: { ...SETTINGS_V12, bufferPercent: 5 } };
  const result = F.parseStore(v12);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({ ...v12, version: F.VERSION, settings: { ...v12.settings, futurePayIn: null, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 }, payInChanges: [], flat: null }));
  assert.match(F.parseStore({ ...v12, settings: { ...v12.settings, futurePayIn: 100 } }).error, /unknown field "futurePayIn"/);
  const own = F.saveSettings(result.store, { futurePayIn: 150000 });
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(own))), { ok: true, store: own });
});

test("a version 13 file is upgraded: no planned pay-in changes, and pay-ins stay the same", () => {
  const v13 = { ...EMPTY_V13, version: 13, settings: { ...SETTINGS_V13, futurePayIn: 150000 } };
  const result = F.parseStore(v13);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({ ...v13, version: F.VERSION, settings: { ...v13.settings, payInsRiseWithInflation: false, coastPayIn: 0, lifeExpectancy: 120 }, payInChanges: [], flat: null }));
  assert.match(F.parseStore({ ...v13, settings: { ...v13.settings, payInsRiseWithInflation: true } }).error, /unknown field "payInsRiseWithInflation"/);
  assert.match(F.parseStore({ ...v13, payInChanges: [] }).error, /unknown field "payInChanges"/);
});

test("a version 15 file is upgraded: cash accounts become the emergency fund", () => {
  const v15 = {
    ...EMPTY_V16,
    version: 15,
    accounts: [{ id: "b", name: "Broker", kind: "invested" }, { id: "t", name: "Tagesgeld", kind: "cash" }, { id: "m", name: "Mortgage", kind: "debt" }],
  };
  const result = F.parseStore(v15);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({ ...v15, version: F.VERSION, accounts: [v15.accounts[0], { ...v15.accounts[1], kind: "emergency" }, v15.accounts[2]], flat: null }));
  assert.equal(v15.accounts[1].kind, "cash", "the parsed value is left alone");
  const cash = F.saveAccount(result.store, null, "Flat savings", "cash").store;
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(cash))), { ok: true, store: cash }, "a new cash account stays cash");
});

test("a version 14 file is upgraded: the Coast plan pays in nothing after Coast FI", () => {
  const v14 = { ...EMPTY_V16, version: 14, settings: { ...SETTINGS_V14, futurePayIn: 150000, payInsRiseWithInflation: true } };
  const result = F.parseStore(v14);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({ ...v14, version: F.VERSION, settings: { ...v14.settings, coastPayIn: 0, lifeExpectancy: 120 }, flat: null }));
  assert.match(F.parseStore({ ...v14, settings: { ...v14.settings, coastPayIn: 0 } }).error, /unknown field "coastPayIn"/);
  const coast = F.saveSettings(result.store, { coastPayIn: 20000 });
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(coast))), { ok: true, store: coast });
});

test("the coast pay-in from Settings is what the Forecast's Coast plan pays in after Coast FI", () => {
  const parts = { value: 100000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 6, settings: { birthYear: 1990 } };
  const none = outlook(parts);
  const some = outlook({ ...parts, settings: { birthYear: 1990, coastPayIn: 300 * EUR } });
  assert.deepEqual(none.forecast(), none.forecast({ coastContribution: 0 }), "0 by default");
  assert.deepEqual(some.forecast(), some.forecast({ coastContribution: 300 * EUR }), "the setting, unless given");
  assert.ok(some.forecast().plans.coast.coastMonth < none.forecast().plans.coast.coastMonth, "paying in after Coast FI gets there sooner");
  // The milestone stays Coast FI without another pay-in.
  assert.deepEqual(some.milestones().coast, none.milestones().coast);
});

test("planned pay-in changes: each holds from its month or age until the next", () => {
  // 1.000 a month on average; born 1990, so 40 is January 2030.
  const changes = [
    { id: "b", from: { age: 40 }, amount: 500 * EUR },
    { id: "a", from: { month: "2027-04" }, amount: 1900 * EUR },
    { id: "c", from: { month: "2032-01" }, amount: null },
  ];
  const s = outlookStore({ value: 10000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1990 }, changes });
  const series = F.portfolioSeries(s);
  const plan = F.payInPlan(s, series, "2026-10");
  assert.deepEqual(plan.now, { amount: 1000 * EUR, months: 12, change: null });
  assert.deepEqual(plan.changes.map((step) => [F.monthFromIndex(step.index), step.amount, step.change.id]),
    [["2027-04", 1900 * EUR, "a"], ["2030-01", 500 * EUR, "b"], ["2032-01", 1000 * EUR, "c"]], "in order, the last one the average");
  const at = (month) => plan.at(F.monthIndex(month));
  assert.deepEqual(["2026-11", "2027-03", "2027-04", "2029-12", "2030-01", "2031-12", "2032-01", "2050-01"].map(at),
    [1000, 1000, 1900, 1900, 500, 500, 1000, 1000].map((amount) => amount * EUR));

  // Every FI date invests them.
  const o = F.fiOutlook(s, "2026-11");
  assert.deepEqual(o.payIn.changes, [
    { month: "2027-04", amount: 1900 * EUR, average: false },
    { month: "2030-01", amount: 500 * EUR, average: false },
    { month: "2032-01", amount: 1000 * EUR, average: true },
  ]);
  assert.equal(o.payIn.invested, 1000 * EUR, "until the first change, the average");
  const paid = (n) => at(F.addMonths("2026-10", n));
  const { fi } = o.milestones();
  assert.equal(fi.months, monthsWith(10000 * EUR, paid, 5, 600000 * EUR));
  assert.notEqual(fi.months, monthsTo(10000 * EUR, 1000 * EUR, 5, 600000 * EUR), "the changes move FI");
  const keep = o.forecast().plans.keep.values;
  close(keep[6] - keep[5] * (1 + monthly(5)), 1900 * EUR, "April 2027 pays in the raise");
  close(keep[5] - keep[4] * (1 + monthly(5)), 1000 * EUR, "March 2027 does not yet");
  assert.equal(o.path().reach.mid, fi.month);

  // Without a year of birth an age is never reached.
  const unborn = F.payInPlan({ ...s, settings: { ...s.settings, birthYear: null } }, series, "2026-10");
  assert.deepEqual(unborn.changes.map((step) => step.change.id), ["a", "c"]);
  // The average without pay-ins yet is nothing.
  const fresh = F.payInPlan({ ...s, records: [] }, [], "2026-10");
  assert.equal(fresh.now, null);
  assert.equal(fresh.at(F.monthIndex("2032-01")), 0);
  assert.equal(fresh.at(F.monthIndex("2027-04")), 1900 * EUR);
});

test("a planned pay-in change that has started is what is paid in now", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, futurePayIn: 800 * EUR },
    income: [{ id: "i", name: "Salary", category: "", amount: 4000 * EUR, everyMonths: 1 }],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 50000 * EUR, payIn: 1000 * EUR }],
  });
  const raise = { id: "r", from: { month: "2026-11" }, amount: 1500 * EUR };
  const later = { ...s, payInChanges: [raise] };
  const m = F.metrics(later, "2026-11");
  assert.deepEqual(m.payIn, { amount: 1500 * EUR, months: null, change: raise }, "it replaces the own amount");
  assert.equal(m.investmentRate, 1500 / 4000);
  const o = F.fiOutlook(later, "2026-11");
  assert.equal(o.payIn.invested, 1500 * EUR);
  assert.equal(o.payIn.change, raise);
  assert.deepEqual(o.payIn.changes, []);

  // The latest one that has started counts; back to the average is the
  // average.
  const back = { id: "b", from: { month: "2026-06" }, amount: null };
  const earlier = { id: "e", from: { month: "2026-01" }, amount: 300 * EUR };
  const both = { ...s, payInChanges: [back, earlier] };
  assert.deepEqual(F.metrics(both, "2026-11").payIn, { amount: 1000 * EUR, months: 1, change: back });
  assert.deepEqual(F.metrics({ ...s, payInChanges: [earlier] }, "2026-11").payIn, { amount: 300 * EUR, months: null, change: earlier });

  // The dashboard counts this month's, like the income, also when the
  // latest values are older.
  const december = { id: "d", from: { month: "2026-12" }, amount: 2000 * EUR };
  const lagging = F.metrics({ ...s, payInChanges: [december] }, "2027-01");
  assert.deepEqual(lagging.payIn, { amount: 2000 * EUR, months: null, change: december });
  assert.equal(lagging.investmentRate, 2000 / 4000);
});

test("pay-ins rise with inflation only when the settings say so", () => {
  const parts = { value: 10000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 8, inflation: 3, changes: [{ id: "a", from: { month: "2028-01" }, amount: 1500 * EUR }] };
  const flat = F.fiOutlook(outlookStore(parts), "2026-11");
  assert.equal(flat.payIn.rises, false);
  const flatPaid = (n) => (n < 15 ? 1000 * EUR : 1500 * EUR); // January 2028 is 15 months after October 2026
  assert.equal(flat.milestones().fi.months, monthsWith(10000 * EUR, flatPaid, 8, 600000 * EUR, 3));
  const flatValues = flat.forecast().plans.keep.values;
  close(flatValues[20] - flatValues[19] * (1 + monthly(8)), 1500 * EUR, "the same amount of money for good");

  const rising = F.fiOutlook(outlookStore({ ...parts, settings: { payInsRiseWithInflation: true } }), "2026-11");
  assert.equal(rising.payIn.rises, true);
  assert.equal(rising.payIn.invested, 1000 * EUR, "shown as typed, in today's money");
  const risingPaid = (n) => F.inflated(flatPaid(n), 3, n);
  assert.equal(rising.milestones().fi.months, monthsWith(10000 * EUR, risingPaid, 8, 600000 * EUR, 3));
  assert.ok(rising.milestones().fi.months < flat.milestones().fi.months, "FI comes sooner");
  const values = rising.forecast().plans.keep.values;
  close(values[1] - values[0] * (1 + monthly(8)), F.inflated(1000 * EUR, 3, 1), "the first month");
  close(values[20] - values[19] * (1 + monthly(8)), F.inflated(1500 * EUR, 3, 20), "the planned amount rises too");
  // In today's money, what is paid in stays as typed.
  const today = rising.forecast({ money: "today" }).plans.keep.values;
  const real = (1 + monthly(8)) / (1 + monthly(3)) - 1;
  close(today[20] - today[19] * (1 + real), 1500 * EUR, "today's money");
});

test("savePayInChange checks when it starts and its amount", () => {
  const s = F.emptyStore();
  const added = F.savePayInChange(s, { id: null, from: { month: "2027-04" }, amount: 1900 * EUR });
  assert.equal(added.ok, true);
  const [change] = added.store.payInChanges;
  assert.deepEqual({ ...change, id: "x" }, { id: "x", from: { month: "2027-04" }, amount: 1900 * EUR });
  assert.equal(s.payInChanges.length, 0, "the old store is left alone");
  const edited = F.savePayInChange(added.store, { ...change, amount: null });
  assert.deepEqual(edited.store.payInChanges, [{ ...change, amount: null }], "the same id changes it");
  assert.deepEqual(F.savePayInChange(added.store, { id: null, from: { month: "2027-04" }, amount: 0 }), { ok: false, error: "Another change starts then: edit that one" });
  assert.equal(F.savePayInChange(added.store, { id: null, from: { age: 40 }, amount: 0 }).ok, true, "an age may fall on the same month");
  assert.deepEqual(F.savePayInChange(s, { id: null, from: { at: "retirement" }, amount: 0 }), { ok: false, error: "Choose a month or an age it starts at" });
  assert.deepEqual(F.savePayInChange(s, { id: null, from: null, amount: 0 }), { ok: false, error: "Choose a month or an age it starts at" });
  assert.deepEqual(F.savePayInChange(s, { id: null, from: { month: "2027-04" }, amount: -1 }), { ok: false, error: "Enter an amount of 0 or more" });
  assert.deepEqual(F.deletePayInChange(edited.store, change.id).payInChanges, []);
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(edited.store))), { ok: true, store: edited.store });
});

test("an own future pay-in replaces the average everywhere: investment rate, milestones, forecast", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, birthYear: 1990 },
    income: [{ id: "i", name: "Salary", category: "", amount: 4000 * EUR, everyMonths: 1 }],
    expenses: [{ id: "e", name: "Rent", category: "", amount: 2000 * EUR, everyMonths: 1, active: true, essential: true }],
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2026-09", account: "a", value: 50000 * EUR, payIn: 1000 * EUR },
      { month: "2026-10", account: "a", value: 51000 * EUR, payIn: -3000 * EUR },
    ],
  });
  const average = F.metrics(s, "2026-11");
  assert.deepEqual(average.payIn, { amount: -1000 * EUR, months: 2, change: null });
  assert.equal(F.fiOutlook(s, "2026-11").payIn.invested, 0, "a withdrawal on average invests nothing");

  const own = F.saveSettings(s, { futurePayIn: 1500 * EUR });
  const m = F.metrics(own, "2026-11");
  assert.deepEqual(m.payIn, { amount: 1500 * EUR, months: null, change: null });
  assert.deepEqual(F.averagePayIn(m.series), { average: -1000 * EUR, months: 2 }, "the history is left alone");
  assert.equal(m.investmentRate, 1500 / 4000);
  assert.deepEqual(F.incomeSplit(m), { expenses: 2000 * EUR, invested: 1500 * EUR, leftOver: 500 * EUR, over: 0 });
  // Time to FI and Lean FI: as projected with 1,500 a month, to an FI
  // number of 600,000 (the salary ends at retirement).
  const o = F.fiOutlook(own, "2026-11");
  assert.deepEqual(o.payIn, { amount: 1500 * EUR, months: null, change: null, invested: 1500 * EUR, withdrawal: false, changes: [], rises: false });
  const { coast, lean, fi } = o.milestones();
  assert.equal(fi.months, monthsTo(51000 * EUR, 1500 * EUR, 8, 600000 * EUR, 3));
  assert.equal(lean.months, fi.months, "every expense is essential");
  assert.ok(fi.months < F.fiOutlook({ ...own, settings: { ...own.settings, futurePayIn: 1000 * EUR } }, "2026-11").milestones().fi.months, "paying in more reaches FI sooner");
  // The forecast and Coast FI invest it too.
  const f = o.forecast();
  close(f.plans.keep.values[1], 51000 * EUR * (1 + monthly(8)) + 1500 * EUR, "a month of growth and the pay-in");
  assert.equal(f.plans.fi.fiMonth, fi.month);
  assert.equal(coast.month, f.plans.coast.coastMonth);

  // Without any pay-ins yet, the own amount still counts.
  const fresh = F.saveSettings(store({ income: s.income, expenses: s.expenses }), { futurePayIn: 800 * EUR });
  const none = F.metrics(fresh, "2026-11");
  assert.deepEqual(none.payIn, { amount: 800 * EUR, months: null, change: null });
  assert.equal(none.investmentRate, 800 / 4000);
  assert.equal(F.fiOutlook(fresh, "2026-11").milestones().fi.months, null, "no portfolio to project from");
});

test("emergency fund: the emergency-fund accounts in months of expenses, and what is missing", () => {
  assert.deepEqual(F.emergencyFund(6000, 2000, 6), { cash: 6000, months: 3, target: 6, short: 6000 });
  assert.deepEqual(F.emergencyFund(15000, 2000, 6), { cash: 15000, months: 7.5, target: 6, short: 0 });
  assert.equal(F.emergencyFund(5000, 0, 6).months, null);

  let s = F.emptyStore();
  s = F.saveItem(s, "expenses", { id: "e", name: "Rent", category: "", amount: 2000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: true }).store;
  s = F.saveAccount(s, null, "Broker", "invested").store;
  s = F.saveAccount(s, null, "Flat savings", "cash").store;
  assert.equal(F.metrics(s).emergency, null, "no emergency-fund account: cash isn't one");
  s = F.saveAccount(s, null, "Tagesgeld", "emergency").store;
  s = F.saveAccount(s, null, "Savings", "emergency").store;
  const [broker, flat, tagesgeld, savings] = s.accounts.map((a) => a.id);
  s = F.saveMonth(s, "2026-09", [{ account: broker, value: 50000 * EUR, payIn: 0 }, { account: flat, value: 30000 * EUR, payIn: 0 }, { account: tagesgeld, value: 4000 * EUR, payIn: 0 }]);
  s = F.saveMonth(s, "2026-10", [{ account: savings, value: 7000 * EUR, payIn: 0 }]);
  // 11,000 in the emergency fund (the 30,000 cash left out), 2,200 a month
  // with the buffer: 5 months of 6.
  const e = F.metrics(s).emergency;
  assert.equal(e.cash, 11000 * EUR);
  close(e.months, 5, "months");
  close(e.short, 2200 * EUR, "short");
  assert.equal(F.metrics({ ...s, settings: { ...s.settings, emergencyMonths: 3 } }).emergency.short, 0);
});

test("returns: time-weighted months chained, and money-weighted", () => {
  // 10 % up, then 10 % down: -1 % time-weighted, whatever was paid in.
  const series = [
    { month: "2025-12", value: 1000, payIn: 0, oneOff: 0, invested: 1000 },
    { month: "2026-01", value: 1100, payIn: 0, oneOff: 0, invested: 1000 },
    { month: "2026-02", value: 990, payIn: 0, oneOff: 0, invested: 1000 },
  ];
  const r = F.monthlyReturns(series);
  close(r[0].rate, 0.1, "January");
  close(r[1].rate, -0.1, "February");
  close(F.timeWeighted(r), -0.01, "chained");
  close(F.yearToDate(r), -0.01, "this year");
  assert.equal(F.timeWeighted(r, 12), null, "not 12 months yet");

  // Paid in mid-month counts from the middle: 1000 + 100 in, worth 1155.
  const flow = F.monthlyReturns([
    { month: "2026-01", value: 1000, payIn: 0, oneOff: 0, invested: 1000 },
    { month: "2026-02", value: 1155, payIn: 100, oneOff: 0, invested: 1100 },
  ]);
  close(flow[0].rate, 55 / 1050, "Modified Dietz");
  // A new account's first value goes in, it is no gain.
  const added = F.monthlyReturns([
    { month: "2026-01", value: 1000, payIn: 0, oneOff: 0, invested: 1000 },
    { month: "2026-02", value: 6000, payIn: 0, oneOff: 0, invested: 6000 },
  ]);
  close(added[0].rate, 0, "new account");

  // 1 % a month for 24 months: 12,68 % a year, both ways when nothing is paid in.
  const steady = Array.from({ length: 25 }, (_, i) => ({ month: F.addMonths("2024-10", i), value: 1000 * 1.01 ** i, payIn: 0, oneOff: 0, invested: 1000 }));
  const all = F.returnsOf(steady);
  close(all.all, 1.01 ** 12 - 1, "since the start, a year");
  close(all.year, 1.01 ** 12 - 1, "last year");
  close(all.moneyWeighted, 1.01 ** 12 - 1, "money-weighted");
  close(all.ytd, 1.01 ** 10 - 1, "January to October");
  assert.equal(all.three, null);
  assert.equal(all.since, "2024-10");
  assert.equal(F.moneyWeighted(steady.slice(0, 1)), null);
  // Large moves over a short history have a rate too: over the whole time,
  // as the time-weighted one, before 12 months.
  const month = (value) => [{ month: "2026-01", value: 1000, payIn: 0, oneOff: 0, invested: 1000 }, { month: "2026-02", value, payIn: 0, oneOff: 0, invested: 1000 }];
  close(F.moneyWeighted(month(1300)), 0.3, "30 % in a month");
  close(F.moneyWeighted(month(500)), -0.5, "half in a month");
  close(F.returnsOf(month(1300)).all, 0.3, "time-weighted, the same");
  // Long histories too: 1 % a month for 82 and 360 months.
  for (const months of [82, 360]) {
    const long = Array.from({ length: months + 1 }, (_, i) => ({ month: F.addMonths("1990-01", i), value: 1000 * 1.01 ** i, payIn: 0, oneOff: 0, invested: 1000 }));
    close(F.moneyWeighted(long), 1.01 ** 12 - 1, `${months} months`);
  }
  // An empty month with nothing going in is no return, not a gap.
  const emptied = F.monthlyReturns([
    { month: "2026-01", value: 0, payIn: 0, oneOff: 0, invested: 0 },
    { month: "2026-02", value: 0, payIn: 0, oneOff: 0, invested: 0 },
    { month: "2026-03", value: 1100, payIn: 1000, oneOff: 0, invested: 1000 },
  ]);
  assert.deepEqual(emptied.map((r) => r.rate), [0, 0.2]);
  // A month that ends with less than half of what went in would have lost
  // more than everything: it has no rate, and neither has a time with it.
  const lost = [
    { month: "2026-01", value: 100, payIn: 0, oneOff: 0, invested: 100 },
    { month: "2026-02", value: 300, payIn: 1000, oneOff: 0, invested: 1100 },
    ...Array.from({ length: 12 }, (_, i) => ({ month: F.addMonths("2026-03", i), value: 300, payIn: 0, oneOff: 0, invested: 1100 })),
  ];
  assert.equal(F.monthlyReturns(lost)[0].rate, null, "not -133 %");
  assert.equal(F.returnsOf(lost).all, null, "since the start, a year: no number");
  assert.equal(F.returnsOf(lost).year, 0, "the last 12 months are after it");
  assert.equal(F.monthlyReturns([lost[0], { ...lost[1], value: 500 }])[0].rate, null, "a positive balance rules out a total loss");

  // Paying in before a fall weighs it more with money than with time.
  const timing = [
    { month: "2026-01", value: 1000, payIn: 0, oneOff: 0, invested: 1000 },
    { month: "2026-02", value: 2200, payIn: 1000, oneOff: 0, invested: 2000 },
    { month: "2026-03", value: 1100, payIn: 0, oneOff: 0, invested: 2000 },
  ];
  const t = F.returnsOf(timing);
  close(t.all, (1 + 200 / 1500) * 0.5 - 1, "two months, time-weighted");
  // Both over the two months.
  const perMonth = { time: (1 + t.all) ** (1 / 2) - 1, money: (1 + t.moneyWeighted) ** (1 / 2) - 1 };
  assert.ok(perMonth.money < perMonth.time - 0.03, `money-weighted ${perMonth.money} is worse than time-weighted ${perMonth.time}`);
});

test("money-weighted returns capture a total loss when no money was withdrawn", () => {
  const opening = { month: "2026-09", value: 1000, invested: 1000 };
  const empty = { month: "2026-10", value: 0, invested: 1000 };
  assert.equal(F.moneyWeighted([opening, empty]), -1);
  close(F.moneyWeighted([opening, { ...empty, invested: 0 }]), 0, "withdrawn rather than lost");
});

test("total return keeps the original amount invested after withdrawals", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2025-01", account: "a", value: 1000 * EUR, payIn: 1000 * EUR },
      { month: "2025-07", account: "a", value: 500 * EUR, payIn: -600 * EUR },
      { month: "2026-01", account: "a", value: 500 * EUR, payIn: 0 },
    ],
  });
  const result = F.returnSummary(F.portfolioSeries(s));
  assert.equal(result.paid, 1000 * EUR);
  assert.equal(result.withdrawn, 600 * EUR);
  assert.equal(result.profit, 100 * EUR);
  assert.equal(result.total, 0.1);
  close(1000 * (1 + result.annual) - 600 * (1 + result.annual) ** (6.5 / 12), 500, "mid-month withdrawal");
});

test("gross payments stay separate across accounts, one-offs and opening balances", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }],
    records: [
      { month: "2025-01", account: "a", value: 1000, payIn: 0 },
      { month: "2025-01", account: "b", value: 2000, payIn: 0 },
      { month: "2025-02", account: "a", value: 1900, payIn: 1000, oneOff: -200 },
      { month: "2025-02", account: "b", value: 1100, payIn: -1500, oneOff: 500 },
      { month: "2025-02", account: "c", value: 500, payIn: 600, oneOff: -100 },
    ],
  });
  const result = F.returnSummary(F.portfolioSeries(s));
  assert.equal(result.paid, 5000);
  assert.equal(result.withdrawn, 1700);
  assert.equal(result.profit, 200);
  assert.equal(result.total, 0.04);
  assert.equal(result.annual, null, "one month is not a year");
  assert.equal(F.returnSummary(F.accountSeries(s, "a")).total, 100 / 2000);
  assert.equal(F.returnSummary(F.accountSeries(s, "b")).total, 100 / 2500);
  assert.equal(F.returnSummary(F.accountSeries(s, "c")).total, null, "only an opening value");
});

test("return periods use the opening balance and only later payments", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }],
    records: [
      { month: "2022-11", account: "a", value: 20000, payIn: 0 },
      { month: "2023-11", account: "a", value: 16000, payIn: -5000 },
      { month: "2025-11", account: "a", value: 10000, payIn: 0, oneOff: -4000 },
      { month: "2026-11", account: "a", value: 9000, payIn: 0 },
    ],
  });
  const series = F.portfolioSeries(s);
  const year = F.returnSummary(series, 12);
  assert.equal(year.paid, 10000);
  assert.equal(year.withdrawn, 0);
  assert.equal(year.profit, -1000);
  assert.equal(year.total, -0.1);
  close(year.annual, -0.1, "one year");
  const three = F.returnSummary(series, 36);
  assert.equal(three.paid, 16000);
  assert.equal(three.withdrawn, 4000);
  assert.equal(three.total, -3000 / 16000);
  close(16000 * (1 + three.annual) ** 3 - 4000 * (1 + three.annual) ** (12.5 / 12), 9000, "annual over three years");
  assert.equal(F.returnSummary(series).total, -2000 / 20000);
});

test("returns distinguish an empty account from a total loss", () => {
  const empty = Array.from({ length: 13 }, (_, i) => ({ month: F.addMonths("2025-01", i), value: 0, invested: 0 }));
  assert.equal(F.returnSummary(empty).total, null);
  assert.equal(F.returnSummary(empty).annual, null);
  const loss = F.returnSummary(empty.map((row, i) => ({ ...row, invested: 100, value: i ? 0 : 100 })));
  assert.equal(loss.total, -1);
  assert.equal(loss.annual, -1);
});

test("accountSeries: one account's values, pay-ins and one-offs", () => {
  let s = F.emptyStore();
  s = F.saveAccount(s, null, "A").store;
  s = F.saveAccount(s, null, "B", "cash").store;
  const [a, b] = s.accounts.map((x) => x.id);
  s = F.saveMonth(s, "2026-01", [{ account: a, value: 1000, payIn: 0 }, { account: b, value: 500, payIn: 0 }]);
  s = F.saveMonth(s, "2026-02", [{ account: a, value: 1200, payIn: 100, oneOff: 50 }]);
  assert.deepEqual(F.accountSeries(s, a), [
    { month: "2026-01", value: 1000, payIn: 0, oneOff: 0, invested: 1000 },
    { month: "2026-02", value: 1200, payIn: 100, oneOff: 50, invested: 1150 },
  ]);
  assert.equal(F.accountSeries(s, b).length, 1, "any kind of account");
  // Until a later month: its last value carries on, nothing paid in.
  assert.deepEqual(F.accountSeries(s, b, "2026-03").map((m) => [m.month, m.value, m.payIn, m.invested]),
    [["2026-01", 500, 0, 500], ["2026-02", 500, 0, 500], ["2026-03", 500, 0, 500]]);
  assert.equal(F.accountSeries(s, a, "2026-02").length, 2, "already there");
});

test("budget: where each expense and income stands in a month", () => {
  const birthYear = 1990;
  const retirement = (1990 + 67) * 12; // January 2057
  const at = (month) => F.monthIndex(month);
  const item = (from, until, active) => ({ id: "x", name: "X", category: "", amount: 100 * EUR, everyMonths: 1, from, until, ...(active === undefined ? {} : { active }) });
  // The list of the budget the item is in, as an expense and as income.
  const status = (i, month, retire = retirement, born = birthYear) => {
    const lists = (kind) => {
      const b = F.budget(store({ settings: { ...F.DEFAULT_SETTINGS, birthYear: born }, [kind]: [i] }), at(month), retire)[kind];
      return ["now", "later", "ended", "inactive"].filter((list) => b[list].some((x) => x.id === i.id));
    };
    const [expense, income] = [lists("expenses"), lists("income")];
    if (i.active === undefined) assert.deepEqual(income, expense, "income stands where an expense would");
    assert.equal(expense.length, 1, "in one list");
    return expense[0];
  };

  assert.equal(status(item(null, null), "1900-01"), "now");
  assert.equal(status(item(null, null, false), "2026-11"), "inactive", "inactive never counts");
  // A month start is its first month; a month end its last.
  const kita = item({ month: "2027-08" }, { month: "2031-07" });
  assert.deepEqual(["2027-07", "2027-08", "2031-07", "2031-08"].map((m) => status(kita, m)), ["later", "now", "now", "ended"]);
  // Retirement and ages are January of their year.
  const salary = item(null, { at: "retirement" });
  assert.deepEqual(["2056-12", "2057-01"].map((m) => status(salary, m)), ["now", "ended"]);
  assert.equal(status(salary, "2056-12", at("2040-05")), "ended", "retiring early ends it early");
  const pension = item({ age: 67 }, null);
  assert.deepEqual(["2056-12", "2057-01"].map((m) => status(pension, m)), ["later", "now"]);
  const bridge = item({ at: "retirement" }, { age: 67 });
  assert.deepEqual(["2049-12", "2050-01", "2056-12", "2057-01"].map((m) => status(bridge, m, at("2050-01"))), ["later", "now", "now", "ended"]);
  // Without a year of birth, ages and retirement are never reached.
  assert.equal(status(pension, "2090-01", Infinity, null), "later");
  assert.equal(status(item(null, { age: 30 }), "2090-01", Infinity, null), "now");
  assert.equal(F.retirementIndex({ birthYear: null, retirementAge: 67 }), Infinity);
  assert.equal(F.retirementIndex({ birthYear: 1990, retirementAge: 67 }), retirement);
});

test("budget: the month's totals with the buffer, and what the portfolio pays", () => {
  const item = (name, amount, from, until, extra = {}) => ({ id: name, name, category: "", amount: amount * EUR, everyMonths: 1, from, until, ...extra });
  const rent = item("Rent", 1000, null, null, { active: true, essential: true });
  const insurance = item("Insurance", 300, null, null, { everyMonths: 3, active: true, essential: false });
  const health = item("Health insurance", 300, { at: "retirement" }, { age: 67 }, { active: true, essential: true });
  const kita = item("Kita", 400, null, { month: "2026-10" }, { active: true, essential: false });
  const gym = item("Gym", 50, null, null, { active: false, essential: true });
  const salary = item("Salary", 3000, null, { at: "retirement" });
  const flat = item("Rent from a flat", 200, null, null);
  const pension = item("State pension", 1000, { age: 67 }, null);
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, birthYear: 1990, bufferPercent: 10 },
    expenses: [rent, insurance, health, kita, gym],
    income: [salary, flat, pension],
  });
  const now = F.monthIndex("2026-11");

  const working = F.budget(s, now);
  assert.deepEqual(
    { now: working.expenses.now, later: working.expenses.later, ended: working.expenses.ended, inactive: working.expenses.inactive },
    { now: [rent, insurance], later: [health], ended: [kita], inactive: [gym] });
  assert.deepEqual([working.income.now, working.income.later, working.income.ended], [[salary, flat], [pension], []]);
  assert.equal(working.expenses.monthly, 1100 * EUR, "a quarterly 300 is 100 a month");
  assert.equal(working.expenses.buffer, 110 * EUR);
  assert.equal(working.expenses.total, 1210 * EUR);
  assert.deepEqual(working.expenses.essential, { regular: 1000 * EUR, monthly: 1000 * EUR, total: 1100 * EUR });
  assert.equal(working.income.monthly, 3200 * EUR);
  assert.equal(working.need, 0, "the income pays it all");
  assert.equal(working.essentialNeed, 0);

  // Retiring now: health insurance starts, the salary ends.
  const retired = F.budget(s, now, now);
  assert.deepEqual(retired.expenses.now, [rent, insurance, health]);
  assert.equal(retired.expenses.essential.regular, 1300 * EUR, "rent and health insurance");
  assert.equal(retired.expenses.total, 1540 * EUR);
  assert.equal(retired.income.monthly, 200 * EUR);
  assert.equal(retired.need, 1340 * EUR);
  assert.equal(retired.essentialNeed, 1230 * EUR, "rent and health insurance with the buffer, less the flat");

  // The dashboard reads this month's budget.
  const m = F.metrics(s, "2026-11");
  assert.deepEqual(m.budget, working);
  assert.equal(m.expenses, working.expenses.total);
  assert.equal(m.retiredNeed, retired.need);

  // needIn is the same rule without the lists, for the projections.
  for (const retire of [now, F.monthIndex("2050-01"), F.retirementIndex(s.settings)]) {
    for (let index = now; index <= F.monthIndex("2060-12"); index += 7) {
      const b = F.budget(s, index, retire);
      assert.equal(F.needIn(s, index, retire), b.need);
      assert.equal(F.needIn(s, index, retire, { essential: true }), b.essentialNeed);
    }
  }
});

test("metrics: what counts now, and the FI number for retiring now", () => {
  const item = (name, amount, from, until, extra = {}) => ({ id: name, name, category: "", amount: amount * EUR, everyMonths: 1, from, until, ...extra });
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, birthYear: 1990, bufferPercent: 0, expectedReturn: 0, inflation: 0 },
    expenses: [
      item("Rent", 1000, null, null, { active: true, essential: true }),
      item("Commute", 100, null, { at: "retirement" }, { active: true, essential: false }),
      item("Health insurance", 300, { at: "retirement" }, { age: 67 }, { active: true, essential: true }),
      item("Kita", 400, null, { month: "2026-10" }, { active: true, essential: false }),
    ],
    income: [
      item("Salary", 3000, null, { at: "retirement" }),
      item("Rent from a flat", 200, null, null),
      item("State pension", 1000, { age: 67 }, null),
    ],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 100000 * EUR, payIn: 1000 * EUR }],
  });
  const m = F.metrics(s, "2026-11");
  // Now: rent and commute (Kita has ended), salary and the flat.
  assert.equal(m.baseExpenses, 1100 * EUR);
  assert.equal(m.income, 3200 * EUR);
  // Retiring now: rent and health insurance, less the flat's rent.
  assert.equal(m.retiredNeed, 1100 * EUR);
  assert.equal(m.fiNumber, 1100 * 12 * 25 * EUR);
  assert.equal(F.fiNumberIn(s, F.monthIndex("2026-11"), { essential: true }), 1100 * 12 * 25 * EUR, "Lean FI: both essential expenses, less the income");
  // From 2057 the pension pays the health insurance's part and more.
  assert.equal(F.fiNumberIn(s, F.monthIndex("2057-01")), 0);
  assert.equal(F.needIn(s, F.monthIndex("2056-12"), F.monthIndex("2056-12")), 1100 * EUR);
  // The outlook's is the FI number for retiring the month after the latest.
  assert.equal(F.fiOutlook(s, "2026-11").fiNumber, m.fiNumber);
});

test("fiNumberParts: a bridge until income starts or expenses end, then the multiple", () => {
  const item = (name, amount, from, until, extra = {}) => ({ id: name, name, category: "", amount: amount * EUR, everyMonths: 1, from, until, ...extra });
  const rent = item("Rent", 2000, null, null, { active: true, essential: true });
  const health = item("Health", 300, { at: "retirement" }, { age: 67 }, { active: true, essential: false });
  const pension = item("Pension", 1200, { age: 67 }, null);
  const s = (expenses, income = []) => store({ settings: { ...F.DEFAULT_SETTINGS, birthYear: 1990, bufferPercent: 0 }, expenses, income });
  const at50 = F.monthIndex("2040-01");
  const bridge = F.monthIndex("2057-01") - at50; // 204 months until 67

  // Nothing changes later: the multiple, as before.
  assert.deepEqual(F.fiNumberParts(s([rent]), at50), { fiNumber: 2000 * 300 * EUR, long: 2000 * EUR, extra: 0, from: at50 });
  // A pension from 67: 800 a month for good, and 1,200 more until then.
  const withPension = F.fiNumberParts(s([rent], [pension]), at50);
  assert.equal(withPension.long, 800 * EUR);
  assert.equal(withPension.extra, 1200 * bridge * EUR);
  assert.equal(withPension.fiNumber, (800 * 300 + 1200 * bridge) * EUR);
  assert.equal(withPension.from, F.monthIndex("2057-01"));
  // Health insurance from retirement until 67 adds to the bridge.
  assert.equal(F.fiNumberIn(s([rent, health], [pension]), at50), (800 * 300 + 1500 * bridge) * EUR);
  // Lean FI: the essential expenses only.
  assert.equal(F.fiNumberIn(s([rent, health], [pension]), at50, { essential: true }), (800 * 300 + 1200 * bridge) * EUR);
  // Retiring at 67 there is no bridge.
  assert.equal(F.fiNumberIn(s([rent, health], [pension]), F.monthIndex("2057-01")), 800 * 300 * EUR);
  // Never more than paying the most for good: an expense until 100.
  const long = item("Loan", 1000, null, { age: 100 }, { active: true, essential: false });
  assert.equal(F.fiNumberIn(s([long]), at50), 1000 * 300 * EUR);
  // Costs that come later count for good from the start.
  const care = item("Care", 500, { age: 80 }, null, { active: true, essential: false });
  assert.equal(F.fiNumberIn(s([rent, care]), at50), 2500 * 300 * EUR);
  // Inactive ones change nothing.
  assert.equal(F.fiNumberIn(s([rent, { ...care, active: false }]), at50), 2000 * 300 * EUR);
});

test("statePension: points × their value, less for starting early, more for late", () => {
  const base = { points: 30, pointValue: 4252, regularAge: 67, deductions: 12.35 };
  const at67 = F.statePension({ ...base, startAge: 67 });
  assert.equal(at67.gross, 127560);
  assert.equal(at67.change, 0);
  close(at67.net, 127560 * 0.8765, "net");
  const at63 = F.statePension({ ...base, startAge: 63 });
  close(at63.change, -0.144, "4 years early");
  close(at63.gross, 127560 * 0.856, "gross at 63");
  close(F.statePension({ ...base, startAge: 60 }).change, -0.144, "at most 48 months early");
  close(F.statePension({ ...base, startAge: 70 }).change, 0.18, "3 years late");
});

test("healthInsurance: the minimum base × the rates", () => {
  const g = F.GERMANY_2026;
  close(F.healthInsurance({ base: g.minimumBase, rates: [g.generalRate, g.extraRate, g.careRateChildless] }), 131833 * 0.211, "childless");
  close(F.healthInsurance({ base: g.minimumBase, rates: [g.generalRate, g.extraRate, g.careRate] }), 131833 * 0.205, "with children");
});

test("Lean FI: the FI number and time to FI for the essential expenses only", () => {
  const item = (id, amount, essential, active = true) => ({ id, name: id, category: "", amount: amount * EUR, everyMonths: 1, active, essential });
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, expectedReturn: 0, inflation: 0 },
    expenses: [item("rent", 1000, true), item("food", 400, true), item("travel", 600, false), item("car", 300, true, false)],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 154000 * EUR, payIn: 1000 * EUR }],
  });
  const now = F.monthIndex("2026-11");
  const { lean, fi } = F.fiOutlook(s, "2026-11").milestones();
  // Essential and active: 1,400 a month, plus the 10 % buffer.
  close(F.budget(s, now, now).essentialNeed, 1540 * EUR, "lean expenses");
  close(lean.fiNumber, 1540 * 12 * 25 * EUR, "Lean FI number");
  close(fi.fiNumber, 2200 * 12 * 25 * EUR, "the FI number counts every active expense");
  close(lean.progress, 154000 / 462000, "progress");
  // 308,000 to go at 1,000 a month without growth.
  assert.equal(lean.months, 308);
  assert.equal(fi.months, 506);

  const reached = F.fiOutlook({ ...s, records: [{ ...s.records[0], value: 500000 * EUR }] }, "2026-11").milestones();
  assert.equal(reached.lean.months, 0);
  assert.ok(reached.lean.progress > 1);
  assert.equal(F.fiOutlook({ ...s, records: [] }, "2026-11").milestones().lean.progress, null, "no portfolio, no progress");
  assert.equal(F.fiOutlook({ ...s, expenses: s.expenses.map((e) => ({ ...e, essential: false })) }, "2026-11").milestones().lean, null);
});

test("Barebones FI: essential regular expenses only, without buffer, purchases or trips", () => {
  const item = (id, amount, essential, more = {}) => ({ id, name: id, category: "", amount: amount * EUR, everyMonths: 1, from: null, until: null, active: true, essential, ...more });
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, expectedReturn: 0, inflation: 0 },
    expenses: [item("rent", 1000, true), item("food", 400, true), item("travel", 600, false), item("car", 300, true, { active: false })],
    purchases: [{ id: "p", name: "Phone", quantity: 1, category: "Other", amount: 1200 * EUR, everyMonths: 24, retirementMonths: null, essential: true }],
    tripAllowance: { annual: 1200 * EUR, retirementAnnual: null },
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 120000 * EUR, payIn: 1000 * EUR }],
  });
  const at = (changed) => F.fiOutlook({ ...s, ...changed }, "2026-11").milestones();
  const { barebones, lean } = at({});
  close(barebones.fiNumber, 1400 * 12 * 25 * EUR, "rent and food as they are");
  close(lean.fiNumber, (1540 + 50) * 12 * 25 * EUR, "Lean FI adds the buffer and the phone");
  close(barebones.progress, 120000 / 420000, "progress");
  assert.equal(barebones.months, 300, "300,000 to go at 1,000 a month");
  assert.equal(lean.months, 357);

  // Income counts as for the other FI numbers.
  const withIncome = at({ income: [item("Flat", 500, false)].map(({ active, essential, ...rest }) => rest) });
  close(withIncome.barebones.fiNumber, 900 * 12 * 25 * EUR, "less the income");

  // Without essential expenses there is none, even with an essential purchase.
  const purchaseOnly = at({ expenses: s.expenses.map((e) => ({ ...e, essential: false })) });
  assert.equal(purchaseOnly.barebones, null);
  assert.ok(purchaseOnly.lean);
  // Nor when Lean FI adds nothing.
  assert.equal(at({ purchases: [], settings: { ...s.settings, bufferPercent: 0 } }).barebones, null);
  assert.ok(at({ purchases: [] }).barebones, "the buffer alone sets them apart");
});

test("Flatshare FI: Lean FI with the room rent going on after retirement", () => {
  const room = { id: "r", name: "Room", category: F.FLATSHARE, amount: 500 * EUR, everyMonths: 1, from: null, until: { at: "retirement" } };
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, expectedReturn: 0, inflation: 0 },
    expenses: [{ id: "e", name: "Rent", category: "", amount: 1400 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: true }],
    income: [room, { ...room, id: "w", name: "Salary", category: "Work", amount: 3000 * EUR }],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 120000 * EUR, payIn: 1000 * EUR }],
  });
  const at = (changed) => F.fiOutlook({ ...s, ...changed }, "2026-11").milestones();
  const { flatshare, lean, fi } = at({});
  close(lean.fiNumber, 1540 * 12 * 25 * EUR, "Lean FI leaves the rent out");
  close(flatshare.fiNumber, 1040 * 12 * 25 * EUR, "less the rent, but not the salary");
  close(flatshare.progress, 120000 / 312000, "progress");
  assert.equal(flatshare.months, 192, "192,000 to go at 1,000 a month");
  assert.equal(lean.months, 342);
  const without = at({ income: [] });
  assert.deepEqual([without.lean, without.fi, without.flatshare], [lean, fi, null], "the others stay as they are");

  // Hidden when Lean FI counts the rent the same way: it never ends, or
  // ends in a fixed month. Nor without anything essential, or once retired.
  assert.equal(at({ income: [{ ...room, until: null }] }).flatshare, null);
  assert.equal(at({ income: [{ ...room, until: { month: "2030-01" } }] }).flatshare, null);
  assert.equal(at({ income: [{ ...room, active: false }] }).flatshare, null);
  assert.equal(at({ expenses: s.expenses.map((e) => ({ ...e, essential: false })) }).flatshare, null);
  assert.equal(at({ settings: { ...s.settings, birthYear: 1950 } }).flatshare, null);
  // Retired this month, with the latest balance from before.
  const turned = { ...s, settings: { ...s.settings, birthYear: 1960 } };
  assert.ok(F.fiOutlook(turned, "2026-12").milestones().flatshare);
  assert.equal(F.fiOutlook(turned, "2027-01").milestones().flatshare, null);
});

test("a new store starts with a few categories", () => {
  const s = F.emptyStore();
  assert.ok(s.categories.expenses.includes("Housing"));
  assert.ok(s.categories.income.includes("Work"));
  assert.equal(s.settings.currency, "EUR");
  assert.equal(s.settings.numberFormat, "1.000.000,00");
  assert.equal(F.parseStore(s).ok, true);
});

test("categories: add, rename with their items, delete", () => {
  let s = F.emptyStore();
  s.categories.expenses = ["Housing"];
  s.categories.income = [F.DEPOT, F.FLATSHARE, F.STATE_PENSION, "Work"];
  s = F.saveItem(s, "expenses", { id: "e", name: "Rent", category: "Housing", amount: 100, everyMonths: 1, from: null, until: null, active: true, essential: true }).store;
  s = F.saveItem(s, "income", { id: "i", name: "Salary", category: "Work", amount: 100, everyMonths: 1, from: null, until: { at: "retirement" } }).store;

  const added = F.saveCategory(s, "expenses", null, "  Car ");
  assert.equal(added.ok, true);
  assert.deepEqual(added.store.categories.expenses, ["Car", "Housing"]);
  assert.deepEqual(s.categories.expenses, ["Housing"], "the original is untouched");

  assert.deepEqual(F.saveCategory(s, "expenses", null, "housing"), { ok: false, error: '"Housing" already exists' });
  assert.deepEqual(F.saveCategory(s, "expenses", null, " "), { ok: false, error: "Enter a name" });
  assert.equal(F.saveCategory(s, "income", null, "Housing").ok, true, "expenses and income have their own lists");
  assert.equal(F.saveCategory(s, "expenses", "Gone", "X").ok, false);

  const renamed = F.saveCategory(s, "expenses", "Housing", "Home").store;
  assert.deepEqual(renamed.categories.expenses, ["Home"]);
  assert.equal(renamed.expenses[0].category, "Home");
  assert.equal(renamed.income[0].category, "Work");
  assert.equal(F.saveCategory(s, "expenses", "Housing", "HOUSING").ok, true, "changing the case is fine");
  assert.equal(F.categoryUse(renamed, "expenses", "Home"), 1);

  const deleted = F.deleteCategory(renamed, "expenses", "Home");
  assert.deepEqual(deleted.categories.expenses, []);
  assert.equal(deleted.expenses[0].category, "");
  for (const store of [added.store, renamed, deleted]) assert.equal(F.parseStore(JSON.parse(JSON.stringify(store))).ok, true);
});

test("State pension is a built-in income category: it can't be renamed or deleted", () => {
  const s = F.emptyStore();
  assert.deepEqual(s.categories.income, [F.DEPOT, F.FLATSHARE, "Side income", F.STATE_PENSION, "Work"]);
  assert.deepEqual(F.saveCategory(s, "income", F.STATE_PENSION, "Rente"), { ok: false, error: "State pension is built in: it can't be renamed" });
  assert.deepEqual(F.saveCategory(s, "income", null, "state pension"), { ok: false, error: '"State pension" already exists' });
  assert.deepEqual(F.saveCategory(s, "income", "Work", "State Pension"), { ok: false, error: '"State pension" already exists' });
  assert.equal(F.deleteCategory(s, "income", F.STATE_PENSION), s);
  assert.equal(F.isBuiltIn("income", F.STATE_PENSION), true);
  assert.equal(F.isBuiltIn("expenses", F.STATE_PENSION), false, "only for income");
  assert.equal(F.saveCategory(s, "expenses", null, F.STATE_PENSION).ok, true, "an expense category of that name is an ordinary one");
  assert.deepEqual(F.deleteCategory(s, "income", "Work").categories.income, [F.DEPOT, F.FLATSHARE, "Side income", F.STATE_PENSION]);
  const without = { ...s, categories: { ...s.categories, income: [F.DEPOT, "Work"] } };
  assert.match(F.parseStore(JSON.parse(JSON.stringify(without))).error, /categories.income is missing "State pension"/);
});

test("a state pension keeps the inputs it is worked out from", () => {
  let s = F.saveSettings(F.emptyStore(), { birthYear: 1990 });
  const inputs = { points: 14.2, morePoints: 15, pointValue: 4252, regularAge: 67, deductions: 12.95 };
  const net = Math.round(F.statePension({ points: 29.2, pointValue: 4252, startAge: 67, regularAge: 67, deductions: 12.95 }).net);
  assert.equal(net, 108080);
  const pension = { id: "p", name: "Gesetzliche Rente", category: F.STATE_PENSION, amount: net, everyMonths: 1, from: { age: 67 }, until: null, pension: inputs, depot: null, changes: [], active: true };
  const saved = F.saveItem(s, "income", pension);
  assert.equal(saved.ok, true, saved.error);
  s = saved.store;
  assert.deepEqual(s.income, [pension]);
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(s))), { ok: true, store: s });

  // Other income has no inputs.
  s = F.saveItem(s, "income", { id: "w", name: "Salary", category: "Work", amount: 300000, everyMonths: 1, from: null, until: { at: "retirement" } }).store;
  assert.equal(s.income[1].pension, null);

  for (const [item, error] of [
    [{ ...pension, category: "Work" }, /Only income in State pension is worked out from Rentenpunkte/],
    [{ ...pension, pension: { ...inputs, points: -1 } }, /Rentenpunkte must be a number from 0/],
    [{ ...pension, pension: { ...inputs, points: 0, morePoints: 0 } }, /must come to more than 0/],
    [{ ...pension, pension: { ...inputs, pointValue: 0 } }, /value of a point/],
    [{ ...pension, pension: { ...inputs, regularAge: 67.5 } }, /regular age/],
    [{ ...pension, pension: { ...inputs, deductions: 100 } }, /Health and care insurance/],
    [{ ...pension, everyMonths: 12 }, /paid every month from an age on, for good/],
    [{ ...pension, until: { age: 90 } }, /paid every month from an age on, for good/],
    [{ ...pension, from: { at: "retirement" } }, /paid every month from an age on, for good/],
    [{ ...pension, from: { age: 62 } }, /starts at 63 at the earliest/],
  ]) {
    assert.match(F.saveItem(s, "income", item).error, error);
    const file = JSON.parse(JSON.stringify(s));
    file.income[0] = item;
    assert.match(F.parseStore(file).error, error);
  }
  assert.match(F.saveItem(s, "income", { ...pension, pension: { ...inputs, extra: 1 } }).error, /Pension inputs must be null/);
  const file = JSON.parse(JSON.stringify(s));
  file.income[0].pension.extra = 1;
  assert.match(F.parseStore(file).error, /income\[0\].pension has unknown field "extra"/);

  const two = JSON.parse(JSON.stringify(s));
  two.income[1] = { ...two.income[1], category: F.STATE_PENSION };
  assert.match(F.parseStore(two).error, /more than one state pension/);

  // One state pension: a second is refused, the one there can change and
  // can leave the category.
  assert.deepEqual(F.saveItem(s, "income", { ...pension, id: "p2" }), { ok: false, error: "There is a state pension already: edit that one" });
  assert.match(F.saveItem(s, "income", { ...s.income[1], category: F.STATE_PENSION }).error, /state pension already/);
  assert.equal(F.saveItem(s, "income", { ...pension, from: { age: 63 } }).ok, true);
  const plain = F.saveItem(s, "income", { ...pension, category: "", pension: null });
  assert.equal(plain.ok, true, plain.error);
  assert.equal(F.saveItem(plain.store, "income", { ...pension, id: "p2" }).ok, true, "with none left, a new one can be added");
});

test("a version 18 file is upgraded: the State pension category, and the helper's income in it", () => {
  const v18 = {
    ...EMPTY_V19,
    version: 18,
    categories: { expenses: [], income: ["Side income", "Work"] },
    income: [
      { id: "w", name: "Salary", category: "Work", amount: 300000, everyMonths: 1, from: null, until: { at: "retirement" } },
      { id: "p", name: "State pension", category: "", amount: 108080, everyMonths: 1, from: { age: 67 }, until: null },
      { id: "r", name: "Rent", category: "Side income", amount: 50000, everyMonths: 1, from: null, until: null },
    ],
  };
  const result = F.parseStore(v18);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({
    ...v18,
    version: F.VERSION,
    categories: { expenses: [], income: ["Side income", F.STATE_PENSION, "Work"] },
    income: [{ ...v18.income[0], pension: null }, { ...v18.income[1], category: F.STATE_PENSION, pension: null }, { ...v18.income[2], pension: null }],
  }));
  assert.equal(v18.income[1].category, "", "the parsed value is left alone");

  // The helper's income moves from a category of its own too, and a
  // category of the same name in other case becomes the built-in one, with
  // one income in it: the helper's, or else the first.
  const own = F.parseStore({
    ...v18,
    categories: { expenses: [], income: ["Pensions", "state pension"] },
    income: [{ ...v18.income[2], name: "Rürup", category: "state pension" }, { ...v18.income[1], category: "Pensions" }],
  });
  assert.equal(own.ok, true, own.error);
  assert.deepEqual(own.store.categories.income, [F.DEPOT, F.FLATSHARE, "Pensions", F.STATE_PENSION]);
  assert.deepEqual(own.store.income.map((item) => item.category), ["", F.STATE_PENSION]);
  const first = F.parseStore({
    ...v18,
    categories: { expenses: [], income: ["State pension"] },
    income: [{ ...v18.income[0], category: "State pension" }, { ...v18.income[2], category: "State pension" }],
  });
  assert.deepEqual(first.store.income.map((item) => item.category), [F.STATE_PENSION, ""]);

  assert.match(F.parseStore({ ...v18, income: [{ ...v18.income[0], pension: null }] }).error, /income has unknown field "pension"/);
});

test("exportCsv writes what planImport reads", () => {
  let s = F.emptyStore();
  s = F.saveAccount(s, null, "Trade Republic").store;
  s = F.saveAccount(s, null, 'ING; "Extra"', "cash").store;
  const [tr, ing] = s.accounts.map((a) => a.id);
  s = F.saveMonth(s, "2026-02", [{ account: tr, value: 123456789, payIn: -5005, oneOff: 25000000 }]);
  s = F.saveMonth(s, "2026-01", [{ account: ing, value: 7, payIn: 0 }, { account: tr, value: 100000, payIn: 50000 }]);

  assert.equal(F.exportCsv(s), [
    "date,account,value,pay_in,one_off,kind",
    "2026-01-31,Trade Republic,1000.00,500.00,0.00,invested",
    '2026-01-31,"ING; ""Extra""",0.07,0.00,0.00,cash',
    "2026-02-28,Trade Republic,1234567.89,-50.05,250000.00,invested",
    "",
  ].join("\n"));
  assert.equal(F.exportCsv(s, { decimal: "," }).split("\n")[3], "2026-02-28;Trade Republic;1234567,89;-50,05;250000,00;invested");
  assert.equal(F.exportCsv(F.emptyStore()), "date,account,value,pay_in,one_off,kind\n");

  for (const decimal of [".", ","]) {
    const plan = F.planImport(s, F.exportCsv(s, { decimal }));
    assert.deepEqual(plan.errors, [], decimal);
    assert.equal(plan.replaced, 3);
    assert.deepEqual(F.applyImport(s, plan), s, "importing an export changes nothing");
    const fresh = F.applyImport(F.emptyStore(), F.planImport(F.emptyStore(), F.exportCsv(s, { decimal })));
    assert.deepEqual(F.portfolioSeries(fresh), F.portfolioSeries(s));
  }
  // Files without one_off import as before.
  const old = F.planImport(F.emptyStore(), "date;account;value;pay_in\n31.01.2026;TR;100;10\n");
  assert.equal(old.entries[0].oneOff, 0);
  const bad = F.planImport(F.emptyStore(), "date;account;value;pay_in;one_off\n31.01.2026;TR;100;10;x\n");
  assert.match(bad.errors[0].message, /One-off/);
  // kind: what new accounts hold; accounts that exist keep theirs.
  const kinds = F.planImport(s, "date;account;value;kind\n31.01.2026;Flat;300000;Property\n31.01.2026;Trade Republic;1;cash\n31.01.2026;New;1;\n");
  assert.deepEqual(kinds.errors, []);
  const imported = F.applyImport(s, kinds);
  assert.deepEqual(imported.accounts.map((a) => [a.name, a.kind]), [["Trade Republic", "invested"], ['ING; "Extra"', "cash"], ["Flat", "property"], ["New", "invested"]]);
  assert.match(F.planImport(s, "date;account;value;kind\n31.01.2026;X;1;gold\n").errors[0].message, /Kind: "gold"/);
  assert.match(F.planImport(s, "date;account;value;kind\n31.01.2026;X;1;cash\n28.02.2026;X;1;debt\n").errors[0].message, /X is cash on an earlier line/);
});

// ---------------------------------------------------------------- forecast

// Born 1990, retires in January 2057. FI number: 2.000 € a month × 12 × 25.
function plan(changes = {}) {
  return {
    start: "2026-10",
    value: 50000 * EUR,
    expenses: 2000 * EUR,
    fiNumber: 600000 * EUR,
    birthYear: 1990,
    retirementAge: 67,
    lifeExpectancy: 120,
    growth: 5,
    contribution: 1000 * EUR,
    coastContribution: 0,
    ...changes,
  };
}

test("forecast: what the portfolio pays follows the expenses and income of each month", () => {
  // Retirement in January 2057. A bridge expense from retirement until
  // 67 and a salary until retirement: for Retire early, both follow its
  // own retirement, the month after FI.
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, birthYear: 1990, bufferPercent: 0 },
    expenses: [
      { id: "r", name: "Rent", category: "", amount: 1000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: false },
      { id: "h", name: "Health", category: "", amount: 500 * EUR, everyMonths: 1, from: { at: "retirement" }, until: { age: 67 }, active: true, essential: false },
    ],
    income: [{ id: "p", name: "Pension", category: "", amount: 800 * EUR, everyMonths: 1, from: { age: 67 }, until: null }],
  });
  const params = plan({
    value: 600000 * EUR,
    growth: 0,
    contribution: 0,
    need: (index, retirement) => F.needIn(s, index, retirement),
    goal: (index) => F.fiNumberIn(s, index),
  });
  const f = F.forecast(params);
  const at = (month) => F.monthIndex(month) - F.monthIndex("2026-10");
  // Retiring now needs 1,500 a month: the FI number is 450,000.
  assert.equal(f.goal[0], 1500 * 12 * 25 * EUR);
  assert.equal(f.goal[at("2057-01")], 200 * 12 * 25 * EUR, "from 67 the pension pays most of the rent");
  const fi = f.plans.fi;
  assert.equal(fi.fiMonth, "2026-10");
  // 1,500 a month from November 2026 until December 2056, then 200.
  assert.equal(fi.values[1], 600000 * EUR - 1500 * EUR);
  assert.equal(fi.values[at("2056-12")] - fi.values[at("2057-01")], 200 * EUR);
  // Keep investing retires in 2057: it never pays the health insurance.
  const keep = f.plans.keep;
  assert.equal(keep.values[at("2056-12")], 600000 * EUR);
  assert.equal(keep.values[at("2056-12")] - keep.values[at("2057-01")], 200 * EUR);
  // Without need and goal, the expenses and FI number of today, every month.
  const plain = F.forecast(plan({ growth: 0, contribution: 0 }));
  assert.equal(plain.goal.at(-1), 600000 * EUR);
});

test("forecast: Retire early needs the FI number of the month it retires in", () => {
  // 300,000 in November covers 1,000 a month; from December another 1,000
  // starts, so retiring then needs 600,000.
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, birthYear: 1990, bufferPercent: 0, inflation: 0 },
    expenses: [
      { id: "r", name: "Rent", category: "", amount: 1000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: false },
      { id: "c", name: "Care", category: "", amount: 1000 * EUR, everyMonths: 1, from: { month: "2026-12" }, until: null, active: true, essential: false },
    ],
  });
  const f = F.forecast(plan({
    start: "2026-11",
    value: 300000 * EUR,
    growth: 0,
    contribution: 1000 * EUR,
    need: (index, retirement) => F.needIn(s, index, retirement),
    goal: (index) => F.fiNumberIn(s, index),
  }));
  // 300 months of 1,000 more: November 2051.
  assert.equal(f.plans.fi.fiMonth, "2051-11");
});

test("forecast: planned one-offs go into every plan, and Coast FI counts only those taken out ahead", () => {
  const at = (month) => F.monthIndex(month) - F.monthIndex("2026-10");
  const inheritance = F.monthIndex("2040-01");
  const deposit = F.monthIndex("2028-01");
  const oneOffs = (index) => (index === inheritance ? 300000 * EUR : index === deposit ? -20000 * EUR : 0);
  const base = plan({ growth: 0, contribution: 0, value: 50000 * EUR });
  const f = F.forecast({ ...base, oneOffs });
  for (const name of F.PLANS) {
    const values = f.plans[name].values;
    assert.equal(values[at("2028-01")] - values[at("2027-12")], -20000 * EUR, name);
  }
  assert.equal(f.plans.keep.values[at("2040-01")], 330000 * EUR);
  // Without growth, from 300,000 and 1,000 a month: Coast FI when nothing
  // more is needed to reach 600,000. With the deposit to pay, it needs
  // 620,000 until then. The inheritance doesn't count before it comes, but
  // once it is there the portfolio has enough: 300,000 + 13 years of 1,000
  // - 20,000 + 300,000 in January 2040, not 2051.
  const coast = F.forecast({ ...plan({ growth: 0, value: 300000 * EUR }), oneOffs }).plans.coast;
  const without = F.forecast(plan({ growth: 0, value: 300000 * EUR })).plans.coast;
  assert.equal(coast.coastMonth, "2040-01");
  assert.equal(without.coastMonth, "2051-10");
  // From 640,000 the deposit is covered: Coast FI at the start.
  assert.equal(F.forecast({ ...plan({ growth: 0, value: 640000 * EUR }), oneOffs }).plans.coast.coastMonth, "2026-10");
  // A one-off bigger than the portfolio leaves nothing, not a debt.
  const broke = F.forecast({ ...base, oneOffs: (index) => (index === deposit ? -100000 * EUR : 0) });
  assert.equal(broke.plans.keep.values[at("2028-01")], 0);
  assert.equal(broke.plans.keep.runsOut, "2057-01", "it runs out when it pays expenses from nothing");
});

test("today's money: every amount with the inflation since the start taken out", () => {
  close(F.deflated(F.inflated(1000, 3, 120), 3, 120), 1000, "inflated and back");
  close(F.deflated(1030, 3, 12), 1000, "a year at 3 %");
  // With growth equal to the inflation, the portfolio stays the same in
  // today's money, and so does the FI number.
  const o = outlook({ value: 50000 * EUR, goal: 600000 * EUR, rate: 3, inflation: 3, settings: { birthYear: 1990 } });
  const nominal = o.forecast();
  const real = o.forecast({ money: "today" });
  for (const index of [0, 12, 360]) {
    close(real.plans.keep.values[index], 50000 * EUR, `value after ${index} months`);
    close(real.goal[index], 600000 * EUR, `FI number after ${index} months`);
  }
  close(real.fiAtRetirement, 600000 * EUR, "the FI number when retirement starts");
  close(real.plans.keep.atRetirement, 50000 * EUR, "the value when retirement starts");
  assert.equal(real.plans.keep.runsOut, nominal.plans.keep.runsOut, "milestones stay");
  assert.equal(nominal.plans.keep.values[12] > 50000 * EUR, true, "the original is untouched");

  const today = outlook({ value: 1200, goal: 2400, rate: 3, inflation: 3 }).path("today");
  close(today.points[11].mid, 1200, "the mid line, a year on");
  close(today.points[11].goal, 2400, "the goal, a year on");
  assert.equal(outlook({ value: 1200 }).path("today"), null);
});

test("forecast: the growth rates are the expected return and 2 points less and more", () => {
  assert.deepEqual(F.growthRates(5), { low: 3, mid: 5, high: 7 });
  assert.deepEqual(F.growthRates(1.5), { low: -0.5, mid: 1.5, high: 3.5 });
  // Below 0 too: the portfolio then shrinks, and never coasts to the FI number.
  const f = F.forecast(plan({ growth: -0.5, contribution: 0 }));
  assert.ok(f.plans.keep.values[12] < 50000 * EUR);
  assert.equal(f.plans.coast.coastMonth, null);
});

test("forecast: months from the start to age 120, retirement in January of the year of the age", () => {
  const f = F.forecast(plan());
  assert.equal(f.months[0], "2026-10");
  assert.equal(f.months.at(-1), "2110-12");
  assert.equal(f.retirement, "2057-01");
  for (const p of F.PLANS) assert.equal(f.plans[p].values.length, f.months.length);
  assert.equal(F.ageIn("2057-01", 1990), 67);
});

test("forecast: keep going pays in every month until retirement, then takes out expenses", () => {
  const r = monthly(5);
  const keep = F.forecast(plan()).plans.keep;
  assert.equal(keep.values[0], 50000 * EUR);
  close(keep.values[1], 50000 * EUR * (1 + r) + 1000 * EUR, "after a month");
  close(keep.values[12], 50000 * EUR * 1.05 + 1000 * EUR * (0.05 / r), "after a year");
  // 2026-10 to 2056-12: 362 months of paying in.
  const n = 362;
  close(keep.atRetirement, 50000 * EUR * (1 + r) ** n + 1000 * EUR * (((1 + r) ** n - 1) / r), "at retirement");
  const at = F.monthIndex("2057-01") - F.monthIndex("2026-10");
  close(keep.values[at], keep.atRetirement * (1 + r) - 2000 * EUR, "first month of retirement");
  assert.equal(keep.runsOut, null);
  assert.ok(keep.fiMonth > "2026-10" && keep.fiMonth < "2057-01");
});

test("forecast: Coast FI is the first month from which the portfolio reaches the FI number on its own", () => {
  const r = monthly(5);
  const f = F.forecast(plan());
  const coast = f.plans.coast;
  const i = F.monthIndex(coast.coastMonth) - F.monthIndex("2026-10");
  const left = (index) => F.monthIndex("2056-12") - (F.monthIndex("2026-10") + index);
  assert.ok(coast.values[i] * (1 + r) ** left(i) >= 600000 * EUR);
  assert.ok(coast.values[i - 1] * (1 + r) ** left(i - 1) < 600000 * EUR);
  // Then nothing is paid in, and the portfolio grows to the FI number.
  close(coast.values[i + 1], coast.values[i] * (1 + r), "after Coast FI");
  assert.ok(coast.atRetirement >= 600000 * EUR && coast.atRetirement < 600000 * EUR * 1.01);
  assert.equal(coast.fiMonth, "2056-12", "in the last month before retirement");
  // Until then the plans are the same.
  assert.deepEqual(coast.values.slice(0, i + 1), f.plans.keep.values.slice(0, i + 1));
  assert.equal(f.plans.keep.coastMonth, coast.coastMonth);

  // With 200 € a month after Coast FI, it comes sooner, and the money still
  // reaches the FI number.
  const smaller = F.forecast(plan({ coastContribution: 200 * EUR })).plans.coast;
  assert.ok(smaller.coastMonth < coast.coastMonth);
  assert.ok(smaller.atRetirement >= 600000 * EUR);
  const j = F.monthIndex(smaller.coastMonth) - F.monthIndex("2026-10");
  close(smaller.values[j + 1], smaller.values[j] * (1 + r) + 200 * EUR, "after Coast FI, the smaller amount");
});

test("forecast: the Coast FI number is what the portfolio needs at the start for Coast FI then", () => {
  const r = monthly(5);
  const months = F.monthIndex("2056-12") - F.monthIndex("2026-10");
  const f = F.forecast(plan());
  close(f.coastNumber, (600000 * EUR) / (1 + r) ** months, "grown to the end of 2056, it is the FI number");
  // Coast FI is at the start from that value on, and not a little below it.
  assert.equal(F.forecast(plan({ value: f.coastNumber })).plans.coast.coastMonth, "2026-10");
  assert.ok(F.forecast(plan({ value: f.coastNumber * 0.999 })).plans.coast.coastMonth > "2026-10");
  // What is paid in after Coast FI lowers it, and one-offs to take out
  // raise it. One-offs to come in leave it as it is: they only make the
  // portfolio reach it sooner.
  assert.ok(F.forecast(plan({ coastContribution: 200 * EUR })).coastNumber < f.coastNumber);
  const oneOffs = (index) => (index === F.monthIndex("2040-01") ? 300000 * EUR : index === F.monthIndex("2028-01") ? -20000 * EUR : 0);
  close(F.forecast({ ...plan({ growth: 0 }), oneOffs }).coastNumber, 620000 * EUR, "600,000 plus the deposit, not less the inheritance");
  close(F.forecast({ ...plan(), oneOffs: () => 700000 * EUR }).coastNumber, f.coastNumber, "one-offs to come in");
  close(F.forecast({ ...plan(), oneOffs: (index) => (index === F.monthIndex("2028-01") ? -20000 * EUR : 0) }).coastNumber,
    f.coastNumber + (20000 * EUR) / (1 + r) ** 15, "a deposit 15 months on needs what grows to it by then");
  assert.equal(F.forecast(plan({ birthYear: 1950 })).coastNumber, null, "retired already");
});

test("Coast FI requires enough for a withdrawal before later coast pay-ins arrive", () => {
  const oneOffs = (index) => index === F.monthIndex("2026-11") ? -600 : 0;
  const f = F.forecast(plan({ value: 0, growth: 0, fiNumber: 1000, contribution: 600, coastContribution: 100, oneOffs }));
  assert.equal(f.coastNumber, 500, "the next month needs 600 and adds only 100");
  assert.equal(f.plans.coast.coastMonth, "2026-11");
  assert.equal(f.plans.coast.values[2], 100, "coasting starts after the withdrawal");
});

test("Coast FI on the dashboard: the Forecast page's Coast plan at the expected return", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, expectedReturn: 5, inflation: 0, birthYear: 1990 },
    expenses: [{ id: "rent", name: "Rent", category: "", amount: 2000 * EUR, everyMonths: 1, active: true }],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 50000 * EUR, payIn: 1000 * EUR }],
  });
  const o = F.fiOutlook(s, "2026-11");
  const { coast } = o.milestones();
  // The same as plan(): 50,000 in October 2026, 1,000 a month, 5 %, FI at
  // 600,000, born 1990, retiring at 67, and nothing after Coast FI.
  const f = F.forecast(plan());
  assert.equal(coast.month, f.plans.coast.coastMonth);
  assert.equal(coast.months, F.monthIndex(f.plans.coast.coastMonth) - F.monthIndex("2026-10"));
  close(coast.fiNumber, f.coastNumber, "Coast FI number");
  close(coast.progress, (50000 * EUR) / f.coastNumber, "progress");
  close(coast.fiAtRetirement, 600000 * EUR, "the FI number when retirement starts");
  assert.equal(o.payIn.invested, 1000 * EUR);
  assert.equal(o.start, "2026-10");

  const at = (changed) => F.fiOutlook(changed, "2026-11").milestones().coast;
  const now = at({ ...s, records: [{ ...s.records[0], value: 200000 * EUR }] });
  assert.equal(now.months, 0);
  assert.ok(now.progress > 1);

  // A planned inheritance doesn't lower what Coast FI needs, as it doesn't
  // lower the FI number: the portfolio only gets there sooner, once the
  // money is in.
  const inheritance = at({ ...s, events: [{ id: "i", name: "Inheritance", month: "2030-01", amount: 200000 * EUR }] });
  close(inheritance.fiNumber, coast.fiNumber, "the Coast FI number with an inheritance to come");
  assert.ok(coast.month > "2030-01");
  assert.equal(inheritance.month, "2030-01");
  // Nor when a deposit is taken out the same month: Coast FI still sets it
  // aside, as without the inheritance.
  const deposit = { id: "d", name: "Deposit", month: "2030-01", amount: -20000 * EUR };
  close(at({ ...s, events: [deposit, { id: "i", name: "Inheritance", month: "2030-01", amount: 200000 * EUR }] }).fiNumber,
    at({ ...s, events: [deposit] }).fiNumber, "the Coast FI number with a deposit and an inheritance the same month");
  assert.ok(at({ ...s, events: [deposit] }).fiNumber > coast.fiNumber);

  const none = at({ ...s, records: [] });
  assert.ok(none.fiNumber > 0, "what it needs, without a portfolio too");
  assert.deepEqual([none.progress, none.month, none.months], [null, null, null]);

  assert.equal(at({ ...s, settings: { ...s.settings, birthYear: null } }), null, "without a year of birth");
  assert.equal(at({ ...s, settings: { ...s.settings, birthYear: 1950 } }), null, "past the retirement age");
  assert.equal(at({ ...s, expenses: [] }), null, "without an FI number");
});

test("forecast: retire at FI takes out expenses from the month after FI", () => {
  const r = monthly(5);
  const f = F.forecast(plan());
  const fi = f.plans.fi;
  assert.equal(fi.fiMonth, f.plans.keep.fiMonth);
  const i = F.monthIndex(fi.fiMonth) - F.monthIndex("2026-10");
  assert.ok(fi.values[i] >= 600000 * EUR && fi.values[i - 1] < 600000 * EUR);
  close(fi.values[i + 1], fi.values[i] * (1 + r) - 2000 * EUR, "after FI");
  // 4 % taken out with 5 % growth: it lasts.
  assert.equal(fi.runsOut, null);
  assert.ok(fi.atRetirement < f.plans.keep.atRetirement);

  // With 3 % growth it runs out about 47 years after FI, and stays empty.
  const slow = F.forecast(plan({ growth: 3, value: 600000 * EUR })).plans.fi;
  assert.equal(slow.fiMonth, "2026-10");
  const years = F.ageIn(slow.runsOut, 1990) - 2026 + 1990;
  assert.ok(years >= 45 && years <= 49, `runs out ${years} years after FI`);
  const k = F.monthIndex(slow.runsOut) - F.monthIndex("2026-10");
  assert.ok(slow.values[k - 1] > 0);
  assert.ok(slow.values.slice(k).every((v) => v === 0));
});

test("forecast: a plan lasts only when money is left at the life expectancy", () => {
  // Already at 30 × yearly expenses at 36, living off it at 3 % growth:
  // that lasts about 74 years, past 95 but not to 120.
  const f = F.forecast(plan({ value: 2000 * EUR * 12 * 30, growth: 3 }));
  const fi = f.plans.fi;
  assert.equal(fi.fiMonth, "2026-10");
  const age = F.ageIn(fi.runsOut, 1990);
  assert.ok(age > 95 && age <= 120, `runs out at ${age}`);
  assert.equal(fi.values.at(-1), 0);
  // 40 × at 3 %: taking out 2.5 % a year, it lasts.
  const lasting = F.forecast(plan({ value: 2000 * EUR * 12 * 40, growth: 3 })).plans.fi;
  assert.equal(lasting.runsOut, null);
  assert.ok(lasting.values.at(-1) > 0, "still money at 120");
  // To 95, the 30 × lasts: the forecast ends with that year.
  const shorter = F.forecast(plan({ value: 2000 * EUR * 12 * 30, growth: 3, lifeExpectancy: 95 }));
  assert.equal(shorter.months.at(-1), "2085-12");
  assert.equal(shorter.plans.fi.runsOut, null);
  assert.deepEqual(shorter.plans.fi.values, fi.values.slice(0, shorter.months.length));
});

test("forecast ends in December of age 120 even with less than ten years left", () => {
  const f = F.forecast(plan({ birthYear: 1910, growth: 0, expenses: 100, value: 6000 }));
  assert.equal(f.months.at(-1), "2030-12");
  assert.equal(f.plans.keep.values.at(-1), 1000);
  assert.equal(f.plans.keep.runsOut, null);
  const empty = F.forecast(plan({ start: "2030-12", birthYear: 1910, value: 0 }));
  assert.deepEqual(empty.months, ["2030-12"]);
  assert.equal(empty.plans.keep.runsOut, "2030-12");
  // Empty from the start however many months are shown.
  assert.equal(F.forecast(plan({ start: "2030-11", birthYear: 1910, value: 0 })).plans.keep.runsOut, "2030-11");
  assert.equal(F.forecast(plan({ birthYear: 1950, value: 0 })).plans.keep.runsOut, "2026-10");
});

test("forecast: needs is what a month-end value has to top for the money to last", () => {
  // 30 × the yearly expenses at 3 %: Retire early, from now, runs out.
  const fi = F.forecast(plan({ value: 2000 * EUR * 12 * 30, growth: 3 })).plans.fi;
  assert.notEqual(fi.runsOut, null);
  assert.equal(fi.needs.length, fi.values.length);
  assert.equal(fi.needs.at(-1), 0, "nothing more is needed at the end");
  assert.ok(fi.needs[0] > fi.values[0]);
  // A euro more at the start lasts, a euro less runs out.
  const from = (value) => F.forecast(plan({ value, growth: 3 })).plans.fi;
  assert.equal(from(fi.needs[0] + EUR).runsOut, null);
  assert.notEqual(from(fi.needs[0] - EUR).runsOut, null);
  // Later on too, with what the run pays in and takes out after then: here
  // a one-off in January 2040 tops up Keep investing, which runs out on
  // 2,500 a month.
  const keep = F.forecast(plan({ growth: 3, expenses: 2500 * EUR })).plans.keep;
  assert.notEqual(keep.runsOut, null);
  const k = F.monthIndex("2040-01") - F.monthIndex("2026-10");
  const topped = (extra) => F.forecast(plan({ growth: 3, expenses: 2500 * EUR, oneOffs: (i) => (i === F.monthIndex("2040-01") ? extra : 0) })).plans.keep;
  assert.equal(topped(keep.needs[k] - keep.values[k] + EUR).runsOut, null);
  assert.notEqual(topped(keep.needs[k] - keep.values[k] - EUR).runsOut, null);
  // It has to be more than that: at 0 % growth it is exactly what is taken
  // out until 120, and with exactly that nothing is left then.
  const flat = F.forecast(plan({ value: 0, growth: 0, fiNumber: 0 })).plans.fi;
  assert.equal(flat.needs[0], 2000 * EUR * (flat.values.length - 1));
  assert.notEqual(F.forecast(plan({ value: flat.needs[0], growth: 0, fiNumber: 0 })).plans.fi.runsOut, null);
  assert.equal(F.forecast(plan({ value: flat.needs[0] + 1, growth: 0, fiNumber: 0 })).plans.fi.runsOut, null);
  // A plan that lasts has more than it needs.
  const lasting = F.forecast(plan({ value: 2000 * EUR * 12 * 40, growth: 3 })).plans.fi;
  assert.equal(lasting.runsOut, null);
  assert.ok(lasting.needs[0] < lasting.values[0]);
});

test("forecast: fixed dates run the plans of the expected return at another growth", () => {
  const mid = F.forecast(plan());
  const fixed = { coast: mid.plans.coast.coastMonth, fi: mid.plans.fi.fiMonth };
  const low = F.forecast({ ...plan({ growth: 3 }), fixed });
  assert.equal(low.plans.fi.fiMonth, fixed.fi);
  assert.equal(low.plans.coast.coastMonth, fixed.coast);
  assert.ok(F.forecast(plan({ growth: 3 })).plans.fi.fiMonth > fixed.fi, "3 % reaches FI later on its own");
  const r = monthly(3);
  const i = F.monthIndex(fixed.fi) - F.monthIndex("2026-10");
  close(low.plans.fi.values[i + 1], low.plans.fi.values[i] * (1 + r) - 2000 * EUR, "retired from the month after");
  const j = F.monthIndex(fixed.coast) - F.monthIndex("2026-10");
  close(low.plans.coast.values[j + 1], low.plans.coast.values[j] * (1 + r), "coasting from the month after");
  // Without FI or Coast FI by retirement, both are Keep investing.
  const never = F.forecast({ ...plan({ growth: 3 }), fixed: { coast: null, fi: null } });
  assert.deepEqual(never.plans.fi.values, never.plans.keep.values);
  assert.deepEqual(never.plans.coast.values, never.plans.keep.values);
  assert.deepEqual([never.plans.fi.fiMonth, never.plans.coast.coastMonth], [null, null]);
});

test("fiOutlook plans: each plan's phases, with a pension as a step while retired", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, withdrawalRate: 4, expectedReturn: 5, inflation: 0, birthYear: 1990, futurePayIn: 1000 * EUR },
    expenses: [
      { id: "rent", name: "Rent", category: "", amount: 2000 * EUR, everyMonths: 1, active: true, essential: false },
      { id: "health", name: "Health", category: "", amount: 300 * EUR, everyMonths: 1, active: true, essential: true, from: { at: "retirement" }, until: { age: 67 } },
    ],
    income: [
      { id: "salary", name: "Salary", category: "", amount: 4000 * EUR, everyMonths: 1 },
      { id: "pension", name: "Pension", category: "", amount: 1500 * EUR, everyMonths: 1, from: { age: 67 }, until: null },
    ],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 200000 * EUR, payIn: 1000 * EUR }],
    payInChanges: [{ id: "c", from: { age: 45 }, amount: 1500 * EUR }],
  });
  const o = F.fiOutlook(s, "2026-11");
  const result = o.plans("nominal");
  assert.deepEqual([result.months[0], result.months.at(-1), result.retirement], ["2026-10", "2090-12", "2057-01"], "to the end of 100, the life expectancy");
  assert.deepEqual(result.plans.map((p) => p.key), ["fi", "coast", "keep", "safe"]);
  const [fi, coast, keep, safe] = result.plans;
  const at = (month) => F.monthIndex(month) - F.monthIndex("2026-10");
  const end = result.months.length;

  // Retire early, at the expected return as forecast() runs it: investing
  // as planned, then retired, with a step when the pension starts and the
  // health insurance ends.
  const main = o.forecast();
  assert.deepEqual(fi.values.mid, main.plans.fi.values);
  assert.equal(fi.stopInvesting, main.plans.fi.fiMonth);
  assert.equal(fi.retires, F.addMonths(main.plans.fi.fiMonth, 1));
  assert.ok(fi.retires > "2035-01" && fi.retires < "2057-01", fi.retires);
  assert.deepEqual(fi.phases.map((p) => [p.kind, p.from, p.to]), [["invest", 0, at(fi.retires)], ["retired", at(fi.retires), end]]);
  assert.deepEqual(fi.phases[0].steps.map((st) => [st.from, st.to, st.amount]), [[0, at("2035-01"), 1000 * EUR], [at("2035-01"), at(fi.retires), 1500 * EUR]]);
  const [bridge, pension] = fi.phases[1].steps;
  assert.deepEqual([bridge.from, bridge.to, bridge.amount, bridge.share], [at(fi.retires), at("2057-01"), 2300 * EUR, 1]);
  assert.deepEqual([pension.from, pension.to, pension.amount, pension.share], [at("2057-01"), end, 500 * EUR, 0.25]);
  assert.deepEqual(pension.changes, [{ name: "Health", kind: "expenses", starts: false }, { name: "Pension", kind: "income", starts: true }]);
  assert.deepEqual(bridge.changes, [{ name: "Health", kind: "expenses", starts: true }, { name: "Salary", kind: "income", starts: false }]);

  // At 3 % it keeps the 5 % plan's dates: retired from the same month.
  const r = monthly(3);
  const k = at(fi.stopInvesting);
  close(fi.values.low[k + 1], fi.values.low[k] * (1 + r) - 2300 * EUR, "at 3 %, retired when 5 % says");
  assert.ok(o.forecast({ growth: "low" }).plans.fi.fiMonth > fi.stopInvesting, "3 % on its own reaches FI later");
  assert.equal(fi.runsOut.mid, main.plans.fi.runsOut);

  // Coast from now: nothing paid in until retirement.
  assert.equal(coast.stopInvesting, null);
  assert.equal(coast.retires, "2057-01");
  assert.deepEqual(coast.phases.map((p) => [p.kind, p.from, p.to]), [["coast", 0, at("2057-01")], ["retired", at("2057-01"), end]]);
  assert.deepEqual(coast.phases[0].steps.map((st) => st.amount), [0]);
  assert.deepEqual(coast.phases[1].steps.map((st) => [st.amount, st.share]), [[500 * EUR, 0.25]]);
  assert.ok(coast.phases[1].steps[0].changes.some((c) => c.name === "Pension" && c.starts), "the pension starts with retirement");

  // Keep investing until retirement.
  assert.deepEqual([keep.stopInvesting, keep.retires], ["2056-12", "2057-01"]);
  assert.deepEqual(keep.phases.map((p) => p.kind), ["invest", "retired"]);
  assert.deepEqual(keep.values.mid, main.plans.keep.values);

  // Retire early runs out at 3 %: the safe plan stops at the first age, in
  // January, from which it lasts even then.
  assert.notEqual(fi.runsOut.low, null);
  assert.ok(safe.retires.endsWith("-01") && safe.retires > fi.retires && safe.retires < "2057-01", safe.retires);
  assert.equal(safe.stopInvesting, F.addMonths(safe.retires, -1));
  assert.deepEqual(safe.runsOut, { low: null, mid: null, high: null });
  assert.deepEqual(safe.phases.map((p) => [p.kind, p.from, p.to]), [["invest", 0, at(safe.retires)], ["retired", at(safe.retires), end]]);
  assert.deepEqual(safe.phases[1].steps.map((st) => st.from), [at(safe.retires), at("2057-01")]);
  // As forecast() runs it at 3 %: a year sooner runs out.
  const stopAfter = (last) => F.forecast({
    start: "2026-10", value: 200000 * EUR, birthYear: 1990, retirementAge: 67, lifeExpectancy: 100, inflation: 0, growth: 3, coastContribution: 0,
    contribution: (i) => (i >= F.monthIndex("2035-01") ? 1500 : 1000) * EUR, need: (i, from) => F.needIn(s, i, from), goal: () => 0,
    fixed: { coast: null, fi: last },
  }).plans.fi;
  assert.deepEqual(stopAfter(safe.stopInvesting).values, safe.values.low);
  assert.notEqual(stopAfter(F.addMonths(safe.stopInvesting, -12)).runsOut, null, "a year sooner runs out at 3 %");

  // What would make Retire early last even at 3 %: the value at its turn,
  // the end of its last month paid in. A euro more there lasts, a euro less
  // runs out.
  const turn = at(fi.stopInvesting);
  const topped = (extra) => F.forecast({
    start: "2026-10", value: 200000 * EUR, birthYear: 1990, retirementAge: 67, lifeExpectancy: 100, inflation: 0, growth: 3, coastContribution: 0,
    contribution: (i) => (i >= F.monthIndex("2035-01") ? 1500 : 1000) * EUR, need: (i, from) => F.needIn(s, i, from), goal: () => 0,
    fixed: { coast: null, fi: fi.stopInvesting }, oneOffs: (i) => (i === F.monthIndex(fi.stopInvesting) ? extra : 0),
  }).plans.fi;
  assert.deepEqual(topped(0).values, fi.values.low);
  assert.equal(topped(fi.lastsWith.low - fi.values.low[turn] + EUR).runsOut, null);
  assert.notEqual(topped(fi.lastsWith.low - fi.values.low[turn] - EUR).runsOut, null);
  // It runs out at 3 %, so 3 % falls short of it then; at 5 % it lasts,
  // with more than it needs. Here 5 % has more then than 3 % needs: what
  // is short is 3 %'s slower growth until then.
  assert.ok(fi.values.low[turn] < fi.lastsWith.low);
  assert.equal(fi.runsOut.mid, null);
  assert.ok(fi.lastsWith.mid < fi.values.mid[turn]);
  assert.ok(fi.lastsWith.low < fi.values.mid[turn]);
  // Coasting from now turns now: what it needs is what it has to be now.
  assert.equal(coast.lastsWith.low, F.forecast({
    start: "2026-10", value: 200000 * EUR, birthYear: 1990, retirementAge: 67, lifeExpectancy: 100, inflation: 0, growth: 3, coastContribution: 0,
    contribution: 1000 * EUR, need: (i, from) => F.needIn(s, i, from), goal: () => 0, fixed: { coast: "2026-10", fi: null },
  }).plans.coast.needs[0]);
  // The safe plan lasts at 3 %: it has more than it needs then.
  assert.ok(safe.lastsWith.low < safe.values.low[at(safe.stopInvesting)]);

  // Today's money: the values without the inflation since the start.
  const prices = F.fiOutlook({ ...s, settings: { ...s.settings, inflation: 2 } }, "2026-11");
  const nominal = prices.plans("nominal").plans[2].values.mid;
  const today = prices.plans("today").plans[2].values.mid;
  close(today[120], F.deflated(nominal[120], 2, 120), "today's money");
  const [nominalKeep, todayKeep] = ["nominal", "today"].map((kind) => prices.plans(kind).plans[2]);
  close(todayKeep.lastsWith.low, F.deflated(nominalKeep.lastsWith.low, 2, at(nominalKeep.stopInvesting)), "what it needs, in today's money");
});

test("fiOutlook plans: a step while retired when the share changes, even if the amount doesn't", () => {
  // At 80 care costs 1,000 more and an annuity of 1,000 starts: the
  // portfolio still pays 2,000, but now only two thirds of the spending.
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 0, expectedReturn: 5, inflation: 0, birthYear: 1990 },
    expenses: [
      { id: "rent", name: "Rent", category: "", amount: 2000 * EUR, everyMonths: 1, active: true, essential: false },
      { id: "care", name: "Care", category: "", amount: 1000 * EUR, everyMonths: 1, active: true, essential: false, from: { age: 80 } },
    ],
    income: [{ id: "annuity", name: "Annuity", category: "", amount: 1000 * EUR, everyMonths: 1, from: { age: 80 }, until: null }],
    accounts: [{ id: "a", name: "A" }],
    records: [{ month: "2026-10", account: "a", value: 100000 * EUR, payIn: 1000 * EUR }],
  });
  const result = F.fiOutlook(s, "2026-11").plans("nominal");
  const keep = result.plans.find((p) => p.key === "keep");
  const steps = keep.phases.find((p) => p.kind === "retired").steps;
  const at = (month) => F.monthIndex(month) - F.monthIndex("2026-10");
  assert.deepEqual(steps.map((st) => [st.from, st.amount]), [[at("2057-01"), 2000 * EUR], [at("2070-01"), 2000 * EUR]]);
  close(steps[1].share, 2 / 3, "the portfolio's share from 80");
  assert.deepEqual(steps[1].changes, [{ name: "Care", kind: "expenses", starts: true }, { name: "Annuity", kind: "income", starts: true }]);
});

test("fiOutlook plans: retired already, plans that don't happen, and without a year of birth", () => {
  const retired = F.fiOutlook(outlookStore({ value: 100000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1950 } }), "2026-11").plans("nominal");
  assert.deepEqual(retired.plans.map((p) => [p.key, p.stopInvesting, p.retires]), [["keep", null, "2026-10"]]);
  assert.deepEqual(retired.plans[0].phases.map((p) => [p.kind, p.from]), [["retired", 0]]);
  assert.ok(retired.plans[0].runsOut.mid < "2032-01", "2,000 a month from 100,000 runs out within 5 years");
  // No FI and no Coast FI before retirement: only Keep investing happens.
  const far = F.fiOutlook(outlookStore({ value: 1000 * EUR, payIn: 100 * EUR, goal: 2000000 * EUR, rate: 5, settings: { birthYear: 1990 } }), "2026-11").plans("nominal");
  assert.deepEqual(far.plans.map((p) => [p.key, p.retires]), [["fi", null], ["coast", null], ["keep", "2057-01"]]);
  assert.deepEqual([far.plans[0].phases, far.plans[1].phases], [[], []]);
  assert.equal(F.fiOutlook(outlookStore({ goal: 600000 * EUR, rate: 5 }), "2026-11").plans(), null);
});

test("fiOutlook plans: a safe plan only when stopping at FI runs out at the low growth", () => {
  // FI now, and it lasts at 3 % too: no safe plan.
  const rich = outlook({ value: 1000000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1990 } }).plans("nominal");
  assert.deepEqual(rich.plans.map((p) => [p.key, p.runsOut.low]), [["fi", null], ["coast", null], ["keep", null]]);
  // FI at 66, and at 3 % no age before 67 lasts, nor does working to 67.
  const late = outlook({ value: 50000 * EUR, payIn: 500 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1990 } }).plans("nominal");
  const plans = Object.fromEntries(late.plans.map((p) => [p.key, p]));
  assert.ok(plans.fi.retires !== null && plans.fi.runsOut.low !== null, "FI happens and runs out at 3 %");
  assert.deepEqual([plans.safe.stopInvesting, plans.safe.retires, plans.safe.phases], [null, null, []]);
  assert.notEqual(plans.keep.runsOut.low, null);
});

test("fiOutlook plans: FI in the last month before retirement doesn't happen before it", () => {
  // Retirement in January 2027; 596,000 reaches 600,000 at the end of
  // December 2026, not November.
  const o = outlook({ value: 596000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1960 } });
  assert.equal(o.forecast().plans.fi.fiMonth, "2026-12");
  const plans = o.plans("nominal").plans;
  assert.deepEqual(plans.map((p) => [p.key, p.retires]), [["fi", null], ["coast", "2027-01"], ["keep", "2027-01"]]);
});

test("forecast: past Coast FI and FI at the start", () => {
  const r = monthly(5);
  const f = F.forecast(plan({ value: 700000 * EUR }));
  for (const p of F.PLANS) {
    assert.equal(f.plans[p].coastMonth, "2026-10");
    assert.equal(f.plans[p].fiMonth, "2026-10");
  }
  close(f.plans.fi.values[1], 700000 * EUR * (1 + r) - 2000 * EUR, "fi");
  close(f.plans.coast.values[1], 700000 * EUR * (1 + r), "coast");
  close(f.plans.keep.values[1], 700000 * EUR * (1 + r) + 1000 * EUR, "keep");
});

test("forecast: past the retirement age every plan lives off the portfolio", () => {
  const r = monthly(5);
  const f = F.forecast(plan({ birthYear: 1950 }));
  assert.equal(f.retirement, "2017-01");
  assert.equal(f.months.at(-1), "2070-12", "until 120");
  for (const p of F.PLANS) {
    const { values, coastMonth, fiMonth, atRetirement } = f.plans[p];
    assert.deepEqual([coastMonth, fiMonth, atRetirement], [null, null, null]);
    close(values[1], 50000 * EUR * (1 + r) - 2000 * EUR, p);
  }
  // Past age 120, just the last known month is kept.
  const past = F.forecast(plan({ birthYear: 1900 }));
  assert.deepEqual(past.months, ["2026-10"]);
  assert.deepEqual(past.plans.keep.values, [50000 * EUR]);
});

test("forecast: with inflation, expenses and the FI number rise and pay-ins stay", () => {
  const r = monthly(8);
  const f = F.forecast(plan({ growth: 8, inflation: 3 }));
  const rise = (months) => 1.03 ** (months / 12);
  close(f.goal[0], 600000 * EUR, "today");
  close(f.goal[12], 600000 * EUR * 1.03, "a year on");
  assert.equal(f.goal.length, f.months.length);
  // The FI number at the end of December 2056, 362 months on.
  close(f.fiAtRetirement, 600000 * EUR * rise(362), "when retirement starts");

  const keep = f.plans.keep;
  close(keep.values[1], 50000 * EUR * (1 + r) + 1000 * EUR, "the same pay-in after a month");
  close(keep.values[13] - keep.values[12] * (1 + r), 1000 * EUR, "and after a year");
  const at = F.monthIndex("2057-01") - F.monthIndex("2026-10");
  close(keep.values[at], keep.atRetirement * (1 + r) - 2000 * EUR * rise(at), "expenses of that month");
  const i = F.monthIndex(keep.fiMonth) - F.monthIndex("2026-10");
  assert.ok(keep.values[i] >= f.goal[i] && keep.values[i - 1] < f.goal[i - 1], "FI is the FI number of that month");

  // Coast FI: enough to reach the FI number when retirement starts.
  const coast = f.plans.coast;
  assert.ok(coast.atRetirement >= f.fiAtRetirement && coast.atRetirement < f.fiAtRetirement * 1.01);
  const j = F.monthIndex(coast.coastMonth) - F.monthIndex("2026-10");
  assert.ok(coast.values[j] * (1 + r) ** (362 - j) >= f.fiAtRetirement, "grows to the FI number of then");
  assert.ok(coast.values[j - 1] * (1 + r) ** (363 - j) < f.fiAtRetirement, "not a month earlier");

  // Retire at FI takes out the expenses of each month.
  const fi = f.plans.fi;
  const k = F.monthIndex(fi.fiMonth) - F.monthIndex("2026-10");
  close(fi.values[k + 1], fi.values[k] * (1 + r) - 2000 * EUR * rise(k + 1), "after FI");

  assert.equal(F.forecast(plan({ birthYear: 1950, inflation: 3 })).fiAtRetirement, null, "retired already");
});

test("forecast: with nothing paid in, inflation moves no milestone", () => {
  // 8 % before 3 % inflation is about 4.85 % after: the same months as
  // growing at that against today's expenses, with every value that many
  // times more in the money of its month.
  const real = (1.08 / 1.03 - 1) * 100;
  const shared = { value: 300000 * EUR, contribution: 0, birthYear: 1980 };
  const nominal = F.forecast(plan({ ...shared, growth: 8, inflation: 3 }));
  const today = F.forecast(plan({ ...shared, growth: real }));
  for (const p of F.PLANS) {
    const a = nominal.plans[p];
    const b = today.plans[p];
    assert.deepEqual([a.coastMonth, a.fiMonth, a.runsOut], [b.coastMonth, b.fiMonth, b.runsOut], p);
    close(a.values[120], b.values[120] * 1.03 ** 10, `${p} after ten years`);
  }
  assert.ok(nominal.plans.fi.fiMonth !== null && nominal.plans.coast.coastMonth !== null);
});

const payInSteps = [3000, 2750, 2500, 2250, 2000, 1750, 1500, 1250, 1000, 750, 500, 250, 0].map((units) => units * EUR);

test("fiOutlook payIns: when you could stop with more or less paid in, against the plan", () => {
  const parts = { value: 50000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1990 } };
  const o = outlook(parts);
  const result = o.payIns();
  assert.equal(result.average, 1000 * EUR);
  assert.equal(result.months, 12);
  // 0 to 3,000 in steps of 250; an average that is one of them is that row.
  // The plan pays in the average every month: that row is the plan's too,
  // and it stops when the Stop working plan does.
  const flags = (r) => [r.amount, r.average, r.plan];
  assert.deepEqual(result.rows.map(flags), payInSteps.map((amount) => [amount, amount === parts.payIn, amount === parts.payIn]));
  assert.equal(result.plan, null);
  const fi = o.plans("nominal").plans.find((p) => p.key === "fi");
  const planIndex = result.rows.findIndex((r) => r.plan);
  assert.equal(result.rows[planIndex].retires, fi.retires);
  // Each row stops the month after FI of paying in its amount from Settings.
  for (const row of result.rows) {
    const own = outlook({ ...parts, settings: { ...parts.settings, futurePayIn: row.amount } }).milestones().fi.month;
    assert.equal(row.retires, own && F.addMonths(own, 1), `paying in ${row.amount}`);
  }
  // More is sooner; nothing doesn't get there before 67.
  const stops = result.rows.map((r) => r.retires);
  const c = stops[planIndex];
  assert.ok(stops.slice(0, planIndex + 1).every((month, i) => i === 0 || stops[i - 1] < month), "sooner with more");
  assert.equal(stops.at(-1), null);

  // Any other average is a row of its own among them.
  const odd = outlook({ ...parts, payIn: 1234 * EUR }).payIns();
  assert.equal(odd.average, 1234 * EUR);
  const withExtra = (extra) => [...payInSteps, extra].sort((a, b) => b - a);
  assert.deepEqual(odd.rows.map((r) => [r.amount, r.average]), withExtra(1234 * EUR).map((amount) => [amount, amount === 1234 * EUR]));
  assert.deepEqual(odd.rows.filter((r) => r.plan).map((r) => r.amount), [1234 * EUR], "the plan pays in the average");
  const i = odd.rows.findIndex((r) => r.average);
  assert.ok(odd.rows[i - 1].retires < odd.rows[i].retires && odd.rows[i].retires < odd.rows[i + 1].retires, "between 1,250 and 1,000");

  // A planned change is a row of its own, as the Stop working plan counts
  // it, and no other row is the plan's; the rows stay the same amount
  // every month.
  const changes = [{ id: "c", from: { month: "2030-01" }, amount: 3000 * EUR }];
  const planned = outlook({ ...parts, changes });
  const withPlan = planned.payIns();
  assert.deepEqual(withPlan.rows.map((r) => r.retires), result.rows.map((r) => r.retires));
  assert.ok(withPlan.rows.every((r) => !r.plan));
  assert.equal(withPlan.plan.retires, planned.plans("nominal").plans.find((p) => p.key === "fi").retires);
  assert.ok(withPlan.plan.retires < c, "sooner than the average");
  // An amount of your own, the same every month, is a row of its own among
  // them, unless it is one of them: the average's, or a step's.
  const own = (cents) => outlook({ ...parts, settings: { ...parts.settings, futurePayIn: cents } });
  const custom = own(1200 * EUR);
  const twelve = custom.payIns();
  assert.equal(twelve.plan, null);
  assert.deepEqual(twelve.rows.map(flags), withExtra(1200 * EUR).map((amount) => [amount, amount === parts.payIn, amount === 1200 * EUR]));
  assert.equal(twelve.rows.find((r) => r.plan).retires, custom.plans("nominal").plans.find((p) => p.key === "fi").retires, "the plan's row stops when Stop working does");
  assert.deepEqual(own(1000 * EUR).payIns().rows.filter((r) => r.plan).map(flags), [[1000 * EUR, true, true]]);
  const step = own(2250 * EUR).payIns();
  assert.equal(step.plan, null);
  assert.deepEqual(step.rows.filter((r) => r.plan).map(flags), [[2250 * EUR, false, true]]);
  assert.equal(step.rows.length, payInSteps.length);
  // So is a change to the same amount, or one from retirement on: nothing
  // changes before it.
  const same = [{ id: "a", from: { month: "2030-01" }, amount: null }, { id: "r", from: { age: 67 }, amount: 3000 * EUR }];
  const unchanged = outlook({ ...parts, changes: same }).payIns();
  assert.equal(unchanged.plan, null);
  assert.deepEqual(unchanged.rows.filter((r) => r.plan).map(flags), [[1000 * EUR, true, true]]);
  // From December before retirement, no month is left to pay in: the
  // average's row is the plan's.
  const month = (s, m) => F.saveMonth(s, m, [{ account: "a", value: 50000 * EUR, payIn: 1000 * EUR }]);
  const december = month(month(outlookStore({ ...parts, settings: { ...parts.settings, birthYear: 1960 }, changes: [same[1]] }), "2026-11"), "2026-12");
  const last = F.fiOutlook(december, "2027-01").payIns();
  assert.equal(last.plan, null);
  assert.deepEqual(last.rows.filter((r) => r.plan).map(flags), [[1000 * EUR, true, true]]);
});

test("fiOutlook payIns: nothing paid in, and nothing to compare", () => {
  // A withdrawal is an average of 0: the 0 row, which the plan pays in too.
  const none = outlook({ value: 50000 * EUR, payIn: -200 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1990 } }).payIns();
  assert.equal(none.average, 0);
  assert.deepEqual(none.rows.map((r) => [r.amount, r.average, r.plan]), payInSteps.map((amount) => [amount, amount === 0, amount === 0]));
  assert.equal(none.plan, null);
  // Without a year of birth, once retired, and at FI already.
  assert.equal(outlook({ value: 50000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 5 }).payIns(), null);
  assert.equal(outlook({ value: 50000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1950 } }).payIns(), null);
  assert.equal(outlook({ value: 700000 * EUR, payIn: 1000 * EUR, goal: 600000 * EUR, rate: 5, settings: { birthYear: 1990 } }).payIns(), null);
});

test("Flatshare is built in from version 28 and keeps existing payments and schedules", () => {
  const old = store({ version: 27 });
  old.categories.income = old.categories.income.filter((name) => name !== "Flatshare");
  const item = { id: "room", name: "Flatshare", category: "Side income", amount: 550 * EUR, everyMonths: 1,
    from: null, until: null, active: true, pension: null, depot: null, changes: [{ from: { age: 48 }, amount: 600 * EUR }] };
  old.income = [item];
  const upgraded = F.parseStore(old).store;
  assert.ok(upgraded.categories.income.includes("Flatshare"));
  assert.equal(upgraded.income[0].category, "Side income", "a name is not a category");
  assert.equal(F.livingAloneWhatIf(upgraded), null);
  assert.equal(F.saveCategory(upgraded, "income", "Flatshare", "Other").ok, false);
  assert.equal(F.deleteCategory(upgraded, "income", "Flatshare"), upgraded);
  assert.equal(F.isBuiltIn("expenses", "Flatshare"), false);
  old.categories.income.push("flatSHARE");
  old.income = [item, { ...item, id: "two", active: false }].map((i) => ({ ...i, category: "flatSHARE" }));
  const migrated = F.parseStore(old).store;
  assert.deepEqual(migrated.categories.income, upgraded.categories.income);
  assert.deepEqual(migrated.income, old.income.map((i) => ({ ...i, category: "Flatshare" })));
  assert.equal(old.income[0].category, "flatSHARE");
  assert.deepEqual(F.parseStore(migrated), { ok: true, store: migrated });
  assert.match(F.parseStore({ ...old, version: 28 }).error, /missing "Flatshare"/);
});

function flatsharePlan() {
  const s = outlookStore({ value: 180000 * EUR, payIn: 2000 * EUR, goal: 300000 * EUR, settings: { birthYear: 1990 } });
  s.income = [{ id: "room", name: "Room", category: F.FLATSHARE, amount: 550 * EUR, everyMonths: 1,
    from: null, until: { at: "retirement" }, active: true, changes: [], pension: null, depot: null }];
  return s;
}

test("living alone uses the pay-in plan, compares the same month and leaves the plan alone", () => {
  const s = flatsharePlan();
  const original = structuredClone(s);
  const now = "2026-11";
  const r = F.livingAloneWhatIf(s, { savings: 70 * EUR }, now);
  assert.deepEqual([r.rent, r.monthly, r.payIn, r.alone], [550, 480, 2000, 1520].map((n) => n * EUR));
  assert.equal(r.month, "2031-10", "60 months of the average pay-in until FI");
  assert.deepEqual(r.rows.map((row) => row.months), [0, 12, 36, null]);
  for (const [i, wait] of [0, 12, 36, 60].entries()) {
    const n = wait + Math.ceil((120000 - wait * 2000) / 1520);
    assert.equal(r.rows[i].retires, F.addMonths(now, n));
    assert.equal(r.rows[i].portfolio, (300000 - (60 - wait) * 480) * EUR);
  }
  assert.equal(r.rows[1].invested, 5760 * EUR);
  const low = F.livingAloneWhatIf(s, { low: true }, now);
  assert.ok(low.rows[0].retires > r.rows[0].retires);
  assert.deepEqual(s, original);
  s.settings.birthYear = null;
  assert.deepEqual(F.livingAloneWhatIf(s, {}, now).rows, [], "monthly cost without an age");
});

test("living alone and pay-in scenarios start together when this month's balance is recorded", () => {
  const s = flatsharePlan();
  const now = "2026-10"; // Already recorded. November's plan replaces the previous average.
  s.payInChanges = [{ id: "cut", from: { month: "2026-11" }, amount: 1500 * EUR }];
  s.income[0].changes = [{ from: { month: "2026-11" }, amount: 600 * EUR }];
  const payments = F.fiOutlook(s, now).payIns();
  const r = F.livingAloneWhatIf(s, { savings: 100 * EUR }, now);
  assert.equal(payments.average, 2000 * EUR);
  assert.equal(r.payIn, payments.rows.find((row) => row.plan).amount);
  assert.equal(r.rent, 600 * EUR);
  assert.equal(r.alone, 1000 * EUR);
  assert.equal(r.rows[0].retires, payments.rows.find((row) => row.amount === r.alone).retires);
  assert.equal(r.rows[3].retires, payments.rows.find((row) => row.plan).retires);
  for (const row of r.rows.slice(1, 3)) {
    assert.equal(row.invested, row.months * 500 * EUR);
    assert.equal(row.portfolio - r.rows[0].portfolio, row.invested);
  }
  s.income[0].until = { month: now };
  assert.equal(F.livingAloneWhatIf(s, {}, now), null, "no lost rent after the last recorded balance");
});

test("living alone matches the same starting pay-in when contributions rise with inflation", () => {
  const s = flatsharePlan();
  const now = "2026-10";
  s.settings.inflation = 3;
  s.settings.expectedReturn = 6;
  s.settings.futurePayIn = 1500 * EUR;
  for (const rises of [false, true]) {
    s.settings.payInsRiseWithInflation = rises;
    const r = F.livingAloneWhatIf(s, { savings: 50 * EUR }, now);
    const sameAmount = F.fiOutlook(s, now).payIns().rows.find((row) => row.amount === r.alone);
    assert.ok(r.rows[0].retires && sameAmount.retires);
    if (rises) assert.equal(r.rows[0].retires, sameAmount.retires);
    else assert.ok(r.rows[0].retires > sameAmount.retires, "the rent gap rises but the planned pay-in stays fixed");
  }
});

test("living alone follows net rent changes, pauses, fixed ends and planned pay-ins from now", () => {
  const s = flatsharePlan();
  const room = s.income[0];
  room.everyMonths = 3;
  room.changes = [{ from: { month: "2026-11" }, amount: 1500 * EUR }, { from: { month: "2027-03" }, amount: 0 },
    { from: { month: "2027-05" }, amount: 1800 * EUR }];
  room.until = { month: "2027-06" };
  s.income.push({ ...room, id: "inactive", active: false }, { ...room, id: "other", category: "Side income" },
    { ...room, id: "two", changes: [], amount: 300 * EUR, until: { month: "2027-02" } });
  s.settings.futurePayIn = 1200 * EUR;
  s.payInChanges = [{ id: "change", from: { month: "2027-01" }, amount: 1500 * EUR }];
  // Last balance in October. November and December keep the saved plan.
  const r = F.livingAloneWhatIf(s, { savings: 80 * EUR }, "2027-01");
  assert.equal(r.rent, 600 * EUR);
  assert.equal(r.payIn, 1500 * EUR);
  assert.equal(r.alone, 980 * EUR);
  assert.equal(r.rows[1].invested, 4 * 520 * EUR, "bills only once and only during the four months with payments");
  assert.equal(r.rows[3].portfolio - r.rows[0].portfolio, r.rows[1].invested);
  assert.equal(r.rows[1].portfolio, r.rows[3].portfolio);
  assert.equal(r.rows[3].retires, F.fiOutlook(s, "2027-01").stopsWorking().retires);
  assert.equal(F.livingAloneWhatIf(s, {}, "2027-03"), null);
});

test("a continuing flatshare reduces retirement need only while sharing, and a shortfall has no FI date", () => {
  const s = flatsharePlan();
  const now = "2026-11";
  s.settings.bufferPercent = 10;
  s.settings.futurePayIn = 1400 * EUR;
  const r = F.livingAloneWhatIf(s, { extend: true, savings: 70 * EUR }, now);
  assert.equal(r.rows[3].retires, now, "the current portfolio already covers 1,100 less 550");
  assert.equal(r.rows[0].retires, F.addMonths(now, Math.ceil((930 * 1.1 * 300 - 180000) / 920)));
  s.income[0].until = null;
  assert.deepEqual(F.livingAloneWhatIf(s, { savings: 70 * EUR }, now), r);
  s.income[0].until = { at: "retirement" };
  s.settings.inflation = 3;
  s.payInChanges = [{ id: "cut", from: { month: "2027-02" }, amount: 400 * EUR }];
  const gap = F.livingAloneWhatIf(s, {}, now);
  assert.equal(gap.rows[0].short.month, "2027-02");
  close(gap.rows[0].short.amount, 550 * EUR - F.deflated(400 * EUR, 3, 4), "shortfall in today's money");
  assert.equal(gap.rows[0].retires, null);
  assert.equal(gap.rows[0].portfolio, null);
  assert.equal(gap.rows[1].short.month, "2027-11");
});

test("a loan, month by month: what it pays, for how long, and the interest", () => {
  const loan = 280000 * EUR;
  // 3,8 % for 10 years with 2 % repayment at first: 1.353,33 a month. Then
  // 5,5 % on what is left, with the same 2 %: worked out again.
  const percent = F.loanSchedule({ loan, interest: 3.8, fixedYears: 10, interestAfter: 5.5, repayment: { percent: 2 } });
  assert.deepEqual(percent.payments, [{ from: 0, amount: 135333 }, { from: 120, amount: 132502 }]);
  assert.equal(percent.months, 410, "Jan. 2028 to Feb. 2062");
  assert.equal(percent.last, 5953);
  assert.ok(Math.abs(percent.interest - 265389.91 * EUR) < EUR, `interest ${percent.interest}`);
  // The same amount a month to the end: only how long it takes changes.
  const amount = F.loanSchedule({ loan, interest: 3.8, fixedYears: 10, interestAfter: 5.5, repayment: { amount: 135333 } });
  assert.deepEqual(amount.payments, [{ from: 0, amount: 135333 }]);
  assert.equal(amount.months, 397);
  assert.deepEqual(F.loanSchedule({ loan: 12000 * EUR, interest: 0, fixedYears: 10, interestAfter: 0, repayment: { amount: 1000 * EUR } }),
    { payments: [{ from: 0, amount: 1000 * EUR }], months: 12, last: 1000 * EUR, interest: 0 });
  // A payment that doesn't cover the interest, at first or after the fixed
  // years, never pays it off.
  const never = { payments: [{ from: 0, amount: 800 * EUR }], months: null, last: null, interest: null };
  assert.deepEqual(F.loanSchedule({ loan, interest: 3.8, fixedYears: 10, interestAfter: 3.8, repayment: { amount: 800 * EUR } }), never);
  assert.equal(F.loanSchedule({ loan, interest: 3.8, fixedYears: 10, interestAfter: 9, repayment: { amount: 135333 } }).months, null);
  assert.deepEqual(F.loanSchedule({ loan: 0, interest: 3.8, fixedYears: 10, interestAfter: 3.8, repayment: { percent: 2 } }), { payments: [], months: 0, last: 0, interest: 0 });
  // Below the interest in the fixed years, the loan grows until then; a
  // lower interest after them can still pay it off.
  assert.equal(F.loanSchedule({ loan: 100000 * EUR, interest: 6, fixedYears: 1, interestAfter: 0, repayment: { amount: 500 * EUR } }).months, 212);
  // A last month with nothing left to pay is no month.
  assert.equal(F.loanSchedule({ loan: 20113740, interest: 4, fixedYears: 40, interestAfter: 4, repayment: { amount: 1500 * EUR } }).months, 178);
  const small = F.loanSchedule({ loan: 100, interest: 3.8, fixedYears: 1, interestAfter: 3.8, repayment: { amount: 100 } });
  assert.equal(small.interest, small.last - 100, "interest is the total actually paid minus principal");
});

// The flat of the what-if below, and a plan to buy it with: born 1990,
// 1.400 a month paid in, 30.000 in cash and 18.000 in the emergency fund,
// 900 cold rent and 250 Nebenkosten.
const FLAT = { month: "2028-01", price: 350000 * EUR, costsPercent: 11, ownMoney: 108500 * EUR, interest: 3.8, fixedYears: 10, interestAfter: 5.5,
  repayment: { percent: 2 }, running: 450 * EUR, subletting: 0, stops: ["rent", "nk"], incomeStops: [] };
function renting() {
  const s = F.emptyStore();
  s.settings.birthYear = 1990;
  s.settings.lifeExpectancy = 120;
  s.accounts = [{ id: "b", name: "Broker", kind: "invested" }, { id: "c", name: "Flat savings", kind: "cash" }, { id: "e", name: "Tagesgeld", kind: "emergency" }];
  let value = 70000 * EUR;
  for (let i = 0; i < 25; i++) {
    value = Math.round(value * 1.005 + 1400 * EUR);
    s.records.push({ month: F.addMonths("2024-10", i), account: "b", value, payIn: 1400 * EUR, oneOff: 0 });
  }
  s.records.push({ month: "2026-10", account: "c", value: 30000 * EUR, payIn: 0, oneOff: 0 }, { month: "2026-10", account: "e", value: 18000 * EUR, payIn: 0, oneOff: 0 });
  const expense = (id, name, amount, more = {}) => ({ id, name, category: "", amount: amount * EUR, everyMonths: 1, from: null, until: null, active: true, essential: true, ...more });
  s.expenses = [expense("rent", "Rent, cold", 900), expense("nk", "Nebenkosten", 250), expense("live", "Everything else", 1190),
    expense("hi", "Health insurance", 280, { from: { at: "retirement" }, until: { age: 66 } })];
  s.income = [{ id: "sal", name: "Salary", category: "", amount: 4200 * EUR, everyMonths: 1, from: null, until: { at: "retirement" }, pension: null, depot: null, changes: [], active: true },
    { id: "pen", name: "State pension", category: F.STATE_PENSION, amount: 1500 * EUR, everyMonths: 1, from: { age: 67 }, until: null, pension: null, depot: null, changes: [], active: true }];
  return s;
}

test("a flat is checked when read, kept apart from the plan, and deleted", () => {
  const s = renting();
  const saved = F.saveFlat(s, FLAT);
  assert.equal(saved.ok, true, saved.error);
  assert.deepEqual(saved.store.flat, FLAT);
  assert.equal(F.saveFlat(s, { ...FLAT, interestAfter: null }).ok, true, "empty: the same interest");
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(saved.store))), { ok: true, store: saved.store });
  assert.deepEqual(F.metrics(saved.store, "2026-11").fiNumber, F.metrics(s, "2026-11").fiNumber, "the plan doesn't count it");
  for (const [flat, error] of [
    [{ ...FLAT, month: "2028-13" }, /flat has an invalid month/],
    [{ ...FLAT, price: 0 }, /price must be/],
    [{ ...FLAT, costsPercent: 31 }, /costsPercent must be from 0 to 30/],
    [{ ...FLAT, fixedYears: 0 }, /fixedYears must be whole years from 1 to 40/],
    [{ ...FLAT, repayment: { percent: 0 } }, /repayment must be/],
    [{ ...FLAT, repayment: { percent: 2, amount: 100 } }, /repayment must be/],
    [{ ...FLAT, stops: ["gone"] }, /stops names an unknown expense/],
    [{ ...FLAT, stops: ["rent", "rent"] }, /stops must be a list/],
    [{ ...FLAT, extra: 1 }, /flat has unknown field "extra"/],
    [{ ...FLAT, ownMoney: 388501 * EUR }, /ownMoney must be at most the price and the costs/],
    [{ ...FLAT, interestAfter: 21 }, /interestAfter must be null or from 0 to 20/],
    [{ ...FLAT, incomeStops: ["gone"] }, /incomeStops names an unknown income/],
    [{ ...FLAT, incomeStops: ["sal", "sal"] }, /incomeStops must be a list/],
    [(({ incomeStops, ...rest }) => rest)(FLAT), /flat is missing "incomeStops"/],
  ]) {
    assert.match(F.parseStore({ ...saved.store, flat }).error, error);
    assert.equal(F.saveFlat(s, flat).ok, false);
  }
  // An expense or income the flat ends that is deleted is no longer ended.
  assert.deepEqual(F.deleteItem(saved.store, "expenses", "rent").flat.stops, ["nk"]);
  const room = F.saveFlat(s, { ...FLAT, incomeStops: ["sal"] }).store;
  assert.deepEqual(F.deleteItem(room, "income", "sal").flat.incomeStops, []);
  assert.deepEqual(F.deleteItem(room, "income", "pen").flat.incomeStops, ["sal"]);
  assert.equal(F.deleteFlat(saved.store).flat, null);
});

test("a version 16 file is upgraded: no flat to buy", () => {
  const v16 = { ...EMPTY_V16, version: 16 };
  const result = F.parseStore(v16);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, withV20({ ...v16, version: F.VERSION, flat: null }));
  assert.match(F.parseStore({ ...v16, flat: null }).error, /unknown field "flat"/);
});

test("a version 17 file is upgraded: its flat ends no income", () => {
  const s = renting();
  // As version 19 had it, and before that the state pension's inputs.
  const old = {
    ...withoutSchedules(s),
    settings: (({ lifeExpectancy, ...rest }) => rest)(s.settings),
    categories: { expenses: s.categories.expenses, income: s.categories.income.filter((name) => name !== F.DEPOT) },
  };
  const income = s.income.map(({ pension, depot, changes, active, ...item }) => item);
  const v17 = { ...old, version: 17, income, flat: (({ incomeStops, ...rest }) => rest)(FLAT) };
  const result = F.parseStore(v17);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.store, { ...s, version: F.VERSION, flat: FLAT });
  assert.deepEqual(F.parseStore({ ...old, version: 17, income, flat: null }).store, { ...s, version: F.VERSION, flat: null });
  assert.match(F.parseStore({ ...v17, flat: FLAT }).error, /unknown field "flat.incomeStops"/);
});

test("buying a flat cancels the room's income including changes before and after the move", () => {
  const s = renting();
  const before = F.flatWhatIf(s, FLAT, "2026-11");
  const room = { id: "room", name: "Room", amount: 300 * EUR, everyMonths: 1, from: null, until: null,
    changes: [{ from: { month: "2027-08" }, amount: 400 * EUR }, { from: { age: 50 }, amount: 500 * EUR }] };
  const shared = { ...s, income: [...s.income, room] };
  const r = F.flatWhatIf(shared, { ...FLAT, incomeStops: ["room"] }, "2026-11");
  const buy = F.monthIndex(FLAT.month);
  close(before.housing.before - r.housing.before, F.inflated(400 * EUR, s.settings.inflation, buy - F.monthIndex("2026-10")), "room at move");
  for (const month of [buy, F.monthIndex("2040-01"), F.monthIndex("2060-01")]) {
    assert.equal(F.budget(r.store, month).income.monthly, F.budget(before.store, month).income.monthly);
  }
});

test("buying a flat, as a what-if: the loan, the own money, the pay-ins, and when you could stop", () => {
  const s = renting();
  const r = F.flatWhatIf(s, FLAT, "2026-11");
  // Today's money is that of Oct. 2026, the latest month: Jan. 2028 is 15
  // months on.
  const at = (month) => F.monthIndex(month) - F.monthIndex("2026-10");
  const then = (amount, month) => F.inflated(amount, 3, at(month));
  assert.equal(r.costs, 38500 * EUR);
  assert.equal(r.loan, 280000 * EUR);
  assert.deepEqual(r.schedule.payments, [{ month: "2028-01", amount: 135333 }, { month: "2038-01", amount: 132502 }]);
  assert.equal(r.schedule.paidOff, "2062-02");
  // The cash first, the rest from the portfolio; the emergency fund stays.
  assert.deepEqual(r.cash, { accounts: true, fromCash: 30000 * EUR, fromPortfolio: 78500 * EUR, portfolio: s.records[24].value });
  // In Jan. 2028: 1.150 rent stops, 1.353,33 + 450 instead (the rent and
  // the 450 risen by then), and the difference comes out of the pay-in.
  close(r.housing.before, then(1150 * EUR, "2028-01"), "housing before");
  close(r.housing.during, 135333 + then(450 * EUR, "2028-01"), "housing during");
  assert.equal(r.payIn.before, 1400 * EUR);
  close(r.payIn.during, 1400 * EUR - 135333 + then(700 * EUR, "2028-01"), "pay-in during");
  assert.deepEqual(r.renting, F.flatWhatIf(s, { ...FLAT, stops: [] }, "2026-11").renting, "renting is the plan as it is");
  assert.deepEqual(r.renting, { work: "2043-09", low: "2047-01" });
  assert.deepEqual(r.buying, { work: "2046-10", low: "2049-01" });
  // Paid off at 72, the pension pays almost all: the FI number falls.
  assert.equal(Math.round(r.fiNumber.renting / EUR), 322200);
  assert.equal(Math.round(r.fiNumber.buying / EUR), 91200);

  // Month by month, the pay-in follows the housing cost in the money of
  // then: the rent saved rises, the payment doesn't, and it ends.
  assert.equal(r.outlook.payInAt(F.monthIndex("2027-12")), 1400 * EUR);
  close(r.outlook.payInAt(F.monthIndex("2038-01")), 1400 * EUR - 132502 + then(700 * EUR, "2038-01"), "after the fixed years");
  close(r.outlook.payInAt(F.monthIndex("2062-02")), 1400 * EUR - 5953 + then(700 * EUR, "2062-02"), "the last payment, what is left");
  close(r.outlook.payInAt(F.monthIndex("2062-03")), 1400 * EUR + then(700 * EUR, "2062-03"), "paid off");

  // The plan with the flat: the rent and Nebenkosten are taken back out
  // from the month bought, within their own months.
  const b = r.store;
  assert.deepEqual(b.expenses.slice(0, 4), s.expenses, "the plan's own expenses stay");
  assert.deepEqual(b.expenses.filter((e) => e.id.startsWith("flat-stops-")).map((e) => [e.amount, e.from, e.until]), [[-900 * EUR, { month: "2028-01" }, null], [-250 * EUR, { month: "2028-01" }, null]]);
  assert.equal(F.budget(b, F.monthIndex("2028-01")).expenses.monthly, 1190 * EUR + 450 * EUR + b.expenses.find((e) => e.id === "flat-loan-" + F.monthIndex("2028-01")).amount);
  assert.deepEqual(b.expenses.find((e) => e.id === "flat-running"), { id: "flat-running", name: "Hausgeld and Grundsteuer", category: "", amount: 450 * EUR, everyMonths: 1, from: { month: "2028-01" }, until: null, active: true, essential: true });
  const loan = b.expenses.filter((e) => e.name === "Loan");
  assert.deepEqual([loan[0].from, loan[0].until, loan.at(-1).from, loan.at(-1).until], [{ month: "2028-01" }, { month: "2028-12" }, { month: "2062-02" }, { month: "2062-02" }]);
  // Each year at its middle month's value in today's money.
  close(loan[0].amount, F.deflated(135333, 3, 20.5), "the first year");
  close(loan.at(-1).amount, F.deflated(5953, 3, at("2062-02")), "the last month");
  assert.deepEqual(b.events, [{ id: "flat-own-money", name: "Own money for the flat", month: "2028-01", amount: -F.deflated(78500 * EUR, 3, 15) }]);
  assert.deepEqual(s.expenses, renting().expenses, "the store is left alone");

  // Also bought in a month that has values already.
  const entered = F.flatWhatIf(s, { ...FLAT, month: "2026-10" }, "2026-09");
  assert.equal(entered.payIn.during, entered.payIn.before - 135333 + 700 * EUR);

  // A planned pay-in change after buying is cut by the same.
  const raise = F.flatWhatIf({ ...s, payInChanges: [{ id: "p", from: { month: "2035-01" }, amount: 2000 * EUR }] }, FLAT, "2026-11");
  close(raise.outlook.payInAt(F.monthIndex("2035-01")), 2000 * EUR - 135333 + then(700 * EUR, "2035-01"), "a raise");

  // A rent that ends before the flat is bought saves nothing.
  const moved = F.flatWhatIf({ ...s, expenses: s.expenses.map((e) => (e.id === "rent" ? { ...e, until: { month: "2027-06" } } : e)) }, FLAT, "2026-11");
  close(moved.housing.before, then(250 * EUR, "2028-01"), "only the Nebenkosten");
  assert.equal(moved.payIn.during, 0, "more than the pay-in");
  assert.equal(F.budget(moved.store, F.monthIndex("2028-01")).expenses.monthly, 1190 * EUR + 450 * EUR + loan[0].amount, "the rent isn't taken out twice");

  // One that starts later, at an age, stops only from then; one that
  // starts at retirement isn't stopped at all.
  const later = { ...s, expenses: [...s.expenses, { id: "care", name: "Care", category: "", amount: 500 * EUR, everyMonths: 1, from: { age: 60 }, until: null, active: true, essential: true }] };
  const care = F.flatWhatIf(later, { ...FLAT, stops: ["rent", "nk", "care", "hi"] }, "2026-11");
  assert.deepEqual(care.store.expenses.filter((e) => e.id.startsWith("flat-stops-")).map((e) => [e.id, e.from]),
    [["flat-stops-rent", { month: "2028-01" }], ["flat-stops-nk", { month: "2028-01" }], ["flat-stops-care", { age: 60 }]]);
  assert.equal(F.budget(care.store, F.monthIndex("2040-01")).expenses.monthly, F.budget(r.store, F.monthIndex("2040-01")).expenses.monthly, "nothing taken out before 60");
  close(care.outlook.payInAt(F.monthIndex("2040-01")), r.outlook.payInAt(F.monthIndex("2040-01")), "no credit before 60");

  // Income that stops, such as a flatshare's rent: renting stays as it
  // is; buying loses it from the month bought, in the pay-in while working
  // and in what the portfolio pays later.
  const shared = { ...s, income: [...s.income, { id: "room", name: "Flatshare room", category: "", amount: 400 * EUR, everyMonths: 1, from: null, until: null }] };
  const flatshare = F.flatWhatIf(shared, { ...FLAT, incomeStops: ["room"] }, "2026-11");
  const kept = F.flatWhatIf(shared, FLAT, "2026-11");
  assert.deepEqual(flatshare.renting, kept.renting, "renting is the plan as it is");
  close(flatshare.housing.before, then(750 * EUR, "2028-01"), "the rent, less the room's");
  close(flatshare.payIn.during, 1400 * EUR - 135333 + then(300 * EUR, "2028-01"), "pay-in without the room");
  close(kept.payIn.during - flatshare.payIn.during, then(400 * EUR, "2028-01"), "the room's rent less paid in");
  assert.deepEqual(flatshare.store.income.filter((i) => i.id.startsWith("flat-stops-")).map((i) => [i.id, i.amount, i.from, i.until]), [["flat-stops-room", -400 * EUR, { month: "2028-01" }, null]]);
  assert.equal(F.budget(flatshare.store, F.monthIndex("2060-01")).income.monthly, F.budget(kept.store, F.monthIndex("2060-01")).income.monthly - 400 * EUR, "retired, without the room's rent");
  assert.ok(flatshare.buying.work > kept.buying.work, "stops working later without it");
  assert.ok(flatshare.fiNumber.buying > kept.fiNumber.buying, "and needs more then");

  // Subletting lowers the extra cost, and what the portfolio pays later.
  const sublet = F.flatWhatIf(s, { ...FLAT, subletting: 300 * EUR }, "2026-11");
  close(sublet.payIn.during, 1400 * EUR - 135333 + then(1000 * EUR, "2028-01"), "pay-in with subletting");
  assert.equal(sublet.buying.work, "2043-11");
  assert.deepEqual(sublet.store.income.at(-1), { id: "flat-subletting", name: "Subletting", category: "", amount: 300 * EUR, everyMonths: 1, from: { month: "2028-01" }, until: null });

  // The same interest after the fixed years when none is given.
  assert.deepEqual(F.flatWhatIf(s, { ...FLAT, interestAfter: null }, "2026-11").schedule.payments.map((p) => p.amount), [135333, 102468]);

  // Own money from cash alone touches no portfolio.
  const small = F.flatWhatIf(s, { ...FLAT, ownMoney: 20000 * EUR }, "2026-11");
  assert.deepEqual([small.cash.fromCash, small.cash.fromPortfolio, small.store.events], [20000 * EUR, 0, []]);

  // Never paid off: no plan to compare.
  const never = F.flatWhatIf(s, { ...FLAT, repayment: { amount: 800 * EUR } }, "2026-11");
  assert.deepEqual([never.schedule.paidOff, never.renting, never.buying, never.fiNumber, never.store, never.outlook], [null, null, null, null, null, null]);
  close(never.payIn.during, 1400 * EUR - 800 * EUR + then(700 * EUR, "2028-01"), "pay-in, never paid off");
  // Without a year of birth: the loan and the FI number, but no ages.
  const unborn = F.flatWhatIf({ ...s, settings: { ...s.settings, birthYear: null } }, FLAT, "2026-11");
  assert.deepEqual([unborn.loan, unborn.renting, unborn.buying], [280000 * EUR, null, null]);
  assert.ok(unborn.fiNumber.buying < unborn.fiNumber.renting);
});

// ---------------------------------------------------------------- what if

test("stopAfter: stop working at an age you pick, as the Forecast describes its plans", () => {
  const s = renting();
  const o = F.fiOutlook(s, "2026-11");
  for (const money of ["nominal", "today"]) {
    const plans = o.plans(money);
    const plan = (key) => plans.plans.find((p) => p.key === key);
    const picked = (last) => {
      const result = o.stopAfter(last, money);
      assert.deepEqual([result.months, result.retirement], [plans.months, plans.retirement], `the same months, ${money}`);
      return { ...result.plan, key: null };
    };
    // Stopping when Stop working and Even at … stop is those plans.
    assert.deepEqual(picked(plan("fi").stopInvesting), { ...plan("fi"), key: null }, `Stop working, ${money}`);
    assert.ok(plan("safe"), "Stop working runs out at the low growth");
    assert.deepEqual(picked(plan("safe").stopInvesting), { ...plan("safe"), key: null }, `Even at, ${money}`);
    // From the month before retirement on, it works until retirement.
    assert.deepEqual(picked("2056-12"), { ...plan("keep"), key: null }, `At the latest, ${money}`);
    assert.deepEqual(picked("2070-01"), picked("2056-12"), "after retirement");
  }
  // Now, or a month gone by: it stops paying in at once.
  const now = o.stopAfter(null).plan;
  assert.deepEqual([now.key, now.stopInvesting, now.retires, now.phases.map((p) => p.kind)], ["pick", null, "2026-11", ["retired"]]);
  assert.deepEqual(o.stopAfter("2026-10").plan, now);
  assert.deepEqual(o.stopAfter("2020-01").plan, now);
  // With values from months ago, those months are worked already: it
  // stops this month, never before.
  const stale = F.fiOutlook(s, "2027-03");
  const late = stale.stopAfter(null).plan;
  assert.deepEqual([late.stopInvesting, late.retires, late.phases.map((p) => p.kind)], ["2027-02", "2027-03", ["invest", "retired"]]);
  assert.deepEqual(stale.stopAfter("2026-12").plan, late);
  // Sooner runs out sooner.
  const at = (age) => o.stopAfter(F.monthFromIndex((1990 + age) * 12 - 1)).plan.runsOut.mid;
  assert.ok(at(40) !== null && at(40) < at(45), "40 runs out before 45");
  // Without a year of birth, and once retired: nothing to stop.
  assert.equal(F.fiOutlook({ ...s, settings: { ...s.settings, birthYear: null } }, "2026-11").stopAfter("2040-12"), null);
  assert.equal(F.fiOutlook({ ...s, settings: { ...s.settings, birthYear: 1950 } }, "2026-11").stopAfter("2040-12"), null);
  // Retirement in Jan. 2027, after the latest values: in December you can
  // still stop, from then on, and from January on not at all.
  const sixties = { ...s, settings: { ...s.settings, birthYear: 1960 } };
  assert.equal(F.fiOutlook(sixties, "2026-12").stopAfter(null).plan.retires, "2026-12");
  assert.equal(F.fiOutlook(sixties, "2027-01").stopAfter(null), null);
  assert.equal(F.fiOutlook(sixties, "2027-03").stopAfter(null), null);
});

test("shownUntil: a plan shown to an age, worked out to the life expectancy", () => {
  const s = renting();
  // Care from 90 on: a step while retired, after the months shown.
  s.expenses.push({ id: "care", name: "Care", category: "", amount: 500 * EUR, everyMonths: 1, from: { age: 90 }, until: null, active: true, essential: true });
  const o = F.fiOutlook(s, "2026-11");
  // Stopping at 50 runs out at 87 at the expected return, after 85.
  const result = o.stopAfter("2039-12");
  const { months, plan } = result;
  const n = months.indexOf("2075-12") + 1; // born 1990: 85 in 2075
  assert.ok(n > 0 && n < months.length);
  assert.ok(plan.runsOut.mid > "2075-12" && plan.runsOut.mid < "2080-01", `runs out at ${plan.runsOut.mid}`);
  assert.ok(plan.phases.at(-1).steps.some((step) => step.from >= n), "a step after 85");
  const shown = F.shownUntil(result, 1990, 85);
  assert.deepEqual(shown.months, months.slice(0, n));
  assert.equal(shown.months.at(-1), "2075-12");
  for (const g of F.GROWTHS) assert.deepEqual(shown.plan.values[g], plan.values[g].slice(0, n), g);
  // Whether the money lasts, and what would make it, stay as worked out to
  // the life expectancy, 120.
  assert.deepEqual([shown.plan.runsOut, shown.plan.lastsWith, shown.plan.stopInvesting, shown.plan.retires, shown.plan.key],
    [plan.runsOut, plan.lastsWith, plan.stopInvesting, plan.retires, plan.key]);
  // The phases and their steps end at 85 at the latest; none starts after.
  assert.equal(shown.plan.phases.at(-1).to, n);
  for (const phase of shown.plan.phases) {
    assert.ok(phase.from < n && phase.to <= n);
    for (const step of phase.steps) assert.ok(step.from < n && step.to <= n && step.from >= phase.from && step.to <= phase.to);
  }
  const kept = plan.phases.filter((p) => p.from < n);
  assert.deepEqual(shown.plan.phases.map((p) => [p.kind, p.from]), kept.map((p) => [p.kind, p.from]));
  assert.deepEqual(shown.plan.phases.slice(0, -1), kept.slice(0, -1), "the phases before the last stay as they are");
  // A later age than the forecast shows all of it.
  assert.deepEqual(F.shownUntil(result, 1990, 120), { months, plan });
  assert.deepEqual(F.shownUntil(result, 1990, 200), { months, plan });
  // So does an age that has come by the first month: 85 in 2026 or 86.
  const retired = F.fiOutlook({ ...s, settings: { ...s.settings, birthYear: 1941 } }, "2026-11").plans("nominal");
  const keep = { months: retired.months, plan: retired.plans[0] };
  assert.equal(retired.months[0], "2026-10");
  assert.deepEqual(F.shownUntil(keep, 1941, 85), keep, "85 this year");
  assert.deepEqual(F.shownUntil(keep, 1940, 85), keep, "86");
  assert.equal(F.shownUntil(keep, 1942, 85).months.at(-1), "2027-12", "84: to the end of next year");
});

test("stopsWorking: when Stop working stops, and whether its money lasts at the expected return", () => {
  const s = renting();
  const o = F.fiOutlook(s, "2026-11");
  const fi = o.plans("nominal").plans.find((p) => p.key === "fi");
  assert.deepEqual(o.stopsWorking(), { retires: fi.retires, runsOut: fi.runsOut.mid });
  assert.equal(o.stopsWorking().retires, "2043-09");
  // It runs out at the expected return when growth is low.
  const low = F.fiOutlook({ ...s, settings: { ...s.settings, expectedReturn: 4 } }, "2026-11");
  const slow = low.plans("nominal").plans.find((p) => p.key === "fi");
  assert.ok(slow.runsOut.mid !== null, "runs out at 4 %");
  assert.deepEqual(low.stopsWorking(), { retires: slow.retires, runsOut: slow.runsOut.mid });
  // Not before retirement: nothing runs out, as nothing stops.
  const late = F.fiOutlook({ ...s, records: s.records.map((r) => ({ ...r, value: Math.round(r.value / 10), payIn: 100 * EUR })) }, "2026-11");
  assert.deepEqual(late.stopsWorking(), { retires: null, runsOut: null });
  assert.equal(F.fiOutlook({ ...s, settings: { ...s.settings, birthYear: null } }, "2026-11").stopsWorking(), null);
  assert.equal(F.fiOutlook({ ...s, settings: { ...s.settings, birthYear: 1950 } }, "2026-11").stopsWorking(), null);
});

test("a one-off you haven't planned: when you could stop with it, against the plan", () => {
  const s = renting();
  const inheritance = { month: "2030-01", amount: 100000 * EUR };
  const r = F.oneOffWhatIf(s, inheritance, "2026-11");
  assert.deepEqual(r.plan, { work: "2043-09", low: "2047-01" }, "the plan as it is, as the flat has it");
  // The same as planning it.
  const planned = F.saveEvent(s, { id: null, name: "Inheritance", ...inheritance }).store;
  assert.deepEqual(r.oneOff, F.stopsIn(F.fiOutlook(planned, "2026-11")));
  assert.ok(r.oneOff.work < r.plan.work && r.oneOff.low < r.plan.low, "sooner");
  // Taken out, later.
  const car = F.oneOffWhatIf(s, { month: "2028-06", amount: -40000 * EUR }, "2026-11");
  assert.ok(car.oneOff.work > car.plan.work, "later");
  assert.deepEqual(s.events, [], "the plan is left alone");
  // Without a year of birth: no ages to compare.
  assert.deepEqual(F.oneOffWhatIf({ ...s, settings: { ...s.settings, birthYear: null } }, inheritance, "2026-11"), { plan: null, oneOff: null });
});

test("spend more or less: the FI number and what you pay in change together", () => {
  // Without inflation, what you spend less is the same amount every month.
  const s = { ...renting(), settings: { ...renting().settings, inflation: 0 } };
  const r = F.spendingWhatIf(s, "2026-11");
  // 900 + 250 + 1.190 and 10 % buffer; health insurance only from retirement.
  assert.equal(r.monthly, 2574 * EUR);
  assert.deepEqual(r.rows.map((row) => row.percent), [...F.SPENDING_STEPS]);
  const row = (percent) => r.rows.find((x) => x.percent === percent);
  close(row(-10).monthly, -257.4 * EUR, "10 % less a month");
  assert.equal(row(0).monthly, 0);
  assert.equal(row(0).retires, F.fiOutlook(s, "2026-11").stopsWorking().retires, "0 % is the plan");
  // Each is the plan with every expense a share more or less, and the
  // pay-in up or down by that.
  const scaled = (share, payIn) => ({ ...s, expenses: s.expenses.map((e) => ({ ...e, amount: e.amount * (1 + share) })), settings: { ...s.settings, futurePayIn: payIn } });
  assert.equal(row(-10).retires, F.fiOutlook(scaled(-0.1, 165740), "2026-11").stopsWorking().retires);
  assert.equal(row(30).retires, F.fiOutlook(scaled(0.3, 62780), "2026-11").stopsWorking().retires);
  // Less is sooner, more is later.
  const stops = r.rows.map((x) => x.retires ?? "9999-99");
  assert.ok(stops.every((month, i) => i === 0 || stops[i - 1] < month), `sooner with less: ${stops}`);

  // Spending more than is paid in pays in nothing, never less.
  const big = { ...s, expenses: s.expenses.map((e) => (e.id === "live" ? { ...e, amount: 5000 * EUR } : e)) };
  const more = F.spendingWhatIf({ ...big, records: big.records.map((rec) => ({ ...rec, value: rec.value * 4 })) }, "2026-11");
  const floor = { ...big, records: big.records.map((rec) => ({ ...rec, value: rec.value * 4 })), expenses: big.expenses.map((e) => ({ ...e, amount: e.amount * 1.3 })), settings: { ...s.settings, futurePayIn: 0 } };
  assert.equal(more.rows.at(-1).retires, F.fiOutlook(floor, "2026-11").stopsWorking().retires);

  // With inflation, what you spend less rises with it, as the expenses do:
  // sooner than paying in the same more every month.
  const inflating = renting();
  const level = { ...inflating, expenses: inflating.expenses.map((e) => ({ ...e, amount: e.amount * 0.9 })), settings: { ...inflating.settings, futurePayIn: 165740 } };
  assert.deepEqual([F.spendingWhatIf(inflating, "2026-11").rows[2].retires, F.fiOutlook(level, "2026-11").stopsWorking().retires], ["2041-03", "2041-05"]);

  // At FI already, spending more can still put it off.
  const rich = renting();
  const fi = F.spendingWhatIf({ ...rich, records: rich.records.map((rec) => (rec.account === "b" ? { ...rec, value: rec.value * 8 } : rec)) }, "2026-11");
  assert.deepEqual(fi.rows.map((x) => x.retires), ["2026-11", "2026-11", "2026-11", "2026-11", "2027-03", "2028-10", "2030-05"]);
  // Expenses that only start later change nothing a month now, but when
  // you could stop.
  const later = F.spendingWhatIf({ ...rich, expenses: rich.expenses.map((e) => (e.from === null ? { ...e, from: { month: "2028-01" } } : e)) }, "2026-11");
  assert.equal(later.monthly, 0);
  assert.ok(later.rows[0].retires < later.rows[3].retires && later.rows[3].retires < later.rows[6].retires, "less is sooner");

  // Nothing to compare without a year of birth, or once retired.
  assert.equal(F.spendingWhatIf({ ...s, settings: { ...s.settings, birthYear: null } }, "2026-11"), null);
  assert.equal(F.spendingWhatIf({ ...s, settings: { ...s.settings, birthYear: 1950 } }, "2026-11"), null);
});

test("growth and inflation: when you could stop at other returns and inflation", () => {
  const s = renting();
  const r = F.growthWhatIf(s, "2026-11");
  assert.deepEqual([r.returns, r.inflations], [[6, 7, 8, 9, 10], [2, 3, 4]]);
  // Each cell is the plan with that return and inflation.
  for (const row of r.cells) {
    for (const cell of row) {
      const settings = { ...s.settings, expectedReturn: cell.growth, inflation: cell.inflation };
      assert.deepEqual({ retires: cell.retires, runsOut: cell.runsOut }, F.fiOutlook({ ...s, settings }, "2026-11").stopsWorking());
    }
  }
  // The one with the Settings' is the plan.
  assert.deepEqual(r.cells.flat().filter((c) => c.plan).map((c) => [c.growth, c.inflation, c.retires]), [[8, 3, "2043-09"]]);
  // More growth is sooner; more inflation, with pay-ins that don't rise, later.
  const month = (c) => c.retires ?? "9999-99";
  for (let i = 1; i < r.cells.length; i++) r.cells[i].forEach((c, k) => assert.ok(month(c) <= month(r.cells[i - 1][k]), `${c.growth} % before ${c.growth - 1} %`));
  for (const row of r.cells) row.forEach((c, k) => assert.ok(k === 0 || month(c) >= month(row[k - 1]), `${c.inflation} % after ${c.inflation - 1} %`));
  // At 6 % with 4 % inflation, stopping at FI runs out; with the Settings' it lasts.
  assert.deepEqual([r.cells[0][2].retires, r.cells[0][2].runsOut, r.cells[2][1].runsOut], ["2048-12", "2084-11", null]);

  // Percentages with decimals keep them; inflation never goes below 0,
  // returns do, as the Forecast's low growth does.
  const odd = F.growthWhatIf({ ...s, settings: { ...s.settings, expectedReturn: 7.3, inflation: 0.5 } }, "2026-11");
  assert.deepEqual([odd.returns, odd.inflations], [[5.3, 6.3, 7.3, 8.3, 9.3], [0.5, 1.5]]);
  assert.equal(odd.cells.flat().filter((c) => c.plan).length, 1);
  assert.deepEqual(F.growthWhatIf({ ...s, settings: { ...s.settings, expectedReturn: 1 } }, "2026-11").returns, [-1, 0, 1, 2, 3]);
  assert.equal(F.growthWhatIf({ ...s, settings: { ...s.settings, birthYear: null } }, "2026-11"), null);
});

// ---------------------------------------------------------------- Altersvorsorgedepot

// Born 1990, an Altersvorsorgedepot holding 10.000 € in December 2026 that
// pays out from 65 (January 2055), with 100 € a month paid in, a life
// expectancy of 85 and nothing growing; 2.000 € a month of expenses, and
// 500.000 € in a broker account.
function depotStore({ depot = {}, item = {}, settings = {} } = {}) {
  const s = F.emptyStore();
  s.settings = { ...s.settings, birthYear: 1990, expectedReturn: 0, inflation: 0, lifeExpectancy: 85, bufferPercent: 0, ...settings };
  s.accounts = [{ id: "b", name: "Broker", kind: "invested" }, { id: "d", name: "AVD", kind: "pension" }];
  s.records = [
    { month: "2026-12", account: "b", value: 500000 * EUR, payIn: 0, oneOff: 0 },
    { month: "2026-12", account: "d", value: 10000 * EUR, payIn: 0, oneOff: 0 },
  ];
  s.expenses = [{ id: "e", name: "Everything", category: "", amount: 2000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: true }];
  s.income = [{
    id: "avd", name: F.DEPOT, category: F.DEPOT, amount: 0, everyMonths: 1, from: { age: 65 }, until: null, pension: null,
    depot: { account: "d", contribution: 100 * EUR, children: [], costs: 0, tax: 0, ...depot }, changes: [], active: true, ...item,
  }];
  return s;
}
const at = (year, month = 1) => year * 12 + month - 1; // a month index

test("depotAllowance: 50 % of the first 360 €, 25 % up to 1.800 €, 100 % up to 300 € per child, nothing below 120 €", () => {
  const cases = [
    [0, 0, 0], [119.99, 0, 0], [120, 0, 60], [360, 0, 180], [1200, 0, 390], [1800, 0, 540], [6840, 0, 540],
    [119.99, 2, 0], [120, 2, 60 + 240], [300, 2, 150 + 600], [1800, 2, 540 + 600],
  ];
  for (const [paid, children, total] of cases) assert.equal(F.depotAllowance(Math.round(paid * EUR), children).total, total * EUR, `${paid} € with ${children} children`);
  assert.deepEqual(F.depotAllowance(1800 * EUR, 2), { basic: 540 * EUR, children: 600 * EUR, total: 1140 * EUR });
});

test("depotIncome: what is paid in and the Zulagen until you stop working, paid out evenly until the life expectancy", () => {
  const s = depotStore();
  const item = s.income[0];
  const income = (store, retire, growth) => F.depotIncome(store, store.income[0], retire, growth);
  // Working to 67: 100 € a month from January 2027 until it pays out in
  // January 2055, 28 years with 390 € of Zulagen each, the last ones when it
  // starts; then 252 months to the end of 85.
  const keep = income(s, at(2057));
  assert.deepEqual([keep.from, keep.start, keep.months], [at(2026, 12), at(2055), 252]);
  close(keep.value, (10000 + 28 * 1200 + 28 * 390) * EUR, "what it holds at 65");
  close(keep.gross, keep.value / 252, "spent evenly");
  assert.equal(keep.net, Math.round(keep.gross));
  assert.equal(keep.allowance, 390 * EUR);
  // Stopping at 50 pays in for 13 years; stopping in July 2040 also for
  // half of 2040, with its Zulagen on 600 €.
  close(income(s, at(2040)).value, (10000 + 13 * 1590) * EUR, "stopping at 50");
  close(income(s, at(2040, 7)).value, (10000 + 13 * 1590 + 600 + 240) * EUR, "stopping in July");
  // Below 10 € a month, no Zulagen; children add 300 € each while
  // Kindergeld is paid, until 2030 here.
  close(income(depotStore({ depot: { contribution: 9 * EUR } }), at(2057)).value, (10000 + 28 * 108) * EUR, "no Zulagen");
  close(income(depotStore({ depot: { children: [2030] } }), at(2057)).value, keep.value + 4 * 300 * EUR, "a child until 2030");
  // Paying out until 100 spreads it over 432 months; before 85, it still
  // runs to 85, the least the law has.
  assert.equal(income(depotStore({ settings: { lifeExpectancy: 100 } }), at(2057)).months, 432);
  assert.equal(income(depotStore({ settings: { lifeExpectancy: 80 } }), at(2057)).months, 240);
  // From 70 and working to 67: paid into for 30 years, out for 192 months.
  const late = income(depotStore({ item: { from: { age: 70 } } }), at(2057));
  assert.deepEqual([late.start, late.months], [at(2060), 192]);
  close(late.value, (10000 + 30 * 1590) * EUR, "from 70");
  // Less the income tax.
  const taxed = income(depotStore({ depot: { tax: 15 } }), at(2057));
  assert.equal(taxed.net, Math.round(keep.gross * 0.85));
  // Without a year of birth, nothing.
  assert.equal(income(depotStore({ settings: { birthYear: null } }), at(2057)), null);
  assert.equal(item, s.income[0], "the store is left alone");

  // A value entered in June 2027 holds what was paid in since January:
  // those months still count for 2027's Zulagen, so the depot comes to the
  // same, and stopping in June 2027 gets Zulagen on six months.
  const june = depotStore();
  june.records = june.records.map((record) => (record.account === "d" ? { ...record, month: "2027-06", value: 10600 * EUR } : record));
  close(income(june, at(2057)).value, keep.value, "with a value in June");
  close(income(june, at(2027, 7)).value, (10600 + 240) * EUR, "stopping after June 2027");
  // Without a value of its own it starts from 0 then, with nothing paid in
  // before.
  const none = depotStore({ depot: { account: null } });
  none.records = june.records.map((record) => ({ ...record, month: "2027-06" }));
  assert.equal(income(none, at(2027, 7)).value, 0);
  close(income(none, at(2028)).value, (600 + 240) * EUR, "six months paid in");
});

test("depotIncome: with growth and inflation, the payout rises with prices and spends the depot by the end", () => {
  const s = depotStore({ depot: { costs: 0.5, tax: 20 }, settings: { inflation: 2 } });
  const r = F.depotIncome(s, s.income[0], at(2050), 5);
  const factor = 1 + monthly(5 - 0.5);
  // What it holds when it starts paying, in the money of then, paid out
  // each month as forecast() pays income: in today's money, risen by the
  // inflation since December 2026.
  let value = F.inflated(r.value, 2, r.start - 1 - r.from);
  for (let index = r.start; index < r.start + r.months; index++) value = value * factor - F.inflated(r.gross, 2, index - r.from);
  assert.ok(Math.abs(value) < 1, `left at the end: ${value}`);
  assert.equal(r.net, Math.round(r.gross * 0.8));
  // More growth pays more.
  assert.ok(F.depotIncome(s, s.income[0], at(2050), 7).gross > r.gross);
  // Its value from June 2026, with the portfolio's from December: in
  // December's money, as the forecast counts, six months of inflation on.
  const older = depotStore({ depot: { contribution: 0 }, settings: { expectedReturn: 3, inflation: 3 } });
  older.records = older.records.map((record) => (record.account === "d" ? { ...record, month: "2026-06" } : record));
  const kept = F.depotIncome(older, older.income[0], at(2057));
  assert.equal(kept.from, at(2026, 12));
  close(kept.value, F.inflated(10000 * EUR, 3, 6), "in December's money");
  // Paying out already at 71: what it holds now, spread over the rest.
  const old = depotStore({ settings: { birthYear: 1955 } });
  const now = F.depotIncome(old, old.income[0], at(2022), 0);
  assert.deepEqual([now.start, now.months], [at(2027), (1955 + 86 - 2027) * 12]);
  close(now.value, 10000 * EUR, "nothing paid in any more");
});

test("an Altersvorsorgedepot pays what each plan's retirement and growth make of it", () => {
  const s = depotStore();
  const depotIn = (retire, growth) => F.incomeIn(s, retire, growth)[0].amount;
  assert.equal(depotIn(at(2057)), F.depotIncome(s, s.income[0], at(2057)).net);
  assert.ok(depotIn(at(2040)) < depotIn(at(2057)), "stopping sooner pays in for fewer years");
  assert.ok(depotIn(at(2057), 3) > depotIn(at(2057), 0), "more growth pays more");
  const plain = store({ income: [{ id: "w", name: "Salary", category: "", amount: 100, everyMonths: 1 }] });
  assert.equal(F.incomeIn(plain, at(2057)), plain.income, "without a depot, the income as it is");
  // What the portfolio pays at 70: the expenses less the depot.
  assert.equal(F.needIn(s, at(2060), at(2040)), 2000 * EUR - depotIn(at(2040)));
  assert.equal(F.needIn(s, at(2060), at(2040), { growth: 3 }), 2000 * EUR - depotIn(at(2040), 3));
  assert.equal(F.needIn(s, at(2054), at(2040)), 2000 * EUR, "nothing before 65");
  assert.equal(F.budget(s, at(2060), at(2040)).income.now[0].amount, depotIn(at(2040)));

  // On the Forecast, stopping at 50: a step at 65, where it starts paying
  // what stopping at 50 leaves it, and the money lasts to 85.
  const o = F.fiOutlook(s, "2027-01");
  const plan = o.stopAfter("2039-12", "nominal");
  assert.equal(plan.months.at(-1), "2075-12", "to the end of 85");
  const steps = plan.plan.phases.at(-1).steps;
  assert.deepEqual(steps.map((st) => [plan.months[st.from], st.amount]), [["2040-01", 2000 * EUR], ["2055-01", 2000 * EUR - depotIn(at(2040))]]);
  assert.deepEqual(steps[1].changes, [{ name: F.DEPOT, kind: "income", starts: true }]);
  // Working to 67 leaves it more.
  const keep = o.plans("nominal").plans.find((p) => p.key === "keep");
  assert.equal(keep.phases.at(-1).steps[0].amount, 2000 * EUR - depotIn(at(2057)));
  // At the low growth the depot grows less too: what the portfolio pays at
  // 70 is the low growth's need.
  const low = o.forecast({ growth: "low" }).plans.keep;
  const k = at(2060) - at(2026, 12);
  assert.ok(low.values[k] > 0);
  close(low.values[k - 1] * (1 + monthly(-2)) - low.values[k], 2000 * EUR - F.incomeIn(s, at(2057), -2)[0].amount, "at -2 %");
});

test("an Altersvorsorgedepot is built-in income worked out from its inputs, one per file, held in a pension account", () => {
  const s = depotStore();
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(s))), { ok: true, store: s });
  assert.equal(F.isBuiltIn("income", F.DEPOT), true);
  assert.deepEqual(F.saveCategory(s, "income", F.DEPOT, "AVD"), { ok: false, error: "Altersvorsorgedepot is built in: it can't be renamed" });
  assert.equal(F.deleteCategory(s, "income", F.DEPOT), s);
  const without = { ...s, categories: { ...s.categories, income: [F.STATE_PENSION] } };
  assert.match(F.parseStore(JSON.parse(JSON.stringify(without))).error, /categories.income is missing "Altersvorsorgedepot"/);

  const item = s.income[0];
  const depot = item.depot;
  assert.equal(F.saveItem(s, "income", { ...item, depot: { ...depot, account: null } }).ok, true, "no account yet: it starts from 0");
  assert.equal(F.saveItem(s, "income", { ...item, amount: 0 }).ok, true, "it may come to 0");
  for (const [changed, error] of [
    [{ ...item, category: "Work", amount: 100 }, /Only income in Altersvorsorgedepot is worked out from a depot/],
    [{ ...item, depot: null }, /is worked out from what you pay in/],
    [{ ...item, depot: { ...depot, contribution: 150.01 * EUR } }, /What you pay in must be from 0 to 150 a month/],
    [{ ...item, depot: { ...depot, contribution: -1 } }, /What you pay in must be from 0/],
    [{ ...item, depot: { ...depot, children: ["2030"] } }, /Kindergeld must end in a year/],
    [{ ...item, depot: { ...depot, costs: 10 } }, /Costs must be a percentage/],
    [{ ...item, depot: { ...depot, tax: 100 } }, /Income tax must be a percentage below 100/],
    [{ ...item, everyMonths: 12 }, /pays out every month from an age on, for good/],
    [{ ...item, until: { age: 90 } }, /pays out every month from an age on, for good/],
    [{ ...item, from: { at: "retirement" } }, /pays out every month from an age on, for good/],
    [{ ...item, from: { age: 64 } }, /starts paying out at an age from 65 to 70/],
    [{ ...item, from: { age: 71 } }, /starts paying out at an age from 65 to 70/],
    [{ ...item, depot: { ...depot, account: "gone" } }, /The depot's account no longer exists/],
    [{ ...item, depot: { ...depot, account: "b" } }, /The depot's account, Broker, must hold pension assets/],
    [{ ...item, amount: -1 }, /below 0|not negative/],
  ]) {
    assert.match(F.saveItem(s, "income", changed).error, error);
    const file = JSON.parse(JSON.stringify(s));
    file.income[0] = changed;
    assert.match(F.parseStore(file).error, error);
  }
  assert.match(F.saveItem(s, "income", { ...item, depot: { ...depot, extra: 1 } }).error, /Depot inputs must be null/);
  const extra = JSON.parse(JSON.stringify(s));
  extra.income[0].depot.extra = 1;
  assert.match(F.parseStore(extra).error, /income\[0\].depot has unknown field "extra"/);

  // One depot.
  assert.deepEqual(F.saveItem(s, "income", { ...item, id: "avd2" }), { ok: false, error: "There is an Altersvorsorgedepot already: edit that one" });
  const two = JSON.parse(JSON.stringify(s));
  two.income.push({ ...item, id: "avd2" });
  assert.match(F.parseStore(two).error, /more than one Altersvorsorgedepot/);
  // Other income has no depot inputs.
  const salary = F.saveItem(s, "income", { id: "w", name: "Salary", category: "", amount: 100, everyMonths: 1, from: null, until: null });
  assert.equal(salary.store.income[1].depot, null);

  // Its account stays pension assets while it holds the depot; deleted, the
  // depot starts from 0.
  assert.deepEqual(F.saveAccount(s, "d", "AVD", "invested"), { ok: false, error: "AVD holds the Altersvorsorgedepot under Income: it stays pension assets" });
  assert.equal(F.saveAccount(s, "d", "Trade Republic AVD", "pension").ok, true);
  const deleted = F.deleteAccount(s, "d");
  assert.equal(deleted.income[0].depot.account, null);
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(deleted))), { ok: true, store: deleted });
  // A flat can't end it, nor income the flat ends that becomes one.
  assert.match(F.saveFlat(s, { ...FLAT, stops: [], incomeStops: ["avd"] }).error, /can't name the Altersvorsorgedepot/);
  const room = { id: "room", name: "Room", category: "", amount: 300 * EUR, everyMonths: 1, from: null, until: null };
  const flat = F.saveFlat(F.saveItem({ ...s, income: [] }, "income", room).store, { ...FLAT, stops: [], incomeStops: ["room"] }).store;
  const moved = F.saveItem(flat, "income", { ...item, id: "room" });
  assert.equal(moved.ok, true, moved.error);
  assert.deepEqual(moved.store.flat.incomeStops, []);
  assert.equal(F.parseStore(JSON.parse(JSON.stringify(moved.store))).ok, true);
});

test("a version 19 file is upgraded: the money lasts to 120 as before, and the Altersvorsorgedepot category", () => {
  const v19 = {
    ...EMPTY_V19,
    categories: { expenses: [], income: ["altersvorsorgedepot", F.STATE_PENSION, "Work"] },
    income: [
      { id: "w", name: "Salary", category: "Work", amount: 300000, everyMonths: 1, from: null, until: { at: "retirement" }, pension: null },
      { id: "a", name: "AVD payout", category: "altersvorsorgedepot", amount: 30000, everyMonths: 1, from: { age: 65 }, until: null, pension: null },
    ],
  };
  const result = F.parseStore(v19);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.store.settings.lifeExpectancy, 120);
  assert.deepEqual(result.store.categories.income, [F.DEPOT, F.FLATSHARE, F.STATE_PENSION, "Work"]);
  // Income in a category of that name was entered by hand: it leaves it.
  assert.deepEqual(result.store.income.map((item) => [item.category, item.depot]), [["Work", null], ["", null]]);
  assert.equal(v19.income[1].category, "altersvorsorgedepot", "the parsed value is left alone");
  assert.match(F.parseStore({ ...v19, settings: { ...v19.settings, lifeExpectancy: 90 } }).error, /unknown field "lifeExpectancy"/);
  assert.match(F.parseStore({ ...v19, income: [{ ...v19.income[0], depot: null }] }).error, /income has unknown field "depot"/);
});

test("the life expectancy: from the retirement age to 120, where the forecast ends", () => {
  const s = F.saveSettings(F.emptyStore(), { birthYear: 1990 });
  assert.equal(s.settings.lifeExpectancy, 100, "100 for a new file");
  for (const [lifeExpectancy, ok] of [[100, true], [67, true], [120, true], [66, false], [121, false], [90.5, false], [null, false]]) {
    assert.equal(F.parseStore(JSON.parse(JSON.stringify(F.saveSettings(s, { lifeExpectancy })))).ok, ok, String(lifeExpectancy));
  }
  assert.match(F.parseStore({ ...s, settings: { ...s.settings, lifeExpectancy: 49, retirementAge: 40 } }).error, /at least 50/);
  // The plans go to the end of its year, and last when money is left then:
  // 30 × yearly expenses at 3 % lasts past 95 but not to 120.
  const o = (lifeExpectancy) => F.fiOutlook(outlookStore({ value: 2000 * EUR * 12 * 30, goal: 600000 * EUR, rate: 3, settings: { birthYear: 1990, lifeExpectancy } }), "2026-11");
  const to = (lifeExpectancy) => o(lifeExpectancy).plans("nominal");
  assert.equal(to(95).months.at(-1), "2085-12");
  assert.equal(to(120).months.at(-1), "2110-12");
  assert.equal(o(95).stopsWorking().runsOut, null);
  assert.notEqual(o(120).stopsWorking().runsOut, null);
});

test("pay-in dates follow the TARGET calendar, including short months and year boundaries", () => {
  const dates = (month, ...days) => F.payInDates([{ from: "2025-01", days }], month);
  assert.deepEqual(dates("2026-05", 1, 2), ["2026-05-04", "2026-05-04"]);
  assert.deepEqual(dates("2027-03", 26, 29), ["2027-03-30", "2027-03-30"]);
  assert.deepEqual(dates("2026-12", 25, 26), ["2026-12-28", "2026-12-28"]);
  assert.deepEqual(dates("2028-02", 31), ["2028-02-29"]);
  assert.deepEqual(dates("2027-02", 31), ["2027-03-01"]);
  assert.deepEqual(dates("2028-12", 31), ["2029-01-02"]);
  assert.deepEqual(dates("2026-12", 24), ["2026-12-24"]);
});

test("a schedule dates new deposits without changing old returns or counting the opening value twice", () => {
  const rec = (month, value, payIn = 0, oneOff = 0) => ({ account: "a", month, value, payIn, oneOff });
  const s = store({ accounts: [{ id: "a", name: "Broker" }], records: [rec("2026-04", 10000), rec("2026-05", 80000, 90000)] });
  const old = { ...withoutSchedules(s), version: 20, events: [{ id: "e", name: "Old", month: "2027-03", amount: 100 }] };
  const migrated = F.parseStore(old).store;
  assert.deepEqual(migrated.payInSchedules, []);
  assert.deepEqual(migrated.events, old.events);
  const two = F.savePayInSchedule(migrated, [1, 15], "2026-05");
  assert.equal(two.from, "2026-06");
  assert.deepEqual(F.portfolioSeries(two.store), F.portfolioSeries(s));
  assert.equal(F.savePayInSchedule(s, [2], "2026-08").from, "2026-08");
  const next = F.savePayInSchedule(two.store, [2], "2026-07").store;
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(next))).store, next);
  assert.deepEqual(F.payInDates(next.payInSchedules, "2026-06"), ["2026-06-01", "2026-06-15"]);
  assert.deepEqual(F.payInDates(next.payInSchedules, "2026-07"), ["2026-07-02"]);
  for (const days of [[], [0], [32], [1.5], [2, 2], [15, 2], [1, 2, 3]]) {
    assert.equal(F.savePayInSchedule(s, days).ok, false);
    assert.equal(F.parseStore({ ...s, payInSchedules: [{ from: "2026-06", days }] }).ok, false);
  }
  const june = { ...next, records: [rec("2026-05", 10000, 5000), rec("2026-06", 113000, 90000, 10000)] };
  const series = F.portfolioSeries(june);
  const base = 10000 + 45000 + 45000 * 16 / 30 + 5000;
  close(F.returnsOf(series).all, 3000 / base, "weighted deposits and a mid-month one-off");
  close(F.gains(series).rate, 3000 / base, "same dates for gains");
  const factor = 1 + F.returnsOf(F.accountSeries(june, "a")).moneyWeighted;
  close(55000 * factor + 45000 * factor ** (16 / 30) + 10000 * Math.sqrt(factor), 113000, "money-weighted dates");
  const single = F.savePayInSchedule(migrated, [1], "2026-06").store;
  const recovery = F.portfolioSeries({ ...single, records: [rec("2026-05", 10000), rec("2026-06", 80000, 90000), rec("2026-07", 104000)] });
  close(F.returnsOf(recovery).all, 0.04, "a 20% fall after a first-day deposit and a 30% recovery");
  assert.equal(F.gains(recovery).gain, 4000);
});

test("scheduled deposits roll into the next month once, including a change in amount", () => {
  const s = outlookStore({ value: 0, goal: 30000000, payIn: 10000, settings: { birthYear: 1990 },
    changes: [{ id: "c", from: { month: "2026-12" }, amount: 20000 }] });
  // November 30 is open. January 31 is a Sunday, February 28 too.
  const scheduled = F.savePayInSchedule(s, [31], "2026-11").store;
  const values = F.fiOutlook(scheduled, "2026-11").forecast().plans.keep.values;
  assert.deepEqual(values.slice(0, 6), [0, 10000, 30000, 30000, 50000, 90000]);
  const early = F.savePayInSchedule(s, [2, 14], "2026-11").store;
  const o = F.fiOutlook(F.saveSettings(early, { expectedReturn: 8 }), "2026-11");
  const g = 1.08 ** (1 / 12);
  const november = 5000 * (g ** (29 / 30) + g ** (15 / 30)); // 14th is Saturday
  close(o.path().points[0].mid, november, "the path uses both payment days");
  close(o.plans().plans.find((p) => p.key === "keep").values.mid[1], november, "the forecast agrees");
});

test("dated one-offs earn growth from their day and old month-only entries keep their value", () => {
  assert.equal(F.parseDate("29/02/2028"), "2028-02-29");
  assert.equal(F.parseDate("29/02/2027"), null);
  const s = outlookStore({ goal: 30000000, rate: 8, settings: { birthYear: 1990 } });
  const event = { id: null, name: "Gift", month: "2026-11", amount: 10000 };
  assert.equal(F.saveEvent(s, { ...event, day: 31 }).ok, false);
  const before = F.saveEvent(s, event).store;
  assert.equal(F.fiOutlook(before, "2026-11").path().points[0].mid, 10000);
  const dated = F.saveEvent(before, { ...before.events[0], day: 16 }).store;
  assert.deepEqual(F.parseStore(JSON.parse(JSON.stringify(dated))).store, dated);
  assert.equal(F.parseStore({ ...dated, events: [{ ...dated.events[0], day: 0 }] }).ok, false);
  close(F.fiOutlook(dated, "2026-11").path().points[0].mid, 10000 * 1.08 ** (1 / 24), "half a month");
});

test("closed accounts keep their return through years at zero", () => {
  for (const [paid, rate] of [[10000, 0], [10100, 1.01 ** 24 - 1]]) {
    const s = store({ accounts: [{ id: "a", name: "Broker" }], records: [
      { account: "a", month: "2016-01", value: 10000, payIn: 0 },
      { account: "a", month: "2016-02", value: 0, payIn: -paid },
    ] });
    close(F.returnsOf(F.accountSeries(s, "a", "2026-12")).moneyWeighted, rate, "no artificial loss");
  }
});

test("What if applies new pay-ins, spending and rates only from this month", () => {
  const s = outlookStore({ value: 258000 * EUR, goal: 300000 * EUR, settings: { birthYear: 1990 } });
  const now = "2027-11"; // a year between the latest values and the start of the scenario
  const o = F.fiOutlook(s, now);
  assert.equal(o.payIns().rows.find((x) => x.amount === 2500 * EUR).retires, "2029-04");
  const cuts = F.spendingWhatIf(s, now).rows;
  assert.equal(cuts.find((x) => x.percent === -10).retires, "2037-11");
  assert.equal(cuts.find((x) => x.percent === -20).retires, now);
  const current = F.saveMonth(s, "2027-10", [{ account: "a", value: 258000 * EUR, payIn: 0 }]);
  assert.deepEqual(F.growthWhatIf(s, now), F.growthWhatIf(current, now));
});

test("whole months of coverage survive rounding without hiding a cent shortfall", () => {
  const s = outlookStore({ value: 150005 });
  s.expenses = [{ amount: 120004, everyMonths: 12 }];
  assert.equal(F.metrics(s).coveredMonths, 15);
  assert.equal(F.emergencyFund(150005, 120004 / 12, 15).months, 15);
  assert.equal(F.metrics(F.saveMonth(s, "2026-10", [{ account: "a", value: 150004, payIn: 0 }])).coveredMonths, 14);
});

test("loans can pay off beyond the projection horizon", () => {
  const terms = { loan: 120100 * EUR, interest: 0, interestAfter: 0, fixedYears: 10, repayment: { amount: 100 * EUR } };
  const loan = F.loanSchedule(terms);
  assert.deepEqual([loan.months, loan.last, loan.interest], [1201, 10000, 0]);
  const long = F.loanSchedule({ ...terms, interest: 0.5, interestAfter: 0.5 });
  let rest = terms.loan;
  for (let i = 1; i < long.months; i++) rest += rest / 2400 - 10000;
  assert.equal(long.last, Math.round(rest * (1 + 1 / 2400)));
  const result = F.flatWhatIf(renting(), { ...FLAT, price: terms.loan, costsPercent: 0, ownMoney: 0, ...terms }, "2026-11");
  assert.equal(result.schedule.paidOff, "2128-01");
  assert.equal(result.buying, null);
});

test("milestones already reached stay reached even if the next plan can only start now", () => {
  const s = outlookStore({ value: 400000 * EUR, goal: 300000 * EUR, settings: { birthYear: 1990 } });
  s.expenses[0].essential = true;
  s.purchases = [{ id: "p", name: "Phone", quantity: 1, category: "Other", amount: 240 * EUR, everyMonths: 24, retirementMonths: null, essential: true }];
  s.income = [{ id: "r", name: "Room", category: F.FLATSHARE, amount: 100 * EUR, everyMonths: 1, from: null, until: { at: "retirement" } }];
  const o = F.fiOutlook(s, "2027-04");
  for (const goal of Object.values(o.milestones())) {
    assert.equal(goal.month, "2026-10");
    assert.equal(goal.months, 0);
  }
  assert.equal(o.path().reach.mid, o.start);
  assert.deepEqual(o.path().points, []);
  assert.equal(o.stopsWorking().retires, "2027-04");
});

test("scheduled deposits and withdrawals in different accounts use separate dates", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }, { id: "b", name: "B" }],
    payInSchedules: [{ from: "2026-06", days: [1] }],
    records: [
      { account: "a", month: "2026-05", value: 10000, payIn: 0 },
      { account: "b", month: "2026-05", value: 10000, payIn: 0 },
      { account: "a", month: "2026-06", value: 16000, payIn: 5000 },
      { account: "b", month: "2026-06", value: 8000, payIn: -2000 },
    ],
  });
  const series = F.portfolioSeries(s);
  close(F.returnsOf(series).all, 1000 / (20000 + 5000 - 1000), "only the withdrawal counts at mid-month");
  const factor = 1 + F.moneyWeighted(series);
  close(25000 * factor - 2000 * Math.sqrt(factor), 24000, "separate cash flows");
});

test("three payment dates after rollover can still give exactly zero gain", () => {
  const s = store({
    accounts: [{ id: "a", name: "A" }],
    payInSchedules: [{ from: "2026-02", days: [15, 31] }],
    records: [
      { account: "a", month: "2026-02", value: 10000, payIn: 0 },
      { account: "a", month: "2026-03", value: 22290, payIn: 12290 },
    ],
  });
  const series = F.portfolioSeries(s);
  assert.equal(series[1].flows.length, 3);
  assert.equal(F.moneyWeighted(series), 0);
});

const phone = { id: "p", name: "Phone", quantity: 1, category: "Electronics", amount: 600 * EUR, everyMonths: 24, retirementMonths: 60, essential: true };
const trip = { id: "t", name: "Vienna", month: "2026-02", planned: false, transport: "Train", amount: 750 * EUR, costs: null };

test("version 22 purchases keep their prices and intervals with a quantity of one", () => {
  const { quantity, category, ...oldPhone } = phone;
  const old = store({ version: 22, categories: oldCategories(F.STARTER_CATEGORIES), purchases: [oldPhone, { ...oldPhone, id: "b", everyMonths: 6, retirementMonths: 18 }] });
  const expected = store({ purchases: old.purchases.map((item) => ({ ...item, quantity: 1, category: "Other" })) });
  assert.deepEqual(F.parseStore(old).store, expected);
  assert.ok(!("quantity" in old.purchases[0]));
  assert.match(F.parseStore({ ...old, purchases: [phone] }).error, /unknown field "quantity"/);
  assert.match(F.parseStore({ ...old, version: 23 }).error, /missing "quantity"/);
});

test("version 23 keeps quantities and puts existing purchases in Other without guessing from names", () => {
  const { category, ...item } = { ...phone, quantity: 3 };
  const old = store({ version: 23, categories: oldCategories(F.STARTER_CATEGORIES), purchases: [item] });
  const current = store({ purchases: [{ ...item, category: "Other" }] });
  assert.deepEqual(F.parseStore(old).store, current);
  assert.ok(!("category" in item));
  assert.match(F.parseStore({ ...old, purchases: [phone] }).error, /unknown field "category"/);
  assert.match(F.parseStore({ ...old, categories: current.categories }).error, /unknown field "purchases"/);
  assert.match(F.parseStore({ ...current, purchases: [item] }).error, /missing "category"/);
  assert.match(F.parseStore({ ...current, purchases: [{ ...phone, category: "Unknown" }] }).error, /not in categories.purchases/);
  assert.match(F.parseStore({ ...current, categories: { ...current.categories, purchases: [] } }).error, /missing "Other"/);
});

test("version 24 updates the saved purchase categories without changing costs or order", () => {
  const glasses = { ...phone, id: "g", name: "Glasses", category: "Health & Personal Care", quantity: 2 };
  const guitar = { ...phone, id: "m", name: "Guitar", category: "Sports & Hobbies", essential: false };
  const old = store({ version: 24, purchases: [glasses, phone, guitar] });
  old.categories.purchases = ["Appliances", "Clothing & Shoes", "Electronics", "Furniture & Home",
    "Health & Personal Care", "Sports & Hobbies", "Transport", "Other"];
  const updated = F.parseStore(old).store;
  assert.deepEqual(updated, store({ purchases: [
    { ...glasses, category: "Health" }, phone, { ...guitar, category: "Other" },
  ] }));
  assert.deepEqual(F.metrics(updated), F.metrics(old));
  assert.equal(old.purchases[0].category, "Health & Personal Care");
  assert.equal(old.purchases[2].category, "Sports & Hobbies");
  const edited = F.deleteCategory(updated, "purchases", "Fitness");
  assert.deepEqual(F.parseStore(edited).store, edited);
});

test("version 24 preserves custom categories and reuses matching names regardless of case", () => {
  const old = store({ version: 24, purchases: [{ ...phone, category: "Health & Personal Care" }] });
  old.categories.purchases = ["Cameras", "fitness", "HEALTH", "Health & Personal Care", "Travel", "Other"];
  const updated = F.parseStore(old).store;
  assert.deepEqual(updated.categories.purchases, ["Cameras", "fitness", "HEALTH", "Travel", "Other"]);
  assert.equal(updated.purchases[0].category, "HEALTH");
  assert.deepEqual(F.parseStore(updated).store, updated);
  old.categories.purchases = ["Cameras", "Other"];
  assert.match(F.parseStore(old).error, /not in categories.purchases/);
});

test("purchase categories can change independently of order, essentials and estimates", () => {
  const bag = { ...phone, id: "b", name: "Backpack", category: "Clothing & Shoes", essential: false };
  const s = store({ purchases: [phone, bag] });
  assert.deepEqual(s.categories.purchases, ["Appliances", "Clothing & Shoes", "Electronics", "Fitness", "Furniture & Home",
    "Health", "Transport", "Travel", "Other"]);
  const added = F.saveCategory(s, "purchases", null, "Travel gear").store;
  assert.equal(added.categories.purchases.at(-1), "Other");
  assert.equal(F.saveCategory(added, "purchases", null, "travel gear").ok, false);
  const renamed = F.saveCategory(added, "purchases", "Clothing & Shoes", "Clothing & Accessories").store;
  assert.equal(F.categoryUse(renamed, "purchases", "Clothing & Accessories"), 1);
  assert.equal(renamed.purchases[1].category, "Clothing & Accessories");
  const deleted = F.deleteCategory(renamed, "purchases", "Clothing & Accessories");
  assert.deepEqual(deleted.purchases, [phone, { ...bag, category: "Other" }]);
  assert.equal(F.deleteCategory(deleted, "purchases", "Other"), deleted);
  assert.equal(F.saveCategory(deleted, "purchases", "Other", "Misc").ok, false);
  assert.deepEqual(F.parseStore(deleted).store, deleted);
  assert.deepEqual(F.metrics(deleted), F.metrics(s));
  assert.deepEqual(s.purchases, [phone, bag]);
});

test("purchase quantity multiplies the unit price once, including in retirement and for essentials", () => {
  const pair = { ...phone, quantity: 2 };
  const s = store({ purchases: [pair], accounts: [{ id: "a", kind: "emergency" }],
    records: [{ account: "a", month: "2026-01", value: 150 * EUR }] });
  const m = F.metrics(s, "2026-02");
  assert.equal(m.baseExpenses, 50 * EUR);
  assert.equal(m.budget.expenses.essential.regular, 0, "minimum excludes even essential purchases");
  assert.equal(m.budget.expenses.essential.monthly, 50 * EUR);
  assert.equal(m.emergency.months, 3);
  assert.equal(m.retirementExpenses, 20 * EUR);
  assert.equal(m.fiNumber, 20 * EUR * 300);
  assert.equal(F.fiOutlook(s, "2026-02").milestones().lean.fiNumber, m.fiNumber);
  assert.equal(F.replacementCost({ ...pair, retirementMonths: null }, true), 50 * EUR);
  assert.equal(F.replacementCost({ ...pair, retirementMonths: 0 }, true), 0);
  assert.deepEqual(F.parseStore(store({ purchases: [pair] })).store.purchases, [pair]);
  for (const quantity of [0, -1, 1.5, "2", null, Number.MAX_SAFE_INTEGER]) {
    assert.equal(F.parseStore(store({ purchases: [{ ...phone, quantity }] })).ok, false);
  }
});

test("purchase intervals up to 25 years and existing short intervals survive a save", () => {
  assert.deepEqual(F.REPLACEMENT_MONTHS.map((months) => months / 12), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25]);
  for (const months of [180, 240, 300, 6, 18]) {
    const item = { ...phone, everyMonths: months, retirementMonths: months };
    const s = store({ purchases: [item] });
    const saved = F.parseStore(JSON.parse(JSON.stringify(s)));
    assert.deepEqual(saved.store, s, saved.error);
    assert.equal(F.replacementCost(item, false), item.amount / months);
    assert.equal(F.replacementCost(item, true), item.amount / months);
  }
  for (const key of ["everyMonths", "retirementMonths"]) {
    assert.equal(F.parseStore(store({ purchases: [{ ...phone, [key]: 301 }] })).ok, false);
  }
});

test("purchase groups use monthly replacement costs and keep the saved order within each category", () => {
  const chair = { ...phone, id: "c", name: "Chair", category: "Furniture & Home", quantity: 4, everyMonths: 120, retirementMonths: null };
  const laptop = { ...phone, id: "l", name: "Laptop", quantity: 2, retirementMonths: 0, essential: false };
  const items = [chair, phone, laptop];
  assert.deepEqual(F.purchasesByCategory(items, false), [
    { category: "Electronics", monthly: 75 * EUR, items: [phone, laptop] },
    { category: "Furniture & Home", monthly: 20 * EUR, items: [chair] },
  ]);
  assert.deepEqual(F.purchasesByCategory(items, true), [
    { category: "Furniture & Home", monthly: 20 * EUR, items: [chair] },
    { category: "Electronics", monthly: 10 * EUR, items: [phone, laptop] },
  ]);
  assert.deepEqual(items, [chair, phone, laptop]);
  assert.deepEqual(F.purchasesByCategory([], false), []);
});

test("dropping a purchase shifts the intervening items in its category and leaves other categories in place", () => {
  const sofa = { ...phone, id: "s", category: "Furniture & Home", name: "Sofa" };
  const laptop = { ...phone, id: "l", name: "Laptop", quantity: 2 };
  const tablet = { ...phone, id: "t", name: "Tablet" };
  const s = store({ purchases: [phone, sofa, laptop, tablet] });
  const moved = F.movePurchase(s, 0, 3);
  assert.deepEqual(F.parseStore(moved).store.purchases, [laptop, sofa, tablet, phone]);
  assert.deepEqual(F.purchasesByCategory(moved.purchases, false)[0].items, [laptop, tablet, phone]);
  assert.deepEqual(F.movePurchase(moved, 3, 0), s);
  assert.deepEqual(F.movePurchase(s, 3, 2).purchases, [phone, sofa, tablet, laptop]);
  assert.equal(F.movePurchase(s, 2, 2), s);
  assert.equal(F.movePurchase(s, 0, 1), s);
});

test("moving a purchase preserves its settings and changes only the saved order", () => {
  const laptop = { ...phone, id: "l", name: "Laptop", quantity: 2, essential: false };
  const sofa = { ...phone, id: "s", name: "Sofa", retirementMonths: 0 };
  const s = store({ purchases: [phone, laptop, sofa] });
  const moved = F.movePurchase(s, 1, 0);
  assert.deepEqual(F.parseStore(moved).store, { ...s, purchases: [laptop, phone, sofa] });
  assert.deepEqual(F.budget(moved, 0), F.budget(s, 0));
  assert.deepEqual(s.purchases, [phone, laptop, sofa]);
  assert.deepEqual(F.movePurchase(moved, 0, 1), s);
  assert.equal(F.movePurchase(s, 0, -1), s);
  assert.equal(F.movePurchase(s, 2, 3), s);
});

test("minimum living costs include only current regular essentials at their monthly amount", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 10 },
    expenses: [
      { amount: 950 * EUR, everyMonths: 1, essential: true },
      { amount: 600 * EUR, everyMonths: 12, essential: true },
      { amount: 80 * EUR, everyMonths: 1, essential: false },
      { amount: 40 * EUR, everyMonths: 1, essential: true, active: false },
      { amount: 90 * EUR, everyMonths: 1, essential: true, until: { month: "2026-01" } },
      { amount: 20 * EUR, everyMonths: 1, essential: true, from: { month: "2026-03" } },
    ],
    purchases: [phone],
    tripAllowance: { annual: 2400 * EUR, retirementAnnual: null },
  });
  const costs = F.budget(s, F.monthIndex("2026-02")).expenses;
  assert.equal(costs.essential.regular, 1000 * EUR);
  assert.equal(costs.essential.monthly, 1025 * EUR);
  assert.equal(costs.regular, 1080 * EUR);
  assert.equal(costs.monthly, 1305 * EUR);
});

test("regular expenses alone get the buffer, including for Lean FI and emergency coverage", () => {
  const s = store({
    settings: { ...F.DEFAULT_SETTINGS, bufferPercent: 10, withdrawalRate: 4 },
    expenses: [
      { amount: 1000 * EUR, everyMonths: 1, essential: true },
      { amount: 200 * EUR, everyMonths: 1, until: { at: "retirement" } },
      { amount: 50 * EUR, everyMonths: 1, from: { at: "retirement" } },
    ],
    income: [{ amount: 100 * EUR, everyMonths: 1, until: null }],
    purchases: [phone, { ...phone, id: "q", essential: false, retirementMonths: 0 }],
    tripAllowance: { annual: 2400 * EUR, retirementAnnual: 3600 * EUR },
    accounts: [{ id: "a", kind: "emergency" }],
    records: [{ account: "a", month: "2026-01", value: 3375 * EUR }],
  });
  const m = F.metrics(s, "2026-02");
  assert.deepEqual(m.budget.expenses.essential, { regular: 1000 * EUR, monthly: 1025 * EUR, total: 1125 * EUR });
  assert.equal(m.emergency.months, 3);
  assert.equal(m.baseExpenses, 1450 * EUR);
  assert.equal(m.buffer, 120 * EUR);
  assert.equal(m.expenses, 1570 * EUR);
  assert.equal(m.retirementExpenses, 1360 * EUR);
  assert.equal(m.retiredNeed, 1365 * EUR);
  close(m.fiNumber, 1365 * EUR * 300, "FI");
  const retirement = F.monthIndex("2030-01");
  for (const index of [retirement - 1, retirement, retirement + 1]) {
    const b = F.budget(s, index, retirement);
    assert.equal(F.needIn(s, index, retirement), b.need);
    assert.equal(F.needIn(s, index, retirement, { essential: true }), b.essentialNeed);
    assert.equal(b.essentialNeed, (index < retirement ? 1025 : 1010) * EUR);
  }
});

test("purchases and a fixed allowance work alone, trip records never change the plan", () => {
  const purchases = store({ purchases: [{ ...phone, retirementMonths: null }] });
  assert.ok(F.hasExpenses(purchases));
  assert.equal(F.fiOutlook(purchases).milestones().lean.fiNumber, 25 * EUR * 300);
  const s = store({ tripAllowance: { annual: 1200 * EUR, retirementAnnual: 0 } });
  assert.ok(F.hasExpenses(s));
  const m = F.metrics(s);
  assert.equal(m.baseExpenses, 100 * EUR);
  assert.equal(m.retirementExpenses, 0);
  assert.equal(m.fiNumber, 0);
  assert.equal(m.budget.expenses.essential.total, 0);
  const costs = { transport: 30000, stay: 40000, local: 500, food: 2500, other: 500 };
  const planned = { ...trip, id: "u", planned: true, amount: null, costs };
  assert.equal(F.tripTotal(planned), 73500);
  assert.equal(F.tripTotal(trip), 75000);
  const logged = { ...s, trips: [trip, planned] };
  assert.deepEqual(F.parseStore(logged).store, logged);
  assert.deepEqual(F.metrics(logged), m);
  assert.equal(F.hasExpenses({ ...F.emptyStore(), trips: [trip] }), false);
  assert.equal(F.hasExpenses({ ...F.emptyStore(), tripAllowance: { annual: 0, retirementAnnual: 200 } }), true);
});

test("version 21 keeps old estimates intact, invalid planning data is refused", () => {
  const s = store({ expenses: [true, false].map((active, i) => ({
    id: String(i), active, essential: false, name: i ? "Trips" : "Purchases", amount: 12345, everyMonths: 1, category: "",
  })) });
  const { purchases, trips, tripAllowance, ...old } = s;
  old.version = 21;
  old.categories = oldCategories(s.categories);
  assert.deepEqual(F.parseStore(old).store, s);
  assert.equal(F.parseStore({ ...old, trips: [] }).ok, false);
  assert.deepEqual(F.parseStore({ ...s, purchases: [phone] }).store.purchases, [phone]);
  for (const bad of [
    { purchases: [phone, phone] }, { purchases: [{ ...phone, everyMonths: 0 }] },
    { purchases: [{ ...phone, retirementMonths: -1 }] }, { purchases: [{ ...phone, amount: 0 }] },
    { purchases: [{ ...phone, essential: 1 }] }, { tripAllowance: { annual: -1, retirementAnnual: null } },
    { trips: [trip, trip] }, { trips: [{ ...trip, costs: {} }] }, { trips: [{ ...trip, planned: "yes" }] },
    { trips: [{ ...trip, month: "2026-13" }] }, { trips: [{ ...trip, amount: null }] },
    { trips: [{ ...trip, amount: null, costs: { unexpected: 123 } }] },
  ]) assert.equal(F.parseStore({ ...s, ...bad }).ok, false, JSON.stringify(bad));
});

test("every forecast and spend more or less use the replacement and trip amounts for that plan's retirement", () => {
  const base = renting();
  const settings = { ...base.settings, bufferPercent: 0 };
  // Two phones cost 50 + 200 for trips while working, 20 + 300 in retirement. With no buffer
  // the same amounts as two regular payments must give the same plans.
  const planned = { ...base, settings, purchases: [{ ...phone, quantity: 2 }], tripAllowance: { annual: 240000, retirementAnnual: 360000 }, trips: [trip] };
  const equivalent = { ...base, settings, expenses: [...base.expenses,
    { amount: 25000, everyMonths: 1, until: { at: "retirement" } },
    { amount: 32000, everyMonths: 1, from: { at: "retirement" } },
  ] };
  const now = "2026-11";
  const a = F.fiOutlook(planned, now);
  const b = F.fiOutlook(equivalent, now);
  const values = (outlook) => outlook.plans("today").plans.map((plan) => plan.values);
  assert.deepEqual(values(a), values(b));
  assert.deepEqual(a.milestones().coast, b.milestones().coast);
  assert.deepEqual(F.spendingWhatIf(planned, now), F.spendingWhatIf(equivalent, now));
});

// A plan with much that starts, ends and changes, around retirement and after.
function busyStore() {
  const s = store({
    accounts: [{ id: "a", name: "ETF", kind: "invested" }, { id: "p", name: "Depot", kind: "pension" }],
    records: Array.from({ length: 24 }, (_, i) => ({ month: F.addMonths("2024-11", i), account: "a", value: (150000 + i * 2500) * EUR, payIn: 1500 * EUR, oneOff: 0 })),
    payInSchedules: [{ from: "2025-01", days: [1, 31] }],
    events: [{ id: "car", name: "Car", month: "2031-05", amount: -20000 * EUR, day: 12 }],
  });
  Object.assign(s.settings, { birthYear: 1985, retirementAge: 67, lifeExpectancy: 95, expectedReturn: 6, inflation: 2, bufferPercent: 10 });
  const expense = (id, amount, from = null, until = null, essential = true) => ({ id, name: id, category: "", amount: amount * EUR, everyMonths: 1, from, until, active: true, essential });
  s.expenses = [expense("rent", 900), expense("food", 600), expense("club", 250, null, { at: "retirement" }, false), expense("care", 400, { age: 80 }),
    expense("travel", 300, { at: "retirement" }, { age: 75 }, false), expense("loan", 350, null, { month: "2049-07" })];
  const income = (id, category, amount, from, until = null, rest = {}) => ({ id, name: id, category, amount: amount * EUR, everyMonths: 1, from, until, pension: null, depot: null, changes: [], active: true, ...rest });
  s.income = [income("job", "", 3500, null, { at: "retirement" }), income("room", F.FLATSHARE, 400, null, { date: "2050-03-14" }, { changes: [{ from: { month: "2046-02" }, amount: 450 * EUR }] }),
    income("depot", F.DEPOT, 0, { age: 67 }, null, { depot: { account: "p", contribution: 150 * EUR, children: [2040], costs: 0.5, tax: 15 } }), income("pension", F.STATE_PENSION, 1100, { age: 67 })];
  s.purchases = [{ id: "laptop", name: "Laptop", category: F.OTHER_PURCHASES, amount: 1500 * EUR, quantity: 1, everyMonths: 60, retirementMonths: 120, essential: false }];
  assert.equal(F.parseStore(s).ok, true, F.parseStore(s).error);
  return s;
}

test("what the portfolio pays once retired is the budget's need, in every month and for every retirement", () => {
  const s = busyStore();
  const now = F.monthIndex("2026-11");
  for (const retirement of [now, now + 100, now + 233, F.retirementIndex(s.settings), now + 400]) {
    // Backwards too: the months asked for before must not matter.
    const months = Array.from({ length: 420 }, (_, i) => retirement + i);
    for (const index of [...months, ...months.reverse()]) {
      const b = F.budget(s, index, retirement);
      assert.equal(F.needIn(s, index, retirement), b.need, `${F.monthFromIndex(index)}, retired in ${F.monthFromIndex(retirement)}`);
      assert.equal(F.needIn(s, index, retirement, { essential: true }), b.essentialNeed);
    }
  }
});

test("the dates worked out on their own are those of the whole forecast and plans", () => {
  for (const growth of [3, 4.5, 6, 9]) {
    const s = busyStore();
    s.settings.expectedReturn = growth;
    const whole = F.fiOutlook(s, "2026-11");
    const { fi } = whole.forecast({ coastContribution: 0 }).plans;
    const plans = Object.fromEntries(whole.plans().plans.map((plan) => [plan.key, plan]));
    const after = (month) => (month === null ? null : F.addMonths(month, 1));
    // Each from an outlook of its own: nothing worked out before.
    assert.deepEqual(F.fiOutlook(s, "2026-11").stopsWorking(), { retires: after(fi.fiMonth), runsOut: fi.runsOut });
    assert.deepEqual(F.stopsIn(F.fiOutlook(s, "2026-11")), { work: plans.fi.retires, low: (plans.safe ?? plans.fi).retires });
    assert.equal(F.fiOutlook(s, "2026-11").milestones().fi.month, fi.fiMonth);
  }
});

test("asking for the FI number of never retiring leaves that of other months alone", () => {
  const s = store();
  s.expenses = [{ id: "rent", name: "Rent", category: "", amount: 1000 * EUR, everyMonths: 1, from: null, until: null, active: true, essential: true }];
  const expected = F.fiNumberIn(structuredClone(s), F.monthIndex("2027-01"));
  assert.ok(expected > 0);
  assert.equal(F.fiNumberIn(s, F.retirementIndex({ ...s.settings, birthYear: null })), 0);
  assert.equal(F.fiNumberIn(s, F.monthIndex("2027-01")), expected);
});

test("pay-in dates of a schedule whose year was typed with two digits keep their weekday", () => {
  assert.deepEqual(F.payInDates([{ from: "0026-06", days: [5] }], "0026-06"), ["0026-06-05"]);
});

test("the first month still open is this month, or the month after the latest one with values", () => {
  const entered = (...months) => store({ accounts: [{ id: "a", name: "Broker" }], records: months.map((month) => ({ account: "a", month, value: 1000 * EUR, payIn: 0, oneOff: 0 })) });
  const from = (s) => F.fiOutlook(s, "2026-11").from;
  assert.equal(from(entered("2026-07")), "2026-11", "months without values are settled");
  assert.equal(from(entered("2026-10")), "2026-11");
  assert.equal(from(entered("2026-10", "2026-11")), "2026-12", "this month is entered already");
  assert.equal(from(entered()), "2026-12", "without values the forecast starts from this month");
  assert.equal(F.savePayInSchedule(entered("2026-11"), [2], "2026-11").from, "2026-12");
  assert.equal(F.savePayInSchedule(entered(), [2], "2026-11").from, "2026-11");
});

test("what a what-if costs more comes out of the plan's pay-in, and a month it can't be paid in is a shortfall", () => {
  const s = outlookStore({ value: 10000 * EUR, payIn: 500 * EUR, goal: 3000000 * EUR, settings: { birthYear: 1990, inflation: 3 } });
  const now = "2026-11";
  const from = F.monthIndex("2027-10"); // a year after the latest values
  const price = F.inflated(1, 3, 12);
  const costing = (amount) => F.fiOutlook(s, now, { extra: (index, price) => (index < from ? 0 : amount * EUR * price) });
  const plan = F.fiOutlook(s, now);
  assert.equal(plan.payInAt(from), 500 * EUR);
  assert.equal(plan.shortfall(), null, "nothing to pay for");
  assert.equal(costing(200).payInAt(from - 1), 500 * EUR, "the plan's until then");
  close(costing(200).payInAt(from), (500 - 200 * price) * EUR, "in the money of then");
  close(costing(-200).payInAt(from), (500 + 200 * price) * EUR, "what it saves is paid in");
  assert.ok(costing(200).valueIn(from) < plan.valueIn(from) && costing(200).valueIn(from - 1) === plan.valueIn(from - 1));
  const short = costing(600);
  assert.equal(short.payInAt(from), 0, "never below 0");
  assert.equal(short.shortfall().month, "2027-10");
  close(short.shortfall().amount, (600 - 500 / price) * EUR, "in today's money");
  // Inflation makes 400 more than the 500 paid in after 7,5 years.
  assert.equal(costing(400).shortfall().month, F.addMonths("2026-10", Math.ceil(Math.log(500 / 400) / Math.log(F.inflated(1, 3, 1)))));
});

test("a flat can end what counts now or later, but not what starts at retirement or an Altersvorsorgedepot", () => {
  const s = renting();
  const item = (id, amount, props = {}) => ({ ...s.expenses[0], id, name: id, amount: amount * EUR, ...props });
  s.expenses = [item("rent", 900), item("later", 1000, { from: { month: "2027-05" } }), item("over", 50, { until: { month: "2026-03" } }),
    item("ended", 70, { until: { month: "2026-03" } }), item("off", 2000, { active: false }), item("insurance", 280, { from: { at: "retirement" } })];
  s.income = [{ ...s.income[0], id: "room", amount: 400 * EUR },
    { ...s.income[0], id: "depot", category: F.DEPOT, from: { age: 66 }, until: null, depot: { account: null, contribution: 0, children: [], costs: 0, tax: 0 } }];
  const ids = (store) => Object.values(F.flatEndable(store, "2026-11")).map((items) => items.map((i) => i.id));
  assert.deepEqual(ids(s), [["later", "rent"], ["room"]], "the largest first");
  // What the saved flat ends stays to choose, but for what starts at retirement since.
  const saved = { ...s, flat: { ...FLAT, stops: ["ended", "insurance"], incomeStops: [] } };
  assert.deepEqual(ids(saved), [["later", "rent", "ended"], ["room"]]);
  const all = F.flatWhatIf(s, { ...FLAT, stops: ["rent", "insurance"] }, "2026-11");
  assert.deepEqual(all.store.expenses.filter((e) => e.id.startsWith("flat-stops-")).map((e) => e.id), ["flat-stops-rent"]);
});

test("with the FI number reached, every plan that can turn now turns in the first month still open", () => {
  const s = outlookStore({ value: 900000 * EUR, payIn: 500 * EUR, goal: 300000 * EUR, settings: { birthYear: 1990 } });
  for (const [now, from] of [["2026-10", "2026-11"], ["2026-11", "2026-11"], ["2027-02", "2027-02"]]) { // values to October 2026
    const o = F.fiOutlook(s, now);
    const plan = Object.fromEntries(o.plans().plans.map((p) => [p.key, p]));
    assert.equal(o.from, from);
    assert.equal(plan.fi.retires, from, now);
    assert.equal(plan.coast.stopInvesting === null ? o.plans().months[1] : F.addMonths(plan.coast.stopInvesting, 1), from, now);
    assert.equal(o.stopAfter(null).plan.retires, from, now);
  }
});

test("a what-if leaves the pay-in of the latest month with values alone, also when it arrives the month after", () => {
  // October's pay-in day, Saturday the 31st, moves into November.
  const s = { ...outlookStore({ value: 10000 * EUR, payIn: 500 * EUR, goal: 3000000 * EUR, rate: 0, settings: { birthYear: 1990, inflation: 0 } }), payInSchedules: [{ from: "2026-01", days: [31] }] };
  for (const now of ["2026-10", "2026-11"]) {
    const o = F.fiOutlook(s, now, { extra: () => 500 * EUR });
    assert.equal(o.payInAt(F.monthIndex("2026-10")), 500 * EUR, now);
    assert.equal(o.payInAt(F.monthIndex("2026-11")), 0, now);
    assert.equal(o.valueIn(F.monthIndex("2026-11")), 10500 * EUR, now);
    assert.equal(o.valueIn(F.monthIndex("2026-12")), 10500 * EUR, now);
  }
});
