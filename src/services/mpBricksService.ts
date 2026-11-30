/**
 * Mercado Pago Checkout Bricks (SDK JS v2) Frontend Service
 * Security: NEVER handles MP_ACCESS_TOKEN or MP_WEBHOOK_SECRET.
 * Communicates strictly with backend endpoints (/api/mp/*).
 */

export interface MpPublicConfig {
  environment: 'sandbox' | 'production';
  publicKey: string;
  hasPublicKey: boolean;
  hasAccessToken: boolean;
  hasWebhookSecret: boolean;
  configured: boolean;
  siteUrl: string;
  webhookUrl: string;
}

export interface ProcessBrickPaymentRequest {
  formData: Record<string, any>;
  orderId: string;
  payer: {
    name: string;
    email: string;
    cpf: string;
  };
  idempotencyKey?: string;
}

export interface ProcessBrickPaymentResponse {
  status: 'success' | 'error';
  id?: string;
  payment_id?: string;
  payment_status?: string;
  status_detail?: string;
  transaction_amount?: number;
  payment_method_id?: string;
  order_id?: string;
  order_status?: string;
  idempotency_key?: string;
  message?: string;
}

export interface MpPaymentStatusResponse {
  status: 'success' | 'error';
  id?: string;
  payment_id?: string;
  payment_status?: string;
  status_detail?: string;
  is_approved?: boolean;
  transaction_amount?: number;
  date_approved?: string | null;
  payment_method_id?: string;
  order_id?: string | null;
  message?: string;
}

declare global {
  interface Window {
    MercadoPago?: new (publicKey: string, options?: { locale?: string }) => {
      bricks: () => {
        create: (
          brickName: 'payment' | 'statusScreen',
          containerId: string,
          settings: Record<string, any>
        ) => Promise<{ unmount: () => Promise<void> | void }>;
      };
    };
  }
}

const MP_SDK_SRC = 'https://sdk.mercadopago.com/js/v2';
let sdkLoadPromise: Promise<NonNullable<Window['MercadoPago']>> | null = null;

/**
 * Ensures the official Mercado Pago SDK JS v2 is loaded and ready.
 */
export function loadMercadoPagoSdk(): Promise<NonNullable<Window['MercadoPago']>> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('SDK do Mercado Pago disponível apenas no navegador.'));
  }

  if (window.MercadoPago) {
    return Promise.resolve(window.MercadoPago);
  }

  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector(`script[src="${MP_SDK_SRC}"]`) as HTMLScriptElement | null;

    const waitForGlobal = () => {
      let attempts = 0;
      const poll = setInterval(() => {
        attempts++;
        if (window.MercadoPago) {
          clearInterval(poll);
          resolve(window.MercadoPago);
        } else if (attempts > 100) {
          clearInterval(poll);
          sdkLoadPromise = null;
          reject(new Error('Tempo limite ao carregar o SDK v2 do Mercado Pago.'));
        }
      }, 100);
    };

    if (existingScript) {
      if (window.MercadoPago) {
        resolve(window.MercadoPago);
        return;
      }
      existingScript.addEventListener('load', () => {
        if (window.MercadoPago) resolve(window.MercadoPago);
        else waitForGlobal();
      });
      existingScript.addEventListener('error', () => {
        sdkLoadPromise = null;
        reject(new Error('Falha ao carregar o SDK JS v2 do Mercado Pago.'));
      });
      waitForGlobal();
      return;
    }

    const script = document.createElement('script');
    script.src = MP_SDK_SRC;
    script.async = true;
    script.onload = () => {
      if (window.MercadoPago) resolve(window.MercadoPago);
      else waitForGlobal();
    };
    script.onerror = () => {
      sdkLoadPromise = null;
      reject(new Error('Falha ao carregar o script do Mercado Pago SDK v2.'));
    };
    document.head.appendChild(script);
  });

  return sdkLoadPromise;
}

/**
 * Generates a unique UUID v4 for X-Idempotency-Key per payment attempt.
 */
export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Fetches non-secret Mercado Pago Checkout Bricks config from the backend.
 */
export async function fetchMpPublicConfig(): Promise<MpPublicConfig> {
  const res = await fetch('/api/mp/config', {
    credentials: 'include',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error('Não foi possível obter as configurações do Mercado Pago.');
  }
  const data = await res.json();
  return {
    environment: data.environment === 'production' ? 'production' : 'sandbox',
    publicKey: data.publicKey || '',
    hasPublicKey: Boolean(data.hasPublicKey),
    hasAccessToken: Boolean(data.hasAccessToken),
    hasWebhookSecret: Boolean(data.hasWebhookSecret),
    configured: Boolean(data.configured),
    siteUrl: data.siteUrl || '',
    webhookUrl: data.webhookUrl || ''
  };
}

/**
 * Sends Payment Brick formData + orderId + payer to POST /api/mp/process-payment
 * with a unique UUID X-Idempotency-Key header.
 */
export async function processBrickPayment(
  payload: ProcessBrickPaymentRequest
): Promise<ProcessBrickPaymentResponse> {
  const idempotencyKey = payload.idempotencyKey || generateIdempotencyKey();

  const res = await fetch('/api/mp/process-payment', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({
      formData: payload.formData,
      orderId: payload.orderId,
      payer: payload.payer,
      idempotencyKey
    })
  });

  const data: ProcessBrickPaymentResponse = await res.json().catch(() => ({
    status: 'error',
    message: 'Resposta inválida do servidor de pagamentos.'
  }));

  if (!res.ok || data.status === 'error') {
    throw new Error(data.message || 'Não foi possível concluir o pagamento. Tente novamente.');
  }

  return data;
}

/**
 * Polls GET /api/mp/payment-status/:paymentId for real-time confirmation (especially Pix).
 */
export async function fetchMpPaymentStatus(paymentId: string): Promise<MpPaymentStatusResponse> {
  const res = await fetch(`/api/mp/payment-status/${encodeURIComponent(paymentId)}`, {
    credentials: 'include',
    headers: { Accept: 'application/json' }
  });
  const data: MpPaymentStatusResponse = await res.json().catch(() => ({
    status: 'error',
    message: 'Erro ao consultar status do pagamento.'
  }));
  if (!res.ok) {
    throw new Error(data.message || 'Erro ao consultar status do pagamento.');
  }
  return data;
}
