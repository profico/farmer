# Command bar

The Ctrl/Cmd K dialog. Read this before you change `components/command-bar.tsx`, `components/command-entries.tsx`, `components/command-extra-entries.tsx` or `lib/command-bar.ts`.

## What it indexes

- **Pages:** the nav items, every settings row the reader may see, and the four report tabs.
- **Projects:** each project with its client and code. A project has pages: Overview, Team and Settings.
- **Tasks, clients, people, assistant chats.**
- **Actions:** the theme switch, log out, the Display switches, the timer (start, pause or resume, stop), switching organization, and shortcuts that open the page where a thing is done.

The lists load when the dialog opens. The body mounts only while the dialog is open, so no query runs before then.

## The role rule

**Every row must pass the same guard as the page it opens.** The bar is not a second access check. The services still check each action. A row that the page would refuse is a dead end and a leak of a name.

- A project row and Overview need `projectPageAccess(...).canView`. Team needs `canManageTeam`. Settings needs `canManageSettings`.
- A client row needs a project that the reader may view, or admin.
- A person row needs admin, the reader's own id, or a person on the reader's Team Lead list (`peopleLed` in `getMyAccess`). The row opens the Time report filtered to that person, and that report uses the same rule: the reader and the people the reader leads.
- A create shortcut needs `canCreateProjects`.
- The organization rows are left out in single-organization mode.

A new row type needs its guard in `command-entries.tsx` and a line here.

## Ranking

`lib/command-bar.ts` is pure and has tests. A query must match, then a row scores: exact, prefix, word start, substring. An archived project goes last. Each group shows 8 rows and a "N more" row that expands it. With an empty query the bar shows the pages and 4 projects.

A project page shows only when the query names the project and adds a word ("acme team"), or after Tab on the project row. Shift+Tab or Backspace on an empty field goes back.

## Rules

- A shortcut that only opens a page says so in its label ("Go to Clients to add a client"). No page opens its create dialog from the URL.
- "Stop the timer" shows only where the sidebar timer card is mounted, because the Stop dialog lives there (`lib/timer-events.ts`). On a phone the card is not mounted, so the row is not shown.
- The Display switches are one list in `command-extra-entries.tsx`. Remove a line when its switch leaves Preferences.
- The assistant row hands the query to the Ask dialog (`useAsk`). Ctrl/Cmd K closes the Ask dialog and opens the bar with the Ask draft as the query. It does nothing while any other modal dialog is open. A popover is not a modal, so it gives way.
