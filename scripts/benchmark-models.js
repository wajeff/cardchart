// Compares how consistent Gemini models are at extracting the same offers.
// Scrapes the card pages once, then asks each model the same question N
// times. Nothing is saved to the database and no emails are sent.
//
//   BENCH_MODELS=gemini-2.5-flash,gemini-3.8-flash BENCH_RUNS=8 npm run benchmark
import "dotenv/config";
import { appendFile } from "node:fs/promises";

if (!process.env.VITE_GEMINI_API_KEY) {
  console.error("VITE_GEMINI_API_KEY is not set.");
  process.exit(1);
}
process.env.GEMINI_LOG_RAW = "false";

const { scrapeCards } = await import("./scrape.ts");
const { geminiParse, EXTRACTION_PROMPT } = await import("../api/cron-update.js");

const models = (process.env.BENCH_MODELS || "gemini-2.5-flash,gemini-3.8-flash")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
const runs = Number(process.env.BENCH_RUNS || 8);
// Stay under the strictest free-tier limit seen (5 requests/minute).
const gapMs = Number(process.env.BENCH_GAP_MS || 13000);
const FIELDS = ["totalPoints", "totalSpendRequired", "promotionDurationMonths", "totalMembershipFee"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fmt = (v) => (v === undefined ? "-" : Number(v).toLocaleString("en-US"));

const offers = await scrapeCards();
const cards = [...offers.keys()];
console.log(`Scraped ${cards.length} cards: ${cards.join(", ")}`);

const results = {}; // model -> card -> [result per run]
const failures = {}; // model -> [error messages]

for (const model of models) {
  results[model] = Object.fromEntries(cards.map((c) => [c, []]));
  failures[model] = [];
  for (let run = 1; run <= runs; run++) {
    const started = Date.now();
    try {
      const parsed = await geminiParse(offers, EXTRACTION_PROMPT, model);
      for (const card of cards) results[model][card].push(parsed?.[card]);
      console.log(`${model} run ${run}/${runs}: ok in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (error) {
      const message = String(error?.message || error).slice(0, 200);
      failures[model].push(message);
      console.log(`${model} run ${run}/${runs}: FAILED ${message}`);
    }
    if (run < runs || model !== models.at(-1)) await sleep(gapMs);
  }
}

// For each model/card/field: the most common value and how often it appeared.
const lines = ["# Gemini consistency benchmark", "", `${runs} runs per model on the same scraped text.`, ""];
for (const model of models) {
  const ok = runs - failures[model].length;
  lines.push(`## ${model}`, "", `Successful runs: ${ok}/${runs}`, "");
  if (failures[model].length) lines.push(`Errors: ${[...new Set(failures[model])].join(" | ")}`, "");
  lines.push("| Card | Field | Most common | Agreement | All values seen |", "|---|---|---|---|---|");
  let agreeSum = 0;
  let agreeCount = 0;
  for (const card of cards) {
    const answers = results[model][card].filter(Boolean);
    for (const field of FIELDS) {
      const values = answers.map((a) => a[field]);
      if (!values.length) continue;
      const counts = new Map();
      for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
      const [mode, modeCount] = [...counts].sort((a, b) => b[1] - a[1])[0];
      const share = modeCount / values.length;
      agreeSum += share;
      agreeCount += 1;
      const seen = [...counts].map(([v, n]) => `${fmt(v)} (${n}x)`).join(", ");
      lines.push(`| ${card} | ${field} | ${fmt(mode)} | ${Math.round(share * 100)}% | ${seen} |`);
    }
  }
  const overall = agreeCount ? Math.round((agreeSum / agreeCount) * 100) : 0;
  lines.push("", `**Average agreement: ${overall}%**`, "");
}

const report = lines.join("\n");
console.log(`\n${report}`);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
