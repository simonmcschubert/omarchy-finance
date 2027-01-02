// Finance logic: the data file format, money and month parsing, metrics, and
// CSV import and export. No DOM here, so `node --test` covers it.
//
// Money is stored as whole cents (integers): hundredths of the currency set
// in settings. Months are "YYYY-MM" strings.

export const VERSION = 29;

export const KINDS = Object.freeze(["expenses", "income"]);

// What an account holds. Only invested accounts are the portfolio: the FI
// number, Time to FI and the forecast count them alone. Emergency-fund
// accounts are the emergency fund; cash is money that may be spent, such as
// savings for a flat. Net worth counts them all, debts (what is still owed)
// taken off.
export const ACCOUNT_KINDS = Object.freeze(["invested", "cash", "emergency", "property", "pension", "debt"]);

// How numbers are shown, named by how they write a million.
export const NUMBER_FORMATS = Object.freeze(["1.000.000,00", "1,000,000.00"]);

export const DEFAULT_SETTINGS = Object.freeze({
  withdrawalRate: 4,
  bufferPercent: 10,
  currency: "EUR",
  numberFormat: NUMBER_FORMATS[0],
  expectedReturn: 8, // a year, before inflation
  inflation: 3,
  birthYear: null, // not set until entered; the forecast needs it
  retirementAge: 67,
  // The age the money should last to: the forecast ends with its year,
  // and a plan lasts when money is left then.
  lifeExpectancy: 100,
  emergencyMonths: 6, // the emergency fund to keep, in months of expenses
  // What is paid in a month from now on, in cents, for the investment rate
  // and every projection; null: the average pay-in of the last 12 months.
  // Planned changes (store.payInChanges) take over from their month on.
  futurePayIn: null,
  // Whether projections raise pay-ins by the inflation, like expenses: off,
  // every pay-in stays the same amount of money for good.
  payInsRiseWithInflation: false,
  // What the Forecast's Coast plan still pays in a month once Coast FI is
  // reached, in cents: 0 stops paying in. It stays the same amount of
  // money, also with rising pay-ins.
  coastPayIn: 0,
});

// What the birth year and the retirement age may be.
export const BIRTH_YEARS = Object.freeze({ min: 1900, max: 2100 });
export const RETIREMENT_AGES = Object.freeze({ min: 30, max: 80 });
// What the life expectancy may be; it is never below the retirement age.
export const LIFE_EXPECTANCIES = Object.freeze({ min: 50, max: 120 });
// What the emergency fund target may be, in months of expenses.
export const EMERGENCY_MONTHS = Object.freeze({ min: 0, max: 60 });
// What the age an expense or income starts or ends at may be.
export const AGES = Object.freeze({ min: 0, max: 120 });

// The income category of the state pension: built in, in every file, and
// it can't be renamed or deleted. Its income is worked out from Rentenpunkte
// (the item's pension inputs, statePension()).
export const STATE_PENSION = "State pension";

// The income category of the Altersvorsorgedepot: built in like State
// pension. Its income is worked out for each plan from the depot's inputs
// (the item's depot, depotIncome()).
export const DEPOT = "Altersvorsorgedepot";
// Ordinary net income, also used by Living alone on What if.
export const FLATSHARE = "Flatshare";
export const OTHER_PURCHASES = "Other";

// What a new data file starts with; categories can be changed in Settings,
// all but the built-in ones.
export const STARTER_CATEGORIES = Object.freeze({
  expenses: Object.freeze(["Food", "Health", "Housing", "Insurance", "Leisure", "Subscriptions", "Transport"]),
  income: Object.freeze([DEPOT, FLATSHARE, "Side income", STATE_PENSION, "Work"]),
  purchases: Object.freeze(["Appliances", "Clothing & Shoes", "Electronics", "Fitness", "Furniture & Home",
    "Health", "Transport", "Travel", OTHER_PURCHASES]),
});
export const CATEGORY_KINDS = Object.freeze(Object.keys(STARTER_CATEGORIES));

// Replacement plans and the fixed annual allowance fund the estimates.
// The trip list is for reference only.
function emptyPlans() {
  return { purchases: [], tripAllowance: { annual: 0, retirementAnnual: null }, trips: [] };
}

export function emptyStore() {
  return {
    version: VERSION,
    settings: { ...DEFAULT_SETTINGS },
    categories: structuredClone(STARTER_CATEGORIES),
    expenses: [],
    income: [],
    accounts: [],
    records: [],
    events: [],
    payInSchedules: [],
    payInChanges: [],
    flat: null,
    ...emptyPlans(),
  };
}

// ---------------------------------------------------------------- file format

const STORE_KEYS = ["version", "settings", "categories", "expenses", "income", "accounts", "records", "events", "payInSchedules", "payInChanges", "flat", ...Object.keys(emptyPlans())];
const SETTINGS_KEYS = ["withdrawalRate", "bufferPercent", "currency", "numberFormat", "expectedReturn", "inflation", "birthYear", "retirementAge", "lifeExpectancy", "emergencyMonths", "futurePayIn", "payInsRiseWithInflation", "coastPayIn"];
// The settings of versions up to 19, which had no life expectancy.
const SETTINGS_KEYS_V19 = SETTINGS_KEYS.filter((key) => key !== "lifeExpectancy");
const ITEM_KEYS = ["id", "name", "category", "amount", "everyMonths", "from", "until"];
const EXPENSE_KEYS = [...ITEM_KEYS, "active", "essential"];
const INCOME_KEYS_V25 = [...ITEM_KEYS, "pension", "depot"];
const INCOME_KEYS_V26 = [...INCOME_KEYS_V25, "changes"];
const INCOME_KEYS = [...INCOME_KEYS_V26, "active"];
// What a state pension is worked out from, saved so that it can be changed
// later (statePension()): the Rentenpunkte so far and those still to come
// while working, the value of a point in cents, the regular age, and what is
// paid for health and care insurance, in percent. It starts at the item's
// from.age.
const PENSION_KEYS = ["points", "morePoints", "pointValue", "regularAge", "deductions"];
// What an Altersvorsorgedepot is worked out from (depotIncome()): the
// pension account that holds it (its id, or null before there is one),
// what you pay in a month in cents, the last year Kindergeld is paid for
// each child, its costs and the income tax on what it pays out, in percent
// a year and of the payout. It pays out from the item's from.age.
const DEPOT_KEYS = ["account", "contribution", "children", "costs", "tax"];
const ACCOUNT_KEYS = ["id", "name", "kind"];
const RECORD_KEYS = ["month", "account", "value", "payIn", "oneOff"];
const EVENT_KEYS = ["id", "name", "month", "amount"];
const PAY_IN_CHANGE_KEYS = ["id", "from", "amount"];
const FLAT_KEYS = ["month", "price", "costsPercent", "ownMoney", "interest", "fixedYears", "interestAfter", "repayment", "running", "subletting", "stops", "incomeStops"];
const MAX_CENTS = 1e13; // 100 billion; anything bigger is a typo

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A key this version does not know would be dropped on the next save, so a
// file with one is refused instead of being quietly rewritten.
function checkKeys(value, allowed, where) {
  if (!isObject(value)) throw new Error(`${where} is not an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${where} has unknown field "${key}"`);
  }
  for (const key of allowed) {
    if (!(key in value)) throw new Error(`${where} is missing "${key}"`);
  }
}

const PURCHASE_KEYS_V22 = ["id", "name", "amount", "everyMonths", "retirementMonths", "essential"];
const PURCHASE_KEYS_V23 = [...PURCHASE_KEYS_V22, "quantity"];
const PURCHASE_KEYS = [...PURCHASE_KEYS_V23, "category"];
export const REPLACEMENT_MONTHS = Object.freeze([12, 24, 36, 48, 60, 72, 84, 96, 108, 120, 180, 240, 300]);
const TRIP_KEYS = ["id", "name", "month", "planned", "transport", "amount", "costs"];
export const TRANSPORT = ["Flight", "Train", "Car", "Ferry", "Other"];
export const TRIP_COSTS = { transport: "Flights / rail", stay: "Hotel / resort", local: "Local travel", food: "Eating out", other: "Other" };

export function tripTotal(trip) {
  return trip.amount ?? sum(Object.values(trip.costs));
}

export function purchaseCostError(amount, quantity) {
  if (!isCents(amount, { min: 1 })) return "Enter a unit price above zero";
  if (!Number.isSafeInteger(quantity) || quantity < 1) return "Enter a whole number of items, at least 1";
  if (!isCents(amount * quantity)) return "The total price is too large";
  return null;
}

function checkCategoryList(list, kind) {
  if (!Array.isArray(list)) throw new Error(`categories.${kind} is not a list`);
  const seen = new Set();
  list.forEach((name, i) => {
    const where = `categories.${kind}[${i}]`;
    if (!isText(name) || name === "") throw new Error(`${where} is not a name`);
    if (seen.has(name.toLowerCase())) throw new Error(`${where} repeats the name "${name}"`);
    seen.add(name.toLowerCase());
  });
}

function checkPlans(store) {
  // Keep all previously valid intervals, including 6 and 18 months.
  const interval = (months) => isWholeIn(months, { min: 1, max: 120 }) || REPLACEMENT_MONTHS.includes(months);
  checkKeys(store.tripAllowance, ["annual", "retirementAnnual"], "tripAllowance");
  const { annual, retirementAnnual } = store.tripAllowance;
  const valid = (amount) => isCents(amount, { min: 0 });
  if (!valid(annual) || (retirementAnnual !== null && !valid(retirementAnnual))) throw new Error("Enter a non-negative annual trip allowance");
  for (const [kind, keys] of [["purchases", PURCHASE_KEYS], ["trips", TRIP_KEYS]]) {
    const ids = new Set();
    if (!Array.isArray(store[kind])) throw new Error(`${kind} is not a list`);
    store[kind].forEach((item, i) => {
      const where = `${kind}[${i}]`;
      checkKeys(item, keys, where);
      if (!isText(item.id) || !item.id || ids.has(item.id)) throw new Error(`${where} has a missing or repeated id`);
      ids.add(item.id);
      if (!isText(item.name) || !item.name) throw new Error(`${where} has no name`);
      if (kind === "purchases") {
        if (!store.categories.purchases.includes(item.category)) throw new Error(`${where} has a category that is not in categories.purchases`);
        const error = purchaseCostError(item.amount, item.quantity);
        if (error) throw new Error(`${where}: ${error}`);
        const { everyMonths, retirementMonths } = item;
        if (!interval(everyMonths) || (retirementMonths !== null && retirementMonths !== 0 && !interval(retirementMonths))) {
          throw new Error(`${where} has an invalid replacement interval`);
        }
        if (typeof item.essential !== "boolean") throw new Error(`${where}.essential must be true or false`);
      } else {
        if (!isMonth(item.month) || typeof item.planned !== "boolean" || !TRANSPORT.includes(item.transport)) throw new Error(`${where} has an invalid month, status or transport`);
        if (item.amount === null) {
          checkKeys(item.costs, Object.keys(TRIP_COSTS), `${where}.costs`);
          if (!Object.values(item.costs).every(valid)) throw new Error(`${where} has invalid costs`);
        } else if (item.costs !== null) throw new Error(`${where} has both a total and separate costs`);
        if (!valid(tripTotal(item))) throw new Error(`${where} has an invalid total`);
      }
    });
  }
}

export function isCents(value, { min = -MAX_CENTS } = {}) {
  return Number.isSafeInteger(value) && value >= min && value < MAX_CENTS;
}

function isWholeIn(value, { min, max }) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function isText(value) {
  return typeof value === "string" && value.trim() === value;
}

