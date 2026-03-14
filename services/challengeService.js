import prisma from '../prisma/prisma.js';
import * as pushNotificationService from './pushNotificationService.js';
import { isTeamLeadForGameConsole } from './teamService.js';
import { getChallengerWagerSplit } from './teamChallengePayouts.js';

/**
 * Parse and validate :challengeId from req.params. On invalid/missing, sends 400 and returns null.
 * @returns {number|null} Valid challenge id or null (response already sent).
 */
function parseChallengeIdParam(req, res) {
  const { challengeId } = req.params;
  const id = parseInt(challengeId, 10);
  if (challengeId == null || challengeId === '' || !Number.isInteger(id) || id < 1) {
    res.status(400).json({ error: 'Invalid or missing challenge ID' });
    return null;
  }
  return id;
}

/**
 * Parse and validate userId param (e.g. from req.params.userId). Pure function for unit testing.
 * @param {string|undefined|null} userId - raw param value
 * @returns {{ valid: true, id: number } | { valid: false }}
 */
export function parseUserIdParam(userId) {
  if (userId == null || userId === '') return { valid: false };
  const id = parseInt(userId, 10);
  const asFloat = parseFloat(userId);
  if (!Number.isInteger(id) || id < 1 || asFloat !== id) {
    return { valid: false };
  }
  return { valid: true, id };
}

/**
 * Create a new challenge
 */
