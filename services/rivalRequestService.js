import prisma from '../prisma/prisma.js';
import * as pushNotificationService from './pushNotificationService.js';

const hasRivalRequestsModel = () => Boolean(prisma.RivalRequests);

/**
 * Send a rival request from sender to receiver
 * @param {number} senderId - ID of the user sending the request
 * @param {number} receiverId - ID of the user receiving the request
 * @returns {Promise<object>} Result with success status and request data
 */
export const sendRivalRequest = async (senderId, receiverId) => {
  try {
    // Validate sender and receiver are not the same
    if (senderId === receiverId) {
      return { success: false, error: 'Cannot send rival request to yourself' };
    }

    // Check if receiver exists
    const receiver = await prisma.Users.findUnique({
      where: { id: receiverId },
      select: { id: true, Username: true, PushToken: true }
    });

    if (!receiver) {
      return { success: false, error: 'User not found' };
    }

    // Check if already rivals (accepted request exists in either direction)
    const existingAcceptedRequest = await prisma.RivalRequests.findFirst({
      where: {
        OR: [
          { SenderId: senderId, ReceiverId: receiverId, Status: 'accepted' },
          { SenderId: receiverId, ReceiverId: senderId, Status: 'accepted' }
        ]
      }
    });

    if (existingAcceptedRequest) {
      return { success: false, error: 'Already rivals with this user' };
    }

    // Check if pending request already exists (in either direction)
    const existingPendingRequest = await prisma.RivalRequests.findFirst({
      where: {
        OR: [
          { SenderId: senderId, ReceiverId: receiverId, Status: 'pending' },
          { SenderId: receiverId, ReceiverId: senderId, Status: 'pending' }
        ]
      }
    });

    if (existingPendingRequest) {
      // If the receiver already sent a request to the sender, auto-accept both
      if (existingPendingRequest.SenderId === receiverId) {
        await prisma.RivalRequests.update({
          where: { id: existingPendingRequest.id },
          data: { Status: 'accepted' }
        });

        // Create reverse accepted request
        const reverseRequest = await prisma.RivalRequests.create({
          data: {
            SenderId: senderId,
            ReceiverId: receiverId,
            Status: 'accepted'
          }
        });

        // Get sender info for notification
        const sender = await prisma.Users.findUnique({
          where: { id: senderId },
          select: { Username: true }
        });

        // Send notifications to both users
        if (receiver.PushToken) {
          await pushNotificationService.sendRivalRequestAcceptedNotification(
            receiver.PushToken,
            sender.Username
          );
        }

        const senderData = await prisma.Users.findUnique({
          where: { id: senderId },
          select: { PushToken: true }
        });

        if (senderData?.PushToken) {
          await pushNotificationService.sendRivalRequestAcceptedNotification(
            senderData.PushToken,
            receiver.Username
          );
        }

        return {
          success: true,
          message: 'Rival request accepted automatically (both users sent requests)',
          request: reverseRequest
        };
      }

      return { success: false, error: 'Rival request already sent to this user' };
    }

    // Create new rival request
    const rivalRequest = await prisma.RivalRequests.create({
      data: {
        SenderId: senderId,
        ReceiverId: receiverId,
        Status: 'pending'
      },
      include: {
        Receiver: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            Rank: true
          }
        }
      }
    });

    // Get sender info for notification
    const sender = await prisma.Users.findUnique({
      where: { id: senderId },
      select: { Username: true }
    });

    // Send push notification to receiver
    if (receiver.PushToken) {
      await pushNotificationService.sendRivalRequestNotification(
        receiver.PushToken,
        sender.Username
      );
    }

    return {
      success: true,
      message: 'Rival request sent successfully',
      request: rivalRequest
    };
  } catch (error) {
    console.error('Error sending rival request:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Accept a rival request
 * @param {number} requestId - ID of the rival request
 * @param {number} userId - ID of the user accepting (must be receiver)
 * @returns {Promise<object>} Result with success status
 */
export const acceptRivalRequest = async (requestId, userId) => {
  try {
    // Find the request and verify user is the receiver
    const request = await prisma.RivalRequests.findUnique({
      where: { id: requestId },
      include: {
        Sender: {
          select: {
            id: true,
            Username: true,
            PushToken: true
          }
        },
        Receiver: {
          select: {
            id: true,
            Username: true
          }
        }
      }
    });

    if (!request) {
      return { success: false, error: 'Rival request not found' };
    }

    if (request.ReceiverId !== userId) {
      return { success: false, error: 'Unauthorized: You can only accept requests sent to you' };
    }

    if (request.Status !== 'pending') {
      return { success: false, error: 'Request is not pending' };
    }

    // Update request to accepted
    await prisma.RivalRequests.update({
      where: { id: requestId },
      data: { Status: 'accepted' }
    });

    // Create reverse accepted request (bidirectional)
    await prisma.RivalRequests.create({
      data: {
        SenderId: userId,
        ReceiverId: request.SenderId,
        Status: 'accepted'
      }
    });

    // Send push notification to sender
    if (request.Sender.PushToken) {
      await pushNotificationService.sendRivalRequestAcceptedNotification(
        request.Sender.PushToken,
        request.Receiver.Username
      );
    }

    return {
      success: true,
      message: `You are now rivals with ${request.Sender.Username}!`
    };
  } catch (error) {
    console.error('Error accepting rival request:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Decline a rival request
 * @param {number} requestId - ID of the rival request
 * @param {number} userId - ID of the user declining (must be receiver)
 * @returns {Promise<object>} Result with success status
 */
export const declineRivalRequest = async (requestId, userId) => {
  try {
    // Find the request and verify user is the receiver
    const request = await prisma.RivalRequests.findUnique({
      where: { id: requestId }
    });

    if (!request) {
      return { success: false, error: 'Rival request not found' };
    }

    if (request.ReceiverId !== userId) {
      return { success: false, error: 'Unauthorized: You can only decline requests sent to you' };
    }

    if (request.Status !== 'pending') {
      return { success: false, error: 'Request is not pending' };
    }

    // Update request to declined
    await prisma.RivalRequests.update({
      where: { id: requestId },
      data: { Status: 'declined' }
    });

    return {
      success: true,
      message: 'Rival request declined'
    };
  } catch (error) {
    console.error('Error declining rival request:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Cancel a sent rival request
 * @param {number} requestId - ID of the rival request
 * @param {number} userId - ID of the user canceling (must be sender)
 * @returns {Promise<object>} Result with success status
 */
export const cancelRivalRequest = async (requestId, userId) => {
  try {
    // Find the request and verify user is the sender
    const request = await prisma.RivalRequests.findUnique({
      where: { id: requestId }
    });

    if (!request) {
      return { success: false, error: 'Rival request not found' };
    }

    if (request.SenderId !== userId) {
      return { success: false, error: 'Unauthorized: You can only cancel requests you sent' };
    }

    if (request.Status !== 'pending') {
      return { success: false, error: 'Can only cancel pending requests' };
    }

    // Update request to cancelled
    await prisma.RivalRequests.update({
      where: { id: requestId },
      data: { Status: 'cancelled' }
    });

    return {
      success: true,
      message: 'Rival request cancelled'
    };
  } catch (error) {
    console.error('Error canceling rival request:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Get received rival requests
 * @param {number} userId - ID of the user
 * @param {string} status - Filter by status (default: 'pending')
 * @returns {Promise<object>} Result with requests array
 */
export const getReceivedRivalRequests = async (userId, status = 'pending') => {
  try {
    if (!hasRivalRequestsModel()) {
      return { success: true, requests: [] };
    }
    const whereClause = {
      ReceiverId: userId
    };

    if (status !== 'all') {
      whereClause.Status = status;
    }

    const requests = await prisma.RivalRequests.findMany({
      where: whereClause,
      include: {
        Sender: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            Rank: true,
            Gamertag: true,
            Online: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    // Format response
    const formattedRequests = requests.map(req => ({
      id: req.id,
      senderId: req.SenderId,
      receiverId: req.ReceiverId,
      status: req.Status,
      createdAt: req.createdAt,
      sender: {
        id: req.Sender.id,
        username: req.Sender.Username,
        avatar: req.Sender.Avatar,
        rank: req.Sender.Rank,
        gamertag: req.Sender.Gamertag,
        online: req.Sender.Online
      }
    }));

    return {
      success: true,
      requests: formattedRequests
    };
  } catch (error) {
    if (error instanceof TypeError && error.message.includes('findMany')) {
      return { success: true, requests: [] };
    }
    console.error('Error getting received rival requests:', error);
    return { success: false, error: error.message, requests: [] };
  }
};

/**
 * Get sent rival requests
 * @param {number} userId - ID of the user
 * @param {string} status - Filter by status (default: 'pending')
 * @returns {Promise<object>} Result with requests array
 */
export const getSentRivalRequests = async (userId, status = 'pending') => {
  try {
    if (!hasRivalRequestsModel()) {
      return { success: true, requests: [] };
    }
    const whereClause = {
      SenderId: userId
    };

    if (status !== 'all') {
      whereClause.Status = status;
    }

    const requests = await prisma.RivalRequests.findMany({
      where: whereClause,
      include: {
        Receiver: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            Rank: true,
            Gamertag: true,
            Online: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    // Format response
    const formattedRequests = requests.map(req => ({
      id: req.id,
      senderId: req.SenderId,
      receiverId: req.ReceiverId,
      status: req.Status,
      createdAt: req.createdAt,
      receiver: {
        id: req.Receiver.id,
        username: req.Receiver.Username,
        avatar: req.Receiver.Avatar,
        rank: req.Receiver.Rank,
        gamertag: req.Receiver.Gamertag,
        online: req.Receiver.Online
      }
    }));

    return {
      success: true,
      requests: formattedRequests
    };
  } catch (error) {
    if (error instanceof TypeError && error.message.includes('findMany')) {
      return { success: true, requests: [] };
    }
    console.error('Error getting sent rival requests:', error);
    return { success: false, error: error.message, requests: [] };
  }
};

/**
 * Get accepted rivals for a user
 * @param {number} userId - ID of the user
 * @returns {Promise<object>} Result with rivals array
 */
export const getAcceptedRivals = async (userId) => {
  try {
    if (!hasRivalRequestsModel()) {
      return { success: true, rivals: [] };
    }
    // Get all accepted requests where user is either sender or receiver
    const requests = await prisma.RivalRequests.findMany({
      where: {
        OR: [
          { SenderId: userId, Status: 'accepted' },
          { ReceiverId: userId, Status: 'accepted' }
        ]
      },
      include: {
        Sender: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            Rank: true,
            Gamertag: true,
            Online: true,
            WinsLosses: true,
            Earnings: true
          }
        },
        Receiver: {
          select: {
            id: true,
            Username: true,
            Avatar: true,
            Rank: true,
            Gamertag: true,
            Online: true,
            WinsLosses: true,
            Earnings: true
          }
        }
      }
    });

    // Extract unique rival users
    const rivalMap = new Map();

    requests.forEach(req => {
      const rival = req.SenderId === userId ? req.Receiver : req.Sender;

      if (!rivalMap.has(rival.id)) {
        // Calculate stats from WinsLosses JSON
        let matchesPlayed = 0;
        let wins = 0;

        if (rival.WinsLosses) {
          const winsLosses = typeof rival.WinsLosses === 'string'
            ? JSON.parse(rival.WinsLosses)
            : rival.WinsLosses;

          Object.values(winsLosses).forEach(gameStats => {
            if (gameStats.Wins !== undefined && gameStats.Losses !== undefined) {
              wins += gameStats.Wins;
              matchesPlayed += gameStats.Wins + gameStats.Losses;
            }
          });
        }

        const winRate = matchesPlayed > 0 ? (wins / matchesPlayed) * 100 : 0;

        rivalMap.set(rival.id, {
          id: rival.id,
          username: rival.Username,
          avatar: rival.Avatar,
          rank: rival.Rank,
          gamertag: rival.Gamertag,
          online: rival.Online,
          winRate: Math.round(winRate * 10) / 10,
          matchesPlayed,
          earnings: rival.Earnings || 0
        });
      }
    });

    const rivals = Array.from(rivalMap.values());

    return {
      success: true,
      rivals
    };
  } catch (error) {
    if (error instanceof TypeError && error.message.includes('findMany')) {
      return { success: true, rivals: [] };
    }
    console.error('Error getting accepted rivals:', error);
    return { success: false, error: error.message, rivals: [] };
  }
};

/**
 * Remove rival (bidirectional removal)
 * @param {number} userId - ID of the user removing the rival
 * @param {number} rivalUserId - ID of the rival to remove
 * @returns {Promise<object>} Result with success status
 */
export const removeRival = async (userId, rivalUserId) => {
  try {
    // Find and delete both directional accepted requests
    const deletedRequests = await prisma.RivalRequests.deleteMany({
      where: {
        OR: [
          { SenderId: userId, ReceiverId: rivalUserId, Status: 'accepted' },
          { SenderId: rivalUserId, ReceiverId: userId, Status: 'accepted' }
        ]
      }
    });

    if (deletedRequests.count === 0) {
      return { success: false, error: 'Rival relationship not found' };
    }

    return {
      success: true,
      message: 'Rival removed successfully'
    };
  } catch (error) {
    console.error('Error removing rival:', error);
    return { success: false, error: error.message };
  }
};

/**
 * Get rival status between two users
 * @param {number} userId - ID of the current user
 * @param {number} otherUserId - ID of the other user
 * @returns {Promise<object>} Result with status and request ID
 */
export const getRivalStatus = async (userId, otherUserId) => {
  try {
    // Check for any request between the users
    const request = await prisma.RivalRequests.findFirst({
      where: {
        OR: [
          { SenderId: userId, ReceiverId: otherUserId },
          { SenderId: otherUserId, ReceiverId: userId }
        ]
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    if (!request) {
      return {
        success: true,
        status: 'none',
        requestId: null
      };
    }

    if (request.Status === 'accepted') {
      return {
        success: true,
        status: 'accepted',
        requestId: request.id
      };
    }

    if (request.Status === 'pending') {
      // Determine if it's sent or received
      if (request.SenderId === userId) {
        return {
          success: true,
          status: 'pending_sent',
          requestId: request.id
        };
      } else {
        return {
          success: true,
          status: 'pending_received',
          requestId: request.id
        };
      }
    }

    // Declined or cancelled requests are treated as 'none'
    return {
      success: true,
      status: 'none',
      requestId: null
    };
  } catch (error) {
    console.error('Error getting rival status:', error);
    return { success: false, error: error.message, status: 'none' };
  }
};
