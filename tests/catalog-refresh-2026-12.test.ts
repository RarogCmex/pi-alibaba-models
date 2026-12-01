// The 2026-12-01 catalogue refresh, pinned.
//
// A live re-read of the Cloud listing on the bound Beijing workspace domain
// (`llm-…cn-beijing.maas.aliyuncs.com`) found 110 text-generation rows, 44
// image-generation rows and 192 compatible-mode ids, and it disagreed with the
// built-in tables in four places. Each case below is one of those disagreements
// plus the decision taken — the point of the file is that a later edit cannot
// quietly undo a measurement.
//
// Evidence: docs/notes/2026-12-01-live-catalog-inventory.md

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  EXCLUDED_CHAT_IDS,
  buildCloudModels,
  cloudCacheKind,
  inferContextWindow,
  inferOpenAIMaxTokens,
  isExcludedChatId,
  isReasoningModel,
  isVisionModel,
  NON_CHAT_ID,
  resolveCloudApi,
  supportsCloudResponses,
  thinkingConfigFor,
} from "../extensions/alibaba.ts";
import {
  ALIBABA_IMAGE_PARAMETERS,
  DEFAULT_IMAGE_MODEL,
  curatedImageInput,
  filterCuratedImageModels,
  isEditOnlyImageModel,
  isImageEditModel,
  pickImageModel,
} from "../extensions/image.ts";
import { parseCatalogPrices } from "../extensions/prices.ts";
import { resolveWarmSettings } from "../extensions/cache-warm.ts";
import { pickSidecarModel, responsesToolsAllowed } from "../extensions/sidecar.ts";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

const chat = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  reasoning: false,
  input: ["text" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_000_000,
  maxTokens: 0,
  ...over,
}) as Extract<ProviderModelConfig, { type?: "chat" }>;

describe("qwen4-max — the flagship the tables did not know", () => {
  it("serves the Responses endpoint instead of falling back to Completions", () => {
    // Before this pass `qwen4-max` matched no family row, so `responsesCapable`
    // was undefined and the *default* Cloud format silently re-routed the
    // flagship to Chat Completions. Alibaba's Responses reference lists
    // `qwen4-max` first among supported models (2026-11-30 revision).
    assert.equal(supportsCloudResponses("qwen4-max"), true);
    assert.equal(resolveCloudApi("qwen4-max", "openai-responses"), "openai-responses");
  });

  it("declares only the three documented effort tiers, with a working off switch", () => {
    // Docs: low / high / xhigh, with minimal→low, medium/high→high, max→xhigh
    // and `none` switching thinking off. Hiding the coerced levels routes pi's
    // clamp onto exactly the documented value.
    const completions = thinkingConfigFor("qwen4-max", "openai-completions");
    assert.deepEqual(completions?.thinkingLevelMap, {
      off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh", max: null,
    });
    const responses = thinkingConfigFor("qwen4-max", "openai-responses");
    assert.deepEqual(responses?.thinkingLevelMap, completions?.thinkingLevelMap);
  });

  it("is a reasoning, vision-capable 1M model on the catalogue-less path too", () => {
    // The compatible-mode listing carries no `model_info`, so everything a card
    // declares has to come from the id there.
    assert.equal(isReasoningModel("qwen4-max"), true);
    assert.equal(isVisionModel("qwen4-max"), true);
    assert.equal(inferContextWindow("qwen4-max"), 1_048_576);
    // Non-thinking ceiling: 262 144 is the thinking figure and a card cannot
    // say "unless the level is off", so the always-legal number is declared.
    assert.equal(inferOpenAIMaxTokens("qwen4-max"), 131_072);
  });

  it("keeps the catalogue's own output ceiling when a row exists", () => {
    // resolveOutputCap folds reasoning_max_output_tokens in; 131 072 (the
    // non-thinking ceiling) is the lower of the two, so the card carries it.
    const [card] = buildCloudModels([chat("qwen4-max", { maxTokens: 131_072 })], {
      domain: "dashscope.example",
      fmt: "openai-responses",
    });
    assert.equal(card.maxTokens, 131_072);
    assert.equal(card.api, "openai-responses");
  });
});

