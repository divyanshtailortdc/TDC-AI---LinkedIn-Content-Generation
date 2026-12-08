# Publishing through self-hosted Postiz

Postiz is a second publishing provider next to Buffer. Each user publishes through **one** provider at a time, for all their identities (`publishing_settings.active_provider`, default `buffer`). Buffer is unchanged. A user who never switches works exactly as before.

Checked against Postiz source v2.26.2 (commit 4a398a4). No live instance was available, so the tests use a stub (see *Not verified live*).

## Setup

Postiz runs as its own service (its own Docker deployment, database and Redis), never inside this app. The app talks to it only from the server.

| Variable | What |
| --- | --- |
| `POSTIZ_BASE_URL` | Postiz's backend URL, including `/api` when served behind its frontend, e.g. `https://postiz.example.com/api`. HTTPS in production. |
| `POSTIZ_JWT_SECRET` | The **same** value as Postiz's own `JWT_SECRET`. The app signs organization-provisioning requests with it. |
| `TOKEN_ENCRYPTION_KEY` | Already required for Buffer. Postiz org keys are encrypted with it. |
| `PUBLISHING_MEDIA_URL` | Optional. A public base URL Postiz can fetch videos from (defaults to the app URL). |

With either Postiz variable unset, Postiz is off: the Settings page and every code path are what they were before.

There is no `POSTIZ_API_KEY`. Each user gets **their own Postiz organization**, created on first *Connect Postiz* through `POST /enterprise/create-user`. That organization's API key is stored AES-256-GCM encrypted and bound to the user id. One org per user is how tenants are kept apart.

Postiz must have its own social-network apps configured (X, LinkedIn, Meta, Google…) for its connect pages to work.

Migration: `0072_postiz_provider.sql`. It is idempotent, and it replaces the `(account, platform)` unique key on `linkedin_connections` with `(account, platform, publishing_provider)`. Existing rows default to `buffer`.

## How it works

- **Connect.** *Connect Postiz* creates the user's organization once; reconnecting reuses it. *Add an account* opens Postiz's connect page (`POST /public/v1/integrations/connect`) for one network, bound to the identity by a signed state cookie. The callback syncs channels and matches.
- **Channel matching** (`src/lib/publishing/channel-matching.ts`), in order:
  1. The saved mapping.
  2. LinkedIn personal (`/in/`) vs page (`/company/`), decided by the identity's profile link.
  3. The handle in the profile link.
  4. The one account just added.
  5. The only remaining account.

  Otherwise the user picks in a dialog. Excluded accounts ("Not this identity") are never picked, even after reconnecting. An account another identity uses is never picked automatically.
- **Switching provider.** One transaction under a row lock, with compare-and-set on the provider the page showed: of two concurrent switches, exactly one wins. Posts queued through the old provider that have not been sent yet are cancelled, and its auto-publishing turns off. No connections or history are deleted.
- **Publishing** goes through the existing engine (claim, fencing, `unknown_outcome` never auto-retried). Every publication records its `publishing_provider`. A row whose provider is no longer active is refused before any call.
  - Text is sent as escaped HTML paragraphs (Postiz posts are HTML).
  - Images are uploaded (`/public/v1/upload`); videos go by signed link (`/upload-from-url`).
  - Posts are created with `type: "now"`. Scheduling stays in this app's scheduler.
- **Status** is confirmed by polling `GET /public/v1/posts` (date window, matched by id). Postiz has no get-by-id.
- **Failures.**
  - 401 → reconnect.
  - 429 → retried after `Retry-After`.
  - Other 4xx → rejected.
  - On a create, 5xx, a timeout or a 2xx without an id → `unknown_outcome` (check the profile; never retried, so never duplicated).
  - Outside a create, an outage is retried.

## Limitations

- `/enterprise/create-user` is **not documented** by Postiz. It exists in the source and is what their own SaaS integrations use, but it may change between Postiz versions. Pin the Postiz version and re-check after upgrades.
- **Webhooks are not used.** Postiz webhooks are unsigned, so they cannot be verified. Polling is the source of truth.
- Postiz drafts, Postiz-side scheduling and analytics are not implemented.
- Postiz has no idempotency key. Duplicates are prevented on our side only, as with Buffer.
- The connect state cookie lasts 10 minutes, while Postiz's connect link lasts 1 hour. A user who takes longer than 10 minutes lands back on Settings with "try again"; the account they added still appears after *Sync*.
- Scheduled posts go out when the publishing cron runs. On Vercel Hobby that is the daily cron, the same as for Buffer.
- Smart matching is Postiz-only. Buffer keeps its existing behaviour (first usable channel).

## Not verified live

These need a real Postiz instance before production:

- how each network renders the HTML text, in particular line breaks and `&`;
- video processing time through `upload-from-url`;
- the connect pages and callback round trip;
- `create-user` against the deployed Postiz version.

## Tests

- `tests/postiz-units.test.ts` has no database: the matcher, error classification, JWT, HTML, settings and the HTTP client against a stub.
- `tests/postiz-db.test.ts` needs a scratch `DATABASE_URL` and runs with `--test-concurrency=1`. It covers provisioning (including concurrent connects), encryption, matching, exclusions, reconnect restore, tenant isolation, switching (including concurrent switches), publish and confirm, scheduled runs, duplicates, rate limits, stale-provider refusal and disconnect.
