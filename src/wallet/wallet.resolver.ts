import { Args, Info, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Kind } from 'graphql';
import type { GraphQLResolveInfo, SelectionSetNode } from 'graphql';
import { WalletService } from './wallet.service.js';
import {
  AccountMoneyInput,
  TransactionReceipt,
  TransferInput,
  WalletUser,
} from './wallet.types.js';

function selectsPath(
  info: GraphQLResolveInfo,
  selection: SelectionSetNode | undefined,
  path: readonly string[],
): boolean {
  if (path.length === 0) return true;
  return (
    selection?.selections.some((node) => {
      switch (node.kind) {
        case Kind.FIELD:
          return (
            node.name.value === path[0] &&
            selectsPath(info, node.selectionSet, path.slice(1))
          );
        case Kind.INLINE_FRAGMENT:
          return selectsPath(info, node.selectionSet, path);
        case Kind.FRAGMENT_SPREAD:
          return selectsPath(
            info,
            info.fragments[node.name.value]?.selectionSet,
            path,
          );
      }
    }) ?? false
  );
}

@Resolver()
export class WalletResolver {
  constructor(private readonly wallet: WalletService) {}

  @Query(() => WalletUser, { nullable: true })
  user(
    @Args('name') name: string,
    @Info() info: GraphQLResolveInfo,
  ): Promise<WalletUser | null> {
    const withHistory = info.fieldNodes.some(({ selectionSet }) =>
      selectsPath(info, selectionSet, ['accounts', 'transactions']),
    );
    return this.wallet.user(name, withHistory);
  }

  @Mutation(() => TransactionReceipt)
  deposit(
    @Args('input') input: AccountMoneyInput,
  ): Promise<TransactionReceipt> {
    return this.wallet.move({
      ...input,
      accountFromId: null,
      accountToId: input.accountId,
    });
  }

  @Mutation(() => TransactionReceipt)
  withdraw(
    @Args('input') input: AccountMoneyInput,
  ): Promise<TransactionReceipt> {
    return this.wallet.move({
      ...input,
      accountFromId: input.accountId,
      accountToId: null,
    });
  }

  @Mutation(() => TransactionReceipt)
  transfer(@Args('input') input: TransferInput): Promise<TransactionReceipt> {
    return this.wallet.move({
      ...input,
      accountFromId: input.fromAccountId,
      accountToId: input.toAccountId,
    });
  }
}
