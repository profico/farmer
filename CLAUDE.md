# CLAUDE.md

This file gives guidance to any coding agent that works in this repository. At each level, `AGENTS.md` is a symlink to `CLAUDE.md`, so Claude Code and the other agents read the same text.

This file is the always-loaded half. The rest is split so a task pays only for
what it touches — see **Where the rest lives** below.

## Commands

Bun workspaces (`apps/*`, `packages/*`) orchestrated by Turborepo. Run from repo root unless noted.

```bash
bun install                 # installs all workspaces
bun run setup               # .env from .env.example (new BETTER_AUTH_SECRET), the workspace .env
                            # links, migrations, built-in tasks, demo data once an org exists.
                            # Run after `docker compose up -d`; safe to run again (scripts/setup.ts)
bun run dev                 # turbo: starts apps/web (vite dev --port 3000, falls back to 3001+ if occupied — check the log's "Local:" line, don't assume 3000)
bun run build               # turbo: builds all workspaces
bun run test                # turbo: runs the bun test suites of packages/core, apps/cli and apps/web
bun run check               # oxfmt --check + oxlint — what CI runs
bun run typecheck           # turbo: tsc --noEmit in every workspace — also what CI runs
bun run complexity          # cccc: no function over 40 cognitive or 40 cyclomatic (cccc.toml) — also what CI runs
bun run lint                # oxlint only
bun run format              # oxfmt --write

# Database (packages/core, run through root turbo)
bun run db:generate         # drizzle-kit generate → packages/core/drizzle/*.sql
                            # then deletes all but the newest snapshot in drizzle/meta.
                            # Never run bare `drizzle-kit generate`, never `drizzle-kit drop` (it deletes
                            # the snapshot): after an undo, restore the previous snapshot from git.
                            # Before the drizzle-kit v1 upgrade (0.31's `up` needs no restore), restore the snapshots first,
                            # then run `drizzle-kit up`. This works from any folder:
                            # `git checkout 0b6f8713 -- ':(top,glob)packages/core/drizzle/meta/*_snapshot.json'`
                            # (it needs every snapshot; 0000-0075 are there, later ones from their own commit).
                            # Do not restore `_journal.json`: it would drop every migration after 0076.
bun run db:migrate          # drizzle-kit migrate
bun run db:check            # `select 1` sanity check
bun run db:studio           # drizzle-kit studio
```

Package-local scripts — run from `packages/core`:
```bash
bun run auth:generate        # regenerates src/db/schema/auth.ts from src/auth/index.ts.
                              # auth.ts is CLI-owned — never hand-edit it. Run this after changing any
                              # better-auth plugin config, then db:generate + db:migrate.
bun run db:seed-tasks        # site-scoped built-in tasks + each org's starter tasks. Idempotent. `vite dev`
                              # (the `farmer:seed-site-tasks` plugin) and the Docker entrypoint both run it.
bun run db:seed              # demo data: clients, projects, assignments, an hour fund. Dev only.
                              # A second run changes nothing. Needs an organization (sign up first).
bun run db:seed-assistant-ui # an assistant thread holding every renderer construct plus a suspended
                              # approval, so no model call is spent. Idempotent by title, dev only.
                              # Optional args: [org-slug] [user-email].
bun run bench:assistant      # model benchmark through the real assistant loop. Needs OPENROUTER_API_KEY and
                              # costs money. `-- --stub` runs without a key. See `scripts/assistant-benchmark/README.md`.
bun run db:deploy            # src/db/migrate.ts — applies pending migrations without drizzle-kit
bun run worker               # the standalone background worker (see `docs/domains/deployment.md`)
bun test                     # the test suite (PGLite, no DATABASE_URL needed)
```

From `apps/web`:
```bash
bun run build                # vite build → dist/{client,server}, then prunes dist/client (see `apps/web/CLAUDE.md`)
bun run start                # NODE_ENV=production bun run server.ts — the production host
bun run generate-routes      # tsr generate — regenerates routeTree.gen.ts
```

### Lint and format

`oxlint` lints and `oxfmt` formats. Two root configs cover every workspace, and each workspace's `lint`/`check` script points back at them (`--config ../../oxlint.config.ts`). Both tools are root devDependencies only — a second copy in a workspace formats differently, and the drift stays invisible until CI disagrees with your editor.