export const createChallenge = async (req, res) => {
  try {
    const { challengerId, challengedId, game, console, wager } = req.body;

    // Validate required fields
    if (!challengerId || !game || !wager) {
      return res.status(400).json({ 
        error: 'Missing required fields: challengerId, game, wager' 
      });
    }

    // Check if challenger exists
    const challenger = await prisma.Users.findUnique({
      where: { id: challengerId },
      select: {
        id: true,
        Username: true,
        Avatar: true,
        MMI: true,
        PushToken: true,
        Discord: true,
        Wallet: true
      }
    });

    if (!challenger) {
      return res.status(404).json({ error: 'Challenger not found' });
    }

    // Validate Discord ID is linked
    if (!challenger.Discord) {
      return res.status(400).json({
        error: 'Please link your Discord ID with GGVerse before creating a match'
      });
    }

    // Validate wallet: for team challenges we validate all members later; for non-team, challenger must cover full wager
    const wagerAmountNum = parseFloat(wager);
    if (wagerAmountNum <= 0 || isNaN(wagerAmountNum)) {
      return res.status(400).json({ error: 'Invalid wager amount' });
    }
    if (!req.body.teamId && challenger.Wallet < wagerAmountNum) {
      return res.status(400).json({
        error: 'Insufficient Balance. Please credit into your account to increase your wager limit'
      });
    }

    // Determine challenge status and validate challengedId
    let status = 'pending';
    let challenged = null;
    
    if (challengedId) {
      // Traditional challenge with specific opponent
      challenged = await prisma.Users.findUnique({ 
        where: { id: challengedId },
        select: {
          id: true,
          Username: true,
          Avatar: true,
          MMI: true,
          PushToken: true
        }
      });

      if (!challenged) {
        return res.status(404).json({ error: 'Challenged user not found' });
      }

      // Prevent self-challenge
      if (challengerId === challengedId) {
        return res.status(400).json({ error: 'Cannot challenge yourself' });
      }

      // Check if there's already a pending challenge between these users
      const existingChallenge = await prisma.Challenges.findFirst({
        where: {
          OR: [
            {
              ChallengerId: challengerId,
              ChallengedId: challengedId,
              Status: 'pending'
            },
            {
              ChallengerId: challengedId,
              ChallengedId: challengerId,
              Status: 'pending'
            }
          ]
        }
      });

      if (existingChallenge) {
        return res.status(409).json({ 
          error: 'A pending challenge already exists between these users' 
        });
      }
    } else {
      // Open challenge - anyone with wallet + Discord can open (team optional)
      status = 'open';
    }

    // Optional: validate teamId and set on challenge
    let teamIdToSet = null;
    const { teamId } = req.body;
    if (teamId != null && teamId !== '') {
      const team = await prisma.Teams.findUnique({
        where: { id: parseInt(teamId) },
        select: { id: true, LeadUserId: true, Game: true, Console: true }
      });
      if (!team || team.LeadUserId !== challengerId || team.Game !== game) {
        return res.status(400).json({ error: 'Invalid teamId or team does not match game/lead.' });
      }
      if (console != null && team.Console !== parseInt(console)) {
        return res.status(400).json({ error: 'Team console does not match challenge console.' });
      }
      teamIdToSet = team.id;
    }

    // Set expiration to 7 days from now
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    const wagerAmount = parseFloat(wager);

    // For team challenges: resolve challenger-side member list. If team, use member-confirm flow (no deduction until all confirm).
    let challengerSideUserIds = [challengerId];
    const useMemberConfirmFlow = teamIdToSet != null;
    if (teamIdToSet != null) {
      const team = await prisma.Teams.findUnique({
        where: { id: teamIdToSet },
        select: { LeadUserId: true }
      });
      const members = await prisma.TeamMember.findMany({
        where: { TeamId: teamIdToSet, Status: 'accepted' },
        select: { UserId: true }
      });
      const allMemberIds = members.map((m) => m.UserId);
      if (team?.LeadUserId != null && !allMemberIds.includes(team.LeadUserId)) {
        allMemberIds.unshift(team.LeadUserId);
      }
      const selectedMemberIds = Array.isArray(req.body.selectedMemberIds)
        ? req.body.selectedMemberIds.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id) && id > 0)
        : [];
      challengerSideUserIds = selectedMemberIds.length > 0
        ? selectedMemberIds.filter((id) => allMemberIds.includes(id))
        : allMemberIds;
      if (challengerSideUserIds.length === 0) {
        challengerSideUserIds = [challengerId];
      }
      // Validate each can pay their share (we'll deduct only when all confirm)
      const count = challengerSideUserIds.length;
      const amountPerMember = wagerAmount / count;
      const wallets = await prisma.Users.findMany({
        where: { id: { in: challengerSideUserIds } },
        select: { id: true, Wallet: true }
      });
      for (const u of wallets) {
        if (u.Wallet < amountPerMember) {
          return res.status(400).json({
            error: 'One or more team members have insufficient balance for their share of the wager.'
          });
        }
      }
    }

    const finalStatus = useMemberConfirmFlow ? 'pending_member_confirm' : status;

    // Create challenge; deduct wallet only if not using member-confirm flow
    const challenge = await prisma.$transaction(async (tx) => {
      const newChallenge = await tx.Challenges.create({
        data: {
          ChallengerId: challengerId,
          ChallengedId: challengedId || null,
          Game: game,
          Console: console || null,
          Wager: wagerAmount,
          ExpiresAt: expiresAt,
          Status: finalStatus,
          ...(teamIdToSet != null ? { TeamId: teamIdToSet } : {})
        },
        include: {
          Users_Challenges_ChallengerIdToUsers: {
            select: {
              id: true,
              Username: true,
              Avatar: true,
              MMI: true
            }
          },
          Users_Challenges_ChallengedIdToUsers: {
            select: {
              id: true,
              Username: true,
              Avatar: true,
              MMI: true
            }
          }
        }
      });

      if (useMemberConfirmFlow) {
        for (const userId of challengerSideUserIds) {
          await tx.Challenge_Participant.create({
            data: {
              ChallengeId: newChallenge.id,
              UserId: userId,
              Side: 'challenger',
              RequestId: null
            }
          });
        }
      } else {
        const wagerSplits = getChallengerWagerSplit(wagerAmount, challengerSideUserIds);
        for (const { userId, amount } of wagerSplits) {
          await tx.Users.update({
            where: { id: userId },
            data: { Wallet: { decrement: amount } }
          });
        }
      }

      return newChallenge;
    });

    // Send push notification to challenged user (only if not an open challenge)
    if (challenged && challenged.PushToken) {
      try {
        await pushNotificationService.sendChallengeNotification(
          challenged.PushToken,
          challenger.Username || 'Someone',
          {
            id: challenge.id,
            challengerId: challenge.ChallengerId,
            game: challenge.Game,
            wager: challenge.Wager,
          }
        );
      } catch (notificationError) {
        // Don't fail challenge creation if notification fails
        console.error('Error sending push notification for challenge:', notificationError);
      }
    }

    res.status(201).send({
      message: 'Challenge created successfully',
      success: true,
      challenge
    });

  } catch (error) {
    console.error('Error creating challenge:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Get all challenges for a user (as challenger or challenged)
 * Note: Open challenges are excluded - they should only appear in marketplace
 */
export const getUserChallenges = async (req, res) => {
  try {
    const parsed = parseUserIdParam(req.params.userId);
    if (!parsed.valid) {
      return res.status(400).json({ error: 'Invalid or missing user ID' });
    }
    const id = parsed.id;
    const { status } = req.query;

    let whereClause = {
      OR: [
        { ChallengerId: id },
        { ChallengedId: id },
        { Challenge_Participant: { some: { UserId: id } } }
      ],
      Status: { not: 'open' }
    };

    if (status && ['pending', 'accepted', 'declined', 'expired', 'pending_member_confirm'].includes(status)) {
      whereClause.Status = status;
    }

    const challenges = await prisma.Challenges.findMany({
      where: whereClause, 
      include: {
        Users_Challenges_ChallengerIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        },
        Users_Challenges_ChallengedIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        },
        // Include pending requests for challenges where user is challenger
        // Note: Only for non-open challenges that have requests
        Challenge_Requests: {
          where: {
            Status: 'request'
          },
          include: {
            Users: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true
              }
            }
          },
          orderBy: {
            createdAt: 'desc'
          }
        }
      },
      orderBy: {
        CreatedAt: 'desc'
      }
    });

    // Get open challenges where user is challenger to show their pending requests
    // These are returned separately so frontend can display requests for open challenges
    const openChallengesWithRequests = await prisma.Challenges.findMany({
      where: {
        ChallengerId: parseInt(userId),
        Status: 'open'
      },
      include: {
        Users_Challenges_ChallengerIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        },
        Challenge_Requests: {
          where: {
            Status: 'request'
          },
          include: {
            Users: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true
              }
            }
          },
          orderBy: {
            createdAt: 'desc'
          }
        }
      },
      orderBy: {
        CreatedAt: 'desc'
      }
    });

    // Also get requests where user created the request (ChallengerId in Challenge_Requests is the person creating the request)
    // Include both pending ('request') and declined requests so users can see their declined requests
    const userRequests = await prisma.Challenge_Requests.findMany({
      where: {
        ChallengerId: parseInt(userId), // Person who created the request
        //Status: 'request'
      },
      include: {
        Challenges: {
          include: {
            Users_Challenges_ChallengerIdToUsers: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true
              }
            }
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    res.status(200).send({
      message: 'Challenges fetched successfully',
      success: true,
      challenges,
      openChallengesWithRequests, // Open challenges with requests (for displaying requests to challenger)
      requests: userRequests // Requests where user created the request
    });

  } catch (error) {
    console.error('Error fetching user challenges:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Get all open challenges
 */
export const getOpenChallenges = async (req, res) => {
  try {
    const { game } = req.query;

    let whereClause = {
      Status: 'open',
      ChallengedId: null
    };

    // Filter by game if provided
    if (game) {
      whereClause.Game = game;
    }

    // Exclude expired challenges
    whereClause.ExpiresAt = {
      gt: new Date()
    };

    const challenges = await prisma.Challenges.findMany({
      where: whereClause,
      include: {
        Users_Challenges_ChallengerIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        }
      },
      orderBy: [
        { Game: 'asc' },
        { CreatedAt: 'desc' }
      ]
    });

    res.status(200).send({
      message: 'Open challenges fetched successfully',
      success: true,
      challenges
    });

  } catch (error) {
    console.error('Error fetching open challenges:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Accept a challenge
 */
export const acceptChallenge = async (req, res) => {
  try {
    const challengeId = parseChallengeIdParam(req, res);
    if (challengeId == null) return;
    const { userId, wager, requestId } = req.body;

    // Validate required fields
    if (!userId) {
      return res.status(400).json({ error: 'userId is required' });
    }

    const challenge = await prisma.Challenges.findUnique({
      where: { id: challengeId },
      include: {
        Users_Challenges_ChallengerIdToUsers: {
          select: {
            id: true,
            Username: true,
            Wallet: true
          }
        },
        Users_Challenges_ChallengedIdToUsers: {
          select: {
            id: true,
            Username: true,
            Wallet: true
          }
        }
      }
    });

    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // Check if challenge has expired
    if (new Date() > challenge.ExpiresAt) {
      await prisma.Challenges.update({
        where: { id: challengeId },
        data: { Status: 'expired' }
      });
      return res.status(400).json({ error: 'Challenge has expired' });
    }

    // Handle open challenges vs regular challenges
    if (challenge.Status === 'open') {
      // If requestId is provided, challenger is accepting a specific request
      if (requestId) {
        // Challenger accepting a specific request for an open challenge
        if (challenge.ChallengerId !== parseInt(userId)) {
          return res.status(403).json({ error: 'Only the challenger can accept requests for this challenge' });
        }

        // Find the request
        const challengeRequest = await prisma.Challenge_Requests.findFirst({
          where: {
            id: parseInt(requestId),
            ChallengeId: challengeId,
            Status: 'request'
          },
          include: {
            Users: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true,
                PushToken: true,
                Discord: true,
                Wallet: true
              }
            }
          }
        });

        if (!challengeRequest) {
          return res.status(404).json({ error: 'Request not found or already processed' });
        }

        if (!challengeRequest.Users) {
          return res.status(404).json({ error: 'User associated with request not found' });
        }

        // Wager is stored in dollars
        const requestWager = challengeRequest.Wager;
        const originalWager = challenge.Wager;
        
        // Note: Wallet validation and deduction already happened when the request was created
        // No need to check again here

        // Adjust original challenger's wallet based on wager difference
        // If final wager is more than original, challenger pays the difference
        // If final wager is less than original, challenger gets a refund
        if (requestWager !== originalWager) {
          const wagerDifference = requestWager - originalWager;
          
          // Get challenger's current wallet to validate they can pay if needed
          const challenger = await prisma.Users.findUnique({
            where: { id: challenge.ChallengerId },
            select: { Wallet: true }
          });

          if (wagerDifference > 0) {
            // Final wager is higher - challenger needs to pay the difference
            if (challenger.Wallet < wagerDifference) {
              return res.status(400).json({
                error: 'Insufficient balance. You need additional funds to accept this wager amount.'
              });
            }
            // Deduct the difference from challenger
            await prisma.Users.update({
              where: { id: challenge.ChallengerId },
              data: { Wallet: { decrement: wagerDifference } }
            });
          } else {
            // Final wager is lower - challenger gets a refund
            await prisma.Users.update({
              where: { id: challenge.ChallengerId },
              data: { Wallet: { increment: Math.abs(wagerDifference) } }
            });
          }
        }

        // Update selected request to accepted
        await prisma.Challenge_Requests.update({
          where: { id: parseInt(requestId) },
          data: { Status: 'accepted' }
        });

        // Deny all other requests for this challenge (set to 'denied' so they can still be tracked)
        const deniedRequests = await prisma.Challenge_Requests.findMany({
          where: {
            ChallengeId: challengeId,
            id: { not: parseInt(requestId) },
            Status: 'request'
          },
          include: {
            Users: {
              select: {
                id: true,
                Username: true,
                PushToken: true
              }
            }
          }
        });

        // Update all other requests to 'denied' status
        await prisma.Challenge_Requests.updateMany({
          where: {
            ChallengeId: challengeId,
            id: { not: parseInt(requestId) },
            Status: 'request'
          },
          data: { Status: 'declined' }
        });

        // Update ChallengeRequests array - remove all request IDs since challenge is now accepted
        // The challenge is no longer open, so we clear the requests array
        await prisma.Challenges.update({
          where: { id: challengeId },
          data: {
            ChallengeRequests: []
          }
        });

        // Update challenge: set ChallengedId, Status, and Wager
        // ChallengerId in Challenge_Requests is the person who created the request (Player B)
        // This becomes the ChallengedId in the Challenges table
        const updatedChallenge = await prisma.Challenges.update({
          where: { id: challengeId },
          data: {
            ChallengedId: challengeRequest.ChallengerId, // Person who created the request (Player B)
            Status: 'accepted',
            Wager: requestWager
          },
          include: {
            Users_Challenges_ChallengerIdToUsers: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true,
                PushToken: true,
                Discord: true
              }
            },
            Users_Challenges_ChallengedIdToUsers: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true,
                PushToken: true,
                Discord: true
              }
            }
          }
        });

        // Send notifications to users whose requests were denied
        try {
          for (const deniedRequest of deniedRequests) {
            if (deniedRequest.Users?.PushToken) {
              await pushNotificationService.sendChallengeDeclinedNotification(
                deniedRequest.Users.PushToken,
                updatedChallenge.Users_Challenges_ChallengerIdToUsers.Username || 'Your opponent',
                {
                  id: updatedChallenge.id,
                  challengerId: updatedChallenge.ChallengerId,
                }
              );
            }
          }
        } catch (notificationError) {
          console.error('Error sending push notifications for declined requests:', notificationError);
        }

        // Discord thread will be created by frontend when it detects status is 'accepted'

        // Send push notification to challenged user
        try {
          if (challengeRequest.Users?.PushToken) {
            await pushNotificationService.sendChallengeAcceptedNotification(
              challengeRequest.Users.PushToken,
              updatedChallenge.Users_Challenges_ChallengerIdToUsers.Username || 'Your opponent',
              {
                id: updatedChallenge.id,
                challengerId: updatedChallenge.ChallengerId,
              }
            );
          }
        } catch (notificationError) {
          console.error('Error sending push notification for challenge acceptance:', notificationError);
        }

        return res.status(200).send({
          message: 'Challenge request sent successfully',
          success: true,
          challenge: updatedChallenge
        });
      }

      // Open challenge: accept as solo (no team) or as team (team lead + selectedMemberIds required)
      if (challenge.ChallengerId === parseInt(userId)) {
        return res.status(400).json({ error: 'Cannot accept your own open challenge' });
      }

      const acceptTeamId = req.body.teamId != null && req.body.teamId !== '' ? parseInt(req.body.teamId, 10) : null;
      const acceptSelectedMemberIds = Array.isArray(req.body.selectedMemberIds)
        ? req.body.selectedMemberIds.map((id) => parseInt(id, 10)).filter((id) => !isNaN(id) && id > 0)
        : [];

      const useAcceptMemberConfirmFlow = acceptTeamId != null && acceptSelectedMemberIds.length > 0;

      if (useAcceptMemberConfirmFlow) {
        const isLead = await isTeamLeadForGameConsole(
          parseInt(userId),
          challenge.Game,
          challenge.Console
        );
        if (!isLead) {
          return res.status(403).json({
            error: 'Only team leads can accept open challenges with a team for this game/console.'
          });
        }
        const team = await prisma.Teams.findUnique({
          where: { id: acceptTeamId },
          select: { id: true, LeadUserId: true, Game: true, Console: true }
        });
        if (!team || team.LeadUserId !== parseInt(userId) || team.Game !== challenge.Game) {
          return res.status(400).json({ error: 'Invalid team for this challenge.' });
        }
        const members = await prisma.TeamMember.findMany({
          where: { TeamId: acceptTeamId, Status: 'accepted' },
          select: { UserId: true }
        });
        const allMemberIds = [team.LeadUserId, ...members.map((m) => m.UserId)].filter(Boolean);
        const challengedSideUserIds = acceptSelectedMemberIds.filter((id) => allMemberIds.includes(id));
        if (challengedSideUserIds.length === 0) {
          return res.status(400).json({ error: 'No valid team members selected.' });
        }
        const finalWager = parseFloat(challenge.Wager);
        const amountPerMember = finalWager / challengedSideUserIds.length;
        const wallets = await prisma.Users.findMany({
          where: { id: { in: challengedSideUserIds } },
          select: { id: true, Wallet: true }
        });
        for (const u of wallets) {
          if (u.Wallet < amountPerMember) {
            return res.status(400).json({
              error: 'One or more team members have insufficient balance for their share of the wager.'
            });
          }
        }
        const existingTeamRequest = await prisma.Challenge_Requests.findFirst({
          where: {
            ChallengeId: challengeId,
            ChallengerId: parseInt(userId),
            Status: { in: ['request', 'pending_member_confirm'] }
          }
        });
        if (existingTeamRequest) {
          return res.status(409).json({ error: 'You already have a pending request for this challenge' });
        }

        const challengeRequest = await prisma.$transaction(async (tx) => {
          const reqRow = await tx.Challenge_Requests.create({
            data: {
              ChallengeId: challengeId,
              ChallengerId: parseInt(userId),
              Wager: Math.round(finalWager),
              Status: 'pending_member_confirm'
            }
          });
          for (const uid of challengedSideUserIds) {
            await tx.Challenge_Participant.create({
              data: {
                ChallengeId: challengeId,
                UserId: uid,
                Side: 'challenged',
                RequestId: reqRow.id
              }
            });
          }
          return reqRow;
        });

        const currentChallenge = await prisma.Challenges.findUnique({
          where: { id: challengeId },
          select: { ChallengeRequests: true }
        });
        await prisma.Challenges.update({
          where: { id: challengeId },
          data: {
            ChallengeRequests: [...(currentChallenge?.ChallengeRequests || []), challengeRequest.id]
          }
        });

        const challengeRequestWithRelations = await prisma.Challenge_Requests.findUnique({
          where: { id: challengeRequest.id },
          include: {
            Users: { select: { id: true, Username: true, Avatar: true, MMI: true, PushToken: true } },
            Challenges: {
              include: {
                Users_Challenges_ChallengerIdToUsers: {
                  select: { id: true, Username: true, Avatar: true, MMI: true, PushToken: true }
                }
              }
            }
          }
        });

        return res.status(200).send({
          message: 'Challenge requested; team members must confirm before wager is locked.',
          success: true,
          request: challengeRequestWithRelations,
          challenge: challengeRequestWithRelations.Challenges
        });
      }

      // Single-user accept: get challenged user and deduct now
      const challengedUser = await prisma.Users.findUnique({
        where: { id: parseInt(userId) },
        select: {
          id: true,
          Username: true,
          Avatar: true,
          MMI: true,
          PushToken: true,
          Wallet: true
        }
      });

      if (!challengedUser) {
        return res.status(404).json({ error: 'User not found' });
      }

      const existingRequest = await prisma.Challenge_Requests.findFirst({
        where: {
          ChallengeId: challengeId,
          ChallengerId: parseInt(userId),
          Status: { in: ['request', 'pending_member_confirm'] }
        }
      });

      if (existingRequest) {
        return res.status(409).json({ error: 'You already have a pending request for this challenge' });
      }

      let finalWager = parseFloat(challenge.Wager);
      if (wager !== undefined && wager !== null) {
        const wagerAmount = parseFloat(wager);
        if (isNaN(wagerAmount) || wagerAmount <= 0) {
          return res.status(400).json({ error: 'Invalid wager amount' });
        }
        if (challengedUser.Wallet < wagerAmount) {
          return res.status(400).json({
            error: 'Insufficient Balance. Please credit into your account to increase your wager limit'
          });
        }
        finalWager = wagerAmount;
      } else {
        if (challengedUser.Wallet < finalWager) {
          return res.status(400).json({
            error: 'Insufficient Balance. Please credit into your account to increase your wager limit'
          });
        }
      }

      await prisma.Users.update({
        where: { id: parseInt(userId) },
        data: { Wallet: { decrement: finalWager } }
      });

      const challengeRequest = await prisma.Challenge_Requests.create({
        data: {
          ChallengeId: challengeId,
          ChallengerId: parseInt(userId),
          Wager: Math.round(finalWager),
          Status: 'request'
        },
        include: {
          Users: {
            select: {
              id: true,
              Username: true,
              Avatar: true,
              MMI: true,
              PushToken: true
            }
          },
          Challenges: {
            include: {
              Users_Challenges_ChallengerIdToUsers: {
                select: {
                  id: true,
                  Username: true,
                  Avatar: true,
                  MMI: true,
                  PushToken: true
                }
              }
            }
          }
        }
      });

      // Update the ChallengeRequests array on the Challenges table to include the new request ID
      // Get current challenge to access existing ChallengeRequests array
      const currentChallenge = await prisma.Challenges.findUnique({
        where: { id: challengeId },
        select: { ChallengeRequests: true }
      });

      // Add the new request ID to the ChallengeRequests array
      const updatedRequestIds = [...(currentChallenge?.ChallengeRequests || []), challengeRequest.id];
      
      await prisma.Challenges.update({
        where: { id: challengeId },
        data: {
          ChallengeRequests: updatedRequestIds
        }
      });

      // Send push notification to challenger that challenge has been requested
      try {
        if (challengeRequest.Challenges.Users_Challenges_ChallengerIdToUsers.PushToken) {
          await pushNotificationService.sendChallengeAcceptedNotification(
            challengeRequest.Challenges.Users_Challenges_ChallengerIdToUsers.PushToken,
            challengeRequest.Users?.Username || 'Your opponent',
            {
              id: challengeRequest.Challenges.id,
              challengedId: challengeRequest.ChallengerId,
            }
          );
        }
      } catch (notificationError) {
        // Don't fail challenge acceptance if notification fails
        console.error('Error sending push notification for challenge acceptance:', notificationError);
      }

      res.status(200).send({
        message: 'Challenge requested successfully',
        success: true,
        request: challengeRequest,
        challenge: challengeRequest.Challenges // Return challenge from the request relation
      });
    } else if (challenge.Status === 'pending') {
      // Regular challenge: verify the user is the challenged player
      if (challenge.ChallengedId !== parseInt(userId)) {
        return res.status(403).json({ error: 'Only the challenged player can accept this challenge' });
      }

      // Get challenged user info for wallet validation if wager is being updated
      const challengedUser = await prisma.Users.findUnique({
        where: { id: parseInt(userId) },
        select: { Wallet: true }
      });

      // Validate wager if provided
      let finalWager = challenge.Wager;
      if (wager !== undefined && wager !== null) {
        const wagerAmount = parseFloat(wager);
        if (isNaN(wagerAmount) || wagerAmount <= 0) {
          return res.status(400).json({ error: 'Invalid wager amount' });
        }
        // Validate challenged user has sufficient wallet balance
        if (challengedUser && challengedUser.Wallet < wagerAmount) {
          return res.status(400).json({
            error: 'Insufficient Balance. Please credit into your account to increase your wager limit'
          });
        }
        finalWager = wagerAmount;
      } else {
        // Validate challenged user has sufficient wallet balance for default wager
        if (challengedUser && challengedUser.Wallet < challenge.Wager) {
          return res.status(400).json({
            error: 'Insufficient Balance. Please credit into your account to increase your wager limit'
          });
        }
      }

      // Note: Wallet deduction does NOT happen for pending challenges
      // Both users' wallets were already deducted when the challenge was created

      // Update challenge status to accepted, and wager if modified
      const updateData = { Status: 'accepted' };
      if (wager !== undefined && wager !== null && parseFloat(wager) !== challenge.Wager) {
        updateData.Wager = finalWager;
      }
      const updatedChallenge = await prisma.Challenges.update({
        where: { id: challengeId },
        data: updateData,
        include: {
          Users_Challenges_ChallengerIdToUsers: {
            select: {
              id: true,
              Username: true,
              Avatar: true,
              MMI: true,
              PushToken: true
            }
          },
          Users_Challenges_ChallengedIdToUsers: {
            select: {
              id: true,
              Username: true,
              Avatar: true,
              MMI: true,
              PushToken: true
            }
          }
        }
      });

      // Send push notification to challenger
      try {
        if (updatedChallenge.Users_Challenges_ChallengerIdToUsers.PushToken) {
          await pushNotificationService.sendChallengeAcceptedNotification(
            updatedChallenge.Users_Challenges_ChallengerIdToUsers.PushToken,
            updatedChallenge.Users_Challenges_ChallengedIdToUsers.Username || 'Your opponent',
            {
              id: updatedChallenge.id,
              challengedId: updatedChallenge.ChallengedId,
            }
          );
        }
      } catch (notificationError) {
        // Don't fail challenge acceptance if notification fails
        console.error('Error sending push notification for challenge acceptance:', notificationError);
      }

      res.status(200).send({
        message: 'Challenge accepted successfully',
        success: true,
        challenge: updatedChallenge
      });
    } else {
      return res.status(400).json({ error: 'Challenge is not open or pending' });
    }

  } catch (error) {
    console.error('Error accepting challenge:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Get all requests for a specific challenge
 */
export const getChallengeRequests = async (req, res) => {
  try {
    const id = parseChallengeIdParam(req, res);
    if (id == null) return;
    const { status } = req.query;

    const challenge = await prisma.Challenges.findUnique({
      where: { id }
    });

    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    let whereClause = {
      ChallengeId: id
    };

    // Filter by status if provided
    if (status && ['request', 'accepted', 'declined'].includes(status)) {
      whereClause.Status = status;
    }

    const requests = await prisma.Challenge_Requests.findMany({
      where: whereClause,
      include: {
        Users: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    res.status(200).send({
      message: 'Challenge requests fetched successfully',
      success: true,
      requests
    });

  } catch (error) {
    console.error('Error fetching challenge requests:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Decline a challenge or request
 */
export const declineChallenge = async (req, res) => {
  try {
    const challengeIdNum = parseChallengeIdParam(req, res);
    if (challengeIdNum == null) return;
    const { userId, requestId } = req.body;

    const challenge = await prisma.Challenges.findUnique({
      where: { id: challengeIdNum }
    });

    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // If requestId is provided, decline a specific request
    if (requestId) {
      const challengeRequest = await prisma.Challenge_Requests.findFirst({
        where: {
          id: parseInt(requestId),
          ChallengeId: challengeIdNum,
          Status: 'request'
        },
        include: {
          Users: {
            select: {
              id: true,
              Username: true,
              PushToken: true
            }
          },
          Challenges: {
            include: {
              Users_Challenges_ChallengerIdToUsers: {
                select: {
                  id: true,
                  Username: true,
                  PushToken: true
                }
              }
            }
          }
        }
      });

      if (!challengeRequest) {
        return res.status(404).json({ error: 'Request not found or already processed' });
      }

      // Check if user is the original challenger (declining someone's request) or the person who created the request (declining own request)
      // challengeRequest.Challenges.ChallengerId = original challenger (Player A who posted in marketplace)
      // challengeRequest.ChallengerId = person who created the request (Player B)
      const isOriginalChallenger = challengeRequest.Challenges.ChallengerId === parseInt(userId);
      const isRequestCreator = challengeRequest.ChallengerId === parseInt(userId);

      if (!isOriginalChallenger && !isRequestCreator) {
        return res.status(403).json({ error: 'You do not have permission to decline this request' });
      }

      // Refund Player B's wager when request is declined
      // Player B's wallet was deducted when they created the request, so they need a refund
      // This applies whether Player A declines the request OR Player B declines their own request
      const requestWager = challengeRequest.Wager;
      await prisma.Users.update({
        where: { id: challengeRequest.ChallengerId }, // Player B who created the request
        data: { Wallet: { increment: requestWager } }
      });

      // Update request status to declined
      await prisma.Challenge_Requests.update({
        where: { id: parseInt(requestId) },
        data: { Status: 'declined' }
      });

      // Remove the request ID from the ChallengeRequests array
      const currentChallenge = await prisma.Challenges.findUnique({
        where: { id: challengeIdNum },
        select: { ChallengeRequests: true }
      });

      if (currentChallenge?.ChallengeRequests) {
        const updatedRequestIds = currentChallenge.ChallengeRequests.filter(rid => rid !== parseInt(requestId));
        await prisma.Challenges.update({
          where: { id: challengeIdNum },
          data: {
            ChallengeRequests: updatedRequestIds
          }
        });
      }

      // Send notification
      try {
        if (isOriginalChallenger && challengeRequest.Users?.PushToken) {
          // Original challenger (Player A) declined the request - notify request creator (Player B)
          await pushNotificationService.sendChallengeDeclinedNotification(
            challengeRequest.Users.PushToken,
            challengeRequest.Challenges.Users_Challenges_ChallengerIdToUsers.Username || 'Your opponent',
            {
              id: challengeRequest.Challenges.id,
              challengerId: challengeRequest.Challenges.ChallengerId,
            }
          );
        } else if (isRequestCreator && challengeRequest.Challenges.Users_Challenges_ChallengerIdToUsers.PushToken) {
          // Request creator (Player B) declined their own request - notify original challenger (Player A)
          await pushNotificationService.sendChallengeDeclinedNotification(
            challengeRequest.Challenges.Users_Challenges_ChallengerIdToUsers.PushToken,
            challengeRequest.Users?.Username || 'Your opponent',
            {
              id: challengeRequest.Challenges.id,
              challengedId: challengeRequest.ChallengerId,
            }
          );
        }
      } catch (notificationError) {
        console.error('Error sending push notification for request decline:', notificationError);
      }

      return res.status(200).send({
        message: 'Request declined successfully',
        success: true
      });
    }

    // Regular challenge decline (non-open challenges)
    // Verify the user is the challenged player
    if (challenge.ChallengedId !== parseInt(userId)) {
      return res.status(403).json({ error: 'Only the challenged player can decline this challenge' });
    }

    if (challenge.Status !== 'pending') {
      return res.status(400).json({ error: 'Challenge is not pending' });
    }

    // Get challenger info for notification
    const challenger = await prisma.Users.findUnique({
      where: { id: challenge.ChallengerId },
      select: { PushToken: true, Username: true }
    });

    // Update challenge status to declined
    const updatedChallenge = await prisma.Challenges.update({
      where: { id: challengeIdNum },
      data: { Status: 'declined' },
      include: {
        Users_Challenges_ChallengerIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        },
        Users_Challenges_ChallengedIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        }
      }
    });

    // Send push notification to challenger
    try {
      if (challenger && challenger.PushToken) {
        await pushNotificationService.sendChallengeDeclinedNotification(
          challenger.PushToken,
          updatedChallenge.Users_Challenges_ChallengedIdToUsers.Username || 'Your opponent',
          {
            id: updatedChallenge.id,
            challengedId: updatedChallenge.ChallengedId,
          }
        );
      }
    } catch (notificationError) {
      // Don't fail challenge decline if notification fails
      console.error('Error sending push notification for challenge decline:', notificationError);
    }

    res.status(200).send({
      message: 'Challenge declined successfully',
      success: true,
      challenge: updatedChallenge
    });

  } catch (error) {
    console.error('Error declining challenge:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Update challenge with Discord thread information
 */
export const updateChallengeWithDiscordThread = async (challengeId, threadId, threadUrl) => {
  try {
    const updatedChallenge = await prisma.Challenges.update({
      where: { id: challengeId },
      data: {
        DiscordThreadId: threadId,
        DiscordThreadUrl: threadUrl || null
      }
    });

    return updatedChallenge;
  } catch (error) {
    console.error('Error updating challenge with Discord thread:', error);
    throw error;
  }
};

/**
 * Get challenge by ID
 */
export const getChallengeById = async (req, res) => {
  try {
    const id = parseChallengeIdParam(req, res);
    if (id == null) return;

    const challenge = await prisma.Challenges.findUnique({
      where: { id },
      include: {
        Users_Challenges_ChallengerIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        },
        Users_Challenges_ChallengedIdToUsers: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            MMI: true
          }
        },
        Challenge_Requests: {
          include: {
            Users: {
              select: {
                id: true,
                Username: true,
                Avatar: true,
                MMI: true
              }
            }
          },
          orderBy: {
            createdAt: 'desc'
          }
        },
        Challenge_Participant: {
          include: {
            Users: { select: { id: true, Username: true, Avatar: true } }
          }
        }
      }
    });

    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    res.status(200).send({
      message: 'Challenge fetched successfully',
      success: true,
      challenge
    });

  } catch (error) {
    console.error('Error fetching challenge:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Confirm participation in a team challenge (or team request). No wallet deduction until all confirm.
 */
export const confirmParticipation = async (req, res) => {
  try {
    const id = parseChallengeIdParam(req, res);
    if (id == null) return;
    const { requestId } = req.body;
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const challenge = await prisma.Challenges.findUnique({
      where: { id },
      select: { id: true, Status: true, Wager: true, ChallengerId: true }
    });
    if (!challenge) return res.status(404).json({ error: 'Challenge not found' });

    const requestIdNum = requestId != null ? parseInt(requestId, 10) : null;
    const whereParticipant = {
      ChallengeId: id,
      UserId: parseInt(userId),
      ...(requestIdNum != null && !isNaN(requestIdNum) ? { RequestId: requestIdNum } : { RequestId: null })
    };
    const participant = await prisma.Challenge_Participant.findFirst({
      where: whereParticipant
    });
    if (!participant) return res.status(404).json({ error: 'Participation not found or already confirmed' });
    if (participant.ConfirmedAt) return res.status(400).json({ error: 'Already confirmed' });

    await prisma.Challenge_Participant.update({
      where: { id: participant.id },
      data: { ConfirmedAt: new Date() }
    });

    const allForScope = await prisma.Challenge_Participant.findMany({
      where: {
        ChallengeId: id,
        RequestId: requestIdNum
      }
    });
    const allConfirmed = allForScope.length > 0 && allForScope.every((p) => p.ConfirmedAt != null);

    if (allConfirmed) {
      const userIds = allForScope.map((p) => p.UserId);
      if (requestIdNum == null) {
        const wagerAmount = parseFloat(challenge.Wager);
        const wagerSplits = getChallengerWagerSplit(wagerAmount, userIds);
        await prisma.$transaction(async (tx) => {
          for (const { userId: uid, amount } of wagerSplits) {
            await tx.Users.update({
              where: { id: uid },
              data: { Wallet: { decrement: amount } }
            });
          }
          await tx.Challenges.update({
            where: { id },
            data: { Status: 'open' }
          });
        });
      } else {
        const reqRow = await prisma.Challenge_Requests.findUnique({
          where: { id: requestIdNum },
          select: { Wager: true }
        });
        if (reqRow) {
          const wagerAmount = Number(reqRow.Wager) || 0;
          const wagerSplits = getChallengerWagerSplit(wagerAmount, userIds);
          await prisma.$transaction(async (tx) => {
            for (const { userId: uid, amount } of wagerSplits) {
              await tx.Users.update({
                where: { id: uid },
                data: { Wallet: { decrement: amount } }
              });
            }
            await tx.Challenge_Requests.update({
              where: { id: requestIdNum },
              data: { Status: 'request' }
            });
          });
        }
      }
    }

    const updated = await prisma.Challenges.findUnique({
      where: { id },
      include: {
        Challenge_Participant: true,
        Users_Challenges_ChallengerIdToUsers: { select: { id: true, Username: true, Avatar: true, MMI: true } },
        Users_Challenges_ChallengedIdToUsers: { select: { id: true, Username: true, Avatar: true, MMI: true } }
      }
    });
    return res.status(200).json({
      message: 'Participation confirmed',
      success: true,
      challenge: updated,
      allConfirmed
    });
  } catch (error) {
    console.error('Error confirming participation:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Get challenges/requests where the current user has pending confirmation (no ConfirmedAt yet).
 */
export const getPendingConfirmations = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const participants = await prisma.Challenge_Participant.findMany({
      where: {
        UserId: parseInt(userId),
        ConfirmedAt: null
      },
      include: {
        Challenges: {
          include: {
            Users_Challenges_ChallengerIdToUsers: { select: { id: true, Username: true, Avatar: true, MMI: true } },
            Teams: { select: { id: true, Name: true } }
          }
        },
        Challenge_Requests: true
      },
      orderBy: { id: 'asc' }
    });

    const items = participants.map((p) => ({
      challengeId: p.ChallengeId,
      requestId: p.RequestId,
      side: p.Side,
      challenge: p.Challenges,
      request: p.Challenge_Requests || undefined
    }));

    return res.status(200).json({
      message: 'Pending confirmations fetched',
      success: true,
      pendingConfirmations: items
    });
  } catch (error) {
    console.error('Error fetching pending confirmations:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Cancel a challenge (only challenger can cancel)
 */
export const cancelChallenge = async (req, res) => {
  try {
    const id = parseChallengeIdParam(req, res);
    if (id == null) return;
    const userId = req.user?.id || req.body?.userId; // Get from token or fallback to body

    const challenge = await prisma.Challenges.findUnique({
      where: { id },
      include: {
        Challenge_Requests: {
          where: {
            Status: { in: ['request', 'pending'] } // Only refund active requests
          }
        }
      }
    });

    if (!challenge) {
      return res.status(404).json({ error: 'Challenge not found' });
    }

    // Verify the user is the challenger
    if (challenge.ChallengerId !== parseInt(userId)) {
      return res.status(403).json({ error: 'Only the challenger can cancel this challenge' });
    }

    if (challenge.Status !== 'pending' && challenge.Status !== 'open' && challenge.Status !== 'pending_member_confirm') {
      return res.status(400).json({ error: 'Challenge cannot be cancelled in its current state' });
    }

    // Refund challenger only if we had deducted (not pending_member_confirm)
    if (challenge.Status !== 'pending_member_confirm') {
      await prisma.Users.update({
        where: { id: challenge.ChallengerId },
        data: { Wallet: { increment: challenge.Wager } }
      });
    }

    if (challenge.Status === 'open' && challenge.Challenge_Requests && challenge.Challenge_Requests.length > 0) {
      for (const request of challenge.Challenge_Requests) {
        if (request.Status === 'request' || request.Status === 'pending') {
          await prisma.Users.update({
            where: { id: request.ChallengerId },
            data: { Wallet: { increment: request.Wager } }
          });
          await prisma.Challenge_Requests.update({
            where: { id: request.id },
            data: { Status: 'declined' }
          });
        }
      }
    }

    // Delete all associated requests
    await prisma.Challenge_Requests.deleteMany({
      where: { ChallengeId: id }
    });

    // Delete the challenge
    await prisma.Challenges.delete({
      where: { id }
    });

    res.status(200).send({
      message: 'Challenge cancelled successfully. Wager refunded and all requests cancelled.',
      success: true
    });

  } catch (error) {
    console.error('Error cancelling challenge:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
