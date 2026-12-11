import {
  Field,
  GraphQLISODateTime,
  InputType,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { TransactionStatus } from '../generated/prisma/enums.js';

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class AccountTransaction {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  amount!: string;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType()
export class WalletAccount {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  currency!: string;

  @Field(() => String)
  balance!: string;

  @Field(() => String)
  available!: string;

  @Field(() => [AccountTransaction])
  transactions!: AccountTransaction[];
}

@ObjectType()
export class MonthlyStat {
  @Field(() => String)
  month!: string;

  @Field(() => String)
  currency!: string;

  @Field(() => String)
  income!: string;

  @Field(() => String)
  expense!: string;

  @Field(() => Int)
  count!: number;
}

@ObjectType()
export class WalletUser {
  @Field(() => String)
  name!: string;

  @Field(() => [WalletAccount])
  accounts!: WalletAccount[];

  @Field(() => [MonthlyStat])
  monthlyStats!: MonthlyStat[];
}

@InputType({ isAbstract: true })
class MoneyInput {
  @Field(() => String)
  amount!: string;

  @Field(() => String)
  idempotencyKey!: string;
}

@InputType()
export class AccountMoneyInput extends MoneyInput {
  @Field(() => Int)
  accountId!: number;
}

@InputType()
export class TransferInput extends MoneyInput {
  @Field(() => Int)
  fromAccountId!: number;

  @Field(() => Int)
  toAccountId!: number;
}

@ObjectType()
export class TransactionReceipt extends AccountTransaction {
  @Field(() => Int, { nullable: true })
  accountFromId!: number | null;

  @Field(() => Int, { nullable: true })
  accountToId!: number | null;
}
