import { readFileSync } from 'fs';
import { join } from 'path';
import { ArticlesService } from '../articles/articles.service';
import { CommentsService } from '../comments/comments.service';
import { MediaService } from '../media/media.service';
import { ProductsService } from '../products/products.service';
import { PUBLIC_USER_SELECT, toPublicUser } from './public-user';

/**
 * Privacy: what an anonymous visitor (or any logged-in member) can read about
 * a person must be an id, username and display name. Never the email address
 * or the encrypted name columns.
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

/** Fails if the private fields appear anywhere in the response, however deeply nested. */
function expectNoPrivateFields(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain('author@example.com');
  expect(text).not.toContain('"email"');
  expect(text).not.toContain('first_name_enc');
  expect(text).not.toContain('last_name_enc');
  expect(text).not.toContain('ENC-first');
}

describe('toPublicUser', () => {
  it('keeps id, username and decrypted display name only', async () => {
    const out = await toPublicUser(row, encryption);
    expect(out).toEqual({ id: 'u1', username: 'writer', first_name: 'Ada', last_name: 'Lovelace' });
    expectNoPrivateFields(out);
  });

  it('adds the email only when asked (backstage responses)', async () => {
    expect((await toPublicUser(row, encryption, { includeEmail: true }))?.email).toBe('author@example.com');
  });

  it('never selects the email or ciphertext-free fields for public queries', () => {
    expect(Object.keys(PUBLIC_USER_SELECT)).not.toContain('email');
  });

  it('returns names as null when they cannot be decrypted', async () => {
    const broken: any = { decrypt: jest.fn().mockRejectedValue(new Error('bad key')) };
    expect(await toPublicUser(row, broken)).toEqual({ id: 'u1', username: 'writer', first_name: null, last_name: null });
    expect(await toPublicUser(row)).toEqual({ id: 'u1', username: 'writer', first_name: null, last_name: null });
    expect(await toPublicUser(null, encryption)).toBeNull();
  });
});

describe('public article responses', () => {
  const article = {
    id: 'a1', slug: 's', title: 'T', status: 'published', visibility: 'public', author_id: 'u1',
    author: row, media: [], tags: [], _count: { comments: 0, versions: 0 },
  };
  const prisma: any = { article: { findFirst: jest.fn().mockResolvedValue(article), findMany: jest.fn().mockResolvedValue([article]), count: jest.fn().mockResolvedValue(1) } };
  const storage: any = { getUrl: jest.fn() };
  const service = new ArticlesService(prisma, {} as any, {} as any, {} as any, storage, encryption);

  it('findBySlug exposes a safe author', async () => {
    const out: any = await service.findBySlug('s');
    expect(out.author).toEqual({ id: 'u1', username: 'writer', first_name: 'Ada', last_name: 'Lovelace' });
    expectNoPrivateFields(out);
  });

  it('findAll exposes a safe author on every item', async () => {
    const out: any = await service.findAll({} as any);
    expectNoPrivateFields(out);
    expect(out.data[0].author.first_name).toBe('Ada');
  });

  it('does not ask the database for the email', async () => {
    await service.findBySlug('s');
    const include = prisma.article.findFirst.mock.calls.at(-1)[0].include;
    expect(include.author.select).toEqual(PUBLIC_USER_SELECT);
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
  const service = new ProductsService(prisma, {} as any, {} as any, {} as any, storage, encryption);

  it('exposes a safe author', async () => {
    const out: any = await service.findBySlug('s');
    expect(out.author.first_name).toBe('Ada');
    expectNoPrivateFields(out);
    const list = await service.findAll({} as any);
    expectNoPrivateFields(list);
  });

  it('does not ask the database for the email', async () => {
    await service.findBySlug('s');
    const include = prisma.product.findUnique.mock.calls.at(-1)[0].include;
    expect(include.author.select).toEqual(PUBLIC_USER_SELECT);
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

  it('article comments and nested replies carry no email or ciphertext', async () => {
    const out: any = await service.findByArticle('a1');
    expectNoPrivateFields(out);
    expect(out.data[0].user.first_name).toBe('Ada');
    expect(out.data[0].replies[0].user.username).toBe('writer');
  });

  it('product reviews, single comments and a member\'s own list carry none either', async () => {
    expectNoPrivateFields(await service.findByProduct('p1'));
    expectNoPrivateFields(await service.findById('c1'));
    expectNoPrivateFields(await service.findByUser('u1'));
  });

  it('moderation lists (comment.view.all) still show the email to moderators', async () => {
    const out: any = await service.findAll({} as any);
    expect(out.data[0].user.email).toBe('author@example.com');
    expect(JSON.stringify(out)).not.toContain('first_name_enc');
  });
});

describe('media responses', () => {
  const media = { id: 'm1', file_path: 'x.png', uploader: row, _count: { article_media: 0, product_media: 0, page_media: 0 } };
  const prisma: any = { media: { findUnique: jest.fn().mockResolvedValue(media), findMany: jest.fn().mockResolvedValue([media]), count: jest.fn().mockResolvedValue(1) } };
  const storage: any = { getUrl: jest.fn().mockResolvedValue('https://cdn/x.png') };
  const service = new MediaService(prisma, {} as any, storage, encryption);

  it('shows the uploader as a public user only', async () => {
    expectNoPrivateFields(await service.findOne('m1'));
    expectNoPrivateFields(await service.findAll({} as any));
  });
});

describe('source guard', () => {
  // A hand-written select of the private columns in a public-facing service is how this leak started.
  it.each(['articles/articles.service.ts', 'products/products.service.ts', 'media/media.service.ts', 'comments/comments.service.ts'])(
    '%s never selects email or encrypted names directly',
    (file) => {
      const src = readFileSync(join(__dirname, '..', file), 'utf8');
      expect(src).not.toMatch(/email:\s*true/);
      expect(src).not.toMatch(/first_name_enc:\s*true/);
    },
  );
});
