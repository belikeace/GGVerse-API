import prisma from '../prisma/prisma.js';

/**
 * Returns true if the user is a team lead for at least one team with the given game and console.
 * Used when creating open challenges and when accepting (creating a request on) open challenges.
 */
export const isTeamLeadForGameConsole = async (userId, game, consoleId) => {
  if (!userId || !game) return false;
  const team = await prisma.Teams.findFirst({
    where: {
      LeadUserId: parseInt(userId),
      Game: game,
      ...(consoleId != null && consoleId !== undefined && consoleId !== '' ? { Console: parseInt(consoleId) } : {})
    }
  });
  return !!team;
};

/**
 * Resolve game name to Lookup_Game id. Returns null if not found.
 */
async function resolveGameToId(gameName) {
  if (!gameName) return null;
  const g = await prisma.Lookup_Game.findFirst({
    where: { Game: { equals: gameName, mode: 'insensitive' } },
    select: { id: true }
  });
  return g?.id ?? null;
}

/**
 * Create a new team. Lead must have the game (in Users.Games) and matching console.
 */
export const createTeam = async (req, res) => {
  try {
    const leadUserId = req.user?.id || req.body?.leadUserId;
    const { game, console: consoleId, name } = req.body;

    if (!leadUserId || !game) {
      return res.status(400).json({ error: 'Missing required fields: leadUserId (or auth), game' });
    }

    const lead = await prisma.Users.findUnique({
      where: { id: parseInt(leadUserId) },
      select: { id: true, Games: true, Console: true }
    });
    if (!lead) {
      return res.status(404).json({ error: 'User not found' });
    }

    const gameId = await resolveGameToId(game);
    if (gameId == null) {
      return res.status(400).json({ error: 'Game not found. Use a valid game name from the games list.' });
    }
    if (!lead.Games || !lead.Games.includes(gameId)) {
      return res.status(400).json({ error: 'You must have this game in your profile to create a team for it.' });
    }
    const con = consoleId != null && consoleId !== undefined && consoleId !== '' ? parseInt(consoleId) : lead.Console;
    if (con != null && lead.Console != null && lead.Console !== con) {
      return res.status(400).json({ error: 'Console does not match your profile console for this team.' });
    }

    const team = await prisma.Teams.create({
      data: {
        LeadUserId: parseInt(leadUserId),
        Game: game,
        Console: con ?? undefined,
        Name: name || null
      },
      include: {
        Users: {
          select: { id: true, Username: true, Avatar: true }
        },
        TeamMember: true
      }
    });

    res.status(201).json({ message: 'Team created successfully', success: true, team });
  } catch (error) {
    console.error('Error creating team:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Invite a user to the team. Inviter must be team lead; invitee must have same game and console.
 */
export const inviteMember = async (req, res) => {
  try {
    const { teamId } = req.params;
    const inviterUserId = req.user?.id || req.body?.inviterUserId;
    const { inviteeUserId } = req.body;

    if (!inviterUserId || !inviteeUserId) {
      return res.status(400).json({ error: 'Missing required fields: inviteeUserId (and auth or inviterUserId)' });
    }

    const team = await prisma.Teams.findUnique({
      where: { id: parseInt(teamId) },
      include: { TeamMember: true }
    });
    if (!team) return res.status(404).json({ error: 'Team not found' });
    if (team.LeadUserId !== parseInt(inviterUserId)) {
      return res.status(403).json({ error: 'Only the team lead can invite members.' });
    }

    const invitee = await prisma.Users.findUnique({
      where: { id: parseInt(inviteeUserId) },
      select: { id: true, Games: true, Console: true }
    });
    if (!invitee) return res.status(404).json({ error: 'Invitee not found' });
    if (invitee.id === team.LeadUserId) {
      return res.status(400).json({ error: 'Cannot invite the team lead.' });
    }

    const gameId = await resolveGameToId(team.Game);
    if (gameId == null || !invitee.Games?.includes(gameId)) {
      return res.status(400).json({ error: 'Invitee must have the same game in their profile.' });
    }
    if (team.Console != null && invitee.Console !== team.Console) {
      return res.status(400).json({ error: 'Invitee must have the same console in their profile.' });
    }

    const existing = await prisma.TeamMember.findFirst({
      where: { TeamId: parseInt(teamId), UserId: parseInt(inviteeUserId) }
    });
    if (existing) {
      if (existing.Status === 'pending') return res.status(409).json({ error: 'Invite already pending.' });
      if (existing.Status === 'accepted') return res.status(409).json({ error: 'User is already a member.' });
    }

    const member = await prisma.TeamMember.create({
      data: {
        TeamId: parseInt(teamId),
        UserId: parseInt(inviteeUserId),
        Status: 'pending',
        InvitedAt: new Date()
      },
      include: {
        Users: { select: { id: true, Username: true, Avatar: true } }
      }
    });

    res.status(201).json({ message: 'Invite sent successfully', success: true, teamMember: member });
  } catch (error) {
    if (error.code === 'P2002') {
      return res.status(409).json({ error: 'Invite already exists for this user.' });
    }
    console.error('Error inviting member:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Accept a team invite. Only the invited user can accept; status must be pending.
 */
export const acceptInvite = async (req, res) => {
  try {
    const { teamMemberId } = req.params;
    const userId = req.user?.id || req.body?.userId;

    if (!userId) return res.status(400).json({ error: 'Missing userId (or auth).' });

    const member = await prisma.TeamMember.findUnique({
      where: { id: parseInt(teamMemberId) },
      include: { Teams: true }
    });
    if (!member) return res.status(404).json({ error: 'Invite not found' });
    if (member.UserId !== parseInt(userId)) {
      return res.status(403).json({ error: 'Only the invited user can accept this invite.' });
    }
    if (member.Status !== 'pending') {
      return res.status(400).json({ error: 'Invite is not pending (already accepted or declined).' });
    }

    await prisma.TeamMember.update({
      where: { id: parseInt(teamMemberId) },
      data: { Status: 'accepted', AcceptedAt: new Date() }
    });

    const updated = await prisma.TeamMember.findUnique({
      where: { id: parseInt(teamMemberId) },
      include: {
        Teams: { include: { Users: { select: { id: true, Username: true } } } },
        Users: { select: { id: true, Username: true } }
      }
    });

    res.status(200).json({ message: 'Invite accepted successfully', success: true, teamMember: updated });
  } catch (error) {
    console.error('Error accepting invite:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Decline a team invite.
 */
export const declineInvite = async (req, res) => {
  try {
    const { teamMemberId } = req.params;
    const userId = req.user?.id || req.body?.userId;

    if (!userId) return res.status(400).json({ error: 'Missing userId (or auth).' });

    const member = await prisma.TeamMember.findUnique({
      where: { id: parseInt(teamMemberId) }
    });
    if (!member) return res.status(404).json({ error: 'Invite not found' });
    if (member.UserId !== parseInt(userId)) {
      return res.status(403).json({ error: 'Only the invited user can decline this invite.' });
    }
    if (member.Status !== 'pending') {
      return res.status(400).json({ error: 'Invite is not pending.' });
    }

    await prisma.TeamMember.update({
      where: { id: parseInt(teamMemberId) },
      data: { Status: 'declined' }
    });

    res.status(200).json({ message: 'Invite declined successfully', success: true });
  } catch (error) {
    console.error('Error declining invite:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * List pending team invites for the current user (as invitee).
 */
export const listPendingInvites = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(400).json({ error: 'Missing auth.' });

    const pending = await prisma.TeamMember.findMany({
      where: { UserId: parseInt(userId), Status: 'pending' },
      include: {
        Teams: {
          include: {
            Users: { select: { id: true, Username: true, Avatar: true } }
          }
        },
        Users: { select: { id: true, Username: true, Avatar: true } }
      }
    });

    const pendingInvites = pending.map((m) => ({
      teamMember: m,
      team: m.Teams,
      lead: m.Teams?.Users
    }));

    res.status(200).json({ success: true, pendingInvites });
  } catch (error) {
    console.error('Error listing pending invites:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * List teams for a user: teams they lead or have accepted membership in.
 */
export const listTeamsForUser = async (req, res) => {
  try {
    const { userId } = req.params;

    const teamsLed = await prisma.Teams.findMany({
      where: { LeadUserId: parseInt(userId) },
      include: {
        Users: { select: { id: true, Username: true, Avatar: true } },
        TeamMember: { where: { Status: 'accepted' }, include: { Users: { select: { id: true, Username: true } } } }
      }
    });

    const memberships = await prisma.TeamMember.findMany({
      where: { UserId: parseInt(userId), Status: 'accepted' },
      include: {
        Teams: {
          include: {
            Users: { select: { id: true, Username: true, Avatar: true } },
            TeamMember: { where: { Status: 'accepted' }, include: { Users: { select: { id: true, Username: true } } } }
          }
        }
      }
    });

    const teamsAsMember = memberships.map((m) => m.Teams).filter(Boolean);

    res.status(200).json({
      message: 'Teams fetched successfully',
      success: true,
      teamsLed,
      teamsAsMember
    });
  } catch (error) {
    console.error('Error listing teams:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Get a single team by id. Optionally restrict to lead or accepted member.
 */
export const getTeam = async (req, res) => {
  try {
    const { teamId } = req.params;
    const userId = req.query?.userId ?? req.user?.id;

    const team = await prisma.Teams.findUnique({
      where: { id: parseInt(teamId) },
      include: {
        Users: { select: { id: true, Username: true, Avatar: true } },
        TeamMember: { include: { Users: { select: { id: true, Username: true, Avatar: true } } } }
      }
    });

    if (!team) return res.status(404).json({ error: 'Team not found' });

    if (userId != null) {
      const isLead = team.LeadUserId === parseInt(userId);
      const isMember = team.TeamMember.some((m) => m.UserId === parseInt(userId) && m.Status === 'accepted');
      if (!isLead && !isMember) {
        return res.status(403).json({ error: 'You do not have access to this team.' });
      }
    }

    res.status(200).json({ message: 'Team fetched successfully', success: true, team });
  } catch (error) {
    console.error('Error fetching team:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Remove a member from the team. Only the team lead can remove members.
 */
export const removeMember = async (req, res) => {
  try {
    const { teamId, userId } = req.params;
    const leadUserId = req.user?.id;

    if (!leadUserId) return res.status(400).json({ error: 'Missing auth.' });

    const team = await prisma.Teams.findUnique({
      where: { id: parseInt(teamId) },
      include: { TeamMember: true }
    });
    if (!team) return res.status(404).json({ error: 'Team not found' });
    if (team.LeadUserId !== parseInt(leadUserId)) {
      return res.status(403).json({ error: 'Only the team lead can remove members.' });
    }
    if (parseInt(userId) === team.LeadUserId) {
      return res.status(400).json({ error: 'Cannot remove the team lead.' });
    }

    const membership = await prisma.TeamMember.findFirst({
      where: { TeamId: parseInt(teamId), UserId: parseInt(userId) }
    });
    if (!membership) return res.status(404).json({ error: 'Member not found.' });
    if (membership.Status !== 'accepted') {
      return res.status(400).json({ error: 'Can only remove accepted members.' });
    }

    await prisma.TeamMember.delete({ where: { id: membership.id } });
    res.status(200).json({ message: 'Member removed successfully', success: true });
  } catch (error) {
    console.error('Error removing member:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Leave a team. Members can leave; lead cannot leave without disbanding (we disband the team).
 */
export const leaveTeam = async (req, res) => {
  try {
    const { teamId } = req.params;
    const userId = req.user?.id || req.body?.userId;

    if (!userId) return res.status(400).json({ error: 'Missing userId (or auth).' });

    const team = await prisma.Teams.findUnique({
      where: { id: parseInt(teamId) },
      include: { TeamMember: true }
    });
    if (!team) return res.status(404).json({ error: 'Team not found' });

    if (team.LeadUserId === parseInt(userId)) {
      await prisma.Teams.delete({ where: { id: parseInt(teamId) } });
      return res.status(200).json({ message: 'Team disbanded successfully (lead left).', success: true });
    }

    const membership = await prisma.TeamMember.findFirst({
      where: { TeamId: parseInt(teamId), UserId: parseInt(userId) }
    });
    if (!membership) return res.status(404).json({ error: 'You are not a member of this team.' });
    if (membership.Status !== 'accepted') {
      return res.status(400).json({ error: 'You have only a pending invite; decline it instead of leaving.' });
    }

    await prisma.TeamMember.delete({ where: { id: membership.id } });
    res.status(200).json({ message: 'Left team successfully', success: true });
  } catch (error) {
    console.error('Error leaving team:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};
