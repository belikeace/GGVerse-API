import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import prisma from './prisma/prisma.js';
import * as emailService from './services/emailService.js';
import * as userService from './services/userService.js';
import * as walletService from './services/walletService.js';
import * as matchmakingController from './controllers/matchmakingController.js';
import * as badgeController from './controllers/badgeController.js';
import * as rankingController from './controllers/rankingController.js';
import * as challengeService from './services/challengeService.js';
import * as teamService from './services/teamService.js';
import * as discordThreadService from './services/discordThreadService.js';
import * as discordService from './services/discordService.js';
import * as paynetworxService from './services/paynetworxService.js';
import * as paymentMethodService from './services/paymentMethodService.js';
import * as cloudinaryService from './services/cloudinaryService.js';
import * as transactionProcessorService from './services/transactionProcessorService.js';
import * as rivalRequestService from './services/rivalRequestService.js';
import * as adminController from './controllers/adminController.js';
import { extractClientIP } from './middleware/ipExtractor.js';
import { geofence } from './middleware/geofence.js';
import { adminAuth } from './middleware/adminAuth.js';
import multer from 'multer';
import cors from 'cors';
import jwt from 'jsonwebtoken';
dotenv.config();

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
  // Don't exit - let the server continue running
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  // Exit gracefully
  process.exit(1);
});

// Keep the process alive
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, closing server...');
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('SIGINT received, closing server...');
  await prisma.$disconnect();
  process.exit(0);
});

const app = express();
const PORT = process.env.PORT || 3000;
app.set('trust proxy', true);
app.use(cors());
app.use(express.json());
app.use(extractClientIP);

app.get('/', (req, res) => {
  res.send('Hello world!');
});

app.post('/register', geofence, userService.registerUser);
app.get('/verify-email', userService.verifyEmail);
app.post('/login', geofence, userService.login);

// POST /validate-token
// Validates if a token is still valid
app.post('/validate-token', userService.authenticateToken, userService.validateToken);

// POST /logout  
// Invalidates the current session
app.post('/logout', userService.authenticateToken, userService.logout);

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    // Temporary storage - files will be deleted after upload
    cb(null, 'uploads/temp/');
  },
  filename: function (req, file, cb) {
    // Generate unique filename
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, 'avatar-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB limit
  },
  fileFilter: function (req, file, cb) {
    const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (allowedMimeTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Allowed types: jpg, jpeg, png, webp, gif'), false);
    }
  },
});

// Ensure uploads/temp directory exists
const uploadsDir = 'uploads/temp';
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// User profile endpoints
app.get('/user/profile', userService.authenticateToken, userService.getCurrentUser);
app.get('/user/referral-code', geofence, userService.authenticateToken, userService.getReferralCode);
app.put('/user/profile', geofence, userService.authenticateToken, userService.updateUserProfile);
app.put('/user/password', geofence, userService.authenticateToken, userService.changePassword);
app.post('/decode-password', geofence, userService.decodePassword);
app.post('/user/push-token', geofence, userService.authenticateToken, userService.storePushToken);
// Avatar upload endpoint with error handling
app.post('/user/avatar/upload', geofence, userService.authenticateToken, (req, res, next) => {
  upload.single('avatar')(req, res, (err) => {
    if (err) {
      // Handle multer errors
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).send({ message: 'File size exceeds 5MB limit' });
        }
        return res.status(400).send({ message: err.message });
      }
      // Handle file filter errors
      return res.status(400).send({ message: err.message });
    }
    next();
  });
}, userService.uploadAvatar);

app.delete('/user/avatar', userService.authenticateToken, userService.deleteAvatar);
app.get('/users/search', userService.authenticateToken, userService.searchUsers);
app.get('/users', userService.getUsers);
app.get('/users/:id', userService.getUserById);

// Rival management endpoints (legacy, for backward compatibility)
app.post('/user/rivals', geofence, userService.authenticateToken, userService.addRival);
app.get('/user/rivals', geofence, userService.authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const result = await rivalRequestService.getAcceptedRivals(userId);
  return res.status(result.success ? 200 : 400).json(result);
});

// Remove rival (bidirectional removal)
app.delete('/user/rivals/:rivalId', geofence, userService.authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const rivalUserId = parseInt(req.params.rivalId);

  const result = await rivalRequestService.removeRival(userId, rivalUserId);
  return res.status(result.success ? 200 : 400).json(result);
});

