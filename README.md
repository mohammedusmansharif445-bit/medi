# DermConnect

A React + Tailwind patient web app with an Express API, PostgreSQL/pgvector retrieval-augmented skin-care assistant, nearby provider directory, appointment booking, Stripe Checkout, and WebRTC video calls.

## What is included

- Public browse-only dashboard and doctor directory; no sign-in screen or sign-in option is presented.
- Browser geolocation to sort provider-directory entries by distance. Location is only sent when the patient requests nearby sorting.
- Appointment scheduling and Stripe Checkout sessions. Appointments become confirmed only after a verified Stripe webhook reports successful payment.
- WebRTC video calls with short-lived, appointment-scoped tokens and a private clinician invite link. Calls are not recorded by this app.
- Clinicians opening a paid appointment's private invite see the patient's name and verified mobile number for contact.
- RAG answers retrieved from the indexed health-education library. Answers are educational, cite their source, and do not diagnose or inspect uploaded photos.
- Local photo preview/camera capture. Images remain in the browser and are not submitted to the API.

The bundled directory entries and fees are fictional sample data for development. Replace them with verified provider records before offering the service to patients.

## Requirements

- Node.js 20.19+ or 22.12+
- PostgreSQL with the `pgvector` extension available
- OpenAI API key for knowledge ingestion and RAG responses
- Stripe account/API keys for payment checkout and webhook verification
- Twilio Verify service credentials for SMS sign-in

## Run locally

1. Create a PostgreSQL database named `dermconnect` and ensure its server supports `CREATE EXTENSION vector`.
2. Copy `.env.example` to `.env`, then set `DATABASE_URL`, a random `JWT_SECRET` of at least 32 characters, `OPENAI_API_KEY`, and `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_VERIFY_SERVICE_SID`.
3. Configure `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` for Stripe test mode. Set `APP_URL` and `WEB_ORIGIN` to the local web URL.
4. Install dependencies and start the app:

   ```sh
   npm install
   npm run dev
   ```

   The API initializes the PostgreSQL schema and sample provider records on startup. The UI runs at `http://localhost:5173`.

   Start the application with `npm run dev` so both the frontend and API are running. Opening the frontend alone is not enough for SMS sign-in. If the API is unreachable, the sign-in page reports how to reconnect; check `http://localhost:3001/api/health` for database and Twilio readiness.

5. In another terminal, index the RAG source:

   ```sh
   npm run ingest:knowledge
   ```

6. For local Stripe webhooks, forward events to `http://localhost:3001/api/payments/webhook` using the Stripe CLI, then put its signing secret in `STRIPE_WEBHOOK_SECRET`.

Stripe Checkout uses the fee stored on the provider record, not a client-supplied amount. Keep API keys only in server environment variables; never expose them in Vite/client variables.

The public frontend is intentionally browse-only: patient booking, appointment management, video calls, and the skin-care assistant are not available in this mode. The server-side patient APIs remain protected and are not linked from the public interface.

## Production setup

Use HTTPS, a managed PostgreSQL/pgvector service, strong rotating secrets, backups, and monitoring. Configure exact `WEB_ORIGIN` and `APP_URL` values, Stripe live credentials/webhooks, and a reviewed/maintained knowledge corpus. Replace the sample directory with verified clinicians and operational scheduling data. The invite URL is a bearer link: share it only with the intended clinician, and do not put it in public channels.

This browse-only frontend does not expose booking, appointment management, video calls, or the RAG assistant. The backend contains protected service endpoints from the full-stack starter, but they are not available through this public UI. The project does not include clinician identity verification, a production scheduling/availability system, refunds, medical-record compliance certification, or a clinical diagnostic model. Do not use sample providers or treat the assistant as a medical service in production. For emergencies, users must contact local emergency services.
