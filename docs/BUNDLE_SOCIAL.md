# Publishing through Bundle.social ("Direct connect")

Bundle.social is a third publishing provider next to Buffer and Postiz. Customers see it as **Direct connect** and never see Bundle itself: no Bundle account, login, dashboard, developer app or API key. The app holds one Bundle API key on the server. Each identity connects its own social accounts one network at a time.

Buffer is unchanged. Identities that never switch publish exactly as before.

Checked against Bundle's API reference and OpenAPI spec (`https://api.bundle.social/swagger-json`) and its SDK (`bundlesocial` 2.78.1), December 2026. No live account was available, so the tests use a stub (see *Not verified live*).

## Setup

| Variable | What |
| --- | --- |
| `BUNDLE_SOCIAL_API_KEY` | The organization's API key from Bundle's dashboard. Server only, never logged or returned. |
| `BUNDLE_SOCIAL_WEBHOOK_SECRET` | The webhook's signing secret from Bundle's dashboard. Without it the webhook endpoint answers 404 and polling alone confirms posts. |
| `BUNDLE_SOCIAL_API_BASE_URL` | Optional. Defaults to `https://api.bundle.social`. |
| `TOKEN_ENCRYPTION_KEY` | Already required for Buffer. Signs the media links Bundle fetches videos from. |

Without `BUNDLE_SOCIAL_API_KEY`, Direct connect is off: Settings shows nothing new and every code path is what it was. In production the app URL must be HTTPS, because Bundle only redirects back to HTTPS.

### Bundle dashboard (once, by the operator)

1. Create the organization and choose a plan that covers the number of teams you need: **one team per identity**.
2. Create an API key: *Settings → API keys*. Put it in `BUNDLE_SOCIAL_API_KEY`.
3. Add a webhook: URL `https://<app>/api/webhooks/bundle-social`, with these events:
   - `post.published`
   - `post.externally-deleted`
   - `social-account.created`, `social-account.updated`, `social-account.deleted`
   - `team.updated`, `team.deleted`

   Copy its signing secret into `BUNDLE_SOCIAL_WEBHOOK_SECRET`.
4. Bundle's own platform apps are used for sign-in, so no Meta, LinkedIn, Google, X or TikTok developer app is needed. Optionally, white-label the sign-in pages in Bundle's dashboard.

Migration: `0073_bundle_social.sql`. It is additive and idempotent:
- 4 new tables;
- one nullable column, `linkedin_connections.bundle_team_ref`;
- the three provider check constraints widened to accept `bundle`.

No existing row changes.

## Data model

| Table | What |
| --- | --- |
| `identity_publishing_settings` | The provider **per identity**. With no row, the identity follows its owner's `publishing_settings` (Buffer when none). |
| `bundle_social_teams` | One row per identity: the Bundle team id, last sync and last error. Unique per identity and per team. |
| `bundle_social_accounts` | Cache of the accounts in each team (name, username, avatar, type, page/channel list, chosen channel, `delete_on`) for Settings. Bundle is the source of truth. |
| `bundle_social_webhook_events` | Each delivery, keyed by the SHA-256 of its body, so a redelivery is handled once. |
| `linkedin_connections` (existing) | A network that can be published to gets a row with `publishing_provider = 'bundle'`, `member_id` = the Bundle social account id, and `bundle_team_ref` = the team. It holds no token. |

Buffer's and Postiz's rows are separate (the unique key is account, platform, provider), so switching never mixes account ids.

## Connect flow (OAuth)

1. **Connect X** (or any network) is a form POST to `/api/integrations/bundle/connect`, which checks:
   - the request is same-origin;
   - the user is signed in;
   - the identity is theirs;
   - Direct connect is the identity's active provider.
2. The identity's team is created once, under a row lock: two clicks at once never create two teams. Its name is `tdc-identity-<identity id>`. If a team-create answer was lost, the next attempt finds the team by that name instead of making a second.
3. `POST /api/v1/social-account/connect` returns the platform's own sign-in URL:
   - `redirectUrl` is `/api/integrations/bundle/callback?type=…&state=…`;
   - Instagram uses direct Instagram sign-in;
   - Meta and TikTok are asked to show a fresh login.

   A signed state, bound to the user, the identity and the network, is set as a 10-minute cookie. The browser is sent to the sign-in page.
4. **Callback.** The state is checked against the cookie. Nothing in the URL is trusted:
   - the app asks Bundle (`GET /social-account/by-type`) whether the team now has the account, then syncs;
   - Bundle's `error` codes (`facebook-not-enough-permissions` and similar) only choose the message, and are never echoed.

   Possible outcomes:
   - connected;
   - choose a page or channel;
   - cancelled;
   - missing permissions;
   - no pages or channels;
   - not a professional Instagram account;
   - failed.
