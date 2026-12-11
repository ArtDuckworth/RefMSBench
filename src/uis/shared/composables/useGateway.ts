import {
  authenticateAccount,
  clearSession,
  createRequestScope,
  readSession,
  writeSession,
  validSession,
} from "../lib/gateway.mjs";

export function useGateway() {
  const config = useRuntimeConfig().public;
  const requiredRole = config.appRole as string;
  const session = reactive(readSession(globalThis.sessionStorage, requiredRole));
  const message = ref("");
  const error = ref(false);
  const busy = ref(false);
  let activeCommand: symbol | null = null;
  const scope = createRequestScope();
  onBeforeUnmount(() => scope.dispose());
  function logout() {
    activeCommand = null;
    busy.value = false;
    scope.reset();
    clearSession(globalThis.sessionStorage);
    session.token = "";
    session.user = null;
    message.value = "";
    error.value = false;
  }
  function applyResult(result: any, label: string) {
    if (result.kind === "cancelled") return;
    error.value = !result.ok;
    message.value = result.ok
      ? `${label} ${result.status}`
      : `${label}: ${result.body?.error?.message || result.raw || "Request failed"}`;
  }
  async function request(path: string, options: any = {}) {
    const token = session.token;
    const result = await scope.request(config.gatewayUrl as string, path, { ...options, token });
    if (result.status === 401 && token) {
      logout();
      error.value = true;
      message.value = "Your session expired. Please sign in again.";
      return { ...result, kind: "cancelled" };
    }
    if (!result.ok && !options.expectedStatuses?.includes(result.status)) applyResult(result, path);
    return result;
  }
  async function runCommand(work: () => Promise<unknown>) {
    if (busy.value) return;
    busy.value = true;
    const command = Symbol();
    activeCommand = command;
    try {
      await work();
    } catch {
      if (activeCommand === command) {
        error.value = true;
        message.value =
          "The operation could not finish. Refresh before retrying.";
      }
    } finally {
      if (activeCommand === command) {
        activeCommand = null;
        busy.value = false;
      }
    }
  }
  async function authenticate(credentials: { email: string; password: string }, register: boolean) {
    const result = await authenticateAccount(request, requiredRole, credentials, register);
    applyResult(result, "Sign in");
    if (!result.ok) return;
    const token = result.body?.accessToken;
    const user = result.body?.user || result.body;
    if (!validSession(token, user, requiredRole)) {
      error.value = true;
      message.value = validSession(token, user)
        ? `Please sign in with a ${requiredRole} account.`
        : "The gateway returned an incomplete sign-in response.";
      return;
    }
    scope.reset();
    writeSession(token, user, globalThis.sessionStorage);
    session.token = token;
    session.user = user;
  }
  return {
    session,
    message,
    error,
    busy,
    request,
    logout,
    applyResult,
    runCommand,
    authenticate,
  };
}
