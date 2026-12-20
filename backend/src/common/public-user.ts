import type { EncryptionService } from '../encryption/encryption.service';

/**
 * What the public may see of a person on content they wrote (an author, a
 * commenter, an uploader): an id and a username. Nothing else: no email, no
 * real name, no encrypted columns. Public queries select only these two, so
 * the private columns never leave the database on public paths.
 */
export const PUBLIC_USER_SELECT = {
  id: true,
  username: true,
} as const;

/** For moderation views only (comment.view.all / comment.moderate): adds the email and real name. */
export const MODERATOR_USER_SELECT = {
  ...PUBLIC_USER_SELECT,
  email: true,
  first_name_enc: true,
  last_name_enc: true,
} as const;

export interface PublicUser {
  id: string;
  username: string | null;
}

export interface ModeratorUser extends PublicUser {
  email: string | null;
  first_name: string | null;
  last_name: string | null;
}

type UserRow = {
  id: string;
  email?: string | null;
  username?: string | null;
  first_name_enc?: string | null;
  last_name_enc?: string | null;
};

/** The public shape, built from an explicit pick so nothing else can slip through. */
export function toPublicUser(user: UserRow | null | undefined): PublicUser | null {
  if (!user) return null;
  return { id: user.id, username: user.username ?? null };
}

/** The moderator shape: public fields plus email and the decrypted real name. */
export async function toModeratorUser(
  user: UserRow | null | undefined,
  encryption?: Pick<EncryptionService, 'decrypt'>,
): Promise<ModeratorUser | null> {
  if (!user) return null;
  const decrypt = async (value?: string | null) => {
    if (!value || !encryption) return null;
    try {
      return (await encryption.decrypt(value)) ?? null;
    } catch {
      return null;
    }
  };
  return {
    id: user.id,
    username: user.username ?? null,
    email: user.email ?? null,
    first_name: await decrypt(user.first_name_enc),
    last_name: await decrypt(user.last_name_enc),
  };
}
