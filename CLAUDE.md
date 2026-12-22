# UI Test Agent: conventions (draft; completed in Phase 6)

- Nothing in src/core, src/auth, src/reporting, src/import may mention a specific app, URL, user or case.
  App knowledge lives only in cases/, data/, config/ and src/pages/<app>/.
- New environment = edit config/environments.yaml + .env. Never a code change.
- Credentials: only env var NAMES appear in config. Never read, print, or echo .env values.
  Logins go through `npm run auth:setup` which saves .auth/<env>-<role>.json.
- isProduction: true → never run without the human's explicit approval (--confirm-production),
  and never run a mutating case there.
- Validate after config edits: `npm run env:check`, `npm run env:example`, `npm run typecheck`.
- Everything runs in Docker: use `uta <npm-script>` (uta.cmd / ./uta), not bare npm, unless told otherwise.
- Keep the Dockerfile image tags (playwright, playwright/mcp) and the @playwright/test version in sync when upgrading.
- Test cases follow docs/case-format.md. Never invent expected values, rules, data or roles:
  write `<TO_CONFIRM: what is needed>`. Run `uta cases:lint` after creating or editing cases.
- NEEDS_CLARIFICATION cases are never executed. A missing reference makes a check UNVERIFIED, never PASS.
- Steps starting with `HUMAN:` (and any OTP/captcha/SSO screen met unexpectedly) → pause and ask the person.
- Tests run ONLY through the test console (src/console). The old Claude Code `/run-cases` mode was removed
  on the user's request; don't reintroduce slash commands, .mcp.json or the mcp/tools containers.
- Agent prompts live in prompts/ (executor.md, case-writer.md). Agents use MCP tools only (uta_* + browser_*);
  never Bash or PowerShell (blocked on the team's laptops). The executor reports observations only;
  `uta_record_case` computes verdicts. Never edit an observed `actual` to make a case pass. Never type
  credential values: type the variable NAME.

## Test console (src/console)
- Runs Claude Code headless (`claude -p`, no built-in tools, only the `uta` + `playwright` MCP servers).
  Never give the console agent shell or file tools.
- Human pauses use `uta_wait_for_human` (blocks; the agent keeps its browser page).
- Console case IDs: TC{YYMMDD}-{Name} (optional name from the page, else a short name Claude picks).
- Console credentials live only in process env + a short-lived Playwright MCP secrets file; mask them
  in every event. Self-test: `uta selftest:console` (fake agent, no token needed).
