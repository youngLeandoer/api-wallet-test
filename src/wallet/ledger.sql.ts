import { Prisma } from '../generated/prisma/client.js';

// Each account sees the outgoing leg as negative and the incoming leg as positive.
function accountEntries(accountId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT id, -amount AS amount, status, created_at, account_to AS peer
    FROM transactions WHERE account_from = ${accountId}
    UNION ALL
    SELECT id, amount, status, created_at, account_from AS peer
    FROM transactions WHERE account_to = ${accountId}
  `;
}

export function accountFunds(accountId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT COALESCE(SUM(amount) FILTER (WHERE status = 'COMPLETED'), 0) AS balance,
           COALESCE(SUM(amount) FILTER (
             WHERE status = 'COMPLETED' OR (
               status = 'HELD' AND amount < 0 AND NOT EXISTS (
                 SELECT 1 FROM transactions AS child
                 WHERE child.parent_id = entry.id
                   AND child.status IN ('COMPLETED', 'FAILED')
               )
             )
           ), 0) AS available
    FROM (${accountEntries(accountId)}) AS entry
  `;
}

export function accountsByUser(userId: number): Prisma.Sql {
  return Prisma.sql`
    SELECT account.id, account.currency, funds.balance, funds.available
    FROM accounts AS account
    CROSS JOIN LATERAL (${accountFunds(Prisma.sql`account.id`)}) AS funds
    WHERE account.user_id = ${userId}
    ORDER BY account.id
  `;
}

export function monthlyStatsByUser(userId: number): Prisma.Sql {
  return Prisma.sql`
    SELECT to_char(entry.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
           account.currency,
           COALESCE(SUM(entry.amount) FILTER (WHERE entry.amount > 0), 0) AS income,
           COALESCE(SUM(-entry.amount) FILTER (WHERE entry.amount < 0), 0) AS expense,
           COUNT(*)::int AS count
    FROM accounts AS account
    CROSS JOIN LATERAL (${accountEntries(Prisma.sql`account.id`)}) AS entry
    LEFT JOIN accounts AS peer ON peer.id = entry.peer
    WHERE account.user_id = ${userId}
      AND entry.status = 'COMPLETED'
      AND peer.user_id IS DISTINCT FROM account.user_id
    GROUP BY month, account.currency
    ORDER BY month, account.currency
  `;
}

export function recentTransactionsByUser(userId: number): Prisma.Sql {
  return Prisma.sql`
    SELECT account.id AS "accountId", entry.id, entry.amount, entry.status,
           entry.created_at AS "createdAt"
    FROM accounts AS account
    CROSS JOIN LATERAL (
      SELECT * FROM (${accountEntries(Prisma.sql`account.id`)}) AS history
      ORDER BY created_at DESC, id DESC
      LIMIT 100
    ) AS entry
    WHERE account.user_id = ${userId}
    ORDER BY account.id, entry.created_at DESC, entry.id DESC
  `;
}
