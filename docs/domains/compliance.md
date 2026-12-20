# Targets and Tracking

`compliance.service.ts` turns logged time into the numbers people act on — the home page, the timesheet's targets strip, the Tracking report and the reminders all read it.

- **The target comes from the month's hour fund** (`monthlyHourFund`), prorated by working days: weekdays minus public holidays, so a day is 8h. Expected (`hour-fund.service.ts`) is the fund minus absence days × 8. There is no per-member weekly target (migration `0051` dropped it); working hours (`memberWorkingHoursDay`) only shape fill blocks, time-off spans and when a reminder reaches someone.
- **Total = work + time off**, compared against the target *so far*. Working days elapsed are counted strictly **before** today (the whole month once it is over), and the verdict reads `totalSoFarSeconds` through today, so the day in progress never counts against anyone.
- **Person type decides who has a target** (`memberType`, effective-dated through `memberTypeHistory`): hourly students and contractors have none without an override; overhead employees and archived people are never listed.
- **No hour fund means no verdict**, not "on track": the nudge sends nothing, and the digest and preview say no fund is set (`reminder-recipients.ts`).
- **The goal a person reads includes today** (issue #105). `PeriodTarget.targetThroughTodaySeconds` is the target so far plus today's own working day, so Monday reads 8h, not 0. The verdict, `status` and `targetSoFarSeconds` still count only days before today, as Tracking and the reminders do. The gap's color follows the verdict, so hours still due from today never show red beside an "On track" pill.
- `complianceService.myTargets` returns week and month `PeriodTarget`s for `components/targets.tsx`. The service takes an optional `{ now }` so a test can pin the date — every figure is a fraction of the period elapsed.
- **A short day is marked only while its week is behind** (`lib/day-marks.ts`, issue #58). The timesheet's week strip and the home page's week chart both read `weekDayMarks`: a working day is `done`, `short`, or `covered` — under a day's worth, but the rest of the week (weekends included) has made up for it, and a covered day shows no label. A past day is held to the week tile's own yardstick, so it is never red beside a tile that says on track; today also counts its own day's worth, or it would go quiet every morning for anyone exactly on target.
- **The Time tiles carry graphs** (`components/target-graphs.tsx`, `lib/target-graph.ts`). `complianceService.myTargetsWithDays` adds `dayRows` to `myTargets`: the logged hours (work plus time off, from the ledger) and the month's cumulative due for each day. It reads the tracking report one time for both. The web server function `getMyTargets` returns it; `api/v1` still returns `myTargets`.
- **A week bar is red only for a past day that the week strip marks `short`** (`weekDayMarks`). Today is never red in the graph, and a future day is a stub. A target of 0 h draws no graph.

# Project type is a preset

`project.type` only fills starting values (`PROJECT_TYPE_PRESETS` in `lib/project-presets.ts`: budget cadence and allocation by share). Create and the Harvest import read the table for the fields that the input omits. The web and mobile forms apply it to the fields that the person did not touch. No code branches on `project.type` elsewhere. `budgetAmount` and `hourlyPrice` are valid on every type (a PM or admin sees them). `deliveryDate` is used only by a total budget, so the forms hide it for another cadence and keep a stored value.

# Allocation by share

A project can use allocation by share (`project.budgetByPerson`): each person has a share of their month, and the monthly budget is the sum of the agreed hours. It is not a budget for each person, and it is separate from the price of a person. This is a project setting. The project type is only a preset: a new product team starts with it on, and nobody reads the type later.

- **A share** is a row in `project_share`: a person, a month (`yyyy-MM-01`), a percent from 0 to 100, and a `flexible` flag. The row with the greatest month up to the asked month applies. A fixed share carries forward to later months. A flexible share does not: a flexible person needs a row for each month, and a month with no row has no share (`sharePct` is null, shown as "Share not set").
- **Agreed hours** = the share x Expected of the person for the month. Expected is `expectedSecondsByUser` (`compliance.service.ts`): the month figure of the person (the hour fund, or an override) minus the absence logged in the month. A 168 h month with 2 sick days gives Expected 152 h, and 50% gives 76 h agreed. With no hour fund, agreed hours are null.
- **Tracked hours** come from `services/ledger.ts` (scope `project`, this project, the month).
- `projectSharesService.set` and `clear` need a PM of the project or an admin, and the person must be assigned. Both are audited (`project.share_set`, `project.share_cleared`).
- `projectSharesService.lines` gives every line to a PM or an admin. Any other person who may track on the project gets their own line only. A line holds no money.
- **The project budget is the sum of the agreed hours** of the month (`agreedSecondsByProject`), and the cadence is monthly. `projectsService.create` and `update` store `monthly` and null hours when the setting is on. `project-budgets.service.ts` and the alerts job read the sum, so a typed figure never competes with it. A sum of 0 means no budget meter.
- The REST route is `GET /api/v1/orgs/{orgSlug}/projects/{id}/budget/people?month=yyyy-MM`.
