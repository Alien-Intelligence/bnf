// models/organizations/schema.ts
// Query shapes, payload types and domain enums for organizations and the
// features granted to them. Domain enums live here, not in schema.prisma (plan,
// status and feature are plain String columns there) — see playbook/models.md.

import type {
  Organization as PrismaOrganization,
  OrganizationFeature as PrismaOrganizationFeature,
} from "@/lib/generated/prisma/client"

export type Organization = PrismaOrganization
export type OrganizationFeature = PrismaOrganizationFeature

/**
 * What an organization is on. `trial` is never billed (no platform org) and has
 * an end date, `paid` is always billed (platform org required) and has a billing
 * period anchor, `pilot` may be either. The same rules are CHECKs on the table
 * (migration bnf_orgs_and_features); the database also refuses any plan outside
 * this list.
 */
export const ORGANIZATION_PLAN = {
  TRIAL: "trial",
  PILOT: "pilot",
  PAID: "paid",
} as const
export type OrganizationPlan = (typeof ORGANIZATION_PLAN)[keyof typeof ORGANIZATION_PLAN]

/** Whether the org can use the workspace. Mirrored by a CHECK on the table. */
export const ORGANIZATION_STATUS = {
  ACTIVE: "active",
  READ_ONLY: "read_only",
  CLOSED: "closed",
} as const
export type OrganizationStatus =
  (typeof ORGANIZATION_STATUS)[keyof typeof ORGANIZATION_STATUS]

/**
 * The features an admin can grant to one organization on top of its plan.
 * Stored as a plain string validated against this list (the columns carry no
 * Postgres enum, per schema.prisma's header): adding a feature is a code change,
 * not a migration, and a stored value no longer in the list is a loud error
 * when read through OrganizationService.listFeatures, not a silent no-op.
 */
export const ORGANIZATION_FEATURE = {
  BNF_TOOLS: "bnf_tools",
  DATALAB_EXTRAS: "datalab_extras",
  PREMIUM_MODELS: "premium_models",
} as const
export type OrganizationFeatureName =
  (typeof ORGANIZATION_FEATURE)[keyof typeof ORGANIZATION_FEATURE]
