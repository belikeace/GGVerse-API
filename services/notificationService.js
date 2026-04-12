import prisma from '../prisma/prisma.js';
import * as rivalRequestService from './rivalRequestService.js';

/**
 * Get paginated notifications for a user
 * @param {number} userId - ID of the user
 * @param {number} page - Page number (default: 1)
 * @param {number} limit - Items per page (default: 20)
 * @returns {Promise<object>} Result with success, data, and pagination
 */
export const getUserNotifications = async (userId, page = 1, limit = 20) => {
  try {
    // Validate pagination parameters
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);

    if (pageNum < 1 || limitNum < 1 || limitNum > 100) {
      return {
        success: false,
        error: 'Invalid pagination parameters',
        data: null
      };
    }

    // Get user's lastViewedAlertsAt timestamp
    const user = await prisma.Users.findUnique({
      where: { id: parseInt(userId) },
      select: { id: true, lastViewedAlertsAt: true }
    });

    if (!user) {
      return {
        success: false,
        error: 'User not found',
        data: null
      };
    }

    const notifications = [];

    // 1. Fetch pending rival requests
    const rivalResult = await rivalRequestService.getReceivedRivalRequests(userId, 'pending');
    if (rivalResult.success && rivalResult.requests?.length > 0) {
      rivalResult.requests.forEach(r => {
        const isNew = user.lastViewedAlertsAt ? new Date(r.createdAt) > new Date(user.lastViewedAlertsAt) : true;
        notifications.push({
          id: `rival_request_${r.id}`,
          type: 'rival_request',
          title: 'RIVAL REQUEST',
          body: `${r.sender.username} wants to be your rival.`,
          read: !isNew,
          createdAt: r.createdAt,
          data: {
            requestId: r.id,
            senderId: r.senderId,
            opponentName: r.sender.username,
          },
        });
      });
    }

    // 2. Fetch pending team invites
    const pendingInvites = await prisma.TeamMember.findMany({
      where: { UserId: userId, Status: 'pending' },
      include: { Teams: { select: { id: true, Name: true } } },
      orderBy: { createdAt: 'desc' },
    });

    pendingInvites.forEach(invite => {
      const isNew = user.lastViewedAlertsAt ? new Date(invite.createdAt) > new Date(user.lastViewedAlertsAt) : true;
      notifications.push({
        id: `team_invite_${invite.id}`,
        type: 'team_invite',
        title: 'TEAM INVITE',
        body: `You have been invited to join ${invite.Teams?.Name ?? 'a team'}.`,
        read: !isNew,
        createdAt: invite.createdAt,
        data: {
          teamId: invite.Teams?.id,
          inviteId: invite.id
        },
      });
    });

    // Sort newest first
    notifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Apply pagination
    const totalCount = notifications.length;
    const startIndex = (pageNum - 1) * limitNum;
    const endIndex = startIndex + limitNum;
    const paginatedNotifications = notifications.slice(startIndex, endIndex);

    // Calculate pagination metadata
    const totalPages = Math.ceil(totalCount / limitNum);
    const hasNextPage = pageNum < totalPages;
    const hasPrevPage = pageNum > 1;

    return {
      success: true,
      data: paginatedNotifications,
      pagination: {
        currentPage: pageNum,
        totalPages,
        totalCount,
        hasNextPage,
        hasPrevPage,
        limit: limitNum
      }
    };
  } catch (error) {
    console.error('Error fetching notifications:', error);

    // Handle database connection errors
    if (error.code === 'P1001') {
      return {
        success: false,
        error: 'Database temporarily unavailable',
        data: null
      };
    }

    return {
      success: false,
      error: error.message,
      data: null
    };
  }
};

/**
 * Mark all notifications as viewed by updating lastViewedAlertsAt
 * @param {number} userId - ID of the user
 * @returns {Promise<object>} Result with success status
 */
export const markAllNotificationsAsViewed = async (userId) => {
  try {
    const user = await prisma.Users.findUnique({
      where: { id: parseInt(userId) },
      select: { id: true }
    });

    if (!user) {
      return {
        success: false,
        error: 'User not found'
      };
    }

    // Update lastViewedAlertsAt to current timestamp
    await prisma.Users.update({
      where: { id: parseInt(userId) },
      data: { lastViewedAlertsAt: new Date() }
    });

    return {
      success: true,
      message: 'All notifications marked as viewed'
    };
  } catch (error) {
    console.error('Error marking notifications as viewed:', error);

    // Handle database connection errors
    if (error.code === 'P1001') {
      return {
        success: false,
        error: 'Database temporarily unavailable'
      };
    }

    return {
      success: false,
      error: error.message
    };
  }
};