- **`.oxfmtrc.json`** — tabs, double quotes, width 80, `sortImports`. It also formats JSON and CSS. Nothing lints CSS.
- **`oxlint.config.ts`** — four layers, ignoring `.claude/**`, `tools/oxlint/**`, `routeTree.gen.ts`, `src/db/schema/auth.ts` and `dist`:
  1. `plugins` + `categories.correctness` (react, react-hooks, jsx-a11y, typescript, oxc, import).
  2. **anti-slop** (`tools/oxlint/anti-slop/`): fifteen rules that reject low-evidence TypeScript — `unknown` in a contract, a `Record<string, unknown>` value type, a hand-rolled `typeof` narrowing where a parse belongs, a type assertion with no stated invariant. All `error`, and the tree is clean of them.
  3. **stella** (`tools/oxlint/stella/`): five rules, among them `no-vacuous-throw-assertion` (an argument-less `.toThrow()` passes for any thrown value) and `require-suppression-description`.
  4. A handful of named rules and overrides — among them the `no-restricted-imports` override that keeps `apps/cli` off the server graph (see `apps/cli/CLAUDE.md`). See the comments in the file.

**Both plugins are vendored, not depended on — those files are ours to edit.** A rule with a `Local amendment to the upstream rule` comment says why it differs. Read the comment before "fixing" one back. The sources, the licence and the amendments are in `tools/oxlint/README.md`.

**Every suppression needs a reason.** A bare `oxlint-disable` fails the build. The reason goes inline as a `-- <why>` trailer, or as a prose comment on the line above; the directive must be the **last** comment line either way.

**`SAFETY:` comments are load-bearing.** `require-safety-comment-for-type-assertion` fails the build on any non-`as const` assertion without one, so a new assertion needs a real invariant, not a restatement of the cast. The comment must be the line directly above the assertion **or** its containing statement, `//` not `{/* */}` (JSX comments are nodes, not comments), with the directive line last. Tests use `at(rows, i)` and `present(value, what)` from `src/test/harness.ts` instead of an assertion — both fail the test naming what was missing.

**Warnings do not fail the build** (about 50 today): `typescript/no-non-null-assertion` in the auth and drizzle configs and two test files, plus React and a11y findings (`react/set-state-in-effect`, `jsx-a11y/no-autofocus`, `jsx-a11y/control-has-associated-label` and a few others). They are left visible on purpose; promote a rule to `"error"` in `oxlint.config.ts` once it is burned down.

### Complexity

