import { readFileSync } from 'fs';
import { join } from 'path';
import { ArticlesService } from '../articles/articles.service';
import { CommentsService } from '../comments/comments.service';
import { MediaService } from '../media/media.service';
import { ProductsService } from '../products/products.service';
import { MODERATOR_USER_SELECT, PUBLIC_USER_SELECT, toModeratorUser, toPublicUser } from './public-user';

/**
 * Privacy: what an anonymous visitor (or any logged-in member) can read about
 * a person on content they wrote is an id and a username. Nothing else: no
 * email, no real name, no encrypted columns.
 */

const row = {
  id: 'u1',
  email: 'author@example.com',
  username: 'writer',
  first_name_enc: 'ENC-first',
  last_name_enc: 'ENC-last',
};
const NAMES: Record<string, string> = { 'ENC-first': 'Ada', 'ENC-last': 'Lovelace' };
const encryption: any = { decrypt: jest.fn(async (v: string) => NAMES[v] ?? null) };

const PUBLIC_SHAPE = { id: 'u1', username: 'writer' };

/** Fails if any private field or value appears anywhere in the response, however deeply nested. */
function expectNoPrivateData(value: unknown) {
  const text = JSON.stringify(value);
  for (const forbidden of ['author@example.com', '"email"', 'first_name', 'last_name', 'ENC-first', 'ENC-last', 'Ada', 'Lovelace']) {
    expect(text).not.toContain(forbidden);
  }
}

/** Every user-ish object under these keys must be exactly { id, username }. */
function expectUsersAreIdAndUsername(value: any) {
  const users: any[] = [];
  const walk = (v: any) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === 'object') {
      for (const [k, child] of Object.entries(v)) {
        if (['author', 'user', 'uploader'].includes(k) && child) users.push(child);
        walk(child);
      }
    }
  };
  walk(value);
  expect(users.length).toBeGreaterThan(0);
  for (const u of users) expect(u).toEqual(PUBLIC_SHAPE);
}

describe('toPublicUser', () => {
  it('returns only id and username, whatever the row holds', () => {
    expect(toPublicUser(row)).toEqual(PUBLIC_SHAPE);
    expectNoPrivateData(toPublicUser(row));
  });

  it('copes with a missing username and a missing user', () => {
    expect(toPublicUser({ id: 'u2' })).toEqual({ id: 'u2', username: null });
    expect(toPublicUser(null)).toBeNull();
  });

  it('the public select asks the database for id and username only', () => {
    expect(Object.keys(PUBLIC_USER_SELECT).sort()).toEqual(['id', 'username']);
  });
});

describe('toModeratorUser (comment moderation only)', () => {
  it('adds email and decrypted real name', async () => {
    expect(await toModeratorUser(row, encryption)).toEqual({
      id: 'u1', username: 'writer', email: 'author@example.com', first_name: 'Ada', last_name: 'Lovelace',
    });
    expect(Object.keys(MODERATOR_USER_SELECT)).toEqual(expect.arrayContaining(['email', 'first_name_enc', 'last_name_enc']));
  });

  it('survives a decryption failure', async () => {
    const broken: any = { decrypt: jest.fn().mockRejectedValue(new Error('bad key')) };
    expect(await toModeratorUser(row, broken)).toMatchObject({ first_name: null, last_name: null, email: 'author@example.com' });
  });
});

describe('public article responses', () => {
  const article = {
    id: 'a1', slug: 's', title: 'T', status: 'published', visibility: 'public', author_id: 'u1',
    author: row, media: [], tags: [], _count: { comments: 0, versions: 0 },
  };
  const prisma: any = { article: { findFirst: jest.fn().mockResolvedValue(article), findMany: jest.fn().mockResolvedValue([article]), count: jest.fn().mockResolvedValue(1) } };
  const storage: any = { getUrl: jest.fn() };
  const service = new ArticlesService(prisma, {} as any, {} as any, {} as any, storage);

  it('findBySlug exposes the author as id + username only', async () => {
    const out: any = await service.findBySlug('s');
    expect(out.author).toEqual(PUBLIC_SHAPE);
    expectNoPrivateData(out);
  });

  it('findAll does the same for every item', async () => {
    const out: any = await service.findAll({} as any);
    expectUsersAreIdAndUsername(out);
    expectNoPrivateData(out);
  });

  it('does not ask the database for anything more', async () => {
    await service.findBySlug('s');
    expect(prisma.article.findFirst.mock.calls.at(-1)[0].include.author.select).toEqual(PUBLIC_USER_SELECT);
  });
});