describe("vendor-namespaced ids — no thinking control is declared", () => {
  it("stops treating `deepseek`/`glm`/`minimax` substrings as a capability claim", () => {
    // These used to be reasoning *by accident* through REASONING_HEURISTIC,
    // which sent pi's level into a vendor parameter that does not exist: the
    // M3.1-Flash answers 400 to `reasoning_effort: "none"`, M3 rejects
    // `reasoning_effort` entirely, and ZHIPU/GLM-5.3* accepts only low/high/max.
    for (const id of [
      "MiniMax/MiniMax-M3.1-Flash",
      "MiniMax/MiniMax-M3",
      "MiniMax/MiniMax-M2.7",
      "ZHIPU/GLM-5.3",
      "ZHIPU/GLM-5.3-FlashX",
      "ZHIPU/GLM-5.1",
      "kimi/kimi-k3.1-pro",
      "vanchin/deepseek-v4-pro",
      "siliconflow/deepseek-v3.2",
      "stepfun/step-5",
      "xiaomi/mimo-v2.6-pro-ultraspeed",
      "Xing/Xing4.1-Preview",
      "unisound/unisound-u2",
      "antdigital/Ling-3.1-flash",
    ]) {
      assert.equal(isReasoningModel(id), false, id);
      assert.equal(thinkingConfigFor(id, "openai-completions"), undefined, id);
    }
  });

  it("keeps the direct-supply ids on their own rows", () => {
    // The same vendor without a namespace keeps the DashScope-supplied row.
    assert.equal(isReasoningModel("MiniMax-M2.5"), true);
    assert.equal(thinkingConfigFor("MiniMax-M2.5", "openai-completions")?.thinkingLevelMap.off, null);
    assert.equal(isReasoningModel("glm-5.3"), true);
    assert.equal(isReasoningModel("deepseek-v4-pro"), true);
  });

  it("leaves them off the Responses endpoint, which they do not serve", () => {
    // Alibaba's Responses reference names `glm-5.3`, `glm-5.2`, `kimi-k3` and
    // `kimi-k3.1-pro` — never the namespaced ids.
    assert.equal(supportsCloudResponses("MINIMAX/MiniMax-M3.1-Flash".toLowerCase()), false);
    assert.equal(resolveCloudApi("ZHIPU/GLM-5.3", "openai-responses"), "openai-completions");
    assert.equal(resolveCloudApi("glm-5.3", "openai-responses"), "openai-responses");
    assert.equal(resolveCloudApi("kimi-k3.1-pro", "openai-responses"), "openai-responses");
  });
});

describe("deliberate exclusions — `known` means decided", () => {
  it("drops the task models whose catalogue row has no output price", () => {
    for (const id of ["decision-model", "decision-model-preview", "tongyi-intent-detect-v3", "tongyi-xiaomi-analysis-pro", "gui-plus"]) {
      assert.equal(isExcludedChatId(id), true, id);
      assert.equal(EXCLUDED_CHAT_IDS.has(id), true, id);
    }
  });

  it("drops the non-chat modalities the old pattern missed", () => {
    for (const id of ["qwen3.5-ocr", "MiniMax/speech-2.8-hd", "MiniMax/speech-02-turbo", "qwen3-s2s-flash-realtime-2025-09-22"]) {
      assert.equal(NON_CHAT_ID.test(id), true, id);
    }
  });

  it("keeps every chat model the listing actually serves", () => {
    for (const id of [
      "qwen4-max",
      "qwen3.8-max-0902",
      "qwen3.8-27b",
      "qwen3.5-35b-a3b",
      "qwen-plus",
      "qwen-long",
      "glm-5.3-prime",
      "kimi-k3.1-pro",
      "deepseek-v4.1-flash-1017",
      "MiniMax/MiniMax-M3.1-Flash",
      "stepfun/step-5",
      "qwen3-max",
    ]) {
      assert.equal(isExcludedChatId(id), false, id);
    }
  });
});

