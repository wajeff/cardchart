// Runs the daily card update (scrape -> Gemini parse -> save -> alert emails)
// from the command line. Used by the GitHub Actions workflow, and locally:
//   npm run update-cards
import "dotenv/config";
import handler from "../api/cron-update.js";

for (const name of ["DATABASE_URL", "VITE_GEMINI_API_KEY"]) {
  if (!process.env[name]) {
    console.error(`${name} is not set.`);
    process.exit(1);
  }
}

let statusCode = 200;
const res = {
  status(code) {
    statusCode = code;
    return res;
  },
  json(body) {
    console.log(JSON.stringify(body, null, 2));
    return res;
  },
};

await handler({}, res);
process.exit(statusCode >= 400 ? 1 : 0);