// Rival request endpoints
app.post('/user/rival-requests', geofence, userService.authenticateToken, async (req, res) => {
  const { receiverId } = req.body;
  const senderId = req.user.id;

  if (!receiverId) {
    return res.status(400).json({ success: false, error: 'receiverId is required' });
  }

  const result = await rivalRequestService.sendRivalRequest(senderId, receiverId);
  return res.status(result.success ? 200 : 400).json(result);
});

app.put('/user/rival-requests/:requestId/accept', geofence, userService.authenticateToken, async (req, res) => {
  const requestId = parseInt(req.params.requestId);
  const userId = req.user.id;

  const result = await rivalRequestService.acceptRivalRequest(requestId, userId);
  return res.status(result.success ? 200 : 400).json(result);
});

app.put('/user/rival-requests/:requestId/decline', geofence, userService.authenticateToken, async (req, res) => {
  const requestId = parseInt(req.params.requestId);
  const userId = req.user.id;

  const result = await rivalRequestService.declineRivalRequest(requestId, userId);
  return res.status(result.success ? 200 : 400).json(result);
});

app.delete('/user/rival-requests/:requestId/cancel', geofence, userService.authenticateToken, async (req, res) => {
  const requestId = parseInt(req.params.requestId);
  const userId = req.user.id;

  const result = await rivalRequestService.cancelRivalRequest(requestId, userId);
  return res.status(result.success ? 200 : 400).json(result);
});

app.get('/user/rival-requests/received', geofence, userService.authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const status = req.query.status || 'pending';

  const result = await rivalRequestService.getReceivedRivalRequests(userId, status);
  return res.status(result.success ? 200 : 400).json(result);
});

app.get('/user/rival-requests/sent', geofence, userService.authenticateToken, async (req, res) => {
  const userId = req.user.id;
  const status = req.query.status || 'pending';

  const result = await rivalRequestService.getSentRivalRequests(userId, status);
  return res.status(result.success ? 200 : 400).json(result);
});

app.get('/user/rival-requests/status/:userId', geofence, userService.authenticateToken, async (req, res) => {
  const currentUserId = req.user.id;
  const otherUserId = parseInt(req.params.userId);

  const result = await rivalRequestService.getRivalStatus(currentUserId, otherUserId);
  return res.status(result.success ? 200 : 400).json(result);
});

// Game management endpoints
app.post('/user/games', geofence, userService.authenticateToken, userService.addGame);
app.delete('/user/games/:gameId', geofence, userService.authenticateToken, userService.removeGame);
app.get('/user/games', geofence, userService.authenticateToken, userService.getGames);
app.get('/games', userService.getAllAvailableGames);

// Console management endpoints
app.get('/consoles', userService.getAllAvailableConsoles);


// Wallet endpoints
app.get('/wallet/balance/:userId', geofence, walletService.getWalletBalance);
app.get('/wallet/transactions/:userId', geofence, walletService.getTransactionHistory);
app.post('/add-funds', geofence, userService.authenticateToken, walletService.addFunds);

// CRUD add/withdraw methods specifically for venmo/cashapp
app.post('/wallet/withdraw', geofence, userService.authenticateToken, walletService.withdrawFundsCRUD);
app.post('/wallet/add', geofence, userService.authenticateToken, walletService.addFundsCRUD);

// Matchmaking endpoints
app.get('/matchmaking/suggestions/:userId', matchmakingController.getMatchSuggestions);
app.get('/matchmaking/player-data/:userId', matchmakingController.getPlayerData);
app.post('/matchmaking/update-mmi/:userId', matchmakingController.updatePlayerMMI);
app.post('/matchmaking/update-mmi/:userId/:gameId', matchmakingController.updatePlayerMMIForGame);
app.get('/matchmaking/mmi/:userId/:gameId', matchmakingController.getPlayerMMIForGame);
app.get('/matchmaking/rivalries/:userId', matchmakingController.getPlayerRivalries);
app.get('/matchmaking/stats/:userId', matchmakingController.getMatchmakingStats);
app.get('/matchmaking/opponents/:userId', matchmakingController.getPotentialOpponents);

// Ranking system endpoints
app.post('/api/admin/backfill-earnings', geofence, rankingController.backfillEarnings);
app.post('/api/admin/recalculate-ranks', geofence, rankingController.recalculateAllRanks);
app.get('/api/ranking/user/:userId', rankingController.getUserRankDetails);

