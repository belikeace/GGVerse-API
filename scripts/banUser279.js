import prisma from '../prisma/prisma.js';
import * as banService from '../services/banService.js';

async function banUserById() {
  try {
    const userId = 279;
    const adminId = null; // Set to your admin user ID if available
    const reason = 'Manual ban - malicious user (sparkts)';

    console.log(`Attempting to soft ban user ID ${userId}...`);

    // Check if user exists first
    const user = await prisma.Users.findUnique({
      where: { id: userId },
      select: {
        id: true,
        Username: true,
        Email: true,
        ip: true,
        Active: true
      }
    });

    if (!user) {
      console.error(`User ID ${userId} not found`);
      await prisma.$disconnect();
      process.exit(1);
    }

    console.log('User found:');
    console.log('  - ID:', user.id);
    console.log('  - Username:', user.Username);
    console.log('  - Email:', user.Email);
    console.log('  - IP:', user.ip);
    console.log('  - Active:', user.Active);

    if (user.Active === false) {
      console.log('\nUser is already banned!');
      await prisma.$disconnect();
      process.exit(0);
    }

    console.log('\nProceeding with soft ban...');
    const result = await banService.banUser(userId, adminId, reason);

    if (result.success) {
      console.log('\n=================================');
      console.log('SUCCESS: User banned successfully');
      console.log('=================================');
      console.log('Message:', result.message);
      console.log('Banned Email:', result.bannedEmail || 'N/A');
      console.log('Banned IP:', result.bannedIP || 'N/A');
      console.log('\nThe user account has been set to Active=false');
      console.log('All user data has been preserved for legal compliance');
      console.log('User cannot login or create new accounts with same email/IP');
    } else {
      console.error('\n=================================');
      console.error('FAILED: Ban operation failed');
      console.error('=================================');
      console.error('Error:', result.error);
      console.error('Details:', result.details);
    }

    await prisma.$disconnect();
    process.exit(result.success ? 0 : 1);
  } catch (error) {
    console.error('\n=================================');
    console.error('SCRIPT ERROR');
    console.error('=================================');
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  }
}

banUserById();
