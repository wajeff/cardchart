import { getCardHistory } from "./_lib/db.js";

export default async function handler(req, res) {
  try {
    const { card } = req.query;
    if (!card) return res.status(400).json({ error: "Missing card" });

    const results = await getCardHistory(String(card));

    // The data changes at most once a day (the daily scrape), so let Vercel's
    // CDN serve it. Visitors then skip the function and database cold starts;
    // after an hour the CDN serves the cached copy while it refreshes it in
    // the background. Every deploy clears this cache.
    res.setHeader(
      "Cache-Control",
      "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
    );
    return res.status(200).json(results);
  } catch (error) {
    console.error("API error:", error);
    return res.status(500).json({ error: "Could not load card data." });
  }
}
