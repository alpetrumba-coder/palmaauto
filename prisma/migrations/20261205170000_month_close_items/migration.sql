-- Журнал закрытия месяца: пункты «что выяснить» (с галочкой и что сделали), заметки, сверка остатков; вопросы сотрудникам — с привязкой к месяцу.
ALTER TABLE "staff_questions" ADD COLUMN "month" TEXT;
CREATE INDEX "staff_questions_month_idx" ON "staff_questions"("month");
UPDATE "staff_questions" SET "month" = '2026-11' WHERE "topic" ILIKE 'Закрытие ноября%';

CREATE TABLE "month_close_items" (
  "id" TEXT NOT NULL,
  "month" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'todo',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_by" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "details" TEXT,
  "status" TEXT NOT NULL DEFAULT 'open',
  "resolution" TEXT,
  "done_by" TEXT,
  "done_at" TIMESTAMP(3),
  "account_id" TEXT,
  "fact_kop" INTEGER,
  CONSTRAINT "month_close_items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "month_close_items_month_idx" ON "month_close_items"("month");
