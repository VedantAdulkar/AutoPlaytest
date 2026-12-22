# Test case format

One file per case: `cases/<suite>/<ID>.md` = YAML front matter + optional free-text notes.

```yaml
---
id: LOGIN-001                 # unique; file name must match
title: Login with valid credentials reaches dashboard
suite: authentication
tags: [smoke, critical]
priority: high                # high | medium | low
role: primary                 # a user role from config/environments.yaml, or "none"
mutates: false                # true if it changes data (never runs on production)
automation: agent             # agent | scripted (set by /script-case)
specPath: null
preconditions:
  - "User is logged out"
data: data/{{env}}/users.json # optional JSON; its values are {{data.*}}
steps:
  - "Open {{env.baseUrl}}{{env.loginPath}}"
  - "Enter the username and password for role {{role}}"
  - "Click the Login button"
  - "HUMAN: enter the OTP sent to the registered mobile"   # agent pauses for a person
expected:
  - id: E1
    check: url_matches
    target: "/dashboard"
  - id: E2
    check: text_contains
    target: "page header"
    value: "Welcome"
  - id: E3
    check: matches_reference
    target: "account balance on dashboard"
    reference: "data/{{env}}/accounts.json#primary.balance"
cleanup: []
---
Notes for the tester.
```

## Check types
| check | needs | meaning |
|---|---|---|
| visible / not_visible | target | element is / is not visible |
| text_equals / text_contains | target, value | exact / partial text |
| value_equals | target, value | form field value |
| count_equals | target, value (number) | number of matching elements |
| url_matches | target (path or regex) | current URL |
| enabled / disabled / checked / unchecked | target | element state |
| dialog_appears | target (dialog text) | a browser/app dialog shows |
| download_succeeds | target (file name/type) | a download completes |
| matches_reference | target, reference `file#path` | observed value equals the reference data; missing reference = UNVERIFIED |
| loads_within | target, ms | page/element ready within ms |
| custom | target (exact observable outcome) | free text; the agent must state exactly what it observed |

## Placeholders
`{{env}}` env key, `{{env.baseUrl}}`, `{{env.loginPath}}`, `{{env.name}}`, `{{data.a.b}}`, `{{role}}`,
`{{today}}`, `{{today+N}}`, `{{today-N}}` (YYYY-MM-DD), `{{random}}` (same value within one case).

## Human steps
A step starting with `HUMAN:` makes the agent pause and ask a person (OTP, captcha, hardware token).
The agent also pauses on its own when it meets such a screen unexpectedly.

## Rules
- Never invent expected values, rules or data. Unknown → `<TO_CONFIRM: what is needed>`.
- Vague expectations ("works properly", "as expected", "correct", "loads fine") fail lint → NEEDS_CLARIFICATION.
- Credentials never appear in cases; refer to `role` only.

## Spreadsheet import
`npm run cases:import -- file.xlsx` maps columns via `config/import-mapping.yaml`.
Expected cells may use `check: target | value` (e.g. `text_equals: page header | Welcome`,
`url_matches: /dashboard`, `count_equals: rows in results table | 5`); other lines become `custom` checks
with the tester's words unchanged.
