# Changelog

## 0.2.1

- `verify` prints the visitor id it read, so an agent can make its test signup with it.
- When Playwright is installed but its Chromium cannot start, `verify` says so and how to fix it (`npx playwright
  install chromium`), instead of blaming the page's tag.
- The journey and split-credit routes are typed from the published spec (0.2.0 typed the journey by hand).

## 0.2.0

- `npx trakyo verify [--url <page>] [--visitor <trakyo_id>] [--json]`: checks the setup in three steps. The page
  check (`POST /v1/setup/verify`), a test link to the page (localhost works), and the visitor's journey
  (`GET /v1/setup/journey`). Exit 0 only when a sale is credited to the link that earned it; each other status
  has its own exit code (see `npx trakyo --help`). Playwright, when installed in the project, opens the link and
  reads `window.trakyo_id` by itself.
- `npx trakyo init` shows the tracking host and the next command, `npx trakyo verify --url http://localhost:3000`.
- SDK: `trakyo.setup.verify(url)` and `trakyo.setup.journey(trakyoId)`; the `SetupJourney` and `JourneyStatus`
  types are exported. The journey response is typed by hand until it is in the published spec.
