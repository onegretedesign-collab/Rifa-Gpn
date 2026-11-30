import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  Loader2,
  AlertCircle,
  CheckCircle2,
  MessageCircle,
  FileDown,
  ExternalLink,
  RefreshCw,
  CreditCard,
  Settings,
  RotateCcw
} from 'lucide-react';
import confetti from 'canvas-confetti';
import {
  loadMercadoPagoSdk,
  fetchMpPublicConfig,
  processBrickPayment,
  fetchMpPaymentStatus,
  generateIdempotencyKey,
  MpPublicConfig
} from '../services/mpBricksService';
import {
  attachPaymentToOrder,
  markOrderAsPaid,
  markOrderAsRejected
} from '../services/firebaseConfig';
import {
  formatCurrency,
  formatTicketNumber,
  cleanCpf,
  calculateTicketPricing,
  generateWhatsAppTicketMessage,
  generateWhatsAppLink
} from '../utils/raffle';
import { downloadReceiptPdf } from '../utils/pdfReceipt';
import { useToast } from './Toast';

export interface BricksOrderInfo {
  id: string;
  buyer_name: string;
  buyer_phone: string;
  buyer_cpf?: string;
  buyer_email?: string;
  selected_numbers: number[];
  total_amount: number;
  campaign_title?: string;
  paymentId?: string;
  status?: string;
}

interface MercadoPagoBricksCheckoutProps {
  order: BricksOrderInfo;
  initialPaymentId?: string | null;
  onPaymentApproved?: (paymentId: string) => void;
  onViewReceipt?: () => void;
}

