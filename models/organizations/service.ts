import "server-only"

import { Prisma } from "@/lib/generated/prisma/client"
import { prisma } from "@/lib/db"
import {
  ORGANIZATION_FEATURE,
  type Organization,
  type OrganizationFeature,
  type OrganizationFeatureName,
} from "./schema"
import { OrganizationQueries } from "./queries"
import type { CreateOrganizationInput } from "./types"

/** Thrown when an organization slug is already taken. */
export class OrganizationSlugTakenError extends Error {
  constructor(readonly slug: string) {
    super(`Une organisation portant l'identifiant « ${slug} » existe déjà.`)
    this.name = "OrganizationSlugTakenError"
  }
}

/** Thrown when a platform organization already backs another organization. */
export class OrganizationPlatformOrgTakenError extends Error {
  constructor(readonly platformOrgId: string) {
    super(`L'organisation plateforme « ${platformOrgId} » est déjà rattachée à une organisation.`)
    this.name = "OrganizationPlatformOrgTakenError"
  }
}

/** Thrown when a feature name is not one of ORGANIZATION_FEATURE. */
export class UnknownOrganizationFeatureError extends Error {
  constructor(readonly feature: string) {
    super(`La fonctionnalité « ${feature} » n'existe pas.`)
    this.name = "UnknownOrganizationFeatureError"
  }
}

const FEATURE_NAMES: ReadonlySet<string> = new Set(Object.values(ORGANIZATION_FEATURE))

/** A stored organization feature whose name is known to be one of ORGANIZATION_FEATURE. */
export type GrantedOrganizationFeature = Omit<OrganizationFeature, "feature"> & {
  feature: OrganizationFeatureName
}

function isFeatureName(feature: string): feature is OrganizationFeatureName {
  return FEATURE_NAMES.has(feature)
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
}

/**
 * Which unique value of `input` is now held by another row, as a typed error.
 * Public API only: the driver's error shape is not relied on, the table is asked.
 * The slug is checked first: it is the identifier the admin types, so when both
 * values are taken the slug is the one to change first. When neither lookup finds
 * a row (the other row was deleted since), the original error is returned: never guess.
 */
async function conflictFor(input: CreateOrganizationInput, original: unknown): Promise<unknown> {
  const bySlug = await prisma.organization.findUnique({ where: { slug: input.slug }, select: { id: true } })
  if (bySlug) return new OrganizationSlugTakenError(input.slug)
  if (input.platformOrgId !== null) {
    const byPlatformOrg = await prisma.organization.findUnique({
      where: { platformOrgId: input.platformOrgId },
      select: { id: true },
    })
    if (byPlatformOrg) return new OrganizationPlatformOrgTakenError(input.platformOrgId)
  }
  return original
}

export class OrganizationService {
  /**
   * The plan rules (platform org, trial end, period anchor) are enforced by the
   * table's CHECKs, not re-implemented here: a violating insert throws. Two
   * failures have a typed error, because an admin can act on them:
   * OrganizationSlugTakenError (the slug is taken; checked first when both
   * collide) and OrganizationPlatformOrgTakenError (the platform organization
   * already backs another organization). When the conflicting row vanished
   * before the lookups, the original unique-violation error is rethrown.
   */
  static async create(input: CreateOrganizationInput): Promise<Organization> {
    try {
      return await prisma.organization.create({ data: input })
    } catch (error) {
      if (isUniqueViolation(error)) throw await conflictFor(input, error)
      throw error
    }
  }

  /**
   * Granting an already-granted feature is idempotent and keeps the first grant
   * (who and when): a re-grant must never rewrite who granted the feature first.
   * The insert is INSERT ... ON CONFLICT DO NOTHING (createMany skipDuplicates),
   * decided by the (orgId, feature) primary key inside the database, so concurrent
   * first grants cannot raise P2002. Prisma's upsert is not used: for this composite
   * key it runs a select then an insert, and two callers that both miss the select
   * collide on the insert. The stored row is read back after the insert, so every
   * caller gets the one winning grant. If a revoke deletes the row between the two
   * statements the read-back throws (P2025): the revoke came after the grant, and the
   * caller is told rather than handed a grant that no longer exists.
   * The type narrows callers; the runtime guard stays for untyped ones (request
   * bodies), and an unknown name throws before touching the database.
   */
  static async grantFeature(
    orgId: string,
    feature: OrganizationFeatureName,
    grantedById: string,
  ): Promise<OrganizationFeature> {
    if (!isFeatureName(feature)) throw new UnknownOrganizationFeatureError(feature)

    await prisma.organizationFeature.createMany({
      data: [{ orgId, feature, grantedById }],
      skipDuplicates: true,
    })
    return prisma.organizationFeature.findUniqueOrThrow({ where: { orgId_feature: { orgId, feature } } })
  }

  /**
   * The features granted to one organization, oldest grant first. A stored name
   * outside ORGANIZATION_FEATURE (a retired feature, a hand-edited row) throws
   * UnknownOrganizationFeatureError instead of being handed to callers.
   */
  static async listFeatures(orgId: string): Promise<GrantedOrganizationFeature[]> {
    const rows = await OrganizationQueries.listFeatures(orgId)
    return rows.map((row) => {
      if (!isFeatureName(row.feature)) throw new UnknownOrganizationFeatureError(row.feature)
      return { ...row, feature: row.feature }
    })
  }

  /**
   * Revoking a feature that is not granted is a no-op: the caller's intent
   * ("this org does not have the feature") is satisfied either way.
   */
  static async revokeFeature(orgId: string, feature: OrganizationFeatureName): Promise<void> {
    if (!isFeatureName(feature)) throw new UnknownOrganizationFeatureError(feature)

    await prisma.organizationFeature.deleteMany({ where: { orgId, feature } })
  }
}
