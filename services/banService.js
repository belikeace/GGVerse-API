import prisma from '../prisma/prisma.js';

/**
 * Soft ban a user and add their email/IP to blacklist
 * Returns { success, message, bannedUser, bannedEmail, bannedIP }
 */
export const banUser = async (userId, adminId = null, reason = null) => {
  try {
    // 1. Fetch user data BEFORE ban
    const user = await prisma.Users.findUnique({
      where: { id: userId },
      select: {
        id: true,
        Email: true,
        ip: true,
        Username: true,
        Active: true
      }
    });

    if (!user) {
      return {
        success: false,
        error: 'User not found'
      };
    }

    if (user.Active === false) {
      return {
        success: false,
        error: 'User is already banned'
      };
    }

    // 2. Add email to blacklist (if exists)
    let bannedEmail = null;
    if (user.Email) {
      try {
        bannedEmail = await prisma.BannedEmail.create({
          data: {
            Email: user.Email,
            BannedBy: adminId,
            Reason: reason,
            OriginalUserId: user.id
          }
        });
      } catch (error) {
        // Email might already be banned - ignore duplicate errors
        if (error.code !== 'P2002') {
          throw error;
        }
      }
    }

    // 3. Add IP to blacklist (if exists)
    let bannedIP = null;
    if (user.ip) {
      try {
        bannedIP = await prisma.BannedIP.create({
          data: {
            IPAddress: user.ip,
            BannedBy: adminId,
            Reason: reason,
            OriginalUserId: user.id
          }
        });
      } catch (error) {
        // IP might already be banned - ignore duplicate errors
        if (error.code !== 'P2002') {
          throw error;
        }
      }
    }

    // 4. Soft ban: Set Active to false (preserves all data)
    const bannedUser = await prisma.Users.update({
      where: { id: userId },
      data: { Active: false }
    });

    return {
      success: true,
      message: `User ${user.Username || 'ID:' + userId} banned successfully`,
      bannedUser: {
        id: bannedUser.id,
        username: user.Username,
        email: user.Email
      },
      bannedEmail: bannedEmail ? bannedEmail.Email : null,
      bannedIP: bannedIP ? bannedIP.IPAddress : null
    };
  } catch (error) {
    console.error('Ban user error:', error);
    return {
      success: false,
      error: 'Failed to ban user',
      details: error.message
    };
  }
};

/**
 * Reactivate a banned user account
 */
export const unbanUser = async (userId) => {
  try {
    const user = await prisma.Users.findUnique({
      where: { id: userId },
      select: { id: true, Active: true, Username: true }
    });

    if (!user) {
      return { success: false, error: 'User not found' };
    }

    if (user.Active === true) {
      return { success: false, error: 'User is not banned' };
    }

    await prisma.Users.update({
      where: { id: userId },
      data: { Active: true }
    });

    return {
      success: true,
      message: `User ${user.Username || 'ID:' + userId} unbanned successfully`
    };
  } catch (error) {
    console.error('Unban user error:', error);
    return {
      success: false,
      error: 'Failed to unban user',
      details: error.message
    };
  }
};

/**
 * Check if email is banned
 */
export const isEmailBanned = async (email) => {
  if (!email) return false;

  const banned = await prisma.BannedEmail.findUnique({
    where: { Email: email }
  });

  return banned !== null;
};

/**
 * Check if IP is banned
 */
export const isIPBanned = async (ip) => {
  if (!ip) return false;

  const banned = await prisma.BannedIP.findUnique({
    where: { IPAddress: ip }
  });

  return banned !== null;
};

/**
 * Get all banned users (emails and IPs)
 */
export const getBannedUsers = async (limit = 100, offset = 0) => {
  const [emails, ips] = await Promise.all([
    prisma.BannedEmail.findMany({
      take: limit,
      skip: offset,
      orderBy: { BannedAt: 'desc' }
    }),
    prisma.BannedIP.findMany({
      take: limit,
      skip: offset,
      orderBy: { BannedAt: 'desc' }
    })
  ]);

  return { emails, ips };
};

/**
 * Remove email from ban list
 */
export const unbanEmail = async (email) => {
  try {
    await prisma.BannedEmail.delete({
      where: { Email: email }
    });
    return { success: true, message: `Email ${email} removed from blacklist` };
  } catch (error) {
    if (error.code === 'P2025') {
      return { success: false, error: 'Email not found in blacklist' };
    }
    throw error;
  }
};

/**
 * Remove IP from ban list
 */
export const unbanIP = async (ip) => {
  try {
    await prisma.BannedIP.delete({
      where: { IPAddress: ip }
    });
    return { success: true, message: `IP ${ip} removed from blacklist` };
  } catch (error) {
    if (error.code === 'P2025') {
      return { success: false, error: 'IP not found in blacklist' };
    }
    throw error;
  }
};
