import type { Migration, MigrationProvider } from 'kysely/migration';
import { initial } from './0001-initial';
import { assetDetails } from './0002-asset-details';
import { sendPauses } from './0003-send-pauses';
import { sendAttachments } from './0004-send-attachments';
import { senderSignatures } from './0005-sender-signatures';
import { accountAuth } from './0006-account-auth';
import { accountAddress } from './0007-account-address';
import { scheduledSends } from './0008-scheduled-sends';
import { preparedSends } from './0009-prepared-sends';
import { aiApps } from './0010-ai-apps';

/** All migrations, in order. Names sort lexically, so keep the numeric prefix. */
export const MIGRATIONS: Record<string, Migration> = {
  '0001-initial': initial,
  '0002-asset-details': assetDetails,
  '0003-send-pauses': sendPauses,
  '0004-send-attachments': sendAttachments,
  '0005-sender-signatures': senderSignatures,
  '0006-account-auth': accountAuth,
  '0007-account-address': accountAddress,
  '0008-scheduled-sends': scheduledSends,
  '0009-prepared-sends': preparedSends,
  '0010-ai-apps': aiApps,
};

export const migrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(MIGRATIONS),
};
