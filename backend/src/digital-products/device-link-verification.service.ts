import {
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { AuditLogService } from '../audit/audit.service';
import { EMAIL_PROVIDER } from '../email/email.interface';
import type { EmailProvider } from '../email/email.interface';
import { PrismaService } from '../prisma/prisma.service';
import {
  DEVICE_LINK_METHODS,
  DEVICE_LINK_METHOD_IDS,
  isDeviceLinkMethod,
} from './device-link-methods';

/** A member can answer for this long after the link was used (in-app prompt and email alike). */
export const CONFIRMATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** At most this many confirmation EMAILS per member per day (the in-app prompt is unaffected). */
export const MAX_CONFIRMATION_EMAILS_PER_DAY = 3;

export type ConfirmationAnswer = 'yes' | 'no';
export type AnswerChannel = 'in_app' | 'email';

const GONE_MESSAGE =
  'This confirmation link has expired or was already answered.';

export interface LinkForConfirmation {
  id: string;
  user_id: string;
  digital_file_id: string;
  reader_id: string | null;
}

export interface AdminMethodStatus {
  readerId: string;
  label: string;
  verified: boolean;
  verifiedAt: Date | null;
  resetAt: Date | null;
  yes: number;
  no: number;
  noLast30Days: number;
  pending: number;
}

export interface AdminOverview {
  methods: AdminMethodStatus[];
  /** Newest answers first. No member identifiers: only what is needed to judge the evidence. */
  history: {
    readerId: string;
    answer: ConfirmationAnswer;
    via: AnswerChannel;
    answeredAt: Date;
  }[];
}

/**
 * FR-021 — automated verification of Option C device links.
 *
 * Flow: a member redeems a device link minted for reader R. If R is not yet verified, redeem
 * creates ONE `device_link_confirmations` row for that consumed link (so a confirmation can only
 * exist for a real, consumed link that belongs to that member) and emails a confirmation link.
 * The member answers yes/no in the library (authenticated) or on the emailed landing page (token).
 * The first "yes" for R sets `device_link_method_status.verified_at` — the source of truth the
 * public status endpoint and the UI read. "no" is logged and surfaced to admins.
 */
@Injectable()
export class DeviceLinkVerificationService {
  private readonly logger = new Logger(DeviceLinkVerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
    private readonly config: ConfigService,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: EmailProvider,
  ) {}

  static hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // ── Public status ─────────────────────────────────────────────────────────

  /** `{ [readerId]: verified }` for every known method — nothing else is exposed. */
  async getPublicStatus(): Promise<Record<string, boolean>> {
    const rows = await this.prisma.deviceLinkMethodStatus.findMany({
      where: { verified_at: { not: null } },
      select: { reader_id: true },
    });
    const verified = new Set(rows.map((r) => r.reader_id));
    return Object.fromEntries(
      DEVICE_LINK_METHOD_IDS.map((id) => [id, verified.has(id)]),
    );
  }

  private async isVerified(readerId: string): Promise<boolean> {
    const row = await this.prisma.deviceLinkMethodStatus.findUnique({
      where: { reader_id: readerId },
    });
    return !!row?.verified_at;
  }

  // ── Creation (called right after a link was atomically consumed) ─────────

  /**
   * Never throws: confirmation is best-effort and must not affect the delivery itself.
   * Skipped for links without a (known) reader and for methods that are already verified.
   */
  async onLinkRedeemed(link: LinkForConfirmation): Promise<void> {
    try {
      const readerId = link.reader_id;
      if (!isDeviceLinkMethod(readerId)) return;
      if (await this.isVerified(readerId)) return;

      const now = new Date();
      const emailsToday = await this.prisma.deviceLinkConfirmation.count({
        where: {
          user_id: link.user_id,
          email_sent_at: { gt: new Date(now.getTime() - 86_400_000) },
        },
      });
      const wantEmail = emailsToday < MAX_CONFIRMATION_EMAILS_PER_DAY;
      const token = wantEmail
        ? crypto.randomBytes(24).toString('base64url')
        : null;

      let confirmation: { id: string };
      try {
        confirmation = await this.prisma.deviceLinkConfirmation.create({
          data: {
            delivery_link_id: link.id,
            user_id: link.user_id,
            digital_file_id: link.digital_file_id,
            reader_id: readerId,
            token_hash: token
              ? DeviceLinkVerificationService.hashToken(token)
              : null,
            expires_at: new Date(now.getTime() + CONFIRMATION_TTL_MS),
          },
          select: { id: true },
        });
      } catch (err) {
        if ((err as { code?: string }).code === 'P2002') return; // already has one
        throw err;
      }

      if (token) await this.sendEmail(confirmation.id, link, readerId, token);
    } catch (err) {
      this.logger.warn(
        `Confirmation setup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async sendEmail(
    confirmationId: string,
    link: LinkForConfirmation,
    readerId: string,
    token: string,
  ): Promise<void> {
    const [user, file] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: link.user_id },
        select: { email: true },
      }),
      this.prisma.digitalProductFile.findUnique({
        where: { id: link.digital_file_id },
        select: { product: { select: { title: true } } },
      }),
    ]);
    if (!user?.email) return;

    const base = this.config
      .get<string>('APP_URL', 'http://localhost:3000')
      .replace(/\/+$/, '');
    const url = `${base}/confirm-delivery/${token}`;
    const title = file?.product.title ?? 'your book';
    const label = DEVICE_LINK_METHODS[readerId];

    const result = await this.emailProvider.send({
      to: user.email,
      subject: `Did "${title}" open on your ${label}?`,
      text:
        `You just used a one-time link to send "${title}" to your ${label}.\n\n` +
        `Did the file arrive and open? Tell us here (one tap, no sign-in): ${url}\n\n` +
        `This helps us tell other readers whether this works on a ${label}. ` +
        `The link works once and expires in 7 days. If you didn't do this, you can ignore this email.`,
      html:
        `<div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #333;">` +
        `<p>You just used a one-time link to send <strong>${escapeHtml(title)}</strong> to your ${escapeHtml(label)}.</p>` +
        `<p>Did the file arrive and open?</p>` +
        `<p><a href="${url}" style="display:inline-block;padding:10px 20px;background:#333;color:#fff;border-radius:6px;text-decoration:none;">Tell us (yes / no)</a></p>` +
        `<p style="color:#777;font-size:13px;">This helps us tell other readers whether this works on a ${escapeHtml(label)}. ` +
        `The link works once and expires in 7 days. If you didn't do this, you can ignore this email.</p></div>`,
    });
    if (result.success) {
      await this.prisma.deviceLinkConfirmation.update({
        where: { id: confirmationId },
        data: { email_sent_at: new Date() },
      });
    }
  }

  // ── Answering ─────────────────────────────────────────────────────────────

  /** Member's open prompts for methods that are still unverified. */
  async listPrompts(userId: string) {
    const rows = await this.prisma.deviceLinkConfirmation.findMany({
      where: { user_id: userId, answer: null, expires_at: { gt: new Date() } },
      orderBy: { created_at: 'desc' },
      take: 20,
    });
    if (rows.length === 0) return [];
    const statuses = await this.prisma.deviceLinkMethodStatus.findMany();
    // Hide prompts for verified methods, and prompts that predate an admin reset (a "yes" to
    // those can no longer verify, so asking would be pointless).
    const open = rows.filter((r) => {
      const s = statuses.find((x) => x.reader_id === r.reader_id);
      if (s?.verified_at) return false;
      if (s?.reset_at && r.created_at <= s.reset_at) return false;
      return true;
    });
    if (open.length === 0) return [];
    const files = await this.prisma.digitalProductFile.findMany({
      where: { id: { in: open.map((r) => r.digital_file_id) } },
      select: { id: true, format: true, product: { select: { title: true } } },
    });
    const byId = new Map(files.map((f) => [f.id, f]));
    return open.map((r) => ({
      id: r.id,
      readerId: r.reader_id,
      readerLabel: DEVICE_LINK_METHODS[r.reader_id] ?? r.reader_id,
      productName: byId.get(r.digital_file_id)?.product.title ?? '',
      format: (byId.get(r.digital_file_id)?.format as string | undefined) ?? '',
      createdAt: r.created_at,
    }));
  }

  /** Authenticated answer. A prompt that is not the caller's looks exactly like a missing one. */
  async answerInApp(
    userId: string,
    confirmationId: string,
    answer: ConfirmationAnswer,
  ): Promise<void> {
    const row = await this.prisma.deviceLinkConfirmation.findUnique({
      where: { id: confirmationId },
    });
    if (!row || row.user_id !== userId) {
      throw new NotFoundException('Confirmation not found');
    }
    await this.record(row, answer, 'in_app');
  }

  /** Read-only lookup for the emailed link's landing page (GET). Records nothing. */
  async describeByToken(token: string) {
    const row = await this.findOpenByToken(token);
    if (!row) throw new GoneException(GONE_MESSAGE);
    const file = await this.prisma.digitalProductFile.findUnique({
      where: { id: row.digital_file_id },
      select: { format: true, product: { select: { title: true } } },
    });
    return {
      productName: file?.product.title ?? '',
      format: (file?.format as string | undefined) ?? '',
      readerLabel: DEVICE_LINK_METHODS[row.reader_id] ?? row.reader_id,
      expiresAt: row.expires_at,
    };
  }

  /** The only step of the emailed link that records anything (POST). */
  async answerByToken(
    token: string,
    answer: ConfirmationAnswer,
  ): Promise<void> {
    const row = await this.findOpenByToken(token);
    if (!row) throw new GoneException(GONE_MESSAGE);
    await this.record(row, answer, 'email');
  }

  private async findOpenByToken(token: string) {
    if (!token || token.length > 128) return null;
    const row = await this.prisma.deviceLinkConfirmation.findUnique({
      where: { token_hash: DeviceLinkVerificationService.hashToken(token) },
    });
    if (!row || row.answer !== null || row.expires_at <= new Date())
      return null;
    return row;
  }

  private async record(
    row: { id: string; user_id: string; reader_id: string; created_at: Date },
    answer: ConfirmationAnswer,
    via: AnswerChannel,
  ): Promise<void> {
    const now = new Date();
    // Compare-and-set: exactly one answer per consumed link, however many requests race.
    const claimed = await this.prisma.deviceLinkConfirmation.updateMany({
      where: { id: row.id, answer: null, expires_at: { gt: now } },
      data: { answer, answered_at: now, answered_via: via },
    });
    if (claimed.count === 0) throw new GoneException(GONE_MESSAGE);

    if (answer === 'no') {
      await this.auditLog.log({
        event_type: 'device_link.confirmed_no',
        user_id: row.user_id,
        resource_type: 'device_link_method',
        resource_id: row.reader_id,
        metadata: { confirmation_id: row.id, via },
      });
      void this.notifyStaffOfNo(row.reader_id, now);
      return;
    }

    // An admin reset is a deliberate "start again": a "yes" for a confirmation that was created
    // BEFORE the reset is kept as history but must not undo it. (A "no" is real evidence about the
    // device whenever it arrives, so it is recorded and surfaced as usual.)
    const status = await this.prisma.deviceLinkMethodStatus.findUnique({
      where: { reader_id: row.reader_id },
    });
    if (status?.reset_at && row.created_at <= status.reset_at) return;

    // First "yes" wins; later "yes" answers are kept as evidence but change nothing.
    let newlyVerified =
      (
        await this.prisma.deviceLinkMethodStatus.updateMany({
          where: { reader_id: row.reader_id, verified_at: null },
          data: { verified_at: now, verified_by_confirmation_id: row.id },
        })
      ).count > 0;
    if (!newlyVerified) {
      try {
        await this.prisma.deviceLinkMethodStatus.create({
          data: {
            reader_id: row.reader_id,
            verified_at: now,
            verified_by_confirmation_id: row.id,
          },
        });
        newlyVerified = true;
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002') throw err; // already verified
      }
    }
    if (newlyVerified) {
      await this.auditLog.log({
        event_type: 'device_link.method_verified',
        user_id: row.user_id,
        resource_type: 'device_link_method',
        resource_id: row.reader_id,
        metadata: { confirmation_id: row.id, via },
      });
      void this.notifyStaff(
        `Device link verified for ${DEVICE_LINK_METHODS[row.reader_id]}`,
        `A member confirmed that the device-link download works on ${DEVICE_LINK_METHODS[row.reader_id]}. ` +
          `The "untested" note is now hidden for that reader. If this was a mistake you can reset it.`,
      );
    }
  }

  // ── Staff notification (existing pattern: email the holders of a capability) ──

  /** A "no" emails staff only for the first one per method per 24 h, so a flurry cannot flood them. */
  private async notifyStaffOfNo(readerId: string, now: Date): Promise<void> {
    try {
      const recent = await this.prisma.deviceLinkConfirmation.count({
        where: {
          reader_id: readerId,
          answer: 'no',
          answered_at: { gte: new Date(now.getTime() - 86_400_000) },
        },
      });
      if (recent !== 1) return;
      await this.notifyStaff(
        `A member says the device link did not work on ${DEVICE_LINK_METHODS[readerId]}`,
        `A member reported that the file did not arrive or open on ${DEVICE_LINK_METHODS[readerId]} ` +
          `after using a device link. Further "no" answers for this reader in the next 24 hours will not be emailed.`,
      );
    } catch (err) {
      this.logger.warn(
        `Staff notification failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Same recipients logic as the registration-approval email (AuthService.notifyApprovers): everyone
   * who holds the capability through their role or a direct grant, plus the Owner (who always has
   * every capability but has no role-capability rows). Capability: `digital.deliver` — the one that
   * gates the admin panel itself. Best-effort; never throws.
   */
  private async notifyStaff(subject: string, text: string): Promise<void> {
    try {
      const cap = await this.prisma.capability.findUnique({
        where: { name: 'digital.deliver' },
      });
      const [roleCaps, userCaps] = cap
        ? await Promise.all([
            this.prisma.roleCapability.findMany({
              where: { capability_id: cap.id },
              select: { role_name: true },
            }),
            this.prisma.userCapability.findMany({
              where: { capability_id: cap.id },
              select: { user_id: true },
            }),
          ])
        : [[], []];
      const roleNames = [
        ...new Set(['owner', ...roleCaps.map((rc) => rc.role_name)]),
      ];
      const staff = await this.prisma.user.findMany({
        where: {
          deleted_at: null,
          OR: [
            { role_name: { in: roleNames } },
            { id: { in: userCaps.map((uc) => uc.user_id) } },
          ],
        },
        select: { email: true },
      });
      const base = this.config
        .get<string>('APP_URL', 'http://localhost:3000')
        .replace(/\/+$/, '');
      const link = `${base}/admin/media`;
      for (const s of staff) {
        await this.emailProvider
          .send({
            to: s.email,
            subject,
            text: `${text}\n\nReview (Digital Files tab): ${link}`,
            html: `<div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto;"><p>${escapeHtml(text)}</p><p><a href="${link}">Review in the Digital Files tab</a></p></div>`,
          })
          .catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Staff notification failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  async adminOverview(): Promise<AdminOverview> {
    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const [statuses, answered, pending, recentNo, history] = await Promise.all([
      this.prisma.deviceLinkMethodStatus.findMany(),
      this.prisma.deviceLinkConfirmation.groupBy({
        by: ['reader_id', 'answer'],
        where: { answer: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.deviceLinkConfirmation.groupBy({
        by: ['reader_id'],
        where: { answer: null, expires_at: { gt: new Date() } },
        _count: { _all: true },
      }),
      this.prisma.deviceLinkConfirmation.groupBy({
        by: ['reader_id'],
        where: { answer: 'no', answered_at: { gte: since30 } },
        _count: { _all: true },
      }),
      this.prisma.deviceLinkConfirmation.findMany({
        where: { answer: { not: null } },
        orderBy: { answered_at: 'desc' },
        take: 50,
        select: {
          reader_id: true,
          answer: true,
          answered_via: true,
          answered_at: true,
        },
      }),
    ]);

    const count = (
      rows: {
        reader_id: string;
        answer?: string | null;
        _count: { _all: number };
      }[],
      id: string,
      answer?: string,
    ) =>
      rows
        .filter((r) => r.reader_id === id && (!answer || r.answer === answer))
        .reduce((n, r) => n + r._count._all, 0);

    return {
      methods: DEVICE_LINK_METHOD_IDS.map((id) => {
        const s = statuses.find((x) => x.reader_id === id);
        return {
          readerId: id,
          label: DEVICE_LINK_METHODS[id],
          verified: !!s?.verified_at,
          verifiedAt: s?.verified_at ?? null,
          resetAt: s?.reset_at ?? null,
          yes: count(answered, id, 'yes'),
          no: count(answered, id, 'no'),
          noLast30Days: count(recentNo, id),
          pending: count(pending, id),
        };
      }),
      history: history.map((h) => ({
        readerId: h.reader_id,
        answer: h.answer as ConfirmationAnswer,
        via: h.answered_via as AnswerChannel,
        answeredAt: h.answered_at as Date,
      })),
    };
  }

  /** Un-verify a method (e.g. confirmed by mistake). Audited. Past answers stay as history. */
  async reset(readerId: string, adminUserId: string): Promise<void> {
    if (!isDeviceLinkMethod(readerId)) {
      throw new NotFoundException('Unknown delivery method');
    }
    const now = new Date();
    const res = await this.prisma.deviceLinkMethodStatus.updateMany({
      where: { reader_id: readerId, verified_at: { not: null } },
      data: {
        verified_at: null,
        verified_by_confirmation_id: null,
        reset_at: now,
        reset_by_user_id: adminUserId,
      },
    });
    if (res.count > 0) {
      await this.auditLog.log({
        event_type: 'device_link.method_reset',
        user_id: adminUserId,
        resource_type: 'device_link_method',
        resource_id: readerId,
      });
    }
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
