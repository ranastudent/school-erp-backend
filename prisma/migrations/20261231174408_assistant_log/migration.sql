-- CreateTable
CREATE TABLE "AssistantLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "role" "Role",
    "topic" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "handover" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssistantLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssistantLog_createdAt_idx" ON "AssistantLog"("createdAt");

-- CreateIndex
CREATE INDEX "AssistantLog_engine_createdAt_idx" ON "AssistantLog"("engine", "createdAt");
