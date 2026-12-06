CREATE TABLE "ClassPreparationAgentCall" (
  "courseId" TEXT NOT NULL REFERENCES "Course"("id") ON DELETE CASCADE,
  "rootId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "accountBinding" TEXT NOT NULL,
  "response" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("courseId", "rootId", "requestKey"),
  CONSTRAINT "ClassPreparationAgentCall_digest_check"
    CHECK ("requestKey" ~ '^[a-f0-9]{64}$' AND "accountBinding" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "ClassPreparationAgentCall_response_limit"
    CHECK ("response" IS NULL OR octet_length("response"::text) <= 1048576)
);

CREATE INDEX "ClassPreparationAgentCall_courseId_createdAt_idx"
  ON "ClassPreparationAgentCall"("courseId", "createdAt");
