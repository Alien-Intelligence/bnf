// models/organizations/types.ts
// Zod schemas for organization payloads, shared by the API routes and forms.

import { z } from "zod"
import {
  ORGANIZATION_FEATURE,
  ORGANIZATION_PLAN,
  ORGANIZATION_STATUS,
} from "./schema"

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// The web-app organization id is an integer serial, carried as text. Same pattern as the CHECK.
const PLATFORM_ORG_ID_PATTERN = /^[1-9][0-9]*$/

export const organizationFeatureSchema = z.enum(ORGANIZATION_FEATURE)

export const createOrganizationSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    slug: z.string().min(2).max(60).regex(SLUG_PATTERN, "invalid slug"),
    plan: z.enum(ORGANIZATION_PLAN),
    status: z.enum(ORGANIZATION_STATUS),
    trialEndsAt: z.coerce.date().nullable(),
    readOnlyUntil: z.coerce.date().nullable(),
    platformOrgId: z
      .string()
      .regex(PLATFORM_ORG_ID_PATTERN, "invalid platform organization id")
      .nullable(),
    periodAnchor: z.coerce.date().nullable(),
  })
  // The same rule as the table's CHECK, so a form reports it before the database does.
  .refine((v) => v.plan !== ORGANIZATION_PLAN.PAID || v.platformOrgId !== null, {
    message: "a paid organization needs a platform organization",
    path: ["platformOrgId"],
  })
  .refine((v) => v.plan !== ORGANIZATION_PLAN.TRIAL || v.platformOrgId === null, {
    message: "a trial organization has no platform organization",
    path: ["platformOrgId"],
  })
  .refine((v) => v.plan !== ORGANIZATION_PLAN.TRIAL || v.trialEndsAt !== null, {
    message: "a trial organization needs an end date",
    path: ["trialEndsAt"],
  })
  .refine((v) => v.plan !== ORGANIZATION_PLAN.PAID || v.periodAnchor !== null, {
    message: "a paid organization needs a billing period anchor",
    path: ["periodAnchor"],
  })
export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>

export const grantFeatureSchema = z.object({
  feature: organizationFeatureSchema,
})
export type GrantFeatureInput = z.infer<typeof grantFeatureSchema>
