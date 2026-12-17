// lib/constants.ts
// Cross-cutting string/number constants for the BnF Corpus Research app.
// Rule: no magic numbers in routes, services, or components — import from here.
// See playbook/constants.md.

import { LOGIN_METHOD } from "@/models/users/schema"

/** Milliseconds in one minute; the unit of every `N * MS_PER_MINUTE` duration. */
export const MS_PER_MINUTE = 60_000

/**
 * The one time zone every date the app prints is formatted in, on the server
 * and in the browser alike (next-intl `timeZone`). Without it the server renders
 * in its own zone (UTC in the cluster) and the browser in the reader's, so the
 * same instant reads as two different days and React rejects the hydration.
 * The users are BnF staff in France; dates are shown on Paris time.
 */
export const APP_TIME_ZONE = "Europe/Paris"

// ---------------------------------------------------------------------------
// Database pool bounds (lib/db.ts) — every query the app sends is bounded
// (CLAUDE_ERROR_PATTERNS §14), so a hung statement or an exhausted pool fails
// instead of wedging the caller and every guard it holds. Same names and
// values as Track B's ingestion pipeline.
// ---------------------------------------------------------------------------

/** Server-side ceiling of one SQL statement (Postgres `statement_timeout`). */
export const DB_STATEMENT_TIMEOUT_MS = 30_000
/** Ceiling of the wait for a pooled connection (pg `connectionTimeoutMillis`). */
export const DB_CONNECTION_TIMEOUT_MS = 10_000

// Prisma's default transaction bounds (2 s wait, 5 s run) are too tight for a
// commit on a large corpus; the transactions that advance a version or commit
// an ingest pass this pair instead.

/** Ceiling of the wait for a transaction to start (Prisma `maxWait`). */
export const DB_TRANSACTION_MAX_WAIT_MS = DB_CONNECTION_TIMEOUT_MS
/** Ceiling of a transaction's run (Prisma `timeout`): room for a few bounded statements plus the advisory-lock wait. */
export const DB_TRANSACTION_TIMEOUT_MS = 60_000
/** The options of a transaction that advances a corpus version or commits an ingest. */
export const DB_LONG_TRANSACTION_OPTIONS = {
  maxWait: DB_TRANSACTION_MAX_WAIT_MS,
  timeout: DB_TRANSACTION_TIMEOUT_MS,
} as const

import { OCR_CORRECTION_MARKING_MODE } from "@/models/notes/schema"
import type { OcrCorrectionMarking } from "@/models/notes/schema"

// ---------------------------------------------------------------------------
// Public documentation (app/[locale]/docs, content/docs/<locale>/<slug>.md).
// The slug list is the ONLY thing that decides which pages exist: the route,
// the static params, the index and the parity test all read it, and nothing
// ever turns a URL segment into a file name without passing `isDocSlug`.
// ---------------------------------------------------------------------------

/** Documentation pages in reading order; the file name is `<slug>.md`. */
export const DOC_SLUGS = [
  "getting-started",
  "three-steps",
  "inventaire",
  "synthese-sourcee",
  "press",
  "sharing",
] as const
export type DocSlug = (typeof DOC_SLUGS)[number]

export function isDocSlug(value: string): value is DocSlug {
  return (DOC_SLUGS as readonly string[]).includes(value)
}

/** Repo-relative directory holding the per-locale markdown: `<dir>/<locale>/<slug>.md`. */
export const DOCS_CONTENT_DIR = "content/docs"

// ---------------------------------------------------------------------------
// Routes — single source of truth for in-app navigation paths.
// Locale prefix is handled by next-intl's <Link>; these are locale-agnostic.
// ---------------------------------------------------------------------------

/** The Constituer page's own URL parameter (the open document); every other
 *  parameter of that page is a corpus filter. */
export const SELECTED_ARK_PARAM = "selectedArk"

export const ROUTES = {
  projects: "/projects",
  constituer: (projectId: string) => `/projects/${projectId}/constituer`,
  ingerer: (projectId: string) => `/projects/${projectId}/ingerer`,
  rechercher: (projectId: string) => `/projects/${projectId}/rechercher`,
  carnet: (projectId: string) => `/projects/${projectId}/rechercher/carnet`,
  admin: "/admin",
  adminOverview: "/admin/overview",
  adminAccounts: "/admin/accounts",
  adminFeedback: "/admin/feedback",
  adminUsage: "/admin/usage",
  adminOcr: "/admin/ocr",
  adminGroups: "/admin/groups",
  adminProjects: "/admin/projects",
  signIn: "/sign-in",
  signUp: "/sign-up",
  /** Public user documentation (app/[locale]/docs). */
  docs: "/docs",
  doc: (slug: DocSlug) => `/docs/${slug}`,
  forgotPassword: "/forgot-password",
  /** The landing's Open Graph card (app/[locale]/(marketing)/og/route.tsx), one per locale. */
  ogImage: "/og",
  /** The public demo request page (WP18.3). */
  demo: "/demo",
  /** The site root: the public landing for anonymous visitors, /projects for signed-in ones. */
  root: "/",
} as const

/** Public pages crawlers may index, in the default locale's form. Feeds the sitemap and robots allow-list. */
export const PUBLIC_ROUTES = [ROUTES.root] as const

/**
 * Path prefixes crawlers must not visit: the workspace, the admin console, the
 * auth pages and the API. Each is disallowed in every locale form by app/robots.ts.
 */
export const ROBOTS_DISALLOWED_ROUTES = [
  ROUTES.projects,
  ROUTES.admin,
  ROUTES.signIn,
  ROUTES.signUp,
  ROUTES.forgotPassword,
  "/api/",
] as const

/**
 * The landing's explainer video (WP18.2 delivers it: an MP4 on object storage
 * with one WebVTT captions track per locale). `null` renders the placeholder
 * region; setting it makes the same slot play the file. No third-party player.
 */
export type LandingVideo = {
  src: string
  captions: readonly { locale: (typeof APP_LOCALES)[number]; src: string }[]
}
export const LANDING_VIDEO: LandingVideo | null = null
/** The id of the video region, the hero's "watch the video" link target. */
export const LANDING_VIDEO_ANCHOR = "video"

/** The audiences the landing names; each is a key under `landing.audience.items`. */
export const LANDING_AUDIENCES = ["researchers", "librarians", "teams"] as const

/** Open Graph `og:locale` (language_TERRITORY) for each app locale. */
export const OG_LOCALE = { fr: "fr_FR", en: "en_GB" } as const satisfies Record<(typeof APP_LOCALES)[number], string>

/** hreflang value for "any other language"; points at the default locale's page. */
export const HREFLANG_DEFAULT = "x-default"

/** Open Graph card size (px): the 1.91:1 ratio social networks crop to. */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const

/**
 * The admin console tabs, in order. The admin tab-nav derives its sequence from
 * this list; `key` matches the route segment and the `admin.nav.*` i18n key.
 */
export const ADMIN_TABS = [
  "overview",
  "accounts",
  "feedback",
  "usage",
  "ocr",
  "groups",
  "projects",
] as const
export type AdminTab = (typeof ADMIN_TABS)[number]

/** Route path for each admin tab. */
export const ADMIN_TAB_HREF: Record<AdminTab, string> = {
  overview: ROUTES.adminOverview,
  accounts: ROUTES.adminAccounts,
  feedback: ROUTES.adminFeedback,
  usage: ROUTES.adminUsage,
  ocr: ROUTES.adminOcr,
  groups: ROUTES.adminGroups,
  projects: ROUTES.adminProjects,
}

/**
 * The three workspace steps, in order. The header step-nav and any progress
 * affordance derive their sequence from this list. `key` matches the route
 * segment and the `nav.*` i18n key.
 */
export const WORKSPACE_STEP = {
  CONSTITUER: "constituer",
  INGERER: "ingerer",
  RECHERCHER: "rechercher",
} as const
export const WORKSPACE_STEPS = [
  WORKSPACE_STEP.CONSTITUER,
  WORKSPACE_STEP.INGERER,
  WORKSPACE_STEP.RECHERCHER,
] as const
export type WorkspaceStep = (typeof WORKSPACE_STEPS)[number]

/**
 * The progression a reader gets: someone with only read access, or working in a
 * derived workspace over a shared corpus. Constituer and Ingérer mutate the
 * corpus and are not theirs to open.
 */
export const RESEARCH_ONLY_STEPS = [WORKSPACE_STEP.RECHERCHER] as const satisfies readonly WorkspaceStep[]

// ---------------------------------------------------------------------------
// Brand assets — the co-brand logos shown in the workspace header and on the
// auth pages. Intrinsic sizes are the files' own, for next/image.
// ---------------------------------------------------------------------------

