/**
 * Centralized Real-Time State Engine & Firestore Compatibility Layer
 * Connected to Server Authoritative Store (server.ts) with Server-Sent Events (SSE)
 * Ensures every phone, computer, and terminal sees sold/reserved tickets in REAL TIME.
 */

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
  featured?: boolean;
}

export interface Order {
  id: string;
  campaign_id: string;
  buyer_name: string;
  buyer_phone: string;
  selected_numbers: number[];
  total_amount: number;
  status: 'pending' | 'paid' | 'expired' | 'rejected';
  mp_status?: string;
  mp_status_detail?: string;
  payment_method_id?: string;
  createdAt: any;
  paidAt?: any;
  pix_code?: string;
  pix_payment_id?: string | number;
  pix_expiration?: string;
  buyer_cpf?: string;
  buyer_email?: string;
  paymentId?: string;
  paymentDetails?: {
    method: string;
    amount: number;
  };
}

export interface Ticket {
  id: string;
  campaign_id: string;
  number: number;
  status: 'available' | 'reserved' | 'paid';
  buyer_id?: string | null;
  buyer_name?: string | null;
  order_id?: string | null;
  updatedAt?: any;
}

const STORAGE_KEY_PREFIX = 'rifas_gpn_db_';
const BROADCAST_EVENT = 'rifas_gpn_db_update';

// Seed campaign: Show Completo do Grupo Part Negra (1000 numbers, R$ 30,00 | >5 numbers: R$ 20,00)
const DEFAULT_CAMPAIGNS: Campaign[] = [
  {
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
  }
];

function getStoredData<T>(collectionName: string, fallback: T[]): T[] {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(`${STORAGE_KEY_PREFIX}${collectionName}`);
      if (raw) return JSON.parse(raw);
    }
  } catch (e) {
    console.warn('Storage read error:', e);
  }
  return fallback;
}

function setStoredData<T>(collectionName: string, data: T[]) {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(`${STORAGE_KEY_PREFIX}${collectionName}`, JSON.stringify(data));
      window.dispatchEvent(new CustomEvent(BROADCAST_EVENT, { detail: { collectionName } }));
    }
  } catch (e) {
    console.warn('Storage write error:', e);
  }
}

// In-memory active stores
const initialCampaigns = getStoredData('campaigns', DEFAULT_CAMPAIGNS).map((c: any) => {
  if (c.id === 'camp_part_negra') {
    return {
      ...c,
      price_per_ticket: 30.00,
      bulk_price_per_ticket: 20.00,
      bulk_min_exclusive: 5,
      total_tickets: 1000,
      description: DEFAULT_CAMPAIGNS[0].description,
      imageUrl: (c.imageUrl?.includes('unsplash') || !c.imageUrl)
        ? 'https://i.postimg.cc/PqCc2GLm/fundo.png'
        : c.imageUrl
    };
  }
  return c;
});

const collections: Record<string, any[]> = {
  campaigns: initialCampaigns,
  orders: getStoredData('orders', []),
  tickets: getStoredData('tickets', [])
};

// Event bus for real-time reactive listeners
type Listener = () => void;
const listeners = new Set<Listener>();

function notifyAllListeners() {
  listeners.forEach(fn => {
    try {
      fn();
    } catch (e) {
      console.warn('Listener notification error:', e);
    }
  });
}

function notifySubscribers(colName: string) {
  setStoredData(colName, collections[colName]);
  notifyAllListeners();
}

// =========================================================================
// CROSS-DEVICE REAL-TIME CLIENT (SSE + Polling Fallback)
// Connects to server.ts so that every terminal/device updates simultaneously
// =========================================================================
let sseConnection: EventSource | null = null;

function applyRemoteState(serverState: any) {
  if (!serverState) return;

  if (Array.isArray(serverState.campaigns)) {
    collections.campaigns = serverState.campaigns;
    setStoredData('campaigns', collections.campaigns);
  }
  if (Array.isArray(serverState.orders)) {
    collections.orders = serverState.orders;
    setStoredData('orders', collections.orders);
  }
  if (Array.isArray(serverState.tickets)) {
    collections.tickets = serverState.tickets;
    setStoredData('tickets', collections.tickets);
  }

  notifyAllListeners();
}

