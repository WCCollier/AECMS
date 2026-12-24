/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- mock-heavy spec: Prisma is an in-memory fake */
import { GoneException, NotFoundException } from '@nestjs/common';
import {
  CONFIRMATION_TTL_MS,
  DeviceLinkVerificationService,
  MAX_CONFIRMATION_EMAILS_PER_DAY,
} from './device-link-verification.service';
import { DEVICE_LINK_METHOD_IDS } from './device-link-methods';

type Conf = {
  id: string;
  delivery_link_id: string;
  user_id: string;
  digital_file_id: string;
  reader_id: string;
  token_hash: string | null;
  expires_at: Date;
  answer: string | null;
  answered_at: Date | null;
  answered_via: string | null;
  email_sent_at: Date | null;
  created_at: Date;
};
type Status = {
  reader_id: string;
  verified_at: Date | null;
  verified_by_confirmation_id: string | null;
  reset_at: Date | null;
  reset_by_user_id: string | null;
};

const p2002 = () => Object.assign(new Error('unique'), { code: 'P2002' });

/** In-memory stand-in for the three tables, with real compare-and-set and unique-key behaviour. */
function makePrisma() {
  const confs: Conf[] = [];
  const statuses: Status[] = [];
  let seq = 0;
  const matchConf = (r: Conf, w: any) =>
    (w.id === undefined || r.id === w.id) &&
    (w.user_id === undefined || r.user_id === w.user_id) &&
    (w.reader_id === undefined || r.reader_id === w.reader_id) &&
    (w.answered_at?.gte === undefined ||
      (r.answered_at !== null && r.answered_at >= w.answered_at.gte)) &&
    (w.answer === undefined ||
      (w.answer === null
        ? r.answer === null
        : w.answer?.not === null
          ? r.answer !== null
          : r.answer === w.answer)) &&
    (w.expires_at?.gt === undefined || r.expires_at > w.expires_at.gt) &&
    (w.email_sent_at?.gt === undefined ||
      (r.email_sent_at !== null && r.email_sent_at > w.email_sent_at.gt));

  return {
    confs,
    statuses,
    deviceLinkConfirmation: {
      create: jest.fn(async ({ data }: any) => {
        if (confs.some((c) => c.delivery_link_id === data.delivery_link_id))
          throw p2002();
        const row: Conf = {
          id: `c${++seq}`,
          token_hash: null,
          answer: null,
          answered_at: null,
          answered_via: null,
          email_sent_at: null,
          created_at: new Date(Date.now() + seq),
          ...data,
        };
        confs.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = confs.find((c) => c.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        return (
          confs.find(
            (c) =>
              (where.id !== undefined && c.id === where.id) ||
              (where.token_hash !== undefined &&
                c.token_hash === where.token_hash),
          ) ?? null
        );
      }),
      findMany: jest.fn(async ({ where = {}, take }: any = {}) =>
        confs
          .filter((c) => matchConf(c, where))
          .sort(
            (a, b) =>
              +(b.answered_at ?? b.created_at) -
              +(a.answered_at ?? a.created_at),
          )
          .slice(0, take ?? 1000),
      ),
      count: jest.fn(
        async ({ where }: any) =>
          confs.filter((c) => matchConf(c, where)).length,
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = confs.filter((c) => matchConf(c, where));
        hit.forEach((c) => Object.assign(c, data));
        return { count: hit.length };
      }),
      groupBy: jest.fn(async ({ by, where }: any) => {
        const out = new Map<string, any>();
        confs
          .filter(
            (c) =>
              matchConf(c, where) &&
              (where.answer?.not === null ? c.answer !== null : true),
          )
          .filter((c) =>
            where.answered_at?.gte
              ? c.answered_at! >= where.answered_at.gte
              : true,
          )
          .forEach((c) => {
            const key = by.map((k: string) => (c as any)[k]).join('|');
            const cur =
              out.get(key) ??
              Object.fromEntries(by.map((k: string) => [k, (c as any)[k]]));
            cur._count = { _all: (cur._count?._all ?? 0) + 1 };
            out.set(key, cur);
          });
        return [...out.values()];
      }),
    },
    deviceLinkMethodStatus: {
      findMany: jest.fn(async ({ where }: any = {}) =>
        statuses.filter((s) =>
          where?.verified_at?.not === null ? s.verified_at !== null : true,
        ),
      ),
      findUnique: jest.fn(
        async ({ where }: any) =>
          statuses.find((s) => s.reader_id === where.reader_id) ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        if (statuses.some((s) => s.reader_id === data.reader_id)) throw p2002();
        statuses.push({
          reset_at: null,
          reset_by_user_id: null,
          verified_by_confirmation_id: null,
          verified_at: null,
          ...data,
        });
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = statuses.filter(
          (s) =>
            s.reader_id === where.reader_id &&
            (where.verified_at === null
              ? s.verified_at === null
              : where.verified_at?.not === null
                ? s.verified_at !== null
                : true),
        );
        hit.forEach((s) => Object.assign(s, data));
        return { count: hit.length };
      }),
    },
    user: {
      findUnique: jest.fn(async () => ({ email: 'member@example.com' })),
      findMany: jest.fn(async () => [
        { email: 'owner@example.com' },
        { email: 'admin@example.com' },
      ]),
    },
    capability: { findUnique: jest.fn(async () => ({ id: 'cap1' })) },
    roleCapability: {
      findMany: jest.fn(async () => [{ role_name: 'admin' }]),
    },
    userCapability: { findMany: jest.fn(async () => []) },
    digitalProductFile: {
      findUnique: jest.fn(async () => ({
        format: 'epub',
        product: { title: 'Test Book' },
      })),
      findMany: jest.fn(async ({ where }: any) =>
        (where.id.in as string[]).map((id) => ({
          id,
          format: 'epub',
          product: { title: 'Test Book' },
        })),
      ),
    },
  };
}

