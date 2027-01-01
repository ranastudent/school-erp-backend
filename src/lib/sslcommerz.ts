// SSLCommerz payment gateway (https://developer.sslcommerz.com/doc/v4/).
// Sandbox unless SSLCZ_LIVE=true. Needs SSLCZ_STORE_ID and SSLCZ_STORE_PASSWORD; without them
// online payment is simply switched off. A payment counts only after the validation API confirms
// it server-to-server: the browser redirect and the IPN are just hints.
import { HttpError } from "./http.js";

export function sslConfig() {
  const storeId = process.env.SSLCZ_STORE_ID ?? "";
  const password = process.env.SSLCZ_STORE_PASSWORD ?? "";
  const live = process.env.SSLCZ_LIVE === "true";
  const trim = (s: string) => s.replace(/\/+$/, "");
  return {
    enabled: Boolean(storeId && password),
    sandbox: !live,
    storeId,
    password,
    base: live ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com",
    // Where the gateway sends the browser and the IPN back to (Render sets RENDER_EXTERNAL_URL).
    apiUrl: trim(process.env.PUBLIC_API_URL ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${process.env.PORT ?? 4000}`),
    // Where the browser finally lands.
    appUrl: trim(process.env.FRONTEND_URL ?? (process.env.CORS_ORIGINS ?? "").split(",")[0]?.trim() ?? "http://localhost:3000"),
  };
}

export type SessionRequest = {
  tranId: string;
  amount: number;
  productName: string;
  customer: { name: string; email: string; phone: string; address: string };
};
export type Validation = {
  status: string; // VALID | VALIDATED | INVALID_TRANSACTION
  tran_id?: string;
  val_id?: string;
  amount?: string;
  currency?: string;
  card_type?: string;
  bank_tran_id?: string;
  risk_level?: string;
};

async function createSession(r: SessionRequest): Promise<{ url: string }> {
  const c = sslConfig();
  if (!c.enabled) throw new HttpError(503, "online_payment_disabled");
  const ret = (kind: string) => `${c.apiUrl}/api/payments/sslcommerz/return/${kind}`;
  const form = new URLSearchParams({
    store_id: c.storeId,
    store_passwd: c.password,
    total_amount: String(r.amount),
    currency: "BDT",
    tran_id: r.tranId,
    success_url: ret("success"),
    fail_url: ret("fail"),
    cancel_url: ret("cancel"),
    ipn_url: `${c.apiUrl}/api/payments/sslcommerz/ipn`,
    shipping_method: "NO",
    product_name: r.productName.slice(0, 250),
    product_category: "Education",
    product_profile: "non-physical-goods",
    cus_name: r.customer.name.slice(0, 50),
    cus_email: r.customer.email,
    cus_add1: r.customer.address.slice(0, 50),
    cus_city: "Dhaka",
    cus_country: "Bangladesh",
    cus_phone: r.customer.phone,
  });
  let data: { status?: string; GatewayPageURL?: string; failedreason?: string };
  try {
    const res = await fetch(`${c.base}/gwprocess/v4/api.php`, { method: "POST", body: form, signal: AbortSignal.timeout(20_000) });
    data = (await res.json()) as typeof data;
  } catch {
    throw new HttpError(502, "gateway_unreachable");
  }
  if (data.status !== "SUCCESS" || !data.GatewayPageURL) throw new HttpError(502, "gateway_error", { reason: data.failedreason ?? null });
  return { url: data.GatewayPageURL };
}

async function validate(valId: string): Promise<Validation> {
  const c = sslConfig();
  const q = new URLSearchParams({ val_id: valId, store_id: c.storeId, store_passwd: c.password, v: "1", format: "json" });
  try {
    const res = await fetch(`${c.base}/validator/api/validationserverAPI.php?${q}`, { signal: AbortSignal.timeout(20_000) });
    return (await res.json()) as Validation;
  } catch {
    return { status: "UNREACHABLE" };
  }
}

/** The calls to SSLCommerz, grouped so tests can replace them. */
export const gateway = { createSession, validate };

export function methodFromCardType(cardType?: string): "BKASH" | "NAGAD" | "ROCKET" | "CARD" | "BANK" | "OTHER" {
  const t = (cardType ?? "").toLowerCase();
  if (t.includes("bkash")) return "BKASH";
  if (t.includes("nagad")) return "NAGAD";
  if (t.includes("rocket") || t.includes("dbblmobile")) return "ROCKET";
  if (/visa|master|amex|card|unionpay/.test(t)) return "CARD";
  if (/internet|bank|ibbl|city|brac|ebl|dbbl/.test(t)) return "BANK";
  return "OTHER";
}
