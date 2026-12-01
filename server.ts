import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { MercadoPagoConfig, Payment, User } from 'mercadopago';
import {
  verifyMercadoPagoWebhookSignature,
  buildWebhookUrl,
  isPublicNotificationUrl,
  resolveIdempotencyKey,
  mapMpStatusToOrderStatus,
  computeAuthoritativeAmount,
  computeAuthoritativePricing
} from './src/utils/mpSecurity.ts';

dotenv.config();

const currentFilename =
  typeof import.meta !== 'undefined' && import.meta.url
    ? fileURLToPath(import.meta.url)
    : path.resolve(process.cwd(), 'server.ts');
const currentDirname = path.dirname(currentFilename);

export const app = express();
const PORT = Number(process.env.PORT) || 3000;
const IS_SERVERLESS = Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);

app.use(express.json({ limit: '1mb' }));

// =========================================================================
// 0. CONFIGURAÇÃO SEGURA DE CREDENCIAIS (EXCLUSIVO BACKEND VIA process.env)
// =========================================================================
function getMpRuntimeConfig() {
  const publicKey = (
    process.env.MP_PUBLIC_KEY ||
    process.env.MERCADO_PAGO_PUBLIC_KEY ||
    process.env.VITE_MP_PUBLIC_KEY ||
    process.env.VITE_MERCADO_PAGO_PUBLIC_KEY ||
    ''
  ).trim();
  const accessToken = (
    process.env.MP_ACCESS_TOKEN ||
    process.env.MERCADO_PAGO_ACCESS_TOKEN ||
    ''
  ).trim();
  const envRaw = (
    process.env.MP_ENVIRONMENT ||
    process.env.MERCADO_PAGO_ENVIRONMENT ||
    ''
  )
    .trim()
    .toLowerCase();

  let environment: 'sandbox' | 'production';
  if (envRaw === 'sandbox' || envRaw === 'test' || envRaw === 'teste') {
    environment = 'sandbox';
  } else if (
    envRaw === 'production' ||
    envRaw === 'prod' ||
    envRaw === 'producao' ||
    envRaw === 'produção'
  ) {
    environment = 'production';
  } else {
    // Official Mercado Pago production keys start with APP_USR-; test keys start with TEST-
    const isProdCredentials =
      accessToken.startsWith('APP_USR-') || publicKey.startsWith('APP_USR-');
    environment = isProdCredentials ? 'production' : 'sandbox';
  }

  const webhookSecret = (process.env.MP_WEBHOOK_SECRET || '').trim();
  const rawExplicitSiteUrl = (
    process.env.SITE_URL ||
    process.env.APP_URL ||
    process.env.URL ||
    process.env.DEPLOY_PRIME_URL ||
    ''
  ).trim();
  const normalizedExplicitSiteUrl = rawExplicitSiteUrl
    ? /^https?:\/\//i.test(rawExplicitSiteUrl)
      ? rawExplicitSiteUrl
      : `https://${rawExplicitSiteUrl.toLowerCase()}`
    : '';
  const siteUrl = normalizedExplicitSiteUrl || 'https://rifashowgpn.com.br';
  const webhookUrl = buildWebhookUrl(siteUrl);

  return {
    environment,
    publicKey,
    accessToken,
    webhookSecret,
    siteUrl,
    hasExplicitSiteUrl: Boolean(normalizedExplicitSiteUrl),
    webhookUrl
  };
}

function createMercadoPagoPaymentClient(): { payment: Payment; user: User; config: ReturnType<typeof getMpRuntimeConfig> } | null {
  const config = getMpRuntimeConfig();
  if (!config.accessToken) {
    return null;
  }
  const mpClient = new MercadoPagoConfig({
    accessToken: config.accessToken,
    options: { timeout: 12000 }
  });
  return {
    payment: new Payment(mpClient),
    user: new User(mpClient),
    config
  };
}

// =========================================================================
// 0B. INTEGRAÇÃO FIRESTORE REST API (LEITURA AUTORITATIVA SEM IAM)
// =========================================================================
interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

let cachedFirebaseCfg: FirebaseAppletConfig | null = null;

function getFirebaseAppletConfig(): FirebaseAppletConfig | null {
  if (cachedFirebaseCfg) return cachedFirebaseCfg;
  const candidates = [
    path.resolve(currentDirname, 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json')
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
        if (parsed?.projectId) {
          cachedFirebaseCfg = {
            projectId: String(parsed.projectId),
            firestoreDatabaseId: parsed.firestoreDatabaseId ? String(parsed.firestoreDatabaseId) : '(default)'
          };
          return cachedFirebaseCfg;
        }
      }
    } catch {
      // try next
    }
  }
  return null;
}

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map((item: any) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

async function fetchFirestoreDocRest(collectionName: string, docId: string): Promise<Record<string, any> | null> {
  const fbCfg = getFirebaseAppletConfig();
  if (!fbCfg || !/^[a-zA-Z0-9_-]{1,128}$/.test(docId)) return null;
  const dbId = encodeURIComponent(fbCfg.firestoreDatabaseId || '(default)');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fbCfg.projectId)}/databases/${dbId}/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;

  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const raw: any = await res.json();
    if (!raw?.fields) return null;
    const decoded: Record<string, any> = { id: docId };
    for (const [k, v] of Object.entries(raw.fields)) {
      decoded[k] = decodeFirestoreValue(v);
    }
    return decoded;
  } catch (err: any) {
    console.warn(`[Firestore REST] Erro ao buscar ${collectionName}/${docId}:`, err?.message || err);
    return null;
  }
}

// Verificação criptográfica de Firebase ID Token (RS256 com certificados públicos do Google, sem IAM)
let cachedGoogleCerts: { certs: Record<string, string>; fetchedAt: number } | null = null;
const ADMIN_GOOGLE_EMAIL = (process.env.ADMIN_GOOGLE_EMAIL || 'onegretedesign@gmail.com').trim().toLowerCase();