export async function fetchServerState() {
  try {
    const res = await fetch('/api/state', {
      credentials: 'include',
      headers: { Accept: 'application/json' }
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = await res.json();
      applyRemoteState(data);
    }
  } catch (err) {
    // offline or booting
  }
}

function initRealtimeSync() {
  if (typeof window === 'undefined') return;

  // 1. Initial State Fetch
  fetchServerState();

  // 2. Server-Sent Events (SSE) Live Connection
  try {
    if (window.EventSource) {
      sseConnection = new EventSource('/api/events', { withCredentials: true });

      sseConnection.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (payload.state) {
            applyRemoteState(payload.state);
          }
        } catch (e) {}
      };

      sseConnection.onerror = () => {
        // SSE error, will auto-reconnect; fallback polling ensures continuity
      };
    }
  } catch (err) {
    console.warn('SSE connection failed:', err);
  }

  // 3. Robust Background Fallback Polling (Every 2.5 seconds)
  setInterval(() => {
    fetchServerState();
  }, 2500);

  // 4. Local storage event listener for same-device multi-tab sync
  window.addEventListener('storage', (e) => {
    if (e.key?.startsWith(STORAGE_KEY_PREFIX)) {
      const col = e.key.replace(STORAGE_KEY_PREFIX, '');
      collections[col] = getStoredData(col, []);
      notifyAllListeners();
    }
  });

  window.addEventListener(BROADCAST_EVENT, (e: any) => {
    const col = e.detail?.collectionName;
    if (col) {
      collections[col] = getStoredData(col, []);
      notifyAllListeners();
    }
  });
}

// Auto-start sync in browser
if (typeof window !== 'undefined') {
  initRealtimeSync();
}

// =========================================================================
// Universal Firestore API Implementation
// =========================================================================
export const db = {
  _isSimulated: true,
  name: 'rifas-gpn-firestore'
};

export class DocumentSnapshot {
  id: string;
  private _data: any;

  constructor(id: string, data: any) {
    this.id = id;
    this._data = data ? { ...data } : null;
  }

  exists(): boolean {
    return this._data !== null && this._data !== undefined;
  }

  data(): any {
    return this._data ? { ...this._data } : undefined;
  }
}

export class QuerySnapshot {
  docs: DocumentSnapshot[];
  empty: boolean;
  size: number;

  constructor(docs: DocumentSnapshot[]) {
    this.docs = docs;
    this.size = docs.length;
    this.empty = docs.length === 0;
  }

  forEach(callback: (doc: DocumentSnapshot) => void) {
    this.docs.forEach(callback);
  }
}

export interface CollectionReference {
  _type: 'collection';
  name: string;
}

export interface DocumentReference {
  _type: 'document';
  collectionName: string;
  id: string;
}

export function collection(_dbInstance: any, name: string): CollectionReference {
  return { _type: 'collection', name };
}

export function doc(
  first: any,
  second?: string,
  third?: string
): DocumentReference {
  if (first && first._type === 'collection') {
    return {
      _type: 'document',
      collectionName: first.name,
      id: second || Math.random().toString(36).substring(2, 10)
    };
  }
  return {
    _type: 'document',
    collectionName: second || '',
    id: third || Math.random().toString(36).substring(2, 10)
  };
}

export interface QueryFilter {
  field: string;
  op: '==' | '!=' | '<' | '<=' | '>' | '>=';
  value: any;
}

export interface QueryOrder {
  field: string;
  direction: 'asc' | 'desc';
}

export interface QueryConstraint {
  _type: 'where' | 'orderBy' | 'limit';
  filter?: QueryFilter;
  order?: QueryOrder;
  limit?: number;
}

export function where(field: string, op: '==' | '!=' | '<' | '<=' | '>' | '>=', value: any): QueryConstraint {
  return { _type: 'where', filter: { field, op, value } };
}

export function orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): QueryConstraint {
  return { _type: 'orderBy', order: { field, direction } };
}

export interface QueryObject {
  _type: 'query';
  collectionName: string;
  constraints: QueryConstraint[];
}

export function query(colRef: CollectionReference, ...constraints: QueryConstraint[]): QueryObject {
  return {
    _type: 'query',
    collectionName: colRef.name,
    constraints
  };
}

