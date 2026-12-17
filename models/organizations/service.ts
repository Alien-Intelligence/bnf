import "server-only"

import { Prisma } from "@/lib/generated/prisma/client"
import { prisma } from "@/lib/db"
import { ORGANIZATION_FEATURE, type Organization, type OrganizationFeature } from "./schema"
import type { CreateOrganizationInput } from "./types"

/** Thrown when an organization slug is already taken. */
export class OrganizationSlugTakenError extends Error {
  constructor(readonly slug: string) {
    super(`Une organisation portant l'identifiant « ${slug} » existe déjà.`)
    this.name = "OrganizationSlugTakenError"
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

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
}

export class OrganizationService {
  /**
   * The plan / platform-org rule is enforced by the table's CHECK, not
   * re-implemented here: a paid org without a platform org, or a trial org with
   * one, makes the insert throw. A taken slug is the one failure with a typed
   * error, because an admin can act on it.
   */
  static async create(input: CreateOrganizationInput): Promise<Organization> {
    try {
      return await prisma.organization.create({ data: input })
    } catch (error) {
      if (isUniqueViolation(error)) throw new OrganizationSlugTakenError(input.slug)
      throw error
    }
  }

  /**
   * Granting an already-granted feature is idempotent and keeps the original
   * grant (who and when): the unique (orgId, feature) makes the upsert a no-op
   * update. An unknown feature name throws before touching the database.
   */
  static async grantFeature(
    orgId: string,
    feature: string,
    grantedById: string,
  ): Promise<OrganizationFeature> {
    if (!FEATURE_NAMES.has(feature)) throw new UnknownOrganizationFeatureError(feature)

    return prisma.organizationFeature.upsert({
      where: { orgId_feature: { orgId, feature } },
      create: { orgId, feature, grantedById },
      update: {},
    })
  }

  /**
   * Revoking a feature that is not granted is a no-op: the caller's intent
   * ("this org does not have the feature") is satisfied either way.
   */
  static async revokeFeature(orgId: string, feature: string): Promise<void> {
    if (!FEATURE_NAMES.has(feature)) throw new UnknownOrganizationFeatureError(feature)

    await prisma.organizationFeature.deleteMany({ where: { orgId, feature } })
  }
}