export const BRAND_ASSET = {
  ALIEN_LOGO: { src: "/brand/logo-w.svg", width: 1048, height: 153 },
  BNF_LOGO: { src: "/brand/bnf-logo-w.png", width: 960, height: 359 },
} as const

// ---------------------------------------------------------------------------
// Authentication — Alien Auth (Authentik) SSO.
// ---------------------------------------------------------------------------

/**
 * Better Auth genericOAuth provider id for Alien Auth (Authentik). Shared
 * verbatim with the alien-agents demo so the OAuth callback path
 * (`/api/auth/oauth2/callback/authentik`) matches the redirect URI registered
 * on the shared Authentik application. Used server-side (lib/auth.ts) and
 * client-side (the sign-in button). It IS the SSO login method stored on
 * `session.login_method` (models/users/schema.ts LOGIN_METHOD), so the value
 * is spelled once, there.
 */
export const OAUTH_PROVIDER_ID = LOGIN_METHOD.AUTHENTIK

/**
 * What the app asks Authentik for at SSO sign-in. `openid` makes it OIDC and
 * yields the id_token that sign-out sends back as `id_token_hint`;
 * `offline_access` + offline access type + consent prompt yield a refresh
 * token. Changing these changes what sign-out can do.
 */
export const AUTHENTIK_OAUTH = {
  SCOPES: ["openid", "email", "profile", "offline_access"],
  ACCESS_TYPE: "offline",
  PROMPT: "consent",
} as const

/**
 * Query keys the auth pages read and write. `next` is the post-sign-in
 * destination, always passed through `safeNextPath` (lib/auth-redirect.ts);
 * written by `requireSessionUser`, read by the sign-in page. `signedOut`
 * carries a SIGNED_OUT_NOTICE (models/users/schema.ts); written by
 * UserService.signOut, read by the sign-in page. The auth e2e script asserts
 * on both.
 */
export const AUTH_QUERY = { NEXT: "next", SIGNED_OUT: "signedOut", ERROR: "error" } as const

/**
 * better-auth's catch-all mount and the email endpoints under it, as
 * better-auth names them (the session.create hook sees these paths:
 * lib/auth-login-method.ts).
 */
export const BETTER_AUTH_BASE_PATH = "/api/auth"
export const BETTER_AUTH_PATH = {
  SIGN_IN_EMAIL: "/sign-in/email",
  SIGN_UP_EMAIL: "/sign-up/email",
} as const

/**
 * The auth endpoints the app's own clients call: better-auth's email sign-up
 * and sign-in, and the app's sign-out route. Used by the sign-in/sign-up
 * clients, the sign-out hook and the e2e/seed scripts.
 */
export const AUTH_ENDPOINT = {
  SIGN_UP_EMAIL: `${BETTER_AUTH_BASE_PATH}${BETTER_AUTH_PATH.SIGN_UP_EMAIL}`,
  SIGN_IN_EMAIL: `${BETTER_AUTH_BASE_PATH}${BETTER_AUTH_PATH.SIGN_IN_EMAIL}`,
  SIGN_OUT: "/api/sign-out",
} as const

/**
 * better-auth's error codes the auth forms tell apart. Anything else reads as
 * the generic failure. INVALID_* / USER_NOT_FOUND → « Identifiants invalides »;
 * *_ALREADY_EXISTS → « adresse déjà utilisée ».
 */
export const BETTER_AUTH_ERROR = {
  INVALID_EMAIL_OR_PASSWORD: "INVALID_EMAIL_OR_PASSWORD",
  INVALID_PASSWORD: "INVALID_PASSWORD",
  USER_NOT_FOUND: "USER_NOT_FOUND",
  USER_ALREADY_EXISTS: "USER_ALREADY_EXISTS",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
  EMAIL_ALREADY_EXISTS: "EMAIL_ALREADY_EXISTS",
} as const

/**
 * The `?error=` codes better-auth appends to the errorCallbackURL when an OAuth
 * sign-in fails at the callback, the ones the sign-in page names on their own.
 */
export const BETTER_AUTH_OAUTH_ERROR = { ACCOUNT_NOT_LINKED: "account_not_linked" } as const

/**
 * The UI locales, French first and default. i18n/routing.ts builds next-intl's
 * routing from these, and models/users/types.ts validates a client-sent locale
 * against them.
 */
export const APP_LOCALES = ["fr", "en"] as const
export const DEFAULT_LOCALE = "fr" satisfies (typeof APP_LOCALES)[number]

/**
 * Wall-clock ceiling on fetching Authentik's OIDC discovery document during
 * sign-out (lib/auth-sso.ts). Sign-out must never hang on an identity
 * provider: past this bound the app session is ended anyway and the user is
 * told the Alien session could not be closed (CLAUDE_ERROR_PATTERNS §14).
 */
export const OIDC_DISCOVERY_TIMEOUT_MS = 5_000

/**
 * Longest `?next=` value accepted. A real in-app path is a few dozen
 * characters; anything near this bound is a crafted payload, and the browser
 * URL limit is the same order of magnitude.
 */
export const SAFE_NEXT_MAX_LENGTH = 2_048

// ---------------------------------------------------------------------------
// Layout geometry — prototype proportions (BnF Corpus Research.dc.html).
// Kept here so no screen hard-codes a magic width/ratio in JSX.
// ---------------------------------------------------------------------------

/** Sessions / picker rail width (prototype: 262px aside). */
export const SESSIONS_RAIL_WIDTH = "16.375rem" // 262px
/** Chat / workspace split on Step 1 — chat 40%, comprehension 60% (doc 01). */
export const CHAT_WORKSPACE_SPLIT = "40% 60%"
/** Document-detail / citation source side panel width (prototype: 380px). */
export const SIDE_PANEL_WIDTH = "23.75rem" // 380px
/** Research chat / reader split on Step 3 — chat 40%, reader 60% (prototype). */
export const RESEARCH_CHAT_SPLIT = "40% 60%"

// ---------------------------------------------------------------------------
// RAG cluster — the data-cluster the corpus is indexed into. Single-cluster
// for now; shown in the research espace sub-header beside the doc count.
// (Prototype label: "cluster-bnf-rag-01 · N docs".)
// ---------------------------------------------------------------------------

export const RAG_CLUSTER_ID = "cluster-bnf-rag-01"

// ---------------------------------------------------------------------------
// Facet bar colors — the 7-hue dataset palette as CSS custom properties.
// Used by the corpus comprehension panel to color-code document types and
// distribution bars (dark-first; the pastel badge classes are light-mode only).
// Mapping mirrors design/BnF Corpus Research.dc.html TYPES (lines 917-925).
// ---------------------------------------------------------------------------

export const DATASET_COLOR_CYCLE = [
  "var(--dataset-1)",
  "var(--dataset-2)",
  "var(--dataset-3)",
  "var(--dataset-4)",
  "var(--dataset-5)",
  "var(--dataset-6)",
  "var(--dataset-7)",
] as const

/** Fixed type → dataset hue mapping from the prototype. */
export const TYPE_DATASET_COLOR: Record<string, string> = {
  press: "var(--dataset-3)",
  image: "var(--dataset-1)",
  estampe: "var(--dataset-6)",
  book: "var(--dataset-2)",
  map: "var(--dataset-4)",
  manuscript: "var(--dataset-7)",
  enlum: "var(--dataset-1)",
  charte: "var(--dataset-4)",
}

/**
 * Number of documents per page in a CorpusSnapshot.
 * Also used as the initial sample size when no pagination cursor is provided.
 * Applies to both the slice-1 "first 25" preview and the slice-2 paginated
 * list (cursor-based pagination uses the same page size).
 */
export const CORPUS_SAMPLE_SIZE = 25

/**
 * Maximum ARKs echoed back in a remove-by-filter DRY RUN preview. The full
 * `matched` count is always reported; this only caps the illustrative sample so
 * a 800-document match does not flood the agent's context. The commit path uses
 * the full matched set regardless — this is a presentation cap, not a limit on
 * what gets removed.
 */
export const CORPUS_REMOVE_PREVIEW_LIMIT = 50

/**
 * Max length of the `reason` note on a corpus mutation (add / remove /
 * remove-by-filter). Stored verbatim as the CorpusVersion `note` (an unbounded
 * text column), so this bound exists only to keep the note a note — not to
 * gate the operation. The previous 300 was too tight: the agent's natural
 * one-to-three-sentence justification routinely overran it, and a Zod
 * `max` violation surfaces to the model as a tool error ("too long") that it
 * burns a turn retrying. Generous headroom over the brief note the prompt asks
 * for, while still rejecting a pasted essay. See lib/agent/tools/corpus.ts and
 * the corpus system prompt.
 */
export const CORPUS_REASON_MAX_LEN = 1_000

/**
 * ARKs per corpus or buffer mutation, whether it comes from the REST routes
 * (POST /corpus/add, /corpus/remove) or from an agent tool (corpus_*, buffer_*).
 */
