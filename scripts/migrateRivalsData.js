import prisma from '../prisma/prisma.js';

/**
 * Migrate existing rival data from Users.Rivals array to RivalRequests table
 *
 * For each user with rivals in Users.Rivals array:
 * - Check if reverse relationship exists in other user's Rivals array
 * - If bidirectional: Create TWO RivalRequests with Status="accepted"
 * - If one-directional: Create ONE RivalRequest with Status="pending"
 */
async function migrateRivalsData() {
  console.log('Starting rivals data migration...');

  try {
    // Get all users who have rivals
    const users = await prisma.Users.findMany({
      where: {
        Rivals: {
          isEmpty: false
        }
      },
      select: {
        id: true,
        Username: true,
        Rivals: true
      }
    });

    console.log(`Found ${users.length} users with rivals`);

    let bidirectionalCount = 0;
    let onewayCount = 0;
    let skippedCount = 0;

    for (const user of users) {
      console.log(`\nProcessing user ${user.Username} (ID: ${user.id}) with ${user.Rivals.length} rivals`);

      for (const rivalId of user.Rivals) {
        // Check if this rival request already exists
        const existingRequest = await prisma.RivalRequests.findFirst({
          where: {
            OR: [
              { SenderId: user.id, ReceiverId: rivalId },
              { SenderId: rivalId, ReceiverId: user.id }
            ]
          }
        });

        if (existingRequest) {
          console.log(`  - Rival relationship with user ${rivalId} already exists in RivalRequests, skipping`);
          skippedCount++;
          continue;
        }

        // Get the rival user
        const rivalUser = await prisma.Users.findUnique({
          where: { id: rivalId },
          select: { id: true, Username: true, Rivals: true }
        });

        if (!rivalUser) {
          console.log(`  - Rival user ${rivalId} not found, skipping`);
          skippedCount++;
          continue;
        }

        // Check if reverse relationship exists
        const isBidirectional = rivalUser.Rivals && rivalUser.Rivals.includes(user.id);

        if (isBidirectional) {
          console.log(`  - Bidirectional relationship with ${rivalUser.Username} (ID: ${rivalId})`);

          // Only create if we haven't processed the reverse direction yet
          const reverseExists = await prisma.RivalRequests.findFirst({
            where: {
              SenderId: rivalId,
              ReceiverId: user.id
            }
          });

          if (!reverseExists) {
            // Create accepted request from current user to rival
            await prisma.RivalRequests.create({
              data: {
                SenderId: user.id,
                ReceiverId: rivalId,
                Status: 'accepted',
                createdAt: new Date(),
                updatedAt: new Date()
              }
            });

            // Create accepted request from rival to current user
            await prisma.RivalRequests.create({
              data: {
                SenderId: rivalId,
                ReceiverId: user.id,
                Status: 'accepted',
                createdAt: new Date(),
                updatedAt: new Date()
              }
            });

            bidirectionalCount++;
            console.log(`    ✓ Created bidirectional accepted relationship`);
          } else {
            skippedCount++;
            console.log(`    - Reverse relationship already exists, skipping`);
          }
        } else {
          console.log(`  - One-way relationship with ${rivalUser.Username} (ID: ${rivalId})`);

          // Create pending request from current user to rival
          await prisma.RivalRequests.create({
            data: {
              SenderId: user.id,
              ReceiverId: rivalId,
              Status: 'pending',
              createdAt: new Date(),
              updatedAt: new Date()
            }
          });

          onewayCount++;
          console.log(`    ✓ Created pending request`);
        }
      }
    }

    console.log('\n=== Migration Summary ===');
    console.log(`Bidirectional relationships migrated: ${bidirectionalCount}`);
    console.log(`One-way requests created: ${onewayCount}`);
    console.log(`Skipped (already exists or invalid): ${skippedCount}`);
    console.log(`Total processed: ${bidirectionalCount + onewayCount + skippedCount}`);
    console.log('\nMigration completed successfully!');
    console.log('\nNote: Users.Rivals field is kept for backward compatibility.');
    console.log('You can remove it in a future migration after verification.');

  } catch (error) {
    console.error('Error during migration:', error);
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

// Run migration
migrateRivalsData()
  .then(() => {
    console.log('\nMigration script finished');
    process.exit(0);
  })
  .catch((error) => {
    console.error('\nMigration script failed:', error);
    process.exit(1);
  });
