export interface TurnstileVerificationResult {
  success: boolean;
  errorCodes?: string[];
}

export async function verifyTurnstileToken(params: {
  token: string | undefined;
  secretKey: string;
  remoteIp?: string;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileVerificationResult> {
  if (!params.token) {
    return { success: false, errorCodes: ['missing-input-response'] };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    secret: params.secretKey,
    response: params.token,
  });
  if (params.remoteIp) {
    body.set('remoteip', params.remoteIp);
  }

  const res = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body,
  });

  if (!res.ok) {
    return { success: false, errorCodes: [`http-${res.status}`] };
  }

  const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
  return {
    success: Boolean(data.success),
    errorCodes: data['error-codes'],
  };
}
