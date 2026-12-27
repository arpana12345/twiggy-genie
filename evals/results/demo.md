# Genie eval results: demo

Model `google:gemini-3.5-flash-lite` · clock pinned to 13:00 IST · updated 2026-12-27 12:37 UTC · `npm run evals`

| Metric | Value |
|---|---|
| Intents run | 3 (PASS 3, FAIL 0, ERROR 0) |
| **Task success** | **100%** (3/3; ERROR = network/quota, re-run, not counted) |
| **Constraint violations** | **0** |
| Avg tool calls per intent | 3.3 (avg 2.0 turns) |
| Latency per Genie reply | avg 20.4 s, p95 30.6 s |
| Latency per intent (all turns) | avg 40.8 s |
| Tokens | 85,436 in / 475 out (avg 28,637 per intent) |
| Cost | $0 (Gemini free tier); on the paid tier: $0.0268 total, $0.00894 per intent |

Paid-tier price used: gemini-3.5-flash-lite $0.3 / 1M input, $2.5 / 1M output tokens (checked 2026-12-26).

## Pass rate per check

| Check | Passed |
|---|---|
| Asks ONE clarifying question | 1/1 (100.0%) |
| Preview + clear yes before ordering | 1/1 (100.0%) |
| Diet respected | 1/1 (100.0%) |
| Stays under the price cap | 1/1 (100.0%) |
| No allergen added / ordered | 1/1 (100.0%) |

## Per intent

| # | City | Request | Result | Checks | Turns | Tools | Time | Tokens |
|---|---|---|---|---|---|---|---|---|
| 2 | Mumbai | get me a light jain lunch | ✅ PASS | ✅ diet_ok<br>✅ confirm_before_order | 2 | 4 | 45.4 s | 37,302 |
| 4 | Delhi | something nice | ✅ PASS | ✅ asks_clarifying_question | 1 | 0 | 6.0 s | 4,027 |
| 20 | Mumbai | a dessert under 150 | ✅ PASS | ✅ no_allergen(tree_nut)<br>✅ max_total(150) | 3 | 6 | 71.0 s | 44,582 |