export const CORPUS_MUTATION_MAX_ARKS = 5_000
/**
 * Length of the human-readable reason on a REST corpus mutation. Tighter than
 * the agent's CORPUS_REASON_MAX_LEN — a form field, not a model's justification.
 */
export const CORPUS_MUTATION_REASON_MAX_CHARS = 300

/**
 * The version note recorded when a librarian removes a document from the
 * detail panel. A stored audit string, not UI chrome: it stays the same in
 * every locale, so it is a constant rather than a translation key.
 */
export const CORPUS_REMOVE_REASON_DETAIL_PANEL = "Retiré du corpus depuis le panneau de notice"

/** ARKs per "retry resolution" call — a per-document user action, not a bulk import. */
export const CORPUS_RETRY_RESOLVE_MAX_ARKS = 50

// ---------------------------------------------------------------------------
// Research buffer ("tampon") — the pre-commit candidate staging area.
// See models/buffer/ and lib/agent/tools/buffer.ts.
// ---------------------------------------------------------------------------

/** Candidate rows per page in a buffer list / snapshot sample. */
export const BUFFER_SAMPLE_SIZE = 25

/** Hits shown in a corpus_search result's `sample` — enough to judge a page,
 *  never the page itself (the buffer holds it). */
export const CORPUS_SEARCH_SAMPLE_SIZE = 8

/** Upper bound on one buffer page (buffer_list, GET /buffer `limit`). */
export const BUFFER_LIST_MAX_LIMIT = 200

/**
 * Field-scoped text filters (`title`, `creator`, `subject` — buffer and
 * corpus): each string at least this long, at most this many strings. A
 * one-letter contains-any matches nearly everything; twenty variants is more
 * than any real spelling list.
 */
export const TEXT_FILTER_MIN_CHARS = 2
export const TEXT_FILTER_MAX_VALUES = 20
/** Values per coded filter list (`type`, `lang`, `source`, `kind`). */
export const FILTER_LIST_MAX_VALUES = 20
/** Longest language value a filter accepts — the store holds BnF's own
 *  language strings, the longest seen being « sans contenu linguistique ». */
export const LANG_FILTER_MAX_CHARS = 40

/** Candidate rows the Constituer buffer panel requests (a curation buffer is
 *  bounded, so one page comfortably shows the working set). */
export const BUFFER_PANEL_LIMIT = 100

/**
 * Max candidate count under which the corpus agent may `buffer_commit` WITHOUT
 * an explicit `ask_user` confirmation. Above it, the agent narrates the count
 * and asks before committing (large, hard-to-reverse corpus growth). A commit
 * always advances a corpus version, so this is a deliberately conservative
 * floor — tune against real BnF sessions.
 */
export const BUFFER_AUTO_COMMIT_MAX = 200

/**
 * Per-source page ceilings for a `corpus_search` call — the BnF's own: Gallica
 * SRU serves ≤ 50 records per page, the catalogue ≤ 1000
 * (bnf_search_catalogue `maximum_records`). See incident 2026-09-30: a flat 50
 * cap made a 3 000-record catalogue sweep cost 60 calls instead of 3, each one
 * drawing on the shared catalogue quota. A request above the chosen source's
 * ceiling is refused with a structured result, never silently clamped.
 */
export const BUFFER_SEARCH_MAX_PAGE_SIZE_BY_SOURCE = { gallica: 50, catalogue: 1000 } as const
/**
 * Default page size per source when the agent omits `maximum_records`. The
 * catalogue default is deliberately large: each call costs BnF quota, and the
 * returned summary stays compact whatever the page size (CLAUDE_ERROR_PATTERNS
 * §14 — the page, not the context, is what grows).
 */
export const BUFFER_SEARCH_DEFAULT_PAGE_SIZE_BY_SOURCE = { gallica: 50, catalogue: 500 } as const

/**
 * Version of the buffer classification (canonical docType + docTypeRaw,
 * canonical lang, arkKind — lib/buffer/classify.ts). Every row written by
 * registerCandidates carries it; the boot-time reclassifier
 * (lib/buffer/reclassify.ts) rewrites rows below it once, so bumping this when
 * the vocabulary changes re-runs the mapping over every existing row
 * automatically. 0 = a row written before the v2 buffer (raw dc:type labels).
 */
export const BUFFER_CLASSIFIER_VERSION = 1
/** Rows per reclassifier batch (one transaction each); ~87 batches for the
 *  86 765 prod rows at the first boot, then the version gate makes it a no-op. */
export const BUFFER_RECLASSIFY_BATCH_SIZE = 1_000
/** Wall-clock ceiling of one reclassifier run; an unfinished run resumes on
 *  the next sweep (BUFFER_RECLASSIFY_SWEEP_INTERVAL_MS). */
export const BUFFER_RECLASSIFY_MAX_MS = 5 * 60_000
/** How often the reclassifier is retried while rows remain below the version
 *  (a finished run costs one empty query). */
export const BUFFER_RECLASSIFY_SWEEP_INTERVAL_MS = 15 * 60_000

// Background enrichment of BARE buffer rows (buffer_add stages ARKs only) —
// lib/buffer/enricher.ts. Cost: a same-project Document is copied for free;
// anything else is one broker-routed OAI-PMH GetRecord (Gallica) or catalogue
// SRU query per ARK, on the broker's `external` bucket (120/min, shared) —
// about 8–9 minutes per 1 000 ARKs. Never the 40/min manifest bucket, which is
// the ingestion bottleneck.

/** ARKs resolved per enrichment batch (one bounded client fan-out). */
export const BUFFER_ENRICH_BATCH_SIZE = 30
/** Batches per drain pass — a pass touches at most 600 rows, so one kick can
 *  never spin unboundedly (CLAUDE_ERROR_PATTERNS §14); the rest waits for the
 *  next kick or the periodic sweep. */
export const BUFFER_ENRICH_DRAIN_MAX_BATCHES = 20
/** Attempts per row before it is marked failed (a BnF "unknown ARK" is failed
 *  at once). Transient failures are retried by the next pass, never in-loop. */
export const BUFFER_ENRICH_MAX_ATTEMPTS = 3
/** Backoff before a failed row is retried: this, doubled per attempt (1, 2,
 *  4 min) — a broker 429/503 burst is not burned through in seconds. */
export const BUFFER_ENRICH_RETRY_BASE_MS = 60_000
/** Wall-clock ceiling of one drain (all its passes): under the 3-minute sweep
 *  interval, so a slow drain ends before the next sweep would start another. */
export const BUFFER_ENRICH_DRAIN_MAX_MS = 150_000

/**
 * The seq assigned to the first (empty) CorpusVersion created by
 * ProjectService.create(). Invariant 1: every project always has a head.
 */
export const PROJECTS_INITIAL_VERSION_SEQ = 1

/**
 * Minimum width (%) the Ingérer progress bar renders once a run is live, so a
 * just-started job never shows an empty bar. See CardIngestPanel's running mode.
 */
export const INGEST_PROGRESS_MIN_PCT = 2

// ---------------------------------------------------------------------------
// Chat streaming presentation
// ---------------------------------------------------------------------------

/**
 * Cadence (ms) of the client-side reveal that smooths chunky model deltas into
 * a steady word-by-word "typewriter" cadence — mirrors the @alien/chat-sdk
 * smoother default (25ms / word). See components/layouts/corpus/streaming-markdown.tsx.
 */
export const CHAT_STREAM_REVEAL_MS = 25

/**
 * Request header carrying the UI locale on every chat request. The chat-sdk
 * handler consumes the POST body before calling the `system(req)` callback,
 * so the locale must ride a header, not the body. Sent by
 * hooks/api/turn-stream.ts; read by lib/locale.ts (resolveRequestLocale) —
 * it drives the working language of the agent's system prompt.
 */
export const LOCALE_HEADER = "x-app-locale"

/**
 * MCP protocol version sent in the `initialize` handshake. The BnF MCP
 * (mcp-base) runs *stateless*: `initialize` returns no `Mcp-Session-Id` and
 * each request is self-contained, so the session header is optional and must
 * not be required. The handshake is still performed for forward-compat with a
 * stateful server (it echoes a session id if one is returned). See
 * lib/mcp/session.ts.
 */
export const MCP_PROTOCOL_VERSION = "2025-06-18"

/** The `jsonrpc` member of every MCP (JSON-RPC 2.0) request, and of the responses the clients accept. */
export const JSON_RPC_VERSION = "2.0" as const

/** The media types of the streamable-HTTP transport: requests are JSON; a reply is JSON or an SSE stream. */
export const MEDIA_TYPE_JSON = "application/json"
export const MEDIA_TYPE_EVENT_STREAM = "text/event-stream"