describe("image catalogue — 2026-12-01 listing", () => {
  it("keeps the Qwen-Image 2.1 pair and the Wan 2.7/2.6 editors", () => {
    const rows = [
      "qwen-image-3.0-pro",
      "qwen-image-2.1-pro",
      "qwen-image-2.1-turbo",
      "qwen-image-2.0-pro",
      "wan2.7-image",
      "wan2.6-image",
      "qwen-mt-image", // a translation model — not prompt-driven generation
      "vidu/vidu-image_reference2image", // third-party
    ].map((id) => ({ id }));
    assert.deepEqual(
      filterCuratedImageModels(rows).map((r) => r.id),
      ["qwen-image-3.0-pro", "qwen-image-2.1-pro", "qwen-image-2.1-turbo", "qwen-image-2.0-pro", "wan2.7-image", "wan2.6-image"],
    );
  });

  it("still accepts the retired ids for regions that serve them", () => {
    const rows = [{ id: "qwen-image-plus" }, { id: "qwen-image-edit-max" }];
    assert.deepEqual(filterCuratedImageModels(rows).map((r) => r.id), ["qwen-image-plus", "qwen-image-edit-max"]);
  });

  it("treats the 2.1 and Wan 2.7 models as generators that can also edit", () => {
    for (const id of ["qwen-image-2.1-pro", "qwen-image-2.1-turbo", "wan2.7-image-pro", "wan2.7-image", "wan2.6-image"]) {
      assert.equal(isImageEditModel(id), true, id);
      assert.equal(isEditOnlyImageModel(id), false, id);
      assert.deepEqual(curatedImageInput(id), ["text", "image"], id);
    }
    // The retirable edit-only trio is unchanged where it is still served.
    assert.equal(isEditOnlyImageModel("qwen-image-edit-max"), true);
  });

  it("names a default the living catalogue contains", () => {
    assert.equal(DEFAULT_IMAGE_MODEL, "qwen-image-3.0-pro");
    assert.equal(pickImageModel({ catalogIds: ["qwen-image-3.0-pro", "z-image-turbo"] }), "qwen-image-3.0-pro");
    // The tool schema still describes the reference contract in the same terms.
    assert.match(String(ALIBABA_IMAGE_PARAMETERS.properties.model.description), /qwen-image-3\.0/);
  });
});

describe("prices — the 1-hour cache-creation row", () => {
  const rows = [
    {
      range_name: "Default",
      prices: [
        { type: "input_token", price: "10", price_unit: "元/百万Token" },
        { type: "output_token", price: "30", price_unit: "元/百万Token" },
        { type: "input_token_cache_read", price: "0.5", price_unit: "元/百万Token" },
        { type: "input_token_cache_creation_1h", price: "12.5", price_unit: "元/百万Token" },
      ],
    },
  ];

  it("falls back to the 1h creation row when no 5m row exists", () => {
    // `qwen4-max` and `kimi-k3.1-pro` publish both; a model publishing only the
    // 1h row used to be declared with `cacheWrite: 0` next to a cache *read*
    // price, which under-reports every miss.
    const p = parseCatalogPrices(rows);
    assert.equal(p.explicitRead, 0.5);
    assert.equal(p.explicitWrite, 12.5);
    assert.equal(p.explicitCache, true);
  });

  it("still prefers the 5m row when both are published", () => {
    const both = [{
      range_name: "Default",
      prices: [
        { type: "input_token", price: "10", price_unit: "元/百万Token" },
        { type: "input_token_cache_read", price: "0.5", price_unit: "元/百万Token" },
        { type: "input_token_cache_creation_5m", price: "12.5", price_unit: "元/百万Token" },
        { type: "input_token_cache_creation_1h", price: "20", price_unit: "元/百万Token" },
      ],
    }];
    assert.equal(parseCatalogPrices(both).explicitWrite, 12.5);
  });
});

describe("MiniMax-M2.5 — the level that collides with its own ceiling", () => {
  it("hides `medium`, which the endpoint rejects at the model's full ceiling", () => {
    // Measured 2026-12-01: `max_completion_tokens: 32768` + `enable_thinking: true`
    // + `reasoning_effort: "medium"` answers
    // `400 invalid_parameter_error: max_completion_tokens [32768] must be greater
    // than thinking_budget [32768]`, because DashScope maps MiniMax's `medium` to
    // a budget equal to the whole ceiling. `low`, `high` and `xhigh` answer 200 on
    // the identical payload; `qwen-plus` at the same 32 768 ceiling is unaffected.
    // pi's upward clamp turns a request for `medium` into `high`, which works.
    assert.deepEqual(thinkingConfigFor("MiniMax-M2.5", "openai-completions")?.thinkingLevelMap, {
      off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: "xhigh", max: null,
    });
  });

  it("keeps the other ceilings that share the level budgets unaffected", () => {
    // The same probe on the models whose ceiling is also 32 768 answered 200, so
    // the fix stays scoped to the MiniMax family instead of hiding `medium`
    // everywhere a card is small.
    assert.equal(thinkingConfigFor("qwen-plus", "openai-completions")?.thinkingLevelMap.medium, "medium");
    assert.equal(thinkingConfigFor("qwen-flash", "openai-completions")?.thinkingLevelMap.medium, "medium");
  });
});

