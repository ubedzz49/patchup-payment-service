# Patch Up payment-service

Money, in integer paise, through an append-only ledger. A sitting is priced from the rates frozen on the case (experts on a free case count as zero) and paid before the room opens. When the sitting ends it is settled from real attendance:

- Each expert who attended earns rate × minutes held, **minus Patch Up's 20%**, taken from the expert's side.
- Unused minutes and absent experts go back to the payer (49 of 60 minutes held → 11 refunded).
- The other party never joined: 90% back, 8% to the attending experts by rate ratio, 2% to Patch Up.
- On close, anything paid but not held is refunded in full and each expert's earnings become a payout an admin marks paid.

The provider is a strategy: `sandbox` locally, Razorpay Route / Cashfree escrow later.

| Route | Who |
|---|---|
| `POST /payments/checkout`, `/payments/:id/confirm`, `GET /payments?caseId` | family |
| `GET /payouts/me` | experts |
| `/admin/payments`, `/admin/payouts`, `/admin/payouts/:id/mark-paid`, `/admin/revenue/summary` | admin |
| `/internal/settle`, `/internal/cases/close` | services |

v2: `/internal/cases/close` takes `forfeit: true` for a conduct closure. Paid sittings that never happened are then settled to the panel as if held in full (the usual 20% fee) instead of refunded.

## Run

Part of the local stack (see `local-dev`). On its own:

```
npm ci
npm run build && npm test
DATABASE_URL=... DB_SCHEMA=payments npm start
```

Migrations in `migrations/` run on start.
