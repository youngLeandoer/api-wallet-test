BEGIN;

ALTER TABLE "transactions"
    ALTER COLUMN "amount" TYPE NUMERIC(18, 2)
        USING ROUND("amount"::numeric, 2),
    ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "idempotency_key" VARCHAR(128),
    ADD CONSTRAINT "transactions_amount_positive" CHECK ("amount" > 0 AND "amount" <> 'NaN'::numeric),
    ADD CONSTRAINT "transactions_distinct_endpoints" CHECK ("account_from" IS DISTINCT FROM "account_to"),
    DROP CONSTRAINT "transactions_account_from_fkey",
    DROP CONSTRAINT "transactions_account_to_fkey",
    DROP CONSTRAINT "transactions_parent_id_fkey",
    ADD CONSTRAINT "transactions_account_from_fkey" FOREIGN KEY ("account_from") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transactions_account_to_fkey" FOREIGN KEY ("account_to") REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "transactions_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "users_name_key" ON "users" ("name");
CREATE INDEX "accounts_user_id_idx" ON "accounts" ("user_id");
CREATE UNIQUE INDEX "transactions_idempotency_key_key" ON "transactions" ("idempotency_key");
CREATE INDEX "transactions_account_from_created_at_id_idx" ON "transactions" ("account_from", "created_at", "id");
CREATE INDEX "transactions_account_to_created_at_id_idx" ON "transactions" ("account_to", "created_at", "id");
CREATE INDEX "transactions_parent_id_status_idx" ON "transactions" ("parent_id", "status");

SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT MAX(id) FROM "users"));
SELECT setval(pg_get_serial_sequence('accounts', 'id'), (SELECT MAX(id) FROM "accounts"));
SELECT setval(pg_get_serial_sequence('transactions', 'id'), (SELECT MAX(id) FROM "transactions"));

COMMIT;
