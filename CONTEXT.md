# Finance: domain language

The words the app, the code and reviews use for the same things. Amounts are
in cents, a month, unless a term says otherwise.

## Money in and out

**Expense** and **Income**: a regular payment, an amount every 1 to 120
months. Its _monthly amount_ is the amount ÷ those months (`monthlyAmount`).
_Avoid_: cost, bill, salary for income in general.

**Starts** and **Ends**: when an expense or income counts. A start is now, at
retirement, at an age or in a month. An end is never, at retirement, at an
age or after a month. Ages and retirement mean January of their year.
Income can also end on a date (`until: { date }`, from version 29), its last
day: its last month counts by the day (`incomeAt()`). Plans show no step of
their own for that month.

**Scheduled income change** (`income[].changes`) sets a new net amount per
payment from a month or an age. `incomeAt()` uses the latest change that
has started, or the initial amount until then. The payment interval stays
the same. Zero pauses income. Changes apply only while the income counts
and leave the pay-in plan alone. Files before version 26 have no changes.
The two calculated income categories below cannot have scheduled changes.

**Flatshare** (`FLATSHARE`): a built-in income category for net room rent.
Its entries are regular income with the usual start, end and scheduled
changes. Version 28 adds the category, keeping any existing one of that
name regardless of case.

**State pension** (`STATE_PENSION`): a built-in income category, which
can't be renamed or deleted, and its income. The amount is worked out from
Rentenpunkte (`statePension()`), paid every month from the age it starts,
for good; the inputs it comes from (`pension`) are kept on the item. One
from before version 19 has none, only its amount. One per file. _Avoid_:
calling other pensions, such as a company pension, by it: they are
ordinary income.

**Altersvorsorgedepot** (`DEPOT`): a built-in income category, and
its income: the German pension depot of 2027, which the state adds
**Zulagen** to (`depotAllowance()`, `DEPOT_RULES`). Its inputs (`depot`)
are the pension account that holds it (or none yet), what is paid in a
month (150 € at most, what gets a Zulage), the years Kindergeld ends, its
costs and the income tax on its payout; it pays out from an age of 65 to
70, for good. Its amount is never what is entered: `depotIncome()` works
it out for each plan's retirement and growth, from the account's latest
value, what is paid in until that plan stops working and the Zulagen a
year after, paid out evenly in today's money until the life expectancy
(85 at the least), less the tax. `incomeIn()` gives the income with it, as
`budget()` and `needIn()` count it. One per file.

A **purchase** is a replacement plan. Multiply the unit price (`amount`) by
`quantity` and divide by the months between replacements. Quantity defaults
to 1, including purchases saved before file version 23. Purchase categories
are independent of regular expense categories and do not affect calculations.
Like Expenses, Purchases lists categories by monthly total, highest first.
Within each category, purchases follow their saved order.
**Other** is the default for new purchases and those saved
before version 24. Deleting a category moves its purchases to **Other**.
From each plan's retirement month, `retirementMonths`
can keep the interval (null), change it or stop replacement (0).

The **trip allowance** is an annual estimate divided by twelve. At
retirement, `retirementAnnual` replaces it when set, including zero.
Individual **trips** are optional records with a total or itemized
costs. They never affect the budget or projections.

**Essential** is a flag independent of category. **Minimum living costs**
cover only current essential regular expenses. This short-term estimate
assumes purchases can wait. **Basic living costs** add the monthly
replacement cost of essential purchases. **Estimated living
costs** add the rest of the regular expenses and purchases, plus the trip
allowance. **If retired today** uses retirement terms before income. All
four estimates are monthly, before buffer.

An **inactive** expense or income stays in the list but counts nowhere.
Switching it back on restores its schedule. Income in files before
version 27 starts active.

The **buffer** applies only to the regular expenses included in a calculation.
Purchases and the trip allowance already have their own estimates.

**Life expectancy** (`lifeExpectancy`, 100 by default; 120 for files from
before version 20): the age the money should last to. The forecast ends
with its year.

**Retirement month**: January of the year of the retirement age
(`retirementIndex`). Without a year of birth, retirement and ages are never
reached. Retire at FI moves it to the month after FI.

**Budget** (`budget()`): what counts in one month, for a given retirement
month.
- Each expense and income is _now_ (it counts), _later_ (it starts after),
  _ended_ or _inactive_.
- The budget also gives the monthly totals, with the buffer and the
  essential part, and the need.
- `needIn` is its fast form for the projections' loops.

**Need**: what the portfolio pays a month once retired: the expenses with
the buffer, less the income that counts then, never below 0.

## Portfolio

**Portfolio**: the latest values of the invested accounts. Cash, emergency
fund, property, pension and debt accounts count only for **net worth**.

