import * as notificationService from '../services/notificationService.js';

/**
 * Get paginated notifications for the authenticated user
 * GET /user/notifications?page=1&limit=20
 */
export const getNotifications = async (req, res) => {
  try {
    const userId = req.user.id;
    const { page = 1, limit = 20 } = req.query;

    const result = await notificationService.getUserNotifications(
      userId,
      parseInt(page),
      parseInt(limit)
    );

    if (!result.success) {
      // Determine appropriate status code
      if (result.error === 'User not found') {
        return res.status(404).json({ error: result.error });
      }
      if (result.error === 'Invalid pagination parameters') {
        return res.status(400).json({ error: result.error });
      }
      if (result.error === 'Database temporarily unavailable') {
        return res.status(503).json({ error: result.error });
      }
      return res.status(500).json({ error: result.error });
    }

    res.status(200).json({
      notifications: result.data,
      pagination: result.pagination
    });
  } catch (error) {
    console.error('Error in getNotifications controller:', error);
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
};

/**
 * Mark all notifications as viewed
 * PATCH /user/notifications/mark-all-viewed
 */
export const markAllAsViewed = async (req, res) => {
  try {
    const userId = req.user.id;

    const result = await notificationService.markAllNotificationsAsViewed(userId);

    if (!result.success) {
      // Determine appropriate status code
      if (result.error === 'User not found') {
        return res.status(404).json({ error: result.error });
      }
      if (result.error === 'Database temporarily unavailable') {
        return res.status(503).json({ error: result.error });
      }
      return res.status(500).json({ error: result.error });
    }

    res.status(200).json({
      success: true,
      message: result.message
    });
  } catch (error) {
    console.error('Error in markAllAsViewed controller:', error);
    res.status(500).json({ error: 'Failed to mark notifications as viewed' });
  }
};
