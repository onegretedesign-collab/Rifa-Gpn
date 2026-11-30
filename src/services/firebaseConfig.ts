import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User as FirebaseUser
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  writeBatch,
  runTransaction,
  serverTimestamp,
  Timestamp
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { cleanPhone, cleanCpf, calculateTicketPricing } from '../utils/raffle';

// =========================================================================
// 1. REAL FIREBASE INITIALIZATION (Firestore + Google Auth)
// =========================================================================
const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const ADMIN_BOOTSTRAP_EMAIL = 'onegretedesign@gmail.com';

// Mandatory startup connectivity check
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
if (typeof window !== 'undefined') {
  testConnection();
}

// =========================================================================
// 2. STRUCTURED FIRESTORE ERROR HANDLER
// =========================================================================
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// =========================================================================
// 3. DATA MODELS & DEFAULT CAMPAIGN
// =========================================================================
export interface Campaign {
  id: string;
  title: string;
  description?: string;
  price_per_ticket: number;
  bulk_price_per_ticket?: number;
  bulk_min_exclusive?: number;
  total_tickets: number;
  imageUrl: string;
  status: 'active' | 'paused' | 'finished';
  createdAt: any;
  updatedAt?: any;
  featured?: boolean;
}

export interface Order {
  id: string;
  campaign_id: string;
  buyer_display_name?: string;
  buyer_name?: string;
  buyer_phone?: string;
  buyer_cpf?: string;
  buyer_email?: string;
  phone_hash?: string;
  phone_last4?: string;
  selected_numbers: number[];
  unit_price?: number;
  total_amount: number;
  status: 'pending' | 'paid' | 'expired' | 'rejected';
  mp_status?: string;
  mp_status_detail?: string;
  payment_method_id?: string;
  createdAt: any;
  updatedAt?: any;
  paidAt?: any;
  pix_code?: string;
  pix_payment_id?: string | number;
  pix_expiration?: string;
  paymentId?: string;
}

export interface OrderPii {
  order_id: string;
  buyer_name: string;
  buyer_phone: string;
  buyer_cpf: string;
  buyer_email: string;
  createdAt: any;
}

export interface Ticket {
  id: string;
  campaign_id: string;
  number: number;
  status: 'available' | 'reserved' | 'paid';
  order_id?: string | null;
  createdAt?: any;
  updatedAt?: any;
}

export const DEFAULT_CAMPAIGN: Campaign = {
  id: 'camp_part_negra',
  title: 'Show Completo do Grupo Part Negra',
  description:
    'Que tal ter um show completo do Grupo Part Negra para seu evento, sua confraternização por apenas R$ 30,00 por número (e acima de 5 números sai por R$ 20,00 cada)! Podendo escolher a data que preferir!',
  price_per_ticket: 30.0,
  bulk_price_per_ticket: 20.0,
  bulk_min_exclusive: 5,
  total_tickets: 1000,
  imageUrl: 'https://i.postimg.cc/PqCc2GLm/fundo.png',
  status: 'active',
  createdAt: new Date().toISOString(),
  featured: true
};

// =========================================================================
// 4. HELPERS (Timestamps, SHA-256 Phone Hash, PII Masking, Order IDs)
// =========================================================================
export function normalizeTimestamp(val: any): string {
  if (!val) return '';
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    return val.toDate().toISOString();
  }
  if (typeof val === 'object' && typeof val.seconds === 'number') {
    return new Date(val.seconds * 1000).toISOString();
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  return String(val);
}

export function maskBuyerDisplayName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Participante';
  if (parts.length === 1) return parts[0].slice(0, 60);
  const first = parts[0];
  const lastInitial = parts[parts.length - 1].charAt(0).toUpperCase();
  return `${first} ${lastInitial}.`.slice(0, 80);
}

export function generateOrderId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `ord_${suffix}`;
}

export async function sha256Hex(input: string): Promise<string> {
  const normalized = input.trim();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(normalized);
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Deterministic fallback (non-secure contexts only)
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part1 = ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)).padStart(16, '0');
  return part1.repeat(4).slice(0, 64);
}

