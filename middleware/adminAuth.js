import prisma from '../prisma/prisma.js';

// List of admin user IDs (in production, use database table or env variable)
const ADMIN_USER_IDS = process.env.ADMIN_USER_IDS
  ? process.env.ADMIN_USER_IDS.split(',').map(id => parseInt(id.trim()))
  : [];

/**
 * Middleware to verify admin access
 * Requires authenticateToken middleware to run first
 */
export const adminAuth = async (req, res, next) => {
  try {
    // User must be authenticated first
    if (!req.user || !req.user.id) {
      return res.status(401).send({ error: 'Authentication required' });
    }

    // Check if user is admin
    if (!ADMIN_USER_IDS.includes(req.user.id)) {
      return res.status(403).send({ error: 'Access denied' });
    }

    // Verify user still exists and is authenticated
    const user = await prisma.Users.findUnique({
      where: { id: req.user.id },
      select: { id: true, Authenticated: true, Active: true }
    });

    if (!user || !user.Authenticated || !user.Active) {
      return res.status(403).send({ error: 'Access denied' });
    }

    next();
  } catch (error) {
    console.error('Admin auth error:', error);
    return res.status(500).send({ error: 'Authentication failed' });
  }
};
