-- CreateTable
CREATE TABLE "organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "trial_ends_at" TIMESTAMP(3),
    "read_only_until" TIMESTAMP(3),
    "platform_org_id" TEXT,
    "period_anchor" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_feature" (
    "org_id" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "granted_by_id" TEXT NOT NULL,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_feature_pkey" PRIMARY KEY ("org_id","feature")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_slug_key" ON "organization"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "organization_platform_org_id_key" ON "organization"("platform_org_id");

-- CreateIndex
CREATE INDEX "organization_feature_granted_by_id_idx" ON "organization_feature"("granted_by_id");

-- AddForeignKey
ALTER TABLE "organization_feature" ADD CONSTRAINT "organization_feature_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_feature" ADD CONSTRAINT "organization_feature_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-added: CHECK constraints Prisma cannot express.
-- Plan and status are plain strings in Prisma; the database refuses any other value.
ALTER TABLE "organization" ADD CONSTRAINT "organization_plan_check"
    CHECK ("plan" IN ('trial', 'pilot', 'paid'));

ALTER TABLE "organization" ADD CONSTRAINT "organization_status_check"
    CHECK ("status" IN ('active', 'read_only', 'closed'));

-- platform_org_id holds the web-app organization id (an integer serial) as text:
-- a non-null value is a positive integer without leading zeros.
ALTER TABLE "organization" ADD CONSTRAINT "organization_platform_org_id_format_check"
    CHECK ("platform_org_id" IS NULL OR "platform_org_id" ~ '^[1-9][0-9]*$');

-- A paid org is billed on the platform, so it needs a platform org; a trial org is
-- never billed, so it must not carry one; a pilot org may or may not have one.
ALTER TABLE "organization" ADD CONSTRAINT "organization_platform_org_id_by_plan_check"
    CHECK (
        ("plan" <> 'paid' OR "platform_org_id" IS NOT NULL)
        AND ("plan" <> 'trial' OR "platform_org_id" IS NULL)
    );

-- Lifecycle dates: a trial org has an end date, a paid org the anchor of its
-- billing period.
ALTER TABLE "organization" ADD CONSTRAINT "organization_trial_needs_end_check"
    CHECK ("plan" <> 'trial' OR "trial_ends_at" IS NOT NULL);

ALTER TABLE "organization" ADD CONSTRAINT "organization_paid_needs_anchor_check"
    CHECK ("plan" <> 'paid' OR "period_anchor" IS NOT NULL);

-- Rollback (Prisma has no down migrations; run by hand, then delete this
-- migration's row from "_prisma_migrations"):
--   DROP TABLE "organization_feature";
--   DROP TABLE "organization";
