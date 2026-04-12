-- =============================================================================
-- Migration: QA env, team confirm, user search (plan dbcf49e7)
-- =============================================================================
--
-- This script applies the database changes for the update that includes:
--   1. API URL by build type (internal=QA, prod=PROD)  → no DB changes
--   2. Team members must confirm challenges            → Challenge_Participant table (below)
--   3. Search users by username for team invite        → no DB changes (uses existing Users)
--
-- Run in Supabase SQL Editor (or any PostgreSQL client) if you cannot use
-- prisma migrate (e.g. due to schema drift). Safe to run multiple times
-- (CREATE IF NOT EXISTS / IF NOT EXISTS used throughout).
--
-- After running: npx prisma generate
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 2. Team confirm: table for participation/confirmation before wallet deduction
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "Challenge_Participant" (
  "id" SERIAL PRIMARY KEY,
  "ChallengeId" INTEGER NOT NULL,
  "UserId" INTEGER NOT NULL,
  "Side" VARCHAR(50) NOT NULL,
  "ConfirmedAt" TIMESTAMPTZ(6),
  "RequestId" INTEGER,
  CONSTRAINT "Challenge_Participant_ChallengeId_fkey" FOREIGN KEY ("ChallengeId") REFERENCES "Challenges"("id") ON DELETE CASCADE,
  CONSTRAINT "Challenge_Participant_RequestId_fkey" FOREIGN KEY ("RequestId") REFERENCES "Challenge_Requests"("id") ON DELETE CASCADE,
  CONSTRAINT "Challenge_Participant_UserId_fkey" FOREIGN KEY ("UserId") REFERENCES "Users"("id") ON DELETE CASCADE,
  CONSTRAINT "Challenge_Participant_ChallengeId_UserId_RequestId_key" UNIQUE ("ChallengeId", "UserId", "RequestId")
);

CREATE INDEX IF NOT EXISTS "Challenge_Participant_ChallengeId_idx" ON "Challenge_Participant"("ChallengeId");
CREATE INDEX IF NOT EXISTS "Challenge_Participant_UserId_idx" ON "Challenge_Participant"("UserId");
CREATE INDEX IF NOT EXISTS "Challenge_Participant_RequestId_idx" ON "Challenge_Participant"("RequestId");

-- No schema changes required for:
--   - Challenges.Status or Challenge_Requests.Status (existing VarChar supports 'pending_member_confirm')
--   - User search (GET /users/search uses existing Users table)
