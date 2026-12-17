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
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "granted_by_id" TEXT NOT NULL,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_feature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_slug_key" ON "organization"("slug");

-- CreateIndex
CREATE INDEX "organization_feature_granted_by_id_idx" ON "organization_feature"("granted_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_feature_org_id_feature_key" ON "organization_feature"("org_id", "feature");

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

-- A paid org is billed on the platform, so it needs a platform org; a trial org is
-- never billed, so it must not carry one; a pilot org may or may not have one.
ALTER TABLE "organization" ADD CONSTRAINT "organization_platform_org_id_by_plan_check"
    CHECK (
        ("plan" <> 'paid' OR "platform_org_id" IS NOT NULL)
        AND ("plan" <> 'trial' OR "platform_org_id" IS NULL)
    );
