ALTER TABLE "ClassPreparationAgentCall"
  DROP CONSTRAINT "ClassPreparationAgentCall_courseId_fkey",
  ADD CONSTRAINT "ClassPreparationAgentCall_courseId_fkey"
    FOREIGN KEY ("courseId") REFERENCES "Course"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
