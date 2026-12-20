// Runs the daily card update (scrape -> Gemini parse -> save -> alert emails)
// from the command line. Used by the GitHub Actions workflow, and locally:
//   npm run update-cards
import "dotenv/config";

for (const name of ["DATABASE_URL", "VITE_GEMINI_API_KEY"]) {
  if (!process.env[name]) {
    console.error(`${name} is not set.`);
    process.exit(1);
  }
}

let statusCode = 200;
let result;
const res = {
  status(code) {
    statusCode = code;
    return res;
  },
  json(body) {
    result = body;
    console.log(JSON.stringify(body, null, 2));
    return res;
  },
};

// Imported after the checks above: the module builds its Gemini client on load.
const { default: handler } = await import("../api/cron-update.js");
await handler({}, res);
// Saved what it could, but fail the run so a broken card page gets noticed.
if (result?.missingCards?.length) {
  console.error(`Cards not scraped: ${result.missingCards.join(", ")}`);
  process.exit(1);
}
process.exit(statusCode >= 400 ? 1 : 0);