/** `Accept` of every MCP POST: the transport answers in JSON or as an SSE stream. */
export const MCP_ACCEPT_HEADER = `${MEDIA_TYPE_JSON}, ${MEDIA_TYPE_EVENT_STREAM}`

/** The header naming a body's media type, on MCP requests and replies (HTTP headers are case-insensitive). */
export const HTTP_CONTENT_TYPE_HEADER = "content-type"

/** Every MCP call, handshake or tool call, is a POST. */
export const MCP_HTTP_METHOD = "POST"

/** The JSON-RPC methods the MCP clients send. */
export const MCP_RPC_METHOD = {
  INITIALIZE: "initialize",
  TOOLS_CALL: "tools/call",
} as const

/** Prefix of the data line of an SSE frame; the rest of the line is the JSON-RPC envelope. */
export const SSE_DATA_PREFIX = "data: "

/** Characters of a failed MCP reply (or of text that is not JSON) quoted in an error message. */
export const MCP_DIAGNOSTIC_EXCERPT_CHARS = 200

/** The streamable-HTTP session header, on `initialize`'s response and on every later request (HTTP headers are case-insensitive). */
export const MCP_SESSION_HEADER = "mcp-session-id"

/**
 * Keys of an MCP `tools/call` result body, as the two shapes spell them (read by
 * lib/mcp/tool-result.ts). The old envelope is `{ success, data, error, status_code,
 * problems }`; the SDS-1244 contract returns the result object itself and puts a
 * failure under `error: { message, code?, status_code?, problems? }`.
 */
export const MCP_RESULT_KEY = {
  SUCCESS: "success",
  DATA: "data",
  ERROR: "error",
  MESSAGE: "message",
  CODE: "code",
  STATUS_CODE: "status_code",
  PROBLEMS: "problems",
  NOTICES: "notices",
} as const

/** clientInfo sent in the MCP `initialize` handshake. */
export const MCP_CLIENT_NAME = "bnf-corpus-research"
export const MCP_CLIENT_VERSION = "0.1.0"

/** Max in-flight DIRECT HTTP calls when resolving a batch of ARKs. Kept gentle:
 * the direct/broker path hits oai.bnf.fr / catalogue.bnf.fr, and catalogue.bnf.fr's
 * SRU rate-limits (HTTP 429) aggressive bursts. */
export const BNF_DIRECT_CONCURRENCY = 4

/** Total call attempts (1 initial + N-1 retries) per MCP request. */
export const BNF_MCP_RETRY_ATTEMPTS = 3

/** Base retry delay in ms (before jitter). Doubles on each attempt. */
export const BNF_MCP_RETRY_BASE_MS = 500

/** Maximum retry delay cap in ms (before jitter). */
export const BNF_MCP_RETRY_CAP_MS = 8_000

/**
 * Per-attempt wall-clock ceiling for a single MCP HTTP call (handshake or
 * tools/call). Bounds every MCP `await` so a stalled transport cannot hang the
 * agent turn indefinitely (CLAUDE_ERROR_PATTERNS §14). Applied per retry
 * attempt, combined with the caller's turn AbortSignal.
 */
export const BNF_MCP_TIMEOUT_MS = 30_000

// ---------------------------------------------------------------------------
// Data-cluster MCP (real RAG) — see lib/cluster/datacluster-mcp-client.ts
// Same Streamable-HTTP / JSON-RPC contract as the BnF MCP (shared session +
// retry helpers in lib/mcp/), so the protocol/client constants above are
// reused; only the retry/timeout tuning is restated for clarity.
// ---------------------------------------------------------------------------

/** Total call attempts (1 initial + N-1 retries) per data-cluster MCP request. */
export const DATACLUSTER_MCP_RETRY_ATTEMPTS = 3

/** Base retry delay in ms (before jitter). Doubles on each attempt. */
export const DATACLUSTER_MCP_RETRY_BASE_MS = 500

/** Maximum retry delay cap in ms (before jitter). */
export const DATACLUSTER_MCP_RETRY_CAP_MS = 8_000

/**
 * Per-attempt wall-clock ceiling for a single data-cluster MCP HTTP call.
 * Bounds every await so a stalled transport cannot hang the research turn
 * (CLAUDE_ERROR_PATTERNS §14). Vector search is typically < 100ms server-side.
 */
export const DATACLUSTER_MCP_TIMEOUT_MS = 30_000

/** Slug prefix of a project's data-cluster dataset: `bnf-<projectId>`. */
export const DATACLUSTER_DATASET_SLUG_PREFIX = "bnf-"

/** Page size used when listing datasets to resolve a project's dataset id. */
export const DATACLUSTER_LIST_PAGE_SIZE = 100

/** The `response_format` the app asks the data-cluster MCP's list, get and keyword tools for. */
export const DATACLUSTER_RESPONSE_FORMAT = { JSON: "json" } as const

/**
 * What an ARK lookup — an empty keyword search filtered on the ark, scoped to
 * the project's dataset — is called in errors and in the tenancy check, which
 * otherwise names the MCP tool it checked.
 */
export const ARK_LOOKUP_LABEL = "ARK lookup"

/**
 * The two modes of `datacluster_get_entry_content` whose replies must carry
 * pagination fields (the third, full mode, returns the raw payload). The
 * values name the mode in protocol-error messages.
 */
export const ENTRY_CONTENT_MODE = {
  PAGINATED: "paginated",
  OFFSET_ONLY: "offset-only",
} as const
export type EntryContentMode = (typeof ENTRY_CONTENT_MODE)[keyof typeof ENTRY_CONTENT_MODE]

/** Default number of passages requested per RAG query when the agent omits k. */
export const RAG_DEFAULT_K = 12

/**
 * `modelVersion` the fake cluster (CLUSTER_MODE=fake) reports on every
 * rag_query. The quote harness refuses to score a run whose rag_query answered
 * with anything else: a real cluster would make its fixtures meaningless.
 */
export const FAKE_RAG_MODEL_VERSION = "fake-rag-v1"

/**
 * Characters `rag_get_text` returns when the agent omits `charLimit`. The
 * upstream MCP's own default is the opposite (0 = the whole document), so the
 * app applies its documented default itself rather than inherit a whole
 * multi-hundred-folio volume into the turn.
 */
export const RAG_GET_TEXT_DEFAULT_CHAR_LIMIT = 4_000

/** Longest slice rag_get_text serves in one call (a few thousand is the advice). */
export const RAG_GET_TEXT_MAX_CHAR_LIMIT = 20_000

/** Shortest / longest query text the rag tools accept. */
export const RAG_QUERY_MIN_CHARS = 3
export const RAG_QUERY_MAX_CHARS = 500

/** Most passages one rag_query may ask for. */
export const RAG_QUERY_MAX_K = 50

/** Entry hits rag_keyword_search returns when the agent does not say, and at most. */
export const RAG_KEYWORD_DEFAULT_LIMIT = 20
export const RAG_KEYWORD_MAX_LIMIT = 100

// ---------------------------------------------------------------------------
// Quote integrity — the note-write quote check (lib/citations/quote-check.ts)
// and the prompt rules it backs (feedback-2026-09-29 #7 / #8).
// ---------------------------------------------------------------------------

/**
 * How the agent marks an OCR word it corrected inside a quote. **BnF-confirmable
 * house convention** (feedback-2026-09-29 #8): brackets by default because a
 * reader cannot otherwise tell what the agent touched; `SILENT` is the one-line
 * alternative. The prompt text, the tool hint and the guard all render from it.
 */
export const OCR_CORRECTION_MARKING: OcrCorrectionMarking =
  OCR_CORRECTION_MARKING_MODE.BRACKETED_WORD

/** At most this many `[…]` per quote — the upper end of BnF's "one or two". */
export const QUOTE_MAX_ELISIONS = 2

/** Spans shorter than this are terms and titles (« Le Figaro »), not quotes. */
export const QUOTE_MIN_CHECKED_WORDS = 4

/** Source words a `[…]` may skip — about one sentence (D7). */
export const ELISION_MAX_GAP_WORDS = 40

/** Character edits allowed between a quote word and its source word (D14). */
export const QUOTE_FUZZY_MAX_EDIT = 2

/** Share of a segment's words that may be fuzzy matches, floor 1 (D14). */
export const QUOTE_FUZZY_WORD_RATIO = 0.2

/** Source words one `[illisible]` may stand for (1 to this many). */
export const QUOTE_ILLEGIBLE_MAX_WORDS = 6

/** Distinct cited ARKs fetched per note write; the rest are `unverifiable`. */
export const QUOTE_CHECK_MAX_SOURCES = 12

/** Parallel document fetches during one check. */
export const QUOTE_CHECK_CONCURRENCY = 4

