import { chromium } from "playwright";

// Each card's public product page. We grab the page's main text instead of
// specific elements: banks redesign these pages often, and Gemini (in
// api/cron-update.js) already extracts the numbers from free text.
export const CARD_PAGES = {
  amex_cobalt: "https://www.americanexpress.com/en-ca/credit-cards/cobalt-card/",
  amex_platinum:
    "https://www.americanexpress.com/en-ca/charge-cards/the-platinum-card/",
  amex_gold:
    "https://www.americanexpress.com/en-ca/credit-cards/gold-rewards-card/",
  td_first_class:
    "https://www.td.com/ca/en/personal-banking/products/credit-cards/travel-rewards/first-class-travel-visa-infinite-card",
  scotia_visa_infinite_privilege:
    "https://www.scotiabank.com/ca/en/personal/credit-cards/visa/passport-infinite-privilege-card.html",
};

const MAX_CHARS = 15000;

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function readPageText(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  // Offer banners are often rendered client-side; give them time to appear.
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});

  // locator.innerText() works on pages whose CSP blocks page.evaluate (Amex).
  const main = page.locator("main").first();
  const root = (await main.count()) > 0 ? main : page.locator("body");
  const text = await root.innerText({ timeout: 15000 });

  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, MAX_CHARS);
}

// Returns Map<cardKey, pageText>. A card whose page fails to load is logged
// and left out, so one broken page doesn't stop the others.
export async function scrapeCards(cards = CARD_PAGES) {
  const map = new Map();
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: USER_AGENT,
    locale: "en-CA",
    // Amex pages ship a CSP that blocks script evaluation from automation.
    bypassCSP: true,
  });
  const page = await context.newPage();

  try {
    for (const [card, url] of Object.entries(cards)) {
      try {
        const text = await readPageText(page, url);
        if (text.length < 200) {
          throw new Error(`page text too short (${text.length} chars)`);
        }
        console.log(`Scraped ${card}: ${text.length} chars`);
        map.set(card, text);
      } catch (error) {
        console.error(`Failed to scrape ${card}: ${error.message}`);
      }
    }
  } finally {
    await browser.close();
  }

  return map;
}