// Admin ban system endpoints
app.post('/api/admin/ban-user', geofence, userService.authenticateToken, adminAuth, adminController.banUser);
app.get('/api/admin/banned-users', geofence, userService.authenticateToken, adminAuth, adminController.getBannedUsers);
app.post('/api/admin/unban-user', geofence, userService.authenticateToken, adminAuth, adminController.unbanUser);
app.delete('/api/admin/unban', geofence, userService.authenticateToken, adminAuth, adminController.unban);

// Badge endpoints
app.post('/badges', badgeController.createBadge);
app.get('/badges', badgeController.getAllBadges);
app.get('/badges/:id', badgeController.getBadgeById);
app.put('/badges/:id', badgeController.updateBadge);
app.delete('/badges/:id', badgeController.deleteBadge);
app.post('/badges/earn', badgeController.earnBadge);

// Team endpoints (order matters: more specific routes first)
app.post('/teams', geofence, userService.authenticateToken, teamService.createTeam);
app.get('/teams/user/:userId', geofence, userService.authenticateToken, teamService.listTeamsForUser);
app.get('/teams/invites/pending', geofence, userService.authenticateToken, teamService.listPendingInvites);
app.get('/teams/:teamId', geofence, userService.authenticateToken, teamService.getTeam);
app.post('/teams/:teamId/invite', geofence, userService.authenticateToken, teamService.inviteMember);
app.delete('/teams/:teamId/members/:userId', geofence, userService.authenticateToken, teamService.removeMember);
app.post('/teams/invites/:teamMemberId/accept', geofence, userService.authenticateToken, teamService.acceptInvite);
app.post('/teams/invites/:teamMemberId/decline', geofence, userService.authenticateToken, teamService.declineInvite);
app.delete('/teams/:teamId/leave', geofence, userService.authenticateToken, teamService.leaveTeam);

// Challenge endpoints
app.post('/challenges', geofence, challengeService.createChallenge);
app.get('/challenges/open', geofence, challengeService.getOpenChallenges);
app.get('/challenges/pending-confirmations', userService.authenticateToken, challengeService.getPendingConfirmations);
app.get('/challenges/user/:userId', geofence, challengeService.getUserChallenges);
app.get('/challenges/:challengeId', geofence, challengeService.getChallengeById);
app.get('/challenges/:challengeId/requests', geofence, challengeService.getChallengeRequests);
app.post('/challenges/:challengeId/accept', geofence, challengeService.acceptChallenge);
app.post('/challenges/:challengeId/confirm-participation', userService.authenticateToken, challengeService.confirmParticipation);
app.post('/challenges/:challengeId/decline', geofence, challengeService.declineChallenge);
app.delete('/challenges/:challengeId', geofence, userService.authenticateToken, challengeService.cancelChallenge);

// Discord thread endpoints
app.post('/api/ggthread', discordThreadService.createDiscordThread);
app.get('/api/ggthread/:challengeId', discordThreadService.getDiscordThreadInfo);
app.put('/api/ggthread/:challengeId/close', discordThreadService.closeDiscordThread);
app.get('/api/ggthread/user/:userId', discordThreadService.getUserDiscordThreads);

// Discord integration endpoints
app.get('/api/user/discord/oauth-url', userService.authenticateToken, discordService.getOAuthUrl);
app.get('/api/user/discord/oauth/callback', discordService.handleOAuthCallback);
app.get('/api/user/discord/status', userService.authenticateToken, discordService.getDiscordStatus);
app.delete('/api/user/discord/unlink', userService.authenticateToken, discordService.unlinkDiscordAccount);
// Discord bot endpoint for challenge verification (no auth required - bot uses its own verification)
app.post('/api/discord/verify-challenge', geofence, discordService.handleDiscordVerification);

