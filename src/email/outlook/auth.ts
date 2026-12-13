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

/** The cache lives only in the Keychain; while `holding`, writes wait until the grant is checked. */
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
      if (!context.cacheHasChanged) return;
      const serialized = context.tokenCache.serialize();
      if (holding) pending = serialized;
      else await secret.set(serialized);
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
        const granted = result.scopes.map(scopeName);
        if (!granted.includes("mail.read") || granted.some((scope) => !ALLOWED_GRANTED.has(scope))) {
          // Forget it in memory too; the held cache write is dropped below.
          await app.getTokenCache().removeAccount(result.account).catch(failed);
          throw new Error("Outlook granted permissions beyond read-only mail; the sign-in was not saved");
        }
        await cache.release(true).catch(failed);
        committed = true;
        return { account: result.account.username };
      } finally {
        if (!committed) await cache.release(false);
      }
    },
    async getAccessToken(forceRefresh = false) {
      const signedIn = await account().catch(() => {
        throw new Error("Could not read the Outlook sign-in");
      });
      if (!signedIn) throw new OutlookNotConnectedError();
      const result = await app.acquireTokenSilent({ account: signedIn, scopes: [...OUTLOOK_SCOPES], forceRefresh })
        .catch((error: unknown) => {
          throw error instanceof InteractionRequiredAuthError
            ? new OutlookNotConnectedError("The Outlook sign-in has expired. Run `apply mail connect outlook`.")
            : new Error("Could not get an Outlook access token");
        });
      protect(result.accessToken);
      return result.accessToken;
    },
    async status() {
      const signedIn = await account().catch(() => undefined);
      return signedIn ? { connected: true, account: signedIn.username } : { connected: false };
    },
  };
}
