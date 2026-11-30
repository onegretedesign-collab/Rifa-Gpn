import React, { useEffect, useState, useCallback } from 'react';
import { collection, query, onSnapshot, setDoc, updateDoc, doc, serverTimestamp, orderBy } from 'firebase/firestore';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  db,
  Campaign,
  Order,
  ADMIN_BOOTSTRAP_EMAIL,
  signInAdminWithGoogle,
  signOutAdminGoogle,
  subscribeToFirebaseAuth,
  ensureDefaultCampaignExists,
  fetchAdminOrderPii,
  normalizeTimestamp,
  handleFirestoreError,
  OperationType,
  simulatePixPaymentConfirmation,
  resetRifasDemoData,
  resetAllPurchases,
  markOrderAsPaid
} from '../services/firebaseConfig';
import {
  DollarSign,
  Ticket,
  Plus,
  X,
  ToggleLeft,
  ToggleRight,
  Loader2,
  ArrowLeft,
  RefreshCw,
  ExternalLink,
  Zap,
  Trash2,
  Lock,
  KeyRound,
  ShieldCheck,
  Eye,
  EyeOff,
  LogOut,
  User,
  AlertCircle,
  MessageCircle,
  Settings,
  CheckCircle2,
  Copy,
  Check,
  Globe,
  Server,
  Key
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatCurrency, formatTicketNumber, generateWhatsAppTicketMessage, generateWhatsAppLink } from '../utils/raffle';
import { useToast } from '../components/Toast';

interface MpAdminFieldStatus {
  configured: boolean;
  value?: string;
  preview?: string;
  scope: string;
}

interface MpAdminConfigResponse {
  environment: 'sandbox' | 'production';
  siteUrl: string;
  webhookUrl: string;
  fields: {
    MP_ENVIRONMENT: MpAdminFieldStatus;
    MP_PUBLIC_KEY: MpAdminFieldStatus;
    MP_ACCESS_TOKEN: MpAdminFieldStatus;
    MP_WEBHOOK_SECRET: MpAdminFieldStatus;
    SITE_URL: MpAdminFieldStatus;
  };
}

