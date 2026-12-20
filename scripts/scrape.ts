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

// Per-page cap after cleaning. Five pages at this size is ~50K tokens,
// well under Gemini's free-tier 250K tokens/minute.
const MAX_CHARS = 40000;

// Lines that are page chrome rather than offer content.
const NOISE_LINE = [
  /^slide \d+ of \d+$/i,
  /^(apply now|learn more|read now|book now|see more|show more|show less|close|secure|menu|search|sign in|log ?in|log ?out|skip to (main )?content|back to top|change province|compare cards?|quick compare|opens in a new (tab|window))$/i,
  /^(audio|video|image|icon|logo)$/i,
];

// Headings after which the page is FAQs, articles or links, not the offer.
const TAIL_HEADING =
  /^(frequently asked questions|faqs?|learning resources|related articles|you may also like|have a question\?.*|popular questions|find out more about our credit cards|explore (more|other) cards)$/i;

// Cleans page text before it goes to Gemini: drops empty, duplicate and
// chrome-only lines, and cuts the FAQ/article tail. Exported for tests.
export function sanitizePageText(text, maxChars = MAX_CHARS) {
  const seen = new Set();
  const kept = [];
  let length = 0;

  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line || !/[\p{L}\p{N}]/u.test(line)) continue;
    // Only cut the tail once some real content has been kept.
    if (TAIL_HEADING.test(line) && length > 1000) break;
    if (NOISE_LINE.some((re) => re.test(line))) continue;
    // Drop repeated sentences, but keep short values like "$139" that can
    // legitimately follow different labels.
    if (line.length > 20) {
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
    }
    kept.push(line);
    length += line.length + 1;
  }

  return kept.join("\n").slice(0, maxChars);
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function readPageText(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
  // Offer banners are often rendered client-side; give them time to appear.
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});

  // locator.innerText() works on pages whose CSP blocks page.evaluate (Amex).
  const main = page.locator("main").first();
  const root = (await main.count()) > 0 ? main : page.locator("body");
  const raw = await root.innerText({ timeout: 15000 });
  const text = sanitizePageText(raw);
  return { raw, text };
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
        const { raw, text } = await readPageText(page, url);
        if (text.length < 200) {
          throw new Error(`page text too short (${text.length} chars)`);
        }
        console.log(`Scraped ${card}: ${raw.length} chars raw, ${text.length} after cleaning`);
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
