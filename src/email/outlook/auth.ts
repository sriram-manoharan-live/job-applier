import {
  InteractionRequiredAuthError,
  PublicClientApplication,
  type ICachePlugin,
  type TokenCacheContext,
} from "@azure/msal-node";
import type { Logger } from "../../log/index.ts";
import type { KeychainSecret } from "../../secrets/index.ts";
import { createFetchNetworkModule, type Fetch } from "./network.ts";

/** The only resource scope requested: delegated, read-only mail. No send, no write. */
export const OUTLOOK_SCOPES: readonly string[] = ["Mail.Read"];
/** Scopes a granted token may carry. MSAL adds the OpenID ones itself; User.Read is Graph's default. */
const ALLOWED_GRANTED = new Set(["mail.read", "openid", "profile", "offline_access", "email", "user.read"]);
/** Keychain service holding the serialized MSAL token cache (access and refresh tokens). */
export const OUTLOOK_KEYCHAIN_SERVICE = "job-applier:mail:outlook";

export class OutlookNotConnectedError extends Error {
  constructor(message = "Outlook is not connected. Run `apply mail connect outlook`.") {
    super(message);
    this.name = "OutlookNotConnectedError";
  }
}

export interface OutlookAuthOptions {
  /** Public-client (no secret) app registration id with device-code flow enabled. */
  clientId: string;
  /** Entra tenant: `common`, `consumers`, `organizations` or a tenant id/domain. */
  tenant?: string;
  /** Where the MSAL token cache is kept. */
  secret: KeychainSecret;
  fetch?: Fetch;
  logger?: Pick<Logger, "addSecret">;
}

export interface OutlookStatus {
  connected: boolean;
  account?: string;
}

export interface OutlookAuth {
  /** Device-code sign-in. `onCode` gets Microsoft's instruction text (URL and user code). */
  connect(onCode: (message: string) => void): Promise<{ account: string }>;
  /** A Mail.Read access token, refreshed silently when expired (or when `forceRefresh`). */
  getAccessToken(forceRefresh?: boolean): Promise<string>;
  status(): Promise<OutlookStatus>;
}

const scopeName = (scope: string): string => scope.slice(scope.lastIndexOf("/") + 1).toLowerCase();
/** The grant includes Mail.Read and nothing beyond read-only mail. */
const readOnly = (scopes: readonly string[]): boolean => {
  const granted = scopes.map(scopeName);
  return granted.includes("mail.read") && granted.every((scope) => ALLOWED_GRANTED.has(scope));
};
const BEYOND_READ_ONLY = "Outlook granted permissions beyond read-only mail";

/** The cache lives only in the Keychain; its writes wait (`hold`) until the grant is checked (`release`). */
function keychainCachePlugin(secret: KeychainSecret) {
  let holding = false;
  let pending: string | undefined;
  const plugin: ICachePlugin = {
    async beforeCacheAccess(context: TokenCacheContext) {
      if (pending !== undefined) {
        context.tokenCache.deserialize(pending);
        return;
      }
      const stored = await secret.get();
      if (stored) context.tokenCache.deserialize(stored);
    },
    async afterCacheAccess(context: TokenCacheContext) {
      // Only sign-in and refresh change the cache, and both hold: a write waits for its grant check.
      if (holding && context.cacheHasChanged) pending = context.tokenCache.serialize();
    },
  };
  return {
    plugin,
    hold() {
      holding = true;
      pending = undefined;
    },
    async release(commit: boolean) {
      holding = false;
      const value = pending;
      pending = undefined;
      if (commit && value !== undefined) await secret.set(value);
    },
  };
}

export function createOutlookAuth(options: OutlookAuthOptions): OutlookAuth {
  const cache = keychainCachePlugin(options.secret);
  const app = new PublicClientApplication({
    auth: {
      clientId: options.clientId,
      authority: `https://login.microsoftonline.com/${options.tenant ?? "common"}`,
    },
    cache: { cachePlugin: cache.plugin },
    system: {
      networkClient: createFetchNetworkModule(options.fetch ?? globalThis.fetch),
      // MSAL's own logging stays off: its messages can carry account details.
      loggerOptions: { loggerCallback: () => undefined, piiLoggingEnabled: false },
    },
  });
  const protect = (token: string) => options.logger?.addSecret(token);

  const account = async () => (await app.getTokenCache().getAllAccounts())[0];

  let queue: Promise<void> = Promise.resolve();
  const silentToken = async (forceRefresh: boolean): Promise<string> => {
    const signedIn = await account().catch(() => {
      throw new Error("Could not read the Outlook sign-in");
    });
    if (!signedIn) throw new OutlookNotConnectedError();
    // A refresh is saved only once its grant is known to be read-only.
    cache.hold();
    let commit = false;
    try {
      const result = await app.acquireTokenSilent({ account: signedIn, scopes: [...OUTLOOK_SCOPES], forceRefresh })
        .catch((error: unknown) => {
          throw error instanceof InteractionRequiredAuthError
            ? new OutlookNotConnectedError("The Outlook sign-in has expired. Run `apply mail connect outlook`.")
            : new Error("Could not get an Outlook access token");
        });
      protect(result.accessToken);
      // A later admin or user consent could widen what refreshed tokens carry: refuse to use or keep them.
      if (!readOnly(result.scopes)) {
        throw new OutlookNotConnectedError(`${BEYOND_READ_ONLY}; Outlook mail is not read until that is removed`);
      }
      commit = true;
      return result.accessToken;
    } finally {
      await cache.release(commit);
    }
  };

  return {
    async connect(onCode) {
      cache.hold();
      let committed = false;
      // MSAL errors can carry account or request details: only fixed messages leave here.
      const failed = () => { throw new Error("Outlook sign-in failed"); };
      try {
        const result = await app.acquireTokenByDeviceCode({
          scopes: [...OUTLOOK_SCOPES],
          deviceCodeCallback: (response) => onCode(response.message),
        }).catch(failed);
        if (!result?.account) throw new Error("Outlook sign-in did not complete");
        protect(result.accessToken);
        const tokenCache = app.getTokenCache();
        if (!readOnly(result.scopes)) {
          // Forget it in memory too; the held cache write is dropped below.
          await tokenCache.removeAccount(result.account).catch(failed);
          throw new Error(`${BEYOND_READ_ONLY}; the sign-in was not saved`);
        }
        // Reconnecting replaces the sign-in: only the account just signed in stays cached.
        const others = (await tokenCache.getAllAccounts().catch(failed))
          .filter((cached) => cached.homeAccountId !== result.account?.homeAccountId);
        for (const other of others) await tokenCache.removeAccount(other).catch(failed);
        await cache.release(true).catch(failed);
        committed = true;
        return { account: result.account.username };
      } finally {
        if (!committed) await cache.release(false);
      }
    },
    getAccessToken(forceRefresh = false) {
      // One at a time: the cache hold below is shared state.
      const run = queue.then(() => silentToken(forceRefresh));
      queue = run.then(() => undefined, () => undefined);
      return run;
    },
    async status() {
      const signedIn = await account().catch(() => undefined);
      return signedIn ? { connected: true, account: signedIn.username } : { connected: false };
    },
  };
}