async function getGoogleSecureTokenCerts(): Promise<Record<string, string>> {
  if (cachedGoogleCerts && Date.now() - cachedGoogleCerts.fetchedAt < 3600_000) {
    return cachedGoogleCerts.certs;
  }
  const res = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com');
  if (!res.ok) {
    throw new Error('Falha ao obter certificados públicos do Google.');
  }
  const certs = (await res.json()) as Record<string, string>;
  cachedGoogleCerts = { certs, fetchedAt: Date.now() };
  return certs;
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ uid: string; email: string; emailVerified: boolean } | null> {
  const fbCfg = getFirebaseAppletConfig();
  if (!fbCfg || !idToken || typeof idToken !== 'string') return null;

  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    if (header.alg !== 'RS256' || !header.kid) return null;

    const certs = await getGoogleSecureTokenCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const signatureValid = verifier.verify(cert, Buffer.from(parts[2], 'base64url'));
    if (!signatureValid) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== fbCfg.projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${fbCfg.projectId}`) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    return {
      uid: payload.sub,
      email: String(payload.email || '').trim().toLowerCase(),
      emailVerified: Boolean(payload.email_verified)
    };
  } catch {
    return null;
  }
}

// =========================================================================
// 1. BANCO DE DADOS CENTRALIZADO DO SERVIDOR (Cross-Device Real-Time Store)
// =========================================================================
const STORE_DIR = path.resolve(currentDirname, 'data');
const STORE_FILE = path.resolve(STORE_DIR, 'rifas_store.json');
const FALLBACK_STORE_FILE = '/tmp/rifashowgpn_store.json';
let activeStoreFile = STORE_FILE;

const DEFAULT_CAMPAIGN = {
  id: 'camp_part_negra',
  title: 'Show Completo do Grupo Part Negra',
  description: 'Que tal ter um show completo do Grupo Part Negra para seu evento, sua confraternização por apenas R$ 30,00 por número (e acima de 5 números sai por R$ 20,00 cada)! Podendo escolher a data que preferir!',
  price_per_ticket: 30.00,
  bulk_price_per_ticket: 20.00,
  bulk_min_exclusive: 5,
  total_tickets: 1000,
  imageUrl: 'https://i.postimg.cc/PqCc2GLm/fundo.png',
  status: 'active',
  createdAt: new Date().toISOString(),
  featured: true
};

interface AdminAuthRecord {
  username: string;
  salt: string;
  hash: string;
  claimedAt: string;
}

interface ServerStore {
  campaigns: any[];
  orders: any[];
  tickets: any[];
  adminAuth?: AdminAuthRecord | null;
  lastUpdated: number;
}

function loadStore(): ServerStore {
  const bundledCwdFile = path.resolve(process.cwd(), 'data', 'rifas_store.json');
  const candidates = IS_SERVERLESS
    ? [FALLBACK_STORE_FILE, STORE_FILE, bundledCwdFile]
    : [STORE_FILE, bundledCwdFile, FALLBACK_STORE_FILE];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const raw = fs.readFileSync(candidate, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.campaigns)) {
          const camp = parsed.campaigns.find((c: any) => c.id === 'camp_part_negra');
          if (camp) {
            camp.price_per_ticket = 30.00;
            camp.bulk_price_per_ticket = 20.00;
            camp.bulk_min_exclusive = 5;
            camp.total_tickets = 1000;
            camp.description = DEFAULT_CAMPAIGN.description;
          } else {
            parsed.campaigns = [DEFAULT_CAMPAIGN];
          }
        }
        activeStoreFile = IS_SERVERLESS ? FALLBACK_STORE_FILE : candidate;
        return {
          campaigns: parsed.campaigns || [DEFAULT_CAMPAIGN],
          orders: parsed.orders || [],
          tickets: parsed.tickets || [],
          adminAuth: parsed.adminAuth || null,
          lastUpdated: parsed.lastUpdated || Date.now()
        };
      }
    } catch (err) {
      console.error(`[Store] Erro ao carregar arquivo ${candidate}:`, err);
    }
  }

  const initialStore: ServerStore = {
    campaigns: [DEFAULT_CAMPAIGN],
    orders: [],
    tickets: [],
    adminAuth: null,
    lastUpdated: Date.now()
  };
  activeStoreFile = IS_SERVERLESS ? FALLBACK_STORE_FILE : STORE_FILE;
  saveStore(initialStore);
  return initialStore;
}

function saveStore(storeData: ServerStore) {
  storeData.lastUpdated = Date.now();
  const serialized = JSON.stringify(storeData, null, 2);
  try {
    const dir = path.dirname(activeStoreFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(activeStoreFile, serialized, 'utf-8');
  } catch (err) {
    if (activeStoreFile !== FALLBACK_STORE_FILE) {
      try {
        activeStoreFile = FALLBACK_STORE_FILE;
        fs.writeFileSync(FALLBACK_STORE_FILE, serialized, 'utf-8');
        return;
      } catch (fallbackErr) {
        console.error('[Store] Erro ao salvar fallback /tmp:', fallbackErr);
      }
    }
    console.error('[Store] Erro ao salvar arquivo local:', err);
  }
}

const store: ServerStore = loadStore();

// =========================================================================
// 1B. AUTENTICAÇÃO SEGURA DO PAINEL ADMIN (Bearer Assinado HMAC-SHA256)
// =========================================================================
const revokedAdminTokens = new Set<string>();
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSigningSecret(): string {
  const envSecret = (
    process.env.ADMIN_SESSION_SECRET ||
    process.env.ADMIN_PASSCODE ||
    process.env.MP_ACCESS_TOKEN ||
    ''
  ).trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(`rifashowgpn-session:${envSecret}`).digest('hex');
  }
  if (store.adminAuth?.hash && store.adminAuth?.salt) {
    return crypto
      .createHash('sha256')
      .update(`rifashowgpn-session:${store.adminAuth.hash}:${store.adminAuth.salt}`)
      .digest('hex');
  }
  return EPHEMERAL_SESSION_SECRET;
}

function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function issueAdminToken(username: string): string {
  const payload = {
    u: username,
    exp: Date.now() + ADMIN_SESSION_TTL_MS,
    jti: crypto.randomBytes(12).toString('hex')
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(encoded)
    .digest('hex');
  return `${encoded}.${signature}`;
}

function verifyAdminToken(token: string): { username: string; expiresAt: number } | null {
  if (!token || revokedAdminTokens.has(token)) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;

  const encoded = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!/^[a-f0-9]{64}$/i.test(providedSig)) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(encoded)
    .digest('hex');
  if (!constantTimeStringEqual(providedSig.toLowerCase(), expectedSig.toLowerCase())) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8'));
    if (!parsed || typeof parsed.u !== 'string' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Date.now()) {
      return null;
    }
    return { username: parsed.u, expiresAt: parsed.exp };
  } catch {
    return null;
  }
}

function requireAdminAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ status: 'error', message: 'Autenticação administrativa necessária.' });
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const session = verifyAdminToken(token);
  if (!session) {
    return res.status(401).json({ status: 'error', message: 'Sessão administrativa expirada ou inválida.' });
  }
  (req as any).adminUser = session.username;
  next();
}

app.use('/api/admin', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  next();
});

app.get('/api/admin/auth-status', (_req, res) => {
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  const configured = Boolean(store.adminAuth || envPasscode);
  return res.status(200).json({
    status: 'success',
    configured,
    mode: store.adminAuth ? 'claimed' : envPasscode ? 'env' : 'claim_required'
  });
});

app.post('/api/admin/claim', (req, res) => {
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  if (envPasscode || store.adminAuth) {
    return res.status(409).json({
      status: 'error',
      message: 'A senha de administrador já foi configurada. Faça login normalmente.'
    });
  }

  const username = String(req.body?.username || 'Admin').trim().slice(0, 40) || 'Admin';
  const password = String(req.body?.password || '').trim();
  if (password.length < 6) {
    return res.status(400).json({
      status: 'error',
      message: 'A senha deve ter pelo menos 6 caracteres.'
    });
  }

  const { salt, hash } = hashPasscode(password);
  store.adminAuth = {
    username,
    salt,
    hash,
    claimedAt: new Date().toISOString()
  };
  saveStore(store);

  const token = issueAdminToken(username);
  return res.status(200).json({
    status: 'success',
    token,
    username
  });
});

app.post('/api/admin/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '').trim();
  const envUsername = (process.env.ADMIN_USERNAME || '').trim();
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();

  if (!username || !password) {
    return res.status(400).json({ status: 'error', message: 'Informe usuário e senha de acesso.' });
  }

  if (!store.adminAuth && !envPasscode) {
    return res.status(409).json({
      status: 'error',
      message: 'Administrador ainda não configurado. Defina a senha inicial primeiro.'
    });
  }

  if (envPasscode && envUsername) {
    const envUserMatches = envUsername.toLowerCase() === username.toLowerCase();
    const envPassMatches = constantTimeStringEqual(password, envPasscode);
    if (envUserMatches && envPassMatches) {
      const token = issueAdminToken(envUsername);
      return res.status(200).json({ status: 'success', token, username: envUsername });
    }
    return res.status(401).json({ status: 'error', message: 'Login ou senha incorretos.' });
  }

  if (store.adminAuth) {
    const candidate = hashPasscode(password, store.adminAuth.salt);
    const hashMatches = constantTimeStringEqual(candidate.hash, store.adminAuth.hash);
    const userMatches = store.adminAuth.username.toLowerCase() === username.toLowerCase();

    if (hashMatches && userMatches) {
      const token = issueAdminToken(store.adminAuth.username);
      return res.status(200).json({ status: 'success', token, username: store.adminAuth.username });
    }
    return res.status(401).json({ status: 'error', message: 'Login ou senha incorretos.' });
  }

  if (envPasscode) {
    const envPassMatches = constantTimeStringEqual(password, envPasscode);
    if (envPassMatches) {
      const token = issueAdminToken(username);
      return res.status(200).json({ status: 'success', token, username });
    }
  }

  return res.status(401).json({ status: 'error', message: 'Login ou senha incorretos.' });
});

app.post('/api/admin/firebase-login', async (req, res) => {
  try {
    const idToken = String(req.body?.idToken || '').trim();
    if (!idToken) {
      return res.status(400).json({ status: 'error', message: 'Token Google ausente.' });
    }
    const verified = await verifyFirebaseIdToken(idToken);
    if (!verified || !verified.emailVerified || verified.email !== ADMIN_GOOGLE_EMAIL) {
      return res.status(403).json({
        status: 'error',
        message: 'Esta conta Google não possui permissão de administrador.'
      });
    }
    const token = issueAdminToken(verified.email);
    return res.status(200).json({
      status: 'success',
      token,
      username: verified.email
    });
  } catch (err: any) {
    console.error('[Admin Firebase Login] Erro:', err?.message || err);
    return res.status(500).json({ status: 'error', message: 'Erro ao validar sessão Google.' });
  }
});

app.post('/api/admin/logout', (req, res) => {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    revokedAdminTokens.add(authHeader.slice('Bearer '.length).trim());
  }
  return res.status(200).json({ status: 'success' });
});

// =========================================================================
// 2. SERVER-SENT EVENTS (SSE): Transmissão em Tempo Real para Todos os Aparelhos
// =========================================================================
const sseClients = new Set<express.Response>();

function broadcastStoreUpdate(eventType: string = 'state_change', extraData: any = {}) {
  const payload = JSON.stringify({
    type: eventType,
    state: getPublicState(),
    extra: extraData,
    timestamp: Date.now()
  });

  for (const client of sseClients) {
    try {
      client.write(`data: ${payload}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

function getPublicState() {
  const soldTickets = new Set<number>();
  const reservedTickets = new Set<number>();

  for (const ord of store.orders) {
    if (ord.status === 'paid' && Array.isArray(ord.selected_numbers)) {
      ord.selected_numbers.forEach((n: number) => soldTickets.add(Number(n)));
    } else if (ord.status === 'pending' && Array.isArray(ord.selected_numbers)) {
      ord.selected_numbers.forEach((n: number) => reservedTickets.add(Number(n)));
    }
  }

  for (const t of store.tickets) {
    if (t.status === 'paid') {
      soldTickets.add(Number(t.number));
    } else if (t.status === 'reserved') {
      reservedTickets.add(Number(t.number));
    }
  }

  const total = store.campaigns[0]?.total_tickets || 1000;
  const soldArray = Array.from(soldTickets).sort((a, b) => a - b);
  const reservedArray = Array.from(reservedTickets).sort((a, b) => a - b);

  return {
    campaigns: store.campaigns,
    orders: store.orders,
    tickets: store.tickets,
    soldNumbers: soldArray,
    reservedNumbers: reservedArray,
    totalTickets: total,
    soldCount: soldArray.length,
    availableCount: Math.max(0, total - soldArray.length - reservedArray.length),
    lastUpdated: store.lastUpdated
  };
}

/**
 * Helper: Synchronizes an order & its tickets based on an authoritative Mercado Pago Payment response.
 */
function syncOrderWithMpPayment(
  orderIndex: number,
  mpPayment: {
    id?: string | number;
    status?: string;
    status_detail?: string;
    transaction_amount?: number;
    payment_method_id?: string;
    date_approved?: string;
    point_of_interaction?: any;
  }
) {
  const order = store.orders[orderIndex];
  const mpStatus = String(mpPayment.status || 'pending').toLowerCase();
  const mappedOrderStatus = mapMpStatusToOrderStatus(mpStatus);
  const nowIso = new Date().toISOString();
  const paidAt = mappedOrderStatus === 'paid' ? (mpPayment.date_approved || order.paidAt || nowIso) : order.paidAt;
  const qrData = mpPayment.point_of_interaction?.transaction_data;

  const updatedOrder = {
    ...order,
    status: mappedOrderStatus,
    mp_status: mpStatus,
    mp_status_detail: mpPayment.status_detail || order.mp_status_detail || '',
    payment_method_id: mpPayment.payment_method_id || order.payment_method_id || '',
    paymentId: mpPayment.id ? String(mpPayment.id) : order.paymentId,
    pix_payment_id: mpPayment.id ? String(mpPayment.id) : order.pix_payment_id,
    pix_code: qrData?.qr_code || order.pix_code,
    paidAt,
    paymentDetails: {
      method: mpPayment.payment_method_id || 'mercadopago',
      amount: Number(mpPayment.transaction_amount ?? order.total_amount)
    }
  };

  store.orders[orderIndex] = updatedOrder;

  if (Array.isArray(order.selected_numbers)) {
    if (mappedOrderStatus === 'paid') {
      order.selected_numbers.forEach((num: number) => {
        const tIndex = store.tickets.findIndex((t) => Number(t.number) === Number(num));
        const ticketData = {
          id: `t_${num}`,
          campaign_id: order.campaign_id || 'camp_part_negra',
          number: Number(num),
          status: 'paid',
          buyer_id: order.buyer_phone,
          buyer_name: order.buyer_name,
          order_id: order.id,
          updatedAt: paidAt || nowIso
        };
        if (tIndex >= 0) store.tickets[tIndex] = ticketData;
        else store.tickets.push(ticketData);
      });
    } else if (mappedOrderStatus === 'rejected' || mappedOrderStatus === 'expired') {
      // Release tickets held by this failed/cancelled/refunded order so others can pick them
      store.tickets = store.tickets.filter((t) => t.order_id !== order.id);
    } else {
      // Pending: keep reserved
      order.selected_numbers.forEach((num: number) => {
        const tIndex = store.tickets.findIndex((t) => Number(t.number) === Number(num));
        if (tIndex < 0) {
          store.tickets.push({
            id: `t_${num}`,
            campaign_id: order.campaign_id || 'camp_part_negra',
            number: Number(num),
            status: 'reserved',
            buyer_id: order.buyer_phone,
            buyer_name: order.buyer_name,
            order_id: order.id,
            updatedAt: nowIso
          });
        }
      });
    }
  }

  return updatedOrder;
}

// Endpoint SSE: Cada aparelho/computador conecta aqui para receber atualizações na hora
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const initialPayload = JSON.stringify({
    type: 'initial_state',
    state: getPublicState(),
    timestamp: Date.now()
  });
  res.write(`data: ${initialPayload}\n\n`);

  // Em ambiente serverless (Netlify Functions), encerra após o snapshot inicial (o cliente usa polling automático)
  if (IS_SERVERLESS) {
    return res.end();
  }

  sseClients.add(res);

  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(res);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(res);
  });
});

