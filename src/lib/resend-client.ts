import { Resend } from 'resend';

export const REQUEST_TIMEOUT_MS = 30_000;

type ResendOptions = ConstructorParameters<typeof Resend>[1];

export class TimeoutResend extends Resend {
  private readonly timeoutMs: number;

  constructor(key?: string, options?: ResendOptions & { timeoutMs?: number }) {
    super(key, options);
    this.timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  override async fetchRequest<T>(
    path: string,
    options: { signal?: AbortSignal | null; method?: string } = {},
  ) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    const result = await super.fetchRequest<T>(path, { ...options, signal });
    if (result.error && timeout.aborted) {
      const seconds = this.timeoutMs / 1000;
      const method = (options.method ?? 'GET').toUpperCase();
      // A request that changes something (e.g. sending an email) may have
      // been processed even though the response never arrived; retrying it
      // blindly could repeat it.
      const message =
        method === 'GET'
          ? `The Resend API did not respond within ${seconds} s.`
          : `The Resend API did not respond within ${seconds} s. The request may still have been processed (for example, the email may have been sent), so check its result before retrying.`;
      return { ...result, error: { ...result.error, message } };
    }
    return result;
  }
}
