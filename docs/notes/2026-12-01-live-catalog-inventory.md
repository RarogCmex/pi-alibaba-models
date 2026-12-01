# Live Alibaba Cloud catalogue inventory (2026-12-01)

Question: do the tables this extension carries still describe the models Alibaba
actually serves? The built-in data — the per-family capability table, the
measured input caps, the image allow-list, the sidecar preferences and the
chat-listing exclusions — was last re-read in October. This pass re-read the
live catalogue against them with a fresh Cloud key, and reconciled every
disagreement that changes a card.

Everything below was measured or read on **2026-12-01** against the bound
workspace domain `llm-…cn-beijing.maas.aliyuncs.com`.

## Method (all of it free, except the two-word generations)

| Step | Call | Cost |
|---|---|---|
| Inventory | `GET /api/v1/models?capabilities=TG`, `?capabilities=IG`, `/compatible-mode/v1/models` | 0 |
| Entitlement | `GET /api/v1/models/permissions`, `GET /api/v1/models/limits` | 0 |
| Output ceilings | `POST /compatible-mode/v1/chat/completions` with `max_tokens` = the catalogue's own row, then +1 | free when rejected; a few tokens when accepted |
| Behaviour | a handful of `Reply with the single word: ok` turns through pi itself | ~a few hundred tokens each |

The input-cap probe (`--mode request`) was **started and abandoned**: an
oversized prompt to a 1 M-window model is a ~4.8 MB upload whose rejection the
deployment took minutes to produce, and 5 models × that was not worth the wall
clock. Those caps therefore stay **derived** (`min(ctx, max_input,
reasoning_max_input)`), which the October measurement showed is never above the
enforced cap. Status prints `derived` for them, so the estimate stays visible.

## Inventory

| Listing | Rows |
|---|---|
| `capabilities=TG` (text generation) | **110** |
| `capabilities=IG` (image generation) | **44** |
| `compatible-mode/v1/models` | 192 |
| `/api/v1/models` (every capability) | 382 |
| Plan `GET {planOpenAI}/models` (China + International) | 6, unchanged |

`/api/v1/models/permissions` returned `total: 0` for this key, so the
authorized-only filter falls back to the full catalogue — the picker shows
advertised ids, not per-account grants. That is the documented fallback, and it
is why the entitlement finding below matters.

## Finding 1 — `qwen4-max` existed in no table

The new flagship (`qwen4-max`, `caps: [TG, Reasoning, VU]`, request modalities
`Text,Image,Video`, 1 000 000 window, 983 616 usable while thinking, output
131 072 / 262 144 thinking) matched **no** family row. Consequence, before this
pass: `responsesCapable` was undefined, so `resolveCloudApi` re-routed the
flagship to Chat Completions on the *default* Cloud format — a silent fallback
for the model Alibaba's own Responses reference lists **first** among supported
ids.

Docs (`help.aliyun.com/zh/model-studio/qwen4-max`, live 2026-12-01) also fix the
effort vocabulary: `low`, `high`, `xhigh`, with `minimal → low`,
`medium`/`high → high`, `max → xhigh`, and `reasoning_effort: none` switching
thinking off. Both the Completions and the Responses tables say the same, and
`output_config.effort` is the Anthropic-path name.

Fixed: one family row (`^qwen4`), a narrowed level map (`off: none`, `low`,
`high`, `xhigh`), plus `isVisionModel`, `inferContextWindow` (1 048 576) and
`inferOpenAIMaxTokens` (131 072 — `max_completion_tokens` is 262 144 with
thinking, and a card cannot say "unless the level is off").

Verified live: two `qwen4-max` turns through pi on `openai-responses` —
`--thinking low` and `--thinking off` both answered, and the cache telemetry
recorded `creation 3045 of 3051` prompt tokens, so the Responses route, the
session-cache header and the effort mapping are all real.

## Finding 2 — vendor-namespaced ids are not activated on this account

The listing carries third-party models under a vendor namespace: `ZHIPU/GLM-5.3`,
`ZHIPU/GLM-5.2`, `MiniMax/MiniMax-M3.1-Flash`, `MiniMax/MiniMax-M3`,
`kimi/kimi-k3.1-pro`, `vanchin/deepseek-*`, `siliconflow/deepseek-*`,
`stepfun/step-5`, `xiaomi/mimo-v2.6-pro-ultraspeed`, `Xing/Xing4.1-Preview`,
`antdigital/Ling-3.1-flash`, `unisound/unisound-u2` (12 rows).

