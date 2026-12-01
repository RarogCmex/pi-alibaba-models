# Prompt-cache TTL on small contexts, and the write counter that moved (2026-12-01)

Two questions answered in one pass, both cheap because the prefix is ~4–5k
tokens: the October investigation into a blind 376k-token context cost real
money, and nothing about *lifetime* needs a big context — only *saturation*
does.

## 1. A cache write is now reported where pi-ai looks, and qwen4-max only there

Captured from the Beijing workspace domain on 2026-12-01.

`qwen4-max`, Responses shape, first request (`x-dashscope-session-cache: enable`):

```json
"usage": {
  "input_tokens": 2364,
  "output_tokens": 12,
  "input_tokens_details": {
    "cached_tokens": 0,
    "cache_write_tokens": 2358,
    "cache_write_tokens_details": { "ttl_5m_tokens": 2358, "ttl_1h_tokens": 0 }
  }
}
```

Same model, identical prefix, second request:

```json
"input_tokens_details": {
  "cached_tokens": 2358, "cache_write_tokens": 0,
  "cache_write_tokens_details": { "ttl_5m_tokens": 0, "ttl_1h_tokens": 0 }
}
```

Three things follow.

- **The counter moved.** Since 2.1.0 this extension has read cache writes from
  `usage.x_details[].prompt_tokens_details.cache_creation_input_tokens`, and the
  code comments said pi-ai's field (`input_tokens_details.cache_write_tokens`)
  was one "DashScope never sends". For `qwen4-max` that is no longer true — and
  `qwen4-max` sends **no `x_details` at all**, so the extension's own parser
  returned `creation: undefined` for every turn. `qwen3.x` sends **both**
  (nested legacy counters plus the new top-level pair, identical numbers), so the
  nested read keeps working there; `parseCacheUsage()` now falls back to the
  top-level counter and therefore covers both generations.
- **It mattered for the warm engine, not for the price.** `isBlindWarm()` calls a
  replay blind when nothing says the block is alive — no creation tokens and a
  hit under 5 % of the prompt. A `qwen4-max` context that expired and was
  rewritten reported 0 creation, i.e. *blind*; three in a row end warming for
  that context. So a perfectly warmable flagship context could have been
  abandoned after three ordinary rewrites. Verified after the fix, against a real
  response: cold `{"input":3564,"cached":0,"creation":3558}`, warm
  `{"input":3564,"cached":3558,"creation":0}`.
- **The 1-hour tier is never used.** `qwen4-max` is the only family publishing an
  `input_token_cache_creation_1h` price row, and `ttl_1h_tokens` was `0` on every
  request of this pass: a 1-hour block needs an explicit `prompt_cache_options`
  opt-in that this extension never sends. The 5-minute row is the one that bills,
  which is what the price table already declared. `parseCacheUsage()` now carries
  the split as `creation1h` and names the tier (`cacheType: "ephemeral-1h"`) if it
  ever appears, so the field is read rather than decorative.

The `openai-completions` shape is unchanged and still reports no write counter at
all — for `glm-5.3`, `kimi-k2.6` and `deepseek-v4-pro` the warm answer is
`prompt_tokens_details.cached_tokens` only, which is consistent with the
`cacheWrite: 0` those families declare.

## 2. TTL: 5 minutes for an explicit block, at least 12 for an implicit one

Method: **one unique prefix per time point.** A hit renews the block, so a
schedule that re-sends the same prefix at several points measures the renewal
rule, not the lifetime — which is exactly what the first version of this probe
did (it re-sent one prefix at 0/1/6 min and saw 99.9 % at every step; that run is
recorded in `/tmp/cache-ttl-2026-12-01.jsonl` and is *not* evidence of a long
TTL). Each point below got its own ~4–5k-token prefix, one anchor request, then
exactly one probe at that offset, with no request against that prefix in between.

`qwen4-max` — explicit session cache (`x-dashscope-session-cache: enable`),
Responses shape:

| gap after the write | cached / prompt | verdict |
|---|---|---|
| 4 min | 4 937 / 4 943 (99.9 %) | **hit** |
| 6 min | 0 / 5 116 · write 5 110 | **miss** — expired and rewritten |
| 8 min | 0 / 5 101 · write 5 095 | miss |
| 12 min | 0 / 4 963 · write 4 957 | miss |

So the block dies between 4 and 6 minutes with no traffic: **the documented 300 s
is right**, and the warm engine's 216 s refresh (84 s of margin) is neither too
eager nor too late for this family. Five independent points (6, 8, 12, 25, 55 min)
all missed and all rewrote, so this side of the curve is solid.

`glm-5.3` — implicit cache (`x-dashscope-session-cache: disable`), Completions
shape. Two independent runs, each with its own set of unique prefixes:

| gap after the write | run 1 | run 2 |
|---|---|---|
| 4 min | 4 096 / 4 281 (95.7 %) **hit** | 4 352 / 4 527 (96.1 %) **hit** |
| 6 min | 3 584 / 4 432 (80.9 %) **hit** | 3 584 / 4 370 (82.0 %) **hit** |
| 8 min | 3 584 / 4 381 (81.8 %) **hit** | 3 584 / 4 355 (82.3 %) **hit** |
| 12 min | 3 584 / 4 368 (82.1 %) **hit** | 3 584 / 4 527 (79.2 %) **hit** |
| 25 min | 3 584 / 4 281 (83.7 %) **hit** | 0 / 4 514 **miss** |
| 55 min | 0 / 4 353 **miss** | — |

The implicit store outlives the explicit one by well over 2×, and the quota floor
(128-token quanta) explains why the ratio sits at ~82 % rather than ~100 %: the
block boundary lands on a 128-token boundary and the tail below it is re-read as
input.

**The 25-minute point is the honest limit of this measurement**: the two runs
disagree, one hit and one miss on identical method, so implicit lifetime is
reproducible up to **12 minutes** and *not* at 25. That is the same
non-determinism the October investigation hit — a miss has more than one cause
(eviction, replica routing, quota) and a single sample cannot tell them apart.
Any interval chosen for an implicit family must therefore sit under 12 minutes,
not under the observed maximum.

**What this changed (2.2.0):** warming is now split by store. `cloudCacheKind()`
reads the kind from the same price rows the cards are priced from — explicit
pair → `explicit`, `input_token_cache` alone → `implicit`, no cache rows → not
warmed — and `warmIntervalSeconds()` gives the first 216 s and the second 480 s.
The interval is stored with the captured template (`WarmTemplate.intervalSeconds`)
and read back through `WarmState`, so one process serving two models keeps each
schedule, and the failure backoff still multiplies on top. An unknown store (a
boot served from the compatible-mode listing, the login seed) collapses to
`explicit`: over-warming costs quota, under-warming costs a full-price rewrite.

480 s is 72 % of the reproducible 720 s bound — the same ratio the explicit path
uses (216 of 300) — and `resolveWarmSettings` rejects anything at or past
`720 − 30` instead of clamping, so a typo cannot schedule a refresh on the
boundary. The 25-minute disagreement is why the number is set by the reproducible
bound and not by the observed maximum: an interval chosen from one hit at 25
minutes would pay a full-price rewrite on every run that behaved like the other
sample.

## Cost

Every request here is 4–5k prompt tokens plus ≤16 output tokens. 6 anchors + 6
probes per model, two models, one abandoned first run: well under 1 CNY at these
models' input prices, plus the one 3.5k-token validation pair.