**Cash**: money that may be spent, such as savings for a flat. _Avoid_:
calling it the emergency fund.

**Pay-in**: what is paid into the invested accounts in a month. The
**average pay-in** covers the last 12 months, or fewer with a shorter
history. A negative average is a _withdrawal_.

**Pay-in schedule** (`payInSchedules`) records one or two days per month
from an effective month. A missing day becomes the last calendar day,
then payments roll forward to the next TARGET business day. The forecast
splits the planned amount equally. Returns split the amount received over
that month's arrival dates. Without dates the forecast uses month end
and returns use mid-month.

**Future pay-in** (`futurePayIn`): what is paid in a month from now on
(_Now_ in Settings). It is the average pay-in, or an amount of your own.

**Pay-in change** (`payInChanges`): what is paid in a month from a month or
an age on, until the next change: an amount, or the average pay-in. A
change that has started is what is paid in now. The **pay-in plan**
(`payInPlan()`) is the future pay-in and the changes, month by month, for
the investment rate and every projection.

**Rising pay-ins** (`payInsRiseWithInflation`, off by default): pay-ins are
in today's money and rise with inflation in the projections, like expenses.
Off, they stay the same amount of money for good.

**Coast pay-in** (`coastPayIn`, 0 by default): what the Coast plan (Stop
investing) still pays in a month once Coast FI is reached. It stays the
same amount of money, also with rising pay-ins.

**One-off**: money paid in or out once, such as an inheritance or a house
deposit. It is either recorded with a month's values or planned for a
specific date. Earlier plans with only a month keep their month-end timing.
One-offs count as paid in, but never for the average pay-in.

The **emergency fund** counts months of basic living costs plus the
buffer on regular essentials, paid from emergency-fund accounts.
Cash accounts are not part of it. Files from before version 16 had no
emergency-fund accounts: their cash accounts became them.

## Buying a flat

**Flat** (`store.flat`, `flatWhatIf()`): a what-if on the What if page.
It compares the plan (_renting_) with the plan and the flat (_buying_), and
the plan never counts it. One at a time.

**Own money**: what is paid for the flat without the loan, costs included.
It comes from the cash accounts first, then out of the portfolio as a
one-off, never from the emergency fund.

**Loan** (`loanSchedule()`): the price and the costs, less the own money.
Its interest is fixed for the **fixed years** (the Zinsbindung), then the
interest after them applies. The **repayment** is a percentage a year at
first (the payment worked out again when the fixed years end) or an
amount a month to the end. The payment never rises with inflation.

**Subletting**: rent taken in for the flat, after tax, from the month it is
bought, for good.

**Stops** (`stops`, `incomeStops`): the expenses and the income that end
when the flat is bought, such as the rent and what a flatshare's room
brings in. Renting keeps them; buying takes them out from that month on.

The housing cost changes what is paid in, month by month in the money of
then: less while the loan runs, more once it is paid off.

## FI

**Withdrawal rate**: the share of the portfolio taken out a year. Its
**multiple** is 100 ÷ the rate, so 4 % gives 25 × the yearly need.

**FI number**: what the portfolio needs to retire in a given month
(`fiNumberIn`). It is the need from the last change on × 12 × the multiple,
plus the **bridge**. The bridge is the need above that until the last
change, such as the years before a pension starts.

**FI**: the portfolio reaches the FI number. It counts at the end of the
first month in which the portfolio reaches the FI number of retiring the
month after, and only before retirement. **Time to FI** is the months until
then.

**Lean FI** covers essential regular expenses with their buffer and essential purchases.

**Barebones FI** covers only the minimum living costs: essential regular
expenses, without the buffer, purchases or trips. It is a floor, not a
budget that lasts. It is hidden when it needs as much as Lean FI.

**Flatshare FI** is Lean FI with the Flatshare income that ends at retirement
going on for good. Other ends still apply. The costs of sharing are already
in the expenses, so nothing is added. It is hidden once retired, or when it
needs as much as Lean FI.

**Coast FI**: from then on, the portfolio reaches the FI number by the
retirement month without any more pay-ins (or, in the Forecast, with only
the coast pay-in), after the planned one-offs that take money out. The
**Coast FI number** is what the portfolio needs for that today. Pay-ins to
come, planned or one-off, never lower it: they only make the portfolio
reach it sooner.

**Milestones**: Coast FI, Barebones FI, Flatshare FI, Lean FI and FI on the
dashboard, in the order the portfolio reaches them. Coast FI here never counts the coast pay-in.

