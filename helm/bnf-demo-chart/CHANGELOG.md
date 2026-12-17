# bnf-demo chart changelog

Version history moved out of `Chart.yaml`. Entries before the release bot (SDS-1058) are
hand-written; from here the bot bumps versions from Conventional Commits.

```text
0.9.0 — worker+broker hardening pass 2: pg-boss sliding-window fetch (the ~600/min
batch-barrier fix), gemini-2.5-flash vision, 120s BnF timeouts, OpenRouter retry,
non-empty failure reasons, OCR Buffer assembly.
0.9.1 — worker-only: OpenRouter JSON mode (response_format) + robust JSON
extraction + truncation retry (gemini-2.5-flash was returning unparseable JSON on
real estampes). App image stays 0.9.0; worker → 0.9.1.
0.9.2 — worker-only: bound runaway describe (max_tokens 16384→8192) + raise
temperature on a truncation retry to break gemini-2.5-flash repetition loops that
ran to the token ceiling on dense folios. App stays 0.9.0; worker → 0.9.2.
0.9.3 — chart-only: DESCRIBE_CONCURRENCY 16→32 (describe became the slow lane once
fetch hit 1000/min). No image change; configmap checksum rolls the worker.
0.10.0 — run-scoped progress read-model: the shared pg-boss bucket counts are now
filtered to the run's own docs (concurrent jobs no longer show each other's stage
activity), + a "folios ahead of you" counter for the shared fetch queue. Worker +
app (card display + contract). Broker unchanged.
0.11.0 — skipped: deployed out-of-band to prod, never landed on main (version drift).
0.13.3 — app-only: fix Gemini crash (corpus_stats cross_facets z.tuple → fixed-length
array; Google rejected the tuple's positional items schema) + drop ZDR-incompatible
models Qwen 3.7 Max and Mistral Medium 3.5 from the picker (no ZDR endpoint on the
account). Worker (0.10.1) and broker (0.9.0) unchanged — only the app image rolls.
0.12.0 — chart-only: broker memory 256Mi→2Gi. It buffers each upstream response body
whole before mirroring (server.ts arrayBuffer), so at worker bnfFetchConcurrency=128 ×
~10MB folio images it held >1GB and OOMKilled — the single-replica broker going down
was the root cause of the mass "all ingestions failed" incident. Also drops the dead
BNF_ALTO_CONCURRENCY (set by the chart, read by nothing in worker-v2) and de-stales the
fetch/doc-job rate comments (still described the pre-1000/min regime). Also reconciles
the recorded image tags up to live (app 0.11.0, worker 0.10.1) — they had drifted below
prod, so a plain helm upgrade would have downgraded them; deploying now is a no-op on
the app/worker images and only rolls the broker (2Gi) + worker configmap.
0.16.2 — app-only: the CQL/search-honesty release the librarians have been waiting
for. corpus_search speaks the full validated CQL surface and echoes the executed
query; a zero result now comes back as a `zero_result` diagnostic with a contradicting
probe count instead of a bare 0 the agent reads as "does not exist at the BnF"; the
doc_type enum is cut to the eight values Gallica actually accepts as a filter (the
three dead ones returned zero forever); and the prompts gained the genre indexes
(bib.genre / dc.description) plus BNF_COLLECTIONS_GUIDE. Requires mcp-bnf >= 0.5.1,
which has been live on prod since 2026-09-16. worker and broker sources are unchanged
since 0.15.2 — their images are rebuilt only to keep the three tags in lock-step.
0.16.3 — broker-only: the truncation guard no longer reads a compressed body as
truncated. Content-Length counts wire bytes while undici decodes the body before
arrayBuffer() resolves, so every gzip'd upstream 502'd — oai.bnf.fr (the ungated
OAI-PMH metadata host) declares 1341 and decodes to 3800, which took the worker's
OAI metadata fallback lane down from 0.15.2. App image stays 0.16.2, worker stays
0.16.2 — only the broker image changes. Note that all three pods still ROLL: the
chart version reaches the ConfigMap through bnf-demo.labels (helm.sh/chart), and
deployment.yaml hashes that ConfigMap into its checksum/config annotation, so any
version bump here restarts the app and worker too. An image-scoped release is not
a restart-scoped one.
0.18.1 — app image only: the Prisma schema-engine is baked in for the runtime's
OpenSSL. The build stages had no libssl, so `npm ci` fetched the openssl-1.1.x engine
while the runtime (libssl3) wanted openssl-3.0.x, and `prisma migrate deploy` downloaded
it from binaries.prisma.sh into the writable layer on every pod start — Falco's
critical "drop and execute new binary", and a boot that crashed outright whenever that
CDN was unreachable. PRISMA_SCHEMA_ENGINE_BINARY now pins the baked engine. Worker and
broker sources are unchanged; their images are rebuilt only to keep the tags in step.
0.19.0 — the BnF feedback round of 2026-09-29, all three images. Workspace
navigation, sharing and sign-out (feedback #1–#3); per-folio OCR quality synced
from the worker and shown on citations, with a BnF disclaimer on low folios (#7);
quote integrity — quoting rules in every prompt and a post-write quote check
against the cited folio (#7/#8); the corpus buffer v2 with an app-side BnF MCP
rate limiter (#4–#6, the 2026-09-30 flood); BnF egress per API — the broker models
the ingestion subscription bucket by bucket, the worker fetches from the
Presentation and Image APIs on separate queues (#9). New config: BNF_RATES (broker
and worker, from broker.config.rates) and BNF_MCP_RATES (app, from
config.bnfMcpRate) replace the per-bucket variables; bnfIiif.* base URLs. Seven
migrations, applied at boot. Deploy order and rollback: helm/DEPLOY.md.
0.19.1 — worker fix: ALTO no longer takes the whole global BnF budget. In 0.19.0
ALTO's gate was Presentation ∧ global, so a large ingest's ALTO fetches used all
of global and the broker shed the manifest and catalogue lookups of that same
ingest; with the app also reading manifests through the manifest bucket, 55
documents failed for good in 3 h. ALTO + image now share a bulk limit of global
minus the manifest, catalogue and graphe rpm, and the worker takes 75 % of the
manifest bucket. Derived from BNF_RATES, no config change. App and broker
sources are unchanged; their images are rebuilt only to keep the tags in step.
0.20.0 — SDS-945, corpus metadata back on OAI-PMH, all three images. The corpus
resolver is hybrid: Gallica OAI is always fetched first (title, creator, date,
language, subjects, typedoc -> docType + subtype, views); a record OAI marks
"mode texte" is OCR'd and costs no manifest call, an image-like docType needs no
OCR flag, and ONLY a text-like document OAI does not mark (every periodical
issue, ~4 % of monographs, manuscripts, scores) reads the IIIF manifest, whose
canvas count gives its pages and OCR flag. Live check of 277 prod rows: OAI
"mode texte" is 100 % precise but absent on 25/25 OCR'd press issues, so OAI
alone would have sent the press to paid OCR. A global BnfRecord cache keyed by
ARK (no TTL) stores the resolved record including the manifest result, so a
re-add in any project costs zero BnF calls; the staging enricher stays OAI-only.
Paid OCR: a document with unknown pages is held at the 300-page cap (the
confirmed estimate is what is charged; no charge-actual in this release).
subtype is now filterable in the corpus and carried to the index from the
ingest contract. Two migrations, applied at boot: bnf_record_cache (seeded from
OAI-provenance rows) and document_resolve_backoff. Retry-After from BnF is
forwarded by the broker and honoured by the app. Worker manifest share stays
75 %; BNF_IIIF_PRESENTATION_BASE_URL stays on the app. No new config. The
legacy-row backfill (scripts/fix-doc-types.ts) is not run by the deploy.
0.20.1 — chart-only: Alien Auth SSO uses the demo's own Authentik application,
`demo-bnf`, instead of the shared `datastreaming` one; its client id/secret are two
new properties of `bnf-demo-prod`. No image change, but all three pods roll.
0.20.2 — app fix: a failed « Se connecter avec Alien » now says why on the sign-in
page (errorCallbackURL + `?error=`) instead of silently reloading it; an unlinked
password account gets its own message. Worker and broker sources are unchanged;
their images are rebuilt only to keep the tags in step.
0.20.3 — chart-only: Postgres volume 10Gi → 20Gi (the prod PVC was 84% full and
was grown in place on 2026-10-28). No image change. The volumeClaimTemplates edit
makes a plain upgrade fail; orphan the StatefulSet first (DEPLOY.md, "Growing the
Postgres volume").
0.20.4 — worker-only: each pg-boss queue gets the index its fetch orders by
(priority DESC, created_on, id). pg-boss creates none, so under the 3.06M-page
L'Oréal ingest every fetch sorted the whole backlog (1.6 s, ~1 GB read) and starved
the ALTO pool; indexed, ALTO throughput rose 3.6x. App and broker stay 0.20.2.
0.21.0 — chart-only: postgres.mode (bundled | external, required) replaces
postgres.enabled. External mode reads a Scaleway managed instance over the
Private Network: DATABASE_URL is built by external-secrets from its own secret,
TLS verify-ca against the instance CA. Bundled mode gains logicalReplication and
a replication endpoint (NodePort, Local traffic policy, NetworkPolicy) to move the
data there. No image change.
0.21.1 — app-only: read the datacluster MCP 0.3 contract (composite "cluster:dataset"
and "cluster:dataset:entry" ids). RAG search and full-text reads failed since the MCP
upgrade. project.cluster_dataset_id becomes TEXT, nulled and re-resolved by slug.
App → 0.20.3; worker (0.20.4) and broker (0.20.2) unchanged.
0.21.2 — chart-only: the broker no longer holds ALTO under its Presentation rate.
The ingestion subscription has per-API caps and no overall cap, yet global was 1000
(ALTO + images shared 770/min), and the manifest bucket kept a legacy-API 40/min
although manifests count against the presentation quota (the worker started ~28
documents/min). global 1000 → 2100 (rpm 1995), manifest 40 → 100 (rpm 95): bulk is
1758, above presentation + image, so presentation binds ALTO. No image change; broker
and worker roll on the config checksum.
0.21.3 — app + worker: large corpora commit again. A version advance copies its
membership in one statement, the ingest commit writes per-ARK errors in bulk, and
both run under an explicit transaction bound (the 5 s default failed every commit and
terminal callback past ~25k docs). The watchdog redelivers a terminal result the
worker gave up on; a failed corpus write reaches the agent as a system error.
corpus_membership gains a (project_id, ark) index. App + worker → 0.20.5; broker
(0.20.2) unchanged.
0.21.4 — worker-only: image folios are requested by their long edge (`,h` / `w,`).
The Image API checks each axis of a `!w,h` fit against the master on its own, so a
master whose short edge was under the lane edge got a 400 and its folio was lost.
Worker → 0.20.6; app (0.20.5) and broker (0.20.2) unchanged.
0.21.5 — app-only: a read-only member's Rechercher step offers their own research
workspace over the corpus instead of a composer that could only fail, and no longer
creates a session in the owner's project. App → 0.20.6; worker (0.20.6) and broker
(0.20.2) unchanged.
0.21.6 — app-only 0.20.7: the same read-only state after the playbook review — the
derive dialog lives in the page client (mounted only while open), query shapes and
RECHERCHER_MODE in models/projects/schema.ts, and the mode is SessionPolicy.create's.
Also: note citation pills no longer remount on every streamed token, so they open
the source sheet while an agent turn runs.
0.21.7 — app-only 0.20.8: the sign-in tagline reworded at the BnF's request (explore
the collections, build and query your own corpora). Worker (0.20.6) and broker
(0.20.2) unchanged.
0.21.8 — app-only 0.20.9 (SDS-1244): the app reads both MCP result shapes (the old
{success, data} envelope and the result contract) from mcp-bnf and the corpus
mcp-datacluster server, so those MCPs can move to the contract without breaking the
demo. Rate limiter: a page read weighs 2 and a periodical-issues call takes one extra
grant on the catalogue bucket (the contract server's extra BnF requests). Worker
(0.20.6) and broker (0.20.2) unchanged.
0.21.9 — chart-only: the planned move to a managed Postgres instance was dropped, so
the replication endpoint (Service + NetworkPolicy) and the instance-specific external
defaults are removed. logicalReplication stays on until the next planned Postgres
restart. No image change.
```
