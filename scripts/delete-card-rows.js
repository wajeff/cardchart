// Deletes saved promotion rows for one card. Used by the manual
// "Delete card rows" workflow. Rows are only deleted when CONFIRM matches
// the card name, and only the ids listed in ROW_IDS if any are given.
import { getSql } from "../api/_lib/db.js";

const card = (process.env.CARD || "").trim();
const confirm = (process.env.CONFIRM || "").trim();
const ids = (process.env.ROW_IDS || "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);

if (!card) throw new Error("CARD is required");
if (confirm !== card) throw new Error(`CONFIRM must be exactly "${card}"`);
if (ids.some((id) => !/^\d+$/.test(id))) throw new Error("ROW_IDS must be numbers");

const sql = getSql();
const before = await sql`
  SELECT id, scraped_at, total_points, total_spend_required,
         promotion_duration_months, total_membership_fee
  FROM promotions WHERE card = ${card} ORDER BY scraped_at`;
console.log(`Rows for ${card} before:`);
console.table(before);

const deleted = ids.length
  ? await sql`DELETE FROM promotions WHERE card = ${card} AND id = ANY(${ids.map(Number)}) RETURNING id`
  : await sql`DELETE FROM promotions WHERE card = ${card} RETURNING id`;
console.log(`Deleted ${deleted.length} row(s): ${deleted.map((r) => r.id).join(", ") || "none"}`);
