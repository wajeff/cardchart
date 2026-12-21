// Daily card update. Run by .github/workflows/update-cards.yml via
// scripts/run-update.js (Vercel functions cannot launch the Playwright browser).

import { GoogleGenAI } from "@google/genai";
import { CARD_PAGES, scrapeCards } from "../scripts/scrape.ts";
import { sendPromotionAlertEmails } from "./_lib/alerts.js";
import { getLatestPromotion, insertPromotion } from "./_lib/db.js";

export const EXTRACTION_PROMPT = `
You are extracting credit card welcome-offer terms from the text of each
card's official product page. Input is a JSON object: card key -> page text.

Return ONLY a JSON object with the same card keys. For each card:

- tiers: every welcome-bonus tier, in order, each with
    points (integer), spendThreshold (dollars, 0 if none),
    withinMonths (integer, 0 if not stated), cumulative (true if the
    threshold counts spend from earlier tiers, false if it is additional)
- totalPoints: sum of points across all tiers. Ignore ongoing earn
  rates (e.g. "5x points on groceries") and "up to $X in value" claims.
- totalSpendRequired: the minimum total spend to unlock every tier.
  Add thresholds that are additional; for cumulative thresholds use the
  largest one. NEVER include fees in this number.
- promotionDurationMonths: months from account opening until the last
  tier can be earned.
- totalMembershipFee: card fees paid during that period. Monthly fee x
  months, or annual fee x number of annual fees charged (a 14-month
  offer means 2 annual fees). Ignore fee rebates that need another
  product (e.g. a bank account package). Use the primary card fee only,
  not additional cardholders.

Use exact numbers from the text. Use 0 only when a value truly is not
stated. Do not guess.
`.trim();

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
// Tried in order when the main model is still busy after its retries.
// gemini-2.5-flash runs on a separate free-tier quota (500 requests/day).
const GEMINI_FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODELS ?? "gemini-2.5-flash")
  .split(",")
  .map((m) => m.trim())
  .filter((m) => m && m !== GEMINI_MODEL);

const GEMINI_API_KEY = process.env.VITE_GEMINI_API_KEY;
// Give up on a hung request after 2 minutes so withRetry can try again,
// instead of waiting for Node's 5-minute headers timeout to crash the job.
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY, httpOptions: { timeout: 120000 } });

// Gemini sometimes answers 503/429 when it's busy, or the connection hangs
// or drops; retry a few times.
async function withRetry(fn, attempts = 6) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const status = error?.status ?? error?.code;
      const message = `${error?.message ?? ""} ${error?.cause?.code ?? ""} ${error?.name ?? ""}`;
      const retryable =
        [429, 500, 503, 504].includes(Number(status)) ||
        /UNAVAILABLE|overloaded|high demand|fetch failed|timeout|timed out|aborted|ECONNRESET|UND_ERR/i.test(message);
      if (!retryable || attempt >= attempts) throw error;
      // 30s, 60s, 2m, 4m, 8m: the nightly job isn't in a hurry, and Gemini's
      // free tier can stay "high demand" for several minutes.
      const delayMs = 30000 * 2 ** (attempt - 1);
      console.warn(`Gemini busy or unreachable (attempt ${attempt}/${attempts}: ${String(error?.message).slice(0, 120)}), retrying in ${delayMs / 1000}s`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function geminiParse(promotion, prompt, model = GEMINI_MODEL) {
  let offersObject = '';
  if(promotion instanceof Map){
     offersObject = Object.fromEntries(promotion);
  }
  else{
    offersObject = promotion
  }

  const geminiResponse = await withRetry(() => ai.models.generateContent({
    model,
    contents: `Input JSON:
    ${JSON.stringify(offersObject)} ${prompt}`,
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: {
            tiers: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  points: { type: "integer" },
                  spendThreshold: { type: "number" },
                  withinMonths: { type: "integer" },
                  cumulative: { type: "boolean" },
                },
                required: ["points", "spendThreshold", "withinMonths", "cumulative"],
                additionalProperties: false,
              },
            },
            totalPoints: { type: "integer" },
            totalSpendRequired: { type: "integer" },
            promotionDurationMonths: { type: "integer" },
            totalMembershipFee: { type: "number" },
          },
          required: [
            "tiers",
            "totalPoints",
            "totalSpendRequired",
            "promotionDurationMonths",
            "totalMembershipFee",
          ],
          additionalProperties: false,
        },
      },
    },
  }));

  if (process.env.GEMINI_LOG_RAW !== "false") console.log(geminiResponse.text);
  const parsed = JSON.parse(geminiResponse.text);
  return parsed;
}

export default async function handler(req, res) {
  const offersMap = await scrapeCards();
  const missingCards = Object.keys(CARD_PAGES).filter((card) => !offersMap.has(card));
  if (offersMap.size === 0) {
    throw new Error("Could not scrape any card pages");
  }

  let parsedObject;
  const models = [GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS];
  for (const [index, model] of models.entries()) {
    try {
      parsedObject = await geminiParse(offersMap, EXTRACTION_PROMPT, model);
      console.log(`Extracted with ${model}`);
      break;
    } catch (error) {
      if (index === models.length - 1) throw error;
      console.warn(`${model} failed (${String(error?.message).slice(0, 120)}); falling back to ${models[index + 1]}`);
    }
  }
  console.log(parsedObject);
  if (!parsedObject || typeof parsedObject !== "object")
    throw new Error("geminiParse returned invalid object");

  // Keep only the four saved fields; tiers are logged so each total can be checked.
  const toPromotion = ({ tiers, ...promotion }) => promotion;
  for (const [card, value] of Object.entries(parsedObject)) {
    console.log(`${card} tiers: ${JSON.stringify(value?.tiers ?? [])}`);
  }
  const parsedMap = new Map(
    Object.entries(parsedObject).map(([card, value]) => [card, toPromotion(value)]),
  );
  console.log(parsedMap);

  const promotionChanges = [];

  for (const [key, value] of parsedMap) {
    // Postgres stores the fee with 2 decimals; round first so the
    // "unchanged since last run" comparison below stays exact.
    const newData = {
      ...value,
      totalMembershipFee: Math.round(Number(value.totalMembershipFee) * 100) / 100,
    };
    const latestData = await getLatestPromotion(key);
    const isSame =
      latestData &&
      newData &&
      latestData.totalPoints === newData.totalPoints &&
      latestData.totalSpendRequired === newData.totalSpendRequired &&
      latestData.promotionDurationMonths === newData.promotionDurationMonths &&
      latestData.totalMembershipFee === newData.totalMembershipFee;

    if (!isSame) {
      await insertPromotion(key, newData);
      promotionChanges.push({
        card: key,
        ...newData,
      });
    }
  }

  const alertEmailResult = await sendPromotionAlertEmails(promotionChanges);

  return res.status(200).json({
    ok: true,
    changesDetected: promotionChanges.length,
    missingCards,
    alertEmailResult,
  });
}