describe('DeviceLinkVerificationService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let audit: { log: jest.Mock };
  let email: { send: jest.Mock };
  let svc: DeviceLinkVerificationService;

  const link = (
    over: Partial<{
      id: string;
      user_id: string;
      reader_id: string | null;
    }> = {},
  ) => ({
    id: 'link1',
    user_id: 'u1',
    digital_file_id: 'f1',
    reader_id: 'kobo' as string | null,
    ...over,
  });
  const tokenFromEmail = () => {
    const text: string = email.send.mock.calls.at(-1)[0].text;
    return /\/confirm-delivery\/([A-Za-z0-9_-]+)/.exec(text)![1];
  };
  const verifiedIds = async () =>
    Object.entries(await svc.getPublicStatus())
      .filter(([, v]) => v)
      .map(([k]) => k);

  beforeEach(() => {
    prisma = makePrisma();
    audit = { log: jest.fn() };
    email = { send: jest.fn().mockResolvedValue({ success: true }) };
    const config: any = {
      get: jest.fn().mockReturnValue('https://shop.example/'),
    };
    svc = new DeviceLinkVerificationService(
      prisma as any,
      audit as any,
      config,
      email as any,
    );
  });

  describe('creating a confirmation (only for a consumed link, unverified method)', () => {
    it('creates one row and emails a landing link; only the token HASH is stored', async () => {
      await svc.onLinkRedeemed(link());

      expect(prisma.confs).toHaveLength(1);
      const row = prisma.confs[0];
      expect(row).toMatchObject({
        user_id: 'u1',
        reader_id: 'kobo',
        delivery_link_id: 'link1',
        answer: null,
      });
      expect(row.expires_at.getTime() - Date.now()).toBeLessThanOrEqual(
        CONFIRMATION_TTL_MS,
      );
      expect(row.email_sent_at).not.toBeNull();

      const sent = email.send.mock.calls[0][0];
      expect(sent.to).toBe('member@example.com');
      const token = tokenFromEmail();
      expect(sent.text).toContain(
        `https://shop.example/confirm-delivery/${token}`,
      );
      expect(token.length).toBeGreaterThanOrEqual(32);
      expect(row.token_hash).toBe(
        DeviceLinkVerificationService.hashToken(token),
      );
      expect(JSON.stringify(row)).not.toContain(token);
    });

    it('does nothing for a link without a reader (older client) or with an unknown reader', async () => {
      await svc.onLinkRedeemed(link({ reader_id: null }));
      await svc.onLinkRedeemed(link({ id: 'l2', reader_id: 'toaster' }));
      expect(prisma.confs).toHaveLength(0);
      expect(email.send).not.toHaveBeenCalled();
    });

    it('does nothing once the method is verified', async () => {
      prisma.statuses.push({
        reader_id: 'kobo',
        verified_at: new Date(),
        verified_by_confirmation_id: 'x',
        reset_at: null,
        reset_by_user_id: null,
      });
      await svc.onLinkRedeemed(link());
      expect(prisma.confs).toHaveLength(0);
      expect(email.send).not.toHaveBeenCalled();
    });

    it('one link → at most one confirmation (a repeat call is a no-op)', async () => {
      await svc.onLinkRedeemed(link());
      await svc.onLinkRedeemed(link());
      expect(prisma.confs).toHaveLength(1);
      expect(email.send).toHaveBeenCalledTimes(1);
    });

    it('caps emails per member per day but still creates the in-app prompt', async () => {
      for (let i = 0; i < MAX_CONFIRMATION_EMAILS_PER_DAY + 2; i++) {
        await svc.onLinkRedeemed(link({ id: `l${i}` }));
      }
      expect(email.send).toHaveBeenCalledTimes(MAX_CONFIRMATION_EMAILS_PER_DAY);
      expect(prisma.confs).toHaveLength(MAX_CONFIRMATION_EMAILS_PER_DAY + 2);
      expect(prisma.confs.at(-1)!.token_hash).toBeNull();
    });

    it('never throws: a mail failure or a database error cannot affect the delivery', async () => {
      email.send.mockRejectedValue(new Error('smtp down'));
      await expect(svc.onLinkRedeemed(link())).resolves.toBeUndefined();
      expect(prisma.confs[0].email_sent_at).toBeNull();

      prisma.deviceLinkMethodStatus.findUnique.mockRejectedValueOnce(
        new Error('db'),
      );
      await expect(
        svc.onLinkRedeemed(link({ id: 'l2' })),
      ).resolves.toBeUndefined();
    });
  });

  describe('answering in the app (authenticated)', () => {
    beforeEach(async () => {
      await svc.onLinkRedeemed(link());
    });
    const id = () => prisma.confs[0].id;

    it('the first "yes" verifies the method and is audited', async () => {
      expect(await verifiedIds()).toEqual([]);
      await svc.answerInApp('u1', id(), 'yes');

      expect(await verifiedIds()).toEqual(['kobo']);
      expect(prisma.confs[0]).toMatchObject({
        answer: 'yes',
        answered_via: 'in_app',
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'device_link.method_verified',
          resource_id: 'kobo',
          user_id: 'u1',
        }),
      );
    });

    it('"no" does not verify, is stored, and is audited for admins', async () => {
      await svc.answerInApp('u1', id(), 'no');

      expect(await verifiedIds()).toEqual([]);
      expect(prisma.confs[0].answer).toBe('no');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'device_link.confirmed_no',
          resource_id: 'kobo',
        }),
      );
      const overview = await svc.adminOverview();
      const kobo = overview.methods.find((m) => m.readerId === 'kobo')!;
      expect(kobo).toMatchObject({
        verified: false,
        no: 1,
        yes: 0,
        noLast30Days: 1,
      });
      expect(overview.history[0]).toMatchObject({
        readerId: 'kobo',
        answer: 'no',
        via: 'in_app',
      });
    });

    it('a second answer to the same link is rejected and changes nothing', async () => {
      await svc.answerInApp('u1', id(), 'no');
      await expect(svc.answerInApp('u1', id(), 'yes')).rejects.toBeInstanceOf(
        GoneException,
      );
      expect(prisma.confs[0].answer).toBe('no');
      expect(await verifiedIds()).toEqual([]);
    });

    it('two simultaneous answers: exactly one is recorded', async () => {
      const results = await Promise.allSettled([
        svc.answerInApp('u1', id(), 'yes'),
        svc.answerInApp('u1', id(), 'no'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    });

    it("another member cannot answer someone else's prompt (looks like a missing one)", async () => {
      await expect(
        svc.answerInApp('intruder', id(), 'yes'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.confs[0].answer).toBeNull();
      expect(await verifiedIds()).toEqual([]);
    });

    it('an unknown confirmation id cannot confirm anything', async () => {
      await expect(svc.answerInApp('u1', 'nope', 'yes')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(await verifiedIds()).toEqual([]);
    });

    it('an expired prompt cannot be answered', async () => {
      prisma.confs[0].expires_at = new Date(Date.now() - 1000);
      await expect(svc.answerInApp('u1', id(), 'yes')).rejects.toBeInstanceOf(
        GoneException,
      );
      expect(await verifiedIds()).toEqual([]);
    });

    it('later "yes" answers are kept as evidence but verify (and audit) only once', async () => {
      await svc.onLinkRedeemed(link({ id: 'link2', user_id: 'u2' }));
      await svc.answerInApp('u1', prisma.confs[0].id, 'yes');
      await svc.answerInApp('u2', prisma.confs[1].id, 'yes');

      expect(prisma.statuses[0].verified_by_confirmation_id).toBe(
        prisma.confs[0].id,
      );
      expect(
        audit.log.mock.calls.filter(
          ([e]) => e.event_type === 'device_link.method_verified',
        ),
      ).toHaveLength(1);
      expect(
        (await svc.adminOverview()).methods.find((m) => m.readerId === 'kobo')!
          .yes,
      ).toBe(2);
    });

    it('prompts list only own, open prompts for unverified methods', async () => {
      await svc.onLinkRedeemed(link({ id: 'link2', user_id: 'u2' }));
      const mine = await svc.listPrompts('u1');
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        readerId: 'kobo',
        readerLabel: 'Kobo',
        productName: 'Test Book',
      });
      expect(Object.keys(mine[0])).not.toContain('user_id');

      await svc.answerInApp('u2', prisma.confs[1].id, 'yes'); // verifies kobo
      expect(await svc.listPrompts('u1')).toEqual([]); // no longer needed
    });
  });

  describe('answering from the emailed link (token)', () => {
    let token: string;
    beforeEach(async () => {
      await svc.onLinkRedeemed(link());
      token = tokenFromEmail();
    });

    it('GET (describe) shows the question but records nothing', async () => {
      const meta = await svc.describeByToken(token);
      expect(meta).toMatchObject({
        productName: 'Test Book',
        readerLabel: 'Kobo',
      });
      expect(prisma.confs[0].answer).toBeNull();
      expect(prisma.deviceLinkConfirmation.updateMany).not.toHaveBeenCalled();
      expect(await verifiedIds()).toEqual([]);
      // and can be repeated (scanner prefetch) without using the link up
      await svc.describeByToken(token);
      await svc.answerByToken(token, 'yes');
      expect(await verifiedIds()).toEqual(['kobo']);
      expect(prisma.confs[0].answered_via).toBe('email');
    });

    it('the exposed landing data carries no member identifiers', async () => {
      const meta = JSON.stringify(await svc.describeByToken(token));
      expect(meta).not.toContain('u1');
      expect(meta).not.toContain('member@example.com');
    });

    it('a tampered or truncated token is rejected', async () => {
      const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
      await expect(svc.describeByToken(tampered)).rejects.toBeInstanceOf(
        GoneException,
      );
      await expect(svc.answerByToken(tampered, 'yes')).rejects.toBeInstanceOf(
        GoneException,
      );
      await expect(
        svc.answerByToken(token.slice(0, 10), 'yes'),
      ).rejects.toBeInstanceOf(GoneException);
      await expect(svc.answerByToken('', 'yes')).rejects.toBeInstanceOf(
        GoneException,
      );
      await expect(
        svc.answerByToken('x'.repeat(500), 'yes'),
      ).rejects.toBeInstanceOf(GoneException);
      expect(await verifiedIds()).toEqual([]);
    });

    it('an expired token is rejected', async () => {
      prisma.confs[0].expires_at = new Date(Date.now() - 1);
      await expect(svc.describeByToken(token)).rejects.toBeInstanceOf(
        GoneException,
      );
      await expect(svc.answerByToken(token, 'yes')).rejects.toBeInstanceOf(
        GoneException,
      );
      expect(await verifiedIds()).toEqual([]);
    });

    it('a token is single-use, also across channels', async () => {
      await svc.answerByToken(token, 'no');
      await expect(svc.answerByToken(token, 'yes')).rejects.toBeInstanceOf(
        GoneException,
      );
      await expect(svc.describeByToken(token)).rejects.toBeInstanceOf(
        GoneException,
      );
      await expect(
        svc.answerInApp('u1', prisma.confs[0].id, 'yes'),
      ).rejects.toBeInstanceOf(GoneException);
      expect(await verifiedIds()).toEqual([]);
    });

    it('a token never works for a different confirmation (bound to its own consumed link)', async () => {
      await svc.onLinkRedeemed(link({ id: 'link2', reader_id: 'boox' }));
      await svc.answerByToken(token, 'yes');
      expect(await verifiedIds()).toEqual(['kobo']);
      expect(prisma.confs[1].answer).toBeNull();
    });
  });

  describe('public status', () => {
    it('lists every known method as a boolean and nothing else', async () => {
      prisma.statuses.push({
        reader_id: 'boox',
        verified_at: new Date(),
        verified_by_confirmation_id: 'c9',
        reset_at: null,
        reset_by_user_id: null,
      });
      const status = await svc.getPublicStatus();
      expect(Object.keys(status).sort()).toEqual(
        [...DEVICE_LINK_METHOD_IDS].sort(),
      );
      expect(Object.values(status).every((v) => typeof v === 'boolean')).toBe(
        true,
      );
      expect(status.boox).toBe(true);
      expect(status.kobo).toBe(false);
    });
  });

  describe('admin reset', () => {
    it('un-verifies a method, audits it, and a later "yes" can verify it again', async () => {
      await svc.onLinkRedeemed(link());
      await svc.answerInApp('u1', prisma.confs[0].id, 'yes');
      expect(await verifiedIds()).toEqual(['kobo']);

      await svc.reset('kobo', 'admin1');
      expect(await verifiedIds()).toEqual([]);
      expect(prisma.statuses[0]).toMatchObject({
        verified_at: null,
        reset_by_user_id: 'admin1',
      });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event_type: 'device_link.method_reset',
          user_id: 'admin1',
          resource_id: 'kobo',
        }),
      );
      // history is kept
      expect((await svc.adminOverview()).history).toHaveLength(1);

      await svc.onLinkRedeemed(link({ id: 'link2' }));
      await svc.answerInApp('u1', prisma.confs[1].id, 'yes');
      expect(await verifiedIds()).toEqual(['kobo']);
    });

    it('rejects an unknown method and does not audit a reset of something not verified', async () => {
      await expect(svc.reset('toaster', 'admin1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await svc.reset('kobo', 'admin1');
      expect(audit.log).not.toHaveBeenCalled();
    });
  });

  describe('a reset is not undone by confirmations created before it', () => {
    const flush = () => new Promise((r) => setImmediate(r));

    it('an old open "yes" is recorded as history but does not re-verify; a new confirmation does', async () => {
      // two members used links while kobo was unverified; one answers and verifies
      await svc.onLinkRedeemed(link({ id: 'old1', user_id: 'u1' }));
      await svc.onLinkRedeemed(link({ id: 'old2', user_id: 'u2' }));
      prisma.confs.forEach(
        (c) => (c.created_at = new Date(Date.now() - 60_000)),
      );
      await svc.answerInApp('u1', prisma.confs[0].id, 'yes');
      expect(await verifiedIds()).toEqual(['kobo']);

      await svc.reset('kobo', 'admin1'); // "confirmed by mistake"
      expect(await verifiedIds()).toEqual([]);

      // the other, older prompt is answered afterwards
      await svc.answerInApp('u2', prisma.confs[1].id, 'yes');
      expect(prisma.confs[1].answer).toBe('yes'); // kept as history…
      expect(await verifiedIds()).toEqual([]); // …but the reset stands
      expect(
        audit.log.mock.calls.filter(
          ([e]) => e.event_type === 'device_link.method_verified',
        ),
      ).toHaveLength(1); // only the original verification

      // a link used after the reset starts a fresh confirmation, which can verify
      await svc.onLinkRedeemed(link({ id: 'new1', user_id: 'u3' }));
      await svc.answerInApp('u3', prisma.confs[2].id, 'yes');
      expect(await verifiedIds()).toEqual(['kobo']);
    });

    it('the emailed link of an old confirmation behaves the same (history only)', async () => {
      await svc.onLinkRedeemed(link({ id: 'old1' }));
      const token = tokenFromEmail();
      prisma.confs[0].created_at = new Date(Date.now() - 60_000);
      prisma.statuses.push({
        reader_id: 'kobo',
        verified_at: null,
        verified_by_confirmation_id: null,
        reset_at: new Date(),
        reset_by_user_id: 'admin1',
      });
      await svc.answerByToken(token, 'yes');
      expect(prisma.confs[0].answer).toBe('yes');
      expect(await verifiedIds()).toEqual([]);
    });

    it('a "no" on an old prompt is still recorded, audited and counted for admins', async () => {
      await svc.onLinkRedeemed(link({ id: 'old1' }));
      prisma.confs[0].created_at = new Date(Date.now() - 60_000);
      prisma.statuses.push({
        reader_id: 'kobo',
        verified_at: null,
        verified_by_confirmation_id: null,
        reset_at: new Date(),
        reset_by_user_id: 'admin1',
      });
      await svc.answerInApp('u1', prisma.confs[0].id, 'no');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ event_type: 'device_link.confirmed_no' }),
      );
      const kobo = (await svc.adminOverview()).methods.find(
        (m) => m.readerId === 'kobo',
      )!;
      expect(kobo.no).toBe(1);
      await flush();
    });

    it('prompts that predate a reset are no longer offered in the library', async () => {
      await svc.onLinkRedeemed(link({ id: 'old1' }));
      prisma.confs[0].created_at = new Date(Date.now() - 60_000);
      expect(await svc.listPrompts('u1')).toHaveLength(1);
      prisma.statuses.push({
        reader_id: 'kobo',
        verified_at: null,
        verified_by_confirmation_id: null,
        reset_at: new Date(),
        reset_by_user_id: 'admin1',
      });
      expect(await svc.listPrompts('u1')).toEqual([]);
    });
  });

  describe('staff email (recipients like the registration-approval email)', () => {
    const flush = () => new Promise((r) => setImmediate(r));
    const staffMails = () =>
      email.send.mock.calls
        .map(([m]) => m)
        .filter((m) => /owner@|admin@/.test(String(m.to)));

    it('verification emails the Owner and holders of digital.deliver, without member details', async () => {
      await svc.onLinkRedeemed(link());
      await svc.answerInApp('u1', prisma.confs[0].id, 'yes');
      await flush();

      const mails = staffMails();
      expect(mails.map((m) => m.to).sort()).toEqual([
        'admin@example.com',
        'owner@example.com',
      ]);
      expect(mails[0].subject).toContain('verified for Kobo');
      expect(JSON.stringify(mails)).not.toContain('member@example.com');
      expect(JSON.stringify(mails)).not.toContain('u1');
      // recipients are looked up by the capability, always including the owner role
      expect(
        (prisma.user.findMany as jest.Mock).mock.calls[0][0].where.OR[0]
          .role_name.in,
      ).toEqual(expect.arrayContaining(['owner', 'admin']));
    });

    it('a second "yes" or a repeat of the same state sends no further staff email', async () => {
      await svc.onLinkRedeemed(link());
      await svc.onLinkRedeemed(link({ id: 'l2', user_id: 'u2' }));
      await svc.answerInApp('u1', prisma.confs[0].id, 'yes');
      await svc.answerInApp('u2', prisma.confs[1].id, 'yes');
      await flush();
      expect(staffMails()).toHaveLength(2); // one verification, two recipients
    });

    it('only the first "no" per method per day emails staff', async () => {
      for (const [i, u] of ['u1', 'u2', 'u3'].entries()) {
        await svc.onLinkRedeemed(link({ id: `l${i}`, user_id: u }));
        await svc.answerInApp(u, prisma.confs[i].id, 'no');
        await flush();
      }
      const mails = staffMails();
      expect(mails).toHaveLength(2); // first "no" only, two recipients
      expect(mails[0].subject).toContain('did not work on Kobo');
    });

    it('a mail failure never breaks the answer', async () => {
      email.send.mockRejectedValue(new Error('smtp down'));
      await svc.onLinkRedeemed(link());
      await expect(
        svc.answerInApp('u1', prisma.confs[0].id, 'yes'),
      ).resolves.toBeUndefined();
      await flush();
      expect(await verifiedIds()).toEqual(['kobo']);
    });
  });

  describe('admin overview', () => {
    it('shows status, counts, pending and history for every method, without member identifiers', async () => {
      await svc.onLinkRedeemed(link());
      await svc.onLinkRedeemed(link({ id: 'link2', reader_id: 'boox' }));
      await svc.answerInApp('u1', prisma.confs[0].id, 'yes');

      const o = await svc.adminOverview();
      expect(o.methods.map((m) => m.readerId)).toEqual([
        ...DEVICE_LINK_METHOD_IDS,
      ]);
      expect(o.methods.find((m) => m.readerId === 'kobo')).toMatchObject({
        verified: true,
        yes: 1,
        pending: 0,
      });
      expect(o.methods.find((m) => m.readerId === 'boox')).toMatchObject({
        verified: false,
        pending: 1,
      });
      expect(JSON.stringify(o)).not.toContain('u1');
      expect(JSON.stringify(o)).not.toContain('member@example.com');
    });
  });
});
