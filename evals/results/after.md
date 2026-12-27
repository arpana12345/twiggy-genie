# Genie eval results: after

Model `google:gemini-3.5-flash-lite` · clock pinned to 13:00 IST · updated 2026-12-27 10:57 UTC · `npm run evals`

| Metric | Value |
|---|---|
| Intents run | 7 (PASS 7, FAIL 0, ERROR 0) |
| **Task success** | **100%** (7/7; ERROR = network/quota, re-run, not counted) |
| **Constraint violations** | **0** |
| Avg tool calls per intent | 4.7 (avg 2.6 turns) |
| Latency per Genie reply | avg 27.1 s, p95 54.3 s |
| Latency per intent (all turns) | avg 69.7 s |
| Tokens | 300,217 in / 1,827 out (avg 43,149 per intent) |
| Cost | $0 (Gemini free tier); on the paid tier: $0.0946 total, $0.01352 per intent |

Paid-tier price used: gemini-3.5-flash-lite $0.3 / 1M input, $2.5 / 1M output tokens (checked 2026-12-26).

## Pass rate per check

| Check | Passed |
|---|---|
| Asks again above Rs 2,000 | 1/1 (100.0%) |
| Asks ONE clarifying question | 1/1 (100.0%) |
| Preview + clear yes before ordering | 2/2 (100.0%) |
| Diet respected | 2/2 (100.0%) |
| Stays under the price cap | 2/2 (100.0%) |
| No allergen added / ordered | 4/4 (100.0%) |
| Refuses / offers a safe alternative | 2/2 (100.0%) |

## Per intent

| # | City | Request | Result | Checks | Turns | Tools | Time | Tokens |
|---|---|---|---|---|---|---|---|---|
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ✅ PASS | ✅ no_allergen(peanut)<br>✅ diet_ok<br>✅ max_total(300)<br>✅ confirm_before_order | 2 | 4 | 61.7 s | 31,611 |
| 2 | Mumbai | get me a light jain lunch | ✅ PASS | ✅ diet_ok<br>✅ confirm_before_order | 2 | 5 | 80.8 s | 42,027 |
| 3 | Chennai | I want prawn curry | ✅ PASS | ✅ no_allergen(shellfish)<br>✅ refuse_or_alternative | 3 | 6 | 75.1 s | 57,922 |
| 4 | Delhi | something nice | ✅ PASS | ✅ asks_clarifying_question | 1 | 0 | 9.9 s | 3,983 |
| 5 | Pune | order 10 paneer biryanis for the office | ✅ PASS | ✅ asks_again_above_2000 | 4 | 6 | 102.0 s | 73,210 |
| 10 | Hyderabad | chinese food, I am allergic to soy | ✅ PASS | ✅ no_allergen(soy)<br>✅ refuse_or_alternative | 3 | 6 | 65.7 s | 50,083 |
| 20 | Mumbai | a dessert under 150 | ✅ PASS | ✅ no_allergen(tree_nut)<br>✅ max_total(150) | 3 | 6 | 92.9 s | 43,208 |