Every one of them answered the same 400:

```
{"message":"The product is not activated, please confirm that you have activated
products and try again after activation.","code":"invalid_parameter_error"}
```

while the **same vendor's** DashScope-supplied id answered 200 on the identical
key: `glm-5.3` ✓, `kimi-k3.1-pro` ✓, `deepseek-v4-pro` ✓. So this is entitlement,
not a bad request, and the catalogue cannot tell you it is unactivated.

Two consequences, both handled:

1. **No thinking control is declared for namespaced ids.** They used to be
   `reasoning: true` *by accident*, through the `glm`/`deepseek`/`minimax`
   substrings in `REASONING_HEURISTIC`, which sent pi's level into a parameter
   that does not exist on the vendor's endpoint — `MiniMax/MiniMax-M3.1-Flash`
   answers 400 to `reasoning_effort: "none"`, `MiniMax/MiniMax-M3` rejects
   `reasoning_effort` outright and switches through `thinking`, and
   `ZHIPU/GLM-5.3*` accepts only `low`/`high`/`max`. One family row now pins the
   whole namespace to "no control declared", which is the rule this table
   already followed for kimi.
2. **The error says what to do.** `rewriteNotActivatedMessage()` appends the
   console instruction and the directly-supplied alternative, and adds no
   retryable marker, so pi still treats it as terminal.

## Finding 3 — MiniMax-M2.5 rejects `reasoning_effort: "medium"` at its own ceiling

Reproduced on the raw endpoint, four levels, identical payload
(`max_completion_tokens: 32768`, `enable_thinking: true`):

| effort | result |
|---|---|
| `low` | 200 |
| `medium` | **400** `max_completion_tokens [32768] must be greater than thinking_budget [32768]` |
| `high` | 200 |
| `xhigh` | 200 |

DashScope maps MiniMax's `medium` to a thinking budget equal to the model's
whole 32 768-token ceiling and then requires the two to differ strictly. The
same probe on `qwen-plus` and `qwen-flash` (same ceiling) answered 200, so it is
MiniMax's mapping, not a general small-card problem — the fix stays scoped to
that family: `medium` is hidden and pi's upward clamp routes it to `high`.
A pi turn that used to 400 now answers.

## Finding 4 — the image catalogue moved

`capabilities=IG` on this domain serves 44 rows. Against the curated allow-list:

- **New, and documented as recommended**: `qwen-image-2.1-pro`,
  `qwen-image-2.1-turbo` (T2I + I2I, up to 10 reference images, optional alpha),
  `qwen-image-2.0-pro`, `wan2.7-image`, `wan2.6-image`.
- **Retired in Beijing**: `qwen-image`, `qwen-image-plus`, `qwen-image-max`, and
  the `qwen-image-edit-*` trio — none of them appears in the listing any more,
  while `qwen-image-3.0-pro` is what Alibaba's image page recommends
  (`2048×2048`, up to 6 outputs, one id for generation and editing).
- **Never registered on purpose** (unchanged): `wanx-*` vertical products
  (virtual model, poster, style repaint, sketch-to-image), `image-instance-
  segmentation`, `image-erase-completion`, `qwen-mt-image*` (translation), and
  every third-party id (`vidu/…`, `kling/…`).

`DEFAULT_IMAGE_MODEL` was `qwen-image-plus` — an id this catalogue no longer
serves, so the documented fallback pointed at nothing. It is now
`qwen-image-3.0-pro`. The retired ids stay in the allow-list (additive: another
region or an older account may still serve them, and the curated filter only
keeps what the listing contains), and `qwen-image-2.1*`, `wan2.7-image*` and
`wan2.6-image` are declared as generators that also take references.

Re-checked after the change with a scratch agent dir (no snapshot): the refresh
registers **11** curated image models instead of 6.

## Finding 5 — small roster corrections

