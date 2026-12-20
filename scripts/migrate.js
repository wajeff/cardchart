// Creates the CardChart tables. The API also does this automatically on first
// use, so this is only needed to set up a database ahead of time:
//   npm run db:migrate
import "dotenv/config";
import { neon } from "@neondatabase/serverless";
import { SCHEMA_STATEMENTS } from "../api/_lib/schema.js";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set (add it to .env or your shell).");
  process.exit(1);
}

const sql = neon(process.env.DATABASE_URL);
for (const statement of SCHEMA_STATEMENTS) {
  await sql.query(statement);
}
console.log(`Applied ${SCHEMA_STATEMENTS.length} schema statements.`);
