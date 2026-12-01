const key = process.env.FIREBASE_WEB_API_KEY;
if (key && !/^AIza[\w-]{35}$/.test(key)) {
  throw new Error("Configure FIREBASE_WEB_API_KEY com a chave Web do projeto Firebase.");
}

export const managedAuth = Boolean(key);

type Endpoint = "signUp" | "signInWithPassword" | "lookup" | "sendOobCode";
interface Identity {
  localId?: string;
  email?: string;
  emailVerified?: boolean;
}
interface FirebaseResponse {
  idToken?: string;
  users?: Identity[];
  error?: { message?: string };
}

async function request(endpoint: Endpoint, body: Record<string, unknown>) {
  const url = new URL(`https://identitytoolkit.googleapis.com/v1/accounts:${endpoint}`);
  url.searchParams.set("key", key!);
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json() as FirebaseResponse;
  const reason = result.error?.message ?? "";
  if (response.status === 429 || /^(TOO_MANY_ATTEMPTS_TRY_LATER|QUOTA_EXCEEDED)/.test(reason)) {
    return { status: 429, result };
  }
  return { status: response.status, result };
}

export async function authRequest(action: "login" | "register" | "resend", email: string, password: string) {
  try {
    const { status, result } = await request(action === "register" ? "signUp" : "signInWithPassword", {
      email, password, returnSecureToken: true,
    });
    if (action === "register" && result.error?.message === "EMAIL_EXISTS") return { status: 202 };
    if (status !== 200) return { status };
    if (!result.idToken) return { status: 503 };

    const identity = await request("lookup", { idToken: result.idToken });
    if (identity.status !== 200) return { status: identity.status };
    const user = identity.result.users?.[0];
    if (user?.email?.toLowerCase() !== email || !user.localId) return { status: 400 };

    if (action === "login") return { status: user.emailVerified ? 200 : 403, user };
    if (user.emailVerified) return { status: 202 };
    const delivery = await request("sendOobCode", { requestType: "VERIFY_EMAIL", idToken: result.idToken });
    return { status: delivery.status === 200 ? 202 : delivery.status };
  } catch {
    return { status: 503 };
  }
}
