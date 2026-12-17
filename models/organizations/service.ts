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

function isUniqueViolation(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
}

/**
 * Whether a unique violation hit the given column. The driver adapter reports
 * the violated constraint's columns in `meta.driverAdapterError.cause.constraint.fields`.
 */
function violatesColumn(error: Prisma.PrismaClientKnownRequestError, column: string): boolean {
  const adapterError = (error.meta as { driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } } } | undefined)
    ?.driverAdapterError
  const fields = adapterError?.cause?.constraint?.fields
  return Array.isArray(fields) && fields.includes(column)
}

export class OrganizationService {
  /**
   * The plan rules (platform org, trial end, period anchor) are enforced by the
   * table's CHECKs, not re-implemented here: a violating insert throws. A taken slug is the one failure with a typed
   * error, because an admin can act on it.
   */
  static async create(input: CreateOrganizationInput): Promise<Organization> {
    try {
      return await prisma.organization.create({ data: input })
    } catch (error) {
      if (isUniqueViolation(error)) {
        if (input.platformOrgId !== null && violatesColumn(error, "platform_org_id")) {
          throw new OrganizationPlatformOrgTakenError(input.platformOrgId)
        }
        throw new OrganizationSlugTakenError(input.slug)
      }
      throw error
    }
  }

  /**
   * Granting an already-granted feature is idempotent and keeps the original
   * grant (who and when): the (orgId, feature) primary key makes the upsert a
   * no-op update. The type narrows callers; the runtime guard stays for untyped
   * ones (request bodies), and an unknown name throws before touching the database.
   */
  static async grantFeature(
    orgId: string,
    feature: OrganizationFeatureName,
    grantedById: string,
  ): Promise<OrganizationFeature> {
    if (!isFeatureName(feature)) throw new UnknownOrganizationFeatureError(feature)

    return prisma.organizationFeature.upsert({
      where: { orgId_feature: { orgId, feature } },
      create: { orgId, feature, grantedById },
      update: {},
    })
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
