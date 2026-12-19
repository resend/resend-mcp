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
    options: { signal?: AbortSignal | null } = {},
  ) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout;
    return super.fetchRequest<T>(path, { ...options, signal });
  }
}
