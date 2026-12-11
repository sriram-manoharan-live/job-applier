import type { Locator } from 'playwright';

declare const authorizationBrand: unique symbol;

export type SubmitAuthorization = { readonly [authorizationBrand]: true };
type TargetElement = Awaited<ReturnType<Locator['elementHandle']>>;
export type ConsumeSubmitAuthorization = (
  token: SubmitAuthorization,
  target: Locator,
  element: TargetElement,
  operation: string,
) => Promise<boolean>;
const trustedConsumers = new WeakSet<ConsumeSubmitAuthorization>();

export async function verifySubmitAuthorization(
  consume: ConsumeSubmitAuthorization | undefined,
  ...args: Parameters<ConsumeSubmitAuthorization>
): Promise<boolean> {
  return consume !== undefined && trustedConsumers.has(consume) && await consume(...args);
}

/**
 * The submission gate owns this authority. It passes only consume to the guard
 * and calls issue after its R17 checks. Each authority has its own token set.
 */
export function createSubmitAuthority() {
  const pending = new WeakMap<SubmitAuthorization, {
    target: Locator;
    element: TargetElement;
    operation: string;
  }>();
  const consume: ConsumeSubmitAuthorization = async (token, target, element, operation) => {
    const scope = pending.get(token);
    if (scope?.target !== target || scope.operation !== operation) return false;
    // Remove the token before any awaited cleanup. A competing action must lose
    // even if it has already found the same pending grant.
    pending.delete(token);
    try {
      return await scope.element.evaluate((authorized, resolved) => authorized === resolved, element);
    } catch {
      return false;
    } finally {
      await Promise.allSettled([scope.element.dispose()]);
    }
  };
  trustedConsumers.add(consume);
  return {
    consume,
    async issue(target: Locator, operation: string): Promise<SubmitAuthorization> {
      const element = await target.elementHandle({ timeout: 5_000 });
      const token = Object.freeze({}) as SubmitAuthorization;
      pending.set(token, { target, element, operation });
      return token;
    },
  };
}
