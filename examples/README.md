# Example plans

Fake, public-safe plans for trying out the app. Each file is a schema version 2 plan: load it with **Import JSON backup** in the sidebar and click **Calculate projection**. The accounts and the projection settings are both in the file.

`plan` is the `POST /projections` request (cents and basis points). `ui` holds form text and settings the request doesn't include. [financials-mcp](https://github.com/zachfire9/financials-mcp) accepts the same file: it reads `plan` and ignores the rest. See the [plan file format](../README.md#plan-files).

| File | What it shows | Saving years | Drawdown years | Annual withdrawal | Inflation |
|---|---|---|---|---|---|
| `sample-plan.json` | The schema version 2 format in one file: two people, itemized expenses, a mortgage, and `ui` values the request omits (saving years `12` hidden by the household plan, and the `40,000` withdrawal replaced by the expense list). | see below | 25 | itemized | 3 |
| `on-track-retirement.json` | A fully funded plan: four accounts, a 401(k) whose contribution rises with inflation, and money left at the end ("Your money lasts all 30 years, with $1.59M left."). | 20 | 30 | 70,000 | 3 |
| `runs-short.json` | A plan that runs out: balances peak in year 18, the money runs short from year 40, and the shortfall shows in both charts. | 18 | 32 | 85,000 | 3 |
| `market-downturn-in-drawdown.json` | Losses during drawdown: a stock fund with a −12% drawdown return shrinks while a bond fund keeps growing. Negative growth appears below the line in the money in/out chart, and withdrawals run short from year 6. | 0 | 8 | 130,000 | 0 |
| `early-career-saver.json` | Saving only, no drawdown: small balances grow to about $1.74M after 30 years. The money in/out chart shows growth overtaking contributions. | 30 | 0 | 0 | 0 |
| `two-retirement-dates.json` | Two people retiring five years apart, with their own 401(k)s and IRAs plus joint accounts. Person 2 stops contributing after year 13 while Person 1 keeps contributing until year 18; meanwhile the household withdraws a smaller amount from the pooled money. The joint brokerage is set to be withdrawn first and the savings account last, and Person 1’s accounts can’t be touched until Person 1 retires, so the in-between years draw only on the brokerage. See the settings below. ("Your money lasts all 30 years after you’ve both retired, with $734K left.") | see below | 30 | 90,000 | 3 |
| `many-accounts.json` | Nine accounts: the first eight get distinct chart colors and the ninth falls back to gray. Use **By account** in the balance chart to compare them. | 15 | 25 | 60,000 | 3 |
| `missing-and-duplicate-ids.json` | Import repair: one account has no ID and one repeats another's ID. Both get fresh IDs on import, so editing one never changes another. | 10 | 0 | 0 | 3 |
| `invalid/invalid-items.json` | Import validation: a bad currency code, a blank name, a negative amount and a contribution stored as text. The import is rejected with messages naming each item and field, and your current accounts stay as they were. | – | – | – | – |

`sample-plan.json` imports with **Two of us** already on: **Alex**, 18 years until retiring; **Sam**, 13 years; under **While one of you still works**, a withdrawal of 30,000; under **Once you’ve both retired**, 25 years of itemized expenses (housing 24,000, healthcare 8,000 at 5% inflation through retirement year 4, travel 6,000 through year 10, and other 12,000) plus a mortgage of 180,000 at 6.5% with a monthly payment of 1,400. The single saving-years field, hidden while the household plan is on, is 12.

`two-retirement-dates.json` imports with **Two of us** already on: **Person 1**, 18 years until retiring; **Person 2**, 13 years; under **While one of you still works**, a withdrawal of 30,000; under **Once you’ve both retired**, 30 years at 90,000. The accounts are already tagged with their owners.

All files except `invalid/` also import into the API-backed (persistent) mode. Accounts are saved through the API; the projection settings are restored in the form.

Keep real financial data out of this folder.
