// OrganizationService against a real Postgres (DATABASE_URL, no default). The
// invariants worth a real database: the CHECKs that tie plan to platform_org_id,
// trial_ends_at and period_anchor, the (org, feature) primary key, and the
// feature names coming from the enum.
import "server-only"

import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { randomInt, randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import { Prisma, type User } from "@/lib/generated/prisma/client"
import {
  OrganizationService,
  OrganizationPlatformOrgTakenError,
  OrganizationSlugTakenError,
  UnknownOrganizationFeatureError,
} from "@/models/organizations/service"
import {
  ORGANIZATION_FEATURE,
  ORGANIZATION_PLAN,
  ORGANIZATION_STATUS,
  type OrganizationFeatureName,
} from "@/models/organizations/schema"
import { OrganizationPolicy } from "@/models/organizations/policy"
import { USER_ROLE } from "@/models/users/schema"
import { createOrganizationSchema, type CreateOrganizationInput } from "@/models/organizations/types"
import { createTestUser, deleteTestUser } from "@/lib/testing/fixtures"

/** What an untyped caller (a request body, a hand-edited row) can still hand the service. */
const UNKNOWN_FEATURE = "free_lunch" as OrganizationFeatureName

let admin: User
const orgIds: string[] = []

// A random 12-digit base (leading digit non-zero) per process, plus a counter: rows left by
// an earlier or failed run, or by another test file, cannot collide with it.
let nextPlatformOrgId = randomInt(100_000_000_000, 900_000_000_000)
/** A platform org id no other test uses: platform_org_id is unique across the table. */
function platformOrgId(): string {
  return String(nextPlatformOrgId++)
}

const LATER = new Date("2027-06-01T00:00:00.000Z")

function orgInput(overrides: Partial<CreateOrganizationInput>): CreateOrganizationInput {
  return {
    name: "TEST org",
    slug: `test-${randomUUID()}`,
    plan: ORGANIZATION_PLAN.PILOT,
    status: ORGANIZATION_STATUS.ACTIVE,
    trialEndsAt: null,
    readOnlyUntil: null,
    platformOrgId: null,
    periodAnchor: null,
    ...overrides,
  }
}

async function freshOrg(overrides: Partial<CreateOrganizationInput> = {}) {
  const org = await OrganizationService.create(orgInput(overrides))
  orgIds.push(org.id)
  return org
}

/** The write was refused by the named Postgres CHECK (the driver error message carries its name). */
function violatesCheck(constraint: string) {
  return (error: unknown) => error instanceof Error && error.message.includes(constraint)
}

before(async () => {
  admin = await createTestUser()
})
after(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }) // cascades the features
  await deleteTestUser(admin.id)
})

test("a paid org without a platform org is refused by the CHECK", async () => {
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: null, periodAnchor: LATER })),
    violatesCheck("organization_platform_org_id_by_plan_check"),
  )
})

test("a trial org with a platform org is refused by the CHECK", async () => {
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.TRIAL, platformOrgId: "42", trialEndsAt: LATER })),
    violatesCheck("organization_platform_org_id_by_plan_check"),
  )
})

test("paid with a platform org, trial without, and pilot either way are accepted", async () => {
  const paidId = platformOrgId()
  const billedId = platformOrgId()
  const paid = await freshOrg({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: paidId, periodAnchor: LATER })
  const trial = await freshOrg({ plan: ORGANIZATION_PLAN.TRIAL, trialEndsAt: LATER })
  const pilotBare = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT })
  const pilotBilled = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: billedId })
  assert.equal(paid.platformOrgId, paidId)
  assert.equal(trial.platformOrgId, null)
  assert.equal(pilotBare.platformOrgId, null)
  assert.equal(pilotBilled.platformOrgId, billedId)
})

