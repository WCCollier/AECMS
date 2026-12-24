/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- mock-heavy spec: collaborators are hand-built `any` mocks */
import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  HttpException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { DEVICE_LINK_TTL_MS, DeviceLinksService } from './device-links.service';

type Row = {
  reader_id?: string | null;
  id: string;
  user_id: string;
  digital_file_id: string;
  token_hash: string;
  expires_at: Date;
  consumed_at: Date | null;
  superseded_at: Date | null;
};

/** In-memory stand-in for the digital_delivery_links table, with real compare-and-set semantics. */
function makeStore() {
  const rows: Row[] = [];
  let seq = 0;
  const matches = (r: Row, where: any) =>
    (where.id === undefined || r.id === where.id) &&
    (where.user_id === undefined || r.user_id === where.user_id) &&
    (where.digital_file_id === undefined ||
      r.digital_file_id === where.digital_file_id) &&
    (where.consumed_at === undefined || r.consumed_at === where.consumed_at) &&
    (where.superseded_at === undefined ||
      r.superseded_at === where.superseded_at) &&
    (where.expires_at?.gt === undefined || r.expires_at > where.expires_at.gt);
  return {
    rows,
    digitalDeliveryLink: {
      create: jest.fn(async ({ data }: any) => {
        const row: Row = {
          id: `l${++seq}`,
          consumed_at: null,
          superseded_at: null,
          ...data,
        };
        rows.push(row);
        return row;
      }),
      findUnique: jest.fn(
        async ({ where }: any) =>
          rows.find((r) => r.token_hash === where.token_hash) ?? null,
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    digitalProductFile: {
      findUnique: jest.fn(async () => ({
        id: 'f1',
        format: 'epub',
        product: { title: 'Test Book' },
      })),
    },
  };
}

describe('DeviceLinksService', () => {
  const file = {
    id: 'f1',
    format: 'epub',
    file_id: 'p/f.epub',
    personalization_enabled: false,
    product: { title: 'Test Book' },
  };
  const target = {
    userId: 'u1',
    productId: 'p1',
    productCap: null,
    fileId: 'f1',
    format: 'epub',
    channel: 'device_link',
  };
  const built = {
    buffer: Buffer.from('epub'),
    filename: 'Test Book.epub',
    contentType: 'application/epub+zip',
  };
  let store: ReturnType<typeof makeStore>;
  let digitalProducts: any;
  let verification: any;
  let log: any;
  let svc: DeviceLinksService;

  const tokenFromUrl = (url: string) => url.split('/get/')[1];

  beforeEach(() => {
    store = makeStore();
    digitalProducts = {
      gateDelivery: jest.fn().mockResolvedValue({
        file,
        product: { id: 'p1' },
        entitlement: { order_id: 'o1', granted_at: new Date() },
        target,
      }),
      buildMemberFile: jest.fn().mockResolvedValue(built),
    };
    log = { record: jest.fn() };
    const config: any = {
      get: jest.fn().mockReturnValue('https://shop.example/'),
    };
    verification = { onLinkRedeemed: jest.fn().mockResolvedValue(undefined) };
    svc = new DeviceLinksService(
      store as any,
      digitalProducts,
      log,
      config,
      verification,
    );
  });

  describe('reader id (FR-021 verification)', () => {
    it('records the reader on the link; a missing reader stays null (old clients)', async () => {
      await svc.mint('u1', 'f1', {}, 'kobo');
      await svc.mint('u1', 'f2');
      expect(store.rows[0].reader_id).toBe('kobo');
      expect(store.rows[1].reader_id).toBeNull();
    });

    it('rejects an unknown reader id before touching the gate or the table', async () => {
      await expect(svc.mint('u1', 'f1', {}, 'toaster')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(digitalProducts.gateDelivery).not.toHaveBeenCalled();
      expect(store.rows).toHaveLength(0);
    });

    it('hands the consumed link to the verification service exactly once, only on success', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1', {}, 'boox')).url);
      await svc.redeem(token);
      expect(verification.onLinkRedeemed).toHaveBeenCalledTimes(1);
      expect(verification.onLinkRedeemed).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: 'u1', reader_id: 'boox' }),
      );

      await expect(svc.redeem(token)).rejects.toBeInstanceOf(GoneException);
      expect(verification.onLinkRedeemed).toHaveBeenCalledTimes(1);
    });

    it('a refused redeem (gate) never reaches verification', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1', {}, 'boox')).url);
      digitalProducts.gateDelivery.mockRejectedValueOnce(
        new ForbiddenException('no'),
      );
      await expect(svc.redeem(token)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(verification.onLinkRedeemed).not.toHaveBeenCalled();
    });
  });

  describe('mint (owner only, through the gate)', () => {
    it('gates on the OWNER with channel device_link and returns a one-time URL', async () => {
      const res = await svc.mint('u1', 'f1', { ip: '1.2.3.4' });

      expect(digitalProducts.gateDelivery).toHaveBeenCalledWith(
        'u1',
        'f1',
        'device_link',
        { ip: '1.2.3.4' },
      );
      expect(res.url).toMatch(
        /^https:\/\/shop\.example\/get\/[A-Za-z0-9_-]{32}$/,
      );
      expect(res.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        DEVICE_LINK_TTL_MS,
      );
      expect(res.expiresAt.getTime() - Date.now()).toBeGreaterThan(
        DEVICE_LINK_TTL_MS - 5000,
      );
      expect(DEVICE_LINK_TTL_MS).toBeLessThanOrEqual(15 * 60 * 1000);
    });

    it('a user without entitlement cannot mint (gate refuses, nothing stored)', async () => {
      digitalProducts.gateDelivery.mockRejectedValue(
        new ForbiddenException('You do not have access to this title'),
      );

      await expect(svc.mint('intruder', 'f1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(store.rows).toHaveLength(0);
    });

    it('is refused when the daily rate limit is hit', async () => {
      digitalProducts.gateDelivery.mockRejectedValue(
        new HttpException('limit', 429),
      );
      await expect(svc.mint('u1', 'f1')).rejects.toMatchObject({ status: 429 });
      expect(store.rows).toHaveLength(0);
    });

    it('stores only the SHA-256 hash, never the token', async () => {
      const { url } = await svc.mint('u1', 'f1');
      const token = tokenFromUrl(url);

      expect(store.rows).toHaveLength(1);
      expect(store.rows[0].token_hash).toBe(
        crypto.createHash('sha256').update(token).digest('hex'),
      );
      expect(JSON.stringify(store.rows)).not.toContain(token);
    });

    it('supersedes the owner’s earlier unused link for the same file', async () => {
      const first = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      const second = tokenFromUrl((await svc.mint('u1', 'f1')).url);

      await expect(svc.describe(first)).rejects.toThrow(GoneException);
      await expect(svc.describe(second)).resolves.toMatchObject({
        productName: 'Test Book',
      });
    });
  });

  describe('describe (GET landing)', () => {
    it('is read-only: does not consume, gate, build or log', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      digitalProducts.gateDelivery.mockClear();

      await svc.describe(token);
      await svc.describe(token);
      await svc.describe(token);

      expect(store.rows[0].consumed_at).toBeNull();
      expect(digitalProducts.gateDelivery).not.toHaveBeenCalled();
      expect(digitalProducts.buildMemberFile).not.toHaveBeenCalled();
      expect(log.record).not.toHaveBeenCalled();
      // and the link still redeems afterwards
      await expect(svc.redeem(token)).resolves.toBeDefined();
    });

    it('returns the same generic 410 for unknown, expired, consumed and superseded links', async () => {
      await expect(svc.describe('nope')).rejects.toThrow(GoneException);

      const expired = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      store.rows[store.rows.length - 1].expires_at = new Date(
        Date.now() - 1000,
      );
      await expect(svc.describe(expired)).rejects.toThrow(GoneException);

      const used = tokenFromUrl((await svc.mint('u1', 'f2')).url);
      await svc.redeem(used);
      await expect(svc.describe(used)).rejects.toThrow(GoneException);
    });
  });

  describe('redeem (POST)', () => {
    it('releases the file once, logs success on channel device_link, re-gating for the owner', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      digitalProducts.gateDelivery.mockClear();

      const res = await svc.redeem(token, { ip: '9.9.9.9' });

      expect(res).toBe(built);
      expect(digitalProducts.gateDelivery).toHaveBeenCalledWith(
        'u1',
        'f1',
        'device_link',
        { ip: '9.9.9.9' },
      );
      expect(digitalProducts.buildMemberFile).toHaveBeenCalledWith(
        'u1',
        expect.anything(),
        expect.anything(),
      );
      expect(log.record).toHaveBeenCalledWith(target, true, null, {
        ip: '9.9.9.9',
      });
      expect(store.rows[0].consumed_at).toBeInstanceOf(Date);
    });

    it('is single-use: a second redeem is 410', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      await svc.redeem(token);
      await expect(svc.redeem(token)).rejects.toThrow(GoneException);
    });

    it('under concurrency exactly one of N simultaneous redeems succeeds and logs one success', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () => svc.redeem(token)),
      );

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const failures = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(failures).toHaveLength(5);
      failures.forEach((f) => expect(f.reason).toBeInstanceOf(GoneException));
      expect(
        log.record.mock.calls.filter((c: any[]) => c[1] === true),
      ).toHaveLength(1);
    });

    it('an expired link cannot be redeemed (410) and nothing is built', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      store.rows[0].expires_at = new Date(Date.now() - 1);

      await expect(svc.redeem(token)).rejects.toThrow(GoneException);
      expect(digitalProducts.buildMemberFile).not.toHaveBeenCalled();
    });

    it('a link that expires between the check and the consume is still refused (atomic guard)', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      digitalProducts.buildMemberFile.mockImplementation(async () => {
        store.rows[0].expires_at = new Date(Date.now() - 1);
        return built;
      });

      await expect(svc.redeem(token)).rejects.toThrow(GoneException);
      expect(log.record).not.toHaveBeenCalledWith(
        target,
        true,
        null,
        expect.anything(),
      );
    });

    it('refused by the gate (revoked entitlement / rate limit / cap): link stays unused, nothing released', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      digitalProducts.gateDelivery.mockRejectedValue(
        new HttpException('daily limit', 429),
      );

      await expect(svc.redeem(token)).rejects.toMatchObject({ status: 429 });
      expect(store.rows[0].consumed_at).toBeNull();
      expect(digitalProducts.buildMemberFile).not.toHaveBeenCalled();
    });

    it('a build failure logs delivery_failed and does not spend the link', async () => {
      const token = tokenFromUrl((await svc.mint('u1', 'f1')).url);
      digitalProducts.buildMemberFile.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(svc.redeem(token)).rejects.toThrow('storage down');
      expect(log.record).toHaveBeenCalledWith(
        target,
        false,
        'delivery_failed',
        {},
      );
      expect(store.rows[0].consumed_at).toBeNull();
    });

    it('rejects unknown tokens with 410 without touching the gate', async () => {
      await expect(svc.redeem('does-not-exist')).rejects.toThrow(GoneException);
      expect(digitalProducts.gateDelivery).not.toHaveBeenCalled();
    });
  });
});
