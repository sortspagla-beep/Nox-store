# Nox Studio Control

Private administrator website for managing **Nox Studio Store** on shared Firebase project `nox-2-a3244` (`(default)` Firestore database).

## Production Deployment Architecture

- **Frontend Hosting**: Firebase Hosting target `nox-control` builds and serves `dist/` (the React + Tailwind TypeScript admin console) over HTTPS.
- **Same-Origin Backend Proxy**: `firebase.json` rewrites `/api/**` to Cloud Function `api` (`us-central1`, Node.js 20).
- **Privileged Firestore Access**: `functions/index.js` initializes `firebase-admin` via `initializeApp()` using the Cloud Functions runtime's **Application Default Credentials** (no service account JSON key file in code or frontend).
- **Firestore Security Rules**: `firestore.rules` permits public reads only for `apps` where `status == "published"`, `categories`, and `storeSettings/public`, while denying all direct client writes (`allow write: if false;`).
- **Session & CSRF Protection**: Every mutation (`POST`, `PUT`, `PATCH`, `DELETE`) requires an `HttpOnly; Secure` `__session` cookie, session-bound `X-CSRF-Token`, `X-Requested-With: XMLHttpRequest`, same-origin `Origin` / `Referer` verification, and Firestore-backed rate limiting.
- **Image Uploads**: `/api/admin/upload-image` supports all common image formats — PNG/JPEG/WEBP/GIF upload as originals, BMP/SVG/AVIF/ICO/TIFF/HEIC and others are converted to PNG/JPEG in the browser first (server magic-byte validation also accepts them directly) — max 20 MB; files over 3 MB upload in 3 MB chunks that the server reassembles, since Vercel request bodies cap at ~4.5 MB) and uploads server-side to a Telegram channel (sendPhoto up to 3.5 MB, sendDocument above that; Telegram getFile caps downloads at 20 MB) using `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHANNEL_ID` from Firebase Secret Manager. Images are served same-origin via `/api/photo/<file_id>`. On Vercel, set the same two env vars in the project settings.

---

## Required IAM Permissions for Cloud Functions Runtime

Cloud Functions v2 (`api` in `us-central1`) executes under the project's runtime service account (`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com` or a dedicated Cloud Functions service account on project `nox-2-a3244`). Ensure that service account has:

1. **Cloud Datastore User** (`roles/datastore.user`) on `nox-2-a3244` — permits Admin SDK reads/writes to Firestore `(default)`.
2. **Secret Manager Secret Accessor** (`roles/secretmanager.secretAccessor`) on `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHANNEL_ID` — granted automatically when deploying via `firebase functions:secrets:set`.
3. **Cloud Functions Invoker** (`roles/run.invoker` / `roles/cloudfunctions.invoker`) — granted automatically by `firebase deploy` so Firebase Hosting rewrites can invoke `api`.

---

## Deployment Commands

```bash
# 1. Authenticate Firebase CLI and select project nox-2-a3244
firebase login
firebase use nox-2-a3244

# 2. Install frontend and Cloud Functions dependencies
npm install
npm --prefix functions install

# 3. Store Telegram bot token + channel id in Firebase Secret Manager
firebase functions:secrets:set TELEGRAM_BOT_TOKEN
firebase functions:secrets:set TELEGRAM_CHANNEL_ID

# 4. Create & link Hosting site target (first-time setup)
firebase hosting:sites:create nox-control --project nox-2-a3244
firebase target:apply hosting nox-control nox-control --project nox-2-a3244

# 5. Deploy Firestore rules & indexes, Cloud Functions, and Hosting
firebase deploy --only firestore,functions,hosting:nox-control --project nox-2-a3244
```

---

## Verify Deployed API & Firestore Persistence

```bash
# 1. Issue session cookie & CSRF token from deployed Hosting URL
CSRF=$(curl -sS -c /tmp/nox-cookies.txt https://nox-control.web.app/api/admin/session | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));console.log(d.csrfToken)")

# 2. Create and publish an application in Firestore (default) collection "apps"
curl -sS -b /tmp/nox-cookies.txt -X POST https://nox-control.web.app/api/admin/apps \
  -H "Content-Type: application/json" \
  -H "X-Requested-With: XMLHttpRequest" \
  -H "X-CSRF-Token: $CSRF" \
  -d '{
    "name": "Nox Study Circle",
    "slug": "nox-study-circle",
    "iconUrl": "/api/photo/EXAMPLE_FILE_ID",
    "shortDescription": "Collaborative study workspace utility.",
    "fullDescription": "Detailed overview for Nox Study Circle.",
    "category": "Utilities",
    "screenshots": [],
    "externalUrl": "https://example.com/nox-study-circle",
    "version": "1.0.0",
    "featured": false,
    "status": "published"
  }'

# 3. Verify public Firestore query returns the published document (client rules check)
curl -sS -X POST "https://firestore.googleapis.com/v1/projects/nox-2-a3244/databases/(default)/documents:runQuery" \
  -H "Content-Type: application/json" \
  -d '{
    "structuredQuery": {
      "from": [{ "collectionId": "apps" }],
      "where": {
        "fieldFilter": {
          "field": { "fieldPath": "status" },
          "op": "EQUAL",
          "value": { "stringValue": "published" }
        }
      }
    }
  }'
```