5. **Page or channel.** Facebook Pages, LinkedIn profile or company page, YouTube channel and Google Business location need a target picked (`POST /social-account/set-channel`). Only a channel Bundle lists for that account can be picked. Until then the network does not publish.
6. **Reconnect and disconnect.**
   - Instagram reconnects in place (Bundle's `reconnect`). Every other network is disconnected first, after the user confirms, then connected again.
   - Disconnect calls `DELETE /social-account/disconnect`, cancels that network's waiting posts and keeps its history.

Settings syncs from Bundle on page load (throttled to once per 30 s) and on **Refresh**. An account Bundle marks with `deleteOn` (the platform stopped accepting it) shows *Reconnect* and stops publishing.

## Switching provider

Switching is per identity, through the **Switch publishing provider?** dialog ("Your existing social connections and publishing history will remain saved. New publishing actions will use the selected provider." with *Cancel* and *Switch Provider* buttons). A switch:

- runs in one transaction that locks the identity's row, with compare-and-set on the provider the page showed, so of two concurrent switches exactly one wins;
- cancels that identity's posts queued through the old provider that were not yet sent, and turns its auto-publishing off;
- deletes nothing. Switching back reuses the old connections.

The provider never changes by itself. Settings always switches the active identity. A user-level switch (the old behaviour, still in the code) no longer touches identities that have their own setting. Actions for an inactive provider are disabled in Settings and refused on the server.

## Publishing

Publishing goes through the existing engine: claim, fencing, retries, and refusal of a row whose provider is no longer active.

- **Create:** `POST /api/v1/post` with:
  - `teamId` (the identity's team);
  - `socialAccountTypes: [TYPE]`;
  - per-platform `data`;
  - `status: "SCHEDULED"`, with `postDate` now, because the app's scheduler decides when;
  - `firstComment` for X, Threads and Facebook.

  Each network is its own publication, tracked independently.
- **Idempotency:** `referenceKey = tdc-pub-<publication id>`, which Bundle keeps unique:
  - a create that got no answer, or a 5xx, is looked up by that key (`GET /post/reference-key/{key}`), and resent only if Bundle does not have it;
  - a duplicate answers 409 and the existing post is used.

  So unlike Buffer and Postiz, a Bundle outage is retryable without risk of posting twice.
- **Media:**
  - images and carousel slides go to `POST /upload` (multipart). They are converted to JPEG, PNG or GIF and checked against each network's size limit;
  - videos go to `POST /upload/from-url` with a signed link to this app. Locally, the bytes are uploaded instead, using `upload/init` → PUT → `upload/finalize` above 90 MB.
- **Per network:**
  - Instagram: POST, carousel (`carouselItems`) or REEL.
  - Facebook: POST or REEL.
  - YouTube: SHORT; the title comes from the video title or the first line.
  - LinkedIn, X, Threads: text with images or video.
  - AI-generated video is flagged where Bundle supports it.
- **Status:** a post is *published* only on `POSTED`, with `externalData[TYPE].permalink` as the link.
  - `ERROR` fails it with Bundle's `userFacingMessage`.
  - `PUBLISH:INTERRUPTED`, `DELETED` or a missing post is an *unknown outcome*: check the profile, never retried.
  - `SCHEDULED`, `PROCESSING`, `RETRYING` and `REVIEW` stay pending.

  Publish now waits a few seconds inline; after that, the engine polls `GET /post/{id}`, and `post.published` webhooks trigger that poll early.
- **Failures:**
  - `RECONNECT_REQUIRED` → reconnect.
  - 401/403 → the app's key (contact support).
  - 429 → retried after `Retry-After`.
  - 404 → not connected.
  - Other 4xx → rejected.
  - 5xx or timeout → retried (safe because of the reference key).

## Webhooks

`POST /api/webhooks/bundle-social` processes a delivery only after these checks:

1. Body size ≤ 1 MB.
2. `x-signature` is the hex HMAC-SHA256 of the exact body with `BUNDLE_SOCIAL_WEBHOOK_SECRET`, compared in constant time.
3. The delivery has not been handled before.

Payloads are only hints. Everything is read again from Bundle's API:

| Event | Action |
| --- | --- |
| `post.published` | Confirms the matching publication, only within the team the event names. |
| `post.externally-deleted` | Marks a published post deleted. History stays. |
| `social-account.*`, `team.updated` | Re-syncs that team. |
| `team.deleted` | Clears the team id and expires its connections. |

Answers: 200 for handled, duplicate or unknown events; 401 for a bad signature; 400 for a bad payload; 500 when handling failed (Bundle redelivers).

## Limitations

- **One account per network per identity.** A Bundle team holds one account per type. For a second account on the same network, use another identity.
- **TikTok, Pinterest, Bluesky, Reddit and Google Business** can be connected and shown, but the app has no post formats for them yet, so nothing publishes to them.
- **X threads** are not published through Direct connect: only single posts. Threads are copied and posted by hand, as with Buffer.
- **Instagram** uses direct Instagram sign-in and needs a professional (business or creator) account. The Facebook-login route for Instagram is not used.
- **Meta** asks which Pages to share. Pages left out cannot be chosen; reconnect and select them.
- Scheduled posts go out when the publishing cron runs. On Vercel Hobby that is the daily cron, the same as Buffer and Postiz. Bundle's own scheduling is deliberately not used, so edit and cancel keep working.
- Webhooks carry no timestamp, so a replayed delivery is caught only by the body hash. That is harmless, because handling only re-reads the API.
- Bundle's analytics, comments and inbox APIs are not used.

## Not verified live

These need a real Bundle organization before production:

- the connect round trip for each network, including callback error codes and `set-channel`;
- `upload/from-url` against the deployed app's signed video links;
- the exact `errorsVerbose` codes per network;
- webhook signatures from Bundle's dashboard (implemented as Bundle's SDK checks them).

## Tests

- `tests/bundle-units.test.ts` needs no database. It covers:
  - signature checks and failure classification;
  - the HTTP client (key header, redirect refusal, team filtering);
  - reference-key recovery (409, lost answers);
  - status mapping, per-network `data` and the provider.
- `tests/bundle-db.test.ts` needs a scratch `DATABASE_URL` and runs with `--test-concurrency=1`. It covers:
  - team idempotency, including concurrency and recovery by name;
  - connect verified by the API, channel choice, sync and expiry;
  - tenant isolation;
  - per-identity switching (stale, concurrent, foreign), and Buffer working again after switching back;
  - publish and confirm, lost-answer recovery, scheduling, rate limits, stale-provider refusal, disconnect;
  - webhook signature, replay and team scoping.