// Endpoint REST para obter estado completo
app.get('/api/state', (_req, res) => {
  return res.status(200).json({
    status: 'success',
    ...getPublicState()
  });
});

// =========================================================================
// 3. MERCADO PAGO CHECKOUT BRICKS — ROTAS DE CONFIGURAÇÃO E PAGAMENTO
// =========================================================================

// Public safe config (NEVER returns MP_ACCESS_TOKEN or MP_WEBHOOK_SECRET)
app.get('/api/mp/config', (_req, res) => {
  const cfg = getMpRuntimeConfig();
  return res.status(200).json({
    status: 'success',
    environment: cfg.environment,
    publicKey: cfg.publicKey,
    hasPublicKey: Boolean(cfg.publicKey),
    hasAccessToken: Boolean(cfg.accessToken),
    hasWebhookSecret: Boolean(cfg.webhookSecret),
    configured: Boolean(cfg.publicKey && cfg.accessToken),
    siteUrl: cfg.siteUrl,
    webhookUrl: cfg.webhookUrl
  });
});

// Admin-only payment configuration inspection (status + non-secret metadata only)
app.get('/api/mp/admin-config', requireAdminAuth, (_req, res) => {
  const cfg = getMpRuntimeConfig();
  const maskedPublicKey = cfg.publicKey
    ? `${cfg.publicKey.slice(0, 12)}...${cfg.publicKey.slice(-4)}`
    : '';

  return res.status(200).json({
    status: 'success',
    environment: cfg.environment,
    siteUrl: cfg.siteUrl,
    webhookUrl: cfg.webhookUrl,
    fields: {
      MP_ENVIRONMENT: {
        configured: true,
        value: cfg.environment,
        scope: 'backend_and_frontend'
      },
      MP_PUBLIC_KEY: {
        configured: Boolean(cfg.publicKey),
        preview: maskedPublicKey,
        scope: 'frontend_public'
      },
      MP_ACCESS_TOKEN: {
        configured: Boolean(cfg.accessToken),
        scope: 'backend_secret_only'
      },
      MP_WEBHOOK_SECRET: {
        configured: Boolean(cfg.webhookSecret),
        scope: 'backend_secret_only'
      },
      SITE_URL: {
        configured: cfg.hasExplicitSiteUrl,
        value: cfg.siteUrl,
        scope: 'backend_webhook'
      }
    }
  });
});

