# Sharing Rule

## Rule

**One function decides project access. One function resolves whose corpus to
read.** Everything else delegates.

```ts
// lib/authz/project-access.ts — who may do what
projectAccessLevel(user, project)  // → owner | write | read | none
canReadProject(user, project)
canWriteProject(user, project)
isProjectOwner(user, project)
projectRelation(user, project)     // → own | shared | public | none — "is it mine",
                                   //   built on projectAccessLevel without the
                                   //   admin and public rules; files list sections

// lib/authz/corpus-source.ts — whose corpus this project reads
corpusProjectId(project)   // → project.corpusSourceId ?? project.id
corpusSourceState(project) // → own | shared | revoked
canReachCorpus(project)
isDerived(project)
```

⛔ **Forbidden**: re-deriving either answer anywhere else. A hand-written
`project.ownerId !== user.id && !project.isPublic` in a page, or a
`ctx.projectId` passed to a corpus query in a tool handler, is the bug this
rule exists to prevent. Both were real: the first shipped in four server pages,
the second is the failure mode read-only consumption is built to avoid.

## The two grants

There is exactly one way to widen access to a project, and exactly one way to
consume another project's corpus.

```
Group ──< GroupMember >── User
  │
  └──< ProjectShare (access: read|write) >── Project (source)
                    ▲                            │
                    │                            │ corpusSourceId
                    └──── corpusSourceShareId ── Project (derived)
```

- **`ProjectShare`** — a group's grant on a project. One row per
  `(projectId, groupId)`; changing the level is an **update**, never a second
  row. `Project.isPublic` still exists and still means "readable by any
  authenticated user"; it is **not** a share and cannot be derived from.
- **`Project.corpusSourceId`** — the derived project's corpus source. A derived
  project's corpus, documents and cluster dataset are the source's; its
  sessions, memory, notes and citations are **its own**. That asymmetry is the
  feature.

## The access table

Resolution order, first match wins:

| # | Condition | Level |
|---|---|---|
| 1 | `project.ownerId === user.id` | `owner` |
| 2 | `user.role === "admin"` | `owner` |
| 3 | a `write` share on one of `user.groupIds` | `write` |
| 4 | a `read` share on one of `user.groupIds` | `read` |
| 5 | `project.isPublic` | `read` |
| 6 | — | `none` |

Rule 3 precedes rule 4 so a user in two shared groups gets the stronger grant.
An unrecognised `access` string grants **nothing** — a future migration cannot
silently widen access.

`owner` is strictly stronger than `write`. A write-shared collaborator may
mutate the corpus, run ingestion and write notes; they may **not** delete the
project or re-share it. Only an owner widens access.

## `PolicyUser`, not `User` ✅

```ts
export type PolicyUser = User & { groupIds: string[] }
```

`groupIds` is resolved **once per request** — in `withAuth` for routes, in
`requireSessionUser` for server pages — and never inside a policy. Policies do
no I/O. `bouncer()` and every `models/*/policy.ts` constructor take a
`PolicyUser`, so a policy that forgets group membership does not compile.

There is **no `before()` admin bypass**. Admin is rule 2 of the table above, in
one place instead of eleven. Policies that are not project-scoped
(`GroupPolicy`, `UserPolicy`) carry their own explicit admin check.

## `ProjectWithShares`, not `Project` ✅

```ts
static async get(id: string): Promise<ProjectWithShares | null> {
  return prisma.project.findUnique({ where: { id }, ...projectWithShares })
}
```

A `Project` loaded without its `shares` would resolve to `none` for every
shared member — a **silent denial**, the worst kind of authorization bug.
`ProjectQueries.get` is therefore the only loader an authorization path may
use, and `Bouncer.authorize` is typed against the policy method's own
parameters so passing a shares-less project is a **compile error**:

```ts
authorize<A extends keyof P & string>(action: A, ...args: PolicyArgs<P, A>): Promise<void>
```

⛔ **Forbidden**: `prisma.project.findUnique()` before an `authorize()` call.

## Derived projects — the three states

`(corpusSourceId, corpusSourceShareId)` encodes three states, and the fourth
combination is forbidden by a CHECK constraint:

| `corpusSourceId` | `corpusSourceShareId` | State | Meaning |
|---|---|---|---|
| null | null | `own` | A normal project — it owns its corpus |
| set | set | `shared` | Derived, reading the source through a live grant |
| set | **null** | `revoked` | Derived, but the grant was revoked (`onDelete: SetNull`) |

