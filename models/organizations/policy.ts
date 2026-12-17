import type { PolicyUser } from "@/models/users/schema"
import { USER_ROLE } from "@/models/users/schema"

/**
 * Organizations and their feature grants are admin-managed. Like GroupPolicy,
 * it carries its own explicit admin check (there is no `before()` bypass).
 * The partner role arrives with the access gate (WP10.3).
 */
export class OrganizationPolicy {
  constructor(private user: PolicyUser) {}

  /** Create an organization, grant or revoke one of its features. */
  manage(): boolean {
    return this.user.role === USER_ROLE.ADMIN
  }
}