[`cccc`](https://github.com/moznion/cccc) measures the cognitive and the cyclomatic complexity of each function. `cccc.toml` sets both limits to 40. **Run `bun run complexity` before you say that a change is done, and make sure that it passes.** It reads every language in the tree, the Kotlin and the Swift too.

- When a function goes over a limit, split it: extract a helper, a sub-component or an early return. Do not raise a limit, and do not add the file to `exclude`. That list holds only generated files.
- `cccc` is a single binary, not an npm package. Download v1.7.0 (the version that CI uses, in `.github/workflows/ci.yml`) from the [releases](https://github.com/moznion/cccc/releases) and put it on your `PATH`. The `cargo install cccc-cli` build has no Kotlin.
- `cccc --top-cognitive 20 .` lists the worst functions. `cccc --no-config --table <file>` measures one file.

## Architecture

Eight workspaces:

- `apps/web` — the TanStack Start/React app and its Bun production host.
- `apps/cli` — `@farmer/cli`, the `farmer` command-line tool (see `apps/cli/CLAUDE.md`).
- `packages/core` — `@farmer/core`, the services, the schema, the jobs and the auth config.
- `apps/push-relay` — `@farmer/push-relay`, the push relay at `push.farmer.profi.co`, its own image, never imports the server (see `apps/push-relay/README.md`, ADR 0006).
- `apps/site` — `@farmer/site`, the public marketing site at `farmer.profi.co`: prerendered static HTML, no server functions, no `@farmer/core`, its own image (see `apps/site/CLAUDE.md`).
- `apps/mobile` — `@farmer/mobile`, the Expo app for Android and iOS (see `docs/domains/mobile.md`, ADR 0005).
- `packages/api-client` — `@farmer/api-client`, the typed client of `api/v1` that the app uses.
- `packages/push-crypto` — `@farmer/push-crypto`, the HPKE seal/open for a push payload, shared by the server and the app, no `@farmer/core` imports.

The split is deliberate: `packages/core` must stay reusable from another process.

**Boundary rule:** `packages/core` never imports TanStack/React. All business logic lives in `src/services/`, one file per aggregate. Every exported service function takes an explicit `ctx: { organizationId, userId }` (`src/services/types.ts`) as its first argument — **tenancy is a parameter, never ambient** — so the same function is callable from a server function, a REST route, a background job or an MCP tool.

`packages/core`, `apps/web`, `apps/cli`, `apps/site` and `apps/mobile` each
carry their own `CLAUDE.md`. They
hold the layout of the workspace and the rules that only apply inside it.
Claude Code loads a nested file when it touches a file in that folder. Codex
and similar tools read the `AGENTS.md` symlinks on the path from the root to
the directory where they start. If your tool does not load a workspace file,
read it before you change that workspace.

## Where the rest lives

A subsystem whose narrative is long lives under `docs/domains/`. **Read the one
you are about to change before you change it** — these are not loaded for you.

| Read this | Before you touch |
|---|---|
| `docs/domains/automation.md` | the recurring-block, meeting or GitHub commit/PR engines, the automation window, the filing rules |
| `docs/domains/assistant.md` | `assistant.service.ts`, `assistant-tools.ts`, the assistant page or its stream route |
| `docs/domains/mcp-server.md` | `mcp-tools.ts`, `api/mcp/$orgSlug.ts` or the OAuth discovery routes |
| `docs/domains/integrations.md` | GitHub, Google Calendar or Slack — credentials, callbacks, the webhook |
| `docs/domains/authentication.md` | better-auth, the login routes, or single-organization mode |
| `docs/domains/harvest-import.md` | `harvest-import.service.ts`, `lib/harvest/` or the import screen |
| `docs/domains/uploads.md` | `lib/storage.ts`, `uploads.service.ts`, `api/files/$.ts` or the upload sweep |
| `docs/domains/timer.md` | `timers.service.ts`, `jobs/timer-sweep.ts`, the stopwatch in the web app or the CLI |
| `docs/domains/api-tokens.md` | `api-tokens.service.ts`, Preferences → API tokens, the bearer-token branch in `server/api-auth.ts`, or `FARMER_TOKEN` in the CLI |
| `docs/domains/webhooks.md` | the outbound webhooks — `services/events.ts`, `webhooks.service.ts`, `jobs/webhook-delivery.ts`, the signature or the SSRF guard |
| `docs/domains/audit-log.md` | `services/audit.ts`, `recordAudit` / `recordSecurityEvent`, the better-auth audit hooks, the Audit log page, or any new service function that changes an organization |
| `docs/domains/mobile.md` | `mobile-devices.service.ts`, `native-push.ts`, `lib/push-relay.ts`, the `native` channel in `notify.ts`, `api/v1/me/devices`, the timer's Live Activity, `packages/api-client`, or a response shape in `packages/core/src/api/` |
| `docs/domains/deployment.md` | the Dockerfile, CI, the job schedulers, an env flag, the instance settings, PostHog, or the stale-chunk reload (`lib/stale-chunk.ts`) |
| `docs/domains/authorization.md` | `access.service.ts`, `guards.ts`, `team-leads.service.ts`, `services/context.ts`, `lib/project-access.ts`, or who can see or do what |
| `docs/domains/compliance.md` | `compliance.service.ts`, `hour-fund.service.ts`, `packages/core/src/lib/day-marks.ts`, `apps/web/src/components/targets.tsx` |
| `docs/domains/notifications.md` | `services/notify.ts`, `reminder-recipients.ts`, `reminder-settings.service.ts`, `jobs/log-reminders.ts`, `jobs/slack-reminders.ts` |
| `docs/domains/rest-api.md` | `server/api-route.ts`, `lib/posthog-api.ts`, or a new `api/v1` route |
| `docs/domains/cli-distribution.md` | `routes/cli/`, `server/cli-install.ts`, `server/cli-releases.ts`, `farmer update`, or `.github/workflows/cli-release.yml` |
| `docs/domains/command-bar.md` | `components/command-bar.tsx`, `command-entries.tsx`, `command-extra-entries.tsx`, `lib/command-bar.ts`, or the Ctrl/Cmd K shortcut |
| `docs/domains/display.md` | `styles.css`, `lib/theme.ts`, `lib/display-prefs.ts`, `lib/popup-layer.ts`, or a popup component |

`docs/adr/` holds the decisions that a change may contradict. `docs/plans/` holds
the plans for the audit log, the instance settings migration, the reminder
settings, the mobile app and mobile parity.

## Rules that survive the split

These are load-bearing everywhere, so they stay here. The reason for each
is in the file named beside it.

- **Never static-import `@farmer/core/db` / `/auth` / `/services` at the top level of a route or `apps/web/src/server/*.ts`.** Import inside the handler body. It crashes hydration silently — forms fall back to native submission instead of throwing. → `apps/web/CLAUDE.md`
- **Tenancy is a parameter, never ambient.** Every service function takes `ctx` first; every query key names its organization. → `packages/core/CLAUDE.md`, `apps/web/CLAUDE.md`
- **A day holds at most 24 hours** (`MAX_DAY_SECONDS`), and `services/ledger.ts` is the one definition of what counts as logged time. Never hand-roll a `sum(durationSeconds)` with its own predicate. → `packages/core/CLAUDE.md`
- **Engines resolve tasks by `systemKey`, never by name.** A name lookup switches an engine off silently when an org renames the task. → `packages/core/CLAUDE.md`
- **A service function that changes an organization records it.** `recordAudit(ctx, entry)` after the write, and a line in `services/audit-coverage.test.ts`, which fails the suite for a function that is neither recorded nor exempt with a reason. → `docs/domains/audit-log.md`
- **Never type a glyph where an icon exists.** No `→`, `->`, `›`, `✓` or `×` as a mark in the UI: use the Phosphor icon (`ArrowRightIcon`, `CaretRightIcon`, `CheckIcon`, `XIcon`). A menu path in running text is `<MenuPath steps={["Settings", "Tasks"]} />` (`components/menu-path.tsx`). A glyph takes the font's weight and baseline, and a screen reader reads it out. Exceptions: text that is not drawn by React (the CLI, the OpenAPI markdown, a plain-string message), a math sign (`× 8h`), a terminal mock, and code comments. → `apps/web/src/components/menu-path.tsx`
- **Never separate text with a middle dot.** No `·` between two facts, in the UI, a page title, a notification or the CLI. Use a comma, brackets, a gap or a short sentence: `4 active, 2 archived`, `Employee (billable)`.
- **UI text is short and plain.** A hint is a label, not an explanation: "Optional", not "Optional — the first letter stands in." Use 1 to 5 words for a hint, at most 2 short sentences for an empty state, a toast or a dialog. No metaphors, no dashes, no semicolons, no "you'll", no story of how the app works. Keep a fact that the user needs to act: a permission, a limit, "cannot be undone". Say "workspace" for the tenant (the settings page title stays "Organization") and "the assistant" in running text. Use the same words on web and mobile. A named place must exist. A rare joke is fine where the user keeps it ("Hammer time" on the timer stop button).
- **Anonymise real data in everything you publish.** This repository is going to be open source. An issue, a pull request, a comment, a commit message, a test fixture, a seed or a doc must not hold a real client, project, person, email, organization, project code, id or URL from production, PostHog, a user's report or a support chat. Use a neutral placeholder (`Client One`, `Project A`, code `PA`, `person@example.com`) and keep the shape that matters (`ABWEB` against `AB web`). Do this before the first post, not in an edit: GitHub keeps every revision of an issue or a comment, and only a person can delete one, in the web UI. A real name pasted into the chat is input to you, not text to copy.
- **Nothing on a request path calls an organization's webhook URL.** A service writes one outbox row through `emitEvent`; `jobs/webhook-delivery.ts` sends it. The URL came from a person and the server makes the call, so `lib/webhook-url.ts` is the SSRF boundary — read it before touching anything about webhook URLs. → `docs/domains/webhooks.md`

## Gotchas

- **Never read the org roster through better-auth's `auth.api.listMembers`.** It throws in an organization over 100 people. Use `membersService.roster` (see "Members" in `packages/core/CLAUDE.md`).
- Bun does not walk up parent directories for `.env` in a workspace — `bun run` inside `packages/core` or `apps/web` won't see the root `.env`. Each workspace package has a symlink to the root `.env`; do the same for any new workspace that reads the environment.
- `timeEntriesService.listRange` still performs writes on read by default, so a GET is not idempotent, including through the web app, `api/v1` time-entries and `farmer today`. `listRange(ctx, range, { persist: false })` is the read-only variant. Use it where an agent loop re-reads a range (see "The ledger" in `packages/core/CLAUDE.md`).

## Agent skills

### Issue tracker

Issues live in the `profico/farmer` GitHub Issues, managed via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles, each label string equal to its name. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context — one root `CONTEXT.md` plus `docs/adr/`. `CONTEXT.md` exists and holds the glossary. There is no `CONTEXT-MAP.md`, and its absence should not be flagged. See `docs/agents/domain.md`. This is the domain glossary, and it is not `docs/domains/` above — that is this repo's own subsystem documentation.

### Skills in this repo

Skills live in `.agents/skills/`. `.claude/skills` is a symlink to that folder, so every agent finds the same skills.

- `pr-review` — run it before you mark a PR ready. Run it also to review the PR of another person.
- `pr-fix` — address the review threads on a PR.
- `deslop` — clean up your diff. Run it before `pr-review`, never instead of it.
- `test-audit` — use it when you write, change or review tests.

`.agents/skills/VENDORED.md` lists the skills copied from another project, with the source and the license.

### Worktrees

Run `bun run worktree:setup` after `git worktree add`. It links the `.env` files of the new worktree to the `.env` of the main checkout. It never writes a `.env` and never makes a secret. The SessionStart hook in `.claude/settings.json` runs the script for a Claude Code session that starts in a worktree.