// An ISO 4217 code such as "EUR" or "USD".
export function isCurrency(value) {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

const compareNames = (a, b) => a.localeCompare(b);
const comparePurchaseCategories = (a, b) =>
  Number(a === OTHER_PURCHASES) - Number(b === OTHER_PURCHASES) || compareNames(a, b);

// Version 1 had no currency (always euros) and no list of categories: each
// item had free text. The categories the items use become the list; the
// same name in different case becomes one category, spelled as first seen.
function upgradeFromVersion1(value) {
  checkKeys(value, ["version", "settings", "expenses", "income", "accounts", "records"], "The file");
  checkKeys(value.settings, ["withdrawalRate", "bufferPercent"], "settings");
  const categories = {};
  const items = {};
  for (const kind of KINDS) {
    if (!Array.isArray(value[kind])) throw new Error(`${kind} is not a list`);
    const names = new Map(); // lower case -> spelling
    items[kind] = value[kind].map((item) => {
      if (!isObject(item) || !isText(item.category) || item.category === "") return item;
      const key = item.category.toLowerCase();
      if (!names.has(key)) names.set(key, item.category);
      return { ...item, category: names.get(key) };
    });
    categories[kind] = [...names.values()].sort(compareNames);
  }
  return {
    version: 2,
    settings: { ...value.settings, currency: "EUR" },
    categories,
    expenses: items.expenses,
    income: items.income,
    accounts: value.accounts,
    records: value.records,
  };
}

// Version 2 could not set an expense inactive: every expense was active.
function upgradeFromVersion2(value) {
  const next = { ...value, version: 3 };
  if (Array.isArray(value.expenses)) {
    next.expenses = value.expenses.map((item) => (isObject(item) ? { ...item, active: true } : item));
  }
  return next;
}

// Version 3 had no number format: numbers were shown as the system language
// writes them. Upgraded files get the default.
function upgradeFromVersion3(value) {
  checkKeys(value.settings, ["withdrawalRate", "bufferPercent", "currency"], "settings");
  return { ...value, version: 4, settings: { ...value.settings, numberFormat: DEFAULT_SETTINGS.numberFormat } };
}

// Version 4 had no expected return, so no time to FI. Upgraded files get
// the default of then: 5 % after inflation (version 7 makes it 8 % before).
function upgradeFromVersion4(value) {
  checkKeys(value.settings, ["withdrawalRate", "bufferPercent", "currency", "numberFormat"], "settings");
  return { ...value, version: 5, settings: { ...value.settings, expectedReturn: 5 } };
}

// Version 5 had no birth year and no retirement age, which the forecast
// uses. Upgraded files get no birth year and the default age.
function upgradeFromVersion5(value) {
  checkKeys(value.settings, ["withdrawalRate", "bufferPercent", "currency", "numberFormat", "expectedReturn"], "settings");
  return { ...value, version: 6, settings: { ...value.settings, birthYear: null, retirementAge: DEFAULT_SETTINGS.retirementAge } };
}

// Up to version 6 the expected return was after inflation and every
// projection was in today's money. Now it is before inflation, and
// projections are in the money of each year: expenses and the FI number
// rise by the inflation. Upgraded files get the default inflation, and that
// much more expected return, so the return after inflation stays about the
// same: 5 % becomes 8 %.
function upgradeFromVersion6(value) {
  checkKeys(value.settings, ["withdrawalRate", "bufferPercent", "currency", "numberFormat", "expectedReturn", "birthYear", "retirementAge"], "settings");
  const { expectedReturn } = value.settings;
  const inflation = DEFAULT_SETTINGS.inflation;
  const settings = { ...value.settings, inflation };
  if (typeof expectedReturn === "number") settings.expectedReturn = Math.min(100, Math.round((expectedReturn + inflation) * 100) / 100);
  return { ...value, version: 7, settings };
}

// Version 7 could not mark expenses as essential, for Lean FI: upgraded
// expenses are not.
function upgradeFromVersion7(value) {
  const next = { ...value, version: 8 };
  if (Array.isArray(value.expenses)) {
    next.expenses = value.expenses.map((item) => (isObject(item) ? { ...item, essential: false } : item));
  }
  return next;
}

// Version 8 had no start or end for expenses and income: every one counted
// all the time. Upgraded expenses still do. Upgraded income ends at
// retirement, as it was never counted after it: income was not in the
// forecast.
function upgradeFromVersion8(value) {
  const next = { ...value, version: 9 };
  for (const kind of KINDS) {
    if (!Array.isArray(value[kind])) continue;
    const until = kind === "income" ? { at: "retirement" } : null;
    next[kind] = value[kind].map((item) => (isObject(item) ? { ...item, from: null, until } : item));
  }
  return next;
}

// Version 9 had no one-off amounts: every pay-in was regular, and no
// one-off was planned.
function upgradeFromVersion9(value) {
  const next = { ...value, version: 10, events: [] };
  if (Array.isArray(value.records)) next.records = value.records.map((record) => (isObject(record) ? { ...record, oneOff: 0 } : record));
  return next;
}

// Version 11 had no emergency fund target: upgraded files get the default.
function upgradeFromVersion11(value) {
  const next = { ...value, version: 12 };
  if (isObject(value.settings)) {
    checkKeys(value.settings, SETTINGS_KEYS_V19.filter((key) => !["emergencyMonths", "futurePayIn", "payInsRiseWithInflation", "coastPayIn"].includes(key)), "settings");
    next.settings = { ...value.settings, emergencyMonths: DEFAULT_SETTINGS.emergencyMonths };
  }
  return next;
}

// Version 12 had no future pay-in: projections go on with the average.
function upgradeFromVersion12(value) {
  const next = { ...value, version: 13 };
  if (isObject(value.settings)) {
    checkKeys(value.settings, SETTINGS_KEYS_V19.filter((key) => !["futurePayIn", "payInsRiseWithInflation", "coastPayIn"].includes(key)), "settings");
    next.settings = { ...value.settings, futurePayIn: DEFAULT_SETTINGS.futurePayIn };
  }
  return next;
}

// Version 13 had one future pay-in for good, the same amount of money every
// month: no changes are planned, and pay-ins don't rise with inflation.
function upgradeFromVersion13(value) {
  if (isObject(value) && "payInChanges" in value) throw new Error('The file has unknown field "payInChanges"');
  const next = { ...value, version: 14, payInChanges: [] };
  if (isObject(value.settings)) {
    checkKeys(value.settings, SETTINGS_KEYS_V19.filter((key) => key !== "payInsRiseWithInflation" && key !== "coastPayIn"), "settings");
    next.settings = { ...value.settings, payInsRiseWithInflation: DEFAULT_SETTINGS.payInsRiseWithInflation };
  }
  return next;
}

// Version 14 kept the amount the Coast plan pays in after Coast FI on the
// Forecast page only, for as long as the page was open: it starts at 0.
function upgradeFromVersion14(value) {
  const next = { ...value, version: 15 };
  if (isObject(value.settings)) {
    checkKeys(value.settings, SETTINGS_KEYS_V19.filter((key) => key !== "coastPayIn"), "settings");
    next.settings = { ...value.settings, coastPayIn: DEFAULT_SETTINGS.coastPayIn };
  }
  return next;
}

// Version 15 had no emergency-fund accounts: cash was the emergency fund, so
// every cash account becomes one.
function upgradeFromVersion15(value) {
  const next = { ...value, version: 16 };
  if (Array.isArray(value.accounts)) next.accounts = value.accounts.map((account) => (isObject(account) && account.kind === "cash" ? { ...account, kind: "emergency" } : account));
  return next;
}

// Version 16 had no flat to buy.
function upgradeFromVersion16(value) {
  if (isObject(value) && "flat" in value) throw new Error('The file has unknown field "flat"');
  return { ...value, version: 17, flat: null };
}

// Version 17 had no income that a flat ends: a flat to buy ends none.
function upgradeFromVersion17(value) {
  if (!isObject(value.flat)) return { ...value, version: 18 };
  if ("incomeStops" in value.flat) throw new Error('The file has unknown field "flat.incomeStops"');
  return { ...value, version: 18, flat: { ...value.flat, incomeStops: [] } };
}

// Version 18 had no built-in State pension category, and the state pension
// helper kept none of its inputs: no income has any. The category joins the
// list, a category of the same name in other case becoming it. One income
// goes in it: the helper's, named "State pension", or else the first in that
// category; the others there are left without a category.
function upgradeFromVersion18(value) {
  const next = { ...value, version: 19 };
  const same = (name) => isText(name) && name.toLowerCase() === STATE_PENSION.toLowerCase();
  if (isObject(value.categories) && Array.isArray(value.categories.income)) {
    next.categories = { ...value.categories, income: [...value.categories.income.filter((name) => !same(name)), STATE_PENSION].sort(compareNames) };
  }
  if (Array.isArray(value.income)) {
    const items = value.income.filter(isObject);
    const pension = items.find((item) => item.name === STATE_PENSION) ?? items.find((item) => same(item.category));
    next.income = value.income.map((item) => {
      if (!isObject(item)) return item;
      if ("pension" in item) throw new Error('income has unknown field "pension"');
      const category = item === pension ? STATE_PENSION : same(item.category) ? "" : item.category;
      return { ...item, category, pension: null };
    });
  }
  return next;
}

// Version 19 had no life expectancy: the money had to last to 120, which
// upgraded files keep. Nor had it the built-in Altersvorsorgedepot
// category: it joins the list, a category of the same name in other case
// becoming it. The income that had such a category was entered by hand,
// not worked out from a depot, so it is left without a category; no income
// has depot inputs.
function upgradeFromVersion19(value) {
  const next = { ...value, version: 20 };
  const same = (name) => isText(name) && name.toLowerCase() === DEPOT.toLowerCase();
  if (isObject(value.settings)) {
    checkKeys(value.settings, SETTINGS_KEYS_V19, "settings");
    next.settings = { ...value.settings, lifeExpectancy: 120 };
  }
  if (isObject(value.categories) && Array.isArray(value.categories.income)) {
    next.categories = { ...value.categories, income: [...value.categories.income.filter((name) => !same(name)), DEPOT].sort(compareNames) };
  }
  if (Array.isArray(value.income)) {
    next.income = value.income.map((item) => {
      if (!isObject(item)) return item;
      if ("depot" in item) throw new Error('income has unknown field "depot"');
      return { ...item, category: same(item.category) ? "" : item.category, depot: null };
    });
  }
  return next;
}

// The category list is saved in each file. Update it once so later edits
// in Settings stick. Use any matching custom categories already present.
function upgradeFromVersion24(value) {
  // Check references before adding names that might hide invalid data.
  const old = value.categories?.purchases;
  checkCategoryList(old, "purchases");
  checkPlans(value);
  const removed = "Sports & Hobbies";
  const renamed = "Health & Personal Care";
  const names = old.filter((name) => name !== removed && name !== renamed);
  const add = (name) => {
    const existing = names.find((c) => c.toLowerCase() === name.toLowerCase());
    if (existing) return existing;
    names.push(name);
    return name;
  };
  const health = old.includes(renamed) ? add("Health") : null;
  add("Fitness");
  add("Travel");
  const categories = { ...value.categories, purchases: names.sort(comparePurchaseCategories) };
  const purchases = value.purchases.map((item) => {
    if (item.category === removed) return { ...item, category: OTHER_PURCHASES };
    if (item.category === renamed) return { ...item, category: health };
    return item;
  });
  return { ...value, version: 25, categories, purchases };
}

// Version 10 had broker accounts only: every account is invested.
function upgradeFromVersion10(value) {
  const next = { ...value, version: 11 };
  if (Array.isArray(value.accounts)) next.accounts = value.accounts.map((account) => (isObject(account) ? { ...account, kind: "invested" } : account));
  return next;
}

// A start or end of an expense or income: null (always), { at: "retirement" },
// { age: whole years } (January of the year of that age) or { month:
// "YYYY-MM" } (a start's first month, an end's last month). The end of an
// income (`dated`) may also be { date: "YYYY-MM-DD" }, its last day.
function isBound(value, dated = false) {
  if (value === null) return true;
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  if (keys[0] === "at") return value.at === "retirement";
  if (keys[0] === "age") return isWholeIn(value.age, AGES);
  if (keys[0] === "month") return isMonth(value.month);
  if (keys[0] === "date") return dated && typeof value.date === "string" && parseDate(value.date) === value.date;
  return false;
}

// When an income or pay-in change starts: { month: "YYYY-MM" } or { age: whole
// years } (January of the year of that age), as a start of an expense.
function isChangeStart(value) {
  return isBound(value) && value !== null && !("at" in value);
}

// Check the saved bounds themselves. Two different bounds can land in the
// same month after a birth year edit, which must not make a file unreadable.
function incomeChangesError(item) {
  if (!Array.isArray(item.changes)) return "Income changes must be a list";
  if (item.changes.length && (item.category === STATE_PENSION || item.category === DEPOT)) return "Calculated income cannot have scheduled changes";
  const starts = new Set();
  for (const change of item.changes) {
    if (!isObject(change) || !isChangeStart(change.from)) return "Choose a month or age for each change";
    if (!isCents(change.amount, { min: 0 })) return "Enter a new net amount of 0 or more";
    if (Object.keys(change).length !== 2) return "Income changes take only a start and an amount";
    const key = JSON.stringify(change.from);
    if (starts.has(key)) return "Two income changes start at the same time";
    starts.add(key);
  }
  return null;
}

// Checks a parsed data file. Returns { ok: true, store } or { ok: false, error }.
// `null` (no file yet) is an empty store. Older versions are upgraded.
export function parseStore(value) {
  if (value === null) return { ok: true, store: emptyStore() };
  try {
    if (isObject(value) && value.version === 1) value = upgradeFromVersion1(value);
    if (isObject(value) && value.version === 2) value = upgradeFromVersion2(value);
    if (isObject(value) && value.version === 3) value = upgradeFromVersion3(value);
    if (isObject(value) && value.version === 4) value = upgradeFromVersion4(value);
    if (isObject(value) && value.version === 5) value = upgradeFromVersion5(value);
    if (isObject(value) && value.version === 6) value = upgradeFromVersion6(value);
    if (isObject(value) && value.version === 7) value = upgradeFromVersion7(value);
    if (isObject(value) && value.version === 8) value = upgradeFromVersion8(value);
    if (isObject(value) && value.version === 9) value = upgradeFromVersion9(value);
    if (isObject(value) && value.version === 10) value = upgradeFromVersion10(value);
    if (isObject(value) && value.version === 11) value = upgradeFromVersion11(value);
    if (isObject(value) && value.version === 12) value = upgradeFromVersion12(value);
    if (isObject(value) && value.version === 13) value = upgradeFromVersion13(value);
    if (isObject(value) && value.version === 14) value = upgradeFromVersion14(value);
    if (isObject(value) && value.version === 15) value = upgradeFromVersion15(value);
    if (isObject(value) && value.version === 16) value = upgradeFromVersion16(value);
    if (isObject(value) && value.version === 17) value = upgradeFromVersion17(value);
    if (isObject(value) && value.version === 18) value = upgradeFromVersion18(value);
    if (isObject(value) && value.version === 19) value = upgradeFromVersion19(value);
    // Older files have no pay-in dates. Preserve their month-only one-offs.
    if (isObject(value) && value.version === 20) {
      if ("payInSchedules" in value) throw new Error('The file has unknown field "payInSchedules"');
      if (Array.isArray(value.events)) value.events.forEach((e, i) => checkKeys(e, EVENT_KEYS, `events[${i}]`));
      value = { ...value, version: 21, payInSchedules: [] };
    }
    if (isObject(value) && value.version === 21) {
      for (const key of Object.keys(emptyPlans())) {
        if (key in value) throw new Error(`The file has unknown field "${key}"`);
      }
      value = { ...value, version: 22, ...emptyPlans() };
    }
    // Each existing purchase already represents one replacement at its price.
    if (isObject(value) && value.version === 22) {
      if (!Array.isArray(value.purchases)) throw new Error("purchases is not a list");
      const purchases = value.purchases.map((item, i) => {
        checkKeys(item, PURCHASE_KEYS_V22, `purchases[${i}]`);
        return { ...item, quantity: 1 };
      });
      value = { ...value, version: 23, purchases };
    }
    // Keep the user's order and estimates. Older purchases have no category.
    if (isObject(value) && value.version === 23) {
      checkKeys(value.categories, KINDS, "categories");
      const categories = { ...value.categories, purchases: [...STARTER_CATEGORIES.purchases] };
      if (!Array.isArray(value.purchases)) throw new Error("purchases is not a list");
      const purchases = value.purchases.map((item, i) => {
        checkKeys(item, PURCHASE_KEYS_V23, `purchases[${i}]`);
        return { ...item, category: OTHER_PURCHASES };
      });
      value = { ...value, version: 25, categories, purchases };
    }
    if (isObject(value) && value.version === 24) value = upgradeFromVersion24(value);
    if (isObject(value) && value.version === 25) {
      if (!Array.isArray(value.income)) throw new Error("income is not a list");
      const income = value.income.map((item, i) => {
        checkKeys(item, INCOME_KEYS_V25, `income[${i}]`);
        return { ...item, changes: [] };
      });
      value = { ...value, version: 26, income };
    }
    if (isObject(value) && value.version === 26) {
      if (!Array.isArray(value.income)) throw new Error("income is not a list");
      const income = value.income.map((item, i) => {
        checkKeys(item, INCOME_KEYS_V26, `income[${i}]`);
        return { ...item, active: true };
      });
      value = { ...value, version: 27, income };
    }
    if (isObject(value) && value.version === 27) {
      // Keep every payment in an existing Flatshare category, whatever
      // its spelling. Never infer the category from the payment's name.
      checkCategoryList(value.categories?.income, "income");
      if (!Array.isArray(value.income)) throw new Error("income is not a list");
      const old = value.categories.income.find((name) => name.toLowerCase() === FLATSHARE.toLowerCase());
      const names = value.categories.income.filter((name) => name !== old);
      const categories = { ...value.categories, income: [...names, FLATSHARE].sort(compareNames) };
      const income = value.income.map((item) => old && item?.category === old ? { ...item, category: FLATSHARE } : item);
      value = { ...value, version: 28, categories, income };
    }
    // Version 28 had no income that ends on a date.
    if (isObject(value) && value.version === 28) value = { ...value, version: 29 };
    checkKeys(value, STORE_KEYS, "The file");
    if (Number.isInteger(value.version) && value.version > VERSION) {
      throw new Error(`it was saved by a newer version of Finance (file version ${value.version}); reload the page or update Finance`);
    }
    if (value.version !== VERSION) throw new Error(`unsupported version ${JSON.stringify(value.version)}`);

    checkKeys(value.settings, SETTINGS_KEYS, "settings");
    const { withdrawalRate, bufferPercent, currency, numberFormat, expectedReturn, inflation, birthYear, retirementAge, lifeExpectancy, emergencyMonths, futurePayIn, payInsRiseWithInflation, coastPayIn } = value.settings;
    if (typeof withdrawalRate !== "number" || !(withdrawalRate > 0 && withdrawalRate <= 100)) {
      throw new Error("settings.withdrawalRate must be above 0 and at most 100");
    }
    if (typeof bufferPercent !== "number" || !(bufferPercent >= 0 && bufferPercent <= 100)) {
      throw new Error("settings.bufferPercent must be between 0 and 100");
    }
    if (typeof expectedReturn !== "number" || !(expectedReturn >= 0 && expectedReturn <= 100)) {
      throw new Error("settings.expectedReturn must be between 0 and 100");
    }
    if (typeof inflation !== "number" || !(inflation >= 0 && inflation <= 100)) {
      throw new Error("settings.inflation must be between 0 and 100");
    }
    if (!isCurrency(currency)) throw new Error("settings.currency must be a three-letter code such as EUR");
    if (!NUMBER_FORMATS.includes(numberFormat)) {
      throw new Error(`settings.numberFormat must be ${NUMBER_FORMATS.map((f) => JSON.stringify(f)).join(" or ")}`);
    }
    if (birthYear !== null && !isWholeIn(birthYear, BIRTH_YEARS)) {
      throw new Error(`settings.birthYear must be null or a year from ${BIRTH_YEARS.min} to ${BIRTH_YEARS.max}`);
    }
    if (!isWholeIn(retirementAge, RETIREMENT_AGES)) {
      throw new Error(`settings.retirementAge must be a whole number from ${RETIREMENT_AGES.min} to ${RETIREMENT_AGES.max}`);
    }
    if (!isWholeIn(lifeExpectancy, LIFE_EXPECTANCIES) || lifeExpectancy < retirementAge) {
      throw new Error(`settings.lifeExpectancy must be a whole number from the retirement age to ${LIFE_EXPECTANCIES.max}, and at least ${LIFE_EXPECTANCIES.min}`);
    }
    if (!isWholeIn(emergencyMonths, EMERGENCY_MONTHS)) {
      throw new Error(`settings.emergencyMonths must be a whole number from ${EMERGENCY_MONTHS.min} to ${EMERGENCY_MONTHS.max}`);
    }
    if (futurePayIn !== null && !isCents(futurePayIn, { min: 0 })) {
      throw new Error("settings.futurePayIn must be null or a number of cents, not negative");
    }
    if (typeof payInsRiseWithInflation !== "boolean") throw new Error("settings.payInsRiseWithInflation must be true or false");
    if (!isCents(coastPayIn, { min: 0 })) throw new Error("settings.coastPayIn must be a number of cents, not negative");

    checkKeys(value.categories, CATEGORY_KINDS, "categories");
    for (const kind of CATEGORY_KINDS) checkCategoryList(value.categories[kind], kind);
    for (const name of [STATE_PENSION, DEPOT, FLATSHARE]) if (!value.categories.income.includes(name)) throw new Error(`categories.income is missing "${name}"`);
    if (!value.categories.purchases.includes(OTHER_PURCHASES)) throw new Error(`categories.purchases is missing "${OTHER_PURCHASES}"`);
    checkPlans(value);

    const ids = new Set();
    for (const kind of KINDS) {
      if (!Array.isArray(value[kind])) throw new Error(`${kind} is not a list`);
      value[kind].forEach((item, i) => {
        const where = `${kind}[${i}]`;
        checkKeys(item, kind === "expenses" ? EXPENSE_KEYS : INCOME_KEYS, where);
        if (!isText(item.id) || item.id === "" || ids.has(item.id)) throw new Error(`${where} has a missing or repeated id`);
        ids.add(item.id);
        if (!isText(item.name) || item.name === "") throw new Error(`${where} has no name`);
        if (item.category !== "" && !value.categories[kind].includes(item.category)) {
          throw new Error(`${where} has a category that is not in categories.${kind}`);
        }
        // An Altersvorsorgedepot's amount is worked out, and may come to 0.
        const least = kind === "income" && item.category === DEPOT ? 0 : 1;
        if (!isCents(item.amount, { min: least })) throw new Error(`${where} amount must be ${least ? "a positive number of cents" : "a number of cents, not negative"}`);
        if (!Number.isInteger(item.everyMonths) || item.everyMonths < 1 || item.everyMonths > 120) {
          throw new Error(`${where} everyMonths must be a whole number from 1 to 120`);
        }
        if (!isBound(item.from)) throw new Error(`${where} from must be null, a month, an age or retirement`);
        if (!isBound(item.until, kind === "income")) throw new Error(`${where} until must be null, a month, an age or retirement${kind === "income" ? ", or a date" : ""}`);
        if (typeof item.active !== "boolean") throw new Error(`${where} active must be true or false`);
        if (kind === "expenses" && typeof item.essential !== "boolean") throw new Error(`${where} essential must be true or false`);
        if (kind === "income") {
          if (isObject(item.pension)) checkKeys(item.pension, PENSION_KEYS, `${where}.pension`);
          if (isObject(item.depot)) checkKeys(item.depot, DEPOT_KEYS, `${where}.depot`);
          const error = pensionError(item) ?? depotError(item) ?? incomeChangesError(item);
          if (error) throw new Error(`${where}: ${error}`);
        }
      });
    }
    if (value.income.filter((item) => item.category === STATE_PENSION).length > 1) throw new Error("income has more than one state pension");
    if (value.income.filter((item) => item.category === DEPOT).length > 1) throw new Error(`income has more than one ${DEPOT}`);

    if (!Array.isArray(value.accounts)) throw new Error("accounts is not a list");
    const accountIds = new Set();
    const accountNames = new Set();
    value.accounts.forEach((account, i) => {
      const where = `accounts[${i}]`;
      checkKeys(account, ACCOUNT_KEYS, where);
      if (!isText(account.id) || account.id === "" || accountIds.has(account.id)) throw new Error(`${where} has a missing or repeated id`);
      if (!isText(account.name) || account.name === "") throw new Error(`${where} has no name`);
      const key = account.name.toLowerCase();
      if (accountNames.has(key)) throw new Error(`${where} repeats the name "${account.name}"`);
      if (!ACCOUNT_KINDS.includes(account.kind)) throw new Error(`${where} kind must be ${ACCOUNT_KINDS.join(", ")}`);
      accountIds.add(account.id);
      accountNames.add(key);
    });
    value.income.forEach((item, i) => {
      const error = depotAccountError(item, value.accounts);
      if (error) throw new Error(`income[${i}]: ${error}`);
    });

    if (!Array.isArray(value.records)) throw new Error("records is not a list");
    const seen = new Set();
    value.records.forEach((record, i) => {
      const where = `records[${i}]`;
      checkKeys(record, RECORD_KEYS, where);
      if (!isMonth(record.month)) throw new Error(`${where} has an invalid month`);
      if (!accountIds.has(record.account)) throw new Error(`${where} names an unknown account`);
      const key = `${record.month} ${record.account}`;
      if (seen.has(key)) throw new Error(`${where} repeats a month for the same account`);
      seen.add(key);
      if (!isCents(record.value, { min: 0 })) throw new Error(`${where} value must be zero or more cents`);
      if (!isCents(record.payIn)) throw new Error(`${where} payIn must be a number of cents`);
      if (!isCents(record.oneOff)) throw new Error(`${where} oneOff must be a number of cents`);
    });

    if (!Array.isArray(value.events)) throw new Error("events is not a list");
    const eventIds = new Set();
    value.events.forEach((event, i) => {
      const where = `events[${i}]`;
      checkKeys(event, event?.day === undefined ? EVENT_KEYS : [...EVENT_KEYS, "day"], where);
      if (!isText(event.id) || event.id === "" || eventIds.has(event.id)) throw new Error(`${where} has a missing or repeated id`);
      eventIds.add(event.id);
      if (!isText(event.name) || event.name === "") throw new Error(`${where} has no name`);
      if (!isMonth(event.month)) throw new Error(`${where} has an invalid month`);
      if (event.day !== undefined && !validDay(event.month, event.day)) throw new Error(`${where} has an invalid day`);
      if (!isCents(event.amount) || event.amount === 0) throw new Error(`${where} amount must be a number of cents other than 0`);
    });

    if (!Array.isArray(value.payInSchedules)) throw new Error("payInSchedules is not a list");
    value.payInSchedules.forEach((schedule, i) => {
      const where = `payInSchedules[${i}]`;
      checkKeys(schedule, ["from", "days"], where);
      if (!isMonth(schedule.from) || (i > 0 && value.payInSchedules[i - 1].from >= schedule.from)) throw new Error(`${where} has an invalid start month`);
      if (!validPayInDays(schedule.days)) throw new Error(`${where} needs one or two different days from 1 to 31`);
    });

    if (!Array.isArray(value.payInChanges)) throw new Error("payInChanges is not a list");
    const changeIds = new Set();
    const starts = new Set();
    value.payInChanges.forEach((change, i) => {
      const where = `payInChanges[${i}]`;
      checkKeys(change, PAY_IN_CHANGE_KEYS, where);
      if (!isText(change.id) || change.id === "" || changeIds.has(change.id)) throw new Error(`${where} has a missing or repeated id`);
      changeIds.add(change.id);
      if (!isChangeStart(change.from)) throw new Error(`${where} from must be a month or an age`);
      const start = JSON.stringify(change.from);
      if (starts.has(start)) throw new Error(`${where} starts when another change does`);
      starts.add(start);
      if (change.amount !== null && !isCents(change.amount, { min: 0 })) {
        throw new Error(`${where} amount must be null (the average) or a number of cents, not negative`);
      }
    });

    if (value.flat !== null) {
      const error = flatError(value.flat, value.expenses, value.income);
      if (error) throw new Error(`flat ${error}`);
    }
  } catch (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true, store: structuredClone(value) };
}

// ---------------------------------------------------------------- numbers

// ISO 4217 codes such as EUR or USD, from the JavaScript engine.
const CURRENCY_CODES = new Set(Intl.supportedValuesOf("currency"));

// Reads an amount typed or pasted in either German or English style:
// "1.234,56", "1,234.56", "1234,5", "€ 12", "USD 12", "-50". A single
// separator followed by exactly three digits is a thousands separator
// ("1.234" is 1234), because money never has three decimals. Currency signs
// and a three-letter code before or after the number are left out.
// Returns { ok: true, cents } or { ok: false, error }. The error never
// repeats the text, which may be an amount hidden on screen.
export function parseMoney(text) {
  let s = String(text ?? "")
    .replace(/[\s\u00a0\u202f']/g, "")
    .replace(/\p{Sc}/gu, "")
    .replace(/^([-−+]?)([a-z]{3})(?=[-−+]?[0-9.,])|(?<=[0-9.,])([a-z]{3})$/i, (match, sign, before, after) =>
      CURRENCY_CODES.has((before ?? after).toUpperCase()) ? (sign ?? "") : match);
  let sign = 1;
  if (/^[-−]/.test(s)) {
    sign = -1;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  if (s === "") return { ok: false, error: "Enter an amount" };
  if (!/^[0-9.,]+$/.test(s) || !/[0-9]/.test(s)) return { ok: false, error: "Not an amount" };

  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let whole = s;
  let fraction = "";

  if (lastDot !== -1 && lastComma !== -1) {
    const decimal = lastDot > lastComma ? "." : ",";
    const at = s.lastIndexOf(decimal);
    whole = s.slice(0, at);
    fraction = s.slice(at + 1);
    if (whole.includes(decimal)) return { ok: false, error: "Not an amount" };
    whole = groupedWhole(whole, decimal === "." ? "," : ".");
    if (whole === null) return { ok: false, error: "Misplaced thousands separators" };
  } else if (lastDot !== -1 || lastComma !== -1) {
    const sep = lastDot !== -1 ? "." : ",";
    const parts = s.split(sep);
    if (parts.length > 2) {
      whole = groupedWhole(s, sep);
      if (whole === null) return { ok: false, error: "Misplaced thousands separators" };
    } else if (parts[1].length === 3) {
      if (/^0*$/.test(parts[0])) return { ok: false, error: "More than two decimals" };
      whole = groupedWhole(s, sep);
      if (whole === null) return { ok: false, error: "Misplaced thousands separators" };
    } else {
      whole = parts[0];
      fraction = parts[1];
    }
  }

  if (whole === "") whole = "0";
  if (!/^[0-9]+$/.test(whole) || !/^[0-9]{0,2}$/.test(fraction)) {
    return { ok: false, error: fraction.length > 2 ? "More than two decimals" : "Not an amount" };
  }
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents) || cents >= MAX_CENTS) return { ok: false, error: "Too large" };
  return { ok: true, cents: sign * cents || 0 };
}

// "1.234.567" with sep "." -> "1234567"; null when the groups are not 1-3
// digits followed by groups of exactly 3.
function groupedWhole(s, sep) {
  if (!s.includes(sep)) return s;
  const groups = s.split(sep);
  if (!/^[0-9]{1,3}$/.test(groups[0])) return null;
  if (!groups.slice(1).every((g) => /^[0-9]{3}$/.test(g))) return null;
  return groups.join("");
}

// A percentage such as "3,5", "4 %" or "3.333333", with at most `decimals`
// decimals. "." and "," are both read as the decimal sign: unlike money, a
// percentage has no thousands, so "3.500" is 3.5. Returns { ok, value } or
// { ok, error }.
export function parsePercent(text, { decimals = 2 } = {}) {
  const s = String(text ?? "").replace(/[\s  %]/g, "");
  if (s === "") return { ok: false, error: "Enter a percentage" };
  const m = /^([0-9]*)(?:[.,]([0-9]*))?$/.exec(s);
  if (!m || !/[0-9]/.test(s)) return { ok: false, error: `"${text}" is not a percentage` };
  const fraction = m[2] ?? "";
  if (fraction.length > decimals) return { ok: false, error: `"${text}" has more than ${decimals} decimals` };
  return { ok: true, value: Number(`${m[1] || "0"}.${fraction || "0"}`) };
}

// ---------------------------------------------------------------- months

export function isMonth(value) {
  return typeof value === "string" && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function monthIndex(month) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
}

export function monthFromIndex(index) {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

export function addMonths(month, n) {
  return monthFromIndex(monthIndex(month) + n);
}

export function currentMonth(date = new Date()) {
  return monthFromIndex(date.getFullYear() * 12 + date.getMonth());
}

export function daysInMonth(month) {
  return daysAt(monthIndex(month));
}

// The same for a month index.
function daysAt(index) {
  const month = index % 12;
  if (month !== 1) return month === 3 || month === 5 || month === 8 || month === 10 ? 30 : 31;
  const year = Math.floor(index / 12);
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
}

const validDay = (month, day) => isWholeIn(day, { min: 1, max: daysInMonth(month) });
const validPayInDays = (days) => Array.isArray(days) && (days.length === 1 || days.length === 2)
  && days.every((day, i) => isWholeIn(day, { min: 1, max: 31 }) && (!i || day > days[i - 1]));

// Gregorian Easter Sunday (Meeus/Jones/Butcher). Use UTC calendar dates
// throughout so daylight saving time cannot move a payment by a day.
function easterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const f = Math.floor((b + 8) / 25);
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - f + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return Date.UTC(year, 2, 22 + h + l - 7 * m);
}

// Euro settlement days: https://www.ecb.europa.eu/paym/target/t2/html/index.en.html
// For the day `day` of the month index `index`.
function targetClosed(index, day) {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  // Not Date.UTC, which takes the years 0 to 99 for 1900 to 1999.
  const date = new Date(0);
  const time = date.setUTCFullYear(year, month - 1, day);
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return true;
  if (month === 1 || month === 5) return day === 1;
  if (month === 12) return day === 25 || day === 26;
  if (month !== 3 && month !== 4) return false;
  const sinceEaster = (time - easterSunday(year)) / 86400000;
  return sinceEaster === -2 || sinceEaster === 1;
}

// First use the last calendar day if the chosen day doesn't exist, then
// move forward to the next open day, even into another month or year.
export function payInDates(schedules, month) {
  return paymentDays(schedules, monthIndex(month)).map(({ index, day }) => `${monthFromIndex(index)}-${String(day).padStart(2, "0")}`);
}

// payInDates() for a month index, each as { index: the month it falls in,
// day }. Kept per schedules: the projections ask for the same months again
// and again.
const dayCaches = new WeakMap();
function paymentDays(schedules, index) {
  if (!dayCaches.has(schedules)) dayCaches.set(schedules, new Map());
  const known = dayCaches.get(schedules);
  if (!known.has(index)) known.set(index, daysOf(schedules, index));
  return known.get(index);
}
function daysOf(schedules, index) {
  const month = monthFromIndex(index);
  const schedule = schedules.findLast((s) => s.from <= month);
  if (!schedule) return [];
  return schedule.days.map((chosen) => {
    const date = { index, day: Math.min(chosen, daysAt(index)) };
    while (targetClosed(date.index, date.day)) {
      date.day++;
      if (date.day > daysAt(date.index)) Object.assign(date, { index: date.index + 1, day: 1 });
    }
    return date;
  });
}

// Fraction of a month (an index) elapsed at the beginning of a payment day.
const elapsed = (index, day) => (day - 1) / daysAt(index);

// Reads a date as "2026-10-31", "2026.10.31", "31.10.2026" or "31/10/2026" (day and
// month may have one digit). Returns "YYYY-MM-DD", or null for any other
// format or a day the month does not have.
export function parseDate(text) {
  const s = String(text ?? "").trim();
  let year;
  let month;
  let day;
  let m;
  if ((m = /^([0-9]{4})([-.])([0-9]{1,2})\2([0-9]{1,2})$/.exec(s))) {
    [year, month, day] = [m[1], m[3], m[4]];
  } else if ((m = /^([0-9]{1,2})([./])([0-9]{1,2})\2([0-9]{4})$/.exec(s))) {
    [day, month, year] = [m[1], m[3], m[4]];
  } else {
    return null;
  }
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  if (mo < 1 || mo > 12 || y < 1900 || y > 2200) return null;
  const ym = `${year}-${String(mo).padStart(2, "0")}`;
  if (d < 1 || d > daysInMonth(ym)) return null;
  return `${ym}-${String(d).padStart(2, "0")}`;
}

// Reads a month as typed: its number, then the year, as "1 2027",
// "01/2027", "1.2027" or only the digits, "12027" (five digits: a month
// of one digit) or "012027"; or year first, "2027-01". The year has four
// digits, so the digits alone are never ambiguous. Returns "YYYY-MM", or
// null for any other text or a month that is not 1 to 12.
export function parseMonth(text) {
  const s = String(text ?? "").trim();
  let m;
  let month;
  let year;
  if ((m = /^([0-9]{1,2})[\s./-]*([0-9]{4})$/.exec(s))) [month, year] = [m[1], m[2]];
  else if ((m = /^([0-9]{4})\s*[./-]\s*([0-9]{1,2})$/.exec(s))) [year, month] = [m[1], m[2]];
  else return null;
  const mo = Number(month);
  if (mo < 1 || mo > 12) return null;
  return `${year}-${String(mo).padStart(2, "0")}`;
}

// "2027-01" as a month field shows it: "01/2027".
export function monthToText(month) {
  return `${month.slice(5, 7)}/${month.slice(0, 4)}`;
}

// ---------------------------------------------------------------- budget
// What counts in a month: the one rule for which expenses and income count
// when, and for the buffer. Pages read budget(); the projections loop over
// needIn, its fast form.

export function monthlyAmount(item) {
  return item.amount / item.everyMonths;
}

// The month index retirement starts in: January of the year of the
// retirement age. Infinity without a year of birth.
export function retirementIndex({ birthYear, retirementAge }) {
  return birthYear == null ? Infinity : (birthYear + retirementAge) * 12;
}

// The month index a start or end falls on, where `retirement` is the month
// index retirement starts in. A start is the first month that counts; an
// end the first month that no longer does (the month after an end month, or
// after the month of an end date, which counts in part: incomeAt).
// An age without a year of birth is never reached.
function boundIndex(bound, end, birthYear, retirement) {
  if (bound === null) return end ? Infinity : -Infinity;
  if (bound.at === "retirement") return retirement;
  if ("age" in bound) return birthYear == null ? Infinity : (birthYear + bound.age) * 12;
  return monthIndex(bound.month ?? bound.date) + (end ? 1 : 0);
}

export function changeIndex(change, birthYear) {
  return boundIndex(change.from, false, birthYear, Infinity);
}

// An income that ends on a date counts only its days in its last month:
// ending on 15 June, half of June's amount.
function lastDaysOf(item, index) {
  const date = item.until?.date;
  if (!date || monthIndex(date) !== index) return item;
  return { ...item, amount: (item.amount * Number(date.slice(8))) / daysInMonth(date.slice(0, 7)) };
}

// What an income that counts in the month of `index` pays in it.
const incomeAt = (item, index, birthYear) => lastDaysOf(scheduledAt(item, index, birthYear), index);

// Use the last change that has started, keeping the original amount for
// the editor. Re-evaluate ages against the current year of birth.
function scheduledAt(item, index, birthYear) {
  if (!item.changes?.length) return item;
  let latest = -Infinity;
  let amount = item.amount;
  for (const change of item.changes) {
    const at = changeIndex(change, birthYear);
    if (at <= index && at >= latest) {
      latest = at;
      amount = change.amount;
    }
  }
  return { ...item, amount };
}

// The months an expense or income counts in, as month indexes: from (the
// first) and until (the first after the last); -Infinity and Infinity when
// open.
export function itemWindow(item, birthYear, retirement) {
  return {
    from: boundIndex(item.from ?? null, false, birthYear, retirement),
    until: boundIndex(item.until ?? null, true, birthYear, retirement),
  };
}

// Where an expense or income stands in the month of `index` when retirement
// starts in the month of `retirement`: "now" (it counts), "later" (it
// starts after), "ended", or "inactive" (an item switched off, which
// counts nowhere).
function statusIn(item, index, birthYear, retirement) {
  if (item.active === false) return "inactive";
  const { from, until } = itemWindow(item, birthYear, retirement);
  if (from <= index && index < until) return "now";
  return from > index ? "later" : "ended";
}

const countsIn = (item, index, birthYear, retirement) => statusIn(item, index, birthYear, retirement) === "now";

// The buffer on `amount` of expenses.
const bufferOn = (amount, settings) => (amount * settings.bufferPercent) / 100;

export function hasExpenses(store) {
  return store.expenses.some((item) => item.active !== false) || store.purchases.length > 0 ||
    store.tripAllowance.annual > 0 || store.tripAllowance.retirementAnnual > 0;
}

// A null retirement interval keeps the current one. Zero stops replacing it.
export function replacementCost(item, retired) {
  const months = retired ? item.retirementMonths ?? item.everyMonths : item.everyMonths;
  return months === 0 ? 0 : (item.amount * item.quantity) / months;
}

function monthlyCosts(store, items, retired, essential) {
  const included = (item) => !essential || item.essential;
  const regular = sum(items.filter(included).map(monthlyAmount));
  const purchases = sum(store.purchases.filter(included).map((item) => replacementCost(item, retired)));
  const { annual, retirementAnnual } = store.tripAllowance;
  const trips = essential ? 0 : (retired ? retirementAnnual ?? annual : annual) / 12;
  const monthly = regular + purchases + trips;
  const buffer = bufferOn(regular, store.settings);
  return { regular, purchases, trips, monthly, buffer, total: monthly + buffer };
}

// The budget of the month of `index` when retirement starts in the month of
// `retirement` (by default when the settings say). Amounts are a month, in
// today's money, and may carry fractions of a cent. An Altersvorsorgedepot
// pays what it would for that retirement at the expected return
// (incomeIn).
// Returns {
//   expenses: { now, later, ended, inactive: the expenses by where they
//     stand (statusIn), in the store's order; monthly: those that count,
//     without the buffer; buffer; total: with it; essential: { regular
//     (minimum living costs), monthly (basic living costs), total (with buffer) } },
//   income: { now, later, ended, inactive, monthly },
//   need: what the portfolio pays when retired then: the total less the
//     income, never below 0,
//   essentialNeed: the same for the essential expenses only (Lean FI),
// }
export function budget(store, index, retirement = retirementIndex(store.settings)) {
  const { settings } = store;
  const sorted = (items) => {
    const lists = { now: [], later: [], ended: [], inactive: [] };
    for (const item of items) lists[statusIn(item, index, settings.birthYear, retirement)].push(item);
    return lists;
  };
  const expenses = sorted(store.expenses);
  const income = sorted(incomeIn(store, retirement).map((item) => {
    // One that has ended keeps its last full amount in the list.
    const { until } = itemWindow(item, settings.birthYear, retirement);
    return lastDaysOf(scheduledAt(item, Math.min(index, until - 1), settings.birthYear), index);
  }));
  const costs = monthlyCosts(store, expenses.now, index >= retirement, false);
  const essential = monthlyCosts(store, expenses.now, index >= retirement, true);
  const incomeMonthly = sum(income.now.map(monthlyAmount));
  return {
    expenses: { ...expenses, ...costs,
      essential: { regular: essential.regular, monthly: essential.monthly, total: essential.total } },
    income: { ...income, monthly: incomeMonthly },
    need: Math.max(0, costs.total - incomeMonthly),
    essentialNeed: Math.max(0, essential.total - incomeMonthly),
  };
}

// The month indexes, in order and each once, at which a start, an end or an
// income change moves what `items` come to, for a plan that retires in the
// month of `retirement`. With `parts`, also the last month of an income that
// ends on a date.
function edgesOf(items, birthYear, retirement, { parts = false } = {}) {
  const edges = new Set();
  for (const item of items) {
    if (item.active === false) continue;
    const { from, until } = itemWindow(item, birthYear, retirement);
    edges.add(from).add(until);
    if (parts && item.until?.date) edges.add(until - 1);
    for (const change of item.changes ?? []) {
      const at = changeIndex(change, birthYear);
      if (at > from && at < until) edges.add(at);
    }
  }
  return [...edges].filter(Number.isFinite).sort((a, b) => a - b);
}

// work(index) for a result that changes only at `edges` (month indexes, in
// order): worked out once for each stretch of months between two of them.
function byStretch(edges, work) {
  const known = [];
  let k = 0; // the stretch asked for last: the next one is mostly close by
  return (index) => {
    // Never (Infinity, without a year of birth) is in no stretch of months:
    // by then even what has no end is over.
    if (!Number.isFinite(index)) return work(index);
    while (k < edges.length && edges[k] <= index) k++;
    while (k > 0 && edges[k - 1] > index) k--;
    return (known[k] ??= { result: work(index) }).result;
  };
}

// work(index), each month index from `first` on worked out once.
function byIndex(first, work) {
  const known = [];
  return (index) => (index < first ? work(index) : (known[index - first] ??= work(index)));
}

// work(), worked out once, when first asked for.
function once(work) {
  let known = null;
  return () => (known ??= { result: work() }).result;
}

// What the portfolio pays once retired, per store and expenses counted:
// { edges: the months it can change in, need(index, retirement, growth) for
// an `index` from the retirement on, fiNumbers: fiNumberParts() by month }.
// From then on, what starts at retirement has started and what ends there has
// ended, whenever that was: so each stretch between two edges needs the same,
// but for an Altersvorsorgedepot, which pays what its plan paid in.
// Stores are never changed, only replaced.
const retiredCaches = new WeakMap();
function retiredNeeds(store, { essential = false, minimum = false } = {}) {
  if (!retiredCaches.has(store)) retiredCaches.set(store, {});
  const cache = retiredCaches.get(store);
  const counting = minimum ? "minimum" : essential ? "essential" : "all";
  if (cache[counting]) return cache[counting];
  const { birthYear, expectedReturn } = store.settings;
  const edges = edgesOf([...store.expenses, ...store.income], birthYear, -Infinity, { parts: true });
  // What an Altersvorsorgedepot pays a month: for good from its age on, the
  // same every month (depotError). Asked stretch by stretch for one plan.
  const depots = new Map(store.income.filter(isDepot).map((item) => {
    let last = {};
    return [item, (retirement, growth) => {
      if (last.retirement !== retirement || last.growth !== growth) last = { retirement, growth, paid: monthlyAmount(atDepotIncome(store, item, retirement, growth)) };
      return last.paid;
    }];
  }));
  const stretch = byStretch(edges, (index) => {
    const counts = (item) => countsIn(item, index, birthYear, index);
    const costs = monthlyCosts(store, store.expenses.filter(counts), true, essential || minimum);
    const total = minimum ? costs.regular : costs.total;
    const items = store.income.filter(counts);
    const income = items.map((item) => (depots.has(item) ? 0 : monthlyAmount(incomeAt(item, index, birthYear))));
    const open = items.flatMap((item, at) => (depots.has(item) ? [{ at, paid: depots.get(item) }] : []));
    if (!open.length) return Math.max(0, total - sum(income));
    return (retirement, growth) => {
      // In its place: added up in another order, the sum could differ in
      // its last digit.
      for (const { at, paid } of open) income[at] = paid(retirement, growth);
      return Math.max(0, total - sum(income));
    };
  });
  return cache[counting] = {
    edges,
    need(index, retirement, growth = expectedReturn) {
      const need = stretch(index);
      return typeof need === "function" ? need(retirement, growth) : need;
    },
    fiNumbers: new Map(),
  };
}

// budget(store, index, retirement).need, or .essentialNeed with essential,
// without the lists. An Altersvorsorgedepot grows by `growth` % a year (the
// expected return by default), as budget() has it. With minimum (Barebones
// FI), only the minimum living costs less the income: no purchases, trips or
// buffer. Fast once retired (retiredNeeds), where the projections ask for it
// month after month.
export function needIn(store, index, retirement, { essential = false, minimum = false, growth } = {}) {
  if (index >= retirement) return retiredNeeds(store, { essential, minimum }).need(index, retirement, growth);
  const { birthYear } = store.settings;
  const counts = (item) => countsIn(item, index, birthYear, retirement);
  const expenses = monthlyCosts(store, store.expenses.filter(counts), false, essential || minimum);
  const income = sum(incomeIn(store, retirement, growth).filter(counts).map((item) => monthlyAmount(incomeAt(item, index, birthYear))));
  return Math.max(0, (minimum ? expenses.regular : expenses.total) - income);
}

// Inactive items stay in the list but count nowhere.
export function counted(items) {
  return items.filter((item) => item.active !== false);
}

function sum(values) {
  return values.reduce((total, v) => total + v, 0);
}

// ---------------------------------------------------------------- metrics

// One entry per month from the first to the last recorded month, gaps
// included. An account without a value in a month keeps its last value.
// payIn counts only that month's regular pay-ins, oneOff its one-off ones
// (an inheritance in, a house deposit out): those count as paid in, but not
// for the average pay-in. invested is the running total of what went into
// the accounts: each account's value in its first month (what it held when
// tracking began), then its pay-ins and one-offs. value - invested is the
// gain since tracking began. Keep gross withdrawals when present so
// simultaneous payments in and out can be distinguished for total return.
// Only invested accounts count; see netWorthSeries for all of them.
export function portfolioSeries(store) {
  const { records, accounts, payInSchedules } = store;
  const known = seriesCaches.get(records);
  if (known && known.accounts === accounts && known.payInSchedules === payInSchedules) return known.series;
  const series = seriesIn(store);
  seriesCaches.set(records, { accounts, payInSchedules, series });
  return series;
}
// The last one per list of records: every outlook of a what-if starts from
// the same one.
const seriesCaches = new WeakMap();
function seriesIn(store) {
  const portfolio = new Set(store.accounts.filter((a) => (a.kind ?? "invested") === "invested").map((a) => a.id));
  const records = store.records.filter((record) => portfolio.has(record.account));
  if (records.length === 0) return [];
  const byMonth = new Map();
  for (const record of records) {
    const index = monthIndex(record.month);
    if (!byMonth.has(index)) byMonth.set(index, []);
    byMonth.get(index).push(record);
  }
  const indexes = [...byMonth.keys()];
  const first = Math.min(...indexes);
  const last = Math.max(...indexes);
  const latest = new Map(); // account id -> last known value
  const series = [];
  let invested = 0;
  for (let index = first; index <= last; index++) {
    let payIn = 0;
    let deposits = 0;
    let withdrawn = 0;
    let oneOff = 0;
    const before = invested;
    for (const record of byMonth.get(index) ?? []) {
      // The first value already holds that month's pay-in.
      if (latest.has(record.account)) {
        deposits += Math.max(0, record.payIn);
        withdrawn += Math.max(0, -record.payIn) + Math.max(0, -(record.oneOff ?? 0));
        invested += record.payIn + (record.oneOff ?? 0);
      } else {
        invested += record.value;
      }
      latest.set(record.account, record.value);
      payIn += record.payIn;
      oneOff += record.oneOff ?? 0;
    }
    const month = monthFromIndex(index);
    const row = { month, value: sum([...latest.values()]), payIn, oneOff, invested };
    if (withdrawn) row.withdrawn = withdrawn;
    if (deposits > 0 && store.payInSchedules?.length) {
      // Entered totals are for the month they arrived. Include any date
      // carried over from last month, without inventing a second deposit.
      const dates = [index - 1, index].flatMap((i) => paymentDays(store.payInSchedules, i)).filter((date) => date.index === index);
      if (dates.length) {
        row.flows = dates.map(({ day }) => ({ at: elapsed(index, day), amount: deposits / dates.length }));
        const other = invested - before - deposits;
        if (other) row.flows.push({ at: 0.5, amount: other });
      }
    }
    series.push(row);
  }
  return series;
}

// Net worth by month, from the first to the last month with a value of any
// account: each account with its last value, as in portfolioSeries.
// Returns [{ month, total, kinds: { invested, cash, emergency, property,
// pension, debt } }], total being all of them less the debts.
export function netWorthSeries(store) {
  if (store.records.length === 0) return [];
  const kindOf = new Map(store.accounts.map((a) => [a.id, a.kind ?? "invested"]));
  const byMonth = new Map();
  for (const record of store.records) {
    const index = monthIndex(record.month);
    if (!byMonth.has(index)) byMonth.set(index, []);
    byMonth.get(index).push(record);
  }
  const indexes = [...byMonth.keys()];
  const latest = new Map();
  const series = [];
  for (let index = Math.min(...indexes); index <= Math.max(...indexes); index++) {
    for (const record of byMonth.get(index) ?? []) latest.set(record.account, record.value);
    const kinds = Object.fromEntries(ACCOUNT_KINDS.map((kind) => [kind, 0]));
    for (const [account, value] of latest) kinds[kindOf.get(account)] += value;
    const total = sum(ACCOUNT_KINDS.map((kind) => (kind === "debt" ? -kinds[kind] : kinds[kind])));
    series.push({ month: monthFromIndex(index), total, kinds });
  }
  return series;
}

// How long `cash`, the emergency fund, pays `expenses` (a month): { cash,
// months (null without expenses), target (months), short (what is missing
// to the target, 0 when none) }.
export function emergencyFund(cash, expenses, target) {
  const months = coverage(cash, expenses);
  return { cash, months, target, short: months >= target ? 0 : Math.max(0, target * expenses - cash) };
}

// Annual bills divided by twelve can turn exactly 15 months into
// 14.999999999999998. Snap only within floating-point rounding error.
function coverage(amount, expenses) {
  if (!(expenses > 0)) return null;
  const months = amount / expenses;
  const whole = Math.round(months);
  return Math.abs(whole - months) <= Number.EPSILON * months * 4 ? whole : months;
}

// Average monthly pay-in over the last 12 months of the series (fewer when
// the history is shorter). Returns { average, months } or null.
export function averagePayIn(series, window = 12) {
  if (series.length === 0) return null;
  const recent = series.slice(-window);
  return { average: sum(recent.map((m) => m.payIn)) / recent.length, months: recent.length };
}

// What is paid in a month from the latest month on, for the investment
// rate and every projection: the amount set in Settings, or else the
// average pay-in of the portfolioSeries `series`. Returns { amount, months }
// where months is how many months the average is of, null for the amount
// set; null without either.
export function futurePayIn(settings, series) {
  return payInAmount(settings.futurePayIn, series);
}

// An amount of cents, or null for the average pay-in of `series`, as
// futurePayIn returns it.
function payInAmount(amount, series) {
  if (amount !== null) return { amount, months: null };
  const average = averagePayIn(series);
  return average && { amount: average.average, months: average.months };
}

// What is paid in month by month after `start` (the latest month with
// values): the future pay-in (futurePayIn) until the first planned change,
// then each change's amount (the average pay-in for null) from its month
// on, until the next one. A change from the month after `start` or before
// is what is paid in from the start. Amounts are as typed, the same every
// month; projections raise them by the inflation when the settings say.
// Returns {
//   now: what is paid in the month after `start`: { amount, months (of
//     the average; null for an amount of your own), change (the planned
//     change it comes from, or null) }, or null with no pay-ins yet;
//   changes: the planned changes after that, in order, each { change,
//     index (its first month), amount, months } as now, the amount null
//     when it is the average and there are no pay-ins yet;
//   at(index): what is paid in the month of `index` after `start`, in
//     whole cents, never below 0: a withdrawal counts as nothing paid in.
// }
export function payInPlan(store, series, start) {
  const next = monthIndex(start) + 1;
  const steps = store.payInChanges
    .map((change) => ({ change, index: changeIndex(change, store.settings.birthYear), ...(payInAmount(change.amount, series) ?? { amount: null, months: null }) }))
    .filter((step) => Number.isFinite(step.index))
    .sort((a, b) => a.index - b.index);
  const started = steps.filter((step) => step.index <= next).at(-1);
  const base = futurePayIn(store.settings, series);
  const now = started ? (started.amount === null ? null : { amount: started.amount, months: started.months, change: started.change }) : base && { ...base, change: null };
  const changes = steps.filter((step) => step.index > next);
  const paid = (amount) => Math.max(0, Math.round(amount ?? 0));
  return {
    now,
    changes,
    at(index) {
      // The first projected month may receive a payment scheduled in
      // the previous month, before a change in amount.
      let amount = paid(base?.amount);
      for (const step of steps) {
        if (step.index > index) break;
        amount = paid(step.amount);
      }
      return amount;
    },
  };
}

// The longest projection: 100 years.
export const MAX_PROJECTION_MONTHS = 1200;

// A yearly rate in percent as a monthly one that compounds to it: 12 % a
// year is about 0.95 % a month, not 1 %.
export function monthlyRate(percent) {
  return (1 + percent / 100) ** (1 / 12) - 1;
}

// Projections are in the money of each month. Pay-ins stay as they are:
// the average they may come from rises on its own when they do. Expenses and
// the FI number rise by the inflation: `amount` (today's) `months` from now.
export function inflated(amount, inflation, months) {
  return amount * (1 + monthlyRate(inflation)) ** months;
}

// An amount `months` after a start in the money of that start: what it
// would buy then, with `inflation` percent a year taken out.
export function deflated(amount, inflation, months) {
  return amount / (1 + monthlyRate(inflation)) ** months;
}

// ---------------------------------------------------------------- returns

// The portfolioSeries of one account: its values, pay-ins and one-offs.
// With `until` (a month), it goes on to that month with its last value, as
// the portfolio counts it, so its returns cover the same months.
export function accountSeries(store, accountId, until = null) {
  const series = seriesIn({
    ...store,
    accounts: store.accounts.filter((a) => a.id === accountId).map((a) => ({ ...a, kind: "invested" })),
    records: store.records.filter((r) => r.account === accountId),
  });
  while (until !== null && series.length > 0 && series.at(-1).month < until) {
    const last = series.at(-1);
    series.push({ month: addMonths(last.month, 1), value: last.value, payIn: 0, oneOff: 0, invested: last.invested });
  }
  return series;
}

// Each month's return of a portfolioSeries after its first month (Modified
// Dietz): the change in value less what went in, ÷ the value at the start
// plus each payment weighted by the fraction of the month remaining. What
// went in is the change in `invested`: pay-ins, one-offs, and what an
// account held in its first month. A month with nothing in the account and
// nothing going in is 0. rate is null where the month has no return: the
// value changed without anything invested, or the estimate implies a
// total loss despite a positive ending balance (or worse).
// Returns [{ month, rate }].
export function monthlyReturns(series) {
  const returns = [];
  for (let i = 1; i < series.length; i++) {
    const start = series[i - 1].value;
    const flow = series[i].invested - series[i - 1].invested;
    const base = start + weightedFlow(series, i);
    const gain = series[i].value - start - flow;
    const rate = base > 0 ? gain / base : gain === 0 ? 0 : null;
    const invalid = rate < -1 || (rate === -1 && series[i].value > 0);
    returns.push({ month: series[i].month, rate: invalid ? null : rate });
  }
  return returns;
}

// All undated movements, including those before the first schedule,
// retain the mid-month estimate.
function flowsIn(series, i) {
  return series[i].flows ?? [{ at: 0.5, amount: series[i].invested - series[i - 1].invested }];
}

function weightedFlow(series, i) {
  return sum(flowsIn(series, i).map(({ at, amount }) => amount * (1 - at)));
}

// The time-weighted return of the last `months` of monthly returns (all
// with null), chained: what the investments did, whenever money went in or
// out. A year a year when `annual` and over 12 months or more. null when
// there are fewer months, or one has no rate.
export function timeWeighted(returns, months = null, { annual = false } = {}) {
  const window = months === null ? returns : returns.slice(-months);
  if (window.length === 0 || (months !== null && window.length < months) || window.some((r) => r.rate === null)) return null;
  const total = window.reduce((product, r) => product * (1 + r.rate), 1);
  return annual && window.length >= 12 ? total ** (12 / window.length) - 1 : total - 1;
}

// The time-weighted return of this year so far: the months of the latest
// month's year. null without one.
export function yearToDate(returns) {
  if (returns.length === 0) return null;
  const year = returns.at(-1).month.slice(0, 4);
  return timeWeighted(returns, returns.filter((r) => r.month.startsWith(year)).length || null);
}

// The money-weighted return of a portfolioSeries, a year (an internal rate
// of return): the rate at which what went in, from what was there in the
// first month on, grows to the latest value. Uses the same payment dates
// as monthlyReturns. Found as a monthly rate, from -99,99 % to
// +1000 % a month, so short histories with large moves have one too; a year
// from 12 months on, over the whole time before, as timeWeighted. -1 (all
// of it lost) when the latest value is 0 and nothing was ever taken out.
// null with less than two months or no rate.
export function moneyWeighted(series) {
  if (series.length < 2) return null;
  // Zero entries must not set the scale of the discounted amounts. After
  // years at zero they can otherwise make every real payment underflow.
  const flows = [];
  if (series[0].value) flows.push({ at: 0, amount: -series[0].value });
  for (let i = 1; i < series.length; i++) {
    for (const { at, amount } of flowsIn(series, i)) if (amount) flows.push({ at: i - 1 + at, amount: -amount });
  }
  const last = series.at(-1).value;
  if (last === 0 && flows.length && flows.every((f) => f.amount < 0)) return -1;
  if (last) flows.push({ at: series.length - 1, amount: last });
  if (!flows.some((f) => f.amount < 0)) return null;
  // Compare whole cents before dividing a deposit over its dates.
  if (last - series[0].value === series.at(-1).invested - series[0].invested) return 0;
  // The sign of the flows' present value at a monthly growth of e^g - 1.
  // Each flow is discounted by e^(-g × at); all are scaled by the largest
  // of those, which leaves the sign alone and keeps every term finite over
  // long histories.
  const npvSign = (g) => {
    let top = -Infinity;
    for (const f of flows) top = Math.max(top, -g * f.at);
    let total = 0;
    for (const f of flows) total += f.amount * Math.exp(-g * f.at - top);
    return Math.sign(total);
  };
  let low = Math.log(1e-4);
  let high = Math.log(11);
  const lowSign = npvSign(low);
  if (lowSign === npvSign(high)) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (low + high) / 2;
    if (mid === low || mid === high) break; // as close as numbers get
    if (npvSign(mid) === lowSign) low = mid;
    else high = mid;
  }
  const months = series.length - 1;
  return Math.exp(((low + high) / 2) * (months >= 12 ? 12 : months)) - 1;
}

// What the portfolioSeries `series` returned: this year, the last 1, 3 and
// 5 years (3 and 5 a year), since its first month (a year from 12 months
// on), and money-weighted since then. Fractions; null where too short.
export function returnsOf(series) {
  const returns = monthlyReturns(series);
  return {
    since: series[0]?.month ?? null,
    months: returns.length,
    ytd: yearToDate(returns),
    year: timeWeighted(returns, 12),
    three: timeWeighted(returns, 36, { annual: true }),
    five: timeWeighted(returns, 60, { annual: true }),
    all: timeWeighted(returns, null, { annual: true }),
    moneyWeighted: moneyWeighted(series),
  };
}

// Dashboard returns for a non-empty portfolioSeries or accountSeries.
// An N-month window needs N+1 balances. The first already includes that
// month's payments. Withdrawals reduce net invested, never gross paid in.
export function returnSummary(series, months = null) {
  const period = months === null ? series : series.slice(-months - 1);
  const first = period[0];
  const last = period.at(-1);
  const withdrawn = sum(period.slice(1).map((row) => row.withdrawn ?? 0));
  const paid = first.value + (last.invested - first.invested) + withdrawn;
  const profit = last.value + withdrawn - paid;
  return {
    since: first.month, value: last.value, paid, withdrawn, profit,
    total: period.length > 1 && paid > 0 ? profit / paid : null,
    annual: period.length > 12 ? moneyWeighted(period) : null,
  };
}

// What the portfolio gained over the last `window` months besides what went
// in: the change in value minus that, from the month before the window (the
// first month when there are fewer). What went in is the change in
// `invested`, as in monthlyReturns: pay-ins, one-offs, and what an account
// held in its first month, which is no gain. rate is a Modified Dietz
// return: the gain ÷ (that first value + what went in each month, weighted
// by the part of the time it was invested, as in monthlyReturns).
// Returns { gain, months, paid, rate } (paid: what went in over those
// months; rate null when nothing was invested), or null with less than two
// months.
export function gains(series, window = 12) {
  if (series.length < 2) return null;
  const months = Math.min(window, series.length - 1);
  const from = series.length - 1 - months;
  const start = series[from];
  const flows = series.slice(from + 1).map((m, i) => m.invested - series[from + i].invested);
  const paid = sum(flows);
  const gain = series.at(-1).value - start.value - paid;
  const invested = start.value + sum(flows.map((flow, i) => (flow * (months - i - 1) + weightedFlow(series, from + i + 1)) / months));
  return { gain, months, paid, rate: invested > 0 ? gain / invested : null };
}

// The months after `latest` up to last month: values are entered once a
// month is over, so this month never counts. Returns { from, to, count },
// or null when last month has values, or no month has.
export function missingMonths(latest, now = currentMonth()) {
  const to = addMonths(now, -1);
  if (!latest || latest >= to) return null;
  const from = addMonths(latest, 1);
  return { from, to, count: monthIndex(to) - monthIndex(from) + 1 };
}

// Percentage points below and above the expected return for the low and
// high projection on the chart.
export const RETURN_SPREAD = 2;

// The months after `retirement` (indexes) in which what the portfolio pays
// can change: where an expense or income starts or ends, or income changes
// (edgesOf).
const changesAfter = (store, retirement, options) =>
  edgesOf([...store.expenses, ...store.income], store.settings.birthYear, retirement, options).filter((at) => at > retirement);

// The planned one-offs of the month of `index`, added up: what is paid in
// (or out, below 0) once, in today's money. With `out`, only those taken
// out.
export function oneOffsIn(store, index, { out = false, factor = 1 } = {}) {
  return sum(store.events.filter((event) => monthIndex(event.month) === index && (!out || event.amount < 0))
    .map((event) => event.day ? event.amount * factor ** (1 - elapsed(index, event.day)) : event.amount));
}

// The FI number if retirement starts in the month of `index`, in today's
// money, and how it comes about. What the portfolio pays from the last
// change on (the last start, end or change in income amount, the month of
// `index` without changes) is `long`, a month; it needs that × 12 × the
// multiple of the withdrawal rate. Until then it pays `extra` on top: each
// month's amount above `long`, added up, such as a bridge until a pension
// starts. Never more than paying the highest monthly amount for good.
// essential: Lean FI's; minimum: Barebones FI's.
// Returns { fiNumber, long, extra, from (the month index of the last
// change, or `index`) }.
export function fiNumberParts(store, index, options) {
  const { edges, need, fiNumbers } = retiredNeeds(store, options);
  if (fiNumbers.has(index)) return fiNumbers.get(index);
  const months = 12 * (100 / store.settings.withdrawalRate);
  const from = Math.max(index, edges.at(-1) ?? index);
  const long = need(from, index);
  let extra = 0;
  let most = long;
  let start = index;
  for (const end of edges) {
    if (end <= index) continue;
    const paid = need(start, index);
    most = Math.max(most, paid);
    extra += Math.max(0, paid - long) * (end - start);
    start = end;
  }
  const fiNumber = Math.min(long * months + extra, most * months);
  const parts = { fiNumber, long, extra: fiNumber - long * months, from };
  fiNumbers.set(index, parts);
  return parts;
}

export function fiNumberIn(store, index, options) {
  return fiNumberParts(store, index, options).fiNumber;
}

// ---------------------------------------------------------------- Germany

// The state pension (gesetzliche Rente) a month: Rentenpunkte × the value of
// a point (aktueller Rentenwert), 0.3 % less for each month it starts before
// the regular age (at most 48 months) and 0.5 % more for each month after
// it, less what pensioners pay for health and care insurance (percent).
// Amounts in cents. Returns { gross, change (a fraction, -0.144 to …),
// net }.
export function statePension({ points, pointValue, startAge, regularAge, deductions }) {
  const months = (startAge - regularAge) * 12;
  const change = months < 0 ? Math.max(months, -48) * 0.003 : months * 0.005;
  const gross = points * pointValue * (1 + change);
  return { gross, change, net: gross * (1 - deductions / 100) };
}

// Health and care insurance a month as a voluntary member of a statutory
// insurer (freiwillig gesetzlich versichert) without other income: the
// minimum assessment base × the rates (percent). Amounts in cents.
export function healthInsurance({ base, rates }) {
  return (base * sum(rates)) / 100;
}

// Defaults for the helpers, as of 2026: the value of a point from July 2026,
// the minimum assessment base, the reduced general rate (no sick pay), the
// average Zusatzbeitrag, care insurance with and without children, and
// what pensioners pay of it (half the general rate and Zusatzbeitrag, all
// of the care rate).
export const GERMANY_2026 = Object.freeze({
  pointValue: 4252,
  minimumBase: 131833,
  generalRate: 14,
  extraRate: 2.9,
  careRate: 3.6,
  careRateChildless: 4.2,
  pensionerRate: 7.3,
  // The age the state pension starts without deductions, for everyone born
  // in 1964 or later.
  regularAge: 67,
});

// The Altersvorsorgedepot, from 2027: a pension depot the state adds
// Zulagen to, paid out from 65 (Altersvorsorgereformgesetz of 26 May 2026,
// BGBl. 2026 I Nr. 156). Amounts in cents.
export const DEPOT_RULES = Object.freeze({
  // The first month it can be paid into.
  start: "2027-01",
  // Below this own contribution in a year, no Zulage at all (§ 86 EStG).
  minimum: 12000,
  // The Grundzulage: 50 % of the own contributions of a year up to
  // `firstTier`, and 25 % of those above it up to `subsidised` (§ 84 EStG).
  firstTier: 36000,
  subsidised: 180000,
  firstRate: 0.5,
  secondRate: 0.25,
  // The Kinderzulage: 100 % of the own contributions, up to this, for each
  // child Kindergeld is paid for (§ 85 EStG).
  perChild: 30000,
  // The ages it may start paying out at, and the age a withdrawal plan
  // runs to at the least (§ 1 AltZertG).
  payoutAges: Object.freeze({ min: 65, max: 70 }),
  payoutUntil: 85,
  // The most a month Finance takes: what gets a Zulage. More may be paid
  // in, but it is taxed otherwise when paid out.
  contribution: 15000,
});

// The Zulagen on `paid` own contributions in a year, with `children`
// children Kindergeld is paid for that year: { basic, children, total },
// in whole cents. Nothing below the minimum.
export function depotAllowance(paid, children = 0) {
  const r = DEPOT_RULES;
  if (paid < r.minimum) return { basic: 0, children: 0, total: 0 };
  const counted = Math.min(paid, r.subsidised);
  const basic = Math.round(r.firstRate * Math.min(counted, r.firstTier) + r.secondRate * Math.max(0, counted - r.firstTier));
  const forChildren = children * Math.min(paid, r.perChild);
  return { basic, children: forChildren, total: basic + forChildren };
}

const isDepot = (item) => item.category === DEPOT && isObject(item.depot);

// The month an Altersvorsorgedepot is worked out from and what it holds
// then: its account's latest value (own), or 0 without an account or a
// value, in the latest month any account has a value (this month without
// one).
// today: the month whose money the projections are in, that of the
// portfolio's latest value (the forecast's start), else that month too.
function depotBase(store, depot) {
  const latest = (records) => records.reduce((a, r) => (a === null || r.month > a.month ? r : a), null);
  const invested = new Set(store.accounts.filter((a) => a.kind === "invested").map((a) => a.id));
  const portfolio = latest(store.records.filter((r) => invested.has(r.account)));
  const own = latest(depot.account === null ? [] : store.records.filter((r) => r.account === depot.account));
  const any = latest(store.records);
  const index = monthIndex(own ? own.month : any ? any.month : currentMonth());
  return { index, value: own ? own.value : 0, own: own !== null, today: portfolio ? monthIndex(portfolio.month) : index };
}

// Worked out once per store, item, growth and last month paid in: an item
// being typed is a new one each time.
const depotCaches = new WeakMap();

// What the Altersvorsorgedepot `item` pays a month for a plan that retires
// in the month of `retirement` (an index), growing by `growth` % a year
// before its costs. From the month it is worked out from (depotBase) it
// gets what you pay in every month from DEPOT_RULES.start while you work,
// until it pays out, and each year's Zulagen in the January after (when it
// starts paying out at the latest): of its year's months paid in, those
// before that month too, which its own value already holds. From January of its payout age it pays
// the same amount in today's money every month until the end of the life
// expectancy (85 at the least, as the law has it): what it holds then,
// spent to nothing by then while the rest keeps growing, less the income
// tax on it. Today's money is that of the portfolio's latest value, as in
// the forecast (depotBase).
// Returns { from: today's month, start: the first month it pays (indexes),
// months: how many it pays, value: what it holds when it starts paying,
// allowance: the Zulagen of a year you pay in (with the children of the
// first such year), gross and net: what it pays a month before and after
// the tax }, all in today's money, net in whole cents; null without a
// year of birth.
export function depotIncome(store, item, retirement, growth = store.settings.expectedReturn) {
  const { birthYear, lifeExpectancy, inflation } = store.settings;
  if (birthYear === null) return null;
  if (!depotCaches.has(store)) depotCaches.set(store, new WeakMap());
  const items = depotCaches.get(store);
  if (!items.has(item)) items.set(item, { base: depotBase(store, item.depot), growths: new Map() });
  const { base, growths } = items.get(item);
  const d = item.depot;
  const r = DEPOT_RULES;
  const start = Math.max((birthYear + item.from.age) * 12, base.index + 1);
  const opens = monthIndex(r.start);
  const firstPaid = Math.max(base.index + 1, opens);
  const lastPaid = Math.min(retirement, start) - 1;
  // The first month whose Zulagen are still to come: its year's January,
  // when its value holds what was paid in since.
  const firstCounted = base.own ? Math.max(Math.floor(base.index / 12) * 12, opens) : firstPaid;
  if (!growths.has(growth)) growths.set(growth, { results: new Map(), years: new Map() });
  const { results, years } = growths.get(growth);
  const key = Math.max(lastPaid, firstCounted - 1);
  if (results.has(key)) return results.get(key);
  const end = Math.max((birthYear + lifeExpectancy + 1) * 12, (birthYear + r.payoutUntil) * 12);
  const factor = 1 + monthlyRate(growth - d.costs);
  // Grown from the month after `index` until the month before it pays out.
  const grown = (amount, index) => amount * factor ** Math.max(0, start - 1 - index);
  const children = (year) => d.children.filter((until) => until >= year).length;
  const allowanceOf = (year, months) => depotAllowance(d.contribution * months, children(year)).total;
  let value = grown(base.value, base.index);
  if (lastPaid >= firstPaid) {
    // What is paid in at the end of each month, from firstPaid to lastPaid.
    const n = lastPaid - firstPaid + 1;
    value += grown(d.contribution, lastPaid) * (factor === 1 ? n : (factor ** n - 1) / (factor - 1));
  }
  // Each year's Zulagen, at the start of the January after. A year paid in
  // to its end brings the same whenever the plan retires after it.
  for (let year = Math.floor(firstCounted / 12); year <= Math.floor(lastPaid / 12); year++) {
    const whole = lastPaid >= year * 12 + 11;
    if (whole && years.has(year)) {
      value += years.get(year);
      continue;
    }
    const months = Math.min(lastPaid, year * 12 + 11) - Math.max(firstCounted, year * 12) + 1;
    if (months <= 0) continue;
    const allowance = grown(allowanceOf(year, months), (year + 1) * 12 - 1);
    if (whole) years.set(year, allowance);
    value += allowance;
  }
  const months = Math.max(0, end - start);
  const today = deflated(value, inflation, start - 1 - base.today);
  // The growth after inflation, a month.
  const real = factor / (1 + monthlyRate(inflation)) - 1;
  const gross = months === 0 ? 0 : Math.abs(real) < 1e-12 ? today / months : (today * real) / (1 - (1 + real) ** -months);
  const result = {
    from: base.today,
    start,
    months,
    value: today,
    allowance: allowanceOf(Math.floor(firstPaid / 12), 12),
    gross,
    net: Math.round(gross * (1 - d.tax / 100)),
  };
  results.set(key, result);
  return result;
}

// The income as a plan that retires in the month of `retirement` counts
// it, at `growth` % a year: an Altersvorsorgedepot pays what depotIncome()
// works out for them, the rest what was entered.
export function incomeIn(store, retirement, growth = store.settings.expectedReturn) {
  if (!store.income.some(isDepot)) return store.income;
  return store.income.map((item) => (isDepot(item) ? atDepotIncome(store, item, retirement, growth) : item));
}
const atDepotIncome = (store, item, retirement, growth) => ({ ...item, amount: depotIncome(store, item, retirement, growth)?.net ?? 0 });

// Current numbers for the dashboard, for the month `now`. Amounts are in
// cents and may carry fractions of a cent; round when displaying. Ratios
// are fractions (0.25). Income and expenses are the ones that count now;
// the FI number is for retiring now: the expenses that would count then,
// less the income that would. When the portfolio gets there: fiOutlook.
export function metrics(store, now = currentMonth()) {
  const { withdrawalRate } = store.settings;
  const nowIndex = monthIndex(now);
  const working = budget(store, nowIndex);
  // Retiring now: what counts then.
  const retired = budget(store, nowIndex, nowIndex);
  const income = working.income.monthly;
  const expenses = working.expenses.total;
  const multiple = 100 / withdrawalRate;
  const series = portfolioSeries(store);
  const worth = netWorthSeries(store);
  const last = series.at(-1) ?? null;
  // What is paid in this month, like the income: the plan from the month
  // before on, also when the latest values are older.
  const payIn = payInPlan(store, series, addMonths(now, -1)).now;
  const fiNumber = fiNumberIn(store, nowIndex);
  return {
    // What counts this month (budget).
    budget: working,
    income,
    baseExpenses: working.expenses.monthly,
    retirementExpenses: retired.expenses.monthly,
    buffer: working.expenses.buffer,
    expenses,
    multiple,
    fiNumber,
    // What the portfolio pays a month when retiring now, with the buffer,
    // and how the FI number comes about (fiNumberParts).
    retiredNeed: retired.need,
    fiParts: fiNumberParts(store, nowIndex),
    series,
    // Net worth in the latest month with any value, and the month before.
    netWorth: worth.slice(-2),
    // The emergency fund: the emergency-fund accounts' latest values, in
    // months of essential costs with buffer, and how much is missing to the
    // target. null without an emergency-fund account. Cash is left out.
    emergency: store.accounts.some((a) => a.kind === "emergency")
      ? emergencyFund(worth.at(-1)?.kinds.emergency ?? 0, working.expenses.essential.total, store.settings.emergencyMonths)
      : null,
    latestMonth: last ? last.month : null,
    portfolio: last ? last.value : null,
    // What is paid in a month from now on (payInPlan's now).
    payIn,
    investmentRate: payIn && income > 0 ? payIn.amount / income : null,
    fiProgress: last && fiNumber > 0 ? last.value / fiNumber : null,
    gains: gains(series),
    // Whole months of expenses the portfolio pays for.
    coveredMonths: last && expenses > 0 ? Math.floor(coverage(last.value, expenses)) : null,
  };
}

// Where the monthly income goes: estimated living costs before buffer, the future
// pay-in (withdrawals count as nothing invested), and what is left over. over: how much more than the income those two take. null without
// income.
export function incomeSplit(m) {
  if (!(m.income > 0)) return null;
  const invested = Math.max(0, m.payIn?.amount ?? 0);
  const rest = m.income - m.baseExpenses - invested;
  return { expenses: m.baseExpenses, invested, leftOver: Math.max(0, rest), over: Math.max(0, -rest) };
}

// Largest monthly total first. Keep the saved order within each group.
function groupByCategory(items, monthly) {
  const groups = new Map();
  for (const item of items) {
    const key = item.category;
    if (!groups.has(key)) groups.set(key, { category: key, monthly: 0, items: [] });
    const group = groups.get(key);
    group.monthly += monthly(item);
    group.items.push(item);
  }
  return [...groups.values()].sort((a, b) => b.monthly - a.monthly || a.category.localeCompare(b.category));
}

export function purchasesByCategory(items, retired) {
  return groupByCategory(items, (item) => replacementCost(item, retired));
}

// Regular expenses and income also sort the items by monthly amount.
export function byCategory(items) {
  const list = groupByCategory(items, monthlyAmount);
  for (const group of list) {
    group.items.sort((a, b) => monthlyAmount(b) - monthlyAmount(a) || a.name.localeCompare(b.name));
  }
  return list;
}

export function categoryUse(store, kind, name) {
  return store[kind].filter((item) => item.category === name).length;
}

// ---------------------------------------------------------------- forecast
// Every amount in the forecast is in the money of its month: growth is
// before inflation, expenses and the FI number rise by the inflation, and
// what is paid in stays the same.

// The yearly growth rates the forecast compares, in percent: the expected
// return, and RETURN_SPREAD points less and more, as on the dashboard.
export function growthRates(expectedReturn) {
  return { low: expectedReturn - RETURN_SPREAD, mid: expectedReturn, high: expectedReturn + RETURN_SPREAD };
}
export const GROWTHS = Object.freeze(["low", "mid", "high"]);

// keep: pay in until retirement.
// coast: pay in until Coast FI, then the smaller amount until retirement.
// fi: pay in until FI, then live off the portfolio.
// From retirement on, every plan lives off the portfolio: it withdraws the
// monthly expenses of that month.
export const PLANS = Object.freeze(["keep", "coast", "fi"]);

// The age someone born in birthYear has in a month's year.
export function ageIn(month, birthYear) {
  return Number(month.slice(0, 4)) - birthYear;
}

// The value at month end of one unit scheduled this month, and of the
// part of last month's payment that rolled into this one. Undated plans
// retain the original month-end convention. Kept per schedules and factor, as
// every projection asks for the same months.
const weightCaches = new WeakMap();
function paymentWeights(schedules, factor) {
  if (!weightCaches.has(schedules)) weightCaches.set(schedules, { parts: new Map(), factors: new Map() });
  const { parts, factors } = weightCaches.get(schedules);
  if (!factors.has(factor)) {
    const known = new Map();
    const weight = ({ rest, dates }) => {
      let total = 0;
      for (const part of rest) total += factor ** part / dates;
      return total;
    };
    factors.set(factor, (index) => {
      let weights = known.get(index);
      if (weights) return weights;
      if (!parts.has(index)) parts.set(index, { current: paymentParts(schedules, index, index), carried: paymentParts(schedules, index - 1, index) });
      const { current, carried } = parts.get(index);
      known.set(index, weights = { current: weight(current), carried: weight(carried) });
      return weights;
    });
  }
  return factors.get(factor);
}
// The payment of the month `source` that arrives in the month of `index`:
// the part of the month that is left after each of its dates in it (rest),
// out of how many dates it has.
function paymentParts(schedules, source, index) {
  const dates = paymentDays(schedules, source);
  if (!dates.length) return { rest: source === index ? [0] : [], dates: 1 };
  return { rest: dates.filter((date) => date.index === index).map(({ day }) => 1 - elapsed(index, day)), dates: dates.length };
}

// Month by month, from the value at the end of month `start` on, for the
// three plans. Retirement starts in January of the year of the retirement
// age; without a year of birth (birthYear null) never: every plan pays in
// for good, shown for MAX_PROJECTION_MONTHS, and there is no Coast FI.
// Coast FI is reached in the first month from which paying in only
// `coastContribution` a month makes the portfolio reach the FI number when
// retirement starts. A milestone counts only before retirement.
//
// params: { start (month), value, expenses (a month), fiNumber, birthYear,
// retirementAge, lifeExpectancy (the forecast goes on to the end of the year
// of this age, and a plan lasts when money is still left then), growth
// (percent a year, before inflation), inflation
// (percent a year), contribution (a month), coastContribution (a month),
// need(index, retirement), goal(index) }. contribution may also be a
// function of the month index: what is paid in that month, in the money of
// then (payInPlan). Amounts in cents; expenses and
// fiNumber in the money of `start`, and rising by the inflation from then
// on. need and goal, when given, replace them month by month: need is what
// the portfolio pays in the month of `index` when retirement starts in the
// month of `retirement` (needIn), goal the FI number for retiring in the
// month of `index` (fiNumberIn), both in today's money. A plan's retirement
// starts with the retirement age, or for Retire early the month after FI.
// schedules is the history of payment days. oneOffs(index, factor), when
// given, is the value at month end of payments on their dates, in today's
// money. factor is the growth factor for that month.
// earliest is the first month-end at which plans can change. In growth
// scenarios prior supplies growth before now, prices the inflation factor
// from start to each month including the unrecorded past.
// Coast FI sets aside the money still to go out before retirement, but never
// counts on money still to come in: that only makes it come sooner, once it
// is there. takenOut(index), when given, is the part of them taken out (0 or
// less), so that money coming in the same month doesn't hide it; without it,
// a month's one-offs when they add up to less than 0.
// fixed, when given, is { coast, fi } (months, or null for never): Coast
// changes course after its month and Retire early retires the month after
// its own, instead of when this growth reaches Coast FI and FI. So another
// growth can run the plans of the expected return.
//
// Returns { months: shown months from start on, retirement: its first
// month (null without), goal: the FI number of each shown month,
// fiAtRetirement: the FI number when retirement starts (null if it has
// already, or without), coastNumber (see the return), plans: { keep,
// coast, fi } } where each plan is { values: one per shown
// month, coastMonth, fiMonth (when reached, or null), atRetirement (value
// when retirement starts, or null if it has already), runsOut (the first
// month with nothing left, or null if it lasts), needs: one per shown
// month, what the value at the end of that month has to be more than for
// the money to last to the end, with what this run pays in and takes out
// after it (0: any value lasts; one-offs taken out count in full) }.
export function forecast(params) {
  const { months, retirement, goal, fiAtRetirement, coastNumber, plan } = projection(params);
  return {
    months: months(),
    retirement,
    goal: goal(),
    fiAtRetirement: fiAtRetirement(),
    coastNumber: coastNumber(),
    plans: Object.fromEntries(PLANS.map((key) => {
      const { values, coastMonth, fiMonth, atRetirement, runsOut, needs } = plan(key);
      return [key, { values, coastMonth: coastMonth(), fiMonth, atRetirement, runsOut, needs: needs() }];
    })),
  };
}

// forecast() with each part worked out only when it is asked for: most ask
// for one plan, and not for what Coast FI or lasting takes. The same as
// forecast() returns, but months, goal, fiAtRetirement and coastNumber are
// functions, as are coastMonth and needs of plan(key), one of the plans.
// length is how many months are shown. fiMonth() is that of plan("fi"), and
// fiRunsOut() its runsOut, without going on once they are known.
function projection(params) {
  const { start, value, expenses, fiNumber, birthYear, retirementAge, lifeExpectancy, growth, inflation = 0, contribution, coastContribution } = params;
  const need = params.need ?? (() => expenses);
  const goal = params.goal ?? (() => fiNumber);
  const paidIn = typeof contribution === "function" ? contribution : () => contribution;
  const oneOffs = params.oneOffs ?? (() => 0);
  const takenOut = params.takenOut ?? ((index) => Math.min(0, oneOffs(index)));
  const factor = 1 + monthlyRate(growth);
  const first = monthIndex(start);
  // What if keeps the original rates through the unrecorded past.
  const prior = params.prior;
  const factorAt = prior ? (index) => index < prior.from ? prior.factor : factor : () => factor;
  const prices = params.prices ?? ((index) => inflated(1, inflation, index - first));
  const weights = params.schedules?.length ? paymentWeights(params.schedules, factor) : null;
  const priorWeights = weights && prior ? paymentWeights(params.schedules, prior.factor) : null;
  const paymentAt = (index, current, previous) => {
    if (!weights) return current;
    const w = prior && index < prior.from ? priorWeights(index) : weights(index);
    return current * w.current + previous * w.carried;
  };
  const retires = birthYear != null;
  const retirement = retirementIndex({ birthYear, retirementAge });
  const ageLimit = (birthYear + lifeExpectancy) * 12 + 11;
  const lastShown = retires ? Math.max(first, ageLimit) : first + MAX_PROJECTION_MONTHS;
  const fixed = params.fixed ? { coast: params.fixed.coast && monthIndex(params.fixed.coast), fi: params.fixed.fi && monthIndex(params.fixed.fi) } : null;
  // What the portfolio pays in the month of `index`, retired from the month
  // of `from`, the FI number of that month, and its one-offs, in the money
  // of then.
  const expensesAt = (index, from) => need(index, from) * prices(index);
  const goalAt = (index) => goal(index) * prices(index);
  const onceAt = (index) => oneOffs(index, factorAt(index)) * prices(index);
  // The value at the end of the month before retirement is what has to
  // reach the FI number of retiring then.
  const ahead = retires && first < retirement;
  const fiAtRetirement = once(() => (ahead ? goal(retirement) * prices(retirement - 1) : null));

  // Work back from retirement. Each month must be able to cover its
  // withdrawals and leave enough for the following month. Positive one-offs
  // only help once they arrive.
  const coastNeeds = once(() => {
    const coastNeeds = [];
    if (!ahead) return coastNeeds;
    coastNeeds.length = retirement - first;
    let required = coastNeeds[retirement - 1 - first] = fiAtRetirement();
    for (let index = retirement - 1; index > first; index--) {
      const withdrawal = -takenOut(index, factorAt(index)) * prices(index);
      // At the turn, any payment still due from the preceding month was
      // scheduled at the full amount. Earlier turns already coast then.
      const before = (previous) => Math.max(0, (required + withdrawal - paymentAt(index, coastContribution, previous)) / factorAt(index));
      coastNeeds[index - 1 - first] = before(weights ? paidIn(index - 1) : 0);
      required = before(coastContribution);
    }
    return coastNeeds;
  });

  const length = lastShown - first + 1;
  const shown = (work) => once(() => Array.from({ length }, (_, k) => work(first + k)));

  // until: what to stop at once it is known, "fiMonth" or "runsOut".
  const run = (plan, until = null) => {
    let v = value;
    let previous = weights && first < retirement ? paidIn(first) : 0;
    let phase = "full"; // "full", "coast" (the smaller amount), or "out" (withdrawing)
    let coastMonth = null; // the coast plan's: the others don't turn there
    let fiMonth = null;
    // Retired at the start with nothing left: empty from the start, as
    // the loop below counts any retired month that ends with nothing.
    let runsOut = first >= retirement && v <= 0 ? start : null;
    let retiredFrom = retirement; // Retire early's is the month after FI
    let atRetirement = first === retirement - 1 ? v : null;
    const values = [v];
    const flows = [0]; // what each month pays in, or takes out (below 0)
    // Milestones are checked on month-end values, and change what is paid
    // from the next month on. FI is reached when the value at the end of a
    // month reaches the FI number of retiring the month after, in the
    // money of that month-end.
    const check = (index) => {
      if (index >= retirement || index < (params.earliest ?? first)) return;
      if (fixed) {
        if (plan === "coast" && index === fixed.coast) {
          coastMonth = monthFromIndex(index);
          phase = "coast";
        }
        if (plan === "fi" && index === fixed.fi) {
          fiMonth = monthFromIndex(index);
          phase = "out";
          retiredFrom = index + 1;
        }
        return;
      }
      if (plan === "coast" && retires && coastMonth === null && v >= coastNeeds()[index - first]) {
        coastMonth = monthFromIndex(index);
        phase = "coast";
      }
      if (fiMonth === null && v >= goal(index + 1) * prices(index)) {
        fiMonth = monthFromIndex(index);
        if (plan === "fi") {
          phase = "out";
          retiredFrom = index + 1;
        }
      }
    };
    check(first);
    for (let index = first + 1; index <= lastShown; index++) {
      const out = phase === "out" || index >= retirement;
      const current = out ? 0 : phase === "coast" ? coastContribution : paidIn(index);
      const flow = paymentAt(index, current, previous) - (out ? expensesAt(index, retiredFrom) : 0);
      previous = current;
      const once = onceAt(index);
      v = v * factorAt(index) + flow + once;
      flows.push(flow + once);
      if (v <= 0) {
        v = 0;
        if (out) runsOut ??= monthFromIndex(index);
      }
      if (index === retirement - 1) atRetirement = v;
      values.push(v);
      check(index);
      if (until === "fiMonth" && (fiMonth !== null || index >= retirement)) break;
      if (until === "runsOut" && runsOut !== null) break;
    }
    return {
      values,
      fiMonth,
      atRetirement,
      runsOut,
      // The first month whose value would do for Coast FI, also when the
      // plan doesn't turn there.
      coastMonth: once(() => {
        if (plan === "coast" || fixed || !retires) return coastMonth;
        const end = Math.min(retirement, lastShown + 1);
        for (let index = Math.max(first, params.earliest ?? first); index < end; index++) {
          if (values[index - first] >= coastNeeds()[index - first]) return monthFromIndex(index);
        }
        return null;
      }),
      // From the end back: what a month-end value has to be more than so
      // that the next month's starts with what that one needs.
      needs: once(() => {
        const needs = values.map(() => 0);
        for (let k = values.length - 1; k > 0; k--) needs[k - 1] = Math.max(0, (needs[k] - flows[k]) / factorAt(first + k));
        return needs;
      }),
    };
  };

  const plans = new Map();
  const fiMonth = once(() => (plans.get("fi") ?? run("fi", "fiMonth")).fiMonth);
  const fiRunsOut = once(() => (plans.get("fi") ?? run("fi", "runsOut")).runsOut);
  return {
    length,
    fiMonth,
    fiRunsOut,
    months: shown(monthFromIndex),
    retirement: retires ? monthFromIndex(retirement) : null,
    goal: shown(goalAt),
    fiAtRetirement,
    // What the portfolio needs at the end of `start` for Coast FI then:
    // grown to when retirement starts, with coastContribution, it reaches
    // fiAtRetirement and pays each one-off taken out in its month. 0 when
    // coastContribution does that on its own; null if retirement has
    // started, or without one.
    coastNumber: () => (ahead ? coastNeeds()[0] : null),
    plan(key) {
      if (!plans.has(key)) plans.set(key, run(key));
      return plans.get(key);
    },
  };
}

// Takes the inflation out of an amount `months` after the start, as
// deflated() does; null stays null.
function deflator(inflation) {
  const step = 1 + monthlyRate(inflation);
  const by = byIndex(0, (months) => step ** months);
  return (amount, months) => (amount === null ? null : amount / by(months));
}

// The income with Flatshare income that ends at retirement going on for good.
// Ends at an age or on a date still apply.
function keepSharing(income) {
  return income.map((item) => item.category === FLATSHARE && item.until?.at === "retirement" ? { ...item, until: null } : item);
}

// The first month still open to a change in what is paid in: this month, or
// the month after `latest`, the latest month with values, when that is
// later. What was paid in before it is settled, also in months without
// values.
function openFrom(latest, now) {
  return latest && latest >= now ? addMonths(latest, 1) : now;
}

// ---------------------------------------------------------------- FI outlook
// Every FI date the app shows, from one projection: the dashboard's
// milestones, the Path to FI chart and the Forecast page's plans. Each is
// forecast() from the latest month on (this month without one), with:
// - the portfolio then, 0 without one;
// - what is paid in each month (payInPlan) in whole cents, 0 when the
//   average is a withdrawal, raised by the inflation from `start` on when
//   payInsRiseWithInflation is set;
// - the planned one-offs, and the FI number of retiring in each month
//   (never one before `now`);
// - FI at the end of the month in which the portfolio reaches the FI number
//   of retiring the month after;
// - only before retirement, or within MAX_PROJECTION_MONTHS without a year
//   of birth.
//
// Returns {
//   start (month), value, known (whether there is a portfolio value),
//   from: the first month a plan can still change (openFrom),
//   payIn: { amount, months, change: payInPlan's now (null without
//     pay-ins), invested: what is paid in the month after `start`,
//     withdrawal: that amount is below 0, changes: the planned changes
//     after that, each { month, amount: what is paid in from then on
//     (whole cents, never below 0), average: whether it is the average },
//     rises: whether pay-ins rise with inflation },
//   rates: growthRates, retirement: its first month (null without a year
//     of birth), retired: whether it has started by `start`,
//   fiNumber: for retiring the month after `start`, in today's money,
//   milestones(), path(money), forecast(options), plans(money), payIns(),
//   payInAt(index), shortfall(): see below.
// }
// extra(index, price), when given, is what a what-if costs more in the month
// of `index`, in the money of then, where `price` is what 1 of today's
// money is worth: it comes out of what the plan pays in from now on, never
// below 0, and below 0 itself it is paid in on top. The phases still show
// the plan's amounts.
export function fiOutlook(store, now = currentMonth(), { extra = null, previousSettings = null } = {}) {
  const { birthYear, retirementAge, lifeExpectancy, expectedReturn, inflation } = store.settings;
  const nowIndex = monthIndex(now);
  const series = portfolioSeries(store);
  const last = series.at(-1) ?? null;
  const start = last ? last.month : now;
  const first = monthIndex(start);
  const from = openFrom(start, now);
  const open = monthIndex(from);
  const plan = payInPlan(store, series, start);
  const payIn = plan.now;
  const rises = store.settings.payInsRiseWithInflation;
  const prior = previousSettings && open > first + 1
    ? { from: open, factor: 1 + monthlyRate(previousSettings.expectedReturn) } : null;
  const prices = byIndex(first, (index) => {
    if (!prior) return inflated(1, inflation, index - first);
    const end = Math.min(index, prior.from - 1);
    return inflated(1, previousSettings.inflation, end - first) * inflated(1, inflation, index - end);
  });
  const planned = (index) => plan.at(index) * (rises ? prices(index) : 1);
  // What is left of the plan's pay-in, below 0 when it isn't enough.
  const left = (index) => planned(index) - (extra ? extra(index, prices(index)) : 0);
  const paidIn = byIndex(first, (index) => (extra && index >= nowIndex ? Math.max(0, left(index)) : planned(index)));
  const value = last ? last.value : 0;
  const known = last !== null;
  const invested = plan.at(first + 1);
  const rates = growthRates(expectedReturn);
  const retirement = retirementIndex(store.settings);
  const retired = first >= retirement;
  // With sharing (Flatshare FI), room rent goes on after retirement.
  const shared = { ...store, income: keepSharing(store.income) };
  const goal = ({ sharing = false, ...options }) => (index) => fiNumberIn(sharing ? shared : store, Math.max(index, nowIndex), options);
  const fiNumber = goal({})(first + 1);

  // What the portfolio pays in a month, retired from `from`, at `growth`
  // ("low", "mid" or "high", for an Altersvorsorgedepot).
  const retiredNeed = retiredNeeds(store).need;
  const need = (growth) => (index, from) => retiredNeed(index, from, rates[growth]);
  // Most months have no one-off.
  const eventMonths = new Set(store.events.map((event) => monthIndex(event.month)));
  const oneOffs = (index, options) => (eventMonths.has(index) ? oneOffsIn(store, index, options) : 0);
  // projection()s, and plans() and path() in each money, once each.
  const runs = new Map();
  const plansIn = new Map();
  const pathsIn = new Map();
  // payIn, when given, replaces the pay-in plan from now on
  // (whole cents, rising with inflation as the plan's amounts do).
  const run = ({ essential = false, minimum = false, sharing = false, growth = "mid", coastContribution = 0, fixed = null, payIn: flat = null } = {}) => {
    const key = `${essential} ${minimum} ${sharing} ${growth} ${coastContribution} ${fixed?.coast} ${fixed?.fi} ${flat}`;
    if (!runs.has(key)) {
      runs.set(key, projection({
        start, value, birthYear, retirementAge, lifeExpectancy, inflation, coastContribution, fixed,
        schedules: store.payInSchedules, earliest: open - 1, prior, prices,
        contribution: (index) => flat === null || index < open ? paidIn(index) : flat * (rises ? prices(index) : 1),
        growth: rates[growth],
        need: need(growth),
        goal: goal({ essential, minimum, sharing }),
        oneOffs: (index, factor) => oneOffs(index, { factor }),
        takenOut: (index, factor) => oneOffs(index, { out: true, factor }),
      }));
    }
    return runs.get(key);
  };
  // A recorded balance can already meet a milestone, even when the
  // earliest month the plan can change course is later.
  const fiMonth = (result, number) => (value >= number ? start : retired ? null : result.fiMonth());
  // An amount `months` after start, in "nominal" money or "today"'s.
  const todays = deflator(inflation);
  const inMoney = (kind) => (kind === "today" ? todays : (amount) => amount);
  // When the Stop working plan of a run stops: the month after FI, or null
  // when FI doesn't come before the month before retirement.
  const stops = (result) => {
    const month = result.fiMonth();
    return month !== null && monthIndex(month) + 1 < retirement ? monthFromIndex(monthIndex(month) + 1) : null;
  };
  // The runs at each growth with the dates of `fixed` ({ coast, fi }), as
  // plans() runs them.
  const runsWith = (fixed) => Object.fromEntries(GROWTHS.map((g) => [g, run({ growth: g, coastContribution: store.settings.coastPayIn, fixed })]));

  // A plan happens when it changes course before retirement: FI or
  // Coast FI in the last month before it would change nothing.
  const happens = (month) => month !== null && monthIndex(month) + 1 < retirement;
  // When the plans of plans() turn: main, the run at the expected return;
  // fixed, its dates; results, the runs at each growth with those dates; and
  // safe(), the last month worked for a safe plan (December before the age
  // it stops at): undefined when it isn't needed (Retire early lasts at the
  // low growth, or doesn't happen), null when no age before retirement
  // lasts.
  const turns = once(() => {
    const coastContribution = store.settings.coastPayIn;
    const main = run({ coastContribution });
    const fixed = { coast: main.plan("coast").coastMonth(), fi: main.fiMonth() };
    const results = { ...runsWith(fixed), mid: main };
    const safe = once(() => {
      if (!happens(fixed.fi) || results.low.fiRunsOut() === null) return undefined;
      const from = ageIn(monthFromIndex(monthIndex(fixed.fi) + 1), birthYear) + 1;
      for (let age = from; (birthYear + age) * 12 < retirement; age++) {
        const last = monthFromIndex((birthYear + age) * 12 - 1);
        if (run({ growth: "low", coastContribution, fixed: { coast: null, fi: last } }).fiRunsOut() === null) return last;
      }
      return null;
    });
    return { main, fixed, results, safe };
  });

  // What plans() and stopAfter() describe their plans with, their values in
  // "nominal" money or "today"'s; n: how many months are shown.
  const planParts = (kind, n) => {
    const coastContribution = store.settings.coastPayIn;
    const at = (i) => first + i; // month index of shown month i
    // Splits [from, to) where amount(i) changes.
    const stepsOf = (from, to, amount, extra = () => ({})) => {
      const steps = [];
      for (let i = from; i < to; i++) {
        const a = amount(i);
        if (steps.length && steps.at(-1).amount === a) continue;
        if (steps.length) steps.at(-1).to = i;
        steps.push({ from: i, to, amount: a, ...extra(i) });
      }
      return steps;
    };
    const invest = (from, to) => ({ kind: "invest", from, to, steps: stepsOf(Math.max(from, 1), to, (i) => Math.max(0, plan.at(at(i)))).map((s, k) => (k ? s : { ...s, from })) });
    const coast = (from, to) => ({ kind: "coast", from, to, steps: [{ from, to, amount: coastContribution }] });
    // Living off the portfolio from shown month `from`, retired from the
    // month index `since`.
    const living = (from, since) => {
      const changed = (index) => [...store.expenses, ...store.income]
        .filter((item) => item.active !== false)
        .flatMap((item) => {
          const { from: begins, until } = itemWindow(item, birthYear, since);
          const type = store.income.includes(item) ? "income" : "expenses";
          if (begins === index || until === index) return [{ name: item.name, kind: type, starts: begins === index }];
          if (begins < index && index < until && item.changes?.some((c) => changeIndex(c, birthYear) === index)) {
            return [{ name: item.name, kind: type, starts: null }];
          }
          return [];
        });
      // What the portfolio pays (as forecast() takes it out) and its
      // share can change at starts, ends and new income amounts.
      const steps = [];
      for (const index of [at(from), ...changesAfter(store, since).filter((i) => i > at(from) && i < at(n))]) {
        const b = budget(store, index, since);
        const amount = Math.round(b.need);
        const share = b.expenses.total > 0 ? Math.min(1, b.need / b.expenses.total) : 1;
        const last = steps.at(-1);
        if (last && last.amount === amount && last.share === share) continue;
        if (last) last.to = index - first;
        steps.push({ from: index - first, to: n, amount, share, changes: changed(index) });
      }
      return { kind: "retired", from, to: n, steps };
    };
    // A plan `key` as forecast() ran it as `plan` in the runs of `set`.
    const describe = (key, stopInvesting, retires, phases, set, plan = key) => {
      const turn = stopInvesting === null ? 0 : monthIndex(stopInvesting) - first;
      const amount = inMoney(kind);
      const each = (f) => Object.fromEntries(GROWTHS.map((g) => [g, f(set[g].plan(plan))]));
      return {
        key, stopInvesting, retires,
        values: each((run) => run.values.map(amount)),
        runsOut: each((run) => run.runsOut),
        lastsWith: each((run) => amount(run.needs()[turn], turn)),
        phases: phases.filter((p) => p.to > p.from),
      };
    };
    // Stops working after the month `last`: invests until then, and
    // lives off the portfolio from the month after.
    const stopping = (key, last, set) => describe(key, monthIndex(last) > first ? last : null, monthFromIndex(monthIndex(last) + 1), [
      ...(monthIndex(last) > first ? [invest(0, monthIndex(last) - first + 1)] : []),
      living(monthIndex(last) - first + 1, monthIndex(last) + 1)], set, "fi");
    return { invest, coast, living, describe, stopping };
  };

  return {
    start,
    from,
    value,
    known,
    payIn: {
      amount: payIn?.amount ?? null,
      months: payIn?.months ?? null,
      change: payIn?.change ?? null,
      invested,
      withdrawal: (payIn?.amount ?? 0) < 0,
      changes: plan.changes.map((step) => ({ month: monthFromIndex(step.index), amount: plan.at(step.index), average: step.change.amount === null })),
      rises,
    },
    rates,
    retirement: Number.isFinite(retirement) ? monthFromIndex(retirement) : null,
    retired,
    fiNumber,

    // At the expected return: { coast, barebones, flatshare, lean, fi }. Coast FI is
    // null without a year of birth, once retired, or without an FI number;
    // Lean FI without essential expenses or purchases; Barebones FI without
    // essential expenses, or when it needs as much as Lean FI; Flatshare FI
    // (Lean FI with the room rent going on after retirement) once retired,
    // or when it needs as much as Lean FI. Each is
    // { fiNumber, progress: the portfolio ÷ that, month: when it is reached
    // (null if not before retirement, or within MAX_PROJECTION_MONTHS),
    // months: from start (0: reached) }; progress, month and months are null without a portfolio,
    // or with an FI number of 0 (nothing to reach). Coast FI's fiNumber is
    // what the portfolio needs at start (forecast's coastNumber, which no
    // pay-in lowers, planned or one-off), and it has fiAtRetirement, the FI
    // number it grows to.
    milestones() {
      const main = run();
      const milestone = (number, result) => {
        const month = known && number > 0 ? fiMonth(result, number) : null;
        return {
          fiNumber: number,
          progress: known && number > 0 ? value / number : null,
          month,
          months: month === null ? null : monthIndex(month) - first,
        };
      };
      const coast = (number, month = value >= number ? start : main.plan("coast").coastMonth()) => ({
        fiNumber: number,
        progress: known ? (number > 0 ? value / number : 1) : null,
        month: known ? month : null,
        months: known && month !== null ? monthIndex(month) - first : null,
        fiAtRetirement: main.fiAtRetirement(),
      });
      const regular = store.expenses.some((item) => item.active !== false && item.essential);
      const essential = regular || store.purchases.some((item) => item.essential && item.retirementMonths !== 0);
      const lean = essential ? milestone(goal({ essential })(first + 1), run({ essential })) : null;
      const minimum = goal({ minimum: true })(first + 1);
      const sharing = goal({ essential, sharing: true })(first + 1);
      return {
        coast: main.coastNumber() === null || !(fiNumber > 0) ? null : coast(main.coastNumber()),
        barebones: regular && minimum < lean.fiNumber ? milestone(minimum, run({ minimum: true })) : null,
        flatshare: lean && nowIndex < retirement && sharing < lean.fiNumber ? milestone(sharing, run({ essential, sharing: true })) : null,
        lean,
        fi: milestone(fiNumber, main),
      };
    },

    // The Path to FI chart, in "nominal" money (of each month) or "today"'s:
    // the portfolio at the expected return and RETURN_SPREAD points less
    // and more, paying in until retirement. null without an FI number.
    // Otherwise { rates, reach: { low, mid, high }, when each reaches FI
    // (as milestones()), points: [{ month, low, mid, high, goal }] }, goal
    // being what FI needs at the end of that month: the FI number of
    // retiring the month after. The points are the months after start the
    // chart shows: until the low
    // one reaches FI (or 1.5 times as long as the mid one, or else the high
    // one) and a little after, at least a year, never from retirement on.
    // None when the portfolio is at FI already.
    path(kind = "nominal") {
      if (!(fiNumber > 0)) return null;
      if (pathsIn.has(kind)) return pathsIn.get(kind);
      const results = Object.fromEntries(GROWTHS.map((g) => [g, run({ growth: g })]));
      const reach = Object.fromEntries(GROWTHS.map((g) => [g, fiMonth(results[g], fiNumber)]));
      const after = (month) => (month === null ? null : monthIndex(month) - first);
      let shown = MAX_PROJECTION_MONTHS;
      if (reach.low !== null) shown = after(reach.low);
      else if (reach.mid !== null) shown = after(reach.mid) * 1.5;
      else if (reach.high !== null) shown = after(reach.high) * 1.5;
      // Up to MAX_PROJECTION_MONTHS, or past it to a little after the
      // latest FI date.
      const cap = Math.max(MAX_PROJECTION_MONTHS, Math.ceil((after(reach.low ?? reach.mid ?? reach.high) ?? 0) * 1.1));
      const count = reach.mid === start ? 0
        : Math.min(cap, Math.max(12, Math.ceil(shown * 1.1)), retirement - 1 - first, results.mid.length - 1);
      const line = (g, k) => inMoney(kind)(results[g].plan("keep").values[k], k);
      const target = (k) => (kind === "today" ? goal({})(first + k + 1) : inflated(goal({})(first + k + 1), inflation, k));
      const points = [];
      for (let k = 1; k <= count; k++) {
        points.push({ month: monthFromIndex(first + k), low: line("low", k), mid: line("mid", k), high: line("high", k), goal: target(k) });
      }
      const path = { rates, reach, points };
      pathsIn.set(kind, path);
      return path;
    },

    // What plan `key` ("keep", "coast" or "fi") is worth at the end of the
    // month `index`, at the expected return, in today's money.
    valueIn(index, key = "keep") {
      return todays(run({ coastContribution: store.settings.coastPayIn }).plan(key).values[index - first], index - first);
    },

    // What is paid in in the month of `index` while working, with `extra`
    // taken out, in the money of then.
    payInAt(index) {
      return paidIn(index);
    },

    // The first month before retirement whose pay-in doesn't cover `extra`:
    // { month, amount: what is missing, in today's money }, or null.
    shortfall() {
      const end = Number.isFinite(retirement) ? retirement : first + MAX_PROJECTION_MONTHS + 1;
      for (let index = open; index < end; index++) {
        if (left(index) < -0.5) return { month: monthFromIndex(index), amount: -left(index) / prices(index) };
      }
      return null;
    },

    // forecast() at `growth` ("low", "mid" or "high"), investing
    // `coastContribution` a month after Coast FI (the coast pay-in from
    // Settings unless given), in "nominal" money or "today"'s.
    forecast({ growth = "mid", coastContribution = store.settings.coastPayIn, money: kind = "nominal" } = {}) {
      const result = run({ growth, coastContribution });
      const amount = inMoney(kind);
      const before = Number.isFinite(retirement) ? retirement - 1 - first : 0; // when retirement starts
      return {
        months: result.months(),
        retirement: result.retirement,
        goal: result.goal().map(amount),
        fiAtRetirement: amount(result.fiAtRetirement(), before),
        coastNumber: result.coastNumber(),
        plans: Object.fromEntries(PLANS.map((key) => {
          const { values, fiMonth, atRetirement, runsOut, coastMonth, needs } = result.plan(key);
          return [key, { values: values.map(amount), coastMonth: coastMonth(), fiMonth, atRetirement: amount(atRetirement, before), runsOut, needs: needs().map(amount) }];
        })),
      };
    },

    // The Forecast page's plans, each with the dates of the expected
    // return, at that and at RETURN_SPREAD points less and more: so the low
    // and high growth show what happens to the same plan when markets do
    // worse or better. Values in "nominal" money (of each month) or
    // "today"'s. null without a year of birth. Otherwise {
    //   months: shown months, from start to the end of the life expectancy,
    //   retirement: its first month,
    //   plans: [{ key: "fi" (Retire early), "coast", "keep" or "safe", or
    //     just "keep" once retired,
    //     stopInvesting: the last month paid in in full (null: none after
    //       start), retires: the first month lived off the portfolio; both
    //       null when the plan doesn't happen before retirement (no FI or
    //       Coast FI by then, or only in the month before),
    //     values: { low, mid, high }, one per shown month,
    //     runsOut: { low, mid, high }, the first month with nothing left, or
    //       null when money is left at the end of the life expectancy,
    //     lastsWith: { low, mid, high }, what the portfolio has to be more
    //       than at its turn, the end of stopInvesting (of start when that
    //       is null), for the money to last to the end of the life
    //       expectancy with the plan's course from there on: forecast()'s
    //       needs,
    //     phases: [{ kind: "invest", "coast" or "retired", from, to (indexes
    //       of shown months; the last phase ends at months.length),
    //       steps }] }] }
    // safe is there only when Retire early runs out at the low growth: it
    // stops working at the first age (in January) before retirement from
    // which the money lasts even then, or has retires null when no age
    // does.
    // A phase's steps split it where its monthly amount changes: { from,
    // to, amount (a month, as entered: pay-ins as planned, what the
    // portfolio pays in today's money) }; while retired also share (the
    // part of the spending the portfolio pays, the rest coming from
    // income) and changes ({ name, kind, starts } where starts is true
    // for a start, false for an end and null for a new income amount).
    plans(kind = "nominal") {
      if (plansIn.has(kind)) return plansIn.get(kind);
      const remember = (result) => (plansIn.set(kind, result), result);
      if (!Number.isFinite(retirement)) return remember(null);
      const { main, fixed, results, safe } = turns();
      const months = main.months();
      const { invest, coast, living, describe, stopping } = planParts(kind, months.length);
      const ret = retirement - first;
      if (retired) return remember({ months, retirement: monthFromIndex(retirement), plans: [describe("keep", null, start, [living(0, retirement)], results)] });
      // Each phase from the month after the one before it ends.
      const fi = happens(fixed.fi) ? stopping("fi", fixed.fi, results) : describe("fi", null, null, [], results);
      const coastFrom = happens(fixed.coast) ? monthIndex(fixed.coast) - first + 1 : null;
      const coasting = coastFrom === null ? describe("coast", null, null, [], results)
        : describe("coast", coastFrom > 1 ? fixed.coast : null, monthFromIndex(retirement), [
          ...(coastFrom > 1 ? [invest(0, coastFrom)] : []),
          coast(coastFrom > 1 ? coastFrom : 0, ret),
          living(ret, retirement)], results);
      const keep = describe("keep", monthFromIndex(retirement - 1), monthFromIndex(retirement), [invest(0, ret), living(ret, retirement)], results);
      const safely = safe() === undefined ? []
        : [safe() === null ? describe("safe", null, null, [], results, "fi") : stopping("safe", safe(), runsWith({ coast: null, fi: safe() }))];
      return remember({ months, retirement: monthFromIndex(retirement), plans: [fi, coasting, keep, ...safely] });
    },

    // The What if page's Stop working at an age: stops working after the
    // month `last`, whatever the portfolio has then, and lives off it from
    // the month after. Never before the month before `from`, as the months
    // since `start` are worked already (null: then, now), and from the
    // month before retirement on, that is working until retirement. As
    // plans() describes its plans, in "nominal" money or "today"'s: {
    //   months, retirement: as plans() has them,
    //   plan: a plan with the key "pick", at the expected return and
    //     RETURN_SPREAD points less and more, with the same dates,
    // }; null without a year of birth, or once retirement has come, by
    // `start` or by `now`.
    stopAfter(last, kind = "nominal") {
      if (!Number.isFinite(retirement) || retired || nowIndex >= retirement) return null;
      const month = monthFromIndex(Math.min(last === null ? open - 1 : Math.max(monthIndex(last), open - 1), retirement - 1));
      const set = runsWith({ coast: null, fi: month });
      const { stopping } = planParts(kind, set.mid.length);
      return { months: set.mid.months(), retirement: monthFromIndex(retirement), plan: stopping("pick", month, set) };
    },

    // stopsIn(), without working out the rest of plans().
    stops() {
      if (!Number.isFinite(retirement) || retired) return null;
      const { fixed, safe } = turns();
      const after = (month) => (month === null ? null : addMonths(month, 1));
      const work = happens(fixed.fi) ? after(fixed.fi) : null;
      return { work, low: safe() === undefined ? work : after(safe()) };
    },

    // When the Stop working plan stops, at the expected return: { retires:
    // the first month lived off the portfolio, the month after FI, or null
    // when FI doesn't come before the month before retirement; runsOut:
    // the first month with nothing left after it, or null when it lasts
    // to the end of the life expectancy (also when it doesn't stop) }.
    // null without a year of birth, or once retired. The What if page
    // compares it.
    stopsWorking() {
      if (!Number.isFinite(retirement) || retired) return null;
      const result = run();
      const retires = stops(result);
      return { retires, runsOut: retires === null ? null : result.fiRunsOut() };
    },

    // The pay-in scenarios: when you could stop working when paying in the
    // same amount every month from now on, instead of the pay-in plan,
    // at the expected return, to compare with the plan. The amounts are 0
    // to 3,000 whole units of the currency in steps of 250 (PAY_IN_STEPS),
    // the average pay-in (whole cents; a withdrawal counts as 0), and what
    // the plan pays in when that is the same every month, each a row of its
    // own unless it is one of the others. null without a year of birth,
    // once retired, or when FI is reached at `start`. Otherwise {
    //   average: the average pay-in, months: how many months it is of (0
    //     without values),
    //   rows: [{ amount, average (the average's row), plan (the plan's row),
    //     retires }], most first,
    //   plan: { retires } with the pay-in plan when it changes before
    //     retirement, a row of its own then; else null, and a row has plan,
    // } where retires is when the Stop working plan would stop: the month
    // after FI, or null when FI doesn't come before the month before
    // retirement.
    payIns() {
      if (!Number.isFinite(retirement) || retired) return null;
      const mean = averagePayIn(series);
      const average = Math.max(0, Math.round(mean?.average ?? 0));
      if (run({ payIn: average }).fiMonth() === monthFromIndex(open - 1)) return null;
      // What the plan pays in every month before retirement, or null when
      // that changes. With no month left, as the average's row.
      const current = plan.at(open);
      const same = open >= retirement ? average
        : plan.changes.every((step) => step.index <= open || step.index >= retirement || plan.at(step.index) === current) ? current : null;
      const amounts = [...new Set([...PAY_IN_STEPS, average, ...(same === null ? [] : [same])])]
        .sort((a, b) => b - a)
        .map((amount) => ({ amount, average: amount === average, plan: amount === same }));
      return {
        average,
        months: mean?.months ?? 0,
        rows: amounts.map((row) => ({ ...row, retires: stops(run({ payIn: row.amount })) })),
        plan: same === null ? { retires: stops(run({ coastContribution: store.settings.coastPayIn })) } : null,
      };
    },
  };
}

// The amounts a month the pay-in scenarios compare, in cents: 0 to 3,000
// whole units of the currency in steps of 250.
export const PAY_IN_STEPS = Array.from({ length: 13 }, (_, i) => i * 250 * 100);

// ---------------------------------------------------------------- what if
// The What if page: each what-if changes one thing, works out the plan with
// it, and compares that with the plan as it is. None of them changes the
// plan. Buying a flat (below) is one too.

// The Forecast and What if draw their plans only up to the end of the
// year of this age (or of the life expectancy when that comes first),
// while whether the money lasts is still worked out to the life
// expectancy.
export const CHART_AGE = 85;

// The months and a plan of plans() or stopAfter() ({ months, plan }),
// shown only up to the end of the year of `age`: the values and phases end
// there, while runsOut and lastsWith stay as worked out to the life
// expectancy. All of them when they end sooner, or when the months start
// in that year or later.
export function shownUntil({ months, plan }, birthYear, age) {
  const from = (birthYear + age) * 12; // January of `age`
  if (monthIndex(months[0]) >= from) return { months, plan };
  const n = Math.min(months.length, from + 12 - monthIndex(months[0]));
  const cut = (parts) => parts.filter((part) => part.from < n).map((part) => ({ ...part, to: Math.min(part.to, n) }));
  return {
    months: months.slice(0, n),
    plan: {
      ...plan,
      values: Object.fromEntries(Object.entries(plan.values).map(([growth, values]) => [growth, values.slice(0, n)])),
      phases: cut(plan.phases).map((phase) => ({ ...phase, steps: cut(phase.steps) })),
    },
  };
}

// When you could stop working with an outlook, as the Forecast's plans
// count it: { work: when Stop working stops, low: from when the money
// lasts even at the low growth (Even at …'s when it is there, else
// work's) }, each the first month lived off the portfolio, or null when
// not before retirement. null without a year of birth, or once retired.
export function stopsIn(outlook) {
  return outlook.stops();
}

// A one-off you haven't planned: { month, amount } paid in (or taken out,
// below 0) once, in today's money, like a planned one-off. Returns { plan,
// oneOff }: stopsIn the plan as it is, and with the one-off as well.
export function oneOffWhatIf(store, oneOff, now = currentMonth()) {
  const events = [...store.events, { id: "what-if", name: "What if", month: oneOff.month, amount: oneOff.amount }];
  return { plan: stopsIn(fiOutlook(store, now)), oneOff: stopsIn(fiOutlook({ ...store, events }, now)) };
}

// The shares spent more or less that the spending what-if compares, in
// percent: 30 % less to 30 % more in steps of 10.
export const SPENDING_STEPS = Object.freeze([-30, -20, -10, 0, 10, 20, 30]);

// Spend more or less: when you could stop working if every expense were a
// share more or less from now on, for good, with your income the same. What
// you spend less you pay in while you work, on top of the pay-in plan; what
// you spend more comes out of it, never below 0. Both in the money of each
// month, as the expenses rise with inflation. null without a year of birth,
// or once retired. Otherwise {
//   monthly: the expenses with buffer this month,
//   rows: [{ percent, monthly: what that changes a month now, retires: as
//     stopsWorking() counts it }], in the order of SPENDING_STEPS; the 0
//     row is the plan as it is,
// }.
export function spendingWhatIf(store, now = currentMonth()) {
  const plan = fiOutlook(store, now).stopsWorking();
  const monthly = budget(store, monthIndex(now)).expenses.total;
  if (plan === null) return null;
  // The expenses with buffer in the month of `index`, in today's money, as
  // the plan counts them while working.
  const { birthYear } = store.settings;
  const retirement = retirementIndex(store.settings);
  const edges = [...edgesOf(store.expenses, birthYear, retirement), retirement].sort((a, b) => a - b);
  const total = byStretch(edges, (index) => budget(store, index).expenses.total);
  const row = (percent) => {
    if (percent === 0) return { percent, monthly: 0, retires: plan.retires };
    const share = percent / 100;
    const scale = (item) => ({ ...item, amount: item.amount * (1 + share) });
    const { annual, retirementAnnual } = store.tripAllowance;
    const adjusted = {
      ...store, expenses: store.expenses.map(scale), purchases: store.purchases.map(scale),
      tripAllowance: { annual: annual * (1 + share), retirementAnnual: retirementAnnual === null ? null : retirementAnnual * (1 + share) },
    };
    const extra = (index, price) => total(index) * share * price;
    return { percent, monthly: monthly * share, retires: fiOutlook(adjusted, now, { extra }).stopsWorking().retires };
  };
  return { monthly, rows: SPENDING_STEPS.map(row) };
}

// Growth and inflation: when you could stop working, as stopsWorking()
// counts it, at an expected return from 2 points less to 2 points more
// than the one in Settings, and inflation from 1 point less to 1 point
// more (never below 0). null without a year of birth, or once retired.
// Otherwise {
//   returns, inflations: the percentages a year, from low to high,
//   cells: one row per return, one cell per inflation: { growth,
//     inflation, retires, runsOut, plan (the one with the Settings') },
// }.
export function growthWhatIf(store, now = currentMonth()) {
  const { expectedReturn, inflation } = store.settings;
  if (fiOutlook(store, now).stopsWorking() === null) return null;
  // Whole points around a value, kept to its two decimals.
  const around = (value, spread) => Array.from({ length: 2 * spread + 1 }, (_, k) => Math.round((value + k - spread) * 100) / 100);
  const returns = around(expectedReturn, 2);
  const inflations = around(inflation, 1).filter((v) => v >= 0);
  const cells = returns.map((growth) => inflations.map((rate) => {
    const other = { ...store, settings: { ...store.settings, expectedReturn: growth, inflation: rate } };
    // The FI numbers, in today's money, are the same at each of them, but
    // for an Altersvorsorgedepot.
    if (!store.income.some(isDepot)) retiredCaches.set(other, retiredCaches.get(store));
    const { retires, runsOut } = fiOutlook(other, now, { previousSettings: store.settings }).stopsWorking();
    return { growth, inflation: rate, retires, runsOut, plan: growth === expectedReturn && rate === inflation };
  }));
  return { returns, inflations, cells };
}

// Living alone. Rent and pay-ins are read from the plan. The only amounts
// supplied by the comparison are the bills saved each month (in total).
// Keep sharing is the plan as saved, unless income ending at retirement
// is explicitly extended. Fixed end dates still apply in either case.
export function livingAloneWhatIf(store, { savings = 0, low = false, extend = false } = {}, now = currentMonth()) {
  const { birthYear, expectedReturn } = store.settings;
  const saved = fiOutlook(store, now);
  const start = monthIndex(saved.from);
  const retirement = retirementIndex(store.settings);
  const income = extend ? keepSharing(store.income) : store.income;
  const rooms = counted(income).filter((item) => item.category === FLATSHARE);
  // What the rooms bring in while the plan retires in the month `retired`.
  const rentWhen = (retired) => byStretch(edgesOf(rooms, birthYear, retired, { parts: true }), (index) => sum(rooms
    .filter((item) => countsIn(item, index, birthYear, retired))
    .map((item) => monthlyAmount(incomeAt(item, index, birthYear)))));
  const rentAt = rentWhen(retirement);
  const rent = rentAt(start);
  if (!rent) return null;
  const payIn = payInPlan(store, portfolioSeries(store), saved.start).at(start);
  // What living alone costs more in a month, in today's money.
  const more = (index) => {
    const amount = rentAt(index);
    return amount > 0 ? amount - savings : 0;
  };
  const monthly = rent - savings;
  const result = { rent, monthly, payIn, alone: Math.max(0, payIn - monthly), rows: [] };
  if (birthYear === null || !hasExpenses(store) || start >= retirement) return result;

  const settings = low ? { ...store.settings, expectedReturn: growthRates(expectedReturn).low } : store.settings;
  const shared = { ...store, settings, income };
  const reference = fiOutlook(shared, now, { previousSettings: store.settings });
  const { retires: stop, runsOut } = reference.stopsWorking();
  // All portfolios at the same month end, assuming work until then.
  result.retirement = reference.retirement;
  const at = monthIndex(stop ?? reference.retirement) - 1;
  result.month = monthFromIndex(at);
  const value = (outlook) => outlook.valueIn(at);

  // FI and withdrawals use income only for months already retired. In
  // those months an item ending at retirement is always over, and one
  // starting at retirement has always begun. Offset the room income in
  // one schedule, so lower bills (and their buffer) count just once.
  const changes = changesAfter({ settings, expenses: [], income: rooms }, start, { parts: true });
  const rentAfter = rentWhen(start);
  const offset = (index) => {
    const amount = rentAfter(index);
    return amount > 0 ? savings + bufferOn(savings, settings) - amount : 0;
  };
  const scenario = (months) => {
    const move = start + months;
    const adjustment = {
      from: { month: monthFromIndex(move) }, until: null, everyMonths: 1, amount: offset(move),
      changes: changes.filter((index) => index > move).map((index) => ({ from: { month: monthFromIndex(index) }, amount: offset(index) })),
    };
    const extra = (index, price) => (index < move ? 0 : more(index) * price);
    const outlook = fiOutlook({ ...shared, income: [...income, adjustment] }, now, { extra, previousSettings: store.settings });
    const { retires, runsOut } = outlook.stopsWorking();
    // A month it can't be paid in counts only while still working.
    const gap = outlook.shortfall();
    const short = gap && (!retires || gap.month < retires) ? gap : null;
    return {
      months, retires: short ? null : retires, runsOut, short,
      portfolio: gap && gap.month <= result.month ? null : value(outlook),
      invested: sum(Array.from({ length: months }, (_, i) => more(start + i))),
    };
  };
  result.rows = [scenario(0), scenario(12), scenario(36), {
    months: null, retires: stop, runsOut, portfolio: value(reference),
  }];
  return result;
}

// ---------------------------------------------------------------- flat
// Buying a flat, as a what-if: the plan never counts it. The What if page
// compares the plan as it is (renting) with the plan and the flat.
//
// A flat (store.flat, or one being typed): {
//   month: when it is bought (the first month it is lived in),
//   price, costsPercent (purchase costs, % of the price), ownMoney (what is
//     paid without the loan): in the money of that month, in cents;
//   interest (% a year) for fixedYears, then interestAfter (null: the
//     same);
//   repayment: { percent } (% of the loan a year at first) or { amount }
//     (the payment a month, interest included, the same to the end);
//   running (Hausgeld and Grundsteuer) and subletting (rent taken in,
//     after tax; 0 for none): a month, in today's money, rising with
//     inflation like expenses and income;
//   stops: the ids of the expenses that end when it is bought (the rent),
//   incomeStops: the ids of the income that ends then (such as the rent a
//     flatshare's room brings in),
// }

// What a flat's percentages may be, and its fixed interest period in years.
export const FLAT_LIMITS = Object.freeze({ costsPercent: 30, interest: 20, repayment: 20, fixedYears: Object.freeze({ min: 1, max: 40 }) });

const isPercentUpTo = (value, max) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;

// A flat's purchase costs, in whole cents.
export const flatCosts = (flat) => Math.round((flat.price * flat.costsPercent) / 100);

// What is wrong with a flat, or null. expenses and income: the store's,
// which `stops` and `incomeStops` must name.
export function flatError(flat, expenses, income) {
  if (!isObject(flat)) return "must be an object or null";
  try {
    checkKeys(flat, FLAT_KEYS, "flat");
  } catch (error) {
    return error.message.replace(/^flat /, "");
  }
  if (!isMonth(flat.month)) return "has an invalid month";
  if (!isCents(flat.price, { min: 1 })) return "price must be a number of cents above 0";
  if (!isPercentUpTo(flat.costsPercent, FLAT_LIMITS.costsPercent)) return `costsPercent must be from 0 to ${FLAT_LIMITS.costsPercent}`;
  if (!isCents(flat.ownMoney, { min: 0 })) return "ownMoney must be zero or more cents";
  if (!isPercentUpTo(flat.interest, FLAT_LIMITS.interest)) return `interest must be from 0 to ${FLAT_LIMITS.interest}`;
  if (!isWholeIn(flat.fixedYears, FLAT_LIMITS.fixedYears)) return `fixedYears must be whole years from ${FLAT_LIMITS.fixedYears.min} to ${FLAT_LIMITS.fixedYears.max}`;
  if (flat.interestAfter !== null && !isPercentUpTo(flat.interestAfter, FLAT_LIMITS.interest)) return `interestAfter must be null or from 0 to ${FLAT_LIMITS.interest}`;
  if (flat.ownMoney > flat.price + flatCosts(flat)) return "ownMoney must be at most the price and the costs";
  const { repayment } = flat;
  const percent = isObject(repayment) && Object.keys(repayment).length === 1 && "percent" in repayment;
  const amount = isObject(repayment) && Object.keys(repayment).length === 1 && "amount" in repayment;
  if (!(percent && isPercentUpTo(repayment.percent, FLAT_LIMITS.repayment) && repayment.percent > 0) && !(amount && isCents(repayment.amount, { min: 1 }))) {
    return `repayment must be { percent } above 0 and up to ${FLAT_LIMITS.repayment}, or { amount } in cents above 0`;
  }
  if (!isCents(flat.running, { min: 0 })) return "running must be zero or more cents";
  if (!isCents(flat.subletting, { min: 0 })) return "subletting must be zero or more cents";
  if (!Array.isArray(flat.stops) || new Set(flat.stops).size !== flat.stops.length) return "stops must be a list of expense ids, each once";
  if (flat.stops.some((id) => !expenses.some((item) => item.id === id))) return "stops names an unknown expense";
  if (!Array.isArray(flat.incomeStops) || new Set(flat.incomeStops).size !== flat.incomeStops.length) return "incomeStops must be a list of income ids, each once";
  if (flat.incomeStops.some((id) => !income.some((item) => item.id === id))) return "incomeStops names an unknown income";
  if (flat.incomeStops.some((id) => income.some((item) => item.id === id && item.category === DEPOT))) return `incomeStops can't name the ${DEPOT}`;
  return null;
}

// Whether a flat can end an expense or income: not one that starts at
// retirement, which each plan reaches at its own time, nor an
// Altersvorsorgedepot, which each plan works out again.
const flatCanEnd = (item) => !(item.from && "at" in item.from) && !isDepot(item);

// The expenses and the income a flat can end, to choose from: { expenses,
// income }, each those that count now or later, and any ended already that
// the saved flat ends; the largest first.
export function flatEndable(store, now = currentMonth()) {
  const lists = budget(store, monthIndex(now));
  const endable = (kind, chosen = []) => {
    const open = [...lists[kind].now, ...lists[kind].later];
    return [...open, ...store[kind].filter((item) => chosen.includes(item.id) && !open.some((other) => other.id === item.id))]
      .filter(flatCanEnd)
      .sort((a, b) => monthlyAmount(b) - monthlyAmount(a) || a.name.localeCompare(b.name));
  };
  return { expenses: endable("expenses", store.flat?.stops), income: endable("income", store.flat?.incomeStops) };
}

// A loan of `loan` cents, month by month from its first month: interest at
// `interest` % a year for fixedYears, then at interestAfter. With
// repayment { percent } the payment is the loan × (interest + percent) ÷
// 12, and when the fixed period ends it is worked out again for what is
// left, at the new interest; with { amount } it is that amount, to the
// end. The payment never rises with inflation. Payments in whole cents.
// A payment below the interest in the fixed years lets the loan grow until
// then. Returns { payments: [{ from (months after the first; 0 is the
// first), amount }], months: how many months are paid (the last one only
// what is left), last: that month's payment, interest: paid in all }, or
// with months null when the payment doesn't cover the interest after the
// fixed years: never paid off.
export function loanSchedule({ loan, interest, fixedYears, interestAfter, repayment }) {
  if (!(loan > 0)) return { payments: [], months: 0, last: 0, interest: 0 };
  const fixed = fixedYears * 12;
  const paymentFor = (rest, percent) => ("percent" in repayment ? Math.round((rest * (percent + repayment.percent)) / 1200) : repayment.amount);
  const never = (payments) => ({ payments, months: null, last: null, interest: null });
  let rest = loan;
  let payment = paymentFor(loan, interest);
  const payments = [{ from: 0, amount: payment }];
  let paid = 0;
  for (let k = 0; k < MAX_PROJECTION_MONTHS; k++) {
    if (k === fixed) {
      payment = paymentFor(rest, interestAfter);
      if (payment !== payments.at(-1).amount) payments.push({ from: k, amount: payment });
    }
    const owed = (rest * (k < fixed ? interest : interestAfter)) / 1200;
    if (k >= fixed && payment <= owed) return never(payments);
    const last = Math.round(rest + owed);
    if (last <= payment) return { payments, months: k + 1, last, interest: paid + last - loan };
    paid += payment;
    rest += owed - payment;
  }
  // Past the projection horizon the payment and rate are fixed. Solve
  // for the remaining term without simulating potentially billions of months.
  const rate = interestAfter / 1200;
  if (payment <= rest * rate) return never(payments);
  const n = rate === 0 ? rest / payment : -Math.log1p(-rest * rate / payment) / Math.log1p(rate);
  const full = Math.floor(n);
  const fraction = n - full;
  const last = Math.round(payment * (rate === 0 ? fraction : -Math.expm1(-fraction * Math.log1p(rate)) / rate) * (1 + rate));
  const months = MAX_PROJECTION_MONTHS + full + (last ? 1 : 0);
  return { payments, months, last: last || payment, interest: paid + full * payment + last - loan };
}

// What buying `flat` does to the plan of `store`, from `now`: the plan as
// it is (renting) beside the plan with the flat (buying), at the expected
// return. The flat in the plan:
// - the own money comes from the cash accounts' latest values first
//   (never from the emergency fund), and the rest out of the portfolio, as
//   a one-off in its month;
// - the expenses in `stops` and the income in `incomeStops` stop counting
//   from that month on, within their own months (an item that takes each
//   one back out); one that starts at retirement isn't stopped, as each
//   plan retires at its own time. The running costs start then as an
//   essential expense, and subletting as an income, for good;
// - the loan's payments stay the same amount of money: in today's money,
//   each year of them counts at the value of its middle month;
// - what is paid in each month changes by what housing costs more than
//   renting then, in the money of that month: the payment, plus running
//   less subletting and the expenses that stop, plus the income that stops
//   (those four rising with inflation), never below 0.
// Returns {
//   costs, loan (0 when the own money pays it all),
//   schedule: loanSchedule's, with months for offsets: payments [{ month,
//     amount }], paidOff (the last month paid, null when never), months,
//     last, interest,
//   cash: { accounts (whether there are cash accounts), fromCash,
//     fromPortfolio, portfolio (its latest value, 0 without) },
//   housing: { before (the expenses that stop − the income that stops),
//     during (the payment + running − subletting) }, payIn: { before (what the plan pays in),
//     during (with the flat, never below 0) }: a month, in the money of the
//     month bought, that month;
//   renting, buying: { work: when Stop working (Retire early) stops, low:
//     the first month that lasts even at the low growth (that plan's own,
//     or Even at …'s), each a month or null when not before retirement }, or
//     null without a year of birth, or once retired,
//   fiNumber: { renting, buying } for retiring the month after the last
//     payment, in today's money,
//   store: the plan with the flat, as a store to project (never saved), and
//   outlook: its fiOutlook(),
// }, with renting, buying, fiNumber, store and outlook null when the loan is
// never paid off or runs beyond the projection horizon.
export function flatWhatIf(store, flat, now = currentMonth()) {
  const { birthYear, inflation } = store.settings;
  const renting = fiOutlook(store, now);
  const first = monthIndex(renting.start);
  const buy = monthIndex(flat.month);
  const costs = flatCosts(flat);
  const loan = Math.max(0, flat.price + costs - flat.ownMoney);
  const interestAfter = flat.interestAfter ?? flat.interest;
  const loanPlan = loanSchedule({ loan, interest: flat.interest, fixedYears: flat.fixedYears, interestAfter, repayment: flat.repayment });
  const months = loanPlan.months;
  const schedule = {
    ...loanPlan,
    payments: loanPlan.payments.map((p) => ({ month: monthFromIndex(buy + p.from), amount: p.amount })),
    paidOff: months && buy + months <= 10000 * 12 ? monthFromIndex(buy + months - 1) : null,
  };
  const accounts = store.accounts.some((a) => a.kind === "cash");
  const cashNow = netWorthSeries(store).at(-1)?.kinds.cash ?? 0;
  const fromCash = Math.min(flat.ownMoney, cashNow);
  const fromPortfolio = flat.ownMoney - fromCash;

  // The payment in the month `index`: 0 outside the loan, what is left in
  // its last month.
  const paymentAt = (index) => {
    if (index < buy || (months !== null && index >= buy + months)) return 0;
    if (months !== null && index === buy + months - 1) return loanPlan.last;
    return loanPlan.payments.findLast((p) => buy + p.from <= index)?.amount ?? 0;
  };
  // The expenses and the income that stop, each from the month bought or
  // its own later start (a month or an age, which never comes without a
  // year of birth), until its own end.
  const ends = (items, ids) => items.filter((item) => item.active !== false && ids.includes(item.id) && flatCanEnd(item));
  const stopping = ends(store.expenses, flat.stops);
  const losing = ends(store.income, flat.incomeStops);
  const stopsFrom = (item) => (item.from && boundIndex(item.from, false, birthYear, Infinity) > buy ? item.from : { month: flat.month });
  const retirement = retirementIndex(store.settings);
  // What they come to in the month `index` (today's money), as the plan
  // counts them while working.
  const stopAt = (item) => boundIndex(stopsFrom(item), false, birthYear, retirement);
  const endedIn = (items) => {
    const edges = [...edgesOf(items, birthYear, retirement, { parts: true }), ...items.map(stopAt).filter(Number.isFinite)].sort((a, b) => a - b);
    return byStretch(edges, (index) => sum(items
      .filter((item) => countsIn(item, index, birthYear, retirement) && index >= stopAt(item))
      .map((item) => monthlyAmount(incomeAt(item, index, birthYear)))));
  };
  const stopped = endedIn(stopping);
  const lost = endedIn(losing);
  // What housing costs more than renting in the month `index`, in the
  // money of then.
  const extra = (index, price) => (index < buy ? 0 : paymentAt(index) + (flat.running - flat.subletting - stopped(index) + lost(index)) * price);
  const before = renting.payInAt(buy);
  const result = {
    costs,
    loan,
    schedule,
    cash: { accounts, fromCash, fromPortfolio, portfolio: renting.value },
    housing: { before: inflated(stopped(buy) - lost(buy), inflation, buy - first), during: paymentAt(buy) + inflated(flat.running - flat.subletting, inflation, buy - first) },
    payIn: { before, during: Math.max(0, before - extra(buy, inflated(1, inflation, buy - first))) },
    renting: null,
    buying: null,
    fiNumber: null,
    store: null,
    outlook: null,
  };
  if (months === null || months > MAX_PROJECTION_MONTHS) return result;

  // The plan with the flat.
  const expense = (id, name, amount, from, until = null) => ({ id, name, category: "", amount, everyMonths: 1, from: { month: from }, until: until && { month: until }, active: true, essential: true });
  const expenses = [
    ...store.expenses,
    ...stopping.map((item) => ({ ...item, id: `flat-stops-${item.id}`, amount: -item.amount, from: stopsFrom(item) })),
  ];
  if (flat.running > 0) expenses.push(expense("flat-running", "Hausgeld and Grundsteuer", flat.running, flat.month));
  // The loan's payments in today's money: a year at a time, split where
  // the payment changes and for the last month.
  const splits = new Set([buy + months - 1, buy + months, ...loanPlan.payments.map((p) => buy + p.from)]);
  for (let from = buy; from < buy + months;) {
    let until = Math.min(from + 12, buy + months);
    for (const at of splits) if (at > from && at < until) until = at;
    expenses.push(expense(`flat-loan-${from}`, "Loan", deflated(paymentAt(from), inflation, (from + until - 1) / 2 - first), monthFromIndex(from), monthFromIndex(until - 1)));
    from = until;
  }
  const income = [
    ...store.income,
    ...losing.map((item) => ({ ...item, id: `flat-stops-${item.id}`, amount: -item.amount, from: stopsFrom(item),
      changes: item.changes?.map((change) => ({ ...change, amount: -change.amount })) })),
  ];
  if (flat.subletting > 0) income.push({ id: "flat-subletting", name: "Subletting", category: "", amount: flat.subletting, everyMonths: 1, from: { month: flat.month }, until: null });
  const events = fromPortfolio > 0
    ? [...store.events, { id: "flat-own-money", name: "Own money for the flat", month: flat.month, amount: -deflated(fromPortfolio, inflation, buy - first) }]
    : store.events;
  const buying = { ...store, expenses, income, events };

  const paidOff = buy + months;
  const outlook = fiOutlook(buying, now, { extra });
  return {
    ...result,
    renting: stopsIn(renting),
    buying: stopsIn(outlook),
    fiNumber: { renting: fiNumberIn(store, paidOff), buying: fiNumberIn(buying, paidOff) },
    store: buying,
    outlook,
  };
}

// ---------------------------------------------------------------- changes
// Each returns a new store and leaves the old one untouched.

export function newId() {
  return globalThis.crypto.randomUUID();
}

function sortRecords(store, records) {
  const order = new Map(store.accounts.map((a, i) => [a.id, i]));
  return records.sort((a, b) => a.month.localeCompare(b.month) || order.get(a.account) - order.get(b.account));
}

// Adds an expense or income item, or changes the one with its id. Checks the
// item as parseStore does, and that it does not start and end at retirement.
// Returns { ok: true, store } or { ok: false, error }.
// Income starts active and keeps its status when edited.
export function saveItem(store, kind, item) {
  const at = store[kind].findIndex((existing) => existing.id === item.id);
  if (kind === "income") {
    item = { active: store.income[at]?.active ?? true, changes: [], ...item, pension: item.pension ?? null, depot: item.depot ?? null };
  }
  const error = itemError(store, kind, item);
  if (error) return { ok: false, error };
  const next = structuredClone(store);
  if (at === -1) next[kind].push({ ...item });
  else next[kind][at] = { ...item };
  // A flat can't end an Altersvorsorgedepot: income that becomes one isn't
  // ended any more.
  if (kind === "income" && item.category === DEPOT && next.flat) next.flat.incomeStops = next.flat.incomeStops.filter((stop) => stop !== item.id);
  return { ok: true, store: next };
}

function itemError(store, kind, item) {
  if (!isText(item.name) || item.name === "") return "Enter a name";
  if (item.category !== "" && !store.categories[kind].includes(item.category)) return `Category "${item.category}" no longer exists`;
  // An Altersvorsorgedepot's amount is worked out, and may come to 0.
  const least = kind === "income" && item.category === DEPOT ? 0 : 1;
  if (!isCents(item.amount, { min: least })) return item.amount >= MAX_CENTS ? "Amount is too large" : least ? "Amount must be more than 0" : "Amount must not be below 0";
  if (!Number.isInteger(item.everyMonths) || item.everyMonths < 1 || item.everyMonths > 120) return "Paid every must be whole months from 1 to 120";
  if (!isBound(item.from)) return "Choose when it starts";
  if (!isBound(item.until, kind === "income")) return "Choose when it ends";
  if (item.from?.at === "retirement" && item.until?.at === "retirement") return "It cannot start and end at retirement";
  if (typeof item.active !== "boolean") return "Active must be true or false";
  if (kind === "expenses" && typeof item.essential !== "boolean") return "Essential must be true or false";
  if (kind === "income") {
    const error = pensionError(item) ?? depotError(item) ?? depotAccountError(item, store.accounts) ?? incomeChangesError(item);
    if (error) return error;
    const { birthYear } = store.settings;
    const { from, until } = itemWindow(item, birthYear, retirementIndex(store.settings));
    const starts = new Set();
    for (const change of item.changes) {
      const at = changeIndex(change, birthYear);
      if (!Number.isFinite(at)) return "An age needs your year of birth in Settings";
      if (starts.has(at)) return "Two income changes start in the same month";
      starts.add(at);
      if (item.from?.at !== "retirement" && at <= from) return "A change must come after the income starts";
      if (at >= until) return "A change must come before the income ends";
    }
    if (item.category === STATE_PENSION && store.income.some((other) => other.category === STATE_PENSION && other.id !== item.id)) {
      return "There is a state pension already: edit that one";
    }
    if (item.category === DEPOT && store.income.some((other) => other.category === DEPOT && other.id !== item.id)) {
      return `There is an ${DEPOT} already: edit that one`;
    }
  }
  return null;
}

const isPercentBelow = (value, max) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value < max;

// What is wrong with an income's depot inputs (DEPOT_KEYS), or null. Only
// an Altersvorsorgedepot has them, and it always has: it pays out every
// month from an age on, for good (until the life expectancy). Whether its
// account is there is depotAccountError's. Income a what-if makes up may
// have no depot key at all.
function depotError(item) {
  const d = item.depot ?? null;
  if (d === null) return item.category === DEPOT ? `An ${DEPOT} is worked out from what you pay in and the rest` : null;
  if (!isObject(d) || !DEPOT_KEYS.every((key) => key in d) || Object.keys(d).length !== DEPOT_KEYS.length) return "Depot inputs must be null or the account and the rest";
  if (item.category !== DEPOT) return `Only income in ${DEPOT} is worked out from a depot`;
  if (d.account !== null && !(isText(d.account) && d.account !== "")) return "The depot's account must be an account's id, or null";
  if (!isCents(d.contribution, { min: 0 }) || d.contribution > DEPOT_RULES.contribution) return `What you pay in must be from 0 to ${DEPOT_RULES.contribution / 100} a month`;
  if (!Array.isArray(d.children) || d.children.length > 20 || !d.children.every((year) => isWholeIn(year, BIRTH_YEARS))) return "Kindergeld must end in a year, one for each child";
  if (!isPercentBelow(d.costs, 10)) return "Costs must be a percentage from 0 to below 10";
  if (!isPercentBelow(d.tax, 100)) return "Income tax must be a percentage below 100";
  if (item.everyMonths !== 1 || item.until !== null || !isObject(item.from) || !("age" in item.from)) return `An ${DEPOT} pays out every month from an age on, for good`;
  const { min, max } = DEPOT_RULES.payoutAges;
  if (item.from.age < min || item.from.age > max) return `An ${DEPOT} starts paying out at an age from ${min} to ${max}`;
  return null;
}

// What is wrong with the account an Altersvorsorgedepot is held in, or
// null: it is one of `accounts`, holding pension assets.
function depotAccountError(item, accounts) {
  const id = item.depot?.account ?? null;
  if (id === null) return null;
  const account = accounts.find((a) => a.id === id);
  if (!account) return "The depot's account no longer exists";
  if (account.kind !== "pension") return `The depot's account, ${account.name}, must hold pension assets`;
  return null;
}

const isPoints = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1000;

// What is wrong with an income's pension inputs (PENSION_KEYS), or null.
// Only a state pension has them, paid every month from an age on, for good.
// One without them (from before version 19) has the amount as entered. There
// is one state pension at most.
function pensionError(item) {
  const p = item.pension;
  if (p === null) return null;
  if (!isObject(p) || !PENSION_KEYS.every((key) => key in p) || Object.keys(p).length !== PENSION_KEYS.length) return "Pension inputs must be null or the Rentenpunkte and the rest";
  if (item.category !== STATE_PENSION) return `Only income in ${STATE_PENSION} is worked out from Rentenpunkte`;
  if (!isPoints(p.points) || !isPoints(p.morePoints)) return "Rentenpunkte must be a number from 0";
  if (p.points + p.morePoints <= 0) return "Rentenpunkte must come to more than 0";
  if (!isCents(p.pointValue, { min: 1 })) return "The value of a point must be more than 0";
  if (!isWholeIn(p.regularAge, RETIREMENT_AGES)) return `The regular age must be whole years from ${RETIREMENT_AGES.min} to ${RETIREMENT_AGES.max}`;
  if (typeof p.deductions !== "number" || !(p.deductions >= 0 && p.deductions < 100)) return "Health and care insurance must be a percentage below 100";
  if (item.everyMonths !== 1 || item.until !== null || !isObject(item.from) || !("age" in item.from)) return "A state pension is paid every month from an age on, for good";
  if (item.from.age < p.regularAge - 4) return `A state pension starts at ${p.regularAge - 4} at the earliest`;
  return null;
}

// Insert at the target position within the category. Its rows can be
// interleaved with other categories in the saved list.
export function movePurchase(store, from, to) {
  const { purchases } = store;
  const item = purchases[from];
  if (!item || from === to || item.category !== purchases[to]?.category) return store;
  const sameCategory = (other) => other.category === item.category;
  const group = purchases.filter(sameCategory);
  const target = group.indexOf(purchases[to]);
  group.splice(group.indexOf(item), 1);
  group.splice(target, 0, item);
  let i = 0;
  return { ...store, purchases: purchases.map((other) => sameCategory(other) ? group[i++] : other) };
}

// Toggle the stored item by id. A budget row may show a scheduled amount
// or a calculated payout in place of the original amount.
export function toggleItemActive(store, kind, id) {
  const items = store[kind].map((item) => item.id === id ? { ...item, active: !item.active } : item);
  return { ...store, [kind]: items };
}

export function deleteItem(store, kind, id) {
  const next = structuredClone(store);
  next[kind] = next[kind].filter((item) => item.id !== id);
  // An expense or income the flat ends is no longer there to end.
  if (kind === "expenses" && next.flat) next.flat.stops = next.flat.stops.filter((stop) => stop !== id);
  if (kind === "income" && next.flat) next.flat.incomeStops = next.flat.incomeStops.filter((stop) => stop !== id);
  return next;
}

export function findAccount(store, name) {
  const key = name.trim().toLowerCase();
  return store.accounts.find((a) => a.name.toLowerCase() === key) ?? null;
}

// Returns { ok: true, store } or { ok: false, error }.
// Adds an account (id null), of `kind` (invested when left out), or renames
// one; with a kind, changes its kind too.
export function saveAccount(store, id, name, kind) {
  const clean = name.trim();
  if (clean === "") return { ok: false, error: "Enter a name" };
  if (kind !== undefined && !ACCOUNT_KINDS.includes(kind)) return { ok: false, error: "Choose what the account holds" };
  const other = findAccount(store, clean);
  if (other && other.id !== id) return { ok: false, error: `"${clean}" already exists` };
  if (kind !== undefined && kind !== "pension" && id !== null && store.income.some((item) => item.depot?.account === id)) {
    return { ok: false, error: `${clean} holds the ${DEPOT} under Income: it stays pension assets` };
  }
  const next = structuredClone(store);
  const account = next.accounts.find((a) => a.id === id);
  if (account) {
    account.name = clean;
    if (kind !== undefined) account.kind = kind;
  } else {
    next.accounts.push({ id: id ?? newId(), name: clean, kind: kind ?? "invested" });
  }
  return { ok: true, store: next };
}

// An Altersvorsorgedepot it held has no account after it: it starts from 0.
export function deleteAccount(store, id) {
  const next = structuredClone(store);
  next.accounts = next.accounts.filter((a) => a.id !== id);
  next.records = next.records.filter((r) => r.account !== id);
  for (const item of next.income) if (item.depot?.account === id) item.depot.account = null;
  return next;
}

// entries: [{ account, value, payIn, oneOff }] where value null removes
// that account's record for the month; oneOff is 0 when left out.
export function saveMonth(store, month, entries) {
  const next = structuredClone(store);
  const changed = new Set(entries.map((e) => e.account));
  const records = next.records.filter((r) => !(r.month === month && changed.has(r.account)));
  for (const entry of entries) {
    if (entry.value === null) continue;
    records.push({ month, account: entry.account, value: entry.value, payIn: entry.payIn, oneOff: entry.oneOff ?? 0 });
  }
  next.records = sortRecords(next, records);
  return next;
}

// Adds a planned pay-in change (id null) or changes one: { id, from: { month }
// or { age }, amount: cents, or null for the average }. Returns { ok, store }
// or { ok: false, error }.
export function savePayInChange(store, change) {
  if (!isChangeStart(change.from)) return { ok: false, error: "Choose a month or an age it starts at" };
  if (change.amount !== null && !isCents(change.amount, { min: 0 })) return { ok: false, error: "Enter an amount of 0 or more" };
  const id = change.id ?? newId();
  const same = JSON.stringify(change.from);
  if (store.payInChanges.some((other) => other.id !== id && JSON.stringify(other.from) === same)) {
    return { ok: false, error: "Another change starts then: edit that one" };
  }
  const next = structuredClone(store);
  const saved = { id, from: { ...change.from }, amount: change.amount };
  const at = next.payInChanges.findIndex((c) => c.id === id);
  if (at === -1) next.payInChanges.push(saved);
  else next.payInChanges[at] = saved;
  return { ok: true, store: next };
}

export function deletePayInChange(store, id) {
  const next = structuredClone(store);
  next.payInChanges = next.payInChanges.filter((c) => c.id !== id);
  return next;
}

// Adds a planned one-off (id null) or changes one. Returns { ok, store } or
// { ok: false, error }.
export function saveEvent(store, event) {
  const name = String(event.name ?? "").trim();
  if (name === "") return { ok: false, error: "Enter a name" };
  if (!isMonth(event.month)) return { ok: false, error: "Choose a month" };
  if (event.day !== undefined && !validDay(event.month, event.day)) return { ok: false, error: "Choose a valid date" };
  if (!isCents(event.amount) || event.amount === 0) return { ok: false, error: "Enter an amount other than 0" };
  const next = structuredClone(store);
  const saved = { id: event.id ?? newId(), name, month: event.month, amount: event.amount };
  if (event.day !== undefined) saved.day = event.day;
  const at = next.events.findIndex((e) => e.id === saved.id);
  if (at === -1) next.events.push(saved);
  else next.events[at] = saved;
  next.events.sort((a, b) => a.month.localeCompare(b.month) || (a.day ?? 32) - (b.day ?? 32) || a.name.localeCompare(b.name));
  return { ok: true, store: next };
}

export function deleteEvent(store, id) {
  const next = structuredClone(store);
  next.events = next.events.filter((e) => e.id !== id);
  return next;
}

// Keeps `flat` as the flat to buy (one at a time). Returns { ok, store } or
// { ok: false, error }.
export function saveFlat(store, flat) {
  const error = flatError(flat, store.expenses, store.income);
  if (error) return { ok: false, error: `The flat ${error}` };
  return { ok: true, store: { ...structuredClone(store), flat: structuredClone(flat) } };
}

export function deleteFlat(store) {
  return { ...structuredClone(store), flat: null };
}

export function deleteMonth(store, month) {
  const next = structuredClone(store);
  next.records = next.records.filter((r) => r.month !== month);
  return next;
}

export function saveSettings(store, settings) {
  const next = structuredClone(store);
  next.settings = { ...next.settings, ...settings };
  return next;
}

// Takes effect in the first month still open. Later edits must leave the
// dates of past pay-ins alone.
export function savePayInSchedule(store, days, now = currentMonth()) {
  if (!validPayInDays(days)) return { ok: false, error: "Choose one or two days from 1 to 31, earlier day first" };
  const from = openFrom(portfolioSeries(store).at(-1)?.month, now);
  const payInSchedules = store.payInSchedules.filter((s) => s.from < from);
  payInSchedules.push({ from, days });
  return { ok: true, store: { ...store, payInSchedules }, from };
}

// Adds a category (oldName null) or renames it on every item that uses it.
// Names are unique, ignoring case.
// Returns { ok: true, store } or { ok: false, error }.
export function saveCategory(store, kind, oldName, name) {
  const clean = String(name ?? "").trim();
  if (isBuiltIn(kind, oldName)) return { ok: false, error: `${oldName} is built in: it can't be renamed` };
  if (clean === "") return { ok: false, error: "Enter a name" };
  const list = store.categories[kind];
  if (oldName !== null && !list.includes(oldName)) return { ok: false, error: `"${oldName}" no longer exists` };
  const other = list.find((c) => c.toLowerCase() === clean.toLowerCase());
  if (other !== undefined && other !== oldName) return { ok: false, error: `"${other}" already exists` };
  const next = structuredClone(store);
  if (oldName === null) {
    next.categories[kind].push(clean);
  } else {
    next.categories[kind] = next.categories[kind].map((c) => (c === oldName ? clean : c));
    for (const item of next[kind]) if (item.category === oldName) item.category = clean;
  }
  next.categories[kind].sort(kind === "purchases" ? comparePurchaseCategories : compareNames);
  return { ok: true, store: next };
}

// Built-in categories can't be renamed or deleted.
export function isBuiltIn(kind, name) {
  if (kind === "purchases") return name === OTHER_PURCHASES;
  return kind === "income" && (name === STATE_PENSION || name === DEPOT || name === FLATSHARE);
}

// Purchases always have a category. Expenses and income can have none.
export function deleteCategory(store, kind, name) {
  if (isBuiltIn(kind, name)) return store;
  const next = structuredClone(store);
  next.categories[kind] = next.categories[kind].filter((c) => c !== name);
  for (const item of next[kind]) if (item.category === name) item.category = kind === "purchases" ? OTHER_PURCHASES : "";
  return next;
}

// ---------------------------------------------------------------- CSV import

const COLUMN_NAMES = {
  date: ["date"],
  account: ["account", "broker"],
  value: ["value"],
  payIn: ["payin", "payins", "deposit", "deposits"],
  oneOff: ["oneoff", "oneoffs"],
  kind: ["kind"],
};

// Splits CSV text into rows of fields. Handles quotes ("a ""b""") and
// picks the delimiter (; tab ,) that the first line uses most.
export function parseCsv(text) {
  const source = String(text).replace(/^﻿/, "");
  const firstLine = source.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const unquoted = firstLine.replace(/"[^"]*"/g, "");
  const counts = [";", "\t", ","].map((d) => [d, unquoted.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  const delimiter = counts[0][1] > 0 ? counts[0][0] : ",";

  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && field === "") {
      quoted = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      row.push(field);
      rows.push({ line: rowLine, fields: row });
      row = [];
      field = "";
      line++;
      rowLine = line;
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push({ line: rowLine, fields: row });
  }
  return { delimiter, rows: rows.filter((r) => r.fields.some((f) => f.trim() !== "")) };
}

// Checks CSV text with the columns date, account, value and (optional)
// pay_in, one_off and kind. A row counts for the month of its date. kind
// is what a new account holds (invested when empty); an account that
// exists keeps its own. Returns { errors, entries, newAccounts, kinds (new
// account name in lower case -> kind), added, replaced }; import only when
// errors is empty.
export function planImport(store, text) {
  const errors = [];
  const { rows, delimiter } = parseCsv(text);
  if (rows.length === 0) return { errors: [{ line: null, message: "The file is empty" }], entries: [], newAccounts: [], added: 0, replaced: 0 };

  const header = rows[0].fields.map((f) => f.trim().toLowerCase().replace(/[^a-z]/g, ""));
  const column = {};
  for (const [key, names] of Object.entries(COLUMN_NAMES)) {
    const at = header.findIndex((h) => names.includes(h));
    if (at !== -1) column[key] = at;
  }
  const missing = ["date", "account", "value"].filter((key) => !(key in column));
  if (missing.length > 0) {
    let message = `The first line must name the columns date, account, value and pay_in (missing: ${missing.join(", ")})`;
    if (missing.includes("date") && header.includes("month")) message += ". The month column is now date, with a whole date such as 2026-10-31";
    return { errors: [{ line: rows[0].line, message }], entries: [], newAccounts: [], added: 0, replaced: 0 };
  }

  const entries = [];
  const seen = new Map();
  for (const { line, fields } of rows.slice(1)) {
    const extra = fields.slice(header.length);
    if (fields.length < header.length || extra.some((f) => f.trim() !== "")) {
      let message = `Expected ${header.length} columns, found ${fields.length}`;
      if (delimiter === ",") message += ". Put amounts with a decimal comma in quotes, or use semicolons between columns";
      errors.push({ line, message });
      continue;
    }
    const date = parseDate(fields[column.date]);
    const month = date?.slice(0, 7);
    const accountName = fields[column.account].trim();
    const value = parseMoney(fields[column.value]);
    const payInText = column.payIn === undefined ? "" : fields[column.payIn].trim();
    const payIn = payInText === "" ? { ok: true, cents: 0 } : parseMoney(payInText);
    const oneOffText = column.oneOff === undefined ? "" : fields[column.oneOff].trim();
    const oneOff = oneOffText === "" ? { ok: true, cents: 0 } : parseMoney(oneOffText);
    const kind = column.kind === undefined ? "" : fields[column.kind].trim().toLowerCase();
    if (!month) errors.push({ line, message: `"${fields[column.date].trim()}" is not a date (use 2026-10-31, 2026.10.31 or 31.10.2026)` });
    if (accountName === "") errors.push({ line, message: "The account is empty" });
    if (!value.ok) errors.push({ line, message: `Value: ${value.error}` });
    else if (value.cents < 0) errors.push({ line, message: "Value: must not be negative" });
    if (!payIn.ok) errors.push({ line, message: `Pay-in: ${payIn.error}` });
    if (!oneOff.ok) errors.push({ line, message: `One-off: ${oneOff.error}` });
    const kindOk = kind === "" || ACCOUNT_KINDS.includes(kind);
    if (!kindOk) errors.push({ line, message: `Kind: "${kind}" is not ${ACCOUNT_KINDS.join(", ")}` });
    if (!month || accountName === "" || !value.ok || value.cents < 0 || !payIn.ok || !oneOff.ok || !kindOk) continue;

    const key = `${month} ${accountName.toLowerCase()}`;
    if (seen.has(key)) {
      errors.push({ line, message: `${accountName} in ${month} is already on line ${seen.get(key)}` });
      continue;
    }
    seen.set(key, line);
    entries.push({ line, month, accountName, value: value.cents, payIn: payIn.cents, oneOff: oneOff.cents, kind });
  }

  const newAccounts = [];
  const kinds = {};
  let replaced = 0;
  for (const entry of entries) {
    const account = findAccount(store, entry.accountName);
    const key = entry.accountName.toLowerCase();
    if (!account) {
      if (!newAccounts.some((n) => n.toLowerCase() === key)) newAccounts.push(entry.accountName);
      if (entry.kind !== "") {
        if (kinds[key] !== undefined && kinds[key] !== entry.kind) errors.push({ line: entry.line, message: `${entry.accountName} is ${kinds[key]} on an earlier line` });
        kinds[key] ??= entry.kind;
      }
    } else if (store.records.some((r) => r.month === entry.month && r.account === account.id)) {
      replaced++;
    }
  }
  return { errors, entries, newAccounts, kinds, added: entries.length - replaced, replaced };
}

export function applyImport(store, plan) {
  if (plan.errors.length > 0) throw new Error("Cannot import a file with errors");
  let next = store;
  for (const name of plan.newAccounts) next = saveAccount(next, null, name, plan.kinds?.[name.toLowerCase()] ?? "invested").store;
  const byMonth = new Map();
  for (const entry of plan.entries) {
    const account = findAccount(next, entry.accountName);
    if (!byMonth.has(entry.month)) byMonth.set(entry.month, []);
    byMonth.get(entry.month).push({ account: account.id, value: entry.value, payIn: entry.payIn, oneOff: entry.oneOff });
  }
  for (const [month, entries] of byMonth) next = saveMonth(next, month, entries);
  return next;
}

// ---------------------------------------------------------------- CSV export

// Every monthly value as CSV in the format planImport reads, so an export
// can be imported again. The date is the last day of the month. Amounts have two decimals and no thousands
// separators. With decimal "," the columns are separated by semicolons, as
// spreadsheets with a decimal comma expect.
export function exportCsv(store, { decimal = "." } = {}) {
  const delimiter = decimal === "," ? ";" : ",";
  const names = new Map(store.accounts.map((a) => [a.id, a.name]));
  const amount = (cents) => {
    const abs = Math.abs(cents);
    return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}${decimal}${String(abs % 100).padStart(2, "0")}`;
  };
  const field = (text) => (/[";,\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  const kinds = new Map(store.accounts.map((a) => [a.id, a.kind]));
  const lines = [["date", "account", "value", "pay_in", "one_off", "kind"].join(delimiter)];
  for (const r of sortRecords(store, [...store.records])) {
    lines.push([`${r.month}-${daysInMonth(r.month)}`, field(names.get(r.account)), amount(r.value), amount(r.payIn), amount(r.oneOff), kinds.get(r.account)].join(delimiter));
  }
  return lines.join("\n") + "\n";
}