test("the database refuses a plan or a status outside the enums", async () => {
  await assert.rejects(
    prisma.organization.create({ data: { ...orgInput({}), plan: "enterprise" } }),
    violatesCheck("organization_plan_check"),
  )
  await assert.rejects(
    prisma.organization.create({ data: { ...orgInput({}), status: "frozen" } }),
    violatesCheck("organization_status_check"),
  )
})

test("the create schema refuses the same two plan/platform-org combinations before the database", () => {
  assert.equal(
    createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: null, periodAnchor: LATER })).success,
    false,
  )
  assert.equal(
    createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.TRIAL, platformOrgId: "42", trialEndsAt: LATER })).success,
    false,
  )
  assert.equal(createOrganizationSchema.safeParse(orgInput({})).success, true)
})

test("a taken slug throws OrganizationSlugTakenError", async () => {
  const org = await freshOrg()
  await assert.rejects(
    OrganizationService.create(orgInput({ slug: org.slug })),
    OrganizationSlugTakenError,
  )
})

test("grantFeature stores the grant with its granter; listFeatures reads it back", async () => {
  const org = await freshOrg()
  const grant = await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS, admin.id)
  assert.equal(grant.grantedById, admin.id)
  const features = await OrganizationService.listFeatures(org.id)
  assert.deepEqual(features.map((f) => f.feature), [ORGANIZATION_FEATURE.BNF_TOOLS])
})

test("primary key (orgId, feature): a second row is refused at the database, a second grant keeps the first", async () => {
  const org = await freshOrg()
  const first = await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.PREMIUM_MODELS, admin.id)
  await assert.rejects(
    prisma.organizationFeature.create({
      data: { orgId: org.id, feature: ORGANIZATION_FEATURE.PREMIUM_MODELS, grantedById: admin.id },
    }),
    (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002",
  )
  const again = await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.PREMIUM_MODELS, admin.id)
  assert.equal(again.grantedAt.getTime(), first.grantedAt.getTime())
  assert.equal((await OrganizationService.listFeatures(org.id)).length, 1)
})

test("concurrent first grants of one feature all succeed and keep the first granter", async () => {
  const other = await createTestUser()
  const roundOrgIds: string[] = []
  try {
    // One fresh (org, feature) per round: the first grant is the contended insert. Several
    // rounds because the race window is the database round trip, so a single round can
    // slip through; the pre-fix service fails nearly every round.
    for (let round = 0; round < 5; round += 1) {
      const org = await freshOrg()
      roundOrgIds.push(org.id)
      const feature = ORGANIZATION_FEATURE.BNF_TOOLS
      const grants = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          OrganizationService.grantFeature(org.id, feature, i % 2 === 0 ? admin.id : other.id),
        ),
      )
      const stored = await OrganizationService.listFeatures(org.id)
      assert.equal(stored.length, 1)
      for (const grant of grants) {
        assert.equal(grant.grantedById, stored[0].grantedById, "every caller sees the one stored grant")
        assert.equal(grant.grantedAt.getTime(), stored[0].grantedAt.getTime())
      }
    }
  } finally {
    // organization_feature.granted_by_id is ON DELETE RESTRICT: the grants go (with their org) before the user.
    await prisma.organization.deleteMany({ where: { id: { in: roundOrgIds } } })
    await deleteTestUser(other.id)
  }
})

test("a feature revoked right after its grant is idempotent: concurrent revokes both succeed", async () => {
  const org = await freshOrg()
  await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS, admin.id)
  await Promise.all([
    OrganizationService.revokeFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS),
    OrganizationService.revokeFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS),
  ])
  assert.deepEqual(await OrganizationService.listFeatures(org.id), [])
})

test("feature names come from ORGANIZATION_FEATURE: an unknown one is refused, granted or revoked", async () => {
  const org = await freshOrg()
  await assert.rejects(
    OrganizationService.grantFeature(org.id, UNKNOWN_FEATURE, admin.id),
    UnknownOrganizationFeatureError,
  )
  await assert.rejects(OrganizationService.revokeFeature(org.id, UNKNOWN_FEATURE), UnknownOrganizationFeatureError)
  assert.equal((await OrganizationService.listFeatures(org.id)).length, 0)
})