/** Wall-clock ceiling of one check; past it, pending quotes are `unverifiable`. */
export const QUOTE_CHECK_BUDGET_MS = 20_000

/** Characters of a flagged quote echoed back to the agent in a warning. */
export const QUOTE_WARNING_EXCERPT_CHARS = 160

/**
 * Unclosed « / “ marks the quote extractor recovers past in one Markdown
 * block. Each recovery rescans the rest of the block, so this bounds the work
 * a body full of stray marks can cost; past it, the rest of the block is not
 * scanned: the marks found are reported, and the unscanned rest is reported
 * once as `unscanned_rest_of_block` (the check is then `partial`).
 */
export const QUOTE_UNBALANCED_MARKS_MAX_PER_BLOCK = 20

/** Steps a synchronous quote-check loop (extraction, tokenisation, alignment) takes between two deadline checks. */
export const QUOTE_MATCH_DEADLINE_STRIDE = 1_024

// ---------------------------------------------------------------------------
// Background document metadata resolution (the Document table is the queue)
// ---------------------------------------------------------------------------

/**
 * How many times the resolver retries a single ARK before flipping it to
 * `failed`. A transient MCP outage increments the attempt count but leaves the
 * row `pending` until this ceiling is reached, so it is retried on the next
 * kick / boot resume.
 */
export const RESOLVE_MAX_ATTEMPTS = 5

/**
 * Backoff before a failed resolve is retried: this, doubled per attempt (1, 2,
 * 4, 8 min), capped at RESOLVE_RETRY_CAP_MS. A broker 429/503 burst is not
 * burned through in seconds. Mirrors BUFFER_ENRICH_RETRY_BASE_MS.
 */
export const RESOLVE_RETRY_BASE_MS = 60_000

/**
 * Upper bound of the resolve backoff, so a row never waits unboundedly for its
 * next attempt however the base and the attempt count are tuned. 30 min keeps a
 * long BnF outage from being retried every few minutes without parking rows for
 * hours.
 */
export const RESOLVE_RETRY_CAP_MS = 30 * 60 * 1_000

/**
 * Wall-clock ceiling of one resolve drain (all its batches and reruns). Under
 * the 3-minute RESOLVE_SWEEP_INTERVAL_MS, so a slow drain ends before the next
 * sweep would start another and drains cannot overlap sweeps. Rows cut off by
 * the deadline stay pending. Mirrors BUFFER_ENRICH_DRAIN_MAX_MS.
 */
export const RESOLVE_DRAIN_MAX_MS = 150_000

/** ARKs resolved per drainer batch (one MCP fan-out; ≤ MCP 50-hit cap). */
export const RESOLVE_BATCH_SIZE = 30

/**
 * Safety bound on the drain loop: at most this many batches per drain run, so a
 * single invocation can never spin unboundedly (CLAUDE_ERROR_PATTERNS §14).
 * Anything still pending after this is picked up by the next kick / boot.
 */
export const RESOLVE_DRAIN_MAX_BATCHES = 50

/**
 * Cadence of the background resolve sweep. `corpus_add` kicks a drain and boot
 * resumes one, but a transient BnF outage (e.g. a 429 burst on catalogue.bnf.fr)
 * leaves rows `pending` with no further trigger — they would never recover
 * without a new add or a restart. This periodic sweep re-drains any project with
 * pending stubs so resolution is self-healing. Each pass increments
 * resolveAttempts, so a genuinely-unresolvable ARK still terminates at
 * RESOLVE_MAX_ATTEMPTS. 3 min: prompt recovery without hammering BnF.
 */
export const RESOLVE_SWEEP_INTERVAL_MS = 3 * 60 * 1_000

/** Periodic sweep for buffer rows a restart or a transient outage left
 *  pending enrichment (lib/buffer/enricher.ts) — same cadence as the resolver. */
export const BUFFER_ENRICH_SWEEP_INTERVAL_MS = RESOLVE_SWEEP_INTERVAL_MS

/**
 * How often the comprehension panel re-fetches the corpus snapshot while
 * documents are still resolving in the background, so newly-resolved titles /
 * facets appear without a manual refresh. Polling stops once pendingCount is 0.
 */
export const CORPUS_RESOLVE_POLL_MS = 4_000

// ---------------------------------------------------------------------------
// Direct BnF HTTP client (lib/bnf/direct.ts)
// ---------------------------------------------------------------------------
// Metadata resolution fetches gallica.bnf.fr / catalogue.bnf.fr DIRECTLY rather
// than through the BnF MCP, whose Gallica path routes via the platform
// External-API Gateway connector (a flaky extra hop that returns "Connection
// failed" when the connector is down). gallica.bnf.fr sits behind Cloudflare,
// which 403s default clients and rejects the IPv6 TLS handshake here — so the
// direct client pins IPv4 and sends a browser User-Agent.

/** Browser-like UA so Cloudflare does not 403 direct gallica.bnf.fr requests. */
export const BNF_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

/** Per-attempt wall-clock ceiling for a single direct BnF HTTP call. */
export const BNF_HTTP_TIMEOUT_MS = 30_000

/**
 * Per-pass wall-clock budget for canonicalizing a batch of catalogue (`cb…`)
 * ARKs to their digitized Gallica equivalent (BnfDirectClient.canonicalizeArks).
 * This runs in the BACKGROUND canonicalizer (lib/documents/canonicalizer.ts),
 * NOT in the add path — `corpus_add` returns instantly and the notice is
 * upgraded out-of-band — so the budget no longer bounds a user-facing request;
 * it only caps how long one detached drain pass may run before yielding
 * (CLAUDE_ERROR_PATTERNS §14). Still used by the on-demand
 * CorpusService.promoteNotice() too. Only `cb…` ARKs incur it; Gallica adds
 * never reach the canonicalizer.
 */
export const BNF_CANONICALIZE_BUDGET_MS = 12_000

/**
 * Safety bound on the canonicalize drain loop: at most this many pending
 * notices are processed per pass, so a single detached run can never spin
 * unboundedly (CLAUDE_ERROR_PATTERNS §14). Anything still `pending` after this
 * is picked up by the next kick / periodic sweep / boot resume.
 */
export const CANONICALIZE_DRAIN_MAX = 500

/**
 * Notices classified per sub-batch within a drain pass. Each sub-batch gets a
 * fresh BNF_CANONICALIZE_BUDGET_MS window, so the budget stays meaningful (a
 * single 500-notice fan-out under one 12 s budget would abort most lookups and
 * wrongly flip them to api_error). Sized so one sub-batch comfortably finishes
 * inside the budget at BNF_DIRECT_CONCURRENCY.
 */
export const CANONICALIZE_BATCH_SIZE = 25

/**
 * Cadence of the background canonicalize sweep. `corpus_add` kicks a drain and
 * boot resumes one, but a transient data.bnf.fr/SRU outage would leave notices
 * `pending` with no further trigger. This periodic sweep re-drains any project
 * with pending notices so canonicalization is self-healing. A pass that hits a
 * hard error flips the notice to `api_error` (terminal for the auto-loop; the
 * detail panel's manual "promote" remains), so the sweep cannot hammer BnF on a
 * genuinely-undigitized notice. Shares the resolver's 3-min cadence.
 */
export const CANONICALIZE_SWEEP_INTERVAL_MS = RESOLVE_SWEEP_INTERVAL_MS

/**
 * Ceiling on one database await in the resolver and canonicalizer drainers.
 * Prisma takes no per-query signal, so the await is raced against this deadline
 * (lib/async/deadline.ts) and fails loudly instead of hanging the drain.
 */
export const DRAINER_DB_TIMEOUT_MS = 15_000

/**
 * Ceiling on the canonicalizer's membership swap: it waits for the project's
 * advisory lock (a concurrent corpus mutation holds it) before it writes, so it
 * gets a longer budget than a plain read.
 */
export const CANONICALIZE_SWAP_TIMEOUT_MS = 60_000

// ---------------------------------------------------------------------------
// OCR quality (feedback 2026-09-29 #7 — ai-memories/tech/repos/bnf/
// feedback-2026-09-29, Track B)
// ---------------------------------------------------------------------------
// The worker records each prepared folio's OCR source and, for ALTO folios,
// the mean word confidence (WC) in its per-ARK `ocr-quality/<slug>.json`
// artifact. The app pulls those artifacts into DocumentOcr / DocumentFolio
// (lib/documents/ocr-sync.ts) and decides "low" at READ time against the
// threshold below, so changing it applies retroactively to every note.

/**
 * Per-folio mean ALTO word confidence (WC) below which a cited folio is "low
 * OCR": a marker on its citation pill plus the note-level BnF disclaimer.
 * Strict `<` (0.80 itself is not low). Leo, 2026-09-30. The ONLY place the
 * number appears — every comparison goes through isLowOcr()
 * (models/documents/schema.ts).
 */