function executeQuery(q: QueryObject | CollectionReference): any[] {
  const colName = q._type === 'collection' ? q.name : q.collectionName;
  let items = [...(collections[colName] || [])];

  if (q._type === 'query') {
    for (const c of q.constraints) {
      if (c._type === 'where' && c.filter) {
        const { field, op, value } = c.filter;
        items = items.filter(item => {
          const val = item[field];
          switch (op) {
            case '==': return val === value;
            case '!=': return val !== value;
            case '>': return val > value;
            case '>=': return val >= value;
            case '<': return val < value;
            case '<=': return val <= value;
            default: return true;
          }
        });
      } else if (c._type === 'orderBy' && c.order) {
        const { field, direction } = c.order;
        items.sort((a, b) => {
          const valA = a[field] || '';
          const valB = b[field] || '';
          if (valA < valB) return direction === 'asc' ? -1 : 1;
          if (valA > valB) return direction === 'asc' ? 1 : -1;
          return 0;
        });
      }
    }
  }

  return items;
}

export async function getDocs(target: QueryObject | CollectionReference): Promise<QuerySnapshot> {
  // Sync before returning query
  await fetchServerState();
  const items = executeQuery(target);
  const docs = items.map(item => new DocumentSnapshot(item.id, item));
  return new QuerySnapshot(docs);
}

export async function getDoc(docRef: DocumentReference): Promise<DocumentSnapshot> {
  const items = collections[docRef.collectionName] || [];
  let item = items.find(i => i.id === docRef.id);
  if (!item) {
    await fetchServerState();
    const fresh = collections[docRef.collectionName] || [];
    item = fresh.find(i => i.id === docRef.id);
  }
  return new DocumentSnapshot(docRef.id, item || null);
}

export async function addDoc(colRef: CollectionReference, data: any): Promise<DocumentReference> {
  const id = 'ord_' + Math.random().toString(36).substring(2, 10);
  const newItem = {
    id,
    ...data
  };

  if (!collections[colRef.name]) {
    collections[colRef.name] = [];
  }
  collections[colRef.name].push(newItem);

  // Reserve tickets locally
  if (colRef.name === 'orders' && Array.isArray(data.selected_numbers)) {
    if (!collections.tickets) collections.tickets = [];
    const campaignId = data.campaign_id || 'camp_part_negra';
    data.selected_numbers.forEach((num: number) => {
      const ticketId = `${campaignId}_${num}`;
      const existingIdx = collections.tickets.findIndex(t => t.id === ticketId);
      const ticketItem: Ticket = {
        id: ticketId,
        campaign_id: campaignId,
        number: num,
        status: data.status === 'paid' ? 'paid' : 'reserved',
        buyer_id: data.buyer_phone,
        buyer_name: data.buyer_name,
        order_id: id,
        updatedAt: new Date().toISOString()
      };
      if (existingIdx >= 0) {
        collections.tickets[existingIdx] = ticketItem;
      } else {
        collections.tickets.push(ticketItem);
      }
    });
    notifySubscribers('tickets');
  }

  notifySubscribers(colRef.name);

  // Send to Central Server (Authoritative store + Broadcasts to all devices via SSE)
  if (colRef.name === 'orders') {
    const rollbackLocalOrder = () => {
      collections.orders = (collections.orders || []).filter((o) => o.id !== id);
      collections.tickets = (collections.tickets || []).filter((t) => t.order_id !== id);
      notifySubscribers('orders');
      notifySubscribers('tickets');
    };

    const submitOrderRequest = async () =>
      fetch('/api/orders', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify(newItem)
      });

    let res: Response | null = null;
    let resData: any = {};
    let isJsonResponse = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await submitOrderRequest();
        const contentType = res.headers.get('content-type') || '';
        isJsonResponse = contentType.includes('application/json');
        resData = isJsonResponse ? await res.json().catch(() => ({})) : {};

        const isTransient = !isJsonResponse || res.status === 502 || res.status === 503 || res.status === 504;
        if (res.ok && isJsonResponse) {
          break;
        }
        if (attempt === 0 && isTransient) {
          await fetch('/api/state', { credentials: 'include' }).catch(() => {});
          await new Promise((resolve) => setTimeout(resolve, 750));
          continue;
        }
        break;
      } catch {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 750));
          continue;
        }
        rollbackLocalOrder();
        throw new Error('Falha de conexão com o servidor. Verifique sua internet e tente novamente.');
      }
    }

    if (!res || !res.ok || !isJsonResponse) {
      rollbackLocalOrder();
      if (resData?.message) {
        throw new Error(resData.message);
      }
      if (res && !isJsonResponse) {
        throw new Error('A sessão do navegador expirou ou o servidor está reiniciando. Atualize a página e tente novamente.');
      }
      throw new Error(`Não foi possível registrar o pedido no servidor (HTTP ${res?.status || 'sem resposta'}). Tente novamente.`);
    }

    if (resData?.order) {
      const idx = collections.orders.findIndex((o) => o.id === id);
      if (idx >= 0) {
        collections.orders[idx] = resData.order;
        notifySubscribers('orders');
      }
    }
  }

  return {
    _type: 'document',
    collectionName: colRef.name,
    id
  };
}

