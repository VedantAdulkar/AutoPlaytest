# UI Test Agent

Application-agnostic UI test automation with Playwright + Claude.
You run tests from a web page, the **test console**: type what to test, press Run, watch the live browser.
Status: environments, auth sessions, test cases, linter, spreadsheet import, test console. Full guide arrives in Phase 6.

## Setup (Docker, recommended)
Everything runs in containers. Your computer needs only **Docker Desktop**; Node, Playwright
and the browsers live in the image (`mcr.microsoft.com/playwright`, pinned to @playwright/test).

```bat
copy .env.example .env          &REM fill in values; .env is git-ignored
uta build                       &REM first time, and after package.json changes
uta env:check
uta selftest:phase1
```
`uta.cmd` (Windows) and `./uta` (macOS/Linux/Git Bash) are shortcuts for `docker compose run --rm uta npm run ...`.
Any `npm run X -- args` in this README becomes `uta X -- args`.

| Shortcut | What it does |
|---|---|
| `uta <script> [-- args]` | run any npm script in the container |
| `uta login --env sit --role primary` | manual-sso login: open http://localhost:6081/vnc.html, click Connect, log in, then press Enter in the terminal |
| `uta console` / `uta console-down` / `uta console-logs` | start / stop / troubleshoot the test console (http://localhost:3000) |
| `uta shell` | bash inside the container |

Ports 3000, 6080 and 6081 are published on 127.0.0.1 only. Behind a corporate proxy that inspects HTTPS,
put its root certificate (`*.crt`) in `docker/certs/` and run `uta build`.

Claude runs inside the console container (headless Claude Code with no shell or file tools); your PC only needs Docker.

### Without Docker
`npm install`, `npx playwright install chromium` (or `UI_BROWSER_CHANNEL=msedge` in .env to use Edge), then the npm scripts below.

## Test console (easiest way to run tests)
A web page where you paste test cases in plain language, give the app's URL (and a username/password
if it needs one), and press **Run**. Claude works out the steps and drives the browser on its own;
the live browser pops out in a small always-on-top window (picture-in-picture in Edge/Chrome).
No Claude Code window, no commands to type, no shell needed.

One-time setup:
```bat
"%USERPROFILE%\.local\bin\claude.exe" setup-token
```
Copy the token it prints into `.env` as `CLAUDE_CODE_OAUTH_TOKEN=...` (never into chat or git). It uses
your Claude subscription and is valid for one year. An `ANTHROPIC_API_KEY=` in `.env` works instead.

Then:
```bat
uta console          &REM builds if needed, starts http://localhost:3000 and opens it
uta console-down     &REM stop it
uta console-logs     &REM if something looks wrong
```
- **Application**: a URL (+ optional username/password) or a saved environment from `config/environments.yaml`.
- **Test cases**: free text (Claude turns it into case files under `cases/console/<run>/`, never inventing
  expected values: vague parts come back as NEEDS_CLARIFICATION), or existing cases (folder, `tag:x`, `ids:A,B`).