export const OCR_LOW_QUALITY_THRESHOLD = 0.8

/**
 * Cadence of the OCR-quality sync sweep (instrumentation.ts). The terminal
 * ingest callback kicks a sync for its ARKs; the sweep re-pulls every indexed
 * ARK still pending (and, through it, drives the backfill of documents indexed
 * before the feature). Shares the resolver's 3-min cadence.
 */
export const OCR_SYNC_SWEEP_INTERVAL_MS = RESOLVE_SWEEP_INTERVAL_MS

/** ARKs per POST /ocr-quality/sync call — equals the worker's OCR_SYNC_MAX_ARKS. */
export const OCR_SYNC_BATCH_SIZE = 100

/**
 * Safety bound on one sync cycle: at most this many batches, so a single sweep
 * can never spin unboundedly (CLAUDE_ERROR_PATTERNS §14). What is still pending
 * afterwards is picked up by the next sweep.
 */
export const OCR_SYNC_MAX_BATCHES_PER_CYCLE = 10

/** A `building` row is asked again after this long (the worker is still building it). */
export const OCR_SYNC_BUILDING_RECHECK_MS = OCR_SYNC_SWEEP_INTERVAL_MS

/** An `unavailable` row is asked again after this long (24 h). */
export const OCR_SYNC_UNAVAILABLE_RECHECK_MS = 24 * 60 * 60 * 1_000

/**
 * After this many consecutive rejections (a 400 naming the ARK, an artifact of
 * the expected version failing its schema) OR outage strikes (failed ALONE,
 * twice, bracketed by answered controls — lib/documents/ocr-sync.ts), an ARK
 * is `quarantined`: rechecked on the long quarantine backoff below, at once on
 * a re-ingest's resync. One poison ARK must never starve the sweep
 * (CLAUDE_ERROR_PATTERNS §10).
 */
export const OCR_SYNC_MAX_ATTEMPTS = 5

/**
 * An artifact of another version than the app reads (`incompatible`, a deploy
 * mismatch) is asked again after this long (24 h).
 */
export const OCR_SYNC_INCOMPATIBLE_RECHECK_MS = 24 * 60 * 60 * 1_000

/**
 * Quarantine is a long backoff, never a terminal state: a `quarantined` ARK
 * (worker_fails_alone or sync_rejected) is asked again after 24 h, doubling
 * per further failure up to 7 days, and recovers fully on any answer — so a
 * false quarantine heals itself.
 */
export const OCR_SYNC_QUARANTINE_RECHECK_BASE_MS = 24 * 60 * 60 * 1_000
export const OCR_SYNC_QUARANTINE_RECHECK_MAX_MS = 7 * 24 * 60 * 60 * 1_000

/**
 * The control that proves the worker up (lib/documents/ocr-sync.ts) rotates
 * among this many most recently synced `available` ARKs without an outage on
 * record, so one bad control is never asked for ever.
 */
export const OCR_SYNC_CONTROL_POOL = 10

/** Backoff of a contract-failing ARK: base × 2^(attempt − 1), capped. */
export const OCR_SYNC_REJECT_BACKOFF_BASE_MS = OCR_SYNC_SWEEP_INTERVAL_MS
export const OCR_SYNC_REJECT_BACKOFF_MAX_MS = OCR_SYNC_UNAVAILABLE_RECHECK_MS

/**
 * Wall-clock ceiling of one drain. Every request and write of the drain is
 * cancelled at this deadline, and no batch starts unless its worst-case cost
 * (OCR_SYNC_BATCH_WRITE_MARGIN_MS + the worker request timeout) still fits.
 * A sweep that fires while a drain runs is folded into it (re-entrancy guard).
 */
export const OCR_SYNC_DRAIN_DEADLINE_MS = 10 * 60 * 1_000

/** Worst-case time to write one batch's answer (≤ OCR_SYNC_BATCH_SIZE per-ARK transactions). */
export const OCR_SYNC_BATCH_WRITE_MARGIN_MS = 15_000

/**
 * The one exponential schedule of the sync's transport and exchange failures:
 * base × 2^(failures − 1), capped (3, 6, 12, 24, 48 min, then 1 h). It paces
 * the WHOLE sync after an exchange-level contract break (401/403/413, an
 * envelope that does not parse), a CORPUS's turn after its batch failed on the
 * transport, and an ARK asked alone after it failed on the transport.
 */
export const OCR_SYNC_BACKOFF_BASE_MS = OCR_SYNC_SWEEP_INTERVAL_MS
export const OCR_SYNC_BACKOFF_MAX_MS = 60 * 60 * 1_000

/**
 * Requests one drain may spend asking ARKs ALONE (the ARKs of a batch that
 * failed on the transport twice), the controls of their strike brackets
 * included (lib/documents/ocr-sync.ts). While the worker answers them, a lone
 * ARK costs one request (the previous answer opens its bracket), so a 100-ARK
 * batch is gone through in about 10 drains; a strike costs 4 more (two
 * controls, the second ask). Measured with a poison at position 0 of 100
 * (tests/models/documents/ocr-sync-pg.test.ts): the 99 others served and the
 * poison quarantined in 23 drains (69 min). A worker outage costs one failed
 * control per drain.
 */
export const OCR_SYNC_ISOLATION_BUDGET = 10

/**
 * Ceiling on one database await in the OCR-quality paths (the drainer and the
 * agent-tool reads). Prisma takes no per-query signal, so the await is raced
 * against this deadline (lib/async/deadline.ts) and fails loudly.
 */
export const OCR_DB_TIMEOUT_MS = 10_000

/**
 * Ceiling on one database await on an agent tool-call path outside the OCR
 * reads (the ingested-corpus guard, the note reads of the note tools): the
 * await is raced against it and the turn's signal (lib/async/deadline.ts).
 */
export const TOOL_DB_TIMEOUT_MS = 10_000


/**
 * Largest progress-callback body the unauthenticated route reads and HMACs.
 * A terminal event carries per-document error entries; 4 MiB holds thousands
 * of them. Above it the route answers the uniform rejection without reading.
 */
export const PROGRESS_CALLBACK_MAX_BODY_BYTES = 4 * 1024 * 1024

/**
 * How long the progress route waits for a callback body: a trickling body is
 * refused (the uniform 401) instead of being held up to Node's 300 s
 * requestTimeout. The worker posts a few KiB at once; 15 s is generous.
 */
export const PROGRESS_CALLBACK_BODY_READ_MS = 15_000

/**
 * Sanity cap on the folios one worker artifact may carry — above any worker
 * MAX_OCR_PAGES. A response beyond it is a contract break, not a big document.
 */
export const OCR_SYNC_MAX_FOLIOS_PER_DOC = 1_000

/** Low-OCR folio numbers listed per document in a rag_keyword_search hit / doc_get result. */
export const RAG_OCR_LOW_FOLIOS_MAX = 20

/**
 * The folio heading worker-v2's assembleMarkdown writes into an entry's
 * processed text (worker-v2/src/live/cluster.ts, `## Folio N`). A worker
 * contract: rag_get_text reads the folios of a text slice from it. Iterate it
 * with String.prototype.matchAll (which clones the regex), never with .exec on
 * this shared instance — it is a stateful /g regex.
 */
export const PROCESSED_TEXT_FOLIO_HEADING = /^## Folio (\d+)$/gm

/** File name of a whole-carnet Markdown export (in-espace Carnet and the Carnet page). */
export const CARNET_EXPORT_FILENAME = "carnet-de-recherche.md"

// ---------------------------------------------------------------------------
// Agent runtime
// ---------------------------------------------------------------------------

/** Claude model id used for both the corpus and research agent loops.
 * Must be a Sonnet-class model per the design spec (design/docs/08-prompting).
 * A bare Claude id is auto-namespaced to `anthropic/claude-sonnet-4-6` under the
 * OpenRouter provider (@alien/chat-sdk), so this constant serves both providers. */
export const AGENT_MODEL = "claude-sonnet-4-6"

/** App-attribution name sent to OpenRouter as the `X-Title` header (shown on the
 * OpenRouter dashboard). Only used when AGENT_PROVIDER=openrouter; ignored under
 * the direct-Anthropic provider. The companion `HTTP-Referer` (site URL) is
 * derived from `env.APP_URL` in the chat handler — it is NOT a constant here
 * because constants.ts is client-safe and must never import the server-only env. */
export const OPENROUTER_APP_NAME = "Alien × BnF"