export default function AdminDashboard() {
  const toast = useToast();

  // Auth state stored EXCLUSIVELY in React memory (never persisted in localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminUsername, setAdminUsername] = useState<string>('Admin');
  const [authMode, setAuthMode] = useState<'loading' | 'claim_required' | 'env' | 'claimed'>('loading');

  const [loginUser, setLoginUser] = useState<string>('');
  const [loginPass, setLoginPass] = useState<string>('');
  const [confirmPass, setConfirmPass] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<string>('');
  const [isSubmittingLogin, setIsSubmittingLogin] = useState<boolean>(false);

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [title, setTitle] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [price, setPrice] = useState<string>('30.00');
  const [totalTickets, setTotalTickets] = useState<string>('1000');
  const [imageUrl, setImageUrl] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'campaigns' | 'orders' | 'payment_config'>('campaigns');
  const [orderFilter, setOrderFilter] = useState<'all' | 'paid' | 'pending'>('all');
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [isSyncingMp, setIsSyncingMp] = useState<boolean>(false);

  // Payment Configuration Tab State
  const [mpAdminConfig, setMpAdminConfig] = useState<MpAdminConfigResponse | null>(null);
  const [loadingMpConfig, setLoadingMpConfig] = useState<boolean>(false);
  const [testingMpConnection, setTestingMpConnection] = useState<boolean>(false);
  const [mpTestResult, setMpTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState<boolean>(false);

  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [firebaseAuthReady, setFirebaseAuthReady] = useState<boolean>(false);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState<boolean>(false);

  const isFirebaseAdmin = Boolean(
    firebaseUser &&
      firebaseUser.emailVerified &&
      firebaseUser.email?.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL
  );
  const isAuthenticated = Boolean(adminToken || isFirebaseAdmin);

  const fetchAdminJson = useCallback(async (url: string, init: RequestInit = {}, retryOnTransient = true) => {
    const mergedHeaders: Record<string, string> = {
      Accept: 'application/json',
      ...(init.headers as Record<string, string> | undefined)
    };

    let lastRes: Response | null = null;
    let lastIsJson = false;
    let lastData: any = {};

    const maxAttempts = retryOnTransient ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        lastRes = await fetch(url, {
          ...init,
          credentials: 'include',
          headers: mergedHeaders
        });
        const contentType = lastRes.headers.get('content-type') || '';
        lastIsJson = contentType.includes('application/json');
        lastData = lastIsJson ? await lastRes.json().catch(() => ({})) : {};

        const isTransient = !lastIsJson || lastRes.status === 502 || lastRes.status === 503 || lastRes.status === 504;
        if (lastRes.ok && lastIsJson) {
          return { res: lastRes, data: lastData, isJson: true };
        }
        if (attempt === 0 && retryOnTransient && isTransient) {
          await fetch('/api/admin/auth-status', { credentials: 'include' }).catch(() => {});
          await new Promise((resolve) => setTimeout(resolve, 750));
          continue;
        }
        return { res: lastRes, data: lastData, isJson: lastIsJson };
      } catch (err) {
        if (attempt === 0 && retryOnTransient) {
          await new Promise((resolve) => setTimeout(resolve, 750));
          continue;
        }
        throw err;
      }
    }

    return { res: lastRes, data: lastData, isJson: lastIsJson };
  }, []);

  // Subscribe to Firebase Google Auth state
  useEffect(() => {
    const unsub = subscribeToFirebaseAuth((user) => {
      setFirebaseUser(user);
      setFirebaseAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Seed default campaign once when a verified Google Admin signs in
  useEffect(() => {
    if (!isFirebaseAdmin || !firebaseUser) return;
    ensureDefaultCampaignExists().catch((err) => {
      console.error('Erro ao garantir campanha padrão no Firestore:', err);
    });
  }, [isFirebaseAdmin, firebaseUser]);

  // Auto-exchange verified Google Admin ID token for backend Admin Bearer token
  useEffect(() => {
    if (!isFirebaseAdmin || !firebaseUser || adminToken) return;
    let active = true;

    firebaseUser
      .getIdToken()
      .then((idToken) =>
        fetchAdminJson('/api/admin/firebase-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken })
        })
      )
      .then(({ res, data, isJson }) => {
        if (!active) return;
        if (res?.ok && isJson && data?.token) {
          setAdminToken(data.token);
          setAdminUsername(data.username || firebaseUser.email || 'Admin');
        }
      })
      .catch(() => {
        // silent
      });

    return () => {
      active = false;
    };
  }, [isFirebaseAdmin, firebaseUser, adminToken, fetchAdminJson]);

  const handleGoogleAdminLogin = async () => {
    setLoginError('');
    setIsGoogleSigningIn(true);
    try {
      const user = await signInAdminWithGoogle();
      if (!user.emailVerified || user.email?.toLowerCase() !== ADMIN_BOOTSTRAP_EMAIL) {
        await signOutAdminGoogle().catch(() => {});
        setLoginError(
          `A conta ${user.email || 'selecionada'} não está autorizada. Entre com a conta Google administradora (${ADMIN_BOOTSTRAP_EMAIL}).`
        );
        return;
      }

      await ensureDefaultCampaignExists();
      const idToken = await user.getIdToken();
      const { res, data, isJson } = await fetchAdminJson('/api/admin/firebase-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      });
      if (res?.ok && isJson && data?.token) {
        setAdminToken(data.token);
      }
      setAdminUsername(user.email || 'Admin');
      toast.success('Conectado com segurança ao Banco de Dados na Nuvem (Firestore)!', 'Login Google Autorizado');
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user') {
        setLoginError('Janela de login do Google fechada antes de concluir.');
      } else if (code === 'auth/unauthorized-domain') {
        setLoginError(
          'Domínio ainda não autorizado no Firebase Auth. Adicione este domínio em Firebase Console → Authentication → Settings → Authorized domains.'
        );
      } else {
        setLoginError(err?.message || 'Não foi possível entrar com o Google.');
      }
    } finally {
      setIsGoogleSigningIn(false);
    }
  };

  // Check server admin auth configuration status on mount
  useEffect(() => {
    let active = true;
    fetchAdminJson('/api/admin/auth-status')
      .then(({ res, data, isJson }) => {
        if (!active) return;
        if (res?.ok && isJson) {
          if (data?.mode === 'claim_required') setAuthMode('claim_required');
          else if (data?.mode === 'env') setAuthMode('env');
          else setAuthMode('claimed');
        } else {
          setAuthMode('claimed');
        }
      })
      .catch(() => {
        if (active) setAuthMode('claimed');
      });

    return () => {
      active = false;
    };
  }, [fetchAdminJson]);

  const loadMpAdminConfig = useCallback(async (token: string) => {
    setLoadingMpConfig(true);
    try {
      const { res, data, isJson } = await fetchAdminJson('/api/mp/admin-config', {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });
      if (res?.ok && isJson) {
        setMpAdminConfig(data);
      }
    } catch (err) {
      console.error('Erro ao carregar configuração Mercado Pago:', err);
    } finally {
      setLoadingMpConfig(false);
    }
  }, [fetchAdminJson]);

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');

    const cleanUser = loginUser.trim() || 'Admin';
    const cleanPass = loginPass.trim();

    if (cleanPass.length < 6) {
      setLoginError('Defina uma senha forte com pelo menos 6 caracteres.');
      return;
    }

    if (cleanPass !== confirmPass.trim()) {
      setLoginError('As senhas digitadas não conferem.');
      return;
    }

    setIsSubmittingLogin(true);
    try {
      const { res, data, isJson } = await fetchAdminJson('/api/admin/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUser, password: cleanPass })
      });
      if (!res || !res.ok || !isJson || !data?.token) {
        setLoginError(
          data?.message ||
            (!isJson
              ? 'A sessão do servidor precisa ser recarregada. Atualize a página e tente novamente.'
              : 'Não foi possível configurar o acesso de administrador.')
        );
        return;
      }

      setAdminToken(data.token);
      setAdminUsername(data.username || cleanUser);
      setAuthMode('claimed');
      setLoginPass('');
      setConfirmPass('');
      toast.success('Senha do administrador definida com segurança!', 'Acesso Configurado');
    } catch {
      setLoginError('Erro de conexão com o servidor. Atualize a página e tente novamente.');
    } finally {
      setIsSubmittingLogin(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setIsSubmittingLogin(true);

    try {
      const { res, data, isJson } = await fetchAdminJson('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: loginUser.trim(),
          password: loginPass.trim()
        })
      });

      if (!res || !isJson) {
        const statusInfo = res ? ` (HTTP ${res.status})` : '';
        setLoginError(`A sessão do navegador precisa ser recarregada${statusInfo}. Clique em "Recarregar" e tente entrar novamente.`);
        return;
      }

      if (!res.ok || !data?.token) {
        setLoginError(data?.message || 'Login ou senha incorretos.');
        toast.error(data?.message || 'Usuário ou senha incorretos.', 'Acesso Negado');
        return;
      }

      setAdminToken(data.token);
      setAdminUsername(data.username || loginUser.trim() || 'Admin');
      setLoginPass('');
      setLoginError('');
      toast.success(`Acesso liberado! Bem-vindo, ${data.username || 'Admin'}.`, 'Login Autorizado');
    } catch (err: any) {
      setLoginError(`Erro de conexão ao autenticar no servidor (${err?.message || 'sem resposta'}). Atualize a página e tente novamente.`);
    } finally {
      setIsSubmittingLogin(false);
    }
  };

  const handleLogout = async () => {
    const token = adminToken;
    setAdminToken(null);
    setMpAdminConfig(null);
    setMpTestResult(null);
    setLoginUser('');
    setLoginPass('');
    setConfirmPass('');

    await signOutAdminGoogle().catch(() => {});

    if (token) {
      fetch('/api/admin/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
      }).catch(() => {
        // silent
      });
    }
    toast.info('Você saiu da área administrativa.', 'Sessão Encerrada');
  };

  useEffect(() => {
    if (!isAuthenticated) {
      setLoading(false);
      return;
    }

    if (adminToken) {
      loadMpAdminConfig(adminToken);
    }

    // Only attach Firestore admin listeners once Google Firebase Admin Auth is verified
    if (!firebaseAuthReady || !isFirebaseAdmin) {
      setLoading(false);
      return;
    }

    setLoading(true);

    const unsubCamp = onSnapshot(
      query(collection(db, 'campaigns'), orderBy('createdAt', 'desc')),
      (s) => {
        setCampaigns(
          s.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<Campaign, 'id'>),
            createdAt: normalizeTimestamp(d.data().createdAt)
          }))
        );
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'campaigns');
      }
    );

    const unsubOrders = onSnapshot(
      collection(db, 'orders'),
      async (s) => {
        const baseList = s.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            ...data,
            buyer_name: data.buyer_display_name || 'Participante',
            buyer_phone: data.phone_last4 ? `••••-${data.phone_last4}` : '',
            createdAt: normalizeTimestamp(data.createdAt),
            updatedAt: normalizeTimestamp(data.updatedAt),
            paidAt: normalizeTimestamp(data.paidAt)
          } as Order;
        });

        // Hydrate full buyer PII from Admin-only vault (/orders/{orderId}/private/pii)
        const hydrated = await Promise.all(
          baseList.map(async (ord) => {
            const pii = await fetchAdminOrderPii(ord.id);
            if (!pii) return ord;
            return {
              ...ord,
              buyer_name: pii.buyer_name || ord.buyer_name,
              buyer_phone: pii.buyer_phone || ord.buyer_phone,
              buyer_cpf: pii.buyer_cpf || ord.buyer_cpf,
              buyer_email: pii.buyer_email || ord.buyer_email
            };
          })
        );

        hydrated.sort(
          (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
        );
        setOrders(hydrated);
        setLoading(false);
      },
      (err) => {
        setLoading(false);
        handleFirestoreError(err, OperationType.LIST, 'orders');
      }
    );

    return () => {
      unsubCamp();
      unsubOrders();
    };
  }, [isAuthenticated, adminToken, firebaseAuthReady, isFirebaseAdmin, loadMpAdminConfig]);

  const paidOrders = orders.filter(o => o.status === 'paid');
  const pendingOrders = orders.filter(o => o.status === 'pending');
  const totalRevenue = paidOrders.reduce((acc, curr) => acc + Number(curr.total_amount || 0), 0);
  const totalSold = paidOrders.reduce((acc, curr) => acc + (curr.selected_numbers?.length || 0), 0);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim().slice(0, 140);
    if (!isFirebaseAdmin) {
      toast.info('Conecte sua conta Google de administrador para criar campanhas no Firestore.');
      return;
    }
    if (cleanTitle.length < 3) {
      toast.error('O título da campanha deve ter pelo menos 3 caracteres.');
      return;
    }

    const parsedPrice = parseFloat(price.replace(',', '.'));
    const safePrice = Number.isFinite(parsedPrice) && parsedPrice > 0 ? Math.min(10000, parsedPrice) : 30.0;
    const parsedTickets = parseInt(totalTickets, 10);
    const safeTickets = Number.isFinite(parsedTickets) ? Math.max(10, Math.min(10000, parsedTickets)) : 1000;

    const newId = `camp_${Date.now().toString(36)}`;
    try {
      await setDoc(doc(db, 'campaigns', newId), {
        title: cleanTitle,
        description: (description.trim() || 'Participe agora deste super sorteio oficial!').slice(0, 600),
        price_per_ticket: safePrice,
        bulk_price_per_ticket: 20.0,
        bulk_min_exclusive: 5,
        total_tickets: safeTickets,
        imageUrl: (imageUrl.trim() || 'https://i.postimg.cc/PqCc2GLm/fundo.png').slice(0, 500),
        status: 'active',
        featured: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      setIsModalOpen(false);
      setTitle('');
      setDescription('');
      setPrice('30.00');
      setTotalTickets('1000');
      setImageUrl('');
      toast.success('Nova rifa criada no banco de dados!', 'Rifa Criada');
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `campaigns/${newId}`);
    }
  };

  const toggleStatus = async (id: string, currentStatus: string) => {
    if (!isFirebaseAdmin) {
      toast.info('Conecte sua conta Google de administrador para alterar campanhas.');
      return;
    }
    try {
      await updateDoc(doc(db, 'campaigns', id), {
        status: currentStatus === 'active' ? 'paused' : 'active',
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `campaigns/${id}`);
    }
  };

  const handleApproveOrderManual = async (orderId: string) => {
    if (!isFirebaseAdmin) {
      toast.info('Conecte sua conta Google de administrador para aprovar pedidos.');
      return;
    }
    setActionLoadingId(orderId);
    try {
      await simulatePixPaymentConfirmation(orderId, adminToken || undefined);
      toast.success('Pedido aprovado e números confirmados!', 'Baixa Manual');
    } catch (err: any) {
      console.error(err);
      toast.error(err?.message || 'Erro ao aprovar pedido.', 'Erro');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleSyncMercadoPago = async (silent: boolean = false) => {
    setIsSyncingMp(true);
    try {
      const pendings = orders.filter(o => o.status === 'pending' && (o.pix_payment_id || o.paymentId));
      if (pendings.length === 0) {
        if (!silent) toast.info('Não há pedidos pendentes aguardando baixa no momento.', 'Tudo Atualizado');
        return;
      }

      const { res: checkRes, data, isJson } = await fetchAdminJson('/api/check-pending-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orders: pendings.map(o => ({
            orderId: o.id,
            paymentId: o.pix_payment_id || o.paymentId
          }))
        })
      });

      if (checkRes?.ok && isJson) {
        if (data.approved && data.approved.length > 0) {
          for (const app of data.approved) {
            await markOrderAsPaid(app.orderId, app.paymentId, app);
          }
          toast.success(`${data.approved.length} pagamento(s) baixado(s) e confirmado(s)!`, 'Mercado Pago Sincronizado');
        } else if (!silent) {
          toast.info('Nenhum novo pagamento compensado até o momento.', 'Mercado Pago');
        }
      }
    } catch (err) {
      console.error('Error syncing Mercado Pago:', err);
      if (!silent) toast.error('Erro de conexão ao sincronizar com Mercado Pago.');
    } finally {
      setIsSyncingMp(false);
    }
  };

  const handleTestMpConnection = async () => {
    if (!adminToken) return;
    setTestingMpConnection(true);
    setMpTestResult(null);
    try {
      const { res, data, isJson } = await fetchAdminJson('/api/mp/test-connection', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`
        }
      });
      if (res?.ok && isJson && data.status === 'success') {
        const label = data.account?.nickname || data.account?.email || `ID ${data.account?.id}`;
        setMpTestResult({
          ok: true,
          message: `Conexão validada com sucesso (${data.environment})! Conta: ${label}`
        });
        toast.success('Credenciais do Mercado Pago válidas!', 'Conexão OK');
      } else {
        setMpTestResult({
          ok: false,
          message: data?.message || 'Falha ao validar MP_ACCESS_TOKEN no servidor.'
        });
      }
    } catch {
      setMpTestResult({
        ok: false,
        message: 'Erro de rede ao testar conexão com o servidor.'
      });
    } finally {
      setTestingMpConnection(false);
    }
  };

  const handleCopyWebhookUrl = () => {
    const url = mpAdminConfig?.webhookUrl || 'https://rifashowgpn.com.br/api/mp/webhook';
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).catch(() => {});
    }
    setCopiedWebhook(true);
    toast.success('URL do Webhook copiada!', 'Webhook Mercado Pago');
    setTimeout(() => setCopiedWebhook(false), 2200);
  };

  const handleResetPurchases = async () => {
    if (!isFirebaseAdmin) {
      toast.info('Conecte sua conta Google de administrador para zerar as compras no banco de dados.');
      return;
    }
    if (window.confirm('Tem certeza que deseja zerar todas as compras e liberar todos os 1000 números?')) {
      try {
        await resetAllPurchases(adminToken || undefined);
        toast.success('Todas as compras foram zeradas e os 1.000 números foram liberados!', 'Rifa Zerada');
      } catch (err: any) {
        toast.error(err?.message || 'Erro ao zerar compras.');
      }
    }
  };

  // Auth loading state
  if (authMode === 'loading' || !firebaseAuthReady) {
    return (
      <div className="min-h-[calc(100dvh-3.5rem)] flex items-center justify-center p-4">
        <Loader2 className="w-7 h-7 animate-spin text-emerald-500" />
      </div>
    );
  }

  // If not authenticated, render secure server-verified Claim or Login form
  if (!isAuthenticated) {
    const isClaimMode = authMode === 'claim_required';

    return (
      <div className="min-h-[calc(100dvh-3.5rem)] w-full flex items-center justify-center px-3 sm:px-4 py-6">
        <div className="w-full max-w-md">
          <div className="bg-neutral-900 border border-neutral-800 rounded-3xl p-5 sm:p-8 shadow-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-500" />

            <div className="text-center mb-6">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-emerald-500/20 to-neutral-900 border border-emerald-500/30 flex items-center justify-center shadow-lg shadow-emerald-500/10 mb-3">
                <ShieldCheck className="w-7 h-7 text-emerald-400" />
              </div>
              <h1 className="text-xl font-black text-white tracking-tight">
                {isClaimMode ? 'Configurar Acesso ADMIN' : 'Área Restrita ADMIN'}
              </h1>
              <p className="text-xs text-neutral-400 mt-1">
                {isClaimMode
                  ? 'Primeiro acesso: defina o usuário e uma senha forte para proteger o painel Rifashowgpn.'
                  : 'Painel de controle, pedidos e configuração Mercado Pago'}
              </p>
            </div>

            {loginError && (
              <div className="mb-4 p-3 bg-red-950/60 border border-red-500/40 rounded-xl flex items-start justify-between gap-2.5 text-xs text-red-300">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
                  <span>{loginError}</span>
                </div>
                {loginError.includes('recarregada') || loginError.includes('conexão') ? (
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="flex-shrink-0 px-2.5 py-1 bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 rounded-lg text-[11px] font-bold text-red-200 transition cursor-pointer"
                  >
                    Recarregar
                  </button>
                ) : null}
              </div>
            )}

            {/* 1-Click Google Admin Sign-In for Firebase Firestore Cloud DB */}
            <div className="mb-5 space-y-3">
              <button
                type="button"
                disabled={isGoogleSigningIn}
                onClick={handleGoogleAdminLogin}
                className="w-full py-3.5 px-4 bg-white hover:bg-neutral-100 text-neutral-950 font-black text-sm rounded-xl shadow-lg flex items-center justify-center gap-2.5 transition cursor-pointer disabled:opacity-50"
              >
                {isGoogleSigningIn ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4 text-emerald-600 stroke-[2.5]" />
                    <span>Entrar com Google (Admin Nuvem)</span>
                  </>
                )}
              </button>
              <p className="text-[11px] text-neutral-500 text-center">
                Recomendado: libera acesso permanente aos pedidos no Firebase Firestore e às chaves do Mercado Pago.
              </p>
              <div className="flex items-center gap-3 pt-1">
                <div className="h-px flex-1 bg-neutral-800" />
                <span className="text-[10px] uppercase tracking-wider text-neutral-500 font-semibold">
                  ou acesso com usuário e senha
                </span>
                <div className="h-px flex-1 bg-neutral-800" />
              </div>
            </div>

            <form onSubmit={isClaimMode ? handleClaimAdmin : handleLogin} className="space-y-4">
              <div>
                <label htmlFor="admin-user-input" className="text-xs font-semibold text-neutral-300 block mb-1.5">
                  Usuário Administrador
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-neutral-500">
                    <User className="w-4 h-4" />
                  </div>
                  <input
                    id="admin-user-input"
                    type="text"
                    required
                    autoFocus
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="Digite seu usuário"
                    value={loginUser}
                    onChange={(e) => {
                      setLoginUser(e.target.value);
                      if (loginError) setLoginError('');
                    }}
                    className="w-full bg-neutral-950 border border-neutral-800 focus:border-emerald-500 rounded-xl pl-10 pr-3.5 py-3 text-sm text-white placeholder-neutral-600 focus:outline-none transition shadow-inner"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="admin-pass-input" className="text-xs font-semibold text-neutral-300 block mb-1.5">
                  {isClaimMode ? 'Nova Senha (mínimo 6 caracteres)' : 'Senha de Acesso'}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-neutral-500">
                    <Lock className="w-4 h-4" />
                  </div>
                  <input
                    id="admin-pass-input"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={isClaimMode ? 6 : 1}
                    autoComplete={isClaimMode ? 'new-password' : 'current-password'}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder={isClaimMode ? 'Crie uma senha segura' : 'Digite sua senha'}
                    value={loginPass}
                    onChange={(e) => {
                      setLoginPass(e.target.value);
                      if (loginError) setLoginError('');
                    }}
                    className="w-full bg-neutral-950 border border-neutral-800 focus:border-emerald-500 rounded-xl pl-10 pr-11 py-3 text-sm text-white placeholder-neutral-600 focus:outline-none transition font-mono shadow-inner"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-neutral-500 hover:text-neutral-300 transition cursor-pointer"
                    aria-label={showPassword ? 'Ocultar senha' : 'Exibir senha'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {isClaimMode && (
                <div>
                  <label htmlFor="admin-confirm-pass-input" className="text-xs font-semibold text-neutral-300 block mb-1.5">
                    Confirmar Senha
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-neutral-500">
                      <Lock className="w-4 h-4" />
                    </div>
                    <input
                      id="admin-confirm-pass-input"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      placeholder="Repita a senha"
                      value={confirmPass}
                      onChange={(e) => {
                        setConfirmPass(e.target.value);
                        if (loginError) setLoginError('');
                      }}
                      className="w-full bg-neutral-950 border border-neutral-800 focus:border-emerald-500 rounded-xl pl-10 pr-3.5 py-3 text-sm text-white placeholder-neutral-600 focus:outline-none transition font-mono shadow-inner"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmittingLogin}
                className="w-full py-3.5 px-4 bg-gradient-to-r from-emerald-500 to-emerald-400 hover:from-emerald-400 hover:to-emerald-300 text-neutral-950 font-black text-sm rounded-xl shadow-lg shadow-emerald-500/20 flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50 mt-2"
              >
                {isSubmittingLogin ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <>
                    <KeyRound className="w-4 h-4 stroke-[2.5]" />
                    <span>{isClaimMode ? 'Salvar Senha e Entrar' : 'Entrar no Painel'}</span>
                  </>
                )}
              </button>
            </form>

            {isClaimMode && (
              <p className="mt-4 text-[11px] text-neutral-500 text-center leading-relaxed">
                Dica: você também pode definir <code className="text-neutral-300">ADMIN_PASSCODE</code> diretamente nas variáveis de ambiente do servidor.
              </p>
            )}

            <div className="mt-6 pt-4 border-t border-neutral-800/80 text-center">
              <Link
                to="/"
                className="text-xs text-neutral-400 hover:text-white inline-flex items-center gap-1.5 transition"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Voltar para a Loja de Rifas
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-emerald-500" />
      </div>
    );
  }

  const filteredOrders = orders.filter(o => {
    if (orderFilter === 'paid') return o.status === 'paid';
    if (orderFilter === 'pending') return o.status === 'pending';
    return true;
  });

  const paymentConfigRows = [
    {
      key: 'MP_ENVIRONMENT',
      label: 'Ambiente do Mercado Pago',
      description: 'Define se o checkout opera em modo de teste (sandbox) ou cobrança real (production).',
      scopeLabel: 'Backend + Frontend',
      configured: mpAdminConfig?.fields?.MP_ENVIRONMENT?.configured ?? true,
      detail: mpAdminConfig?.fields?.MP_ENVIRONMENT?.value || 'sandbox',
      isSecret: false
    },
    {
      key: 'MP_PUBLIC_KEY',
      label: 'Chave Pública (Public Key)',
      description: 'Usada no navegador para inicializar o SDK JS v2 e renderizar o Payment Brick e Status Screen Brick.',
      scopeLabel: 'Frontend (Pública)',
      configured: mpAdminConfig?.fields?.MP_PUBLIC_KEY?.configured ?? false,
      detail: mpAdminConfig?.fields?.MP_PUBLIC_KEY?.preview || 'Não configurada',
      isSecret: false
    },
    {
      key: 'MP_ACCESS_TOKEN',
      label: 'Access Token Privado',
      description: 'Usado exclusivamente no servidor para criar pagamentos e consultar status na API oficial v2.',
      scopeLabel: 'Exclusivo Backend (Secreto)',
      configured: mpAdminConfig?.fields?.MP_ACCESS_TOKEN?.configured ?? false,
      detail: mpAdminConfig?.fields?.MP_ACCESS_TOKEN?.configured ? 'Configurado no servidor (oculto)' : 'Pendente no .env / Secrets',
      isSecret: true
    },
    {
      key: 'MP_WEBHOOK_SECRET',
      label: 'Assinatura Secreta do Webhook',
      description: 'Valida a assinatura HMAC-SHA256 (x-signature) de cada notificação automática recebida em /api/mp/webhook.',
      scopeLabel: 'Exclusivo Backend (Secreto)',
      configured: mpAdminConfig?.fields?.MP_WEBHOOK_SECRET?.configured ?? false,
      detail: mpAdminConfig?.fields?.MP_WEBHOOK_SECRET?.configured ? 'Configurado no servidor (oculto)' : 'Pendente no .env / Secrets',
      isSecret: true
    },
    {
      key: 'SITE_URL',
      label: 'URL Base do Site',
      description: 'Domínio público do seu site usado para gerar a URL de notificação (Webhook) enviada ao Mercado Pago.',
      scopeLabel: 'Backend Webhook',
      configured: mpAdminConfig?.fields?.SITE_URL?.configured ?? false,
      detail: mpAdminConfig?.fields?.SITE_URL?.value || 'https://rifashowgpn.com.br',
      isSecret: false
    }
  ];

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-8 space-y-6 pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-800">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Link to="/" className="text-xs text-neutral-400 hover:text-white flex items-center gap-1 transition">
              <ArrowLeft className="w-3.5 h-3.5" /> Voltar à Loja
            </Link>
            <span className="text-neutral-600">•</span>
            <span className="text-[10px] text-emerald-400 font-mono font-bold bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              Sessão Ativa: {adminUsername}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white">Painel Administrativo Rifashowgpn</h1>
          <p className="text-xs text-neutral-400">Visão financeira em tempo real, gestão de cotas e Checkout Mercado Pago</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isSyncingMp}
            onClick={() => handleSyncMercadoPago(false)}
            className="flex items-center gap-1.5 px-3 py-2 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded-xl text-emerald-400 hover:text-emerald-300 text-xs font-bold transition cursor-pointer"
            title="Sincronizar pagamentos pendentes com a API do Mercado Pago"
          >
            {isSyncingMp ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />
            )}
            <span>Sincronizar MP</span>
          </button>
          <button
            type="button"
            onClick={handleResetPurchases}
            className="flex items-center gap-1.5 px-3 py-2 bg-red-950/40 hover:bg-red-900/60 border border-red-500/30 rounded-xl text-red-400 hover:text-red-300 text-xs font-semibold transition cursor-pointer"
            title="Zerar todas as compras e liberar os 1000 números"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Zerar Compras</span>
          </button>
          <button
            type="button"
            onClick={() => isFirebaseAdmin && resetRifasDemoData(adminToken || undefined)}
            className="flex items-center gap-1.5 px-3 py-2 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded-xl text-neutral-400 hover:text-white text-xs transition cursor-pointer"
            title="Restaurar campanha padrão"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Restaurar</span>
          </button>
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black rounded-xl text-xs shadow-lg shadow-emerald-500/20 transition cursor-pointer"
          >
            <Plus className="w-4 h-4 stroke-[3]" /> Nova Rifa
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-1.5 px-3 py-2 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded-xl text-neutral-400 hover:text-red-400 text-xs font-semibold transition cursor-pointer"
            title="Encerrar sessão de administrador"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sair</span>
          </button>
        </div>
      </div>

      {/* Firebase Cloud Database Connection Banner (when logged in only with classic username/password) */}
      {!isFirebaseAdmin && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-200">
            <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <strong className="text-white block">Conecte sua conta Google para ver os pedidos salvos na nuvem</strong>
              <span className="text-amber-200/80">
                Os pedidos e dados dos compradores estão protegidos no Firebase Firestore. Clique ao lado para autenticar como administrador ({ADMIN_BOOTSTRAP_EMAIL}).
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={isGoogleSigningIn}
            onClick={handleGoogleAdminLogin}
            className="flex-shrink-0 px-4 py-2.5 bg-white hover:bg-neutral-100 text-neutral-950 font-black rounded-xl text-xs transition cursor-pointer disabled:opacity-50"
          >
            {isGoogleSigningIn ? 'Conectando...' : 'Conectar Google Admin'}
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl shadow-xl">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400 block">
            Faturamento Realizado
          </span>
          <p className="text-2xl sm:text-3xl font-black font-mono text-emerald-400 mt-1">
            R$ {formatCurrency(totalRevenue)}
          </p>
          <p className="text-[11px] text-neutral-500 mt-1 font-mono">
            {paidOrders.length} pedido(s) faturado(s)
          </p>
        </div>

        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl shadow-xl">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400 block">
            Números Pagos / Vendidos
          </span>
          <p className="text-2xl sm:text-3xl font-black font-mono text-white mt-1">
            {totalSold.toLocaleString('pt-BR')} / {(campaigns[0]?.total_tickets || 1000).toLocaleString('pt-BR')}
          </p>
          <p className="text-[11px] text-neutral-500 mt-1 font-mono">
            Baixa automática via Webhook MP
          </p>
        </div>

        <div className="p-5 bg-neutral-900 border border-neutral-800 rounded-2xl shadow-xl">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400 block">
            Aguardando Pagamento
          </span>
          <p className="text-2xl sm:text-3xl font-black font-mono text-amber-400 mt-1">
            {pendingOrders.length}
          </p>
          <p className="text-[11px] text-neutral-500 mt-1 font-mono">
            Checkout Bricks • Pix e Cartões
          </p>
        </div>
      </div>

      {/* Tabs Switcher */}
      <div className="flex flex-wrap border-b border-neutral-800 text-xs font-bold gap-5 sm:gap-6">
        <button
          type="button"
          onClick={() => setActiveTab('campaigns')}
          className={`pb-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'campaigns'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-neutral-400 hover:text-white'
          }`}
        >
          <Ticket className="w-4 h-4" />
          Campanhas ({campaigns.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('orders')}
          className={`pb-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'orders'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-neutral-400 hover:text-white'
          }`}
        >
          <DollarSign className="w-4 h-4" />
          Fluxo de Pedidos ({orders.length})
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab('payment_config');
            if (adminToken) loadMpAdminConfig(adminToken);
          }}
          className={`pb-3 border-b-2 transition-all flex items-center gap-1.5 cursor-pointer ${
            activeTab === 'payment_config'
              ? 'border-emerald-500 text-emerald-400'
              : 'border-transparent text-neutral-400 hover:text-white'
          }`}
        >
          <Settings className="w-4 h-4" />
          Configurações de Pagamento
        </button>
      </div>

      {/* Tab: Campanhas */}
      {activeTab === 'campaigns' && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="p-4 border-b border-neutral-800 text-xs font-bold uppercase tracking-wider text-neutral-400 flex justify-between items-center">
            <span>Rifas Ativas e Pausadas</span>
            <span className="text-[10px] text-neutral-500 font-mono">Status em tempo real</span>
          </div>

          <div className="divide-y divide-neutral-800">
            {campaigns.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                Nenhuma campanha cadastrada. Clique em "Nova Rifa" para começar.
              </div>
            ) : (
              campaigns.map((camp) => (
                <div key={camp.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs hover:bg-neutral-800/40 transition">
                  <div className="flex items-center gap-3">
                    <img
                      src={camp.imageUrl}
                      alt={camp.title}
                      className="w-14 h-14 rounded-xl object-cover bg-neutral-950 flex-shrink-0 border border-neutral-800"
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="font-bold text-sm text-white">{camp.title}</p>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          camp.status === 'active'
                            ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                            : 'bg-neutral-800 text-neutral-400'
                        }`}>
                          {camp.status === 'active' ? 'Ativa' : 'Pausada'}
                        </span>
                      </div>
                      <p className="text-neutral-400 text-[11px] mt-0.5 line-clamp-1">{camp.description}</p>
                      <p className="text-neutral-500 font-mono text-[11px] mt-1">
                        Cota: <strong className="text-emerald-400">R$ {formatCurrency(camp.price_per_ticket)}</strong>
                        {camp.bulk_price_per_ticket ? (
                          <> (6+: <strong className="text-emerald-300">R$ {formatCurrency(camp.bulk_price_per_ticket)}</strong>)</>
                        ) : null} | Total Cotas: {camp.total_tickets.toLocaleString('pt-BR')}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 self-end sm:self-center">
                    <span className="text-[11px] text-neutral-400">
                      {camp.status === 'active' ? 'Publicada' : 'Oculta'}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleStatus(camp.id, camp.status)}
                      className="p-1 hover:opacity-80 transition cursor-pointer"
                      aria-label={camp.status === 'active' ? 'Pausar rifa' : 'Ativar rifa'}
                      title={camp.status === 'active' ? 'Pausar rifa' : 'Ativar rifa'}
                    >
                      {camp.status === 'active' ? (
                        <ToggleRight className="w-7 h-7 text-emerald-400" />
                      ) : (
                        <ToggleLeft className="w-7 h-7 text-neutral-500" />
                      )}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab: Pedidos */}
      {activeTab === 'orders' && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-2xl overflow-hidden shadow-xl space-y-3">
          <div className="p-4 border-b border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-400">
              Histórico de Vendas (Pix e Cartões)
            </span>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isSyncingMp}
                onClick={() => handleSyncMercadoPago(false)}
                className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-400 font-bold text-xs flex items-center gap-1 transition cursor-pointer"
                title="Sincronizar pagamentos pendentes com a API do Mercado Pago"
              >
                {isSyncingMp ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                <span>Sincronizar Vendas MP</span>
              </button>

              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setOrderFilter('all')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${orderFilter === 'all' ? 'bg-neutral-800 text-white font-bold' : 'text-neutral-500 hover:text-neutral-300'}`}
                >
                  Todos ({orders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOrderFilter('paid')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${orderFilter === 'paid' ? 'bg-emerald-500/20 text-emerald-400 font-bold' : 'text-neutral-500 hover:text-neutral-300'}`}
                >
                  Pagos ({paidOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setOrderFilter('pending')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${orderFilter === 'pending' ? 'bg-amber-500/20 text-amber-400 font-bold' : 'text-neutral-500 hover:text-neutral-300'}`}
                >
                  Pendentes ({pendingOrders.length})
                </button>
              </div>
            </div>
          </div>

          <div className="divide-y divide-neutral-800 max-h-[500px] overflow-y-auto">
            {filteredOrders.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-500">
                Nenhum pedido com este filtro.
              </div>
            ) : (
              filteredOrders.map((ord) => (
                <div key={ord.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs hover:bg-neutral-800/30 transition">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-white">#{ord.id.slice(-6).toUpperCase()}</span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                        ord.status === 'paid'
                          ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                          : ord.status === 'expired' || ord.status === 'rejected'
                          ? 'bg-red-500/10 text-red-400 border border-red-500/20'
                          : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                      }`}>
                        {ord.status === 'paid'
                          ? 'Pago'
                          : ord.status === 'rejected'
                          ? 'Recusado/Estornado'
                          : ord.status === 'expired'
                          ? 'Expirado'
                          : 'Aguardando Pagamento'}
                      </span>
                      {ord.payment_method_id && (
                        <span className="text-[10px] font-mono text-neutral-400 bg-neutral-950 border border-neutral-800 px-2 py-0.5 rounded-full uppercase">
                          {ord.payment_method_id}
                        </span>
                      )}
                    </div>

                    <div className="mt-1 text-neutral-400 text-[11px]">
                      <span>{ord.buyer_name}</span> • <span>{ord.buyer_phone}</span>
                    </div>

                    <div className="mt-1 font-mono text-[11px] text-neutral-400">
                      Valor: <strong className="text-white">R$ {formatCurrency(ord.total_amount)}</strong> • Cotas ({ord.selected_numbers?.length}):{' '}
                      <span className="text-emerald-400">
                        {ord.selected_numbers?.slice(0, 5).map(n => formatTicketNumber(n)).join(', ')}
                        {(ord.selected_numbers?.length || 0) > 5 ? ' ...' : ''}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-center">
                    {ord.status === 'pending' && (
                      <button
                        type="button"
                        disabled={actionLoadingId === ord.id}
                        onClick={() => handleApproveOrderManual(ord.id)}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 border border-emerald-500/30 rounded-xl text-[11px] font-bold transition cursor-pointer"
                        title="Confirmar pagamento manualmente como administrador"
                      >
                        {actionLoadingId === ord.id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Zap className="w-3 h-3" />
                        )}
                        Aprovar Manual
                      </button>
                    )}

                    {ord.status === 'paid' && (
                      <div className="flex items-center gap-1.5">
                        <a
                          href={generateWhatsAppLink(
                            ord.buyer_phone || '',
                            generateWhatsAppTicketMessage({
                              buyerName: ord.buyer_name || ord.buyer_display_name || 'Participante',
                              buyerPhone: ord.buyer_phone || '',
                              orderId: ord.id,
                              selectedNumbers: ord.selected_numbers || [],
                              totalAmount: ord.total_amount,
                              totalTickets: campaigns[0]?.total_tickets || 1000
                            })
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex items-center gap-1 text-[11px] font-bold text-emerald-400 hover:text-emerald-300 px-2.5 py-1 bg-emerald-500/10 border border-emerald-500/30 rounded-xl transition"
                          title="Enviar bilhetes no WhatsApp do comprador"
                        >
                          <MessageCircle className="w-3 h-3 fill-current" />
                          <span>WhatsApp</span>
                        </a>

                        <Link
                          to={`/comprovante/${ord.id}`}
                          className="flex items-center gap-1 text-[11px] text-neutral-400 hover:text-white px-2.5 py-1 bg-neutral-950 border border-neutral-800 rounded-xl transition"
                        >
                          Recibo <ExternalLink className="w-3 h-3 text-emerald-400" />
                        </Link>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab: Configurações de Pagamento (Mercado Pago Checkout Bricks) */}
      {activeTab === 'payment_config' && (
        <div className="space-y-4">
          <div className="bg-neutral-900 border border-neutral-800 rounded-2xl p-5 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-neutral-800">
              <div>
                <h2 className="text-sm font-black text-white flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Integração Mercado Pago Checkout Bricks (SDK v2)
                </h2>
                <p className="text-xs text-neutral-400 mt-1">
                  Por segurança, chaves secretas (<code className="text-neutral-300">MP_ACCESS_TOKEN</code> e <code className="text-neutral-300">MP_WEBHOOK_SECRET</code>) nunca são expostas nem editadas no navegador — são lidas exclusivamente via variáveis de ambiente no servidor.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={loadingMpConfig}
                  onClick={() => adminToken && loadMpAdminConfig(adminToken)}
                  className="px-3 py-2 bg-neutral-950 hover:bg-neutral-800 border border-neutral-800 rounded-xl text-xs text-neutral-300 font-semibold flex items-center gap-1.5 transition cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingMpConfig ? 'animate-spin text-emerald-400' : ''}`} />
                  <span>Atualizar</span>
                </button>
                <button
                  type="button"
                  disabled={testingMpConnection}
                  onClick={handleTestMpConnection}
                  className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black rounded-xl text-xs flex items-center gap-1.5 transition shadow-lg shadow-emerald-500/20 cursor-pointer disabled:opacity-50"
                >
                  {testingMpConnection ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Server className="w-3.5 h-3.5" />
                  )}
                  <span>Testar Conexão</span>
                </button>
              </div>
            </div>

            {mpTestResult && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-center gap-2.5 ${
                  mpTestResult.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-950/50 border-red-500/35 text-red-300'
                }`}
              >
                {mpTestResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span>{mpTestResult.message}</span>
              </div>
            )}

            {/* Status das 5 variáveis obrigatórias */}
            <div className="grid grid-cols-1 gap-3">
              {paymentConfigRows.map((item) => (
                <div
                  key={item.key}
                  className="p-3.5 rounded-2xl bg-neutral-950 border border-neutral-800/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-xs text-white flex items-center gap-1.5">
                        {item.isSecret ? (
                          <Key className="w-3.5 h-3.5 text-amber-400" />
                        ) : (
                          <Globe className="w-3.5 h-3.5 text-emerald-400" />
                        )}
                        {item.key}
                      </span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-neutral-900 border border-neutral-800 text-neutral-400">
                        {item.scopeLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-neutral-400 leading-snug">{item.description}</p>
                  </div>

                  <div className="flex items-center sm:flex-col sm:items-end justify-between gap-1 shrink-0">
                    <span
                      className={`text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                        item.configured
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                          : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                      }`}
                    >
                      {item.configured ? 'Configurado' : 'Pendente'}
                    </span>
                    <span className="text-[11px] font-mono text-neutral-400">{item.detail}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* URL do Webhook Gerada */}
            <div className="p-4 rounded-2xl bg-neutral-950 border border-emerald-500/25 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">
                  URL do Webhook para cadastrar no Painel do Mercado Pago
                </span>
                <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                  Evento: payment
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  aria-label="URL do Webhook Mercado Pago"
                  value={mpAdminConfig?.webhookUrl || 'https://rifashowgpn.com.br/api/mp/webhook'}
                  className="flex-1 bg-neutral-900 border border-neutral-800 rounded-xl px-3 py-2.5 text-xs font-mono text-emerald-300 focus:outline-none select-all"
                />
                <button
                  type="button"
                  onClick={handleCopyWebhookUrl}
                  className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black text-xs rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0"
                >
                  {copiedWebhook ? <Check className="w-3.5 h-3.5 stroke-[3]" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedWebhook ? 'Copiado!' : 'Copiar URL'}</span>
                </button>
              </div>
              <p className="text-[11px] text-neutral-400 leading-relaxed">
                No portal <strong className="text-neutral-200">Mercado Pago Developers → Suas integrações → Webhooks</strong>, cole a URL acima, marque o evento <strong className="text-neutral-200">Pagamentos (payment)</strong> e copie a <em>Assinatura secreta</em> gerada para a variável <code className="text-neutral-200">MP_WEBHOOK_SECRET</code> no seu arquivo <code className="text-neutral-200">.env</code> ou painel de Secrets do servidor.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Modal Criar Nova Rifa */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-neutral-900 border border-neutral-800 p-6 rounded-3xl w-full max-w-md space-y-4 shadow-2xl">
            <div className="flex justify-between items-center pb-2 border-b border-neutral-800">
              <h3 className="font-bold text-sm text-white flex items-center gap-2">
                <Plus className="w-4 h-4 text-emerald-400" />
                Criar Nova Campanha de Rifa
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Fechar modal"
                className="p-1 hover:text-white text-neutral-400 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-3 pt-1">
              <div>
                <label className="text-[11px] font-semibold text-neutral-400 block mb-1">
                  Título do Prêmio
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex: Show Completo do Grupo Part Negra"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-semibold text-neutral-400 block mb-1">
                  Descrição Curta
                </label>
                <input
                  type="text"
                  placeholder="Ex: Participe do sorteio pela Loteria Federal"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-semibold text-neutral-400 block mb-1">
                    Valor por Cota (R$)
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="30.00"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-neutral-400 block mb-1">
                    Total de Cotas
                  </label>
                  <input
                    type="number"
                    required
                    min="10"
                    placeholder="1000"
                    value={totalTickets}
                    onChange={(e) => setTotalTickets(e.target.value)}
                    className="w-full bg-neutral-950 border border-neutral-800 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-semibold text-neutral-400 block mb-1">
                  URL da Foto do Prêmio
                </label>
                <input
                  type="url"
                  placeholder="https://i.postimg.cc/PqCc2GLm/fundo.png"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  className="w-full bg-neutral-950 border border-neutral-800 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black rounded-xl text-xs shadow-lg shadow-emerald-500/20 transition cursor-pointer"
                >
                  Salvar e Publicar Rifa
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
