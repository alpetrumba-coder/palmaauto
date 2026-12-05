-- Закрытие месяца: журнал закрытий/переоткрытий, отметки согласования расходов сверх нормы, связь вопроса с операцией.
ALTER TABLE "operations" ADD COLUMN "approved_by" TEXT, ADD COLUMN "approved_at" TIMESTAMP(3), ADD COLUMN "approval_note" TEXT;
ALTER TABLE "staff_questions" ADD COLUMN "operation_id" TEXT;
CREATE INDEX "staff_questions_operation_id_idx" ON "staff_questions"("operation_id");

CREATE TABLE "month_closings" (
  "id" TEXT NOT NULL,
  "month" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "by" TEXT NOT NULL,
  "note" TEXT,
  "snapshot" JSONB,
  CONSTRAINT "month_closings_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "month_closings_month_idx" ON "month_closings"("month");

-- Запрет на уровне базы: операции с датой в закрытом месяце (по настройку accounting.closedThrough включительно)
-- нельзя добавить, изменить или аннулировать — ни из админки, ни из бота, ни скриптом. Отметки согласования менять можно.
CREATE OR REPLACE FUNCTION operations_closed_month_guard() RETURNS trigger AS $$
DECLARE closed date;
BEGIN
  SELECT CAST(value AS date) INTO closed FROM app_settings WHERE key = 'accounting.closedThrough' AND value ~ '^\d{4}-\d{2}-\d{2}$';
  IF closed IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.date <= closed THEN RAISE EXCEPTION 'Месяц закрыт: операции по % включительно менять нельзя. Сначала владелец открывает месяц обратно.', to_char(closed, 'DD.MM.YYYY'); END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.date <= closed THEN RAISE EXCEPTION 'Месяц закрыт: операции по % включительно добавлять нельзя. Сначала владелец открывает месяц обратно.', to_char(closed, 'DD.MM.YYYY'); END IF;
    RETURN NEW;
  END IF;
  IF (OLD.date <= closed OR NEW.date <= closed) AND (
       NEW.date IS DISTINCT FROM OLD.date OR NEW.type IS DISTINCT FROM OLD.type OR NEW.amount_kop IS DISTINCT FROM OLD.amount_kop
    OR NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.to_account_id IS DISTINCT FROM OLD.to_account_id
    OR NEW.category_id IS DISTINCT FROM OLD.category_id OR NEW.asset_id IS DISTINCT FROM OLD.asset_id OR NEW.deal_id IS DISTINCT FROM OLD.deal_id
    OR NEW.comment IS DISTINCT FROM OLD.comment OR NEW.voided_at IS DISTINCT FROM OLD.voided_at OR NEW.is_imported IS DISTINCT FROM OLD.is_imported
    OR NEW.needs_review IS DISTINCT FROM OLD.needs_review) THEN
    RAISE EXCEPTION 'Месяц закрыт: операции по % включительно менять нельзя. Сначала владелец открывает месяц обратно.', to_char(closed, 'DD.MM.YYYY');
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER operations_closed_month_guard BEFORE INSERT OR UPDATE OR DELETE ON "operations"
  FOR EACH ROW EXECUTE FUNCTION operations_closed_month_guard();