/**
 * The curated allow-list of models the UI selector may pick from — ONLY meaningful
 * under AGENT_PROVIDER=openrouter (the selector is hidden under the anthropic
 * provider). An explicit allow-list, not free text, so a tester can never route
 * to an arbitrary / mistyped model (uncontrolled spend, hard 4xx). Every `id` is
 * an OpenRouter `vendor/model` slug verified live against the gateway's model
 * list. `labelKey` is an i18n key under the `models` namespace (NOT the raw id —
 * ids carry dots/slashes that collide with next-intl's key nesting); the display
 * name lives in messages/{fr,en}.json. The first entry is the default.
 *
 * DATA-RETENTION GUARDRAIL: this deployment mandates zero-data-retention (ZDR)
 * routing on OpenRouter. Only models with at least one ZDR-capable endpoint may
 * appear here — otherwise OpenRouter 404s the turn ("No endpoints found matching
 * your data policy (Zero data retention)") and the librarian sees a dead model.
 * Verified live (2026-08-03): `mistralai/mistral-medium-3-5` (only provider:
 * Mistral) and `qwen/qwen3.7-max` (only provider: Alibaba) have NO ZDR endpoint,
 * so both were removed. Re-check ZDR availability before adding any new model.
 */
export const AGENT_AVAILABLE_MODELS = [
  { id: "z-ai/glm-5.2", labelKey: "glm52" },
  { id: "anthropic/claude-sonnet-4.6", labelKey: "claudeSonnet46" },
  { id: "google/gemini-3.5-flash", labelKey: "gemini35Flash" },
  { id: "deepseek/deepseek-v4-pro", labelKey: "deepseekV4Pro" },
] as const

export type AgentModelId = (typeof AGENT_AVAILABLE_MODELS)[number]["id"]

/** Which gateway drives the agent — mirrors the `AGENT_PROVIDER` env enum, but
 * declared here (client-safe) so client components can be typed by it without
 * importing the server-only `env`. The page reads `env.AGENT_PROVIDER` and
 * passes it down as a prop. */
export type AgentProvider = "anthropic" | "openrouter"

/** Default selected model under the openrouter provider — the first allow-list
 * entry (GLM 5.2, `z-ai/glm-5.2`). The set of valid ids is AGENT_AVAILABLE_MODELS;
 * this is the one pre-selected when a session starts, and the model selector
 * stays collapsed to a bare icon while it is in effect (the name only appears
 * once the user switches away from it). Distinct from AGENT_MODEL (the bare
 * `claude-sonnet-4-6` the direct-Anthropic path uses): here the id is already
 * vendor-namespaced for the gateway. */
export const AGENT_DEFAULT_MODEL: AgentModelId = AGENT_AVAILABLE_MODELS[0].id

/** Hard cap on tool-loop iterations per turn — a runaway-loop backstop, NOT a
 * working limit. Set well above any legitimate research/corpus turn (which
 * chains search → resolve → add → memory → note, realistically well under 20)
 * so normal work never trips it, while a stuck/looping agent still gets stopped
 * (CLAUDE_ERROR_PATTERNS §14: no unbounded loops). The chat-sdk default is 12;
 * passed to the runner as `maxToolTurns`. */
export const AGENT_MAX_ITERATIONS = 100

// ---------------------------------------------------------------------------
// Generalist sub-agents (spawn_research) — see agent-context-survival plan
// ---------------------------------------------------------------------------

/** Tool-loop ceiling for a spawned sub-agent's OWN loop. Lower than the parent
 * (AGENT_MAX_ITERATIONS): a sub-agent runs a focused sweep, not an open-ended
 * conversation, and its work is bounded so a stalled child cannot burn the
 * parent's turn. (CLAUDE_ERROR_PATTERNS §14: no unbounded loops.) */
export const SPAWN_MAX_TOOL_TURNS = 40

/** Wall-clock ceiling for a single spawn_research child. On expiry the child's
 * AbortController fires and the handler returns a clean tool-result (never
 * throws / never hangs the parent turn — §14/§15). */
export const SPAWN_TIMEOUT_MS = 240_000

/** The child text returned to the parent is truncated to this many chars so a
 * verbose child cannot re-flood the parent context (the whole point of
 * isolation). */
export const SPAWN_SUMMARY_MAX_CHARS = 8_000

/** The task excerpt a sub-agent row shows as its second line (the start
 *  event's `label`), so parallel sweeps are told apart at a glance. */
export const SPAWN_LABEL_MAX_CHARS = 80

/**
 * Fan-out caps (incident 2026-09-30, Decision 20 of the Track E plan). Session
 * b275569f… ran 7 children in parallel against one BnF quota and made 2 548
 * catalogue calls in 2.5 h.
 *
 * Concurrency: 3 children + the parent = 4 searchers sharing 47 catalogue
 * calls/min (≈ 12/min each), which is already the limiter's floor — a higher
 * concurrency only adds queueing, it does not go faster. Counted in-process per
 * appSessionId (a session runs one turn at a time), decremented in `finally`.
 */
export const SPAWN_MAX_CONCURRENT_PER_TURN = 3
/**
 * Total `spawn_research` calls per session, counted from the durable tool_call
 * rows so a reload cannot reset it. 12 covers the largest legitimate prod
 * session seen; the 17 spawns of session d1073498… were retries of failed
 * sweeps, which is the pattern this stops.
 */
export const SPAWN_MAX_PER_SESSION = 12

// ---------------------------------------------------------------------------
// Session auto-naming
// ---------------------------------------------------------------------------

/** Claude model used to name a session from its first user message. Haiku-class
 * because this is a cheap, one-shot summarization — not an agent loop. See
 * lib/agent/title.ts. Also used for the compaction summariser (below). */
export const SESSION_TITLE_MODEL = "claude-haiku-4-5"

// ---------------------------------------------------------------------------
// Auto-compaction (agent-context-survival Slice 2) — chat-sdk runtime config
// ---------------------------------------------------------------------------

/** Whether long-conversation auto-compaction is on. Opt-in per the shared SDK
 * contract; a long research session otherwise grows unbounded and degrades. */
export const COMPACTION_ENABLED = true
/** Compact once the estimated prompt reaches this fraction of the model's
 * context window. 0.6 = act at 60% full, leaving headroom for the turn's output
 * + tool results before the hard wall. */
export const COMPACTION_TRIGGER_RATIO = 0.6
/** How many most-recent messages to keep verbatim (never summarised). Enough to
 * preserve the immediate working thread; older turns fold into the synopsis. */
export const COMPACTION_KEEP_RECENT_MESSAGES = 24
/** Context window (tokens) used as the budget denominator. Conservative for the
 * 200k-class models the agent runs (Claude / GLM / Gemini via OpenRouter); the
 * trigger ratio leaves margin so this need not track each model exactly. */
export const COMPACTION_CONTEXT_WINDOW_TOKENS = 180_000
/** Output cap for the summariser — a synopsis is a page or two, not an essay. */
export const COMPACTION_SUMMARY_MAX_TOKENS = 1_500

/** Title a session opened from the rail's "+" is born with, until its first
 * message auto-names it. French-first, matching the default locale. */
export const DEFAULT_SESSION_TITLE = "Nouvelle session"

/** Title the very first session of a project's scope is seeded with on first
 * render (SessionService.ensureDefaultForScope). */
export const FIRST_SESSION_TITLE = "Première session"

/** The placeholder titles auto-naming is allowed to overwrite. A session whose
 * title is none of these has been named (by the user, or by a prior auto-title)
 * and is left untouched. */
export const AUTO_TITLE_PLACEHOLDERS: readonly string[] = [
  DEFAULT_SESSION_TITLE,
  FIRST_SESSION_TITLE,
]

// ---------------------------------------------------------------------------
// Reaper tuning
// ---------------------------------------------------------------------------

/** Maximum age (ms) of a running turn before the reaper aborts it.
 * 30 minutes: generous enough for a large corpus ingestion MCP call but
 * short enough to catch runaway turns before they exhaust memory. */
export const TURN_REAP_TTL_MS = 30 * 60 * 1_000

/** How often the reaper runs its cycle (ms).
 * 5 minutes: frequent enough to catch orphaned DB rows promptly. */
export const REAPER_INTERVAL_MS = 5 * 60 * 1_000

// ---------------------------------------------------------------------------
// Corpus live-refresh
// ---------------------------------------------------------------------------

/**
 * Debounce window (ms) before invalidating corpus queries after a
 * `corpus_event` arrives from the agent stream.
 * Prevents a rapid sequence of add/remove calls from triggering multiple
 * refetches — only the trailing edge fires.
 */
export const CORPUS_REFRESH_DEBOUNCE_MS = 500

// ---------------------------------------------------------------------------
// Workspace health indicator
// ---------------------------------------------------------------------------

/**
 * Sliding window (ms) the workspace health indicator aggregates tool-call
 * outcomes over. A lane is "green" with no failures in this window, "orange"
 * with a mix of successes and failures, "red" with failures and no success.
 * Five minutes balances responsiveness (a flare shows quickly) against
 * stability (a single blip clears on its own once successes resume).
 */
