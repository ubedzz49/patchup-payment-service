// v7 "someone else can pay": pay links a family sends to a relative or friend, paying ahead as
// credit for the case, and gifts of credit for someone who hasn't started a case yet
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { HttpError, requireCaller, requireInternal } from "./http/auth.js";
import { internalCall } from "./http/internal-client.js";
import { inTx } from "./db/pool.js";
import { AHEAD_MAX_PAISE, GIFT_MAX_PAISE, GIFT_MIN_PAISE, normalizePayerPhone, pickCredit, priceSitting, type CreditPot } from "./domain/money.js";
import { inr, msg } from "./domain/messages.js";
import type { PaymentProvider } from "./provider/sandbox.js";

const CASE_URL = process.env.CASE_SERVICE_URL ?? "http://case-service:4001";
const NOTIFY_URL = process.env.NOTIFY_SERVICE_URL ?? "http://notify-service:4004";
const PUBLIC_URL = process.env.PUBLIC_URL ?? "http://localhost:8089";
const METHODS = ["upi", "card", "netbanking"];
const MAX_SPONSORS = 5;

interface PayView {
  caseId: string;
  ownerId: string;
  ownerName: string | null;
  ownerPhone: string | null;
  caseName: string;
  caseStatus: string;
  caseLanguage: string;
  panel: { name: string; kind: string }[];
  sittings: { id: string; seq: number; kind: string; label: string; minutes: number; status: string; billable: boolean; scheduledAt: string | null; experts: { id: string; name: string; ratePaise: number; isFree: boolean }[] }[];
}
export interface Quote {
  sittingId: string;
  caseId: string;
  ownerId: string;
  ownerPhone: string | null;
  caseName: string;
  caseLanguage: string;
  caseStatus: string;
  status: string;
  label: string;
  minutes: number;
  billable: boolean;
  experts: { id: string; name: string; ratePaise: number; isFree: boolean }[];
}

const first = (name?: string | null) => (name ?? "").trim().split(/\s+/)[0] || "Your family";
const available = (c: Record<string, any>) => c.amount_paise - c.used_paise - c.refunded_paise;
const OPEN = ["awaiting_panel", "active"];