export default function MercadoPagoBricksCheckout({
  order,
  initialPaymentId = null,
  onPaymentApproved,
  onViewReceipt
}: MercadoPagoBricksCheckoutProps) {
  const toast = useToast();

  const [mpConfig, setMpConfig] = useState<MpPublicConfig | null>(null);
  const [configLoading, setConfigLoading] = useState<boolean>(true);
  const [configError, setConfigError] = useState<string>('');

  const [step, setStep] = useState<'payment' | 'status' | 'approved'>(() => {
    if (order.status === 'paid') return 'approved';
    if (initialPaymentId || order.paymentId) return 'status';
    return 'payment';
  });

  const [paymentId, setPaymentId] = useState<string | null>(initialPaymentId || order.paymentId || null);
  const [mpStatus, setMpStatus] = useState<string>(order.status === 'paid' ? 'approved' : 'pending');
  const [brickLoading, setBrickLoading] = useState<boolean>(true);
  const [submittingPayment, setSubmittingPayment] = useState<boolean>(false);
  const [brickError, setBrickError] = useState<string>('');
  const [checkingNow, setCheckingNow] = useState<boolean>(false);

  const paymentBrickControllerRef = useRef<{ unmount: () => Promise<void> | void } | null>(null);
  const statusBrickControllerRef = useRef<{ unmount: () => Promise<void> | void } | null>(null);
  const approvedNotifiedRef = useRef<boolean>(order.status === 'paid');

  // Regra oficial de cobrança: 1 a 5 números = R$ 30,00 cada | acima de 5 números (6+) = R$ 20,00 cada
  const ticketCount = order.selected_numbers?.length || 0;
  const pricing = calculateTicketPricing(ticketCount);
  const effectiveTotalAmount = ticketCount > 0 ? pricing.total : Number(order.total_amount || 0);

  // 1. Load non-secret Mercado Pago config from backend
  useEffect(() => {
    let active = true;
    setConfigLoading(true);
    setConfigError('');

    fetchMpPublicConfig()
      .then((cfg) => {
        if (!active) return;
        setMpConfig(cfg);
      })
      .catch((err) => {
        if (!active) return;
        setConfigError(err?.message || 'Erro ao carregar configurações de pagamento.');
      })
      .finally(() => {
        if (active) setConfigLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Safely unmount helper
  const unmountPaymentBrick = async () => {
    if (paymentBrickControllerRef.current) {
      try {
        await paymentBrickControllerRef.current.unmount();
      } catch {
        // already unmounted
      }
      paymentBrickControllerRef.current = null;
    }
    const container = document.getElementById('paymentBrick_container');
    if (container) container.replaceChildren();
  };

  const unmountStatusBrick = async () => {
    if (statusBrickControllerRef.current) {
      try {
        await statusBrickControllerRef.current.unmount();
      } catch {
        // already unmounted
      }
      statusBrickControllerRef.current = null;
    }
    const container = document.getElementById('statusScreenBrick_container');
    if (container) container.replaceChildren();
  };

  const triggerApprovedState = async (approvedPaymentId: string) => {
    setMpStatus('approved');
    setStep('approved');
    await unmountStatusBrick();

    if (!approvedNotifiedRef.current) {
      approvedNotifiedRef.current = true;
      try {
        confetti({ particleCount: 90, spread: 75, origin: { y: 0.55 } });
      } catch {
        // ignore
      }
      toast.success('Pagamento aprovado! Seus números da sorte foram confirmados.', 'Pagamento Aprovado');
      if (onPaymentApproved) {
        onPaymentApproved(approvedPaymentId);
      }
    }
  };

  // 2. Mount Payment Brick when on step === 'payment'
  useEffect(() => {
    if (step !== 'payment' || !mpConfig?.configured || !mpConfig.publicKey) {
      return;
    }

    let cancelled = false;
    setBrickLoading(true);
    setBrickError('');

    const mountPaymentBrick = async () => {
      try {
        await unmountPaymentBrick();
        const MercadoPagoCtor = await loadMercadoPagoSdk();
        if (cancelled) return;

        const container = document.getElementById('paymentBrick_container');
        if (!container) return;

        const mp = new MercadoPagoCtor(mpConfig.publicKey, { locale: 'pt-BR' });
        const bricksBuilder = mp.bricks();

        const nameParts = (order.buyer_name || 'Participante').trim().split(/\s+/);
        const firstName = nameParts[0] || 'Participante';
        const lastName = nameParts.slice(1).join(' ') || 'Rifa';
        const cpfDigits = cleanCpf(order.buyer_cpf || '');

        const controller = await bricksBuilder.create('payment', 'paymentBrick_container', {
          initialization: {
            amount: Number(effectiveTotalAmount),
            payer: {
              firstName,
              lastName,
              email: (order.buyer_email || '').trim(),
              entityType: 'individual',
              ...(cpfDigits.length === 11
                ? {
                    identification: {
                      type: 'CPF',
                      number: cpfDigits
                    }
                  }
                : {})
            }
          },
          customization: {
            visual: {
              style: {
                theme: 'dark'
              }
            },
            paymentMethods: {
              bankTransfer: 'all',
              creditCard: 'all',
              debitCard: 'all',
              maxInstallments: 12
            }
          },
          callbacks: {
            onReady: () => {
              if (!cancelled) setBrickLoading(false);
            },
            onSubmit: ({ formData }: { formData: Record<string, any> }) => {
              return new Promise<void>((resolve, reject) => {
                setSubmittingPayment(true);
                setBrickError('');
                const idempotencyKey = generateIdempotencyKey();

                processBrickPayment({
                  formData,
                  orderId: order.id,
                  payer: {
                    name: order.buyer_name,
                    email: order.buyer_email || '',
                    cpf: cpfDigits
                  },
                  idempotencyKey
                })
                  .then(async (result) => {
                    const returnedId = String(result.payment_id || result.id || '');
                    const returnedStatus = String(result.payment_status || 'pending').toLowerCase();

                    setPaymentId(returnedId);
                    setMpStatus(returnedStatus);
                    await unmountPaymentBrick();

                    if (returnedStatus === 'approved') {
                      await markOrderAsPaid(order.id, returnedId, result);
                      await triggerApprovedState(returnedId);
                    } else if (returnedStatus === 'rejected') {
                      await markOrderAsRejected(
                        order.id,
                        returnedId,
                        result.status_detail || '',
                        result.payment_method_id || ''
                      ).catch(() => {});
                      setStep('status');
                    } else {
                      if (returnedId) {
                        await attachPaymentToOrder(order.id, {
                          paymentId: returnedId,
                          mp_status: returnedStatus,
                          mp_status_detail: result.status_detail || '',
                          payment_method_id: result.payment_method_id || ''
                        }).catch(() => {});
                      }
                      setStep('status');
                    }
                    resolve();
                  })
                  .catch((err) => {
                    const msg = err?.message || 'Erro ao processar pagamento. Verifique os dados e tente novamente.';
                    setBrickError(msg);
                    toast.error(msg, 'Erro no Pagamento');
                    reject(err);
                  })
                  .finally(() => {
                    setSubmittingPayment(false);
                  });
              });
            },
            onError: (error: any) => {
              console.error('[Payment Brick] Erro:', error);
              if (!cancelled) {
                setBrickLoading(false);
                setBrickError('Erro ao carregar o formulário de pagamento do Mercado Pago. Verifique a Chave Pública.');
              }
            }
          }
        });

        if (cancelled) {
          await controller.unmount();
        } else {
          paymentBrickControllerRef.current = controller;
        }
      } catch (err: any) {
        if (!cancelled) {
          setBrickLoading(false);
          setBrickError(err?.message || 'Não foi possível inicializar o Payment Brick.');
        }
      }
    };

    mountPaymentBrick();

    return () => {
      cancelled = true;
      unmountPaymentBrick();
    };
  }, [step, mpConfig?.configured, mpConfig?.publicKey, order.id]);

  // 3. Mount Status Screen Brick when on step === 'status' with paymentId
  useEffect(() => {
    if (step !== 'status' || !paymentId || !mpConfig?.publicKey) {
      return;
    }

    let cancelled = false;
    setBrickLoading(true);
    setBrickError('');

    const mountStatusBrick = async () => {
      try {
        await unmountStatusBrick();
        const MercadoPagoCtor = await loadMercadoPagoSdk();
        if (cancelled) return;

        const container = document.getElementById('statusScreenBrick_container');
        if (!container) return;

        const mp = new MercadoPagoCtor(mpConfig.publicKey, { locale: 'pt-BR' });
        const bricksBuilder = mp.bricks();

        const controller = await bricksBuilder.create('statusScreen', 'statusScreenBrick_container', {
          initialization: {
            paymentId: String(paymentId)
          },
          customization: {
            visual: {
              style: {
                theme: 'dark'
              },
              showExternalReference: true
            }
          },
          callbacks: {
            onReady: () => {
              if (!cancelled) setBrickLoading(false);
            },
            onError: (error: any) => {
              console.error('[Status Screen Brick] Erro:', error);
              if (!cancelled) {
                setBrickLoading(false);
                setBrickError('Não foi possível exibir o bloco de status do pagamento.');
              }
            }
          }
        });

        if (cancelled) {
          await controller.unmount();
        } else {
          statusBrickControllerRef.current = controller;
        }
      } catch (err: any) {
        if (!cancelled) {
          setBrickLoading(false);
          setBrickError(err?.message || 'Erro ao inicializar o Status Screen Brick.');
        }
      }
    };

    mountStatusBrick();

    return () => {
      cancelled = true;
      unmountStatusBrick();
    };
  }, [step, paymentId, mpConfig?.publicKey]);

  // 4. Real-time polling every 5 seconds while payment status is pending / in_process
  useEffect(() => {
    if (step !== 'status' || !paymentId) return;
    if (mpStatus === 'approved' || mpStatus === 'rejected' || mpStatus === 'cancelled') return;

    let stopped = false;

    const checkStatus = async () => {
      try {
        const res = await fetchMpPaymentStatus(paymentId);
        if (stopped) return;
        const latestStatus = String(res.payment_status || 'pending').toLowerCase();
        setMpStatus(latestStatus);

        if (res.is_approved || latestStatus === 'approved') {
          stopped = true;
          await markOrderAsPaid(order.id, paymentId, res).catch(() => {});
          await triggerApprovedState(paymentId);
        }
      } catch {
        // silent retry on transient network error
      }
    };

    const interval = setInterval(checkStatus, 5000);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [step, paymentId, mpStatus]);

  const handleManualStatusRefresh = async () => {
    if (!paymentId) return;
    setCheckingNow(true);
    try {
      const res = await fetchMpPaymentStatus(paymentId);
      const latestStatus = String(res.payment_status || 'pending').toLowerCase();
      setMpStatus(latestStatus);
      if (res.is_approved || latestStatus === 'approved') {
        await markOrderAsPaid(order.id, paymentId, res).catch(() => {});
        await triggerApprovedState(paymentId);
      } else {
        toast.info(
          `Status atual: ${latestStatus === 'pending' ? 'Aguardando pagamento' : latestStatus}. Atualização automática a cada 5s.`,
          'Status Mercado Pago'
        );
      }
    } catch (err: any) {
      toast.error(err?.message || 'Erro ao verificar status no Mercado Pago.');
    } finally {
      setCheckingNow(false);
    }
  };

  const handleTryAnotherMethod = async () => {
    await unmountStatusBrick();
    setPaymentId(null);
    setMpStatus('pending');
    setBrickError('');
    setStep('payment');
  };

  // Loading initial backend config
  if (configLoading) {
    return (
      <div className="py-10 flex flex-col items-center justify-center gap-3 text-neutral-400">
        <Loader2 className="w-7 h-7 animate-spin text-emerald-400" />
        <p className="text-xs font-medium">Conectando ao Checkout Transparente Mercado Pago...</p>
      </div>
    );
  }

  // Configuration required notice (when MP_PUBLIC_KEY or MP_ACCESS_TOKEN is not yet set in .env)
  if (configError || !mpConfig?.configured) {
    return (
      <div className="space-y-4">
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-2.5">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3 className="text-xs font-black text-amber-200 uppercase tracking-wider">
                Configuração do Mercado Pago Pendente
              </h3>
              <p className="text-xs text-neutral-300 leading-relaxed">
                {configError ||
                  'Para exibir o Checkout Transparente (Pix, Cartão de Crédito e Débito), configure as credenciais do Mercado Pago no servidor:'}
              </p>
            </div>
          </div>

          <ul className="text-[11px] font-mono text-neutral-300 space-y-1 pl-7">
            <li className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${mpConfig?.hasPublicKey ? 'bg-emerald-400' : 'bg-red-400'}`} />
              <span>MP_PUBLIC_KEY ({mpConfig?.hasPublicKey ? 'Configurada' : 'Pendente'})</span>
            </li>
            <li className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${mpConfig?.hasAccessToken ? 'bg-emerald-400' : 'bg-red-400'}`} />
              <span>MP_ACCESS_TOKEN ({mpConfig?.hasAccessToken ? 'Configurado' : 'Pendente'})</span>
            </li>
            <li className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${mpConfig?.hasWebhookSecret ? 'bg-emerald-400' : 'bg-amber-400'}`} />
              <span>MP_WEBHOOK_SECRET ({mpConfig?.hasWebhookSecret ? 'Configurado' : 'Recomendado para Webhook'})</span>
            </li>
          </ul>
        </div>

        <div className="p-3.5 rounded-2xl bg-neutral-950 border border-neutral-800 text-xs space-y-2">
          <div className="flex items-center justify-between text-neutral-400">
            <span>Pedido reservado:</span>
            <span className="font-mono font-bold text-white">#{order.id.slice(-6).toUpperCase()}</span>
          </div>
          <div className="flex items-center justify-between text-neutral-400">
            <span>Total calculado no servidor:</span>
            <span className="font-mono font-black text-emerald-400">R$ {formatCurrency(order.total_amount)}</span>
          </div>
          <div className="pt-2 border-t border-neutral-800/80 flex items-center justify-between gap-2">
            <span className="text-[11px] text-neutral-500">
              Preencha as variáveis no <code className="text-neutral-300">.env</code> ou painel de Secrets.
            </span>
            <Link
              to="/admin"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700 text-[11px] font-bold text-emerald-400 shrink-0 transition"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Painel Admin</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Approved celebratory confirmation view
  if (step === 'approved') {
    const waMessage = generateWhatsAppTicketMessage({
      buyerName: order.buyer_name,
      buyerPhone: order.buyer_phone,
      orderId: order.id,
      selectedNumbers: order.selected_numbers || [],
      totalAmount: order.total_amount,
      totalTickets: 1000
    });
    const waLink = generateWhatsAppLink(order.buyer_phone, waMessage);

    return (
      <div className="text-center py-4 space-y-4">
        <div className="w-16 h-16 mx-auto rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 flex items-center justify-center shadow-xl shadow-emerald-500/20">
          <CheckCircle2 className="w-10 h-10 stroke-[2.5]" />
        </div>

        <div>
          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 inline-block mb-1.5">
            Pagamento Aprovado • Mercado Pago
          </span>
          <h3 className="text-xl font-black text-white">Compra Confirmada!</h3>
          <p className="text-xs text-neutral-300 mt-1 max-w-sm mx-auto leading-relaxed">
            Seus números foram confirmados em tempo real para o sorteio do{' '}
            <strong>{order.campaign_title || 'Show Completo do Grupo Part Negra'}</strong>.
          </p>
        </div>

        <div className="bg-neutral-950 p-4 rounded-2xl border border-emerald-500/30 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-bold text-neutral-400">
            <span>Seus Números da Sorte ({order.selected_numbers.length}):</span>
            <span className="font-mono text-emerald-400">R$ {formatCurrency(order.total_amount)}</span>
          </div>
          <div className="flex flex-wrap justify-center gap-1.5 max-h-32 overflow-y-auto">
            {order.selected_numbers.map((n) => (
              <span
                key={n}
                className="px-2.5 py-1 bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono font-bold text-xs rounded-xl"
              >
                {formatTicketNumber(n)}
              </span>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <a
            href={waLink}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full py-3.5 px-4 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black rounded-2xl text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition"
          >
            <MessageCircle className="w-4 h-4 fill-current" />
            <span>Salvar Números no WhatsApp</span>
          </a>

          <button
            type="button"
            onClick={() => {
              downloadReceiptPdf({
                id: order.id,
                buyer_name: order.buyer_name,
                buyer_phone: order.buyer_phone,
                buyer_cpf: order.buyer_cpf,
                buyer_email: order.buyer_email,
                selected_numbers: order.selected_numbers,
                total_amount: order.total_amount,
                paymentId: paymentId || undefined
              });
              toast.success('Comprovante em PDF baixado com sucesso!', 'PDF Oficial');
            }}
            className="w-full py-2.5 px-3 bg-neutral-950 hover:bg-neutral-800 border border-emerald-500/30 text-emerald-300 font-bold rounded-xl text-xs flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <FileDown className="w-4 h-4 text-emerald-400" />
            <span>Baixar Comprovante em PDF</span>
          </button>

          {onViewReceipt ? (
            <button
              type="button"
              onClick={onViewReceipt}
              className="w-full py-2.5 px-3 bg-neutral-950 hover:bg-neutral-800 border border-neutral-800 text-neutral-300 font-semibold rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <span>Ver Comprovante Oficial</span>
              <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
            </button>
          ) : (
            <Link
              to={`/comprovante/${order.id}`}
              className="w-full py-2.5 px-3 bg-neutral-950 hover:bg-neutral-800 border border-neutral-800 text-neutral-300 font-semibold rounded-xl text-xs flex items-center justify-center gap-1.5 transition"
            >
              <span>Ver Comprovante Oficial</span>
              <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Resumo organizado do pagamento com regra de valores (1-5: R$ 30 | >5: R$ 20) */}
      <div className="p-3.5 rounded-2xl bg-neutral-950 border border-neutral-800 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-white truncate">
                Pedido #{order.id.slice(-6).toUpperCase()}
              </span>
              <span
                className={`text-[9px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                  mpConfig.environment === 'production'
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                }`}
              >
                {mpConfig.environment === 'production' ? 'Produção' : 'Sandbox'}
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 truncate mt-0.5">
              {order.buyer_name}
            </p>
          </div>
          <div className="text-right shrink-0">
            <span className="text-[10px] text-neutral-500 block">Total a Pagar</span>
            <div className="flex items-baseline justify-end gap-1.5">
              {pricing.hasBulkDiscount && (
                <span className="text-[11px] font-mono text-neutral-500 line-through">
                  R$ {formatCurrency(pricing.regularTotal)}
                </span>
              )}
              <span className="text-base font-black font-mono text-emerald-400">
                R$ {formatCurrency(effectiveTotalAmount)}
              </span>
            </div>
          </div>
        </div>

        <div className="pt-2 border-t border-neutral-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="font-mono text-neutral-300">
            {ticketCount} {ticketCount === 1 ? 'número' : 'números'} × R$ {formatCurrency(pricing.unitPrice)}
          </span>
          {pricing.hasBulkDiscount ? (
            <span className="font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 rounded-lg">
              Acima de 5 números • Economia R$ {formatCurrency(pricing.savings)}
            </span>
          ) : (
            <span className="text-neutral-400">
              Valor unitário inteiro (1 a 5 números)
            </span>
          )}
        </div>
      </div>

      {/* Erro amigável */}
      {brickError && (
        <div className="p-3 bg-red-950/50 border border-red-500/35 rounded-2xl text-xs text-red-300 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{brickError}</span>
        </div>
      )}

      {/* Etapa 1: Payment Brick */}
      {step === 'payment' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-[11px] text-neutral-400 px-1">
            <span className="flex items-center gap-1.5 font-semibold text-neutral-300">
              <CreditCard className="w-3.5 h-3.5 text-emerald-400" />
              Pix, Cartão de Crédito ou Débito
            </span>
            <span className="flex items-center gap-1 text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" />
              Mercado Pago v2
            </span>
          </div>

          {(brickLoading || submittingPayment) && (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-neutral-300 bg-neutral-950 border border-neutral-800 rounded-2xl">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              <span>
                {submittingPayment
                  ? 'Processando pagamento com segurança no servidor...'
                  : 'Carregando meios de pagamento...'}
              </span>
            </div>
          )}

          {/* Dedicated Mercado Pago Payment Brick Container */}
          <div
            id="paymentBrick_container"
            className="rounded-2xl overflow-hidden min-h-[120px]"
          />
        </div>
      )}

      {/* Etapa 2: Status Screen Brick (exibe QR Code Pix + Copia e Cola ou Status do Cartão) */}
      {step === 'status' && paymentId && (
        <div className="space-y-3">
          {mpStatus === 'pending' || mpStatus === 'in_process' ? (
            <div className="flex items-center justify-between p-3 bg-neutral-950 border border-emerald-500/30 rounded-2xl text-xs">
              <div className="flex items-center gap-2">
                <span className="relative flex h-2.5 w-2.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                </span>
                <span className="text-[11px] font-bold text-emerald-400">
                  Aguardando confirmação automática...
                </span>
              </div>
              <span className="text-[10px] text-neutral-500 font-mono">Verifica a cada 5s</span>
            </div>
          ) : null}

          {brickLoading && (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-neutral-300 bg-neutral-950 border border-neutral-800 rounded-2xl">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              <span>Carregando status do pagamento #{paymentId}...</span>
            </div>
          )}

          {/* Dedicated Mercado Pago Status Screen Brick Container */}
          <div
            id="statusScreenBrick_container"
            className="rounded-2xl overflow-hidden min-h-[140px]"
          />

          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            {(mpStatus === 'pending' || mpStatus === 'in_process') && (
              <button
                type="button"
                disabled={checkingNow}
                onClick={handleManualStatusRefresh}
                className="flex-1 py-2.5 px-3 bg-neutral-950 hover:bg-neutral-800 border border-emerald-500/30 text-emerald-400 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                {checkingNow ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>Já paguei, verificar agora</span>
              </button>
            )}

            {(mpStatus === 'rejected' || mpStatus === 'cancelled') && (
              <button
                type="button"
                onClick={handleTryAnotherMethod}
                className="flex-1 py-2.5 px-3 bg-emerald-500 hover:bg-emerald-400 text-neutral-950 font-black rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Tentar Outro Meio de Pagamento</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
