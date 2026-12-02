# Cost and usage

## Gemini

**UNVERIFIED:** The repository does not establish Gemini free-tier eligibility, token quotas, request limits, or current prices. Account, region, model, and service terms may affect availability. Check current provider pricing and usage terms before relying on a free tier. No Gemini price or limit is stated here.

Google endpoint calls use Mastra's native Google adapter when the configured OpenAI-compatible base URL is Google's Generative Language endpoint. The repository's model usage log records token counts and an estimated cost only when the model catalog provides known prices; unknown pricing stays unknown.

## Tavily

**LIVE-capable / UNVERIFIED live usage:** Tavily powers `web_search`, `read_page`, and `crawl_site` when configured. Search, extraction, and crawl calls consume Tavily service usage. The repository does not declare or verify current free allowances, credits, request limits, or prices. Check current provider pricing and plan limits; this document does not state unverified amounts.

## Model usage tracking

**LIVE local accounting implementation:** On model usage events, `src/lib/server/runtime.ts` records the provider, model, input token count, output token count, and per-call `estimated_cost_usd` in SQLite's `model_usage` table (`src/lib/server/db.ts`). Cost is calculated from known per-million input/output rates in the model catalog by `src/lib/server/models.ts`; the displayed cost is explicitly an estimate. If pricing is absent or fallback model attribution is ambiguous, cost is stored/displayed as unknown rather than invented. This is application-side accounting and may differ from a provider invoice.

**MOCKED:** Usage persistence and unknown-price handling are tested locally. **UNVERIFIED:** The repository does not prove that provider-reported token counts or catalog prices match a live account's bill.
