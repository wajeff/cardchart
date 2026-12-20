// Daily card update. Run by .github/workflows/update-cards.yml via
// scripts/run-update.js (Vercel functions cannot launch the Playwright browser).

import { GoogleGenAI } from "@google/genai";
import { CARD_PAGES, scrapeCards } from "../scripts/scrape.ts";
import { sendPromotionAlertEmails } from "./_lib/alerts.js";
import { getLatestPromotion, insertPromotion } from "./_lib/db.js";

const EXTRACTION_PROMPT = `
Return ONLY a JSON object where each key is the same card key from Input JSON.
Each key must map to an object with:
- totalPoints (integer)
- totalSpendRequired (integer)
- promotionDurationMonths (integer)
- totalMembershipFee (number)

Please extract the following promotional information:
- totalPoints: Total bonus points offered in the promotion
- promotionDurationMonths: How many months the promotion lasts
- totalMembershipFee: Annual membership fee (IMPORTANT: Use exact amount with decimals, NOT 15588). Please note that if the
promotional length is >12, totalMembershipFee should be multiplied by the number of yearly fees user has to pay. i.e. promotional length is 17 months,
membershipfee total cost is multiplied by two.
- totalSpendRequired: Total spending required to earn all bonus points. Look for text similiar to : 'earn x points when you spend $x
' and its conditions. Once done, sum totalMembershipFee

Extract accurate values from the text. If a field is not mentioned, use 0.
`.trim();

const RETRY_EXTRACTION_PROMPT = `
You are retrying a previous extraction because one or more fields were returned as 0.

Return ONLY a JSON object with the same card keys as Input JSON.
Each key must map to:
- totalPoints (integer)
- totalSpendRequired (integer)
- promotionDurationMonths (integer)
- totalMembershipFee (number)

Important retry rule:
- Re-read the text carefully and avoid returning 0 unless the value is truly absent.
- If any value can be inferred from explicit offer text, return that value instead of 0.
- Keep the output schema exact.

Please extract:
- totalPoints: Total bonus points offered in the promotion.
- promotionDurationMonths: Total campaign duration to earn all bonuses.
- totalMembershipFee: Annual membership fee (exact amount, with decimals if present). If duration > 12 months, multiply annual fee by number of yearly fees required.
- totalSpendRequired: Total spend required to earn all bonus points, then add totalMembershipFee.

Extract accurate values from the text. Only use 0 when a field is genuinely not present.
`.trim();

const GEMINI_API_KEY = process.env.VITE_GEMINI_API_KEY;
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

// Gemini sometimes answers 503/429 when it's busy; retry a few times.
async function withRetry(fn, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const status = error?.status ?? error?.code;
      const retryable = [429, 500, 503].includes(Number(status)) || /UNAVAILABLE|overloaded|high demand/i.test(String(error?.message));
      if (!retryable || attempt >= attempts) throw error;
      const delayMs = 15000 * attempt;
      console.warn(`Gemini busy (attempt ${attempt}/${attempts}), retrying in ${delayMs / 1000}s`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function geminiParse(promotion, prompt) {
  let offersObject = '';
  if(promotion instanceof Map){
     offersObject = Object.fromEntries(promotion);
  }
  else{
    offersObject = promotion
  }

  const geminiResponse = await withRetry(() => ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: `Input JSON:
    ${JSON.stringify(offersObject)} ${prompt}`,
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: {
            totalPoints: { type: "integer" },
            totalSpendRequired: { type: "integer" },
            promotionDurationMonths: { type: "integer" },
            totalMembershipFee: { type: "number" },
          },
          required: [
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

  console.log(geminiResponse.text);
  const parsed = JSON.parse(geminiResponse.text);
  return parsed;
}

export default async function handler(req, res) {
  const offersMap = await scrapeCards();
  const missingCards = Object.keys(CARD_PAGES).filter((card) => !offersMap.has(card));
  if (offersMap.size === 0) {
    throw new Error("Could not scrape any card pages");
  }

  const parsedObject = await geminiParse(offersMap, EXTRACTION_PROMPT);
  console.log(parsedObject);
  if (!parsedObject || typeof parsedObject !== "object")
    throw new Error("geminiParse returned invalid object");

  const parsedMap = new Map(Object.entries(parsedObject));
  console.log(parsedMap);

  // Re-ask Gemini for every card that came back with a 0 field.
  const retryCards = [...parsedMap]
    .filter(([key, value]) => offersMap.has(key) && Object.values(value).some((v) => v === 0))
    .map(([key]) => key);

  if (retryCards.length) {
    const retryInput = Object.fromEntries(retryCards.map((card) => [card, offersMap.get(card)]));
    const parsedFixObject = await geminiParse(retryInput, RETRY_EXTRACTION_PROMPT);
    for (const card of retryCards) {
      if (parsedFixObject?.[card]) parsedMap.set(card, parsedFixObject[card]);
    }
  }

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
