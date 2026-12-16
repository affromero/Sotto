ALTER TABLE "CourseClass"
  ADD COLUMN "courseNotesOnly" BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION "guardAudioFrozenClassSource"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.id, OLD."courseId", OLD."lessonId", OLD.attempt, OLD.status, OLD."passThreshold",
      OLD."learningSelection", OLD."readingVocabulary", OLD."sourceTitle", OLD."sourceUrl",
      OLD."courseNotesOnly", OLD."skillRequirements", OLD."adaptiveSeed", OLD."prerequisiteGate")
     IS DISTINCT FROM
     (NEW.id, NEW."courseId", NEW."lessonId", NEW.attempt, NEW.status, NEW."passThreshold",
      NEW."learningSelection", NEW."readingVocabulary", NEW."sourceTitle", NEW."sourceUrl",
      NEW."courseNotesOnly", NEW."skillRequirements", NEW."adaptiveSeed", NEW."prerequisiteGate")
     AND "assessmentAudioSourceFrozen"(OLD.id) THEN
    RAISE EXCEPTION 'Class teaching is frozen by admitted assessment audio';
  END IF;
  RETURN NEW;
END $$;
