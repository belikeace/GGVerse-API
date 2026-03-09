/**
 * Pure helpers for team challenge wager deduction and payout distribution.
 * Used by createChallenge (wager split) and handleDiscordVerification (pot/earnings split).
 */

/**
 * Split total wager evenly across user IDs. Last user gets remainder so total is exact.
 * @param {number} wagerAmount - Total wager
 * @param {number[]} userIds - Challenger-side member user IDs (lead + accepted members)
 * @returns {{ userId: number, amount: number }[]}
 */
export function getChallengerWagerSplit(wagerAmount, userIds) {
  if (!userIds?.length) return [];
  const count = userIds.length;
  const amountPerMember = wagerAmount / count;
  return userIds.map((userId, i) => {
    const amount = i === count - 1
      ? wagerAmount - amountPerMember * (count - 1)
      : amountPerMember;
    return { userId, amount };
  });
}

/**
 * Split pot and earnings evenly across winning user IDs (integer division).
 * @param {number} pot - Total pot (wager * 2)
 * @param {number} wagerAmount - Challenge wager (for earnings)
 * @param {number[]} winnerUserIds - Winning side member user IDs
 * @returns {{ userId: number, walletIncrement: number, earningsIncrement: number }[]}
 */
export function getWinnerPayoutSplit(pot, wagerAmount, winnerUserIds) {
  if (!winnerUserIds?.length) return [];
  const count = Math.max(winnerUserIds.length, 1);
  const walletIncrement = Math.floor(pot / count);
  const earningsIncrement = Math.floor(wagerAmount / count);
  return winnerUserIds.map((userId) => ({
    userId,
    walletIncrement,
    earningsIncrement
  }));
}
