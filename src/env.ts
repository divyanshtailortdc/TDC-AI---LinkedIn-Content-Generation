import { createEnv } from '@t3-oss/env-nextjs'
import { z } from 'zod'
import { isTestDomain } from './lib/mail/test-domain'

export const env = createEnv({
  server: {
    APP_ENV: z
      .enum(['development', 'staging', 'production'])
      .default('development'),
    // Which work this process does: 'web' serves pages and only queues runs,
    // 'worker' runs the job worker and the scheduler, 'all' does both (as in
    // `next dev`). terraform/ can split them (separate_worker).
    APP_ROLE: z.enum(['all', 'web', 'worker']).default('all'),
    DATABASE_URL: z
      .string()
      .default(
        'postgresql://postgres:postgres@192.168.3.33:5432/tdc-linkedin'
      ),
    ANTHROPIC_API_KEY: z.string().optional(),
    SERPER_API_KEY: z.string().optional(),
    // How runs research the web: 'fixed' runs preset queries over snippets;
    // 'agent' lets the research agent choose searches and read pages.
    RESEARCH_MODE: z.enum(['fixed', 'agent']).default('fixed'),
    // How many calls a run's candidate ideas are written in at once (each
    // part at least three ideas; src/lib/ai/skills/ideation/groups.ts). 1
    // writes them in one call, as before; 3 cuts that wait to about a third.
    IDEATION_PARTS: z.coerce.number().int().min(1).max(4).default(1),
    AI_GATEWAY_API_KEY: z.string().optional(),
    // What one user may spend on AI over any 30 days, in US dollars, across
    // every identity they own and everything that calls a model (runs,
    // newsletters, setup, post editing). Past it, new model calls are
    // refused until older spend leaves the window (src/lib/ai/spend.ts).
    AI_SPEND_LIMIT_USD: z.coerce.number().positive().default(100),
    // The same over any 24 hours, so a burst cannot use up the 30 days.
    AI_DAILY_SPEND_LIMIT_USD: z.coerce.number().positive().default(20),
    // What one identity's inbox may spend on AI over any 24 hours: reading
    // received email and the articles it links to, which anyone who knows
    // the address can start. Past it, email is read without AI summaries.
    AI_INBOX_DAILY_LIMIT_USD: z.coerce.number().positive().default(2),
    // What one identity's knowledge base may spend on AI over any 24 hours:
    // summarising and embedding the pages its crawls read (a 500-page first
    // crawl costs about $0.30). Past it, pages are kept with a summary written
    // without AI and embedded later (src/lib/knowledge).
    AI_KNOWLEDGE_DAILY_LIMIT_USD: z.coerce.number().positive().default(1),
    // 'off' stops the knowledge pass: no website is discovered or refreshed.
    // Pasted text and saved pages stay searchable.
    KNOWLEDGE_CRAWL: z.enum(['on', 'off']).default('on'),
    // 'off' stops hearing uploaded videos for posts (Create from media): the
    // post is written from the frames alone. On, a video's speech is
    // transcribed through the AI gateway (about $0.003 a minute) so the post
    // knows what its voice-over says.
    MEDIA_POST_TRANSCRIBE: z.enum(['on', 'off']).default('on'),
    // A gateway reranking model for knowledge search, e.g.
    // voyage/rerank-2.5-lite. Unset: results keep their hybrid (RRF) order.
    KNOWLEDGE_RERANK_MODEL: z.string().optional(),
    // Jina Reader key, sent as a bearer token: without one, Jina rate-limits
    // reads, which crawls of pages built in the browser need.
    JINA_API_KEY: z.string().optional(),
    CRON_SECRET: z.string().optional(),

    // Authentication (see docs/AUTHENTICATION.md). Better Auth refuses to
    // start in production without a secret.
    BETTER_AUTH_SECRET: z
      .string()
      .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters')
      .optional(),
    /** The URL people open the app at; social sign-in redirects and passkeys use it. */
    BETTER_AUTH_URL: z.url().optional(),
    // Social sign-in providers (src/lib/auth-providers.ts): each is on when
    // both its id and secret are set.
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    // Outgoing email (src/lib/email/smtp.ts): sign-up and sign-in codes and
    // password reset codes (docs/AUTHENTICATION.md, "Email (SMTP)").
    // Production: Google Workspace, smtp.gmail.com, 587 (STARTTLS), the
    // mailbox and its App Password; always TLS and signed in.
    // Development: smtp4dev (local-deploy/compose.yaml), localhost:5025,
    // without SMTP_USER. Unset in development, nothing is sent.
    SMTP_HOST: z.string().optional(),
    /** 587 is STARTTLS, 465 is TLS from the start. */
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    /** The sender, e.g. `TDC Commerce <noreply@tdccommerce.com>`. */
    SMTP_FROM: z.string().optional(),
    /** Local only: the CA that signed a self-signed server certificate. */
    SMTP_TLS_CA_FILE: z.string().optional(),
    /**
     * Most emails sent in any 24 hours (src/lib/email/daily-limit.ts); under
     * Google Workspace's own limit of about 2000 a day.
     */
    SMTP_DAILY_LIMIT: z.coerce.number().int().positive().default(1500),
    /** 32 bytes, base64: encrypts publishing tokens at rest. openssl rand -base64 32 */
    TOKEN_ENCRYPTION_KEY: z
      .string()
      .refine(
        key => Buffer.from(key, 'base64').length === 32,
        'TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 (openssl rand -base64 32)'
      )
      .optional(),
    // Publishing to X through Buffer (docs/PUBLISHING_X.md): each user
    // connects X in their own Buffer account; the app needs no X developer
    // app. On whenever TOKEN_ENCRYPTION_KEY is set; "off" hides it.
    X_PUBLISHING: z.enum(['buffer', 'off']).default('buffer'),
    // LinkedIn publishes through Buffer too (docs/BUFFER_OAUTH.md); "off"
    // hides it.
    LINKEDIN_PUBLISHING: z.enum(['buffer', 'off']).default('buffer'),
    // Threads, Facebook Pages and Instagram (professional accounts) through
    // Buffer too (docs/PUBLISHING_FACEBOOK_INSTAGRAM.md), with the same Buffer
    // app client.
    THREADS_PUBLISHING: z.enum(['buffer', 'off']).default('buffer'),
    FACEBOOK_PUBLISHING: z.enum(['buffer', 'off']).default('buffer'),
    INSTAGRAM_PUBLISHING: z.enum(['buffer', 'off']).default('buffer'),
    YOUTUBE_PUBLISHING: z.enum(['buffer', 'off']).default('buffer'),
    /** Buffer's GraphQL endpoint; only a test stub needs another. */
    BUFFER_API_URL: z.url().default('https://api.buffer.com'),
    /**
     * The public address Buffer downloads post images from; defaults to
     * BETTER_AUTH_URL. Buffer cannot reach localhost, so in local development
     * set it to a tunnel to the dev server (cloudflared tunnel --url
     * http://localhost:3000) and keep signing in on localhost.
     */
    PUBLISHING_MEDIA_URL: z.url().optional(),
    // Buffer app client (Buffer → Settings → API → App Clients): each user
    // connects their own Buffer account once, on Buffer's consent screen
    // (docs/BUFFER_OAUTH.md). Unset, nobody can connect Buffer; connections
    // made earlier with a pasted API key keep publishing. The secret is for a
    // confidential client only; leave it unset for a public one.
    BUFFER_CLIENT_ID: z.string().optional(),
    BUFFER_CLIENT_SECRET: z.string().optional(),
    /**
     * The callback registered on the Buffer app client; defaults to
     * {BETTER_AUTH_URL}/api/integrations/buffer/callback. Only its origin is
     * read: the path is always /api/integrations/buffer/callback. Buffer
     * requires HTTPS, even on localhost.
     */
    BUFFER_REDIRECT_URI: z.url().optional(),
    /**
     * Encrypts Buffer access and refresh tokens at rest; defaults to
     * TOKEN_ENCRYPTION_KEY. 32 bytes, base64. Changing it makes every saved
     * Buffer connection unreadable: users must connect Buffer again.
     */
    BUFFER_TOKEN_ENCRYPTION_KEY: z
      .string()
      .refine(
        key => Buffer.from(key, 'base64').length === 32,
        'BUFFER_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 (openssl rand -base64 32)'
      )
      .optional(),
    /** Space-separated; offline_access gives the refresh token. */
    BUFFER_SCOPES: z
      .string()
      .default('account:read posts:read posts:write offline_access'),
    // Postiz, self-hosted, as a second publishing provider (docs/POSTIZ.md).
    // Both must be set for it to show; each user then gets their own Postiz
    // organization, whose API key is stored encrypted. Server-only: never
    // NEXT_PUBLIC_.
    /** Postiz's backend, e.g. https://postiz.example.com/api (HTTPS in production). */
    POSTIZ_BASE_URL: z.url().optional(),
    /**
     * Postiz's own JWT_SECRET: signs the request that creates a user's Postiz
     * organization (POST /enterprise/create-user). Whoever holds it can sign
     * in to Postiz as anyone, so keep it in server env only.
     */
    POSTIZ_JWT_SECRET: z.string().min(16).optional(),
    // Bundle.social as a publishing provider (docs/BUNDLE_SOCIAL.md): one API
    // key for the whole app, customers never see Bundle. Unset, it is off.
    // Server-only: never NEXT_PUBLIC_.
    /** The organization's API key (Bundle dashboard → API Keys). */
    BUNDLE_SOCIAL_API_KEY: z.string().min(8).optional(),
    BUNDLE_SOCIAL_API_BASE_URL: z.url().default('https://api.bundle.social'),
    /** The webhook's signing secret (Bundle dashboard → Webhooks); unset, webhooks are refused. */
    BUNDLE_SOCIAL_WEBHOOK_SECRET: z.string().min(8).optional(),
    // Inbox: our own mail server (mailserver/README.md). Every address at
    // INBOUND_EMAIL_DOMAIN (inbox.tdcai.com in production) delivers into one
    // IMAP mailbox the app reads. Unset, the inbox is off. Production refuses
    // the reserved test domains (.test, example.com, …): nobody can send to
    // them, so the addresses people subscribe with would never receive mail.
    INBOUND_EMAIL_DOMAIN: z
      .string()
      .regex(/^[a-z0-9.-]+\.[a-z0-9-]+$/i, 'INBOUND_EMAIL_DOMAIN must be a domain')
      .refine(
        domain => process.env.APP_ENV !== 'production' || !isTestDomain(domain),
        'INBOUND_EMAIL_DOMAIN must be a real domain in production'
      )
      .optional(),
    MAIL_IMAP_HOST: z.string().optional(),
    MAIL_IMAP_PORT: z.coerce.number().int().positive().default(993),
    MAIL_IMAP_USER: z.string().optional(),
    MAIL_IMAP_PASSWORD: z.string().optional(),
    /** Local only: the CA that signed a self-signed server certificate. */
    MAIL_IMAP_TLS_CA_FILE: z.string().optional(),
    // Inbox through Cloudflare Email Routing (cloudflare/email-worker/README.md):
    // the secret the Email Worker signs each email it posts to
    // /api/mail/inbound with. Unset, that route is off. Works with or without IMAP.
    MAIL_WEBHOOK_SECRET: z
      .string()
      .min(32, 'MAIL_WEBHOOK_SECRET must be at least 32 characters')
      .optional(),
    /** Comma-separated auth user ids that are always admins (Admin plugin `adminUserIds`). */
    ADMIN_USER_IDS: z.string().optional(),
    // Post images, in any S3-compatible store (src/lib/media/image-store.ts).
    /** The bucket; unset keeps images in the database. */
    STORAGE_BUCKET: z.string().optional(),
    /** The store's S3 API, e.g. https://storage.googleapis.com; unset is AWS. */
    STORAGE_ENDPOINT: z.url().optional(),
    /** `auto` for Google Cloud Storage and R2; the bucket's region on AWS. */
    STORAGE_REGION: z.string().default('auto'),
    STORAGE_ACCESS_KEY_ID: z.string().optional(),
    STORAGE_SECRET_ACCESS_KEY: z.string().optional()
  },

  client: {
    NEXT_PUBLIC_APP_URL: z.string().default('http://localhost:3000')
  },

  runtimeEnv: {
    APP_ENV: process.env.APP_ENV,
    APP_ROLE: process.env.APP_ROLE,
    DATABASE_URL: process.env.DATABASE_URL,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    SERPER_API_KEY: process.env.SERPER_API_KEY,
    RESEARCH_MODE: process.env.RESEARCH_MODE,
    IDEATION_PARTS: process.env.IDEATION_PARTS,
    AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
    AI_SPEND_LIMIT_USD: process.env.AI_SPEND_LIMIT_USD,
    AI_DAILY_SPEND_LIMIT_USD: process.env.AI_DAILY_SPEND_LIMIT_USD,
    AI_INBOX_DAILY_LIMIT_USD: process.env.AI_INBOX_DAILY_LIMIT_USD,
    AI_KNOWLEDGE_DAILY_LIMIT_USD: process.env.AI_KNOWLEDGE_DAILY_LIMIT_USD,
    KNOWLEDGE_CRAWL: process.env.KNOWLEDGE_CRAWL,
    MEDIA_POST_TRANSCRIBE: process.env.MEDIA_POST_TRANSCRIBE,
    KNOWLEDGE_RERANK_MODEL: process.env.KNOWLEDGE_RERANK_MODEL,
    JINA_API_KEY: process.env.JINA_API_KEY,
    CRON_SECRET: process.env.CRON_SECRET,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASSWORD: process.env.SMTP_PASSWORD,
    SMTP_FROM: process.env.SMTP_FROM,
    SMTP_TLS_CA_FILE: process.env.SMTP_TLS_CA_FILE,
    SMTP_DAILY_LIMIT: process.env.SMTP_DAILY_LIMIT,
    X_PUBLISHING: process.env.X_PUBLISHING,
    LINKEDIN_PUBLISHING: process.env.LINKEDIN_PUBLISHING,
    THREADS_PUBLISHING: process.env.THREADS_PUBLISHING,
    FACEBOOK_PUBLISHING: process.env.FACEBOOK_PUBLISHING,
    INSTAGRAM_PUBLISHING: process.env.INSTAGRAM_PUBLISHING,
    YOUTUBE_PUBLISHING: process.env.YOUTUBE_PUBLISHING,
    BUFFER_API_URL: process.env.BUFFER_API_URL,
    PUBLISHING_MEDIA_URL: process.env.PUBLISHING_MEDIA_URL,
    BUFFER_CLIENT_ID: process.env.BUFFER_CLIENT_ID,
    BUFFER_CLIENT_SECRET: process.env.BUFFER_CLIENT_SECRET,
    BUFFER_REDIRECT_URI: process.env.BUFFER_REDIRECT_URI,
    BUFFER_SCOPES: process.env.BUFFER_SCOPES,
    POSTIZ_BASE_URL: process.env.POSTIZ_BASE_URL || undefined,
    POSTIZ_JWT_SECRET: process.env.POSTIZ_JWT_SECRET || undefined,
    BUNDLE_SOCIAL_API_KEY: process.env.BUNDLE_SOCIAL_API_KEY || undefined,
    BUNDLE_SOCIAL_API_BASE_URL: process.env.BUNDLE_SOCIAL_API_BASE_URL || undefined,
    BUNDLE_SOCIAL_WEBHOOK_SECRET: process.env.BUNDLE_SOCIAL_WEBHOOK_SECRET || undefined,
    // Empty counts as unset, so TOKEN_ENCRYPTION_KEY stands in.
    BUFFER_TOKEN_ENCRYPTION_KEY: process.env.BUFFER_TOKEN_ENCRYPTION_KEY || undefined,
    // LINKEDIN_TOKEN_ENCRYPTION_KEY is its old name, still read so existing
    // deployments keep decrypting their tokens.
    TOKEN_ENCRYPTION_KEY:
      process.env.TOKEN_ENCRYPTION_KEY || process.env.LINKEDIN_TOKEN_ENCRYPTION_KEY,
    INBOUND_EMAIL_DOMAIN: process.env.INBOUND_EMAIL_DOMAIN,
    MAIL_IMAP_HOST: process.env.MAIL_IMAP_HOST,
    MAIL_IMAP_PORT: process.env.MAIL_IMAP_PORT,
    MAIL_IMAP_USER: process.env.MAIL_IMAP_USER,
    MAIL_IMAP_PASSWORD: process.env.MAIL_IMAP_PASSWORD,
    MAIL_IMAP_TLS_CA_FILE: process.env.MAIL_IMAP_TLS_CA_FILE,
    MAIL_WEBHOOK_SECRET: process.env.MAIL_WEBHOOK_SECRET,
    ADMIN_USER_IDS: process.env.ADMIN_USER_IDS,
    STORAGE_BUCKET: process.env.STORAGE_BUCKET,
    STORAGE_ENDPOINT: process.env.STORAGE_ENDPOINT,
    STORAGE_REGION: process.env.STORAGE_REGION,
    STORAGE_ACCESS_KEY_ID: process.env.STORAGE_ACCESS_KEY_ID,
    STORAGE_SECRET_ACCESS_KEY: process.env.STORAGE_SECRET_ACCESS_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL
  },

  emptyStringAsUndefined: true,
  skipValidation: process.env.SKIP_ENV_VALIDATION === 'true'
})
