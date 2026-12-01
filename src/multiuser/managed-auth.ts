const url = process.env.SUPABASE_URL && new URL(process.env.SUPABASE_URL);
const key = process.env.SUPABASE_PUBLISHABLE_KEY;

if (Boolean(url) !== Boolean(key) || (url && (url.protocol !== "https:" || url.href !== url.origin + "/")) ||
  (key && !key.startsWith("sb_publishable_"))) {
  throw new Error("Configure SUPABASE_URL HTTPS e SUPABASE_PUBLISHABLE_KEY juntas.");
}

export const managedAuth = Boolean(url && key);

interface Identity {
  id?: string;
  email?: string;
  email_confirmed_at?: string;
}

export async function authRequest(action: "login" | "register" | "verify" | "resend", email: string, secret: string) {
  const paths = { login: "token?grant_type=password", register: "signup", verify: "verify", resend: "resend" };
  const body = action === "verify" ? { email, token: secret, type: "email" }
    : action === "resend" ? { email, type: "signup" }
    : { email, password: secret };
  try {
    const response = await fetch(new URL(`/auth/v1/${paths[action]}`, url || undefined), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
      headers: { apikey: key!, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json() as { user?: Identity; access_token?: string; error_code?: string };
    return { ok: response.ok, status: response.status, ...result };
  } catch {
    return { ok: false, status: 503 };
  }
}
