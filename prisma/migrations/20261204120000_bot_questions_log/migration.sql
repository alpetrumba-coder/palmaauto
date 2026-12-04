CREATE TABLE IF NOT EXISTS "telegram_log" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chat_id" BIGINT NOT NULL,
    "staff_name" TEXT,
    "direction" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "question_id" TEXT,
    CONSTRAINT "telegram_log_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "telegram_log_chat_id_at_idx" ON "telegram_log"("chat_id", "at");
CREATE INDEX IF NOT EXISTS "telegram_log_at_idx" ON "telegram_log"("at");

CREATE TABLE IF NOT EXISTS "staff_questions" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "staff_name" TEXT NOT NULL,
    "topic" TEXT,
    "deal_number" INTEGER,
    "text" TEXT NOT NULL,
    "options" JSONB,
    "status" TEXT NOT NULL DEFAULT 'open',
    "answer" TEXT,
    "answered_at" TIMESTAMP(3),
    "awaiting_text" BOOLEAN NOT NULL DEFAULT false,
    "tg_message_id" INTEGER,
    "resolution" TEXT,
    CONSTRAINT "staff_questions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "staff_questions_number_key" ON "staff_questions"("number");
CREATE INDEX IF NOT EXISTS "staff_questions_staff_id_status_idx" ON "staff_questions"("staff_id", "status");