describe('public product responses', () => {
  const product = {
    id: 'p1', slug: 's', title: 'T', status: 'published', visibility: 'public', author_id: 'u1',
    price: '9.50', author: row, media: [], tags: [], _count: { comments: 0 },
  };
  const prisma: any = {
    product: { findUnique: jest.fn().mockResolvedValue(product), findFirst: jest.fn().mockResolvedValue(product), findMany: jest.fn().mockResolvedValue([product]), count: jest.fn().mockResolvedValue(1) },
    commentRating: { aggregate: jest.fn().mockResolvedValue({ _avg: { value: null }, _count: { _all: 0 } }), findMany: jest.fn().mockResolvedValue([]) },
    comment: { aggregate: jest.fn().mockResolvedValue({ _avg: { value: null } }), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
  };
  const storage: any = { getUrl: jest.fn() };
  const service = new ProductsService(prisma, {} as any, {} as any, {} as any, storage);

  it('exposes the author as id + username only', async () => {
    const one: any = await service.findBySlug('s');
    expect(one.author).toEqual(PUBLIC_SHAPE);
    expectNoPrivateData(one);
    expectNoPrivateData(await service.findAll({} as any));
  });

  it('does not ask the database for anything more', async () => {
    await service.findBySlug('s');
    expect(prisma.product.findUnique.mock.calls.at(-1)[0].include.author.select).toEqual(PUBLIC_USER_SELECT);
  });
});

describe('public comment responses', () => {
  const reply = { id: 'c2', parent_id: 'c1', user: row, ratings: [], created_at: new Date() };
  const comment = { id: 'c1', article_id: 'a1', user: row, ratings: [], replies: [reply], created_at: new Date(), deleted_at: null };
  const prisma: any = {
    article: { findUnique: jest.fn().mockResolvedValue({ id: 'a1' }) },
    product: { findUnique: jest.fn().mockResolvedValue({ id: 'p1', deleted_at: null }) },
    comment: { findMany: jest.fn().mockResolvedValue([comment]), count: jest.fn().mockResolvedValue(1), findUnique: jest.fn().mockResolvedValue(comment) },
  };
  const service = new CommentsService(prisma, {} as any, {} as any, {} as any, encryption);

  it('article comments and nested replies carry id + username only', async () => {
    const out: any = await service.findByArticle('a1');
    expectUsersAreIdAndUsername(out);
    expect(out.data[0].replies[0].user).toEqual(PUBLIC_SHAPE);
    expectNoPrivateData(out);
  });

  it('product reviews, single comments and a member\'s own list do too', async () => {
    for (const out of [await service.findByProduct('p1'), await service.findById('c1'), await service.findByUser('u1')]) {
      expectUsersAreIdAndUsername(out);
      expectNoPrivateData(out);
    }
  });

  it('public queries select only id and username', async () => {
    await service.findByArticle('a1');
    const include = prisma.comment.findMany.mock.calls.at(-1)[0].include;
    expect(include.user.select).toEqual(PUBLIC_USER_SELECT);
    expect(include.replies.include.user.select).toEqual(PUBLIC_USER_SELECT);
  });

  it('moderation lists (comment.view.all) still show email and real name to moderators', async () => {
    const out: any = await service.findAll({} as any);
    expect(out.data[0].user).toEqual({ id: 'u1', username: 'writer', email: 'author@example.com', first_name: 'Ada', last_name: 'Lovelace' });
    expect(prisma.comment.findMany.mock.calls.at(-1)[0].include.user.select).toEqual(MODERATOR_USER_SELECT);
    expect(JSON.stringify(out)).not.toContain('first_name_enc');
  });
});

describe('media responses', () => {
  const media = { id: 'm1', file_path: 'x.png', uploader: row, _count: { article_media: 0, product_media: 0, page_media: 0 } };
  const prisma: any = { media: { findUnique: jest.fn().mockResolvedValue(media), findMany: jest.fn().mockResolvedValue([media]), count: jest.fn().mockResolvedValue(1) } };
  const storage: any = { getUrl: jest.fn().mockResolvedValue('https://cdn/x.png') };
  const service = new MediaService(prisma, {} as any, storage);

  it('shows the uploader as id + username only', async () => {
    const one: any = await service.findOne('m1');
    expect(one.uploader).toEqual(PUBLIC_SHAPE);
    expectNoPrivateData(one);
    expectNoPrivateData(await service.findAll({} as any));
  });
});

describe('source guard', () => {
  // A hand-written select of the private columns in a public-facing service is how this leak started.
  it.each(['articles/articles.service.ts', 'products/products.service.ts', 'media/media.service.ts'])(
    '%s never selects email or encrypted names',
    (file) => {
      const src = readFileSync(join(__dirname, '..', file), 'utf8');
      expect(src).not.toMatch(/email:\s*true/);
      expect(src).not.toMatch(/first_name_enc|last_name_enc/);
    },
  );

  it('comments.service selects those columns only through the moderator select', () => {
    const src = readFileSync(join(__dirname, '..', 'comments/comments.service.ts'), 'utf8');
    expect(src).not.toMatch(/email:\s*true/);
    expect(src).not.toMatch(/first_name_enc:\s*true/);
  });
});
