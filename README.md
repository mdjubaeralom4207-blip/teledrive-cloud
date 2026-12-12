# TeleDrive Cloud

Unlimited cloud storage, 2 GB chunked uploads, zero-wait Telegram channel importing, and HTTP 206 seekable 4K video streaming powered by **Telegram MTProto**, **Turso (libSQL)**, **Brevo**, and **React + Tailwind CSS**.

## Local Development & Running

1. Install dependencies for both backend and frontend:
   ```bash
   npm run install:all
   ```
2. Ensure `.env` is configured (see `.env.example`).
3. Build the frontend:
   ```bash
   npm run build
   ```
4. Start the full-stack server:
   ```bash
   npm start
   ```
5. Open **http://localhost:7860** in your browser.

---

## Deploying 100% Free to Render (No Credit Card Required)

This repository includes a [`render.yaml`](./render.yaml) Blueprint for 1-click configuration on Render's Free tier:

1. Sign up or log in at **[render.com](https://render.com)** using GitHub (no credit card required).
2. Click **New + → Blueprint** (or **Web Service**), connect your `teledrive-cloud` repository, and select the **Free (\$0/month)** plan.
   - If creating a manual Web Service instead of a Blueprint:
     - **Runtime:** `Node`
     - **Build Command:** `npm run install:all && npm run build`
     - **Start Command:** `npm start`
3. Add your 8 secret environment variables from `.env`:
   - `TELEGRAM_API_ID`
   - `TELEGRAM_API_HASH`
   - `TELEGRAM_CHANNEL_ID`
   - `TELEGRAM_OWNER_ID`
   - `BREVO_API_KEY`
   - `BREVO_SENDER_EMAIL`
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`
   - `NODE_ENV` = `production`
4. After deployment finishes and Render shows your `https://....onrender.com` URL, add one more environment variable:
   - `APP_URL` = `https://your-app-name.onrender.com`
5. Open your live site, create/verify your account, and link your Telegram account under **Account Settings → Telegram Integration**.
6. *(Optional)* Add `https://your-app-name.onrender.com/api/health` to **UptimeRobot** or **cron-job.org** (free) every 10–14 minutes to prevent Render's 15-minute idle sleep.

---

## Deploying 100% Free to Vercel (Zero-Bandwidth Direct Browser MTProto)

TeleDrive Cloud supports **Direct Browser ↔ Telegram MTProto** over secure WebSockets (`wss://*.web.telegram.org`) paired with a Service Worker HTTP 206 streaming bridge (`/tg-stream/*` & `/tg-download/*`). File uploads, downloads, 4K video streaming, channel syncing, and deletions go **directly between the user's browser and Telegram**, so the Vercel serverless backend only handles lightweight auth, folder, and Turso metadata APIs (~0 file bandwidth).

1. Sign up or log in at **[vercel.com](https://vercel.com)** with GitHub (no credit card required).
2. Click **Add New → Project** and import your `teledrive-cloud` repository (Vercel automatically reads [`vercel.json`](./vercel.json)).
3. Add these Environment Variables from your `.env` under **Project Settings → Environment Variables**:
   - `NODE_ENV` = `production`
   - `APP_URL` = `https://your-project.vercel.app` (update after first deploy & redeploy)
   - `TELEGRAM_API_ID`
   - `TELEGRAM_API_HASH`
   - `TELEGRAM_CHANNEL_ID`
   - `TELEGRAM_OWNER_ID`
   - `BREVO_API_KEY`
   - `BREVO_SENDER_EMAIL`
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`
   - `JWT_SECRET` (optional, recommended)
   - `SESSION_ENC_KEY` (optional, recommended 32+ chars)
4. Click **Deploy** — your existing Turso data and Telegram sessions work immediately with zero sleep and 100 GB/month static/API allowance.