**Revocation is a state, not an absence.** ⛔ Forbidden: letting a revoked
workspace fall through to an empty corpus, an empty search result, or an empty
note list. It renders « L'accès au corpus partagé a été révoqué », the corpus
routes answer 409, and the agent tools return `CORPUS_ACCESS_REVOKED_ERROR` as
**structured output** — never a throw
([CLAUDE_ERROR_PATTERNS.md §15](../../../CLAUDE_ERROR_PATTERNS.md)).

That error is deliberately distinct from `NOT_INGESTED_ERROR`. They invite
different actions: one the researcher can take from « Ingérer », the other only
the corpus owner can. Collapsing them sends the researcher to a dead end.

## Read path ✅

Every corpus, document or RAG read resolves its target through
`corpusProjectId()`. In a route, use the one helper that yields the id and the
reachability check together, so neither can be applied without the other:

```ts
const corpusId = resolveCorpusProject(project)   // app/api/_corpus-source.ts
if (corpusId instanceof Response) return corpusId  // 409, revoked
```

In an agent tool, both facts ride the turn context — resolved once by the chat
route, never re-derived by a handler:

```ts
interface TurnScopedCtx {
  projectId: string        // notes, memory, sessions — local
  corpusProjectId: string  // corpus, documents, RAG — the source's when derived
  corpusReachable: boolean // false ⇒ the grant was revoked
}
```

```ts
const corpus = await resolveIngestedCorpus(ctx, NOT_INGESTED_ERROR)
if ("error" in corpus) return { passages: [], total: 0, error: corpus.error }
```

**What stays local**: notes, note versions, citations, project memory, sessions,
messages, tool calls, feedback, onboarding. A derived workspace's carnet is its
own and is not visible to the corpus owner.

## Write path — refused twice ✅

Both layers are required; neither alone is sufficient.

1. **Policy** — the structural condition, alongside the access check:

   ```ts
   mutate(p: ProjectWithShares) {
     return canWriteProject(this.user, p) && !isDerived(p)
   }
   ```

   In `CorpusPolicy.mutate`, `BufferPolicy.mutate`, `IngestPolicy.submit`,
   `IngestPolicy.cancel`, and `SessionPolicy.create` for `scope === "corpus"`.

2. **Tool boundary** — a derived project never owns a corpus-scope session, so
   the buffer, corpus and ingest tools are never registered for it. Constituer
   and Ingérer `redirect()` to Rechercher; the project exists and the user may
   see it, so `notFound()` would be a lie.

## A grant is never re-grantable ⛔

Owning a project and owning its corpus are the same thing exactly once — for an
ordinary project. A **derived workspace is owned by the reader**, so the plain
owner check hands them the one power that must never follow a `read` grant:

```ts
share(p: ProjectWithShares) {
  return isProjectOwner(this.user, p) && !isDerived(p)
}
```

⛔ **Forbidden**: gating `share` on ownership alone. The derived read path
resolves through `corpusProjectId()` and is gated on the *workspace's* pinned
share — never on whether the caller may reach the source. A share on the
workspace therefore grants its members the **source's** corpus, from an owner
who never authorised them. Admin is not an exception: it resolves to `owner`,
and the corpus still is not theirs.

The symmetry to hold on to: a derived project has no corpus of its own **to
mutate** (above) and none **to give away** (here). Both are `!isDerived(p)`
next to the access check, for the same reason.

This was live on this branch and every other check passed while it was open —
the truth table, the eleven policies, and the read path. What caught it was
asking who *else* can reach the data once a legitimate grant exists.
`scripts/golden-sharing.ts` §6b now pins it with a third account that is
granted nothing.

## A grant goes only to a group the sharer belongs to ⛔

`ProjectPolicy.share` says WHO may share (an owner, never a derived project).
`ProjectSharingService.share` says WHERE: the sharer must be a member of the
target group, or an app admin (admins manage every group — `GroupPolicy.manage`
and `GroupPolicy.view`). The share dialog only lists the sharer's own groups;
the server holds the same line, because a hand-built POST bypasses the dialog.
A level change on an existing grant is the same upsert and the same rule.
`NotGroupMemberError` answers 403, checked before the group's existence so a
non-member learns nothing about which group ids exist. Revoking needs no
membership: it only narrows access, and the owner may always do that.

