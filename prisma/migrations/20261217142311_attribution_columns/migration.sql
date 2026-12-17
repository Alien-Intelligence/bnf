-- AlterTable
ALTER TABLE "ingest_job" ADD COLUMN     "submitted_by_id" TEXT;

-- AlterTable
ALTER TABLE "message" ADD COLUMN     "user_id" TEXT;

-- AlterTable
ALTER TABLE "note" ADD COLUMN     "created_by_id" TEXT;

-- CreateIndex
CREATE INDEX "ingest_job_submitted_by_id_created_at_idx" ON "ingest_job"("submitted_by_id", "created_at");

-- CreateIndex
CREATE INDEX "message_user_id_created_at_idx" ON "message"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "note_created_by_id_created_at_idx" ON "note"("created_by_id", "created_at");

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note" ADD CONSTRAINT "note_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingest_job" ADD CONSTRAINT "ingest_job_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