- **Eight ids are excluded by name** now (`decision-model`,
  `decision-model-preview`, `tongyi-intent-detect-v3`,
  `tongyi-xiaomi-analysis-flash/-pro`, `gui-plus`, `gui-plus-2026-02-26`,
  `qwen-deep-search-planning`). Their catalogue rows price input and publish no
  output row at all, so a card for them advertises free output and puts a
  task-specific model in a coding agent's picker.
- **Three patterns were missing from the non-chat filter**: `ocr`, `speech`,
  `s2s` — the listing carries `qwen3.5-ocr`, `MiniMax/speech-2.8-*`,
  `MiniMax/speech-02-*` and `qwen3-s2s-flash-realtime-*`.
- **Two new cache-creation rows exist** (`input_token_cache_creation_1h` on
  `qwen4-max` and `kimi-k3.1-pro`). The 5-minute row stays the one a Cloud
  request really pays (pi cannot ask for a TTL, and this extension warms the
  5-minute block); the 1-hour row is a fallback for a model that publishes
  nothing shorter, which is more honest than `cacheWrite: 0` beside a cache-read
  price.
- **`qwen4-max` is a Responses built-in-tools target**, so `responsesToolsAllowed`
  no longer narrows to `qwen3`. Its pricing rows are `input 10 / output 30 CNY
  per million` with explicit cache `read 0.5 / write 12.5`.

Net effect on the Cloud chat list: **105** cards (110 TG rows minus the eight
named exclusions and the pattern hits), where the previous build registered 110.

## Output-ceiling oracle: two models do not enforce `max_tokens`

Sending the catalogue's own ceiling and then +1:

| Model | ceiling | +1 | verdict |
|---|---|---|---|
| `qwen3.8-27b`, `qwen3.8-2.4t-a95b` | 131 072 | 400 `Range of max_tokens should be [1, 131072]` | enforced, row confirmed |
| `qwen3.6-plus` | 65 536 | 400 `…[1, 65536]` | enforced, row confirmed |
| `glm-5.2`, `glm-5.3-prime` | 131 072 | 400 `…[1, 131072]` | enforced, row confirmed |
| `qwen4-max` | 262 144 | **accepted** | not enforced — the row is the only evidence |
| `kimi-k3.1-pro` | 1 048 576 | **accepted** | not enforced — the row is the only evidence |
| `deepseek-v4-pro` | 393 216 | **accepted** | not enforced — the row is the only evidence |
| `MiniMax/MiniMax-M3.1-Flash` | *(no row)* | — | card keeps the conservative 32 768 fallback |

Nothing needs to change for the three unenforced ids: their catalogue values are
at or below whatever the real ceiling is (no rejection), so declaring them is
safe. The probe cost a few tokens per accepted cell, nothing for the twelve
rejections.

## What this pass did not establish

- **Input caps for the new ids** (`qwen4-max`, `qwen3.8-27b`,
  `kimi-k3.1-pro`, `glm-5.2`, `deepseek-v4-pro`, `MiniMax/MiniMax-M3.1-Flash`):
  derived, not measured — see Method. `qwen4-max`'s derived request cap is
  `min(1 000 000, 991 808, 983 616) = 983 616`, which matches Alibaba's own
  documented "983 616 while thinking" exactly, so the request side needs no
  probe at all. The **Responses** side is the one number a probe could improve,
  and it is deliberately left alone: the card declares 767 220
  (`0.78 × 983 616`), 3 % under the 792 945 measured for the qwen3.8 generation,
  and the only way to raise it is one ~1.15 M-token truncated request priced at
  ~8 CNY (800k × 10 CNY/M). Operator decision on 2026-12-01: **keep it derived**.
  The same reasoning applies to the other five ids, whose request caps are
  estimates anyway.
- **The 10-reference editing limit.** `qwen-image-2.1*` accepts up to 10
  references and `wan2.7-image-pro` up to 9, but the `alibaba_image` tool's
  schema has carried a 3-reference cap since 2.5.x. Raising it is a contract and
  UI change, not a catalogue correction, so it is recorded in `docs/TODO.md`
  instead of being smuggled in here.
- **Region behaviour.** Everything above is Beijing. The shared international
  domain rejected this key (`401`), which is expected — CN and International
  keys do not cross-authenticate — so International prices and availability are
  still only checked at registration time, from whatever the user's own key
  lists.