// Admin-only Mercado Pago connectivity check (runs purely on the server)
app.post('/api/mp/test-connection', requireAdminAuth, async (_req, res) => {
  const mp = createMercadoPagoPaymentClient();
  if (!mp) {
    return res.status(400).json({
      status: 'error',
      message: 'MP_ACCESS_TOKEN não configurado nas variáveis de ambiente do servidor.'
    });
  }

  try {
    const me = await mp.user.get();
    return res.status(200).json({
      status: 'success',
      environment: mp.config.environment,
      account: {
        id: me.id,
        nickname: me.nickname,
        site_id: me.site_id,
        email: me.email
      }
    });
  } catch (err: any) {
    return res.status(400).json({
      status: 'error',
      message: err?.message || 'Não foi possível validar o MP_ACCESS_TOKEN junto à API do Mercado Pago.'
    });
  }
});

// -------------------------------------------------------------------------
// ROTA 1: POST /api/mp/process-payment
// Recebe formData do Payment Brick + orderId + dados do cliente,
// calcula transaction_amount no backend, envia X-Idempotency-Key (UUID),
// salva payment_id e status no store, e retorna id, status e status_detail.
// -------------------------------------------------------------------------
app.post('/api/mp/process-payment', async (req, res) => {
  try {
    const mp = createMercadoPagoPaymentClient();
    if (!mp) {
      return res.status(503).json({
        status: 'error',
        message: 'Gateway Mercado Pago não configurado no servidor (MP_ACCESS_TOKEN ausente).'
      });
    }

    const { formData, orderId, payer } = req.body || {};
    if (!formData || typeof formData !== 'object') {
      return res.status(400).json({
        status: 'error',
        message: 'Payload do Payment Brick (formData) ausente ou inválido.'
      });
    }

    if (!orderId || typeof orderId !== 'string') {
      return res.status(400).json({
        status: 'error',
        message: 'Identificador do pedido (orderId) é obrigatório.'
      });
    }

    let orderIndex = store.orders.findIndex((o) => o.id === orderId);
    let order: any = orderIndex >= 0 ? store.orders[orderIndex] : null;

    // Fonte autoritativa na nuvem: lê o pedido diretamente do Firebase Firestore
    if (!order) {
      const firestoreOrder = await fetchFirestoreDocRest('orders', orderId);
      if (firestoreOrder) {
        order = firestoreOrder;
      }
    }

    if (!order) {
      return res.status(404).json({
        status: 'error',
        message: 'Pedido não encontrado no banco de dados. Atualize a página e tente novamente.'
      });
    }

    if (order.status === 'paid') {
      return res.status(200).json({
        status: 'success',
        id: String(order.paymentId || order.pix_payment_id || ''),
        payment_id: String(order.paymentId || order.pix_payment_id || ''),
        payment_status: 'approved',
        status_detail: 'accredited',
        transaction_amount: order.total_amount,
        order_id: order.id,
        order_status: 'paid'
      });
    }

    const firestoreCampaign = order.campaign_id
      ? await fetchFirestoreDocRest('campaigns', String(order.campaign_id))
      : null;

    const activeCampaign =
      firestoreCampaign ||
      store.campaigns.find((c: any) => c.id === order.campaign_id) ||
      store.campaigns[0] ||
      DEFAULT_CAMPAIGN;

    const ticketCount = Array.isArray(order.selected_numbers) ? order.selected_numbers.length : 0;
    if (ticketCount <= 0) {
      return res.status(400).json({
        status: 'error',
        message: 'O pedido não possui números selecionados válidos.'
      });
    }

    // VALOR CALCULADO EXCLUSIVAMENTE NO BACKEND (1 a 5 = R$ 30,00 | acima de 5 = R$ 20,00 cada)
    const authoritativePricing = computeAuthoritativePricing(ticketCount, activeCampaign);
    const authoritativeAmount = authoritativePricing.totalAmount;

    // X-Idempotency-Key obrigatório com UUID único por tentativa
    const idempotencyKey = resolveIdempotencyKey(
      req.headers['x-idempotency-key'] || req.body?.idempotencyKey
    );

    const paymentMethodId = String(formData.payment_method_id || '').trim();
    if (!paymentMethodId) {
      return res.status(400).json({
        status: 'error',
        message: 'Método de pagamento (payment_method_id) não informado.'
      });
    }

    // Dados do pagador combinando Brick + dados validados do pedido
    const rawName = String(payer?.name || order.buyer_name || 'Participante').trim();
    const nameParts = rawName.split(/\s+/).filter(Boolean);
    const firstName = String(formData.payer?.first_name || nameParts[0] || 'Participante').slice(0, 60);
    const lastName = String(formData.payer?.last_name || nameParts.slice(1).join(' ') || 'Rifa').slice(0, 60);
    const payerEmail = String(formData.payer?.email || payer?.email || order.buyer_email || '').trim();
    const rawCpf = String(
      formData.payer?.identification?.number || payer?.cpf || order.buyer_cpf || ''
    ).replace(/\D/g, '');
    const idType = String(formData.payer?.identification?.type || 'CPF').toUpperCase();

    if (!payerEmail || !payerEmail.includes('@')) {
      return res.status(400).json({
        status: 'error',
        message: 'E-mail válido do comprador é obrigatório para processar o pagamento.'
      });
    }

    const paymentBody: Record<string, any> = {
      transaction_amount: authoritativeAmount,
      payment_method_id: paymentMethodId,
      description: `${activeCampaign.title} - Pedido #${order.id.slice(-6).toUpperCase()} (${ticketCount} cota${ticketCount > 1 ? 's' : ''})`.slice(0, 120),
      external_reference: order.id,
      payer: {
        email: payerEmail,
        first_name: firstName,
        last_name: lastName,
        ...(rawCpf
          ? {
              identification: {
                type: idType,
                number: rawCpf
              }
            }
          : {})
      },
      metadata: {
        order_id: order.id,
        campaign_id: activeCampaign.id,
        numeros: order.selected_numbers
      }
    };

    // Campos opcionais de Cartão de Crédito / Débito vindos do Payment Brick
    if (formData.token && typeof formData.token === 'string') {
      paymentBody.token = formData.token;
    }
    if (formData.installments !== undefined && formData.installments !== null) {
      const installmentsNum = Math.max(1, Math.min(24, Math.floor(Number(formData.installments))));
      if (Number.isFinite(installmentsNum)) {
        paymentBody.installments = installmentsNum;
      }
    }
    if (formData.issuer_id !== undefined && formData.issuer_id !== null && String(formData.issuer_id).trim() !== '') {
      paymentBody.issuer_id = formData.issuer_id;
    }

    // Expiração de 15 min para pagamentos Pix
    if (paymentMethodId === 'pix') {
      paymentBody.date_of_expiration = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    }

    // Envia notification_url apenas se SITE_URL for público (Mercado Pago rejeita localhost)
    if (isPublicNotificationUrl(mp.config.webhookUrl)) {
      paymentBody.notification_url = mp.config.webhookUrl;
    }

    const mpResponse = await mp.payment.create({
      body: paymentBody,
      requestOptions: { idempotencyKey }
    });

    const mappedOrderStatus =
      mpResponse.status === 'approved'
        ? 'paid'
        : mpResponse.status === 'rejected' || mpResponse.status === 'cancelled'
          ? 'rejected'
          : 'pending';

    if (orderIndex >= 0) {
      const updatedOrder = syncOrderWithMpPayment(orderIndex, mpResponse);
      saveStore(store);
      broadcastStoreUpdate('mp_payment_processed', {
        orderId: updatedOrder.id,
        paymentId: String(mpResponse.id),
        mpStatus: mpResponse.status
      });
    }

    return res.status(200).json({
      status: 'success',
      id: String(mpResponse.id),
      payment_id: String(mpResponse.id),
      payment_status: mpResponse.status || 'pending',
      status_detail: mpResponse.status_detail || '',
      transaction_amount: Number(mpResponse.transaction_amount ?? authoritativeAmount),
      pricing: authoritativePricing,
      payment_method_id: mpResponse.payment_method_id || paymentMethodId,
      order_id: order.id,
      order_status: mappedOrderStatus,
      idempotency_key: idempotencyKey
    });
  } catch (error: any) {
    console.error('[MP Process Payment] Erro:', error?.message || error);
    const mpCause = Array.isArray(error?.cause) && error.cause[0]?.description
      ? error.cause[0].description
      : null;
    const statusCode = Number(error?.status) >= 400 && Number(error?.status) < 500 ? Number(error.status) : 500;
    return res.status(statusCode).json({
      status: 'error',
      message: mpCause || error?.message || 'Falha ao processar o pagamento no Mercado Pago.'
    });
  }
});