- **OTP / captcha / SSO**: the run pauses, a banner says what to do; do it in the live browser window,
  press **Done** (or **Can't do it** → the case is BLOCKED). The agent keeps the same page meanwhile.
- The password goes only to the browser (Playwright MCP secrets). Claude sees the variable name, never the value;
  it is masked in the page, logs and results, and is not written to disk except briefly while the browser starts.
- Results (expected vs actual, screenshots) appear on the page and in `results/<runId>/`.
- `UTA_AGENT_MODEL=sonnet` in `.env` picks a smaller model to save subscription usage.

## Environments
All environments live in `config/environments.yaml`. To add one, copy an entry, then
`uta env:example` and fill the listed variable names in `.env`. (For a one-off run you can also just
type a URL and credentials in the console.)

| Command | What it does |
|---|---|
| `npm run env:list` | table of environments, roles, missing .env vars, session state |
| `npm run env:check [-- --env uat]` | validate config; exit 2 = invalid config, 3 = missing .env vars |
| `npm run env:example` | regenerate `.env.example` (names only) |
| `npm run auth:setup -- --env uat --all` | log in each role and save `.auth/<env>-<role>.json` |
| `npm run auth:setup -- --env uat --status` | show session state (fresh / stale / missing) |

Auth types: `none`, `form` (auto-detects username/password/login button, or set `auth.form`
selectors such as `label=User ID`, `role=button[name=Login]`, `#password`), `manual-sso`
(headed browser, you log in by hand, press Enter to save), `storage-state` (you supply the file).
Sessions older than `auth.sessionMaxAgeHours` (default 8) are treated as stale.

Production: `isProduction: true` makes every run require `--confirm-production`.

## Test cases
One Markdown file per case in `cases/<suite>/<ID>.md`. Full format, check types and placeholders:
[docs/case-format.md](docs/case-format.md). Sample cases: `cases/demo-todo/`.

Three ways to add cases (no code change):
- drop a `.md` file into `cases/<suite>/`
- `uta cases:import -- testcases.xlsx` (or `.csv`); columns are mapped in `config/import-mapping.yaml`.
  Add `--dry-run` to preview; existing files are never overwritten unless `--overwrite`.
- type plain-language text in the test console; Claude writes the case files (`cases/console/`).
  Anything not stated comes back as `<TO_CONFIRM: ...>`.

`uta cases:lint [-- --env uat] [target]` validates cases. Target = a file, a folder, `tag:smoke`,
`ids:A,B`, `suite:name`, or nothing for all. Statuses: `OK`, `WARN` (runs; e.g. a missing reference
will make that check UNVERIFIED), `NEEDS_CLARIFICATION` (never runs: schema errors, duplicate IDs,
unknown roles, missing data files, unresolved placeholders, `<TO_CONFIRM>`, vague expectations).
Exit code 1 when any case needs clarification.

Steps beginning with `HUMAN:` (e.g. OTP) make the agent pause for a person.

## How a run works
1. The run is planned: cases are linted, `results/<runId>/` is created, and NEEDS_CLARIFICATION and
   NOT_RUN cases are recorded straight away (mutating cases never run on production or where `allowMutations: false`).
2. Claude runs ONE case at a time in a fresh browser context (prompt: `prompts/executor.md`), using only
   two tool sets: the Playwright browser and the `uta` tools. It types credentials by variable NAME; the
   browser fills the value and shows it back only as `<secret>NAME</secret>`, so Claude never sees a password.
3. It reports only what it observed. `uta_record_case` computes each check (PASS / FAIL / UNVERIFIED) and the
   case verdict, refuses a FAIL without a screenshot, and writes `results/<runId>/cases/<ID>.json`
   immediately (secrets masked), so an interrupted run keeps its finished cases.
4. OTP, captcha, SSO, or a step starting `HUMAN:` → the console asks you to finish it in the live browser.
5. At the end `results/<runId>/results.json` is written; unexecuted cases become NOT_RUN.

Verdicts: PASS, FAIL, PARTIAL (something UNVERIFIED, e.g. missing reference), BLOCKED, NEEDS_CLARIFICATION, ERROR, NOT_RUN.
The same planning and recording steps exist as commands for CI or debugging: `uta run:plan -- --env demo cases/demo-todo`,
`uta run:record -- --run <id> --case <ID>`, `uta run:finish -- --run <id>`.

## Self-test
`uta selftest` runs `selftest:phase1` (config + auth against a local login page) and
`selftest:phase2` (parser, placeholders, linter rules, CSV/XLSX import) and `selftest:phase3`
(verdict rules, planning, recording, masking, interrupted runs) and `selftest:console` (the whole
console flow with a stand-in for Claude: free text to cases, live browser, OTP pause, password masking).
