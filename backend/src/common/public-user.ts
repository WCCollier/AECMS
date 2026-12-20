import type { EncryptionService } from '../encryption/encryption.service';

/**
 * What the public may see of a person on content they wrote (an author, a
 * commenter, an uploader): an id, a username and a display name. Never the
 * email address and never the encrypted columns.
 */
export const PUBLIC_USER_SELECT = {
  id: true,
  username: true,
  first_name_enc: true,
  last_name_enc: true,
} as const;

/** Same as PUBLIC_USER_SELECT plus the email, for responses only backstage users can reach. */
export const BACKSTAGE_USER_SELECT = { ...PUBLIC_USER_SELECT, email: true } as const;

export interface PublicUser {
  id: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  /** Present only when the caller asked for it (backstage-only responses). */
  email?: string;
}

type UserRow = {
  id: string;
  email?: string | null;
  username?: string | null;
  first_name_enc?: string | null;
  last_name_enc?: string | null;
};

/** Turn a row selected with PUBLIC_USER_SELECT into the public shape, decrypting the name. */
export async function toPublicUser(
  user: UserRow | null | undefined,
  encryption?: Pick<EncryptionService, 'decrypt'>,
  opts: { includeEmail?: boolean } = {},
): Promise<PublicUser | null> {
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
    first_name: await decrypt(user.first_name_enc),
    last_name: await decrypt(user.last_name_enc),
    ...(opts.includeEmail && user.email ? { email: user.email } : {}),
  };
}
