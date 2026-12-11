import { Injectable } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { Prisma } from '../generated/prisma/client.js';
import type { Transaction } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  accountFunds,
  accountsByUser,
  monthlyStatsByUser,
  recentTransactionsByUser,
} from './ledger.sql.js';
import type {
  AccountTransaction,
  MonthlyStat,
  TransactionReceipt,
  WalletAccount,
  WalletUser,
} from './wallet.types.js';

type Funds = { balance: Prisma.Decimal; available: Prisma.Decimal };
type AccountRow = Pick<WalletAccount, 'id' | 'currency'> & Funds;
type StatsRow = Omit<MonthlyStat, 'income' | 'expense'> & {
  income: Prisma.Decimal;
  expense: Prisma.Decimal;
};
type HistoryRow = Omit<AccountTransaction, 'amount'> & {
  amount: Prisma.Decimal;
  accountId: number;
};
type Movement = {
  accountFromId: number | null;
  accountToId: number | null;
  amount: string;
  idempotencyKey: string;
};

function walletError(code: string, message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  async user(
    name: string,
    includeTransactions: boolean,
  ): Promise<WalletUser | null> {
    return this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { name },
          select: { id: true, name: true },
        });
        if (!user) return null;

        const accounts = await tx.$queryRaw<AccountRow[]>(
          accountsByUser(user.id),
        );
        const stats = await tx.$queryRaw<StatsRow[]>(
          monthlyStatsByUser(user.id),
        );
        const history = includeTransactions
          ? await tx.$queryRaw<HistoryRow[]>(recentTransactionsByUser(user.id))
          : [];

        const historyByAccount = new Map<number, AccountTransaction[]>();
        for (const { accountId, amount, ...entry } of history) {
          const entries = historyByAccount.get(accountId) ?? [];
          entries.push({ ...entry, amount: amount.toFixed(2) });
          historyByAccount.set(accountId, entries);
        }

        return {
          name: user.name,
          accounts: accounts.map(({ balance, available, ...account }) => ({
            ...account,
            balance: balance.toFixed(2),
            available: available.toFixed(2),
            transactions: historyByAccount.get(account.id) ?? [],
          })),
          monthlyStats: stats.map(({ income, expense, ...stat }) => ({
            ...stat,
            income: income.toFixed(2),
            expense: expense.toFixed(2),
          })),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async move(input: Movement): Promise<TransactionReceipt> {
    const { accountFromId, accountToId, idempotencyKey } = input;
    if (!/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/.test(input.amount)) {
      throw walletError(
        'BAD_USER_INPUT',
        'Amount must have at most two decimal places',
      );
    }
    const amount = new Prisma.Decimal(input.amount);
    if (!amount.gt(0)) {
      throw walletError('BAD_USER_INPUT', 'Amount must be positive');
    }
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
      throw walletError('BAD_USER_INPUT', 'Invalid idempotency key');
    }
    if (accountFromId === accountToId) {
      throw walletError('BAD_USER_INPUT', 'Source and destination must differ');
    }

    const ids = [accountFromId, accountToId].filter((id) => id !== null);
    const where = { idempotencyKey };
    const receipt = (row: Transaction): TransactionReceipt => {
      if (
        row.accountFromId !== accountFromId ||
        row.accountToId !== accountToId ||
        !row.amount.eq(amount)
      ) {
        throw walletError(
          'IDEMPOTENCY_CONFLICT',
          'Key already used for a different movement',
        );
      }
      return { ...row, amount: row.amount.toFixed(2) };
    };

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const accounts = await tx.$queryRaw<
            Pick<WalletAccount, 'id' | 'currency'>[]
          >`
            SELECT id, currency FROM accounts
            WHERE id IN (${Prisma.join(ids)})
            ORDER BY id
            FOR NO KEY UPDATE
          `;
          const previous = await tx.transaction.findUnique({ where });
          if (previous) return receipt(previous);

          if (accounts.length !== ids.length) {
            throw walletError('NOT_FOUND', 'Account not found');
          }

          if (
            accounts.length === 2 &&
            accounts[0].currency !== accounts[1].currency
          ) {
            throw walletError(
              'BAD_USER_INPUT',
              'Transfer currencies must match',
            );
          }
          if (accountFromId !== null) {
            const [funds] = await tx.$queryRaw<Funds[]>`
              ${accountFunds(Prisma.sql`${accountFromId}`)}
            `;
            if (funds.available.lt(amount)) {
              throw walletError(
                'INSUFFICIENT_FUNDS',
                'Insufficient available funds',
              );
            }
          }

          const row = await tx.transaction.create({
            data: {
              accountFromId,
              accountToId,
              amount,
              idempotencyKey,
              status: 'COMPLETED',
            },
          });
          return receipt(row);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (error) {
      // Disjoint account sets can race on the same unique key.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const previous = await this.prisma.transaction.findUnique({ where });
        if (previous) return receipt(previous);
      }
      throw error;
    }
  }
}