export function registerSponsors(app: FastifyInstance, d: { db: pg.Pool; provider: PaymentProvider; paymentView: (id: string) => Promise<unknown> }) {
  const { db, provider } = d;

  const payView = (caseId: string) => internalCall<PayView>(CASE_URL, `/internal/cases/${caseId}/pay-view`);
  // SMS only reaches Indian mobiles in this build; a number abroad gets the link from the family
  const sms = (phone: string, template: string, body: string) =>
    /^[6-9]\d{9}$/.test(phone) ? internalCall(NOTIFY_URL, "/internal/sms", { method: "POST", body: { phone, template, body } }).catch(() => null) : Promise.resolve(null);
  const notifyOwner = (ownerId: string, kind: string, title: string, body: string, link: string) =>
    internalCall(NOTIFY_URL, "/internal/notifications", { method: "POST", body: { userIds: [ownerId], kind, title, body, link } }).catch(() => null);

  // credit pots that could pay a sitting: the case's sponsor credit, then gifts to the owner's phone
  async function pots(tx: pg.PoolClient | pg.Pool, caseId: string, ownerPhone: string | null): Promise<{ casePots: CreditPot[]; giftPots: CreditPot[]; rows: Record<string, any>[] }> {
    const { rows } = await tx.query(
      "SELECT * FROM credits WHERE ((kind = 'sponsor' AND case_id = $1) OR (kind = 'gift' AND recipient_phone = $2)) AND amount_paise - used_paise - refunded_paise > 0 ORDER BY created_at",
      [caseId, ownerPhone ?? "-"],
    );
    return {
      casePots: rows.filter((r) => r.kind === "sponsor").map((r) => ({ id: r.id, available: available(r) })),
      giftPots: rows.filter((r) => r.kind === "gift").map((r) => ({ id: r.id, available: available(r) })),
      rows,
    };
  }

  // pays one scheduled sitting from credit when a pot covers it in full. Returns the payment id, or
  // null when no pot fits (the family then pays as usual)
  async function payFromCredit(q: Quote): Promise<{ paymentId: string; from: string } | null> {
    const amount = priceSitting(q.minutes, q.experts.map((e) => ({ expertId: e.id, ratePaise: e.ratePaise })));
    if (amount <= 0) return null;
    const paid = await inTx(db, async (tx) => {
      const existing = await tx.query("SELECT id, status FROM payments WHERE sitting_id = $1 FOR UPDATE", [q.sittingId]);
      if (existing.rows[0] && existing.rows[0].status !== "pending") return null;
      const { casePots, giftPots, rows } = await pots(tx, q.caseId, q.ownerPhone);
      const pot = pickCredit(amount, casePots, giftPots);
      if (!pot) return null;
      // the pot is locked and checked again, so two sittings never spend the same rupee
      const c = (await tx.query("SELECT * FROM credits WHERE id = $1 FOR UPDATE", [pot.id])).rows[0];
      if (available(c) < amount) return null;
      await tx.query("UPDATE credits SET used_paise = used_paise + $2 WHERE id = $1", [c.id, amount]);
      const giver = rows.find((r) => r.id === c.id)?.giver_name ?? c.giver_name;
      const values = [q.caseId, q.sittingId, q.ownerId, q.label, q.minutes, amount, provider.name, c.id, giver, c.sponsor_id, c.provider_ref];
      const { rows: pr } = existing.rows[0]
        ? await tx.query(
            "UPDATE payments SET payer_kind = 'credit', credit_id = $8, payer_name = $9, sponsor_id = $10, status = 'paid', method = 'credit', provider_ref = $11, paid_at = now(), amount_paise = $6 WHERE sitting_id = $2 RETURNING id",
            values,
          )
        : await tx.query(
            `INSERT INTO payments (case_id, sitting_id, payer_id, label, minutes, amount_paise, provider, payer_kind, credit_id, payer_name, sponsor_id, status, method, provider_ref, paid_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'credit',$8,$9,$10,'paid','credit',$11, now()) RETURNING id`,
            values,
          );
      await tx.query("DELETE FROM payment_lines WHERE payment_id = $1", [pr[0].id]);
      for (const e of q.experts) await tx.query("INSERT INTO payment_lines (payment_id, expert_id, expert_name, rate_paise) VALUES ($1,$2,$3,$4)", [pr[0].id, e.id, e.name, e.ratePaise]);
      return { paymentId: pr[0].id as string, from: giver as string };
    });
    if (paid) await internalCall(CASE_URL, `/internal/sittings/${q.sittingId}/paid`, { method: "POST", body: {} });
    return paid;
  }

  // after money comes in, any sitting that is already scheduled and unpaid gets paid from it
  async function applyToScheduled(caseId: string) {
    const v = await payView(caseId);
    if (v.caseStatus !== "active") return 0;
    let n = 0;
    for (const s of v.sittings.filter((x) => x.status === "scheduled" && x.billable)) {
      const q = await internalCall<Quote>(CASE_URL, `/internal/sittings/${s.id}/quote`);
      if (await payFromCredit(q)) n++;
    }
    return n;
  }

  // case-service calls this when a sitting is booked, so credit pays it without anyone clicking
  app.post<{ Params: { sid: string } }>("/internal/sittings/:sid/auto-pay", async (req) => {
    requireInternal(req);
    const q = await internalCall<Quote>(CASE_URL, `/internal/sittings/${req.params.sid}/quote`);
    if (q.caseStatus !== "active" || q.status !== "scheduled" || !q.billable) return { paid: false };
    const r = await payFromCredit(q);
    return r ? { paid: true, from: r.from } : { paid: false };
  });

  async function sponsorByToken(token: string) {
    const r = (await db.query("SELECT * FROM sponsors WHERE token = $1", [token])).rows[0];
    if (!r || r.revoked_at) throw new HttpError(404, "invalid_link", "This link is no longer active. Ask the family for a new one.");
    return r;
  }

  const sponsorView = async (s: Record<string, any>) => {
    const paid = await db.query(
      `SELECT COALESCE((SELECT sum(amount_paise) FROM payments WHERE sponsor_id = $1 AND payer_kind = 'sponsor' AND status <> 'pending'),0)::int
            + COALESCE((SELECT sum(amount_paise) FROM credits WHERE sponsor_id = $1),0)::int AS n`,
      [s.id],
    );
    return { id: s.id, name: s.name, phone: s.phone, link: `${PUBLIC_URL}/pay/${s.token}`, createdAt: s.created_at, revoked: !!s.revoked_at, paidPaise: paid.rows[0].n };
  };

  // ---- the family: ask someone to help pay
  app.post<{ Body: { caseId: string; name: string; phone: string } }>(
    "/payments/sponsors",
    { schema: { body: { type: "object", required: ["caseId", "name", "phone"], additionalProperties: false, properties: { caseId: { type: "string", format: "uuid" }, name: { type: "string", minLength: 2, maxLength: 80 }, phone: { type: "string", maxLength: 24 } } } } },
    async (req, reply) => {
      const c = requireCaller(req, ["user"]);
      const v = await payView(req.body.caseId);
      if (v.ownerId !== c.id) throw new HttpError(404, "not_found");
      if (!OPEN.includes(v.caseStatus)) throw new HttpError(409, "case_closed", "This case is closed");
      const phone = normalizePayerPhone(req.body.phone);
      if (!phone) throw new HttpError(400, "invalid_phone", "Enter a 10 digit Indian mobile, or a number abroad starting with + and the country code");
      if (phone === v.ownerPhone) throw new HttpError(400, "own_phone", "That's your own number");
      const live = await db.query("SELECT count(*)::int AS n FROM sponsors WHERE case_id = $1 AND revoked_at IS NULL", [v.caseId]);
      if (live.rows[0].n >= MAX_SPONSORS) throw new HttpError(409, "too_many", `A case can have up to ${MAX_SPONSORS} people helping to pay`);
      const token = crypto.randomBytes(18).toString("base64url");
      const { rows } = await db.query("INSERT INTO sponsors (case_id, owner_id, name, phone, token) VALUES ($1,$2,$3,$4,$5) RETURNING *", [v.caseId, c.id, req.body.name.trim(), phone, token]);
      const view = await sponsorView(rows[0]);
      await sms(phone, "sponsor_ask", msg(v.caseLanguage, "sponsor_ask", { owner: first(v.ownerName), case: v.caseName, link: view.link }));
      reply.code(201);
      return { sponsor: view };
    },
  );

  app.get<{ Querystring: { caseId: string } }>("/payments/sponsors", async (req) => {
    const c = requireCaller(req, ["user"]);
    if (!req.query.caseId) throw new HttpError(400, "case_required");
    const v = await payView(req.query.caseId);
    if (v.ownerId !== c.id) throw new HttpError(404, "not_found");
    const { rows } = await db.query("SELECT * FROM sponsors WHERE case_id = $1 AND revoked_at IS NULL ORDER BY created_at", [v.caseId]);
    const { casePots, giftPots, rows: credits } = await pots(db, v.caseId, v.ownerPhone);
    return {
      sponsors: await Promise.all(rows.map(sponsorView)),
      credit: {
        casePaise: casePots.reduce((n, p) => n + p.available, 0),
        giftPaise: giftPots.reduce((n, p) => n + p.available, 0),
        from: [...new Set(credits.map((r) => r.giver_name))],
      },
    };
  });

  app.delete<{ Params: { id: string } }>("/payments/sponsors/:id", async (req) => {
    const c = requireCaller(req, ["user"]);
    const { rowCount } = await db.query("UPDATE sponsors SET revoked_at = now() WHERE id = $1 AND owner_id = $2 AND revoked_at IS NULL", [req.params.id, c.id]);
    if (!rowCount) throw new HttpError(404, "not_found");
    return { ok: true };
  });

  // ---- the person helping: no account, just the link
  app.get<{ Params: { token: string } }>("/public/pay/:token", async (req) => {
    const s = await sponsorByToken(req.params.token);
    const v = await payView(s.case_id);
    const pays = await db.query("SELECT sitting_id, status, payer_kind, sponsor_id, payer_name FROM payments WHERE case_id = $1 AND status <> 'pending'", [s.case_id]);
    const bySitting = new Map(pays.rows.map((p) => [p.sitting_id, p]));
    const mine = await db.query("SELECT COALESCE(sum(amount_paise - used_paise - refunded_paise),0)::int AS left, COALESCE(sum(amount_paise),0)::int AS total FROM credits WHERE sponsor_id = $1", [s.id]);
    const sittings = v.sittings
      .filter((x) => x.billable)
      .map((x) => {
        const amount = priceSitting(x.minutes, x.experts.map((e) => ({ expertId: e.id, ratePaise: e.ratePaise })));
        const p = bySitting.get(x.id);
        const paidBy = p ? (p.sponsor_id === s.id ? "you" : p.payer_kind === "owner" ? "family" : p.payer_name ?? "someone") : x.status === "paid" || x.status === "completed" ? (amount === 0 ? "free" : "family") : null;
        return { id: x.id, label: x.label, minutes: x.minutes, status: x.status, scheduledAt: x.scheduledAt, amountPaise: amount, paidBy, payable: x.status === "scheduled" && !p && amount > 0 && v.caseStatus === "active" };
      });
    const remaining = sittings.filter((x) => !x.paidBy && ["planned", "proposing", "scheduled"].includes(x.status)).reduce((n, x) => n + x.amountPaise, 0);
    return {
      sponsor: { name: s.name },
      case: { name: v.caseName, askedBy: first(v.ownerName), status: v.caseStatus, language: v.caseLanguage, panel: v.panel },
      sittings,
      remainingPaise: Math.max(0, remaining - mine.rows[0].left),
      aheadLeftPaise: mine.rows[0].left,
      aheadTotalPaise: mine.rows[0].total,
      paidByYouPaise: (await sponsorView(s)).paidPaise,
    };
  });

  app.post<{ Params: { token: string; sid: string }; Body: { method: string } }>(
    "/public/pay/:token/sittings/:sid",
    { schema: { params: { type: "object", properties: { token: { type: "string" }, sid: { type: "string", format: "uuid" } } }, body: { type: "object", required: ["method"], properties: { method: { type: "string", enum: METHODS } } } } },
    async (req) => {
      const s = await sponsorByToken(req.params.token);
      const q = await internalCall<Quote>(CASE_URL, `/internal/sittings/${req.params.sid}/quote`);
      if (q.caseId !== s.case_id) throw new HttpError(404, "not_found");
      if (q.caseStatus !== "active" || q.status !== "scheduled" || !q.billable) throw new HttpError(409, "not_payable", "This sitting can't be paid right now");
      const amount = priceSitting(q.minutes, q.experts.map((e) => ({ expertId: e.id, ratePaise: e.ratePaise })));
      if (amount <= 0) throw new HttpError(409, "free", "This sitting is free");
      const id = await inTx(db, async (tx) => {
        const existing = (await tx.query("SELECT * FROM payments WHERE sitting_id = $1 FOR UPDATE", [q.sittingId])).rows[0];
        if (existing && existing.status !== "pending") throw new HttpError(409, "already_paid", "This sitting is already paid");
        const r = await provider.charge(amount, req.body.method, q.sittingId);
        if (!r.ok) throw new HttpError(402, "payment_failed", "The payment did not go through");
        const vals = [q.caseId, q.sittingId, q.ownerId, q.label, q.minutes, amount, provider.name, s.id, s.name, req.body.method, r.providerRef];
        const { rows } = existing
          ? await tx.query("UPDATE payments SET payer_kind = 'sponsor', sponsor_id = $8, payer_name = $9, status = 'paid', method = $10, provider_ref = $11, paid_at = now(), amount_paise = $6 WHERE sitting_id = $2 RETURNING id", vals)
          : await tx.query(
              `INSERT INTO payments (case_id, sitting_id, payer_id, label, minutes, amount_paise, provider, payer_kind, sponsor_id, payer_name, status, method, provider_ref, paid_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'sponsor',$8,$9,'paid',$10,$11, now()) RETURNING id`,
              vals,
            );
        await tx.query("DELETE FROM payment_lines WHERE payment_id = $1", [rows[0].id]);
        for (const e of q.experts) await tx.query("INSERT INTO payment_lines (payment_id, expert_id, expert_name, rate_paise) VALUES ($1,$2,$3,$4)", [rows[0].id, e.id, e.name, e.ratePaise]);
        await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise, ref) VALUES ($1,$2,$3,'charge',$4,$5)", [rows[0].id, q.caseId, `sponsor:${s.id}`, amount, r.providerRef]);
        return rows[0].id as string;
      });
      await internalCall(CASE_URL, `/internal/sittings/${q.sittingId}/paid`, { method: "POST", body: {} });
      await notifyOwner(q.ownerId, "sponsor_paid", msg(q.caseLanguage, "paid_t", { name: s.name }), q.label, `/app/cases/${q.caseId}`);
      return { payment: await d.paymentView(id) };
    },
  );

  app.post<{ Params: { token: string }; Body: { amountPaise: number; method: string } }>(
    "/public/pay/:token/ahead",
    { schema: { body: { type: "object", required: ["amountPaise", "method"], properties: { amountPaise: { type: "integer", minimum: 100_00, maximum: AHEAD_MAX_PAISE }, method: { type: "string", enum: METHODS } } } } },
    async (req, reply) => {
      const s = await sponsorByToken(req.params.token);
      const v = await payView(s.case_id);
      if (!OPEN.includes(v.caseStatus)) throw new HttpError(409, "case_closed", "This case is closed");
      const r = await provider.charge(req.body.amountPaise, req.body.method, s.id);
      if (!r.ok) throw new HttpError(402, "payment_failed", "The payment did not go through");
      await inTx(db, async (tx) => {
        const { rows } = await tx.query(
          "INSERT INTO credits (kind, case_id, sponsor_id, giver_name, giver_phone, amount_paise, method, provider_ref) VALUES ('sponsor',$1,$2,$3,$4,$5,$6,$7) RETURNING id",
          [s.case_id, s.id, s.name, s.phone, req.body.amountPaise, req.body.method, r.providerRef],
        );
        await tx.query("INSERT INTO ledger (credit_id, case_id, account, kind, amount_paise, ref) VALUES ($1,$2,$3,'charge',$4,$5)", [rows[0].id, s.case_id, `sponsor:${s.id}`, req.body.amountPaise, r.providerRef]);
      });
      const paidNow = await applyToScheduled(s.case_id);
      await notifyOwner(v.ownerId, "sponsor_ahead", msg(v.caseLanguage, "ahead_t", { name: s.name, amount: inr(req.body.amountPaise) }), msg(v.caseLanguage, "ahead_b"), `/app/cases/${v.caseId}`);
      reply.code(201);
      return { ok: true, paidNow };
    },
  );

  // ---- gifts: credit for someone who hasn't started a case yet, used when they do
  app.post<{ Body: { giverName: string; giverPhone?: string; recipientName: string; recipientPhone: string; amountPaise: number; message?: string; method: string; language?: string } }>(
    "/public/gifts",
    { schema: { body: { type: "object", required: ["giverName", "recipientName", "recipientPhone", "amountPaise", "method"], additionalProperties: false, properties: {
      giverName: { type: "string", minLength: 2, maxLength: 80 }, giverPhone: { type: "string", maxLength: 24 }, recipientName: { type: "string", minLength: 2, maxLength: 80 }, recipientPhone: { type: "string", maxLength: 24 },
      amountPaise: { type: "integer", minimum: GIFT_MIN_PAISE, maximum: GIFT_MAX_PAISE }, message: { type: "string", maxLength: 300 }, method: { type: "string", enum: METHODS }, language: { type: "string", maxLength: 5 } } } } },
    async (req, reply) => {
      const b = req.body;
      const to = normalizePayerPhone(b.recipientPhone);
      // the gift is used when this number registers a case, so it must be an Indian mobile
      if (!to || to.startsWith("+")) throw new HttpError(400, "invalid_phone", "Enter the 10 digit Indian mobile of the person you're gifting");
      const from = b.giverPhone?.trim() ? normalizePayerPhone(b.giverPhone) : null;
      if (b.giverPhone?.trim() && !from) throw new HttpError(400, "invalid_phone", "Check your own number, or leave it empty");
      const r = await provider.charge(b.amountPaise, b.method, to);
      if (!r.ok) throw new HttpError(402, "payment_failed", "The payment did not go through");
      const code = crypto.randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 8).toUpperCase();
      await inTx(db, async (tx) => {
        const { rows } = await tx.query(
          `INSERT INTO credits (kind, recipient_phone, recipient_name, giver_name, giver_phone, message, code, amount_paise, method, provider_ref)
           VALUES ('gift',$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [to, b.recipientName.trim(), b.giverName.trim(), from, b.message?.trim() || null, code, b.amountPaise, b.method, r.providerRef],
        );
        await tx.query("INSERT INTO ledger (credit_id, account, kind, amount_paise, ref) VALUES ($1,$2,'charge',$3,$4)", [rows[0].id, `gift:${code}`, b.amountPaise, r.providerRef]);
      });
      const link = `${PUBLIC_URL}/gift/${code}`;
      await sms(to, "gift_received", msg(b.language, "gift_received", { giver: first(b.giverName), amount: inr(b.amountPaise), link }));
      reply.code(201);
      return { code, link };
    },
  );

  app.get<{ Params: { code: string } }>("/public/gifts/:code", async (req) => {
    const g = (await db.query("SELECT * FROM credits WHERE kind = 'gift' AND code = $1", [req.params.code.toUpperCase()])).rows[0];
    if (!g) throw new HttpError(404, "not_found", "We couldn't find this gift");
    return { gift: { giverName: g.giver_name, recipientName: g.recipient_name, message: g.message, amountPaise: g.amount_paise, availablePaise: available(g), createdAt: g.created_at } };
  });

  return { payFromCredit };
}

// when a case closes, a sponsor's credit that was never spent goes back to them
export async function refundSponsorCredits(tx: pg.PoolClient, provider: PaymentProvider, caseId: string) {
  const { rows } = await tx.query("SELECT c.*, s.phone AS sponsor_phone FROM credits c JOIN sponsors s ON s.id = c.sponsor_id WHERE c.kind = 'sponsor' AND c.case_id = $1 FOR UPDATE OF c", [caseId]);
  const out: { phone: string; amount: number }[] = [];
  for (const c of rows) {
    const left = available(c);
    if (left <= 0) continue;
    const r = await provider.refund(c.provider_ref, left);
    await tx.query("UPDATE credits SET refunded_paise = refunded_paise + $2 WHERE id = $1", [c.id, left]);
    await tx.query("INSERT INTO ledger (credit_id, case_id, account, kind, amount_paise, ref) VALUES ($1,$2,$3,'refund',$4,$5)", [c.id, caseId, `sponsor:${c.sponsor_id}`, left, r.refundRef]);
    out.push({ phone: c.sponsor_phone, amount: left });
  }
  return out;
}
