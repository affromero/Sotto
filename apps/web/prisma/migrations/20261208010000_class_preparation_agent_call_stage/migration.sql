ALTER TABLE "ClassPreparationAgentCall"
  ADD COLUMN "stage" TEXT NOT NULL DEFAULT 'setup';

ALTER TABLE "ClassPreparationAgentCall"
  ADD CONSTRAINT "ClassPreparationAgentCall_stage_check"
  CHECK ("stage" IN ('setup', 'intro', 'teaching', 'grammar', 'reading', 'listening', 'writing', 'speaking'));

CREATE INDEX "ClassPreparationAgentCall_courseId_rootId_stage_idx"
  ON "ClassPreparationAgentCall"("courseId", "rootId", "stage");