export async function updateDoc(docRef: DocumentReference, data: any): Promise<void> {
  const items = collections[docRef.collectionName] || [];
  const index = items.findIndex(i => i.id === docRef.id);
  if (index >= 0) {
    items[index] = {
      ...items[index],
      ...data
    };
    notifySubscribers(docRef.collectionName);
  }
}

export async function setDoc(docRef: DocumentReference, data: any, options: { merge?: boolean } = {}): Promise<void> {
  if (!collections[docRef.collectionName]) {
    collections[docRef.collectionName] = [];
  }
  const items = collections[docRef.collectionName];
  const index = items.findIndex(i => i.id === docRef.id);

  if (index >= 0) {
    if (options.merge) {
      items[index] = { ...items[index], ...data, id: docRef.id };
    } else {
      items[index] = { ...data, id: docRef.id };
    }
  } else {
    items.push({ ...data, id: docRef.id });
  }
  notifySubscribers(docRef.collectionName);
}

export function serverTimestamp(): string {
  return new Date().toISOString();
}

export function onSnapshot(
  target: DocumentReference | QueryObject | CollectionReference,
  callback: (snapshot: any) => void,
  errorCallback?: (error: any) => void
): () => void {
  const notify = () => {
    try {
      if ((target as any)._type === 'document') {
        const docRef = target as DocumentReference;
        const items = collections[docRef.collectionName] || [];
        const found = items.find(i => i.id === docRef.id);
        callback(new DocumentSnapshot(docRef.id, found || null));
      } else {
        const queryOrCol = target as QueryObject | CollectionReference;
        const items = executeQuery(queryOrCol);
        const docs = items.map(item => new DocumentSnapshot(item.id, item));
        callback(new QuerySnapshot(docs));
      }
    } catch (err) {
      if (errorCallback) errorCallback(err);
      else console.error('onSnapshot listener error:', err);
    }
  };

  // Immediate execution on subscribe
  notify();

  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/**
 * Mark order as paid centrally on the server and local state
 * Propagates across all devices instantly via SSE
 */
export async function markOrderAsPaid(
  orderId: string,
  paymentId?: string,
  paymentDetails?: { method: string; amount: number },
  adminToken?: string
): Promise<boolean> {
  if (adminToken) {
    const res = await fetch('/api/mark-paid', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ orderId, paymentId, paymentDetails })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.message || 'Falha ao confirmar pagamento no servidor.');
    }
    await fetchServerState();
    return true;
  }

  // Non-admin callers refresh authoritative state from the server
  await fetchServerState();
  return true;
}

export async function simulatePixPaymentConfirmation(orderId: string, adminToken?: string): Promise<boolean> {
  return markOrderAsPaid(orderId, 'MP-ADMIN-' + Math.floor(Math.random() * 1000000), undefined, adminToken);
}

export async function resetAllPurchases(adminToken?: string) {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }
  const res = await fetch('/api/reset-purchases', {
    method: 'POST',
    credentials: 'include',
    headers
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.message || 'Autenticação administrativa necessária para zerar compras.');
  }
  await fetchServerState();
}

export async function resetRifasDemoData(adminToken?: string) {
  return resetAllPurchases(adminToken);
}
