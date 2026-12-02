const key = process.env.FIREBASE_WEB_API_KEY;
if (key && !/^AIza[\w-]{35}$/.test(key)) {
  throw new Error("Configure FIREBASE_WEB_API_KEY com a chave Web do projeto Firebase.");
}

export const managedAuth = Boolean(key);

type Endpoint = "signInWithIdp" | "signUp" | "signInWithPassword" | "lookup" | "sendOobCode" | "resetPassword";
interface Identity {
  localId?: string;
  email?: string;
  emailVerified?: boolean;
}
interface FirebaseResponse {
  needConfirmation?: boolean;
  email?: string;
  requestType?: string;
  idToken?: string;
  users?: Identity[];
  error?: { message?: string; details?: { reason?: string }[] };
}

async function request(endpoint: Endpoint, body: Record<string, unknown>) {
  const url = new URL(`https://identitytoolkit.googleapis.com/v1/accounts:${endpoint}`);
  url.searchParams.set("key", key!);
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { "Content-Type": "application/json", "X-Firebase-Locale": "pt-BR" },
    body: JSON.stringify(body),
  });
  const result = await response.json() as FirebaseResponse;
  const reason = /^([A-Z][A-Z_]+)(?:$|[ :])/.exec(result.error?.message ?? "")?.[1];
  const detail = result.error?.details?.find(({ reason }) => /^[A-Z_]+$/.test(reason ?? ""))?.reason;
  if (response.ok) return { status: response.status, result, reason };
  if (body.requestType === "PASSWORD_RESET" && ["EMAIL_NOT_FOUND", "USER_NOT_FOUND", "USER_DISABLED"].includes(reason ?? "")) {
    return { status: 202, result, reason };
  }
  let failure: { status: number; code: string } | undefined;
  if (response.status === 429 || reason === "TOO_MANY_ATTEMPTS_TRY_LATER" || reason === "QUOTA_EXCEEDED") {
    failure = { status: 429, code: "RATE_LIMITED" };
  } else if (reason === "OPERATION_NOT_ALLOWED" || reason === "PASSWORD_LOGIN_DISABLED" || reason === "CONFIGURATION_NOT_FOUND") {
    failure = { status: 503, code: "FIREBASE_EMAIL_PASSWORD_DISABLED" };
  } else if (response.status === 401 || response.status === 403 || detail?.startsWith("API_KEY_") ||
      reason === "API_KEY_INVALID" || reason === "PROJECT_NOT_FOUND") {
    failure = { status: 503, code: "FIREBASE_API_ACCESS" };
  } else if (reason === "WEAK_PASSWORD" || reason === "PASSWORD_DOES_NOT_MEET_REQUIREMENTS") {
    failure = { status: 400, code: "PASSWORD_REQUIREMENTS" };
  } else if (endpoint === "sendOobCode") {
    failure = { status: 503, code: "FIREBASE_EMAIL_DELIVERY" };
  }
  if (failure && failure.status >= 500) {
    console.warn("[auth] Firebase", { endpoint, code: failure.code, reason: detail ?? reason ?? response.status });
  }
  return { status: failure?.status ?? response.status, result, reason, code: failure?.code };
}

export async function authRequest(action: "login" | "register" | "resend", email: string, password: string) {
  try {
    const { status, result, reason, code } = await request(action === "register" ? "signUp" : "signInWithPassword", {
      email, password, returnSecureToken: true,
    });
    if (action === "register" && reason === "EMAIL_EXISTS") return { status: 202 };
    if (status !== 200) return { status, code };
    if (!result.idToken) return { status: 503 };

    const identity = await request("lookup", { idToken: result.idToken });
    if (identity.status !== 200) return { status: identity.status, code: identity.code };
    const user = identity.result.users?.[0];
    if (user?.email?.toLowerCase() !== email || !user.localId) return { status: 400 };

    if (action === "login") return { status: user.emailVerified ? 200 : 403, user };
    if (user.emailVerified) return { status: 202 };
    const delivery = await request("sendOobCode", { requestType: "VERIFY_EMAIL", idToken: result.idToken });
    return { status: delivery.status === 200 ? 202 : delivery.status, code: delivery.code };
  } catch {
    return { status: 503 };
  }
}

export async function firebaseGoogleIdentity(idToken: string, requestUri: string) {
  const signIn = await request("signInWithIdp", {
    postBody: new URLSearchParams({ id_token: idToken, providerId: "google.com" }).toString(),
    requestUri, returnSecureToken: true,
  });
  if (signIn.status !== 200 || !signIn.result.idToken || signIn.result.needConfirmation) return null;
  const account = await request("lookup", { idToken: signIn.result.idToken });
  const user = account.result.users?.[0];
  if (account.status !== 200 || user?.emailVerified !== true || !user.email || !user.localId) return null;
  return { localId: user.localId, email: user.email.toLowerCase() };
}


export async function requestPasswordReset(email: string) {
  const { status } = await request("sendOobCode", { requestType: "PASSWORD_RESET", email });
  return status === 200 || status === 202 ? 202 : status;
}

export async function resetPasswordWithCode(oobCode: string, newPassword?: string) {
  const payload = newPassword === undefined ? { oobCode } : { oobCode, newPassword };
  const { status, code, result } = await request("resetPassword", payload);
  if (status !== 200) return { status, code };
  const email = result.email?.trim().toLowerCase();
  if (!email || result.requestType !== "PASSWORD_RESET") return { status: 400 };
  return { status: 200, email };
}