// -------------------------------------------------------------------------
// ROTA 2: POST /api/mp/webhook
// Valida assinatura HMAC-SHA256 `x-signature` usando MP_WEBHOOK_SECRET,
// consulta o status real na API do Mercado Pago e atualiza o pedido.
// -------------------------------------------------------------------------
app.post('/api/mp/webhook', async (req, res) => {
  try {
    const cfg = getMpRuntimeConfig();
    if (!cfg.webhookSecret) {
      console.warn('[MP Webhook] MP_WEBHOOK_SECRET não configurado — rejeitando notificação não verificada.');
      return res.status(503).json({
        status: 'error',
        message: 'MP_WEBHOOK_SECRET não configurado no servidor.'
      });
    }

    const queryDataId = req.query?.['data.id'] || req.query?.id;
    const bodyDataId = req.body?.data?.id;
    const dataId = (queryDataId ?? bodyDataId ?? '') as string;

    const sigCheck = verifyMercadoPagoWebhookSignature({
      xSignature: req.headers['x-signature'],
      xRequestId: req.headers['x-request-id'],
      dataId,
      webhookSecret: cfg.webhookSecret
    });

    if (!sigCheck.valid) {
      console.warn('[MP Webhook] Assinatura inválida:', sigCheck.reason);
      return res.status(401).json({
        status: 'error',
        message: 'Assinatura do webhook inválida.'
      });
    }

    const eventType = String(req.body?.type || req.query?.topic || req.query?.type || '').toLowerCase();
    const action = String(req.body?.action || '').toLowerCase();
    const isPaymentEvent = eventType === 'payment' || action.startsWith('payment.');

    if (isPaymentEvent && dataId) {
      const mp = createMercadoPagoPaymentClient();
      if (mp) {
        try {
          const mpPayment = await mp.payment.get({ id: String(dataId) });
          const orderIndex = store.orders.findIndex(
            (o) =>
              String(o.paymentId) === String(mpPayment.id) ||
              String(o.pix_payment_id) === String(mpPayment.id) ||
              (mpPayment.external_reference && o.id === String(mpPayment.external_reference))
          );

          if (orderIndex >= 0) {
            const updatedOrder = syncOrderWithMpPayment(orderIndex, mpPayment);
            saveStore(store);
            broadcastStoreUpdate('mp_webhook_updated', {
              orderId: updatedOrder.id,
              paymentId: String(mpPayment.id),
              mpStatus: mpPayment.status
            });
          }
        } catch (mpErr: any) {
          console.error('[MP Webhook] Falha ao consultar pagamento na API:', mpErr?.message || mpErr);
        }
      }
    }

    return res.status(200).json({ received: true });
  } catch (err: any) {
    console.error('[MP Webhook] Erro inesperado:', err?.message || err);
    return res.status(500).json({ status: 'error', message: 'Erro interno ao processar webhook.' });
  }
});