Grants an owner made stay in place after the owner leaves the group; only a
revoke removes them.

⛔ **Forbidden**: a share that checks the group exists but not who is sharing.

## "May I open it" is not "is it mine" ⛔

The access table answers one question: may this user reach THIS project. Admin
is rule 2, so an admin may open anything. A **listing** asks a different
question, and the two must not share an answer:

```ts
// The user's own workspace — own + real shares. NEVER widened by role.
personalVisibilityScope(user)

// The admin console — unrestricted for an admin, personal for everyone else.
adminVisibilityScope(user)
```

⛔ **Forbidden**: using the admin-widened scope for a user-facing list. 0.17.0
did, and every project in the instance appeared on the admin's home screen
under « Partagés avec moi » — a heading asserting a share that had never
happened. No access was granted that the admin did not already have; what broke
was the claim the UI made about *why* they could see it.

Org-wide oversight is a real need and has its own home: `/admin/projects`,
gated by `ProjectPolicy.listAll` (its own explicit admin check, because listing
everything is not project-scoped) and labelled so the admin knows why those rows
are there.

The general shape: when a role widens what someone can *reach*, check separately
what it should widen about what they are *shown*. Those are different questions
and the honest answer is usually different.

## `BnfRecord` — shared public data, never project state

A table that is global on purpose (the other is `DocumentOcr`, below).
`BnfRecord` (`models/bnf-records/`) holds the public BnF record of an ARK, keyed
by ARK alone, so a project adding an ARK another project already resolved reads
the record instead of asking the BnF again. The metadata resolver, the buffer
enricher and `scripts/fix-doc-types.ts` are the only readers: the resolver and
the script read through `BnfRecordService.foundAmong`, the enricher through
`BnfRecordQueries.foundAmong`. The writers are the resolver (the upserts ride
`DocumentService`'s batch write, via `BnfRecordService.upsertStatements`), the
script (`BnfRecordService.upsertMany`) and the enricher
(`BnfRecordService.insertMissing`, insert-only: it never overwrites a record).

- **Public BnF data only.** The payload is what the BnF published; nothing
  about a project is ever written to it — no membership, `indexedAt`,
  `indexError` or `canonicalStatus`. A project's `Document` row is written from
  the record by the resolver and carries only that project's own state.
- **Never joined to a project table.** No `BnfRecord` query takes a project id
  or reads `Document`/`CorpusMembership`; the guarantee is per query. The one
  place the two meet is the resolver's write `$transaction`, which stores the
  `Document` updates and the `BnfRecord` upserts together and carries no
  project id into `BnfRecord`. Readers cannot learn which project holds an ARK.
- **`DocumentOcr` follows the opposite rule.** It is also keyed by ARK alone,
  but every read of it takes the reader's corpus project, so it is never an
  oracle for another project's corpus. `BnfRecord` has no such project filter
  because it holds nothing project-specific.
- **Accepted side channel: timing.** A resolve that hits the cache returns
  faster than one that asks the BnF, so a patient observer could infer that
  *someone* resolved an ARK before. The payload is public and the observer
  learns neither who nor where; this is accepted, not mitigated.
- **No TTL.** An entry changes only through an explicit refresh
  (`scripts/fix-doc-types.ts --refresh`). See [mcp-client.md](mcp-client.md) for
  the egress path the cache short-circuits.

⛔ **Forbidden**: copying a project field into `BnfRecord`, and adding a
`projectId` to it. Copying another project's `Document` row to resolve an ARK
is forbidden for the same reason (it carries that project's state and needs a
cross-project read). The only thing that may be copied out of a `Document` is
its `raw_metadata`, and only as the one-time seed in migration
`20261022110646_bnf_record_cache`. The seed is not a verbatim copy: it removes
the OCR-verdict keys (`ocr_available`, `ocr_source`, `pages`, `pages_source`,
`taux_ocr`), puts `ocr_available` back only when it was `true`, and carries the
raw OAI view count (`pages`) as `oai_total_views`, so every seeded entry is a
clean staged entry that the OCR and page rules re-apply to at commit time. It
never copies project state: `indexedAt`, `indexError`, `canonicalStatus`, or
which project holds the ARK.

## Deletion

`Project.corpusSourceId` is `onDelete: Restrict`. A source cannot be deleted
while a derived project reads it — deleting it would leave that workspace's
notes citing ARKs it can no longer open. The database enforces this, so no code
path can orphan a consumer.

Deleting a **group** cascades to its memberships and its shares. The derived
workspaces built on those shares survive, in the `revoked` state.

## Concurrency

Two `write`-shared members mutating the same corpus is already safe:
`models/corpus/service.ts` takes `pg_advisory_xact_lock(hashtext('project:<id>'))`
before every `advanceVersion`, so concurrent edits interleave but the version
chain stays monotonic. No new machinery — see
[corpus-versioning.md](corpus-versioning.md).

## Forbidden patterns

```ts
// ❌ The admin-widened scope on a user-facing list
const rows = await ProjectQueries.listVisibleRows(adminVisibilityScope(user))
// → personalVisibilityScope(user); admin oversight lives in /admin/projects

// ❌ Re-deriving access instead of asking the one predicate
if (project.ownerId === user.id || project.isPublic) { … }
// → projectAccessLevel(user, project) — every rule, in one place

// ❌ Loading a project without its shares, then authorizing on it
const project = await prisma.project.findUnique({ where: { id } })
await bouncer.with(ProjectPolicy).authorize("view", project)
// → ProjectQueries.get(id) — the only loader an authorization path may use

// ❌ An owner check alone on `share`
share(p) { return isProjectOwner(this.user, p) }
// → && !isDerived(p) — a derived workspace's owner does not own its corpus

// ❌ Reading the corpus off the project you were handed
const docs = await CorpusQueries.list(project.id)
// → corpusProjectId(project) / resolveCorpusProject(project)

// ❌ Letting a revoked grant fall through to an empty result
if (!canReachCorpus(project)) return { documents: [] }
// → 409 with CORPUS_ACCESS_REVOKED_MESSAGE; an empty list is a lie

// ❌ A corpus mutation gated on write access alone
mutate(p) { return canWriteProject(this.user, p) }
// → && !isDerived(p) — there is no corpus of its own to mutate
```

## Checklist

- [ ] Access decided by `lib/authz/project-access.ts` — never re-derived.
- [ ] The project loaded via `ProjectQueries.get` (so `shares` is present).
- [ ] `groupIds` resolved once per request, never inside a policy.
- [ ] Corpus reads resolved through `corpusProjectId()` / `resolveCorpusProject()`.
- [ ] Notes, memory, sessions and citations left on `projectId`.
- [ ] Corpus mutations refused at both the policy and the tool boundary.
- [ ] A revoked grant renders its own state — never an empty result.
- [ ] `owner`-only actions (delete, share) use `isProjectOwner`.
- [ ] `share` also excludes derived projects — a grant is never re-grantable.
- [ ] User-facing lists use `personalVisibilityScope` — a role widens what you
      may reach, not what belongs to you.
- [ ] New reach over shared data tested from an account granted **nothing**.
- [ ] Data shared across projects without a grant is public BnF data only:
      `BnfRecord` (no project id, never joined to a project table) or
      `DocumentOcr` (every read takes the reader's corpus project).


## Relation to other rules

- [models.md](models.md): `models/groups/` and `models/projects/` both follow
  the five-file structure; the grant layer lives in `projects/service.ts`
  beside the lifecycle it widens, not in a sixth file.
- [api-layers.md](api-layers.md): `PolicyUser` (User + `groupIds`) replaces
  `User` through the bouncer and all eleven policies, and there is no
  `before()` admin bypass any more — admin is rule 2 of the access table.
- [api-routes.md](api-routes.md): `resolveCorpusProject` is the one call a
  corpus route makes to get both the id and the reachability check, so neither
  can be applied without the other.
- [agent-streaming.md](agent-streaming.md): a revoked grant reaches the agent
  as structured output (`CORPUS_ACCESS_REVOKED_ERROR`), never a throw.
- [citations.md](citations.md): a derived workspace's citations validate
  against the SOURCE's corpus — that is the corpus its notes are drawn from.
- [corpus-versioning.md](corpus-versioning.md): concurrent writes from two
  `write`-shared members are already safe; `advanceVersion` takes a per-project
  advisory lock, so sharing needed no new machinery.
- [mcp-client.md](mcp-client.md): the `BnfRecord` cache sits on the resolution
  egress path and makes a re-add zero-call; this file owns what may be stored.
- [models.md](models.md): `models/bnf-records/` follows the five-file
  structure, with `policy.ts` an empty stub because only background drains
  touch the cache.
