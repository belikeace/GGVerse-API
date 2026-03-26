import * as banService from '../services/banService.js';

/**
 * POST /api/admin/ban-user
 * Soft ban a user and add to blacklist
 * Body: { userId: number, reason?: string }
 */
export const banUser = async (req, res) => {
  try {
    const { userId, reason } = req.body;
    const adminId = req.user.id;

    if (!userId || isNaN(parseInt(userId))) {
      return res.status(400).json({
        success: false,
        error: 'Valid userId is required'
      });
    }

    const result = await banService.banUser(parseInt(userId), adminId, reason);

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.status(200).json(result);
  } catch (error) {
    console.error('Ban user endpoint error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to ban user',
      message: error.message
    });
  }
};

/**
 * GET /api/admin/banned-users
 * Get list of all banned emails and IPs
 * Query params: limit (default 100), offset (default 0)
 */
export const getBannedUsers = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 100;
    const offset = parseInt(req.query.offset) || 0;

    const result = await banService.getBannedUsers(limit, offset);

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('Get banned users error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve banned users'
    });
  }
};

/**
 * POST /api/admin/unban-user
 * Reactivate a banned user account
 * Body: { userId: number }
 */
export const unbanUser = async (req, res) => {
  try {
    const { userId } = req.body;

    if (!userId || isNaN(parseInt(userId))) {
      return res.status(400).json({
        success: false,
        error: 'Valid userId is required'
      });
    }

    const result = await banService.unbanUser(parseInt(userId));

    const status = result.success ? 200 : 400;
    return res.status(status).json(result);
  } catch (error) {
    console.error('Unban user endpoint error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to unban user'
    });
  }
};

/**
 * DELETE /api/admin/unban
 * Remove email or IP from blacklist
 * Body: { email?: string, ip?: string }
 */
export const unban = async (req, res) => {
  try {
    const { email, ip } = req.body;

    if (!email && !ip) {
      return res.status(400).json({
        success: false,
        error: 'Either email or ip is required'
      });
    }

    let result;
    if (email) {
      result = await banService.unbanEmail(email);
    } else {
      result = await banService.unbanIP(ip);
    }

    const status = result.success ? 200 : 400;
    return res.status(status).json(result);
  } catch (error) {
    console.error('Unban endpoint error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to unban'
    });
  }
};