// -------------------------------------------------------------------------
// ROTA 3: GET /api/mp/payment-status/:paymentId
// Consulta o status real do pagamento na API do Mercado Pago e sincroniza.
// -------------------------------------------------------------------------
app.get('/api/mp/payment-status/:paymentId', async (req, res) => {
  try {
    const paymentId = String(req.params.paymentId || '').trim();
    if (!paymentId || !/^[a-zA-Z0-9_-]{1,64}$/.test(paymentId)) {
      return res.status(400).json({ status: 'error', message: 'ID de pagamento inválido.' });
    }

    const mp = createMercadoPagoPaymentClient();
    if (!mp) {
      return res.status(503).json({
        status: 'error',
        message: 'MP_ACCESS_TOKEN não configurado no servidor.'
      });
    }

    const mpPayment = await mp.payment.get({ id: paymentId });
    const mpStatus = String(mpPayment.status || 'pending').toLowerCase();
    const isApproved = mpStatus === 'approved';

    const orderIndex = store.orders.findIndex(
      (o) =>
        String(o.paymentId) === String(mpPayment.id) ||
        String(o.pix_payment_id) === String(mpPayment.id) ||
        (mpPayment.external_reference && o.id === String(mpPayment.external_reference))
    );

    let matchedOrderId: string | null = null;
    if (orderIndex >= 0) {
      const prevStatus = store.orders[orderIndex].status;
      const prevMpStatus = store.orders[orderIndex].mp_status;
      const updatedOrder = syncOrderWithMpPayment(orderIndex, mpPayment);
      matchedOrderId = updatedOrder.id;

      if (prevStatus !== updatedOrder.status || prevMpStatus !== updatedOrder.mp_status) {
        saveStore(store);
        broadcastStoreUpdate('mp_payment_status_changed', {
          orderId: updatedOrder.id,
          paymentId: String(mpPayment.id),
          mpStatus
        });
      }
    }

    return res.status(200).json({
      status: 'success',
      id: String(mpPayment.id),
      payment_id: String(mpPayment.id),
      payment_status: mpStatus,
      status_detail: mpPayment.status_detail || '',
      is_approved: isApproved,
      transaction_amount: Number(mpPayment.transaction_amount || 0),
      date_approved: mpPayment.date_approved || null,
      payment_method_id: mpPayment.payment_method_id || '',
      order_id: matchedOrderId
    });
  } catch (error: any) {
    console.error('[MP Payment Status] Erro:', error?.message || error);
    const statusCode = Number(error?.status) >= 400 && Number(error?.status) < 500 ? Number(error.status) : 500;
    return res.status(statusCode).json({
      status: 'error',
      message: error?.message || 'Erro ao consultar status do pagamento.'
    });
  }
});

