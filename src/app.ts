import Fastify from "fastify";
import type pg from "pg";
import { errorHandler, HttpError, isAdmin, requireAdmin, requireCaller, requireInternal } from "./http/auth.js";
import { internalCall } from "./http/internal-client.js";
import { inTx } from "./db/pool.js";
import { priceSitting, settle, type RateLine } from "./domain/money.js";
import type { PaymentProvider } from "./provider/sandbox.js";
import { refundSponsorCredits, registerSponsors, type Quote } from "./sponsors.js";
import { inr, msg } from "./domain/messages.js";

const NOTIFY_URL = process.env.NOTIFY_SERVICE_URL ?? "http://notify-service:4004";

const CASE_URL = process.env.CASE_SERVICE_URL ?? "http://case-service:4001";


export function buildApp(db: pg.Pool, provider: PaymentProvider) {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" } });
  app.setErrorHandler(errorHandler);
  app.get("/healthz", async () => ({ ok: true }));

  const paymentView = async (id: string) => {
    const p = await db.query("SELECT * FROM payments WHERE id = $1", [id]);
    const lines = await db.query("SELECT expert_id, expert_name, rate_paise FROM payment_lines WHERE payment_id = $1", [id]);
    const r = p.rows[0];
    return { id: r.id, caseId: r.case_id, sittingId: r.sitting_id, label: r.label, minutes: r.minutes, amountPaise: r.amount_paise, refundedPaise: r.refunded_paise, status: r.status, method: r.method, providerRef: r.provider_ref, paidAt: r.paid_at, payerKind: r.payer_kind, payerName: r.payer_name, lines: lines.rows };
  };
  const sponsors = registerSponsors(app, { db, provider, paymentView });

  // step 1: price the sitting from the case's frozen rates and open a payment (or reuse the open one)
  app.post<{ Body: { sittingId: string } }>(
    "/payments/checkout",
    { schema: { body: { type: "object", required: ["sittingId"], properties: { sittingId: { type: "string", format: "uuid" } } } } },
    async (req) => {
      const c = requireCaller(req, ["user"]);
      const q = await internalCall<Quote>(CASE_URL, `/internal/sittings/${req.body.sittingId}/quote`);
      if (q.ownerId !== c.id) throw new HttpError(404, "not_found");
      if (q.caseStatus !== "active") throw new HttpError(409, "case_not_active");
      const existing = await db.query("SELECT id, status FROM payments WHERE sitting_id = $1", [q.sittingId]);
      if (existing.rows[0] && existing.rows[0].status !== "pending") return { payment: await paymentView(existing.rows[0].id), free: false };
      if (q.status !== "scheduled" || !q.billable) throw new HttpError(409, "not_payable", "Confirm a time for this sitting first");
      // v7: credit someone paid ahead (or a gift) pays the sitting when it covers it in full
      const credit = await sponsors.payFromCredit(q);
      if (credit) return { payment: await paymentView(credit.paymentId), free: false, credit: { from: credit.from } };
      if (existing.rows[0]) return { payment: await paymentView(existing.rows[0].id), free: false };
      const lines: RateLine[] = q.experts.map((e) => ({ expertId: e.id, ratePaise: e.ratePaise }));
      const amount = priceSitting(q.minutes, lines);
      if (amount === 0) {
        // every expert in this sitting is on one of their free cases: nothing to pay
        await internalCall(CASE_URL, `/internal/sittings/${q.sittingId}/paid`, { method: "POST", body: {} });
        return { payment: null, free: true };
      }
      const id = await inTx(db, async (tx) => {
        const { rows } = await tx.query(
          "INSERT INTO payments (case_id, sitting_id, payer_id, label, minutes, amount_paise, provider) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (sitting_id) DO UPDATE SET sitting_id = EXCLUDED.sitting_id RETURNING id",
          [q.caseId, q.sittingId, c.id, q.label, q.minutes, amount, provider.name],
        );
        for (const e of q.experts) {
          await tx.query("INSERT INTO payment_lines (payment_id, expert_id, expert_name, rate_paise) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [rows[0].id, e.id, e.name, e.ratePaise]);
        }
        return rows[0].id as string;
      });
      return { payment: await paymentView(id), free: false };
    },
  );

  // step 2: sandbox charge. Repeating it on a paid payment changes nothing
  app.post<{ Params: { id: string }; Body: { method: string } }>(
    "/payments/:id/confirm",
    { schema: { params: { type: "object", properties: { id: { type: "string", format: "uuid" } } }, body: { type: "object", required: ["method"], properties: { method: { type: "string", enum: ["upi", "card", "netbanking"] } } } } },
    async (req) => {
      const c = requireCaller(req, ["user"]);
      const charged = await inTx(db, async (tx) => {
        const { rows } = await tx.query("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [req.params.id]);
        const p = rows[0];
        if (!p || p.payer_id !== c.id) throw new HttpError(404, "not_found");
        if (p.status !== "pending") return p;
        const r = await provider.charge(p.amount_paise, req.body.method, p.id);
        if (!r.ok) throw new HttpError(402, "payment_failed", "The payment did not go through");
        await tx.query("UPDATE payments SET status = 'paid', method = $2, provider_ref = $3, paid_at = now() WHERE id = $1", [p.id, req.body.method, r.providerRef]);
        await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise, ref) VALUES ($1,$2,$3,'charge',$4,$5)", [p.id, p.case_id, `payer:${c.id}`, p.amount_paise, r.providerRef]);
        return p;
      });
      await internalCall(CASE_URL, `/internal/sittings/${charged.sitting_id}/paid`, { method: "POST", body: {} });
      return { payment: await paymentView(charged.id) };
    },
  );

  app.get<{ Querystring: { caseId: string } }>("/payments", async (req) => {
    const c = requireCaller(req);
    if (!req.query.caseId) throw new HttpError(400, "case_required");
    const { rows } = await db.query("SELECT id, payer_id FROM payments WHERE case_id = $1 ORDER BY created_at", [req.query.caseId]);
    if (rows.length && rows[0].payer_id !== c.id && !isAdmin(c)) throw new HttpError(404, "not_found");
    const payments = await Promise.all(rows.map((r) => paymentView(r.id)));
    const totals = payments.reduce((t, p) => ({ paid: t.paid + (p.status === "pending" ? 0 : p.amountPaise), refunded: t.refunded + p.refundedPaise }), { paid: 0, refunded: 0 });
    return { payments, totals };
  });

  app.get("/payouts/me", async (req) => {
    const c = requireCaller(req, ["psychologist", "scholar"]);
    const acct = `expert:${c.id}`;
    const [payouts, earned, open] = await Promise.all([
      db.query("SELECT id, case_id, amount_paise, status, released_at, paid_at FROM payouts WHERE expert_id = $1 ORDER BY released_at DESC LIMIT 100", [c.id]),
      db.query("SELECT COALESCE(sum(amount_paise),0)::int AS n FROM ledger WHERE account = $1", [acct]),
      // earned on cases still open: shows as "on hold until the case closes"
      db.query("SELECT COALESCE(sum(l.amount_paise),0)::int AS n FROM ledger l WHERE l.account = $1 AND NOT EXISTS (SELECT 1 FROM payouts o WHERE o.expert_id = $2 AND o.case_id = l.case_id)", [acct, c.id]),
    ]);
    return { payouts: payouts.rows, totalEarnedPaise: earned.rows[0].n, onHoldPaise: open.rows[0].n };
  });

  // ---- admin
  app.get("/admin/payments", async (req) => {
    requireAdmin(req);
    const { rows } = await db.query("SELECT id, case_id, sitting_id, label, minutes, amount_paise, refunded_paise, status, method, provider_ref, created_at FROM payments ORDER BY created_at DESC LIMIT 200");
    return { payments: rows };
  });

  app.get("/admin/payouts", async (req) => {
    requireAdmin(req);
    const { rows } = await db.query(
      `SELECT o.*, (SELECT l.expert_name FROM payment_lines l WHERE l.expert_id = o.expert_id LIMIT 1) AS expert_name,
         (SELECT p.label FROM payments p WHERE p.case_id = o.case_id LIMIT 1) AS first_sitting
       FROM payouts o ORDER BY (o.status = 'released') DESC, o.released_at DESC LIMIT 200`,
    );
    return { payouts: rows };
  });

  app.post<{ Params: { id: string } }>("/admin/payouts/:id/mark-paid", async (req) => {
    requireAdmin(req);
    const { rowCount } = await db.query("UPDATE payouts SET status = 'paid', paid_at = now() WHERE id = $1 AND status = 'released'", [req.params.id]);
    if (!rowCount) throw new HttpError(409, "not_released");
    return { ok: true };
  });

  app.get("/admin/revenue/summary", async (req) => {
    requireAdmin(req);
    const { rows } = await db.query(
      `SELECT kind, COALESCE(sum(amount_paise),0)::bigint AS total FROM ledger GROUP BY kind`,
    );
    const by = Object.fromEntries(rows.map((r) => [r.kind, Number(r.total)]));
    const payouts = await db.query("SELECT status, COALESCE(sum(amount_paise),0)::bigint AS total FROM payouts GROUP BY status");
    return {
      collectedPaise: by.charge ?? 0,
      refundedPaise: by.refund ?? 0,
      platformPaise: (by.platform_fee ?? 0) + (by.no_join_platform ?? 0) + (by.forfeit ?? 0),
      expertsPaise: (by.expert_share ?? 0) + (by.no_join_expert ?? 0),
      payouts: Object.fromEntries(payouts.rows.map((r) => [r.status, Number(r.total)])),
    };
  });

  // v5 analytics: money by month (India time), last 12 months, newest first
  app.get("/admin/revenue/monthly", async (req) => {
    requireAdmin(req);
    const { rows } = await db.query(
      `SELECT to_char(date_trunc('month', created_at AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM') AS month, kind, COALESCE(sum(amount_paise),0)::bigint AS total
         FROM ledger WHERE created_at > now() - interval '12 months' GROUP BY 1, 2 ORDER BY 1 DESC`,
    );
    const months = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const m = months.get(r.month) ?? {};
      m[r.kind] = Number(r.total);
      months.set(r.month, m);
    }
    return {
      months: [...months].map(([month, by]) => ({
        month,
        collectedPaise: by.charge ?? 0,
        refundedPaise: by.refund ?? 0,
        platformPaise: (by.platform_fee ?? 0) + (by.no_join_platform ?? 0) + (by.forfeit ?? 0),
        expertsPaise: (by.expert_share ?? 0) + (by.no_join_expert ?? 0),
      })),
    };
  });

  // ---- internal
  // money back goes to whoever paid: the family's card, the sponsor's card, or back into the credit
  // it came from (a sponsor's leftover credit is refunded when the case closes; a gift stays a gift)
  async function refund(tx: pg.PoolClient, p: Record<string, any>, amount: number) {
    if (amount <= 0) return;
    if (p.payer_kind === "credit") {
      await tx.query("UPDATE credits SET used_paise = used_paise - $2 WHERE id = $1", [p.credit_id, amount]);
      await tx.query("INSERT INTO ledger (payment_id, case_id, credit_id, account, kind, amount_paise) VALUES ($1,$2,$3,$4,'credit_return',$5)", [p.id, p.case_id, p.credit_id, `credit:${p.credit_id}`, amount]);
    } else {
      const r = await provider.refund(p.provider_ref, amount);
      const account = p.payer_kind === "sponsor" ? `sponsor:${p.sponsor_id}` : `payer:${p.payer_id}`;
      await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise, ref) VALUES ($1,$2,$3,'refund',$4,$5)", [p.id, p.case_id, account, amount, r.refundRef]);
    }
    await tx.query("UPDATE payments SET refunded_paise = refunded_paise + $2 WHERE id = $1", [p.id, amount]);
  }

  // collected and platform share per case, so case-service can group revenue by dispute type
  app.get("/internal/revenue/by-case", async (req) => {
    requireInternal(req);
    const { rows } = await db.query(
      `SELECT case_id,
         COALESCE(sum(amount_paise) FILTER (WHERE kind = 'charge'),0)::bigint AS collected,
         COALESCE(sum(amount_paise) FILTER (WHERE kind = 'refund'),0)::bigint AS refunded,
         COALESCE(sum(amount_paise) FILTER (WHERE kind IN ('platform_fee','no_join_platform','forfeit')),0)::bigint AS platform
       FROM ledger WHERE case_id IS NOT NULL GROUP BY case_id`,
    );
    return { cases: rows.map((r) => ({ caseId: r.case_id, collectedPaise: Number(r.collected), refundedPaise: Number(r.refunded), platformPaise: Number(r.platform) })) };
  });

  app.post<{ Body: { sittingId: string; billableMinutes: number; expertsPresent: string[]; noJoin: boolean } }>("/internal/settle", async (req) => {
    requireInternal(req);
    const { sittingId, billableMinutes, expertsPresent, noJoin } = req.body;
    return inTx(db, async (tx) => {
      const { rows } = await tx.query("SELECT * FROM payments WHERE sitting_id = $1 FOR UPDATE", [sittingId]);
      const p = rows[0];
      // no payment means a free sitting; settled means a repeated call
      if (!p || p.status !== "paid") return { ok: true, skipped: true };
      const lines = await tx.query("SELECT expert_id, rate_paise FROM payment_lines WHERE payment_id = $1", [p.id]);
      const s = settle(p.amount_paise, lines.rows.map((l) => ({ expertId: l.expert_id, ratePaise: l.rate_paise })), billableMinutes, expertsPresent, noJoin);
      for (const e of s.experts) {
        if (e.amount > 0) await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise) VALUES ($1,$2,$3,$4,$5)", [p.id, p.case_id, `expert:${e.expertId}`, noJoin ? "no_join_expert" : "expert_share", e.amount]);
      }
      if (s.platform > 0) await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise) VALUES ($1,$2,'platform',$3,$4)", [p.id, p.case_id, noJoin ? "no_join_platform" : "platform_fee", s.platform]);
      await refund(tx, p, s.refund);
      await tx.query("UPDATE payments SET status = $2, settled_at = now() WHERE id = $1", [p.id, s.refund === p.amount_paise ? "refunded" : "settled"]);
      return { ok: true, settlement: s };
    });
  });

  // case closed: anything paid but never held is refunded in full, then each expert's earnings
  // on the case become a payout
  // forfeit true = closed for a breach of the conduct terms: paid sittings that never happened
  // are settled to the panel as if held in full (20% fee as usual) instead of refunded.
  // forfeit "platform" = the family went silent after day 30: Patch Up keeps what's left
  app.post<{ Body: { caseId: string; forfeit?: boolean | "platform" } }>("/internal/cases/close", async (req) => {
    requireInternal(req);
    const { caseId, forfeit } = req.body;
    const returned = await inTx(db, async (tx) => {
      const open = await tx.query("SELECT * FROM payments WHERE case_id = $1 AND status = 'paid' FOR UPDATE", [caseId]);
      for (const p of open.rows) {
        if (forfeit === "platform") {
          const left = p.amount_paise - p.refunded_paise;
          if (left > 0) await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise) VALUES ($1,$2,'platform','forfeit',$3)", [p.id, p.case_id, left]);
          await tx.query("UPDATE payments SET status = 'settled', settled_at = now() WHERE id = $1", [p.id]);
          continue;
        }
        if (forfeit) {
          const lines = await tx.query("SELECT expert_id, rate_paise FROM payment_lines WHERE payment_id = $1", [p.id]);
          const ls = lines.rows.map((l) => ({ expertId: l.expert_id, ratePaise: l.rate_paise }));
          const s = settle(p.amount_paise, ls, p.minutes, ls.map((l) => l.expertId), false);
          for (const e of s.experts) {
            if (e.amount > 0) await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise) VALUES ($1,$2,$3,'expert_share',$4)", [p.id, p.case_id, `expert:${e.expertId}`, e.amount]);
          }
          if (s.platform > 0) await tx.query("INSERT INTO ledger (payment_id, case_id, account, kind, amount_paise) VALUES ($1,$2,'platform','platform_fee',$3)", [p.id, p.case_id, s.platform]);
          await refund(tx, p, s.refund);
          await tx.query("UPDATE payments SET status = 'settled', settled_at = now() WHERE id = $1", [p.id]);
          continue;
        }
        await refund(tx, p, p.amount_paise - p.refunded_paise);
        await tx.query("UPDATE payments SET status = 'refunded', settled_at = now() WHERE id = $1", [p.id]);
      }
      await tx.query("UPDATE payments SET status = 'refunded' WHERE case_id = $1 AND status = 'pending'", [caseId]);
      await tx.query(
        `INSERT INTO payouts (expert_id, case_id, amount_paise)
         SELECT substring(account from 8)::uuid, case_id, sum(amount_paise) FROM ledger
         WHERE case_id = $1 AND account LIKE 'expert:%' GROUP BY account, case_id HAVING sum(amount_paise) > 0
         ON CONFLICT (expert_id, case_id) DO NOTHING`,
        [caseId],
      );
      // after the sittings: whatever a sponsor paid ahead and wasn't spent goes back to them
      return refundSponsorCredits(tx, provider, caseId);
    });
    if (returned.length) {
      const q = await internalCall<{ caseName: string; caseLanguage: string }>(CASE_URL, `/internal/cases/${caseId}/pay-view`).catch(() => null);
      for (const r of returned.filter((x) => /^[6-9]\d{9}$/.test(x.phone))) {
        await internalCall(NOTIFY_URL, "/internal/sms", { method: "POST", body: { phone: r.phone, template: "sponsor_refund", body: msg(q?.caseLanguage, "sponsor_refund", { case: q?.caseName ?? "Your family's case", amount: inr(r.amount) }) } }).catch(() => null);
      }
    }
    return { ok: true, sponsorRefunds: returned.length };
  });

  return app;
}
