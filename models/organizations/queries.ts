import "server-only"

import { prisma } from "@/lib/db"
import type { OrganizationFeature } from "./schema"

export class OrganizationQueries {
  /** The features granted to one organization, oldest grant first. */
  static async listFeatures(orgId: string): Promise<OrganizationFeature[]> {
    return prisma.organizationFeature.findMany({
      where: { orgId },
      orderBy: { grantedAt: "asc" },
    })
  }
}