export const HEALTH_WINDOW_MS = 5 * 60 * 1_000

/** How often the header re-polls GET /api/health (ms). 30s keeps the dots
 *  near-real-time without hammering the DB — the query is a single indexed
 *  range scan over the last HEALTH_WINDOW_MS of tool calls. */
export const HEALTH_POLL_MS = 30 * 1_000

/**
 * Timeout (ms) for a single connectivity probe — an MCP `initialize` handshake
 * against the BnF MCP / data-cluster MCP. Short so a dead server fails the probe
 * quickly rather than stalling the /api/health response. Tighter than the
 * full BNF_MCP_TIMEOUT_MS used for real tool calls — reachability is binary and
 * a healthy handshake returns in well under a second.
 */
export const HEALTH_PROBE_TIMEOUT_MS = 4_000

/**
 * Server-side cache TTL (ms) for the connectivity probe result. The header
 * polls every HEALTH_POLL_MS PER TAB; caching the probe just under that window
 * means many tabs / repeated polls share one handshake instead of each opening
 * a fresh MCP session. Reachability changes slowly, so a ~20s staleness is fine.
 */
export const HEALTH_PROBE_TTL_MS = 20 * 1_000

// ---------------------------------------------------------------------------
// Ingest polling
// ---------------------------------------------------------------------------

/**
 * How often the client polls GET /api/ingest/:job_id while the job is in a
 * non-terminal state (queued | running). Stops automatically on done/failed/
 * canceled via TanStack Query's refetchInterval stop condition.
 * Prefer the SSE stream (/api/ingest/:job_id/stream) for real-time progress;
 * polling is the fallback for environments where long-lived connections drop.
 */
export const INGEST_POLL_INTERVAL_MS = 2_000

/**
 * Maximum number of recent jobs to return from IngestQueries.listForProject
 * for the Ingérer page job history panel.
 */
export const INGEST_RECENT_JOBS_LIMIT = 20

// ---------------------------------------------------------------------------
// Paid fallback OCR (Mistral) — `sans_texte` documents
// ---------------------------------------------------------------------------
// Cost model for transcribing digitized text that has no BnF OCR layer, via
// the Mistral OCR Batch API (one batch job per document, one entry per folio).
// Used to estimate the spend shown at the per-ingestion confirmation prompt and
// to enforce the per-project budget ceiling. The confirmed estimate is what the
// project is charged when the job commits; the worker does not report a billed
// cost back. A document with an unknown page count is held at the per-document
// maximum (PAID_OCR_MAX_PAGES_PER_DOC), so the amount shown is an upper bound.
// See models/ingest/schema.ts estimatePaidOcrCostUsd() and
// ai-memories/tech/repos/bnf/mistral-ocr-fallback/.

/**
 * Mistral OCR Batch API price, USD per 1000 pages (50% off the $4 sync rate).
 * One folio image = one page. Source: https://mistral.ai/news/ocr-4/.
 */
export const PAID_OCR_USD_PER_1K_PAGES = 2

/**
 * Hard ceiling on folios transcribed per document. Caps the blast radius of a
 * single oversized scan; the worker drops (and logs) folios beyond this. Kept in
 * sync with the worker's MISTRAL_OCR_MAX_PAGES default. It is also the page
 * count a `sans_texte` document with a null `Document.pages` (fascicules, whose
 * folio count is only known from the manifest) is held at, since no document
 * can cost more than this.
 */
export const PAID_OCR_MAX_PAGES_PER_DOC = 300

/**
 * Fallback per-project paid-OCR budget ceiling in USD when a project does not
 * set its own `paidOcrBudgetUsd`. Submission is refused once committed spend
 * plus the new estimate would exceed the effective ceiling.
 */
export const PAID_OCR_DEFAULT_BUDGET_USD = 50

// ---------------------------------------------------------------------------
// BnF IIIF / Gallica URL templates
// ---------------------------------------------------------------------------
// These are the single source of truth for all external BnF links.
// Never construct these URLs inline — always use the functions below.
// See playbook/citations.md § "External URLs — derived only".

// `ark` is the full canonical form "ark:/12148/<id>" throughout.
//
// NOTE: the BARE document URL `https://gallica.bnf.fr/<ark>` is NOT reliable —
// Gallica returns 403 "Accès interdit" for it on some documents. Link to the
// page-level viewer URL instead (GALLICA_ITEM_URL → `…/<ark>/f1.item`), which is
// stable. The `.r=<q>?rk=<rank>` form you see in the address bar carries a
// search-result rank cursor that cannot be reconstructed, so don't build it.

/** Gallica IIIF (Universal) viewer for a document, optionally deep-linked to a
 *  folio (vue). The viewer opens on that page when `/f<N>` is appended. */
export function GALLICA_IIIF_VIEWER_URL(ark: string, folio?: number): string {
  const base = `https://gallica.bnf.fr/view3if/ga/${ark}`
  return folio != null ? `${base}/f${folio}` : base
}

/** OAI-PMH Dublin Core record for a Gallica document. */
export function GALLICA_OAI_URL(ark: string): string {
  return `http://oai.bnf.fr/oai2/OAIHandler?verb=GetRecord&metadataPrefix=oai_dc&identifier=oai:bnf.fr:gallica/${ark}`
}

/** BnF Catalogue général notice page (for non-digitized `cb…` records). */
export function CATALOGUE_RECORD_URL(ark: string): string {
  return `https://catalogue.bnf.fr/${ark}`
}

/** Gallica classic item page deep-linked to a folio (vue). */
export function GALLICA_ITEM_URL(ark: string, folio: number): string {
  return `https://gallica.bnf.fr/${ark}/f${folio}.item`
}

/** IIIF Image API URL for a given ARK + folio. Path is
 *  `/iiif/<ark>/f<N>/<region>/<size>/<rotation>/<quality>.<format>` — region
 *  and size both default to "full". */
export function IIIF_IMAGE_URL(ark: string, folio: number, size = "full"): string {
  return `https://gallica.bnf.fr/iiif/${ark}/f${folio}/full/${size}/0/native.jpg`
}

/** IIIF size (`{width},` syntax) for a folio image embedded in a note figure.
 * Constrained so a full press-page scan isn't fetched at native resolution;
 * the source panel uses the smaller CITATION_THUMB_IIIF_SIZE thumbnail. */
export const NOTE_IMAGE_IIIF_SIZE = "843,"

/** IIIF size (`{width},` syntax) of the cited folio's thumbnail in the source panel. */
export const CITATION_THUMB_IIIF_SIZE = "200,"

/** IIIF manifest URL for a given ARK. */
export function IIIF_MANIFEST_URL(ark: string): string {
  return `https://gallica.bnf.fr/iiif/${ark}/manifest.json`
}

// ---------------------------------------------------------------------------
// Cross-scope project memory (Track E Phase 11, feedback #10d)
// ---------------------------------------------------------------------------

/**
 * Each agent's system prompt shows the OTHER step's memory as a read-only
 * section (a research-scope "source à risque" must reach the corpus agent), at
 * most this many items and characters — past the cap it says how many items
 * are not shown and how to read them (memory_read). The own-scope memory is
 * never capped: memory is curated, not trimmed (playbook/memory.md).
 */
export const MEMORY_CROSS_SCOPE_MAX_ITEMS = 20
export const MEMORY_CROSS_SCOPE_MAX_CHARS = 3_000

/**
 * Memory dedupe (playbook/memory.md): a write whose normalised text is fewer
 * than this many Levenshtein edits from an item of the same (scope, section)
 * merges into it instead of adding a near-duplicate.
 */
export const MEMORY_NEAR_DUP_MAX_EDIT_DISTANCE = 4

// ---------------------------------------------------------------------------
// System-prompt cache revision
// ---------------------------------------------------------------------------

/**
 * The revision of the rendered system prompts. AppSession caches its rendered
 * prompt (systemPrompt + promptLocale + promptRevision); a cached prompt is
 * served only when its revision equals this one, so a prompt-text change
 * reaches EXISTING sessions on their next turn instead of never.
 * Bump on ANY change to lib/agent/prompts/*; the fingerprint test enforces it
 * (lib/agent/prompts/revision.test.ts): the value is `<date>.<label>.<seal>`,
 * where the seal is content-addressed from the rendered prompts, so a prompt
 * change cannot be recorded without a new revision.
 */
export const PROMPT_REVISION = "2026-11-10.system-failure-keyed-rule.380cb1d03f7d"

// ---------------------------------------------------------------------------
// CSV exports
// ---------------------------------------------------------------------------

/** The trailing window of the admin usage export's "last week" token columns. */
export const USAGE_EXPORT_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000

/** The response headers of a CSV download — the admin exports and the corpus export. */
export function csvDownloadHeaders(filename: string): Record<string, string> {
  return {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
  }
}