test("revokeFeature removes the grant; revoking a feature not granted is a no-op", async () => {
  const org = await freshOrg()
  await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.DATALAB_EXTRAS, admin.id)
  await OrganizationService.revokeFeature(org.id, ORGANIZATION_FEATURE.DATALAB_EXTRAS)
  await OrganizationService.revokeFeature(org.id, ORGANIZATION_FEATURE.DATALAB_EXTRAS)
  assert.deepEqual(await OrganizationService.listFeatures(org.id), [])
})

test("deleting an organization cascades its feature grants", async () => {
  const org = await freshOrg()
  await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS, admin.id)
  await prisma.organization.delete({ where: { id: org.id } })
  assert.equal(await prisma.organizationFeature.count({ where: { orgId: org.id } }), 0)
})

test("a stored feature name outside ORGANIZATION_FEATURE is a loud error on read", async () => {
  const org = await freshOrg()
  await OrganizationService.grantFeature(org.id, ORGANIZATION_FEATURE.BNF_TOOLS, admin.id)
  await prisma.organizationFeature.create({
    data: { orgId: org.id, feature: "retired_feature", grantedById: admin.id },
  })
  await assert.rejects(OrganizationService.listFeatures(org.id), (error: unknown) => {
    return error instanceof UnknownOrganizationFeatureError && error.feature === "retired_feature"
  })
})

test("a non-null platform_org_id must be a positive integer written as text: '', 'abc', '0', '007' are refused", async () => {
  for (const bad of ["", "abc", "0", "007", "-3", "4.2", " 5"]) {
    await assert.rejects(
      prisma.organization.create({
        data: { ...orgInput({ plan: ORGANIZATION_PLAN.PILOT }), platformOrgId: bad },
      }),
      violatesCheck("organization_platform_org_id_format_check"),
      `platform_org_id ${JSON.stringify(bad)} must be refused`,
    )
  }
  const id = platformOrgId()
  const ok = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: id })
  assert.equal(ok.platformOrgId, id)
})

test("the create schema refuses a platform org id that is not a positive integer", () => {
  for (const bad of ["", "abc", "0", "007", "-3"]) {
    assert.equal(
      createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: bad })).success,
      false,
      `platformOrgId ${JSON.stringify(bad)} must be refused`,
    )
  }
  assert.equal(
    createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: "42" })).success,
    true,
  )
})

test("a trial org needs trial_ends_at: refused at insert and at update by the CHECK, and by the create schema", async () => {
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.TRIAL, trialEndsAt: null })),
    violatesCheck("organization_trial_needs_end_check"),
  )
  const trial = await freshOrg({ plan: ORGANIZATION_PLAN.TRIAL, trialEndsAt: LATER })
  await assert.rejects(
    prisma.$executeRaw`UPDATE "organization" SET "trial_ends_at" = NULL WHERE "id" = ${trial.id}`,
    violatesCheck("organization_trial_needs_end_check"),
  )
  assert.equal(
    createOrganizationSchema.safeParse(orgInput({ plan: ORGANIZATION_PLAN.TRIAL, trialEndsAt: null })).success,
    false,
  )
})

test("a paid org needs period_anchor: refused at insert and at update by the CHECK, and by the create schema", async () => {
  await assert.rejects(
    OrganizationService.create(
      orgInput({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: "42", periodAnchor: null }),
    ),
    violatesCheck("organization_paid_needs_anchor_check"),
  )
  const paid = await freshOrg({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: platformOrgId(), periodAnchor: LATER })
  await assert.rejects(
    prisma.$executeRaw`UPDATE "organization" SET "period_anchor" = NULL WHERE "id" = ${paid.id}`,
    violatesCheck("organization_paid_needs_anchor_check"),
  )
  assert.equal(
    createOrganizationSchema.safeParse(
      orgInput({ plan: ORGANIZATION_PLAN.PAID, platformOrgId: "42", periodAnchor: null }),
    ).success,
    false,
  )
})

