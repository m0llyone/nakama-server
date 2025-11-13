const rpcFindMatch: nkruntime.RpcFunction = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  payload: string,
): string {
  if (!ctx.userId) {
    throw Error('No user ID in context');
  }

  let matches: nkruntime.Match[] = [];

  try {
    matches = nk.matchList(10, true, moduleName, 1, 1, '');
    logger.info('Find open matches: %d', matches.length);
  } catch (e) {
    logger.error('Error:', e);
  }

  if (matches.length > 0) {
    const match = matches[0];

    return JSON.stringify({
      matchIds: [match.matchId],
    });
  } else {
    let matchId: string;

    try {
      matchId = nk.matchCreate(moduleName, {});
      logger.info('Created new match: %s', matchId);
    } catch (error) {
      throw Error('Failed to create match: ' + error);
    }

    return JSON.stringify({
      matchIds: [matchId],
    });
  }
};
