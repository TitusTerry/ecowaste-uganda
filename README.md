# EcoWaste Uganda

A full-stack waste collection platform built for Kampala: residents book pickups
priced in UGX and pay by **MTN Mobile Money** or **Airtel Money**, drivers work
assigned stops zone-by-zone, and admins run the whole operation from a single
command center — all mapped to KCCA's five administrative divisions
(Kampala Central, Nakawa, Kawempe, Makindye, Rubaga).

## What's inside

| File | Purpose |
|---|---|
| `login.html` | Public entry point — sign in or register (resident / driver) |
| `home.html` | Resident portal — book pickups, pay by Mobile Money, live tracking, history |
| `driver.html` | Driver field portal — assigned stops, status toggle, live location share |
| `admin.html` | Admin command center — analytics, fleet, zones, customers, payments |
| `assets/theme.css` | Shared design system (colors, type, components) |
| `assets/app.js` | Shared client runtime (API calls, zone/category data, auth, toasts) |
| `server.js` | Express + Socket.io composition root |
| `models.js` | Mongoose schemas (`User`, `Driver`, `Pickup`, `MomoTransaction`) |
| `server/config.js` | Environment-backed runtime configuration |
| `server/middleware/auth.js` | JWT authentication and role guards |
| `server/pricing.js` | Server-side waste pricing catalog and calculator |
| `server/routes/payments.js` | Mobile Money initiation and status endpoints |
| `server/services/mobile-money.js` | MTN/Airtel provider adapters and local simulation |
| `server/services/notifications.js` | Email, webhook, and audit notification services |
| `seed.js` | Demo data generator |

## Getting started

```bash
npm install
cp .env.example .env      # fill in MongoDB URI, JWT secret, and optional provider keys
npm run seed               # creates demo admin, residents, drivers, bookings
npm start                  # http://localhost:5000
```

The server loads `.env` by default. If you are using the open `.env1` file,
select it explicitly before starting the server:

```powershell
$env:ENV_FILE = '.env1'
npm.cmd start
```

For production, set `NODE_ENV=production`, provide a strong `JWT_SECRET`, and
set `ALLOWED_ORIGINS` to the exact HTTPS domain serving the web app. The API
rejects other browser origins and limits JSON request bodies to 1 MB.

Then open `login.html` (e.g. via `npx serve .` or any static file server) —
on `localhost` it automatically talks to `http://localhost:5000/api`. In
production, serve the HTML files from the same origin as the API and it will
call `/api` on that origin automatically (see `API_BASE` in `assets/app.js`).

### Demo accounts (after `npm run seed`)

| Role | Username | Password |
|---|---|---|
| Admin | `admin` | `admin123` |
| Resident | `gnakato` (or any seeded resident) | `resident123` |
| Driver | `jssemwogerere` (or any seeded driver) | `driver123` |

## Waste categories & pricing (UGX)

| Category | Price | Notes |
|---|---|---|
| General Household Waste | 15,000 / pickup (up to 20kg) | +500/kg beyond that |
| Organic / Market Waste | 10,000 / pickup (up to 30kg) | Routed to composting partners |
| PET Plastics & Recyclables | **Pays the resident** 200/kg (min 5kg) | Settled via Mobile Money on completion |
| E-Waste / Hazardous | 45,000 / pickup | Requires a NEMA permit number |
| Bulky & Construction Debris | 60,000 / truckload | Flatbed dispatch |

Pricing lives in one place server-side (`CATEGORY_PRICING` in `server/pricing.js`) and
is mirrored on the client (`WASTE_CATEGORIES` in `assets/app.js`) for instant
UI feedback — the server always recalculates and is the source of truth.

## Going live with real Mobile Money

The `/api/momo/initiate` and `/api/momo/status/:reference` endpoints use the
local simulator by default (≈92% approval, 2.5–4.5s), so the product is
demoable without telco credentials. To accept real payments:

1. Register for MTN MoMo Collections (`https://momodeveloper.mtn.com`) and
   Airtel Money OpenAPI Collections (`https://developers.airtel.africa`).
2. Fill in the corresponding keys in `.env` (see `.env.example`).
3. Set `PAYMENT_MODE=live` and use the sandbox base URLs until provider testing
  is complete. Provider calls and status mapping are isolated in
  `server/services/mobile-money.js`; the frontend contract stays the same.

`PAYMENT_ACCOUNT_PHONE` is informational and documents the approved settlement
wallet. Customer collections settle to the merchant account attached to the
provider credentials; the number cannot be changed from the client app. To
receive money on an admin number, register that number as the business/merchant
wallet with MTN or Airtel and use its issued credentials.

Incomplete live credentials automatically fall back to simulation for local
development.

## Architecture notes

- **One login collection.** `User` holds every account (resident, admin,
  driver) with bcrypt-hashed passwords and JWT sessions. Driver-only
  operational data (truck, KCCA zone, NEMA license, live GPS) lives in a
  linked `Driver` profile (`Driver.userId → User._id`), and `Pickup.driverId`
  always points at the driver's `User._id` — so the same identifier works
  across login, booking assignment, and the driver's own "my stops" query.
- **Live tracking** uses Socket.io: the driver app calls
  `navigator.geolocation.watchPosition` (falling back to a gentle simulated
  walk if location is denied) and emits `driver_location`; the server
  persists it to the driver's profile and rebroadcasts `location_changed` to
  every connected resident/admin map.
- **KCCA zoning** is a first-class field on `User`, `Driver` and `Pickup` —
  every list, chart and map in the app can filter or color by zone.

## Production checklist

- [ ] Set a strong random `JWT_SECRET`
- [ ] Point `MONGO_URI` at a managed MongoDB (Atlas or similar) with backups
- [ ] Rotate any credentials that were ever stored in a shared `.env` file
- [ ] Add real MTN/Airtel credentials, set `PAYMENT_MODE=live`, and test with provider sandbox accounts
- [ ] Wire `/api/admin/notify` to a real transactional email provider
- [ ] Serve over HTTPS; set `cors()` to your real domain instead of `*`
- [ ] Put the app behind a process manager (pm2/systemd) or a container

## Deploy on Render

1. Create a GitHub repository and upload this project. Do not upload `.env` or
  `.env1`; they are ignored by `.gitignore`.
2. Create a Render account at `https://render.com` and choose **New → Blueprint**.
3. Connect the repository. Render detects `render.yaml` and creates the web service.
4. In the service environment settings, set `MONGO_URI` to your Atlas connection
  string and `ALLOWED_ORIGINS` to the HTTPS URL Render gives the service.
5. Deploy, then open `https://your-service.onrender.com/login.html`.
6. Confirm `https://your-service.onrender.com/api/health` reports
  `database: connected`.

The blueprint keeps Mobile Money in simulation mode initially. Add MTN/Airtel
credentials privately in Render, test sandbox payments, then change
`PAYMENT_MODE` to `live` only after merchant onboarding is complete.