test("OrganizationPolicy.manage is true for an admin and false for every other role", () => {
  const base = { ...admin, groupIds: [] }
  for (const role of Object.values(USER_ROLE)) {
    assert.equal(
      new OrganizationPolicy({ ...base, role }).manage(),
      role === USER_ROLE.ADMIN,
      `role ${role}`,
    )
  }
})

test("one org per platform org: a second org with the same platform org id is refused by the database and by the service", async () => {
  const taken = platformOrgId()
  const first = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: taken })
  await assert.rejects(
    prisma.organization.create({
      data: { ...orgInput({ plan: ORGANIZATION_PLAN.PILOT }), platformOrgId: first.platformOrgId },
    }),
    (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002",
  )
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: taken })),
    (error: unknown) => error instanceof OrganizationPlatformOrgTakenError && error.platformOrgId === taken,
  )
})

test("many orgs without a platform org coexist (unique ignores NULL), and a taken slug is still a slug error", async () => {
  await freshOrg({ plan: ORGANIZATION_PLAN.PILOT })
  await freshOrg({ plan: ORGANIZATION_PLAN.PILOT })
  const org = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: platformOrgId() })
  await assert.rejects(
    OrganizationService.create(orgInput({ slug: org.slug, platformOrgId: platformOrgId() })),
    OrganizationSlugTakenError,
  )
})

test("when the slug AND the platform org id are both taken, the slug error wins", async () => {
  // Postgres reports whichever unique index it hits first, which is not a contract.
  // The service answers from its own lookups, slug first: the slug is the identifier
  // the admin types, so it is the one to change before the platform org is reported.
  const bySlug = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT })
  const byPlatformOrg = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: platformOrgId() })
  await assert.rejects(
    OrganizationService.create(
      orgInput({
        plan: ORGANIZATION_PLAN.PILOT,
        slug: bySlug.slug,
        platformOrgId: byPlatformOrg.platformOrgId,
      }),
    ),
    OrganizationSlugTakenError,
  )
})

test("a unique violation whose conflicting row vanished before the lookups rethrows the original error", async (t) => {
  const taken = await freshOrg({ plan: ORGANIZATION_PLAN.PILOT, platformOrgId: platformOrgId() })
  // Inject the race in the test only. The Prisma model delegate is a proxy, so
  // its methods cannot be mocked in place: the `organization` property of the
  // client is mocked to return a delegate whose findUnique first deletes the
  // conflicting row, then runs the real lookup, which therefore finds nothing.
  const realDelegate = prisma.organization
  let lookups = 0
  const racingDelegate = new Proxy(realDelegate, {
    get(target, property) {
      if (property !== "findUnique") return Reflect.get(target, property)
      return async (args: never) => {
        lookups += 1
        await target.deleteMany({ where: { id: taken.id } })
        return target.findUnique(args)
      }
    },
  })
  // `organization` is a plain data property, which node:test's getter mock refuses:
  // swap it with defineProperty and put the original descriptor back afterwards.
  const original = Object.getOwnPropertyDescriptor(prisma, "organization")
  assert.ok(original, "prisma.organization is an own property")
  Object.defineProperty(prisma, "organization", { ...original, value: racingDelegate })
  t.after(() => Object.defineProperty(prisma, "organization", { ...original, value: realDelegate }))
  await assert.rejects(
    OrganizationService.create(orgInput({ plan: ORGANIZATION_PLAN.PILOT, slug: taken.slug, platformOrgId: taken.platformOrgId })),
    (error: unknown) => {
      return (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        !(error instanceof OrganizationSlugTakenError) &&
        !(error instanceof OrganizationPlatformOrgTakenError)
      )
    },
  )
  assert.ok(lookups >= 1, "the lookups ran against the racing delegate")
})