// =========================================================================
// 4. PEDIDOS E SINCRONIZAÇÃO CENTRALIZADA DA RIFA
// =========================================================================

// Salvar / Criar Pedido Centrado no Servidor (com cálculo autoritativo e bloqueio de conflitos)
app.post('/api/orders', (req, res) => {
  try {
    const orderData = req.body;
    if (!orderData || !Array.isArray(orderData.selected_numbers) || orderData.selected_numbers.length === 0 || !orderData.buyer_name) {
      return res.status(400).json({ status: 'error', message: 'Dados incompletos do pedido.' });
    }

    const cleanNumbers: number[] = Array.from(
      new Set<number>(
        orderData.selected_numbers
          .map((n: any) => Math.floor(Number(n)))
          .filter((n: number) => Number.isFinite(n) && n >= 1)
      )
    ).sort((a, b) => a - b);

    const activeCampaign =
      store.campaigns.find((c: any) => c.id === (orderData.campaign_id || 'camp_part_negra')) ||
      store.campaigns[0] ||
      DEFAULT_CAMPAIGN;

    const maxTicket = Number(activeCampaign.total_tickets || 1000);
    if (cleanNumbers.length === 0 || cleanNumbers.some((n) => n < 1 || n > maxTicket)) {
      return res.status(400).json({ status: 'error', message: 'Números selecionados fora do intervalo válido.' });
    }

    const orderId = orderData.id || ('ord_' + crypto.randomBytes(5).toString('hex'));

    // Conflict check against paid or reserved tickets belonging to another order
    const conflictingNumber = cleanNumbers.find((num) =>
      store.tickets.some(
        (t) =>
          Number(t.number) === num &&
          (t.status === 'paid' || t.status === 'reserved') &&
          t.order_id !== orderId
      )
    );

    if (conflictingNumber !== undefined) {
      return res.status(409).json({
        status: 'error',
        message: `O número ${conflictingNumber} já foi escolhido por outro participante.`
      });
    }

    const authoritativePricing = computeAuthoritativePricing(cleanNumbers.length, activeCampaign);

    const newOrder = {
      id: orderId,
      campaign_id: activeCampaign.id,
      buyer_name: String(orderData.buyer_name).trim().slice(0, 120),
      buyer_phone: String(orderData.buyer_phone || '').trim().slice(0, 30),
      buyer_cpf: String(orderData.buyer_cpf || '').replace(/\D/g, '').slice(0, 11),
      buyer_email: String(orderData.buyer_email || '').trim().slice(0, 120),
      selected_numbers: cleanNumbers,
      unit_price: authoritativePricing.unitPrice,
      regular_total: authoritativePricing.regularTotal,
      discount_amount: authoritativePricing.discountAmount,
      has_bulk_discount: authoritativePricing.hasBulkDiscount,
      total_amount: authoritativePricing.totalAmount,
      status: 'pending',
      createdAt: orderData.createdAt || new Date().toISOString()
    };

    const existingIndex = store.orders.findIndex((o) => o.id === orderId);
    if (existingIndex >= 0) {
      store.orders[existingIndex] = { ...store.orders[existingIndex], ...newOrder };
    } else {
      store.orders.unshift(newOrder);
    }

    cleanNumbers.forEach((num) => {
      const tIndex = store.tickets.findIndex((t) => Number(t.number) === num);
      const tData = {
        id: `t_${num}`,
        campaign_id: activeCampaign.id,
        number: num,
        status: 'reserved',
        buyer_id: newOrder.buyer_phone,
        buyer_name: newOrder.buyer_name,
        order_id: orderId,
        updatedAt: new Date().toISOString()
      };
      if (tIndex >= 0) store.tickets[tIndex] = tData;
      else store.tickets.push(tData);
    });

    saveStore(store);
    broadcastStoreUpdate('order_created', { orderId });

    return res.status(200).json({ status: 'success', order: newOrder });
  } catch (err: any) {
    console.error('Erro ao salvar pedido no servidor:', err);
    return res.status(500).json({ status: 'error', message: err?.message });
  }
});

