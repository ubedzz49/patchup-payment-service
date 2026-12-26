import crypto from "node:crypto";

// strategy: local builds use the sandbox; Razorpay Route (escrow + split payouts) replaces it at launch
export interface PaymentProvider {
  readonly name: string;
  charge(amountPaise: number, method: string, reference: string): Promise<{ ok: boolean; providerRef: string }>;
  refund(providerRef: string, amountPaise: number): Promise<{ ok: boolean; refundRef: string }>;
}

export class SandboxProvider implements PaymentProvider {
  readonly name = "sandbox";
  async charge(_amount: number, _method: string, reference: string) {
    return { ok: true, providerRef: `sbx_pay_${reference.slice(0, 8)}_${crypto.randomBytes(4).toString("hex")}` };
  }
  async refund(providerRef: string) {
    return { ok: true, refundRef: `sbx_rfd_${providerRef.slice(8, 16)}_${crypto.randomBytes(4).toString("hex")}` };
  }
}
