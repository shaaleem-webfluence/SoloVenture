# Cloudflare Pages deployment guide

## What this project deploys

- Cloudflare Pages serves the customer website and `admin/index.html` at `/admin/`.
- Pages Functions under `functions/` provide `/api/availability` and `/api/admin/availability` on the same origin.
- The `DB` D1 binding stores unavailable vehicle dates. An absent date means available.
- Cloudflare Access protects the admin page and write API at the edge. The Worker independently verifies the Access JWT and checks the exact two configured administrator emails before any write.
- The customer API is read-only. There are no booking writes: the existing WhatsApp request flow stays intact. WhatsApp messages do not automatically update the calendar; after confirming a booking, an admin selects that vehicle and date range and marks it unavailable.
- Public availability refreshes every 60 seconds while the page is visible; the admin calendar refreshes every 20 seconds. Both refresh when their tab becomes visible.

No Cloudflare resources are created or changed by this repository. No production deployment has been run.

## Local setup

Requirements: Node.js 22.5 or newer and npm. The pinned `ffmpeg-static` development dependency supplies the build-time FFmpeg binary; a system FFmpeg can be selected with `FFMPEG_PATH`. The build tool keeps the supplied source video and creates a size-limited deployment copy in ignored `dist/`.

1. Install dependencies with `npm install`.
2. Copy `.dev.vars.example` to `.dev.vars`. Replace the example values with two different administrator email addresses. `AUTH_MODE=local` only accepts updates when the request host is loopback (`localhost`, `127.0.0.1`, or `::1`). This shortcut is for local development; production never accepts it.
3. Apply the D1 migration locally: `npm run db:local`.
4. Build assets and start Pages locally: `npm run dev`.
5. Open `http://127.0.0.1:8788/`, `http://127.0.0.1:8788/rent.html`, and `http://127.0.0.1:8788/admin/`.

The project uses Wrangler's local D1 emulator. Local data is separate from production D1. `npm run build` compresses the large Swift gallery video to at most 24 MiB using 720p H.264/AAC. It tries CRF 25, 27, 29, and 31; the original source is retained in `public/videos/`. The unreferenced archival `swift-gallery.mp4` is excluded from the Pages output. The build fails before deployment if any output asset exceeds Pages' 25 MiB limit.

## Local checks

- The home page still loads both vehicle experiences and their hero/gallery media.
- The rental page loads availability, marks unavailable days, prevents selecting an unavailable date, and still opens the existing WhatsApp request with the selected car and dates.
- In `/admin/`, select a vehicle, select a start and end date, and use each availability action. Confirm the change appears in a second tab within 20 seconds and on `/rent.html` after its next refresh. Also test a single-day selection and setting a blocked range available again.
- To check optimistic concurrency, send two PUT requests with the same `expectedRevision`. One should succeed and the other should return `409` without overwriting the first change.
- Public `GET /api/availability` must succeed. `POST /api/availability` and `GET /api/admin/availability` must return `405`. A write to the admin API from a non-loopback host with local auth must fail closed.
- After local work, `npm run build` must finish and every file under `dist/` must be at most 25 MiB.
- Run the automated handler and Access verification suite with `npm test`.

For a basic API write using PowerShell, replace the date with a future date and run while `npm run dev` is active:

```powershell
$body = '{"expectedRevision":0,"updates":[{"vehicleId":"ertiga","date":"2030-01-15","available":false}]}'
Invoke-RestMethod -Uri 'http://127.0.0.1:8788/api/admin/availability' -Method Put -Headers @{ Origin = 'http://127.0.0.1:8788' } -ContentType 'application/json' -Body $body
```

Use the returned revision for the next write. A date must also be within the Worker’s current 730-day update window; substitute a nearer future date if needed. Do not bind local Wrangler to a public interface.

## Cloudflare setup (perform only after production approval)

1. Create a Cloudflare Pages project connected to this GitHub repository. Set the production branch to `master`, build command to `npm run build`, and output directory to `dist`. Keep the Pages project on the Free plan unless a paid plan is separately approved.
2. Create a D1 database named `solo-ventures-availability`. Copy its database ID into `wrangler.toml`, replacing the all-zero local placeholder. This file contains no credentials.
3. Apply the schema migration to the production database with `npx wrangler d1 migrations apply solo-ventures-availability --remote`. This creates only the new availability tables; it does not migrate Supabase data.
4. Bind the production D1 database as `DB` in Pages project settings (or verify Wrangler recognized the binding from `wrangler.toml`). Bind a separate D1 database for Preview deployments if those are used.
5. In Cloudflare Zero Trust, create Access self-hosted applications for the Pages hostname and paths `/admin*` and `/api/admin*`. Add an Allow policy whose Include rule contains only the two administrator email addresses. Do not add an Everyone or broad domain rule. Use an email OTP or an identity provider supported by Cloudflare Access.
6. In Pages production environment variables set `AUTH_MODE=cloudflare-access`, `ACCESS_TEAM_DOMAIN=<your-team>.cloudflareaccess.com`, `ACCESS_AUD=<the Access application audience tag>`, and `ACCESS_ADMIN_EMAILS=<admin-1-email>,<admin-2-email>`. Set the same values for Preview only if it is separately Access-protected. These values are identifiers and an allowlist, not privileged credentials. Never set `AUTH_MODE=local` in Cloudflare.
7. Confirm the Access application covers both `/admin/` and `/api/admin/availability`. The API still validates the signed `Cf-Access-Jwt-Assertion`, issuer, audience, expiry, signature, and email allowlist itself.
8. Configure the Pages project for automatic deployment from `master` only when ready. This repository does not deploy itself.

Cloudflare Access must protect both paths. Worker-side JWT checks remain required even when Access is enabled; requests without a verified assertion or from any third email receive `401`. A missing or malformed two-email allowlist fails closed with `503`. The API does not enable cross-origin writes and requires a same-origin `Origin` header.

## Video size fallback

R2 is not configured or used by default. If a local build reports that FFmpeg could not bring the Swift gallery video under 24 MiB after all four encoding attempts, stop before deployment. At that point R2 is the permitted fallback: place only the oversized public video objects in an R2 bucket and serve them through a narrowly scoped public asset route or custom asset domain, then change the video URLs. Do not expose R2 write credentials in the site. R2 setup may create billable usage beyond Cloudflare's included free tier, so review its current usage limits and costs before enabling it.

## Production verification checklist

Run these checks against a Cloudflare Preview deployment first, then production only after approval:

1. A non-admin identity cannot load `/admin/` and cannot call `PUT /api/admin/availability`.
2. Each of the two allowlisted identities can sign in and update dates for both vehicles.
3. A third identity is rejected at Access and at the Worker even if it obtains a valid Access token for another protected app.
4. Anonymous `GET /api/availability` works; mutation methods on that public route return `405`.
5. Two concurrent writes with the same revision yield one success and one `409`; the calendar remains internally consistent.
6. Changes appear on both admin devices within 20 seconds and on the booking calendar within 60 seconds.
7. An unavailable date cannot be selected or submitted in the booking form. WhatsApp still opens for valid requests.
8. Verify all video requests return successfully, including range requests for playback, and no Pages asset exceeds 25 MiB.
9. Check D1 usage, Worker request volume, Access logs, and R2 usage (only if R2 is later used) to confirm the project remains within free quotas.

Do not run the `--remote` migration or deploy commands until production approval is granted.
