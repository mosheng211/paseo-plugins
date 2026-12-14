# paseo-plugins

A collection of plugins for [Paseo](https://github.com/getpaseo/paseo), the agent orchestration app.

| Plugin | Description | Min. Paseo |
| --- | --- | --- |
| [agy-accounts](./agy-accounts) | Manage multiple Google accounts for the Antigravity CLI (`agy`) inside Paseo: view quota, switch login in one click. | `>=0.21.1` |
| [plan-card](./plan-card) | Renders the assistant's Markdown todo checklist as a live plan card in the session timeline. | `>=0.18.0` |
| [turn-speed](./turn-speed) | Live decode tok/s, prefill/TTFT, and a token breakdown for every agent turn, right in the composer. Local fork of [paseo-turn-speed](https://github.com/Drenalol/paseo-turn-speed). | `>=0.11.0` |

## Installation

Install a plugin from its directory with the Paseo CLI, for example:

```sh
paseo plugin install ./agy-accounts
```

Each plugin directory contains a `paseo-plugin.json` manifest with its `id`, `name`, `description`, and required Paseo version. To publish a plugin, it also needs an `OVERVIEW.md` next to the manifest (both plugins already include one).

## Plugins

### agy-accounts

Lists the Google accounts saved by [antigravity-swap](https://github.com/hrmasss/antigravity-swap) (`aswap`), shows each account's Gemini and Claude/GPT 5-hour and weekly quota, and lets you switch the default `agy` login without leaving the app. It reads account data through `aswap list --json --cached`, switches with `aswap switch <n>`, saves new logins with `aswap add`, and reads quota with `agy usage --json`. See [agy-accounts/OVERVIEW.md](./agy-accounts/OVERVIEW.md) for setup, environment variables, and known limits.

Requirements: installed and logged-in `agy`, `aswap` on `PATH`, and at least one account saved with `aswap add`.

### plan-card

Watches assistant messages for a Markdown todo checklist, extracts the steps, and renders them as an interactive plan card in the session timeline. Progress updates as the agent completes steps, so you can track long multi-step tasks without scrolling back through raw output.

### turn-speed

A composer pill on every agent showing how fast the model decodes: live tok/s while a turn runs, final tok/s and token totals after it, plus a popover with prefill/TTFT, in/out tokens, prompt cache hit rate, model-call steps, tool wait time, and context occupancy. Speed is measured over decode windows only, so tool waits and prefill are excluded. Numbers are exact when the provider reports usage; otherwise they are estimated and marked with `≈`. Options live under Settings → Plugins → Turn speed.

`turn-speed` is a local fork of [Drenalol/paseo-turn-speed](https://github.com/Drenalol/paseo-turn-speed) (MIT) with per-call usage counters and a thinking double-count fix. See [turn-speed/OVERVIEW.md](./turn-speed/OVERVIEW.md) for details.

## Repository layout

```
agy-accounts/
  paseo-plugin.json     # plugin manifest
  OVERVIEW.md           # registry overview
  index.client.tsx      # client entry
  index.server.ts       # server entry
  client/ server/ shared/
plan-card/
  ...same layout
turn-speed/
  ...same layout, plus assets/ and scripts/
```

## Development

Each plugin is a standalone TypeScript project:

```sh
cd agy-accounts   # or plan-card, turn-speed
npm install
npm run typecheck
```

## License

MIT
