# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

## Database (Neon Postgres)

CardChart stores promotion history and alert subscribers in Postgres, hosted on
[Neon](https://neon.com)'s free plan. The schema lives in `api/_lib/schema.js`
and the API creates the tables automatically the first time it runs.

1. In Vercel, open the project → **Storage** → **Create Database** → **Neon**
   (free plan) and connect it to this project. Vercel adds `DATABASE_URL`.
2. For local dev, copy `DATABASE_URL` into a local `.env` (see `.env.example`).
3. Optional: `npm run db:migrate` creates the tables ahead of time.
4. The daily scrape runs in GitHub Actions (`.github/workflows/update-cards.yml`).
   Add the repo secrets `DATABASE_URL` and `VITE_GEMINI_API_KEY` (plus the
   optional `SMTP_*` ones for alert emails), then run it from the Actions tab.
   Locally: `npm run update-cards`.
