# Trade excursion CLI 0.1.0

## Goal
Analyze historical long and short trades across ten venues through a strict typed ESM library and CLI. Keep public analysis keyless and private operations explicitly opt-in.

## Decisions
- Use venue-native symbols, UTC timestamps, one-minute candles and bounded sequential pagination. Report missing data explicitly. Use closed interior bars plus actual fills by default and offer inclusive boundaries.
- Show retrospective ranges, normalized excursion distributions and sample-gated references. A plan describes one limit order. Stop and target levels are informational, so there is no second leg to leave unprotected.
- Use SDK instrument metadata and decimal rounding. Restrict execution to supported dollar quotes. Reserve full notional in a local transactional journal before submission. Keep uncertain orders reserved, bind cancellation to credentials and never retry private requests automatically.
- After an uncertain cancellation, another confirmed cancel-owned invocation checks status only. Keep the reservation until a terminal state is confirmed.
- Use the installed SDK clients unchanged and inspect their wire behavior on loopback.

## Acceptance criteria
All seven commands support dry use without credentials. Live operations require confirmation and environment credentials. Enforce 100 per order, 250 per rolling hour, 500 per UTC day and three active reservations. Include Hyperliquid disclosure. Ship a sample, usage guide, MIT license, types and verified package.

## Test plan
Exercise validation, boundaries, gaps, timing, aggregation, rounding, journal limits and failures offline. Test all ten public and signed adapters with local HTTP fixtures, CLI and ESM consumers, package contents and the opt-in live test gate. Run typecheck, build, lint and offline tests before handoff.