// =========================================================================
// 5. GOOGLE AUTH HELPERS (ADMIN)
// =========================================================================
export async function signInAdminWithGoogle(): Promise<FirebaseUser> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutAdminGoogle(): Promise<void> {
  await signOut(auth);
}

export function subscribeToFirebaseAuth(cb: (user: FirebaseUser | null) => void) {
  return onAuthStateChanged(auth, cb);
}

let ensureDefaultCampaignInFlight: Promise<void> | null = null;

export async function ensureDefaultCampaignExists(): Promise<void> {
  if (ensureDefaultCampaignInFlight) {
    return ensureDefaultCampaignInFlight;
  }

  const path = `campaigns/${DEFAULT_CAMPAIGN.id}`;
  ensureDefaultCampaignInFlight = (async () => {
    try {
      const campRef = doc(db, 'campaigns', DEFAULT_CAMPAIGN.id);
      const initialSnap = await getDoc(campRef);
      if (initialSnap.exists()) {
        return;
      }

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(campRef);
        if (!snap.exists()) {
          tx.set(campRef, {
            title: DEFAULT_CAMPAIGN.title,
            description: DEFAULT_CAMPAIGN.description || '',
            price_per_ticket: 30,
            bulk_price_per_ticket: 20,
            bulk_min_exclusive: 5,
            total_tickets: 1000,
            imageUrl: DEFAULT_CAMPAIGN.imageUrl,
            status: 'active',
            featured: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      ensureDefaultCampaignInFlight = null;
    }
  })();

  return ensureDefaultCampaignInFlight;
}

// =========================================================================
// 6. ATOMIC ORDER + TICKET + PII VAULT OPERATIONS
// =========================================================================
export interface CreateOrderInput {
  campaignId: string;
  buyerName: string;
  buyerPhone: string;
  buyerCpf: string;
  buyerEmail: string;
  selectedNumbers: number[];
  pricePerTicket?: number;
  bulkPricePerTicket?: number;
  bulkMinExclusive?: number;
}

export async function createRaffleOrderAtomic(input: CreateOrderInput): Promise<{
  orderId: string;
  order: Order;
}> {
  const cleanName = input.buyerName.trim().slice(0, 120);
  const phoneDigits = cleanPhone(input.buyerPhone);
  const formattedPhone = input.buyerPhone.trim().slice(0, 25);
  const cpfDigits = cleanCpf(input.buyerCpf).slice(0, 14);
  const cleanEmail = input.buyerEmail.trim().toLowerCase().slice(0, 160);
  const uniqueNumbers = Array.from(
    new Set(
      input.selectedNumbers
        .map((n) => Math.floor(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 10000)
    )
  ).sort((a, b) => a - b);

  if (uniqueNumbers.length === 0 || uniqueNumbers.length > 100) {
    throw new Error('Selecione entre 1 e 100 números por pedido.');
  }
  if (phoneDigits.length < 10) {
    throw new Error('Informe um WhatsApp válido com DDD.');
  }

  const pricing = calculateTicketPricing(
    uniqueNumbers.length,
    input.pricePerTicket ?? 30,
    input.bulkPricePerTicket ?? 20,
    input.bulkMinExclusive ?? 5
  );

  const orderId = generateOrderId();
  const phoneHash = await sha256Hex(phoneDigits);
  const phoneLast4 = phoneDigits.slice(-4).padStart(4, '0');
  const displayName = maskBuyerDisplayName(cleanName);

  const batch = writeBatch(db);

  // 1. Order summary document (NO raw PII)
  const orderRef = doc(db, 'orders', orderId);
  batch.set(orderRef, {
    campaign_id: input.campaignId,
    buyer_display_name: displayName,
    phone_hash: phoneHash,
    phone_last4: phoneLast4,
    selected_numbers: uniqueNumbers,
    unit_price: pricing.unitPrice,
    total_amount: pricing.total,
    status: 'pending',
    paymentId: '',
    mp_status: '',
    mp_status_detail: '',
    payment_method_id: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  // 2. Strictly isolated PII Vault (Admin-only readable)
  const piiRef = doc(db, 'orders', orderId, 'private', 'pii');
  batch.set(piiRef, {
    order_id: orderId,
    buyer_name: cleanName,
    buyer_phone: formattedPhone,
    buyer_cpf: cpfDigits,
    buyer_email: cleanEmail,
    createdAt: serverTimestamp()
  });

  // 3. Hash-partitioned phone lookup for "Meus Bilhetes"
  const lookupRef = doc(db, 'phone_lookups', phoneHash, 'entries', orderId);
  batch.set(lookupRef, {
    order_id: orderId,
    phone_hash: phoneHash,
    createdAt: serverTimestamp()
  });

  // 4. Deterministic ticket reservation documents (guarantees zero double-selling!)
  for (const num of uniqueNumbers) {
    const ticketRef = doc(db, 'tickets', `${input.campaignId}_${num}`);
    batch.set(ticketRef, {
      campaign_id: input.campaignId,
      number: num,
      status: 'reserved',
      order_id: orderId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  try {
    await batch.commit();
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('permission-denied') || msg.includes('PERMISSION_DENIED')) {
      // Could be either ticket already reserved by another buyer OR campaign not initialized yet
      const campSnap = await getDoc(doc(db, 'campaigns', input.campaignId)).catch(() => null);
      if (campSnap && !campSnap.exists()) {
        throw new Error(
          'A campanha ainda não foi inicializada no banco de dados. Acesse o Painel Admin com sua conta Google uma vez para ativá-la.'
        );
      }
      throw new Error(
        'Um ou mais números escolhidos acabaram de ser reservados por outro participante. Escolha outros números e tente novamente.'
      );
    }
    handleFirestoreError(err, OperationType.WRITE, `orders/${orderId}`);
  }

  return {
    orderId,
    order: {
      id: orderId,
      campaign_id: input.campaignId,
      buyer_display_name: displayName,
      buyer_name: cleanName,
      buyer_phone: formattedPhone,
      buyer_cpf: cpfDigits,
      buyer_email: cleanEmail,
      phone_hash: phoneHash,
      phone_last4: phoneLast4,
      selected_numbers: uniqueNumbers,
      unit_price: pricing.unitPrice,
      total_amount: pricing.total,
      status: 'pending',
      paymentId: '',
      mp_status: '',
      mp_status_detail: '',
      payment_method_id: '',
      createdAt: new Date().toISOString()
    }
  };
}

export async function attachPaymentToOrder(
  orderId: string,
  paymentData: {
    paymentId: string;
    mp_status?: string;
    mp_status_detail?: string;
    payment_method_id?: string;
  }
): Promise<void> {
  const path = `orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'orders', orderId), {
      paymentId: String(paymentData.paymentId).slice(0, 64),
      mp_status: String(paymentData.mp_status || 'pending').slice(0, 40),
      mp_status_detail: String(paymentData.mp_status_detail || '').slice(0, 80),
      payment_method_id: String(paymentData.payment_method_id || '').slice(0, 40),
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markOrderAsPaid(
  orderId: string,
  paymentId?: string,
  mpDetails?: Record<string, any>
): Promise<void> {
  const path = `orders/${orderId}`;
  try {
    const orderRef = doc(db, 'orders', orderId);
    const snap = await getDoc(orderRef);
    if (!snap.exists()) return;
    const data = snap.data() as Order;
    if (data.status === 'paid') return;

    const batch = writeBatch(db);
    const finalPaymentId = String(paymentId || data.paymentId || `mp_${Date.now()}`).slice(0, 64);

    batch.update(orderRef, {
      status: 'paid',
      paymentId: finalPaymentId,
      mp_status: 'approved',
      mp_status_detail: String(mpDetails?.status_detail || 'accredited').slice(0, 80),
      payment_method_id: String(mpDetails?.payment_method_id || data.payment_method_id || 'pix').slice(0, 40),
      paidAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });

    const nums = Array.isArray(data.selected_numbers) ? data.selected_numbers : [];
    for (const num of nums) {
      const ticketRef = doc(db, 'tickets', `${data.campaign_id}_${num}`);
      batch.update(ticketRef, {
        status: 'paid',
        updatedAt: serverTimestamp()
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function markOrderAsRejected(
  orderId: string,
  paymentId: string,
  statusDetail = '',
  paymentMethodId = ''
): Promise<void> {
  const path = `orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'orders', orderId), {
      status: 'rejected',
      paymentId: String(paymentId || '').slice(0, 64),
      mp_status: 'rejected',
      mp_status_detail: String(statusDetail || '').slice(0, 80),
      payment_method_id: String(paymentMethodId || '').slice(0, 40),
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// =========================================================================
// 7. BUYER LOOKUP ("MEUS BILHETES") VIA HASH PARTITION (ZERO GLOBAL LIST)
// =========================================================================
export async function fetchOrdersByPhone(phone: string): Promise<Order[]> {
  const digits = cleanPhone(phone);
  if (digits.length < 10) return [];
  const phoneHash = await sha256Hex(digits);
  const entriesPath = `phone_lookups/${phoneHash}/entries`;

  try {
    const entriesSnap = await getDocs(
      query(
        collection(db, 'phone_lookups', phoneHash, 'entries'),
        where('phone_hash', '==', phoneHash)
      )
    );
    const orderIds = entriesSnap.docs
      .map((d) => String(d.data()?.order_id || d.id))
      .filter(Boolean);

    const fetched = await Promise.all(
      orderIds.map(async (id) => {
        try {
          const orderSnap = await getDoc(doc(db, 'orders', id));
          if (!orderSnap.exists()) return null;
          const raw = orderSnap.data();
          return {
            id: orderSnap.id,
            ...raw,
            buyer_name: raw.buyer_display_name || 'Participante',
            buyer_phone: phone,
            createdAt: normalizeTimestamp(raw.createdAt),
            updatedAt: normalizeTimestamp(raw.updatedAt),
            paidAt: normalizeTimestamp(raw.paidAt)
          } as Order;
        } catch {
          return null;
        }
      })
    );

    return fetched.filter((o): o is Order => o !== null);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, entriesPath);
  }
}

// =========================================================================
// 8. ADMIN-ONLY FIRESTORE OPERATIONS
// =========================================================================
export async function fetchAdminOrderPii(orderId: string): Promise<OrderPii | null> {
  const path = `orders/${orderId}/private/pii`;
  try {
    const snap = await getDoc(doc(db, 'orders', orderId, 'private', 'pii'));
    if (!snap.exists()) return null;
    return snap.data() as OrderPii;
  } catch {
    return null;
  }
}

export async function simulatePixPaymentConfirmation(orderId: string, _adminToken?: string): Promise<void> {
  await markOrderAsPaid(orderId, `manual_${Date.now()}`, {
    status_detail: 'manual_admin_approval',
    payment_method_id: 'pix'
  });
}

export async function resetAllPurchases(_adminToken?: string): Promise<void> {
  try {
    // 1. Delete all tickets in chunks of 400
    const ticketsSnap = await getDocs(collection(db, 'tickets'));
    const ticketDocs = ticketsSnap.docs;
    for (let i = 0; i < ticketDocs.length; i += 400) {
      const batch = writeBatch(db);
      ticketDocs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }

    // 2. Delete all orders + their private PII + their phone_lookups entries
    const ordersSnap = await getDocs(collection(db, 'orders'));
    const orderDocs = ordersSnap.docs;
    for (let i = 0; i < orderDocs.length; i += 100) {
      const batch = writeBatch(db);
      orderDocs.slice(i, i + 100).forEach((d) => {
        const data = d.data();
        batch.delete(doc(db, 'orders', d.id, 'private', 'pii'));
        if (typeof data?.phone_hash === 'string' && data.phone_hash.length === 64) {
          batch.delete(doc(db, 'phone_lookups', data.phone_hash, 'entries', d.id));
        }
        batch.delete(d.ref);
      });
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'orders');
  }
}

// Legacy no-op kept for backward compatibility
export async function fetchServerState(): Promise<void> {
  // Real-time Firestore onSnapshot listeners keep state synchronized automatically.
}

export async function resetRifasDemoData(adminToken?: string): Promise<void> {
  await resetAllPurchases(adminToken);
}