// Baixa Manual de Pedido Pago (Exclusivo Admin autenticado)
app.post('/api/mark-paid', requireAdminAuth, (req, res) => {
  try {
    const { orderId, paymentId, paymentDetails } = req.body || {};
    if (!orderId && !paymentId) {
      return res.status(400).json({ status: 'error', message: 'Identificador do pedido ou pagamento ausente.' });
    }

    const orderIndex = store.orders.findIndex(
      (o) => o.id === orderId || (paymentId && (o.pix_payment_id === paymentId || o.paymentId === paymentId))
    );

    if (orderIndex < 0) {
      return res.status(404).json({ status: 'error', message: 'Pedido não encontrado.' });
    }

    const updatedOrder = syncOrderWithMpPayment(orderIndex, {
      id: paymentId || store.orders[orderIndex].paymentId || `ADMIN-${Date.now()}`,
      status: 'approved',
      status_detail: 'accredited',
      transaction_amount: paymentDetails?.amount ?? store.orders[orderIndex].total_amount,
      payment_method_id: paymentDetails?.method || 'pix',
      date_approved: new Date().toISOString()
    });

    saveStore(store);
    broadcastStoreUpdate('order_paid', { orderId: updatedOrder.id, numbers: updatedOrder.selected_numbers });

    return res.status(200).json({ status: 'success', order: updatedOrder });
  } catch (err: any) {
    console.error('Erro ao dar baixa centralizada:', err);
    return res.status(500).json({ status: 'error', message: err?.message });
  }
});

// Zerar / Restaurar Compras (Exclusivo Admin autenticado)
app.post('/api/reset-purchases', requireAdminAuth, (_req, res) => {
  try {
    store.orders = [];
    store.tickets = [];
    saveStore(store);
    broadcastStoreUpdate('purchases_reset');
    return res.status(200).json({ status: 'success', message: 'Todas as compras foram zeradas com sucesso.' });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message });
  }
});

// Compatibilidade: consulta de status legada redireciona para lógica real do Mercado Pago
app.get('/api/pix-status/:paymentId', async (req, res) => {
  req.url = `/api/mp/payment-status/${encodeURIComponent(req.params.paymentId)}`;
  (app as any).handle(req, res);
});

// Verificação em Lote de Pedidos Pendentes contra a API do Mercado Pago
app.post('/api/check-pending-orders', async (req, res) => {
  try {
    const { orders } = req.body || {};
    if (!Array.isArray(orders) || orders.length === 0) {
      return res.status(200).json({ status: 'success', approved: [] });
    }

    const mp = createMercadoPagoPaymentClient();
    if (!mp) {
      return res.status(200).json({ status: 'success', approved: [] });
    }

    const approvedList: Array<{ orderId: string; paymentId: string; amount: number; date_approved?: string }> = [];

    for (const item of orders.slice(0, 20)) {
      if (!item?.paymentId) continue;
      try {
        const mpPayment = await mp.payment.get({ id: String(item.paymentId) });
        if (mpPayment.status === 'approved') {
          approvedList.push({
            orderId: item.orderId,
            paymentId: String(mpPayment.id),
            amount: Number(mpPayment.transaction_amount || 0),
            date_approved: mpPayment.date_approved
          });

          const orderIndex = store.orders.findIndex(
            (o) =>
              o.id === item.orderId ||
              String(o.pix_payment_id) === String(item.paymentId) ||
              String(o.paymentId) === String(item.paymentId)
          );
          if (orderIndex >= 0 && store.orders[orderIndex].status !== 'paid') {
            syncOrderWithMpPayment(orderIndex, mpPayment);
          }
        }
      } catch {
        // Silently continue
      }
    }

    if (approvedList.length > 0) {
      saveStore(store);
      broadcastStoreUpdate('batch_orders_paid', { count: approvedList.length });
    }

    return res.status(200).json({ status: 'success', approved: approvedList });
  } catch (error: any) {
    console.error('Erro na checagem em lote:', error);
    return res.status(500).json({ status: 'error', message: error?.message });
  }
});

// Garante resposta JSON para rotas /api inexistentes ou erros de parse JSON
app.use('/api', (_req, res) => {
  return res.status(404).json({ status: 'error', message: 'Endpoint da API não encontrado.' });
});

app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (req.path.startsWith('/api')) {
    const statusCode = Number(err?.status || err?.statusCode) || 500;
    return res.status(statusCode).json({
      status: 'error',
      message: err?.message || 'Erro interno ao processar requisição.'
    });
  }
  return next(err);
});

// Integração do Vite SPA (dev via tsx) com fallback automático para dist/ (produção via node)
async function startServer() {
  const distPath = path.resolve(currentDirname, 'dist');
  const distIndexPath = path.resolve(distPath, 'index.html');
  const runningUnderTsx = process.execArgv.some((arg) => arg.includes('tsx'));
  const shouldServeStatic =
    process.env.NODE_ENV === 'production' ||
    (!runningUnderTsx && fs.existsSync(distIndexPath));

  let mountedVite = false;

  if (!shouldServeStatic) {
    try {
      const { createServer } = await import('vite');
      const vite = await createServer({
        server: { middlewareMode: true },
        appType: 'spa'
      });
      app.use(vite.middlewares);
      mountedVite = true;
    } catch (viteErr) {
      console.warn('[Server] Vite indisponível; servindo build estático dist/.', viteErr);
    }
  }

  if (!mountedVite) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(distIndexPath);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Servidor Rifashowgpn rodando na porta ${PORT} (${mountedVite ? 'dev/vite' : 'prod/dist'})`);
  });
}

const isDirectEntry =
  !IS_SERVERLESS &&
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(currentFilename);

if (isDirectEntry) {
  startServer();
}