// Email test endpoint (for development/testing)
app.get('/api/test/email', async (req, res) => {
  try {
    const result = await emailService.testEmailConfiguration();
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// PayNetWorx 3DS endpoints (all require authentication)
app.post('/paynetworx/3ds/initiate', geofence, userService.authenticateToken, paynetworxService.initiate3DSAuth);
app.get('/paynetworx/3ds/method/:tranId', geofence, paynetworxService.check3DSMethod);
app.get('/paynetworx/3ds/challenge/:tranId', geofence, paynetworxService.checkChallengeResult);

// Payment method tokenization endpoints (all require authentication)
app.post('/payment-methods/tokenize/session', geofence, userService.authenticateToken, paymentMethodService.initializeTokenizationSession);
app.post('/payment-methods/tokenize/save', geofence, userService.authenticateToken, paymentMethodService.saveTokenizedPaymentMethod);

// Payment method management endpoints (all require authentication)
app.get('/payment-methods', geofence, userService.authenticateToken, paymentMethodService.getUserPaymentMethods);
app.put('/payment-methods/:paymentMethodId/default', geofence, userService.authenticateToken, paymentMethodService.setDefaultPaymentMethod);
app.delete('/payment-methods/:paymentMethodId', geofence, userService.authenticateToken, paymentMethodService.deletePaymentMethod);

// Combined verification + tokenization flow (requires authentication)
app.post('/payment-methods/verify-and-tokenize', geofence, userService.authenticateToken, paymentMethodService.verifyAndTokenizeCard);

// Bank account management endpoints (all require authentication)
app.get('/bank-accounts', geofence, userService.authenticateToken, paymentMethodService.getUserBankAccounts);
app.post('/bank-accounts', geofence, userService.authenticateToken, paymentMethodService.saveBankAccount);
app.put('/bank-accounts/:bankAccountId/default', geofence, userService.authenticateToken, paymentMethodService.setDefaultBankAccount);
app.delete('/bank-accounts/:bankAccountId', geofence, userService.authenticateToken, paymentMethodService.deleteBankAccount);

// Payment processing with saved tokens (requires authentication)
app.post('/paynetworx/payment', geofence, userService.authenticateToken, paynetworxService.processPaymentWithToken);

// Withdrawal endpoint (requires authentication)
app.post('/paynetworx/withdraw', geofence, userService.authenticateToken, paynetworxService.processWithdrawal);

// ACH Debit deposit endpoint (requires authentication)
app.post('/paynetworx/deposit', geofence, userService.authenticateToken, paynetworxService.processDepositWithBankAccount);


// ─── Notifications endpoint ───────────────────────────────────────────────────
// Aggregates rival requests and team invites into a unified alert feed.
// No persistent notifications table yet — items are derived from live data.

app.get('/user/notifications', userService.authenticateToken, async (req, res) => {
  const userId = req.user.id;
  try {
    const notifications = [];

    // 1. Pending rival requests received by this user
    const rivalResult = await rivalRequestService.getReceivedRivalRequests(userId, 'pending');
    if (rivalResult.success && rivalResult.requests?.length > 0) {
      rivalResult.requests.forEach(r => {
        notifications.push({
          id: r.id * 10000 + 1,
          type: 'rival_request',
          title: 'RIVAL REQUEST',
          body: `${r.sender.username} wants to be your rival.`,
          read: false,
          createdAt: r.createdAt,
          data: {
            requestId: r.id,
            senderId: r.senderId,
            opponentName: r.sender.username,
          },
        });
      });
    }

    // 2. Pending team invites
    const pendingInvites = await prisma.TeamMember.findMany({
      where: { UserId: userId, Status: 'pending' },
      include: { Teams: { select: { id: true, Name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    pendingInvites.forEach(invite => {
      notifications.push({
        id: invite.id * 10000 + 2,
        type: 'team_invite',
        title: 'TEAM INVITE',
        body: `You have been invited to join ${invite.Teams?.Name ?? 'a team'}.`,
        read: false,
        createdAt: invite.createdAt,
        data: { teamId: invite.Teams?.id },
      });
    });

    // Sort newest first
    notifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    return res.status(200).json({ notifications });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    return res.status(200).json({ notifications: [] });
  }
});

// Mark a single notification as read (no-op until a notifications table is added)
app.patch('/user/notifications/:id/read', userService.authenticateToken, (req, res) => {
  return res.status(200).json({ success: true });
});

// Mark all notifications as read (no-op until a notifications table is added)
app.patch('/user/notifications/read-all', userService.authenticateToken, (req, res) => {
  return res.status(200).json({ success: true });
});

const server = app.listen(PORT, () => {
  console.log(`Server is running on ${PORT}`);
  
  // Start the transaction processor for Venmo/CashApp transactions
  transactionProcessorService.startTransactionProcessor();
});

server.on('error', (error) => {
  console.error('Server error:', error);
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use`);
    process.exit(1);
  }
});