describe("sidecar — built-in tools on the Qwen 4 line", () => {
  it("lets qwen4-max run the Responses built-in tools", () => {
    assert.equal(responsesToolsAllowed("qwen4-max"), true);
    assert.equal(responsesToolsAllowed("qwen3.8-27b"), true);
    assert.deepEqual(pickSidecarModel({ preferred: "qwen4-max", catalogIds: [], action: "research" }), {
      id: "qwen4-max",
      transport: "responses",
    });
  });

  it("keeps non-Qwen ids out, as before", () => {
    assert.equal(responsesToolsAllowed("deepseek-v4-pro"), false);
    assert.equal(responsesToolsAllowed("glm-5.3"), false);
  });

  it("picks a Qwen Flash/Plus over the flagship for a cheap search", () => {
    const picked = pickSidecarModel({ catalogIds: ["qwen4-max", "qwen3.8-flash"], action: "search" });
    assert.deepEqual(picked, { id: "qwen3.8-flash", transport: "responses" });
  });
});

describe("cache kind — which store a model's prompt cache lives in", () => {
  const catalogEntry = (prices: Record<string, unknown>) =>
    new Map([["m", { prices } as never]]);

  it("reads the price rows: explicit pair vs implicit-only vs none", () => {
    // The kind decides the warm interval, and the two lifetimes differ
    // (explicit: alive at 4 min, gone at 6; implicit: still hitting at 12).
    const explicit = new Map([["m", { prices: {
      input: 12, output: 48, implicitRead: 0, explicitRead: 1, explicitWrite: 15, explicitCache: true,
    } } as never]]);
    const implicit = new Map([["m", { prices: {
      input: 12, output: 24, implicitRead: 1.2, explicitRead: 0, explicitWrite: 0, explicitCache: false,
    } } as never]]);
    const none = new Map([["m", { prices: {
      input: 4, output: 16, implicitRead: 0, explicitRead: 0, explicitWrite: 0, explicitCache: false,
    } } as never]]);
    assert.equal(cloudCacheKind("m", explicit), "explicit");
    assert.equal(cloudCacheKind("m", implicit), "implicit");
    assert.equal(cloudCacheKind("m", none), "none");
    assert.ok(catalogEntry({}));
  });

  it("collapses an unknown kind to the short interval instead of guessing", () => {
    // No catalog rows (compatible-mode boot, login seed): the family table says
    // whether the family caches at all, not which store — so the safe short
    // interval wins, because over-warming costs quota and under-warming costs a
    // full-price rewrite.
    const empty = new Map();
    assert.equal(cloudCacheKind("qwen3.8-max", empty), "explicit"); // family caches
    assert.equal(cloudCacheKind("qwen3-30b-a3b", empty), "none"); // no cache documented
    assert.equal(cloudCacheKind("glm-5.3", empty), "explicit"); // unknown store → short
  });

  it("declares the per-kind TTL on the card in mode pi", () => {
    // pi's warmer schedules at 0.9 x ttl, so the declaration is the interval
    // divided by 0.9: 216 s explicit → 240 s, 480 s implicit → 534 s.
    const warm = { ...resolveWarmSettings({}), mode: "pi" as const };
    const implicitCatalog = new Map([["glm-5.3", { prices: {
      input: 12, output: 24, implicitRead: 1.2, explicitRead: 0, explicitWrite: 0, explicitCache: false,
    } } as never]]);
    const explicitCatalog = new Map([["qwen3.8-max", { prices: {
      input: 12, output: 48, implicitRead: 0.5, explicitRead: 1, explicitWrite: 15, explicitCache: true,
    } } as never]]);
    const [implicitCard] = buildCloudModels([chat("glm-5.3")], {
      domain: "dashscope.example", fmt: "openai-completions", warm, catalog: implicitCatalog,
    });
    const [explicitCard] = buildCloudModels([chat("qwen3.8-max")], {
      domain: "dashscope.example", fmt: "openai-responses", warm, catalog: explicitCatalog,
    });
    assert.deepEqual(implicitCard.promptCache, { short: 534 });
    assert.deepEqual(explicitCard.promptCache, { short: 240 });
  });
});