**FI outlook** (`fiOutlook()`): where the portfolio goes from the latest
month on. Every FI date the app shows comes from it: the milestones, the
Path to FI chart and the Forecast's plans. It invests the pay-in plan
(0 when it is a withdrawal), adds the planned one-offs, and runs
`projection()`: `forecast()`, with each part worked out only when a page
asks for it.

## Projections

**Expected return**: a yearly percentage, before inflation. The _low_ and
_high_ projections use 2 points less and more (`RETURN_SPREAD`).

**Money of each month**: amounts as they will be then, with expenses and the
FI number rising with inflation, and pay-ins staying the same unless they
rise. **Today's money**: the same amounts with inflation taken out again.

Today's money is the default; the choice is kept in the browser.

**Plans** (the Forecast page, `fiOutlook().plans()`), each the answer to
“When can you stop?” on a card of its own:
- _Coast_ (“Stop investing · now”) pays in until Coast FI, then only the
  coast pay-in until retirement.
- _Retire at FI_ (“Stop working · 53”) pays in until FI and lives off the
  portfolio from the month after.
- _Safe_ (“Even at 6 % · 56”), only when Retire at FI runs out at the low
  growth: stops working in January of the first age before retirement from
  which the money lasts even then; none when no age does.
- _Work to 67_ (“At the latest · 67”, the retirement age) pays in until
  retirement.

The low and high growth run each plan with the dates of the expected
return, so they show what happens to the same plan; an Altersvorsorgedepot
grows by each run's growth too. A plan **lasts** when money is left at the
end of the life expectancy, where the forecast ends. Its bar and chart are
drawn only to the end of age 85 (`CHART_AGE`, `shownUntil()`) or of the
life expectancy when that comes first, or to the life expectancy when the
forecast starts at 85 or later.

**Lasts even at** (`lastsWith`): what the portfolio would need at a plan's
_turn_, the end of its last month paid in in full (now when there is none),
for the plan to last with the low growth from then on. Under the name of a
picked plan that runs out: “Lasts even at 6 % with 781.000 € at 53
(+242.000 €)”, the bracket being how much more that is than the plan has
then at the low growth. `forecast()`'s _needs_ give it for every month.

**Pay-in scenarios** (`fiOutlook().payIns()`, “Pay in more or less” on
What if): when you could stop working, as _Retire at FI_ counts it,
paying in the same amount every month from now on: 0 to 3,000 in steps of
250 (`PAY_IN_STEPS`) and the average pay-in, a row of its own unless it is
one of them. The _plan_ row is the pay-in plan, and every other row says
how much sooner or later it is than that. When the plan pays in the same
every month (the average, or an amount of your own), it is the row of
that amount; when it changes, a row of its own.

**What if** (the page): each **what-if** changes one thing, works out the
plan with it, and compares when you could stop working with the plan as
it is. None of them changes the plan. `stopsIn()` gives both dates the
comparisons use: when Stop working stops, and from when the money lasts
even at the low growth.
- _Stop working at an age_ (`fiOutlook().stopAfter()`): stops working in
  January of the age picked, whatever the portfolio has then, drawn as
  the Forecast draws its plans, to the end of age 85 (`CHART_AGE`).
  Whether its money lasts is still worked out to the life expectancy.
- _Spend more or less_ (`spendingWhatIf()`) scales regular expenses, purchase
  prices and both annual trip allowances (`SPENDING_STEPS`), for good, with the income the same: what is
  spent less is paid in while working, what is spent more comes out of
  the pay-in, never below 0.
- _Living alone_ (`livingAloneWhatIf()`): stop sharing at the first
  projected pay-in or 12 or 36 months later. As everywhere on What if, that
  is `fiOutlook().from`: the later of this month and the month after the
  opening balance. For each month with Flatshare income, lose that income and
  save the lower bills once. While working, adjust the pay-in, reporting
  any shortfall. In retirement, adjust need including the buffer on the
  bills saved. Keep sharing follows the plan, with an option to continue
  income ending at retirement. Compare portfolios in today's money just
  before Keep sharing stops working, at the same date for all four rows.
- _A one-off you haven't planned_ (`oneOffWhatIf()`): a one-off that is
  not saved.
- _Growth and inflation_ (`growthWhatIf()`): the expected return 2 points
  less to 2 more and inflation 1 point less to 1 more, each with its own
  dates (`stopsWorking()`), unlike the low and high growth of the plans.
- _Pay in more or less_ and the _Flat_, above.

**Phases**: _Investing_, _Coasting_ and _Retired_. A pension or other
income that starts, or an expense that ends, is a _step_ inside Retired,
never a phase: what the portfolio pays a month changes there, and the
**share** is the part of the spending it pays, the rest coming from income.
A planned pay-in change splits Investing the same way, into a part for each
amount paid in.
